import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpConfigEntry, McpEngineInventory, McpInventory } from "./types";

const api = vi.hoisted(() => ({
  inventory: vi.fn(),
  setEnabled: vi.fn(),
  probe: vi.fn(),
}));

vi.mock("./api", () => ({
  McpHubError: class McpHubError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  mcpApi: api,
}));

// ipc.ts subscribes to settings://changed at module scope; the stub keeps
// that subscription inert (the real transport needs Tauri internals).
vi.mock("@/lib/transport", () => ({
  isWeb: false,
  listen: async () => () => {},
}));

import "@/lib/i18n";
import { useChatStore } from "@/features/chat/store";
import { McpCommandPanel } from "./McpCommandPanel";
import { engineIdFromHash, openMcpSettings } from "./labels";
import { useMcpPanel } from "./panel";
import { useMcpProbeStore } from "./probe-store";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function entry(overrides: Partial<McpConfigEntry>): McpConfigEntry {
  return {
    id: "claude_user:alpha",
    engine: "claude",
    name: "alpha",
    source: "claude_user",
    scope: "user",
    workspaceFile: false,
    path: "/home/u/.claude.json",
    format: "json",
    enabled: true,
    transport: "stdio",
    command: "npx",
    argsCount: 1,
    url: null,
    envKeys: [],
    headerKeys: [],
    writable: false,
    readonlyReason: null,
    readonlyReasonCode: "unverified_write",
    version: "v1",
    ...overrides,
  };
}

function engine(
  id: McpEngineInventory["id"],
  overrides: Partial<McpEngineInventory> = {},
): McpEngineInventory {
  return {
    id,
    available: true,
    support: "native",
    sources: [],
    config: { entries: [], errors: [] },
    runtime: {
      status: "unsupported",
      reason: null,
      workspace: null,
      sessionId: null,
      collectedAt: null,
      entries: [],
    },
    ...overrides,
  };
}

function payload(): McpInventory {
  return {
    engines: [
      engine("claude", { config: { entries: [entry({ name: "alpha" })], errors: [] } }),
      engine("codex", {
        config: {
          entries: [
            entry({
              id: "codex_user:gamma",
              engine: "codex",
              name: "gamma",
              source: "codex_user",
              writable: true,
              readonlyReasonCode: null,
            }),
          ],
          errors: [],
        },
      }),
      engine("pi", { available: false, support: "none" }),
    ],
    collectedAt: 1,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  api.inventory.mockReset();
  api.setEnabled.mockReset();
  api.probe.mockReset();
  api.inventory.mockResolvedValue(payload());
  useMcpProbeStore.setState({ results: {}, pending: {}, runningAll: false, error: null });
  useMcpPanel.setState({ open: false });
  useChatStore.setState({ active: null });
  window.location.hash = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useChatStore.setState({ active: null });
  useMcpPanel.setState({ open: false });
  window.location.hash = "";
});

function openPanel(engineId: string) {
  useChatStore.setState({
    active: { engine: engineId, sessionId: null, workspacePath: "/ws" } as never,
  });
  useMcpPanel.getState().openPanel();
}

async function renderPanel() {
  await act(async () => {
    root.render(<McpCommandPanel />);
  });
}

describe("McpCommandPanel", () => {
  it("renders nothing while the `/mcp` panel is closed", async () => {
    await renderPanel();
    expect(document.body.textContent).not.toContain("MCP 服务");
    expect(api.inventory).not.toHaveBeenCalled();
  });

  it("lists the active engine's servers, not the default engine's", async () => {
    openPanel("codex");
    await renderPanel();
    expect(api.inventory).toHaveBeenCalledWith("/ws");
    expect(document.body.textContent).toContain("MCP 服务 · Codex CLI");
    expect(document.body.textContent).toContain("gamma");
    expect(document.body.textContent).not.toContain("alpha");
  });

  it("explains engines without MCP instead of showing an empty list", async () => {
    openPanel("pi");
    await renderPanel();
    expect(document.body.textContent).toContain("PI CLI 未内置 MCP");
    expect(document.body.textContent).not.toContain("配置清单");
  });

  it("does not show settings-only edit and delete actions", async () => {
    api.inventory.mockResolvedValue({
      engines: [engine("codex", {
        config: { entries: [entry({
          id: "codex_user:alpha",
          engine: "codex",
          source: "codex_user",
          path: "/home/u/.codex/config.toml",
          format: "toml",
          writable: true,
          readonlyReasonCode: null,
          updatable: true,
          deletable: true,
        })], errors: [] },
      })],
      collectedAt: 1,
    });
    openPanel("codex");
    await renderPanel();
    expect(document.body.textContent).toContain("alpha");
    expect(document.body.querySelector('[aria-label="编辑 alpha"]')).toBeNull();
    expect(document.body.querySelector('[aria-label="删除 alpha"]')).toBeNull();
  });

  it("loads and filters inventory without probing, then runs explicit checks", async () => {
    api.probe.mockResolvedValue({
      status: "connected",
      message: null,
      tools: ["search"],
      toolCount: 1,
      serverName: "fake",
      protocolVersion: "2025-06-18",
      elapsedMs: 7,
    });
    openPanel("codex");
    await renderPanel();
    expect(api.probe).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("已配置 1 · 已启用 1 · 已停用 0");
    expect(document.body.textContent).toContain("未检测 (1)");

    const search = document.querySelector<HTMLInputElement>('input[placeholder]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(search, "missing");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("没有符合筛选条件的配置");
    const button = (label: string) => [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === label,
    )!;
    await act(async () => button("刷新").click());
    expect(api.probe).not.toHaveBeenCalled();
    await act(async () => button("检测全部").click());
    expect(api.probe.mock.calls.map(([target]) => target.name)).toEqual(["gamma"]);

    await act(async () => {
      setValue.call(search, "  GAMMA  ");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("检测通过 · 1 个工具");
    expect(document.body.textContent).toContain("检测通过 (1)");
    expect(document.body.textContent).toContain("未检测 (0)");
    const filter = document.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      filter.value = "unchecked";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("没有符合筛选条件的配置");
    await act(async () => button("检测全部").click());
    expect(api.probe).toHaveBeenCalledTimes(2);

    await act(async () => useMcpPanel.getState().closePanel());
    api.probe.mockClear();
    await act(async () => openPanel("codex"));
    expect(document.body.textContent).toContain("检测通过 · 1 个工具");
    expect(api.probe).not.toHaveBeenCalled();
  });

  it("deep links the settings page at the active engine", async () => {
    openPanel("codex");
    await renderPanel();
    const manage = [...document.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "在设置中管理",
    );
    await act(async () => manage?.click());
    expect(window.location.hash).toBe("#/settings?page=mcp&engine=codex");
    expect(useMcpPanel.getState().open).toBe(false);
  });
});

describe("engine deep links", () => {
  it("parses the engine from the hash router URL", () => {
    expect(engineIdFromHash("#/settings?page=mcp&engine=qoder-cn")).toBe("qoder-cn");
    expect(engineIdFromHash("#/settings?page=mcp")).toBeNull();
    expect(engineIdFromHash("")).toBeNull();
  });

  it("writes a hash the settings page can read back", () => {
    openMcpSettings("agy");
    expect(engineIdFromHash(window.location.hash)).toBe("agy");
    openMcpSettings("agy", "  목록 & 工具#1  ");
    const params = new URLSearchParams(window.location.hash.split("?")[1]);
    expect(params.get("mcpName")).toBe("목록 & 工具#1");
  });
});
