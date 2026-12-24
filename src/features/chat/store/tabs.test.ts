import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { ipc, type Message, type PlanReview } from "@/lib/ipc";
import { deriveActiveMonitorItems, selectActiveMonitorStatuses } from "../active-monitor";
import { handleEngineEvents, type EngineEventDeps } from "./engine-events";
import type { ActiveSession } from "./persistence";
import { EMPTY_SESSION, type SessionState } from "./stream";
import { dropComposerState, NO_ATTACHMENT_MOVES } from "./attachments";
import { createTabActions } from "./tabs";
import type { ChatStore } from "./types";
import { resolveLaunchModel, resolveSessionProvider } from "./stream";
import { projectRoute, setProjectModel, setProjectRoute } from "@/features/vand/sessionRouting";

const vand = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(), invoke: vand.invoke,
}));

function makeTab(id: string): ActiveSession {
  return { engine: "omp", sessionId: id, workspacePath: "/ws" };
}

function makeSession(chars: number): SessionState {
  const messages: Message[] = [
    {
      seq: 1,
      role: "tool",
      text: "bash",
      ts: null,
      result: "x".repeat(chars),
    },
  ];
  return { ...EMPTY_SESSION, messages };
}

function setup(tabs: ActiveSession[], bySession: Record<string, SessionState>) {
  const store = createStore<ChatStore>(() => ({
    openTabs: tabs,
    active: tabs[0] ?? null,
    activeEngine: "omp",
    workspaces: [],
    sessions: [],
    engines: [],
    bySession,
    pendingPlanReviewsByKey: {},
    streamingByKey: {},
    retryingByKey: {},
    drafts: {},
    composerAttachments: {},
    composerAttachmentMoves: NO_ATTACHMENT_MOVES,
    unseen: {},
    providers: {},
    models: {},
    efforts: {},
    workspaceDefaultEngines: {},
    sessionContributions: {},
    selectSession: vi.fn(async () => {}),
    setAppSettings: vi.fn(),
  }) as unknown as ChatStore);

  const actions = createTabActions({
    set: store.setState,
    get: store.getState,
  });
  store.subscribe(actions.onClosedTabChange);
  store.setState(actions);
  return { store, actions };
}

