import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EMPTY_SESSION } from "@/features/chat/store/stream";
import { sessionKey, useChatStore } from "@/features/chat/store";
import { sha256Hex } from "@/lib/sha256";
import i18n from "@/lib/i18n";
import type { Message, SlashCommandEntry } from "@/lib/ipc";
import { localCommand, toolEntries, tools, useToolCommands, type Command } from "./commands";
import { lastFailure, diagnosis, excerpt } from "./diagnostics";
import { completedTurns } from "./HistoryPanel";
import { recoveryKey, toggleRecovery, saveDraft } from "../backup/recovery";
import { Toolbox } from "./Toolbox";
import { supportsWindowsVandOperations } from "../platform";

vi.mock("../platform", () => ({ supportsWindowsVandOperations: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const initial = useChatStore.getState();
const workspace = "D:/test";
const key = sessionKey("codex", "chat", workspace);
const profile = { email: "demo@example.org", group_id: 1, group_name: "dev", expires_at: "2027-01-01" };
const ask = (seq: number, text: string): Message => ({ role: "user", ts: null, seq, text });
const reply = (seq: number, text: string): Message => ({ role: "assistant", ts: null, seq, text });
const failed: Message = { role: "tool", text: "shell", args: { command: "pnpm test" }, seq: 2, ts: null,
  result: { exitCode: 1, aggregatedOutput: "FAIL\nExpected 40 but got 42\nAPI_KEY=never_include" } };
const messages = [ask(1, "重复 🐱"), failed, reply(3, "first"), ask(4, "重复 🐱"), reply(5, "last")];
const fork = vi.fn<typeof initial.forkSession>();
const send = vi.fn();
const review = vi.fn(), team = vi.fn(), tasks = vi.fn(), context = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let dispatch: (text: string) => void;
let open: (name: Command) => void;
function Fixture({ enabled }: { enabled: boolean }) {
  const handles = useToolCommands(enabled, workspace, send, v => useChatStore.getState().setDraft(key, v));
  dispatch = handles.dispatch;
  open = name => handles.open.current!(name);
  return <Toolbox profile={profile} workspace={workspace} sessionId="chat" supportsImages
    openPanel={handles.open} review={{ current: review }} team={{ current: team }}
    tasks={{ current: tasks }} context={{ current: context }} />;
}
beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  vi.mocked(supportsWindowsVandOperations).mockReturnValue(true);
  useChatStore.setState({ forkSession: fork, bySession: { [key]: { ...EMPTY_SESSION, messages } },
    drafts: { [key]: "original", "codex/other": "other" },
    composerAttachments: { [key]: { images: ["image.png"], previews: {}, error: null } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Fixture enabled />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useChatStore.setState(initial, true);
});
function button(name: string) {
  const btn = Array.from(document.querySelectorAll("button")).find(el => el.textContent?.trim() === name);
  if (!btn) throw new Error("Missing button " + name);
  return btn;
}
it("preserves native and catalog commands, text with arguments and other engines", async () => {
  const catalog = [{ kind: "command", name: "REVIEW", source: "workspace", description: "my review" }] as SlashCommandEntry[];
  expect(localCommand("/review", catalog)).toBeUndefined();
  expect(toolEntries("review", catalog)).toHaveLength(0);
  expect(toolEntries("preview").map(t => t.name)).toContain("live");
  expect(toolEntries("memory")[0]?.name).toBe("memory");
  for (const name of [...tools, "tools"]) expect(localCommand(" /" + name + " ")).toBe(name);
  for (const value of ["/fix this", "/compact", "/new", "/mcp", "hi /tools", "/test\nx"]) {
    dispatch(value);
    expect(send).toHaveBeenLastCalledWith(value);
  }
  await act(async () => root.render(<Fixture enabled={false} />));
  dispatch("/team");
  expect(send).toHaveBeenLastCalledWith("/team");
  expect(team).not.toHaveBeenCalled();
});
it("consumes bare commands with images locally and leaves other drafts alone", async () => {
  await act(async () => { dispatch("/team"); dispatch("/review"); dispatch("/tasks"); dispatch("/context"); dispatch("/test"); });
  expect(team).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);
  expect(tasks).toHaveBeenCalledTimes(1);
  expect(context).toHaveBeenCalledTimes(1);
  expect(useChatStore.getState().drafts[key] ?? "").toBe("");
  await act(async () => button("Add to draft").click());
  expect(useChatStore.getState().composerAttachments[key]?.images).toEqual(["image.png"]);
  expect(useChatStore.getState().drafts[key]).toContain("Verify only");
  expect(useChatStore.getState().drafts[key]).not.toContain("Expected 40");
  expect(useChatStore.getState().drafts["codex/other"]).toBe("other");
  expect(send).not.toHaveBeenCalled();
});
it("hides Windows review on macOS and still submits regular chat", async () => {
  vi.mocked(supportsWindowsVandOperations).mockReturnValue(false);
  await act(async () => open("tools"));
  expect(document.querySelector(".vt-grid")?.textContent).not.toContain("/review");
  expect(document.querySelector(".vt-grid")?.textContent).toContain("/team");
  expect(toolEntries("review")).toEqual([]);
  expect(toolEntries("live")).toEqual([]);
  await act(async () => open("review"));
  dispatch("/review");
  expect(review).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(useChatStore.getState().drafts[key]).toBe("original");
  dispatch("Explain this file");
  expect(send).toHaveBeenCalledExactlyOnceWith("Explain this file");
});
it("adds an editable diagnosis after the existing draft without sending", async () => {
  await act(async () => open("fix"));
  await act(async () => button("Add to draft").click());
  const draft = useChatStore.getState().drafts[key];
  expect(draft).toMatch(/^original\n\nIdentify/);
  expect(draft).toContain("Expected 40");
  expect(draft).not.toContain("never_include");
  expect(send).not.toHaveBeenCalled();
});
it("branches from a confirmed duplicate prompt using the unmodified tail identity", async () => {
  await act(async () => open("fork"));
  expect(button("Branch from this turn").disabled).toBe(true);
  const turns = document.querySelectorAll<HTMLButtonElement>(".vt-turn");
  await act(async () => turns[1].click());
  expect(fork).not.toHaveBeenCalled();
  await act(async () => button("Branch from this turn").click());
  expect(fork).toHaveBeenCalledWith("codex", "chat", workspace, {
    userTextSha256: sha256Hex("重复 🐱"), seqHint: 1, tailOccurrence: 1,
  });
});
it("does not allow branching while a response is streaming", async () => {
  useChatStore.setState({ streamingByKey: { [key]: true } });
  await act(async () => open("fork"));
  expect(document.querySelector(".vt-turn")).toBeNull();
  expect(fork).not.toHaveBeenCalled();
});
it("groups assistant chunks and ignores live and unattributed responses", () => {
  const rows = [reply(0, "no prompt"), ask(1, "q"), reply(2, "part"), reply(3, "final"),
    { ...reply(4, "foreign"), observedTurn: 8 }, ask(5, "later"), { ...reply(6, "next"), live: true }];
  expect(completedTurns(rows)).toEqual([[{ text: "q", seq: 1, tail: 0 }, "final"]]);
});
it("requires structured failing test receipts and filters sensitive output", () => {
  expect(lastFailure([{ ...failed, result: { exitCode: 0 } }, { ...failed, args: { command: "rg test" } },
    { ...failed, live: true }, { ...failed, result: "exit code 1" }])).toBeNull();
  expect(lastFailure([{ ...failed, result: { exit_code: 2, stderr: "type mismatch" } }])?.code).toBe(2);
  expect(excerpt("-----BEGIN PRIVATE KEY-----\nabc")).toBe("");
  expect(excerpt("error TS2322\nAuthorization: Bearer sample\nURL=https://x")).toBe("error TS2322");
  expect(diagnosis("error TS2322")).toBe("type");
  expect(diagnosis("AssertionError")).toBe("assert");
  expect(diagnosis("ENOENT")).toBe("missing");
  expect(diagnosis("timed out")).toBe("timeout");
});

it("keeps role edits and appends only after an explicit choice", async () => {
  await act(async () => open("roles"));
  await act(async () => button("Review").click());
  expect(document.querySelector("textarea")?.value).toContain("without editing");
  await act(async () => button("Add to draft").click());
  expect(useChatStore.getState().drafts[key]).toContain("original\n\nReview ·");
  expect(send).not.toHaveBeenCalled();
});

it("previews safe messages without tools, then appends a selection without sending", async () => {
  await act(async () => open("backup"));
  await act(async () => button("Preview conversation").click());
  expect(document.body.textContent).not.toContain("never_include");
  expect(document.body.textContent).toContain("4 of 4 selected");
  const inputs = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => inputs[0].click());
  await act(async () => inputs[2].click());
  await act(async () => button("Append to draft").click());
  expect(useChatStore.getState().drafts[key]).toBe("original\n\nAssistant · first");
  expect(send).not.toHaveBeenCalled();
});

it("keeps a previous run's draft when opening /backup and clears sent edits", async () => {
  const storage = recoveryKey(profile.email, workspace);
  try {
    await act(async () => {
      toggleRecovery(storage, true);
      saveDraft(storage, "old-run", "recovered");
    });
    await act(async () => open("tools"));
    expect(document.body.textContent).toContain("View local draft copies (1)");
    await act(async () => useChatStore.getState().setDraft(key, "another draft"));
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    expect(localStorage.getItem(storage)).toContain("another draft");
    await act(async () => dispatch("/backup"));
    expect(localStorage.getItem(storage)).not.toContain("another draft");
    expect(document.body.textContent).toContain("recovered");
    await act(async () => button("Append to draft").click());
    expect(useChatStore.getState().drafts[key]).toBe("recovered");
    expect(send).not.toHaveBeenCalled();
  } finally {
    await act(async () => toggleRecovery(storage, false));
  }
});
