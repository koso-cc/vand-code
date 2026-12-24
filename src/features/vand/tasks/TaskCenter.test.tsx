import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { sessionKey, type ActiveSession } from "@/features/chat/store/persistence";
import { EMPTY_SESSION, runRouting, type SessionState } from "@/features/chat/store/stream";
import i18n from "@/lib/i18n";
import { ipc, type Workspace } from "@/lib/ipc";
import { listReviews, type ReviewTask } from "../review/api";
import { TaskCenter } from "./TaskCenter";
import { supportsWindowsVandOperations } from "../platform";

const events = vi.hoisted(() => new EventTarget());
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, callback: EventListener) => {
    events.addEventListener(name, callback);
    return () => events.removeEventListener(name, callback);
  },
}));
vi.mock("../review/api", () => ({ listReviews: vi.fn() }));
vi.mock("../platform", () => ({ supportsWindowsVandOperations: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function project(id: string, path = "D:/projects/" + id): Workspace {
  return { id, path, name: id, lastOpenedAt: null, sortOrder: null, groupId: null };
}

const alpha = project("Alpha");
const beta = project("Beta");
const local: ActiveSession = { engine: "codex", sessionId: "current", workspacePath: alpha.path };
const background: ActiveSession = { engine: "codex", sessionId: "background", workspacePath: beta.path };
const localKey = sessionKey(local.engine, local.sessionId, local.workspacePath);
const backgroundKey = sessionKey(background.engine, background.sessionId, background.workspacePath);
const initialChat = useChatStore.getState();
const time = 1_790_000_000_000;
const first = { id: "first", text: "PRIVATE QUEUED SECRET", images: ["data:private"], queuedAt: time };
const second = { ...first, id: "second", queuedAt: time + 1_000 };
const archive: ReviewTask = {
  id: "record-id", sessionId: "source-thread", startedAt: time, endedAt: time + 2_000,
  model: "PRIVATE MODEL", status: "completed", partial: false,
  files: [{ path: "PRIVATE FILE", kind: "modified", added: 1, removed: 1, decision: "pending", reason: null }],
};

let host: HTMLDivElement;
let root: Root;

function seed(key: string, state: Partial<SessionState>) {
  useChatStore.setState((current) => ({ bySession: {
    ...current.bySession, [key]: { ...EMPTY_SESSION, ...current.bySession[key], ...state },
  } }));
}

async function render(account = "first-account", sessionId: string | null = local.sessionId) {
  await act(async () => root.render(<TaskCenter key={account} workspace={alpha.path} sessionId={sessionId} />));
}

function dialog() {
  return document.body.querySelector<HTMLElement>('[role="dialog"]')!;
}

function button(label: string, scope: ParentNode = dialog()) {
  const target = [...scope.querySelectorAll("button")].find((node) =>
    !node.closest("[hidden]") && (node.textContent?.trim() === label || node.getAttribute("aria-label") === label));
  if (!target) throw new Error("No visible button named " + label);
  return target;
}

async function click(label: string, scope?: ParentNode) {
  await act(async () => button(label, scope).click());
}

function row(title: string) {
  const match = [...dialog().querySelectorAll("li")].find((node) => node.textContent?.includes(title));
  if (!match) throw new Error("No task row named " + title);
  return match;
}

async function filter(index: number, value: string) {
  const select = dialog().querySelectorAll("select")[index];
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.mocked(supportsWindowsVandOperations).mockReturnValue(true);
  vi.mocked(listReviews).mockReset().mockResolvedValue([]);
  await i18n.changeLanguage("zh");
  runRouting.clear();
  useChatStore.setState({
    ...initialChat, workspaces: [alpha, beta], workspaceAliases: {}, active: local, openTabs: [local, background],
    bySession: {}, sessions: [], refreshSessionUsage: vi.fn().mockResolvedValue(undefined),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  runRouting.clear();
  useChatStore.setState(initialChat, true);
});

describe("TaskCenter", () => {
  it("keeps the live queue available on macOS without fetching archives", async () => {
    vi.mocked(supportsWindowsVandOperations).mockReturnValue(false);
    const macProject = project("mac", "/Users/dev/Projects/Mac");
    const session = { ...local, workspacePath: macProject.path };
    useChatStore.setState({ workspaces: [macProject], active: session, openTabs: [session] });
    seed(sessionKey(session.engine, session.sessionId, session.workspacePath), { queue: [first] });
    await act(async () => root.render(<TaskCenter workspace={macProject.path} sessionId={session.sessionId} />));
    await act(async () => host.querySelector("button")!.click());
    expect(row("排队任务 #1")).toBeTruthy();
    expect([...dialog().querySelectorAll("select")][1].querySelector('option[value="completed"]')).toBeNull();
    expect(listReviews).not.toHaveBeenCalled();
  });
  it("loads only the current archive on open and fetches known local projects in bounded batches", async () => {
    useChatStore.setState({ workspaces: [alpha, beta, ...["C", "D", "E", "F", "G"].map((id) => project(id)),
      project("Duplicate", "d:\\PROJECTS\\ALPHA\\"), project("UNC", "\\\\server\\share"),
      { ...project("WSL"), meta: { wsl: { distro: "test" } } },
    ] });
    await render();
    expect(listReviews).not.toHaveBeenCalled();
    await click("任务中心", host);
    expect(listReviews).toHaveBeenCalledExactlyOnceWith(alpha.path);
    expect(dialog().textContent).toContain("已加载 1 / 7 个项目的归档");
    await click("加载更多项目归档");
    expect(listReviews).toHaveBeenCalledTimes(5);
    await click("加载更多项目归档");
    expect(listReviews).toHaveBeenCalledTimes(7);
    await act(async () => { events.dispatchEvent(new Event("vand-reviews-changed")); });
    expect(listReviews).toHaveBeenCalledTimes(8);
    expect(listReviews).toHaveBeenLastCalledWith(alpha.path);
  });

  it("renders the trigger as a direct child and closes with Escape", async () => {
    await render();
    const trigger = button("任务中心", host);
    expect(trigger.parentElement).toBe(host);
    trigger.focus();
    await click("任务中心", host);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(dialog()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("combines and filters live tasks and archives, and opens the original conversation", async () => {
    const focus = vi.spyOn(useChatStore.getState(), "focusTab").mockImplementation(() => {});
    vi.mocked(listReviews).mockImplementation(async (path) => path === beta.path ? [archive] : []);
    seed(backgroundKey, { queue: [first] });
    await render();
    await click("任务中心", host);
    expect(row("排队任务 #1").textContent).toContain("Beta");
    await filter(0, beta.path.toLowerCase());
    expect(listReviews).toHaveBeenLastCalledWith(beta.path);
    expect(row("归档任务").textContent).toContain("记录了 1 个文件");
    expect(row("归档任务").textContent).toContain("2 秒");
    expect(dialog().textContent).not.toContain("PRIVATE");
    await filter(1, "completed");
    expect(dialog().textContent).not.toContain("排队任务");
    await click("打开会话", row("归档任务"));
    expect(focus).toHaveBeenCalledExactlyOnceWith("codex", archive.sessionId, beta.path);
    expect(dialog()).toBeNull();
  });

  it("removes only the confirmed queued item from its background conversation", async () => {
    seed(localKey, { queue: [second] });
    seed(backgroundKey, { queue: [first, second] });
    await render();
    await click("任务中心", host);
    await filter(0, beta.path.toLowerCase());
    const action = button("取消排队…", row("排队任务 #2"));
    action.focus();
    await act(async () => action.click());
    expect(document.activeElement).toBe(button("取消"));
    expect(useChatStore.getState().bySession[backgroundKey].queue).toEqual([first, second]);
    await act(async () => {
      useChatStore.getState().moveQueued(second.id, "down", backgroundKey);
    });
    await click("移出队列");
    const state = useChatStore.getState();
    expect(state.bySession[backgroundKey].queue).toEqual([first]);
    expect(state.bySession[localKey].queue).toEqual([second]);
    expect(dialog().textContent).toContain("排队任务已移除");
  });

  it("refuses a queued item which drained before confirmation", async () => {
    seed(backgroundKey, { queue: [first, second] });
    await render();
    await click("任务中心", host);
    await click("取消排队…", row("排队任务 #1"));
    await act(async () => seed(backgroundKey, { streaming: true, queue: [second] }));
    await click("移出队列");
    expect(useChatStore.getState().bySession[backgroundKey].queue).toEqual([second]);
    expect(dialog().textContent).toContain("所选任务已变化或结束");
  });

  it("stops a single background run through the real interrupt action and keeps its queue", async () => {
    const stop = vi.spyOn(ipc, "interruptSession").mockResolvedValue(true);
    runRouting.set("run-selected", backgroundKey);
    runRouting.set("run-unrelated", localKey);
    seed(backgroundKey, { streaming: true, turnStartedAt: time, queue: [first] });
    await render();
    await click("任务中心", host);
    await click("停止任务…", row("运行任务"));
    expect(stop).not.toHaveBeenCalled();
    const confirm = button("停止任务");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(stop).toHaveBeenCalledExactlyOnceWith("run-selected");
    expect(runRouting.has("run-unrelated")).toBe(true);
    const state = useChatStore.getState().bySession[backgroundKey];
    expect(state.streaming).toBe(false);
    expect(state.queue).toEqual([first]);
  });

  it("checks the run again after confirmation and refuses missing or ambiguous identities", async () => {
    const stop = vi.spyOn(ipc, "interruptSession").mockResolvedValue(true);
    runRouting.set("old-launch", backgroundKey);
    seed(backgroundKey, { streaming: true, turnStartedAt: time });
    await render();
    await click("任务中心", host);
    await click("停止任务…", row("运行任务"));
    await act(async () => {
      runRouting.delete("old-launch");
      runRouting.set("replacement", backgroundKey);
      seed(backgroundKey, { turnStartedAt: time + 1 });
    });
    await click("停止任务");
    expect(stop).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain("所选任务已变化或结束");
    await act(async () => {
      runRouting.set("second-run", backgroundKey);
      seed(backgroundKey, { streaming: true });
    });
    expect(button("停止任务…", row("运行任务")).disabled).toBe(true);
  });

  it("drops the prior account's late results and localizes the controls", async () => {
    let resolve!: (rows: ReviewTask[]) => void;
    vi.mocked(listReviews).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    await render();
    await click("任务中心", host);
    await render("different-account");
    await click("任务中心", host);
    await act(async () => resolve([archive]));
    expect(dialog().textContent).not.toContain("归档任务");
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(dialog().getAttribute("aria-label")).toBe("Task center");
    await act(async () => { await i18n.changeLanguage("ko"); });
    expect(dialog().textContent).toContain("모든 프로젝트");
  });
});