describe("closedTabCache eviction", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps a finished Codex turn's approval visible after four more closes, until the plan settles", () => {
    vi.spyOn(ipc, "rescanSessions").mockResolvedValue(undefined);
    const tabs = ["plan", "s1", "s2", "s3", "s4"].map((id) => ({ ...makeTab(id), engine: "codex" }));
    const { store, actions } = setup(tabs, Object.fromEntries(tabs.map((tab) => [`codex/${tab.sessionId}`, makeSession(10)])));
    const record: PlanReview = {
      planId: "p-1", revision: 2, status: "awaiting_review", engine: "codex", sessionId: "plan", workspacePath: "/ws",
      runId: "plan-run", title: "Review design", content: "# Design", contentHash: "hash", complete: true,
      reviewKind: "next_turn", nativePlanId: "item-1", execPermission: "auto", execution: "not_started",
      decisionIntentAt: null, appliedAt: null, createdAt: 1, updatedAt: 1, supersededBy: null,
    };
    const deps: EngineEventDeps = {
      set: store.setState,
      get: store.getState,
      drainQueue: vi.fn(),
      markUnseenIfBackground: vi.fn(),
      upsertSessionMeta: vi.fn(),
    };
    const event = { runId: "plan-run", sessionId: "plan", engine: "codex" };
    handleEngineEvents([
      { ...event, seq: 1, kind: "done", data: { usage: null } },
      { ...event, seq: 2, kind: "plan_review", data: record },
    ], deps);

    for (const tab of tabs) {
      actions.closeTab(tab.engine, tab.sessionId, tab.workspacePath);
      expect(selectActiveMonitorStatuses(store.getState())).toEqual({ "codex/plan": "plan" });
    }
    const state = store.getState();
    expect(state.openTabs).toEqual([]);
    expect(state.bySession["codex/plan"]).toBeUndefined();
    expect(deriveActiveMonitorItems(state, selectActiveMonitorStatuses(state))).toMatchObject([
      { key: "codex/plan", status: "plan", workspaceName: "ws" },
    ]);

    handleEngineEvents([
      { ...event, seq: 3, kind: "plan_review_settled", data: { planId: "p-1", revision: 1, status: "expired" } },
    ], deps);
    expect(selectActiveMonitorStatuses(store.getState())).toEqual({ "codex/plan": "plan" });
    handleEngineEvents([
      { ...event, seq: 4, kind: "plan_review_settled", data: { planId: "p-1", revision: 2, status: "expired" } },
    ], deps);
    expect(selectActiveMonitorStatuses(store.getState())).toEqual({});
    expect(store.getState().bySession["codex/plan"]).toBeUndefined();
  });

  it("includes delegation history in the budget, preserving pending input and actionable cards", () => {
    const question: Message = {
      seq: 2, role: "question", text: "choose", ts: null,
      question: { status: "pending", runId: "q", requestId: "1", questions: [] },
    };
    const queue = [{ id: "next", text: "next", images: ["image"], queuedAt: 0 }];
    const session = {
      ...makeSession(1), subagentHistory: makeSession(8_000_000).messages,
      interrupted: true, queue, requestedModel: "model",
    };
    session.messages.push(question);
    const { store, actions } = setup([makeTab("s1")], { "omp/s1": session });
    actions.closeTab("omp", "s1", "/ws");
    expect(store.getState().bySession["omp/s1"]).toMatchObject({
      historyEvicted: true, messages: [question], subagentHistory: [],
      queue, interrupted: true, requestedModel: "model",
    });
  });

  it("keeps an unsent queue even without any pending cards", () => {
    const queue = [{ id: "1", text: "draft", images: [], queuedAt: 0 }];
    const { store, actions } = setup([makeTab("s1")], { "omp/s1": { ...makeSession(8_000_000), queue } });
    actions.closeTab("omp", "s1", "/ws");
    expect(store.getState().bySession["omp/s1"]).toMatchObject({ historyEvicted: true, messages: [], queue });
  });

  it("keeps shared native history until the last workspace tab closes", () => {
    const session = makeSession(8_000_000);
    const { store, actions } = setup([makeTab("s1"), { ...makeTab("s1"), workspacePath: "/other" }],
      { "omp/s1": session });
    const cancel = vi.fn();
    store.setState({ cancelSubagentStatusRefresh: cancel });
    actions.closeTab("omp", "s1", "/other");
    expect(store.getState().bySession["omp/s1"]).toBe(session);
    expect(cancel).not.toHaveBeenCalled();
    actions.closeTab("omp", "s1", "/ws");
    expect(store.getState().bySession["omp/s1"]).toBeUndefined();
    expect(cancel).toHaveBeenCalledExactlyOnceWith("omp/s1");
  });

  it("counts closed histories even when an engine refresh has already retired their attachments", () => {
    const tabs = ["a", "b", "c", "d", "e"].map(makeTab);
    const { store, actions } = setup(tabs, Object.fromEntries(tabs.map((tab) =>
      [`omp/${tab.sessionId}`, makeSession(10)])));
    actions.closeTab("omp", "a", "/ws");
    store.setState((s) => ({ ...dropComposerState(s, ["omp/a"]), archivedSessionKeys: { "omp/a": true } }));
    for (const tab of tabs.slice(1)) actions.closeTab("omp", tab.sessionId, "/ws");
    expect(Object.keys(store.getState().bySession)).toEqual(["omp/b", "omp/c", "omp/d", "omp/e"]);
  });

  it("does not re-price growing messages per delta and rechecks the count once all turns settle", async () => {
    const tabs = Array.from({ length: 6 }, (_, i) => makeTab(String(i)));
    const bySession = Object.fromEntries(tabs.map(({ sessionId }) =>
      ["omp/" + sessionId, { ...makeSession(10), streaming: true }]));
    const { store, actions } = setup(tabs, bySession);
    for (const tab of tabs) actions.closeTab(tab.engine, tab.sessionId, tab.workspacePath);
    expect(Object.keys(store.getState().bySession)).toHaveLength(6);
    const toJSON = vi.fn(() => "argument");
    for (let i = 0; i < 10; i++) {
      const messages = [{ ...bySession["omp/5"].messages[0], args: { toJSON }, text: String(i) }];
      store.setState({ bySession: { ...bySession, "omp/5": { ...bySession["omp/5"], messages } } });
      await Promise.resolve();
    }
    expect(toJSON).not.toHaveBeenCalled();
    for (const key of Object.keys(bySession).reverse()) {
      store.setState(s => ({ bySession: { ...s.bySession, [key]: { ...s.bySession[key], streaming: false } } }));
    }
    await Promise.resolve();
    expect(Object.keys(store.getState().bySession)).toEqual(["omp/2", "omp/3", "omp/4", "omp/5"]);
    expect(toJSON).toHaveBeenCalledTimes(1);
  });

  it("evicts oversized closed sessions beyond the byte budget even below count limit", () => {
    const tabs = [makeTab("s1"), makeTab("s2"), makeTab("s3")];
    const bySession: Record<string, SessionState> = {
      "omp/s1": makeSession(5_000_000),
      "omp/s2": makeSession(5_000_000),
      "omp/s3": makeSession(1_000),
    };
    const { store, actions } = setup(tabs, bySession);

    actions.closeTab("omp", "s1", "/ws");
    expect(store.getState().bySession["omp/s1"]).toBeDefined();

    // Closing s2 pushes cached closed sessions over 8M chars -> oldest (s1) evicted
    actions.closeTab("omp", "s2", "/ws");
    expect(store.getState().bySession["omp/s1"]).toBeUndefined();
    expect(store.getState().bySession["omp/s2"]).toBeDefined();
  });

  it("keeps streaming closed tabs out of byte eviction", () => {
    const tabs = [makeTab("s1"), makeTab("s2"), makeTab("s3"), makeTab("s4")];
    const bySession: Record<string, SessionState> = {
      "omp/s1": makeSession(5_000_000),
      "omp/s2": makeSession(2_000_000),
      "omp/s3": makeSession(2_000_000),
      "omp/s4": makeSession(1_000),
    };
    const { store, actions } = setup(tabs, bySession);
    store.setState({ streamingByKey: { "omp/s1": true } });

    actions.closeTab("omp", "s1", "/ws");
    actions.closeTab("omp", "s2", "/ws");
    expect(store.getState().bySession["omp/s1"]).toBeDefined();
    expect(store.getState().bySession["omp/s2"]).toBeDefined();

    // Closing s3 (2M) pushes total past 8M -> skips streaming s1 and evicts s2
    actions.closeTab("omp", "s3", "/ws");
    expect(store.getState().bySession["omp/s1"]).toBeDefined();
    expect(store.getState().bySession["omp/s2"]).toBeUndefined();
    expect(store.getState().bySession["omp/s3"]).toBeDefined();
  });
});

