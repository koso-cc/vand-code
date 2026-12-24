import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionScope } from "@/features/chat/split/session-scope";
import { useChatStore } from "@/features/chat/store";
import { sessionKey } from "@/features/chat/store/persistence";
import { EMPTY_SESSION, type SessionState } from "@/features/chat/store/stream";
import i18n from "@/lib/i18n";
import { ipc } from "@/lib/ipc";
import { ContextPanel } from "./ContextPanel";
import { contextTokens } from "./context-data";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace = "D:/project";
const tab = { engine: "codex", workspacePath: workspace, sessionId: "current", model: "project-model" };
const other = { engine: "codex", workspacePath: "D:/other", sessionId: "other" };
const key = sessionKey(tab.engine, tab.sessionId, tab.workspacePath);
const otherKey = sessionKey(other.engine, other.sessionId, other.workspacePath);
const initial = useChatStore.getState();
const send = vi.fn<typeof initial.send>();
const compactContext = vi.fn<typeof initial.compactContext>();
let host: HTMLDivElement;
let root: Root;

function updateSession(patch: Partial<SessionState>) {
  useChatStore.setState((s) => ({ bySession: { ...s.bySession, [key]: { ...s.bySession[key], ...patch } } }));
}

async function render(target: { engine: string; sessionId: string | null; workspacePath: string } = tab) {
  await act(async () => root.render(
    <SessionScope session={target}>
      <ContextPanel workspace={target.workspacePath} sessionId={target.sessionId} />
    </SessionScope>,
  ));
}

function dialog() {
  const modal = document.querySelector<HTMLElement>("[role=dialog]");
  if (!modal) throw new Error("Context dialog did not open");
  return modal;
}

