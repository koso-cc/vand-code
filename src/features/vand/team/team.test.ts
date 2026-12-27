import { useFilesStore } from "@/features/files/store";
import { leafSources, removeAssignment } from "./dependencies";
import { applyChanges, type ChangeSet } from "./integration";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useChatStore, type ChatStore } from "@/features/chat/store";
import { EMPTY_SESSION, runRouting } from "@/features/chat/store/stream";
import { sessionKey } from "@/features/chat/store/persistence";
import { launchTeam, previewTeam, restoreTeam, skipPending, stopMember, teamKey, useTeams, type Assignment } from "./team";

vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));

const profile = { email: "test@example.invalid", expires_at: "2099-01-01", group_id: 35,
  group_name: "test", group_ids: [35, 21], group_names: ["A", "B"] };
const source = { profile, workspace: "D:/project", sessionId: "parent" };
const parent = { engine: "codex", workspacePath: source.workspace, sessionId: source.sessionId };
const key = teamKey(source);
const board = () => useTeams.getState()[key];
const tasks: Assignment[] = [{ role: "frontend", prompt: "private assignment" }, { role: "backend", prompt: "private code" }];
const base = { directory: "D:/teams", commit: "a".repeat(40) };
const send = vi.fn<ChatStore["send"]>();
const interrupt = vi.fn<ChatStore["interrupt"]>();
let created = 0;
const original = useChatStore.getState();
const root = { path: source.workspace, id: "root", name: "root", lastOpenedAt: 1, sortOrder: null, groupId: null };
function tree(n: number) {
  const branch = "vand-" + String(n).padStart(16, "0");
  return { branch, path: base.directory + "/" + branch, issue: null };
}