describe("OMP ACP daemon prewarm and close lifecycle", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("prewarms on new OMP chat, session switch, and closes session on tab close", () => {
    const prewarm = vi.spyOn(ipc, "prewarmOmpSession").mockResolvedValue(undefined);
    const closeOmp = vi.spyOn(ipc, "closeOmpSession").mockResolvedValue(undefined);
    const tabs = [makeTab("s1"), makeTab("s2")];
    const { actions } = setup(tabs, {
      "omp/s2": { ...EMPTY_SESSION, requestedModel: "relay/model", activeModel: "renamed-code" },
    });

    actions.focusTab("omp", "s2", "/ws");
    expect(prewarm).toHaveBeenCalledWith(
      expect.objectContaining({ workspacePath: "/ws", sessionId: "s2", model: "relay/model" }),
    );

    prewarm.mockClear();
    actions.startNewChat("/ws", "omp");
    expect(prewarm).toHaveBeenCalledWith(
      expect.objectContaining({ workspacePath: "/ws", sessionId: null }),
    );

    actions.closeTab("omp", "s1", "/ws");
    expect(closeOmp).toHaveBeenCalledWith("s1");
  });
});

describe("VAND project defaults on new chats", () => {
  const email = "first@example.org";
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vand.invoke.mockReset().mockResolvedValue({ email, group_ids: [35, 21] });
  });

  it.each([35, null])("applies a saved model and group %s to a newly created Codex tab", async (groupId) => {
    setProjectRoute("/ws", email, { model: "project-model", groupId });
    const { store, actions } = setup([], {});
    store.setState({ providers: { codex: "vand-group-99" } });
    await actions.startNewChat("/ws", "codex");
    const tab = store.getState().active!;
    expect(resolveLaunchModel(tab, undefined, "global-model")).toBe("project-model");
    expect(resolveSessionProvider(tab, undefined, "vand-group-99"))
      .toBe(groupId === null ? "vand-auto" : "vand-group-35");
    expect(JSON.parse(localStorage.getItem("ccgui-next.openTabs:v1")!)).toEqual([tab]);
  });

  it("applies a legacy model while preserving the original group inheritance", () => {
    setProjectModel("/ws", "legacy-model");
    const { store, actions } = setup([], {});
    store.setState({ providers: { codex: "vand-group-21" } });
    actions.startNewChat("/ws", "codex");
    const tab = store.getState().active!;
    expect(tab.model).toBe("legacy-model");
    expect(tab.provider).toBeUndefined();
    expect(resolveSessionProvider(tab, undefined, store.getState().providers.codex)).toBe("vand-group-21");
    expect(vand.invoke).not.toHaveBeenCalled();
  });

  it("keeps pending and native sessions unchanged when the project default changes", async () => {
    const pending = { engine: "codex", workspacePath: "/ws", sessionId: null, model: "chosen", provider: "vand-group-21" };
    const saved = { engine: "codex", workspacePath: "/ws", sessionId: "saved", model: "old" };
    const session = { ...EMPTY_SESSION, activeProvider: "vand-group-21", requestedModel: "old" };
    const { store, actions } = setup([pending, saved], { "codex/saved": session });
    setProjectRoute("/ws", email, { model: "new-default", groupId: 35 });
    await actions.startNewChat("/ws", "codex");
    expect(store.getState().active).toBe(pending);
    expect(store.getState().openTabs).toEqual([pending, saved]);
    expect(store.getState().bySession["codex/saved"]).toBe(session);
    expect(vand.invoke).not.toHaveBeenCalled();
  });

  it("reads the current account before applying its own default", async () => {
    setProjectRoute("/ws", email, { model: "first-model", groupId: 35 });
    setProjectRoute("/ws", "second@example.org", { model: "second-model", groupId: 21 });
    vand.invoke.mockResolvedValue({ email: "second@example.org", group_ids: [21] });
    const { store, actions } = setup([], {});
    await actions.startNewChat("/ws", "codex");
    expect(store.getState().active).toMatchObject({ model: "second-model", provider: "vand-group-21" });
    expect(projectRoute("/ws", email)).toEqual({ model: "first-model", groupId: 35 });
  });

  it("keeps another account's unauthorized default out of a new session", async () => {
    setProjectRoute("/ws", email, { model: "first-model", groupId: 35 });
    vand.invoke.mockResolvedValue({ email: "second@example.org", group_ids: [21] });
    const { store, actions } = setup([], {});
    await actions.startNewChat("/ws", "codex");
    expect(store.getState().active).toEqual({ engine: "codex", sessionId: null, workspacePath: "/ws" });
  });

  it("retains a revoked fixed group for explicit correction", async () => {
    setProjectRoute("/ws", email, { model: "project-model", groupId: 35 });
    vand.invoke.mockResolvedValue({ email, group_ids: [21] });
    const { store, actions } = setup([], {});
    await actions.startNewChat("/ws", "codex");
    expect(store.getState().active).toMatchObject({ model: "project-model", provider: "vand-group-35" });
  });

  it("uses a blocked route when a saved group's data or the account lookup fails", async () => {
    setProjectRoute("/ws", email, { model: "project-model", groupId: 35 });
    const key = "vand.projectRoute.v2." + encodeURIComponent("/ws") + ":" + encodeURIComponent(email);
    localStorage.setItem(key, JSON.stringify({ model: "project-model" }));
    const { store, actions } = setup([], {});
    await actions.startNewChat("/ws", "codex");
    expect(store.getState().active?.provider).toBe("vand-group-invalid");
    vand.invoke.mockRejectedValue(new Error("IPC unavailable"));
    const other = setup([], {});
    await other.actions.startNewChat("/ws", "codex");
    expect(other.store.getState().active?.provider).toBe("vand-group-invalid");
  });

  it("leaves other projects and engines on their existing new-chat behavior", async () => {
    setProjectRoute("/ws", email, { model: "project-model", groupId: 35 });
    const { store, actions } = setup([], {});
    await actions.startNewChat("/other", "codex");
    expect(store.getState().active).toEqual({ engine: "codex", sessionId: null, workspacePath: "/other" });
    await actions.startNewChat("/ws", "claude");
    expect(store.getState().active).toEqual({ engine: "claude", sessionId: null, workspacePath: "/ws" });
    expect(vand.invoke).not.toHaveBeenCalled();
  });

  it("ignores a late account response after the user navigates elsewhere", async () => {
    setProjectRoute("/ws", email, { model: "project-model", groupId: 35 });
    let resolveProfile!: (value: unknown) => void;
    vand.invoke.mockImplementation(() => new Promise((resolve) => { resolveProfile = resolve; }));
    const { store, actions } = setup([], {});
    const opened = vi.fn();
    const task = actions.startNewChat("/ws", "codex", opened);
    const elsewhere = makeTab("elsewhere");
    store.setState({ active: elsewhere, openTabs: [elsewhere] });
    resolveProfile({ email, group_ids: [35] });
    await task;
    expect(store.getState().active).toBe(elsewhere);
    expect(store.getState().openTabs).toEqual([elsewhere]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("honors the latest new-chat request even when account responses arrive out of order", async () => {
    setProjectRoute("/ws", email, { model: "project-model", groupId: 35 });
    setProjectRoute("/other", email, { model: "other-model", groupId: 21 });
    const replies: ((value: unknown) => void)[] = [];
    vand.invoke.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    const { store, actions } = setup([], {});
    const first = actions.startNewChat("/ws", "codex");
    const second = actions.startNewChat("/other", "codex");
    replies[0]({ email });
    await first;
    expect(store.getState().active).toBeNull();
    replies[1]({ email });
    await second;
    expect(store.getState().openTabs).toEqual([
      { engine: "codex", sessionId: null, workspacePath: "/other", model: "other-model", provider: "vand-group-21" },
    ]);
  });
});
