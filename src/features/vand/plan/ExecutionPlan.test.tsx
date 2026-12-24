import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { handleEngineEvents, type ChatEngineEvent } from "@/features/chat/store/engine-events";
import { sessionKey } from "@/features/chat/store/persistence";
import { EMPTY_SESSION, runRouting } from "@/features/chat/store/stream";
import i18n from "@/lib/i18n";
import { ExecutionPlan } from "./ExecutionPlan";
import { getExecutionPlan, type RunStatus } from "./execution-plan-events";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace = "D:/Project";
const steps = [
  { step: "Inspect files", status: "completed" },
  { step: "Make changes", status: "inProgress" },
  { step: "Run checks", status: "pending" },
];
const initial = useChatStore.getState();
const interrupt = vi.fn<typeof initial.interrupt>();
const focusTab = vi.fn<typeof initial.focusTab>();
const set = vi.fn();
const drainQueue = vi.fn();
const deps = { get: useChatStore.getState, set, drainQueue, markUnseenIfBackground: vi.fn(), upsertSessionMeta: vi.fn() };
let host: HTMLDivElement;
let root: Root;
let order = 0;
let tab: { engine: string; workspacePath: string; sessionId: string };
let key: string;
let runId: string;

function planEvent(
  seq: number,
  status: RunStatus,
  options: { steps?: unknown[]; runOrder?: number; runId?: string; workspace?: string; sessionId?: string } = {},
): ChatEngineEvent {
  return {
    engine: "codex", kind: "execution_plan", seq, runId: options.runId ?? runId,
    sessionId: options.sessionId ?? tab.sessionId,
    data: {
      workspace: options.workspace ?? workspace,
      runOrder: options.runOrder ?? order,
      status,
      steps: options.steps ?? steps,
    },
  };
}

async function render(sessionId: string | null = tab.sessionId, path = workspace) {
  await act(async () => root.render(<ExecutionPlan workspace={path} sessionId={sessionId} />));
}

async function receive(...events: ChatEngineEvent[]) {
  await act(async () => handleEngineEvents(events, deps));
}

function dialog() {
  const element = document.querySelector<HTMLElement>("[role=dialog]");
  if (!element) throw new Error("Execution plan dialog did not open");
  return element;
}

function button(label: string, scope: ParentNode = dialog()) {
  const element = [...scope.querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label);
  if (!element) throw new Error("Missing button " + label);
  return element;
}

async function click(element: HTMLButtonElement) {
  await act(async () => element.click());
}

async function open() {
  await render();
  await click(button("Execution plan · 1/3", host));
}

describe("ExecutionPlan", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    order += 2;
    tab = { engine: "codex", workspacePath: workspace, sessionId: "plan-thread-" + order };
    key = sessionKey(tab.engine, tab.sessionId, tab.workspacePath);
    runId = "plan-run-" + order;
    runRouting.set(runId, key);
    interrupt.mockReset().mockResolvedValue(undefined);
    focusTab.mockReset();
    set.mockClear();
    drainQueue.mockClear();
    useChatStore.setState({
      active: null, openTabs: [tab], sessions: [], archivedSessionKeys: {},
      bySession: { [key]: { ...EMPTY_SESSION, streaming: true } }, interrupt, focusTab,
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    runRouting.delete(runId);
    useChatStore.setState(initial, true);
  });

  it("shows only this project's real checklist and updates progress without touching chat", async () => {
    await render();
    await receive(planEvent(1, "running", { steps: [] }));
    expect(host.textContent).toBe("");
    await receive(planEvent(2, "running", { workspace: "d:\\PROJECT\\" }));
    await render(null);
    expect(host.textContent).toBe("");
    await render(tab.sessionId, "D:/Different");
    expect(host.textContent).toBe("");
    await open();
    expect([...dialog().querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Inspect filesCompleted", "Make changesIn progress", "Run checksPending",
    ]);
    expect(dialog().querySelector("progress")?.value).toBe(1);
    await receive(planEvent(3, "completed", { steps: steps.map((step) => ({ ...step, status: "completed" })) }));
    expect(dialog().querySelector("progress")?.value).toBe(3);
    expect(dialog().querySelector("[role=status]")?.textContent).toBe("Completed");
    expect(dialog().textContent).not.toContain("Stop run");
    expect(set).not.toHaveBeenCalled();
    expect(drainQueue).not.toHaveBeenCalled();
  });

  it("confirms a stop by the real run ID and waits for the native terminal", async () => {
    await receive(planEvent(1, "running"));
    await open();
    await click(button("Stop run…"));
    expect(interrupt).not.toHaveBeenCalled();
    await click(button("Stop this run"));
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(tab, runId);
    expect(button("Stopping…").disabled).toBe(true);
    expect(dialog().querySelector("[role=status]")?.textContent).toBe("Stopping…");
    await receive(planEvent(2, "interrupted"));
    expect(dialog().querySelector("[role=status]")?.textContent).toBe("Stopped");
    expect(dialog().querySelector("progress")?.value).toBe(1);
  });

  it("blocks stale confirmation when the chat route changes before the engine snapshot", async () => {
    await receive(planEvent(1, "running"));
    await open();
    await click(button("Stop run…"));
    runRouting.delete(runId);
    await click(button("Stop this run"));
    expect(interrupt).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain("This run has changed or ended.");
  });

  it("replaces a previous checklist on the next run and ignores late or malformed snapshots", async () => {
    await receive(planEvent(2, "running"));
    await open();
    await click(button("Stop run…"));
    const replacement = { runOrder: order + 1, runId: "replacement" };
    await receive(planEvent(1, "running", { ...replacement, steps: [] }));
    await receive(planEvent(10, "interrupted"));
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(host.textContent).toBe("");
    expect(interrupt).not.toHaveBeenCalled();
    await receive(planEvent(3, "failed", replacement));
    await receive(planEvent(2, "running", replacement));
    await receive(planEvent(4, "running", replacement));
    await receive(planEvent(4, "running", { ...replacement, runOrder: order + 2, steps: [{ step: "Invalid", status: "unknown" }] }));
    expect(getExecutionPlan(workspace, tab.sessionId)?.status).toBe("failed");
    await open();
    expect(dialog().querySelector("[role=status]")?.textContent).toBe("Failed");
  });

  it("jumps to the matching source conversation and rejects an ambiguous workspace", async () => {
    await receive(planEvent(1, "completed"));
    await open();
    await act(async () => useChatStore.setState({ openTabs: [{ ...tab, workspacePath: "D:/Other" }] }));
    expect(button("Open conversation").disabled).toBe(true);
    await act(async () => useChatStore.setState({ openTabs: [tab] }));
    await click(button("Open conversation"));
    expect(focusTab).toHaveBeenCalledExactlyOnceWith("codex", tab.sessionId, workspace);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
});