describe("VAND isolated team", () => {
  beforeEach(() => {
    localStorage.clear();
    created = 0;
    send.mockReset().mockImplementation(async (_, __, opts) => {
      const n = send.mock.calls.length;
      opts?.onStarted?.({ runId: "run-" + n, sessionId: "session-" + n });
    });
    interrupt.mockReset();
    useTeams.setState({}, true);
    useChatStore.setState({
      active: parent, openTabs: [parent], sessions: [], workspaces: [root],
      engines: [{ id: "codex", available: true, enabled: true, permissions: ["auto", "manual", "bypass"], supportsImages: true }],
      permission: "manual", models: { codex: "default" }, providers: { codex: "vand-auto" },
      bySession: { "codex/parent": { ...EMPTY_SESSION, requestedModel: "gpt-test", activeProvider: "vand-group-21", activeEffort: "high" } },
      drafts: { "codex/parent": "untouched" },
      send, interrupt,
      refreshWorkspaces: async () => {
        useChatStore.setState({ workspaces: [root, ...Array.from({ length: created }, (_, i) => ({
          ...root, kind: "worktree" as const, parentId: "root", id: "wt-" + i, path: tree(i + 1).path,
        }))] });
      },
    });
    vi.mocked(invoke).mockReset().mockImplementation(async <T>(cmd: string): Promise<T> => {
      if (cmd === "vand_team_base") return base as T;
      if (cmd === "vand_team_tree") return tree(++created) as T;
      if (cmd === "vand_profile") return profile as T;
      if (cmd === "vand_team_preview" || cmd === "vand_team_apply") return { token: "snapshot", files: [], blocked: false } as T;
      throw "unexpected";
    });
  });
  afterEach(() => {
    useChatStore.setState(original, true);
    useTeams.setState({}, true);
    runRouting.clear();
    localStorage.clear();
  });
  it("starts two background sessions at the same commit without moving focus or leaking the draft", async () => {
    const plan = await previewTeam(source);
    expect(plan).toMatchObject({ ...base, provider: "vand-group-21", groupName: "B", permission: "manual" });
    expect(created).toBe(0);
    const first = launchTeam(source, plan, tasks);
    await expect(launchTeam(source, plan, tasks)).rejects.toBe("busy");
    await first;
    expect(send).toHaveBeenCalledTimes(2);
    for (const [i, call] of send.mock.calls.entries()) {
      expect(call[0]).toBe(tasks[i].prompt);
      expect(call[2]?.permissionSnapshot).toBe("manual");
      expect(call[3]).toEqual({ model: "gpt-test", effort: "high", provider: "vand-group-21", sessionId: null,
        engine: "codex", workspacePath: tree(i + 1).path });
    }
    expect(useChatStore.getState().active).toBe(parent);
    expect(useChatStore.getState().drafts["codex/parent"]).toBe("untouched");
    expect(board().rows.map(r => r.sessionId)).toEqual(["session-1", "session-2"]);
    expect(restoreTeam(key)?.runId).toEqual(board().runId);
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "vand_team_tree").map(([, args]) => args)).toEqual(
      tasks.map(() => ({ workspace: source.workspace, email: profile.email, commit: base.commit, runId: board().runId })),
    );
    expect(localStorage.getItem(key)).not.toMatch(/private|run-1/);
    expect(restoreTeam(key)?.rows[0].status).toBe("unknown");
    expect(restoreTeam(teamKey({ ...source, profile: { ...profile, email: "other" } }))).toBeUndefined();
  });
  it("keeps an early terminal receipt and late session id, ignoring late starts and duplicates", async () => {
    send.mockImplementationOnce(async (_, __, opts) => {
      opts!.onRunUpdate!("early", "native", "completed");
      opts!.onStarted!({ runId: "early", sessionId: null });
      opts!.onRunUpdate!("early", null, "failed");
    });
    await launchTeam(source, await previewTeam(source), tasks);
    expect(board().rows[0]).toMatchObject({ status: "completed", sessionId: "native" });
    expect(restoreTeam(key)?.rows[0].status).toBe("completed");
  });
  it("attaches a late ACK id without resurrecting a completed task", async () => {
    send.mockImplementationOnce(async (_, __, opts) => {
      opts!.onRunUpdate!("early", null, "completed");
      opts!.onStarted!({ runId: "early", sessionId: "actual-thread" });
    });
    await launchTeam(source, await previewTeam(source), tasks);
    expect(board().rows[0]).toMatchObject({ status: "completed", sessionId: "actual-thread" });
  });
  it("rejects stale routes without creating directories, and caps full access", async () => {
    useChatStore.setState({ permission: "bypass" });
    const plan = await previewTeam(source);
    expect(plan.permission).toBe("auto");
    useChatStore.setState({ permission: "manual" });
    await expect(launchTeam(source, plan, tasks)).rejects.toBe("route");
    expect(created).toBe(0);
    await expect(previewTeam({ ...source, profile: { ...profile, group_ids: [35] } })).rejects.toBe("route");
  });
  it("does not send a partial batch after a failed checkout or changed account", async () => {
    const plan = await previewTeam(source);
    vi.mocked(invoke).mockResolvedValueOnce(tree(1)).mockResolvedValueOnce({ ...tree(2), issue: "checkout" });
    await launchTeam(source, plan, tasks);
    expect(board().rows.map(r => r.status)).toEqual(["cancelled", "failed"]);
    expect(board().rows[1].tree?.path).toBe(tree(2).path);
    vi.mocked(invoke).mockResolvedValueOnce(tree(3)).mockResolvedValueOnce(tree(4)).mockResolvedValueOnce(null);
    await launchTeam(source, plan, tasks);
    expect(board().rows[1].issue).toBe("account");
    expect(send).not.toHaveBeenCalled();
  });
  it("can skip unprepared work and never stops another run", async () => {
    const launch = launchTeam(source, await previewTeam(source), tasks);
    skipPending(key, 1);
    await launch;
    expect(created).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    const member = board().rows[0];
    runRouting.set("run-1", "codex/parent");
    await expect(stopMember(source.workspace, member)).rejects.toBe("stale");
    expect(interrupt).not.toHaveBeenCalled();
    runRouting.set("run-1", sessionKey("codex", "session-1", member.tree!.path));
    await stopMember(source.workspace, member);
    expect(interrupt).toHaveBeenCalledWith(expect.objectContaining({ workspacePath: member.tree!.path }), "run-1");
  });
  it("keeps the other session running after one send fails", async () => {
    send.mockRejectedValueOnce(new Error("private"));
    await launchTeam(source, await previewTeam(source), tasks);
    expect(board().rows.map(r => r.status)).toEqual(["failed", "running"]);
    expect(localStorage.getItem(key)).not.toContain("private");
  });

  const joint: Assignment = { role: "tests", prompt: "Combined tests", dependsOn: [0, 1] };
  const finish = (n: number, status: "completed" | "failed" | "cancelled" = "completed") =>
    send.mock.calls[n - 1][2]?.onRunUpdate?.("run-" + n, "session-" + n, status);

  it("respects the dependency barrier and sends once after inheriting changes", async () => {
    await launchTeam(source, await previewTeam(source), [...tasks, joint]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(board().rows[2].status).toBe("waiting");
    expect(restoreTeam(key)?.rows[2].status).toBe("unknown");
    finish(2);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
    finish(1);
    finish(1);
    finish(2);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2][3]?.workspacePath).toBe(tree(3).path);
    expect(invoke).toHaveBeenCalledWith("vand_team_apply", {
      workspace: source.workspace, email: profile.email, branches: [tree(1).branch, tree(2).branch],
      destination: tree(3).branch, token: "snapshot", commit: base.commit,
    });
    expect(board().rows[2].status).toBe("running");
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "vand_team_apply")).toHaveLength(1);
    expect(localStorage.getItem(key)).not.toMatch(/Combined tests|snapshot/);
  });

  it.each(["failed", "cancelled"] as const)("propagates %s down the chain while preserving parallel tasks", async status => {
    await launchTeam(source, await previewTeam(source), [...tasks, joint, { ...joint, dependsOn: [2] }]);
    finish(1, status);
    expect(board().rows.map(r => r.status)).toEqual([status, "running", "cancelled", "cancelled"]);
    finish(2);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never dispatches a skipped waiting member or its descendants", async () => {
    await launchTeam(source, await previewTeam(source), [...tasks, joint, { ...joint, dependsOn: [2] }]);
    skipPending(key, 2);
    finish(1); finish(2);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(2);
    expect(board().rows[3].issue).toBe("blocked");
  });

  it("uses a selected model and billing route per task and rejects stale or unauthorized options", async () => {
    const route = { model: "other-model", provider: "vand-group-35", groupName: "A" };
    const offers = [{ route, scope: JSON.stringify([profile.email, profile.expires_at, [21, 35]]) }];
    const plan = await previewTeam(source);
    await expect(launchTeam(source, plan, [{ ...tasks[0], route }, tasks[1]], [])).rejects.toBe("route");
    await expect(launchTeam(source, plan, [{ ...tasks[0], route: { ...route, provider: "vand-group-99" } }, tasks[1]], offers)).rejects.toBe("route");
    expect(created).toBe(0);
    await launchTeam(source, plan, [{ ...tasks[0], route }, tasks[1]], offers);
    expect(send.mock.calls[0][3]).toMatchObject({ model: route.model, provider: route.provider });
    expect(send.mock.calls[1][3]).toMatchObject({ model: plan.model, provider: plan.provider });
    expect(restoreTeam(key)?.rows[0]).toMatchObject(route);
  });

  it("blocks dependent requests on conflicts and never applies partial changes", async () => {
    await launchTeam(source, await previewTeam(source), [...tasks, joint]);
    const originalInvoke = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async <T>(cmd: string) => {
      if (cmd === "vand_team_preview") return { token: "snapshot", files: [], blocked: true } as T;
      return await originalInvoke(cmd) as T;
    });
    finish(1); finish(2);
    await vi.waitFor(() => expect(board().rows[2].issue).toBe("conflicts"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "vand_team_apply")).toBe(false);
  });

  it("never dispatches pending requests after an account switch", async () => {
    await launchTeam(source, await previewTeam(source), [...tasks, joint]);
    vi.mocked(invoke).mockResolvedValue(null);
    finish(2); finish(1);
    await vi.waitFor(() => expect(board().rows[2].issue).toBe("account"));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("refuses cycles, forward edges, duplicate and fractional indices before checkout", async () => {
    const preview = await previewTeam(source);
    for (const dependsOn of [[1], [0, 0], [-1], [0.5], [2]]) {
      await expect(launchTeam(source, preview, [tasks[0], { ...tasks[1], dependsOn }])).rejects.toBe("route");
    }
    expect(created).toBe(0);
  });

  it("renumbers surviving edges and prevents redundant copies of a changed upstream file", () => {
    const rows = [...tasks, joint, { ...joint, dependsOn: [0, 1, 2] }];
    expect(leafSources(rows, [0, 1, 2, 3])).toEqual([3]);
    expect(leafSources(rows, [0, 1, 2])).toEqual([2]);
    const next = removeAssignment(rows, 1);
    expect(next[1].dependsOn).toEqual([0]);
    expect(next[2].dependsOn).toEqual([0, 1]);
  });

  it("checks editor state on confirmation and refuses mismatched tokens", async () => {
    await launchTeam(source, await previewTeam(source), tasks);
    finish(1); finish(2);
    const snapshot: ChangeSet = { token: "token", blocked: false, files: [
      { path: "notes.md", diff: "+demo", kind: "add", conflict: null, branches: [tree(1).branch] }
    ] };
    const before = useFilesStore.getState().dirtyPaths;
    useFilesStore.setState({ dirtyPaths: { ...before, [source.workspace + "/notes.md"]: true } });
    try {
      await expect(applyChanges(source, board(), [0], snapshot)).rejects.toBe("unsavedFile");
      expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "vand_team_apply")).toBe(false);
    } finally { useFilesStore.setState({ dirtyPaths: before }); }
    await expect(applyChanges(source, board(), [0], { ...snapshot, files: [] })).rejects.toBe("applyError");
  });
});