function button(label: string, scope: ParentNode = dialog()) {
  const match = [...scope.querySelectorAll("button")].find((el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === label);
  if (!match) throw new Error(`Button not found: ${label}`);
  return match;
}

async function open() {
  await render();
  await act(async () => button("Context management", host).click());
}

describe("ContextPanel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    send.mockReset().mockResolvedValue(undefined);
    compactContext.mockReset().mockResolvedValue(undefined);
    useChatStore.setState({
      active: other, openTabs: [tab, other], streamingByKey: {},
      bySession: {
        [key]: { ...EMPTY_SESSION, activeProvider: "vand-group-7", activeEffort: "high" },
        [otherKey]: { ...EMPTY_SESSION, usage: { total_tokens: 300 } },
      },
      drafts: { [key]: "Draft @/D:/project/draft.txt", [otherKey]: "@/D:/other/secret.txt" },
      compactContext, send,
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useChatStore.setState(initial, true);
    vi.restoreAllMocks();
  });

  it("shows the pane’s latest occupancy and explicit user mentions", async () => {
    updateSession({
      usage: { info: { last_token_usage: { total_tokens: 3000 }, total_token_usage: { total_tokens: 90000 }, model_context_window: 10000 } },
      messages: [
        { seq: 1, role: "user", text: 'See @"/D:/project/spaced file.ts" @/D:/project/one.ts @/D:/project/one.ts foo@bar.com', ts: null },
        { seq: 2, role: "assistant", text: "@/D:/project/assistant.ts", ts: null },
        { seq: 3, role: "tool", text: "Read", path: "D:/project/tool.ts", ts: null },
      ],
      nextBefore: 1,
    });
    await open();
    expect([...dialog().querySelectorAll("dd")].map((el) => el.textContent)).toEqual(["3,000 tokens", "7,000 tokens", "10,000 tokens"]);
    expect([...dialog().querySelectorAll("li")].map((el) => el.textContent)).toEqual([
      "D:/project/spaced file.ts", "D:/project/one.ts", "D:/project/draft.txt",
    ]);
    expect(dialog().textContent).toContain("Earlier references");
    expect(dialog().textContent).toContain("30%");
    expect(dialog().textContent).toContain("Please continue the current task.");
    expect(dialog().querySelector("progress")?.value).toBe(3000);
  });

  it("uses unknown for missing data and leaves actions disabled in a draft", async () => {
    await render({ ...tab, sessionId: null });
    await act(async () => button("Context management", host).click());
    expect([...dialog().querySelectorAll("dd")].map((el) => el.textContent)).toEqual(["Unknown", "Unknown", "Unknown"]);
    expect(button("Compact context").disabled).toBe(true);
    expect(button("Continue this session").disabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("cancels confirmation with Escape and compacts the target once after confirmation", async () => {
    let settle!: () => void;
    compactContext.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve; }));
    await open();
    await act(async () => button("Compact context").click());
    expect(dialog().getAttribute("aria-label")).toBe("Confirm context compaction");
    expect(document.activeElement).toBe(button("Cancel"));
    await act(async () => button("Cancel").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(dialog().getAttribute("aria-label")).toBe("Context management");
    expect(compactContext).not.toHaveBeenCalled();
    await act(async () => button("Compact context").click());
    await act(async () => {
      const confirm = button("Confirm compaction");
      confirm.click();
      confirm.click();
    });
    expect(compactContext).toHaveBeenCalledExactlyOnceWith(key, { trigger: "manual" });
    expect(button("Continue this session").disabled).toBe(true);
    expect(dialog().textContent).toContain("Compacting context");
    await act(async () => settle());
    expect(dialog().querySelector('[role="status"]')?.textContent).toBe("");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps Escape inside the dialog when continuation disables its trigger", async () => {
    let settle!: () => void;
    send.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve; }));
    await open();
    const trigger = button("Continue this session");
    trigger.focus();
    await act(async () => trigger.click());
    expect(trigger.disabled).toBe(true);
    expect(document.activeElement).toBe(dialog().querySelector("h2"));
    await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await act(async () => settle());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("discards confirmation on pane change and rejects a closed target", async () => {
    await open();
    await act(async () => button("Compact context").click());
    await render(other);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await open();
    await act(async () => button("Compact context").click());
    await act(async () => {
      useChatStore.setState({ openTabs: [other] });
      button("Confirm compaction").click();
    });
    expect(compactContext).not.toHaveBeenCalled();
    expect(button("Confirm compaction").disabled).toBe(true);
  });

  it("surfaces a compaction failure reported through the store", async () => {
    compactContext.mockImplementation(async () => updateSession({ error: "native failure" }));
    await open();
    await act(async () => button("Compact context").click());
    await act(async () => button("Confirm compaction").click());
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Compaction could not be confirmed");
    expect(send).not.toHaveBeenCalled();
  });

  it("blocks queued, streaming, compacting and uncertain sessions", async () => {
    await open();
    const blocked: Partial<SessionState>[] = [
      { queue: [{ id: "queued", text: "next", images: [], queuedAt: 1 }] },
      { streaming: true }, { compaction: { automatic: true, startedAt: 1 } }, { deliveryUncertain: true },
    ];
    for (const state of blocked) {
      await act(async () => updateSession({ ...EMPTY_SESSION, deliveryUncertain: false, ...state }));
      expect(button("Continue this session").disabled).toBe(true);
      expect(button("Compact context").disabled).toBe(true);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("sends one continuation through the normal store and keeps the session route, permission and draft", async () => {
    useChatStore.setState({ send: initial.send, refreshSessionUsage: async () => {}, permission: "manual" });
    vi.spyOn(ipc, "rememberSessionModel").mockResolvedValue(undefined);
    vi.spyOn(ipc, "rememberSessionProvider").mockResolvedValue(undefined);
    vi.spyOn(ipc, "rememberSessionEffort").mockResolvedValue(undefined);
    const nativeSend = vi.spyOn(ipc, "sendMessage").mockRejectedValue(new Error("session_busy"));
    await open();
    await act(async () => {
      const resume = button("Continue this session");
      resume.click();
      resume.click();
    });
    expect(nativeSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      engine: "codex", workspacePath: workspace, sessionId: tab.sessionId,
      model: "project-model", providerId: "vand-group-7", permission: "manual", effort: "high",
      prompt: "Please continue the current task.", nativeCompact: false, imagePaths: null,
    }));
    expect(useChatStore.getState().drafts[key]).toBe("Draft @/D:/project/draft.txt");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("continuation request could not be confirmed");
  });

  it.each([ ["zh", "上下文管理"], ["ko", "컨텍스트 관리"] ])("localizes the entry in %s", async (lang, label) => {
    await i18n.changeLanguage(lang);
    await render();
    await act(async () => button(label, host).click());
    expect(dialog().getAttribute("aria-label")).toBe(label);
  });
});

describe("contextTokens", () => {
  it("distinguishes an explicit zero from a window-only or cumulative report", () => {
    expect(contextTokens({ total_tokens: 0, model_context_window: 100 })).toEqual({ used: 0, window: 100, remaining: 100 });
    expect(contextTokens({ info: { total_token_usage: { total_tokens: 123 }, model_context_window: 100 } }))
      .toEqual({ used: undefined, window: 100, remaining: undefined });
    expect(contextTokens({ total_tokens: 123, model_context_window: 100 })).toEqual({ used: 123, window: 100, remaining: 0 });
    expect(contextTokens({ total_tokens: 123 })).toEqual({ used: 123, window: undefined, remaining: undefined });
  });
});
