/**
 * MCP 连接检测结果（内存态，不落盘，模块级单例：设置页与 `/mcp` 面板共用）。
 *
 * 与 `useMcpInventory` 的运行时分区是两回事：运行时是某个 CLI 会话自己上报
 * 的连接状态，这里是用户在本应用主动发起的检测。
 *
 * - **工作区配置先确认**：工作区内的条目通过 `probe-confirm.ts` 向用户展示检测计划；
 * - **缓存**：结果按配置版本和检测时的工作区展示，界面上的手动检测会重新运行；
 * - **有限并行**：批量检测最多 `PROBE_CONCURRENCY` 项同时运行（stdio 启动是 I/O 等待，
 *   串行太慢，全并行又会同时拉起一堆 npx），失败只影响自己那一条。
 */
import { create } from "zustand";
import { mcpApi } from "./api";
import {
  confirmWorkspaceProbe,
  confirmedFingerprint,
  forgetProbeConfirm,
} from "./probe-confirm";
import type { McpConfigEntry, McpProbeState } from "./types";

/** 批量检测在没有强制重跑时复用结果的时间窗口。 */
export const PROBE_TTL_MS = 3 * 60_000;
/** 同时进行的检测数上限。 */
export const PROBE_CONCURRENCY = 4;

interface McpProbeStore {
  /** 条目 id → 检测结果；`pending` 里的条目正在检测。 */
  results: Record<string, McpProbeState>;
  pending: Record<string, true>;
  /** 「检测全部」是否在跑（含队列）。 */
  runningAll: boolean;
  error: string | null;
  probe: (entry: McpConfigEntry, workspace: string | null) => Promise<void>;
  probeAll: (
    entries: McpConfigEntry[],
    workspace: string | null,
    options?: { force?: boolean },
  ) => Promise<void>;
  clear: () => void;
}

/** 配置版本一致的旧结果才有效。 */
export function probeStateFor(
  results: Record<string, McpProbeState>,
  entry: McpConfigEntry,
  workspace: string | null,
): McpProbeState | null {
  const state = results[entry.id];
  if (!state || state.version !== entry.version || state.workspace !== workspace) return null;
  return state;
}

/** 可以检测的条件：配置里真有命令或地址。 */
export function probeable(entry: McpConfigEntry): boolean {
  return Boolean(entry.command || entry.url);
}

/** 需要（重新）检测吗：停用的、没命令/地址的、还有新鲜结果的都跳过。 */
export function needsProbe(
  entry: McpConfigEntry,
  results: Record<string, McpProbeState>,
  now = Date.now(),
  workspace: string | null = null,
): boolean {
  if (!entry.enabled || !probeable(entry)) return false;
  const state = probeStateFor(results, entry, workspace);
  if (!state) return true;
  return now - state.checkedAt > PROBE_TTL_MS;
}

export const useMcpProbeStore = create<McpProbeStore>((set, get) => {
  /** One probe, no confirmation: callers have already cleared workspace
   *  entries through `confirmWorkspaceProbe`. */
  const run = async (entry: McpConfigEntry, workspace: string | null): Promise<void> => {
    if (get().pending[entry.id]) return;
    set((state) => ({ pending: { ...state.pending, [entry.id]: true }, error: null }));
    try {
      // Workspace servers carry the fingerprint of the plan the user
      // confirmed; the backend refuses anything else.
      const result = entry.workspaceFile
        ? await mcpApi.probe(entry, workspace, confirmedFingerprint(entry, workspace))
        : await mcpApi.probe(entry, workspace);
      // 边界校验：缺字段的响应不能当成「已连接」写进状态，否则一条坏响应
      // 就会把整个列表画崩（数量展示依赖 `toolCount`，缺了会显示成 NaN）。
      if (!result || !["connected", "needs_auth", "failed", "unsupported"].includes(result.status) ||
          !Number.isFinite(result.toolCount) || !Array.isArray(result.tools)) {
        throw new Error("MCP 检测返回了无法识别的结果");
      }
      set((state) => ({
        results: {
          ...state.results,
          [entry.id]: { result, checkedAt: Date.now(), version: entry.version, workspace },
        },
      }));
    } catch (probeError) {
      // The file changed after it was confirmed: forget that answer so the
      // next click shows the new command.
      if (entry.workspaceFile && (probeError as { code?: unknown })?.code === "conflict") {
        forgetProbeConfirm(entry, workspace);
      }
      set({
        error: probeError instanceof Error ? probeError.message : String(probeError),
      });
    } finally {
      set((state) => {
        const pending = { ...state.pending };
        delete pending[entry.id];
        return { pending };
      });
    }
  };

  return {
    results: {},
    pending: {},
    runningAll: false,
    error: null,

    probe: async (entry, workspace) => {
      if (!probeable(entry)) return;
      if (entry.workspaceFile && !(await confirmWorkspaceProbe([entry], workspace))) return;
      await run(entry, workspace);
    },

    probeAll: async (entries, workspace, options) => {
      const force = options?.force ?? false;
      let targets = entries.filter((entry) =>
        force ? entry.enabled && probeable(entry) : needsProbe(entry, get().results, Date.now(), workspace),
      );
      if (targets.length === 0 || get().runningAll) return;
      set({ runningAll: true, error: null });
      try {
        // Workspace servers: one confirmation for all of them; declining
        // still checks the user's own servers.
        const fromWorkspace = targets.filter((entry) => entry.workspaceFile);
        if (fromWorkspace.length > 0 && !(await confirmWorkspaceProbe(fromWorkspace, workspace))) {
          targets = targets.filter((entry) => !entry.workspaceFile);
        }
        // 有限并行：逐个 shift 取任务，谁先空谁退出。
        const queue = [...targets];
        const worker = async (): Promise<void> => {
          const next = queue.shift();
          if (!next) return;
          await run(next, workspace);
          await worker();
        };
        await Promise.all(
          Array.from({ length: Math.min(PROBE_CONCURRENCY, queue.length) }, worker),
        );
      } finally {
        set({ runningAll: false });
      }
    },

    clear: () => set({ results: {}, error: null }),
  };
});
