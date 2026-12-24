import { beforeEach, expect, it, vi } from "vitest";
import type { Message, SessionPage } from "@/lib/ipc";
import { collectTranscript, draftText, encodeTranscript, maxBytes, parseBackup, type Row } from "./transcript";
import { checkpointId, recoveryKey, saveDraft, toggleRecovery } from "./recovery";
import { appendTemplate } from "../team/RoleTemplates";

const user = (text: string, seq = 1): Message => ({ text, seq, role: "user", ts: null });
const row: Row = { role: "user", text: "看看这个 🐱\r\n<img src='remote'>\n```" };
const signal = new AbortController().signal;
const page = (text: string, nextBefore: number | null): SessionPage =>
  ({ messages: [user(text)], nextBefore, subagentHistory: [] });

it("reads earlier pages in order, projecting only safe text into the backup", async () => {
  const read = vi.fn(async (n: number) => n === 3 ? page("second", 2) : page("first", null));
  const result = await collectTranscript([
    { ...user(row.text, 3), args: "key", path: "/priv", images: ["private.png"] },
    { ...user("work in progress"), live: true }, { ...user("private"), role: "thinking" },
    { ...user("internal"), role: "tool" }, user("API_KEY=never"), user("Bearer someToken123"),
    user("data:image/png;base64,aaa"), { ...user("ok"), role: "assistant", usage: { count: 100 } },
  ], 3, read, signal);
  expect(read.mock.calls).toEqual([[3], [2]]);
  expect(result).toEqual({ rows: [{ ...row, text: "first" }, { ...row, text: "second" }, row,
    { role: "assistant", text: "ok" }], omitted: 4 });
  expect(parseBackup(encodeTranscript(result.rows, "json")).rows).toEqual(result.rows);
  expect(encodeTranscript([row], "md")).toContain("\n    <img src='remote'>\n    ```");
  expect(draftText([row])).toBe("User · " + row.text);
  expect(draftText([{ ...row, text: "a".repeat(32000) }])).toBeNull();
});

it("rejects stalled cursors and cancels further history reads", async () => {
  await expect(collectTranscript([], 5, async () => page("loop", 5), signal)).rejects.toThrow("history");
  const controller = new AbortController();
  const read = vi.fn(async () => { controller.abort(); return page("ignored", 2); });
  await expect(collectTranscript([], 5, read, controller.signal)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

it.each([{}, [], { role: "tool", text: "a" }, { ...row, args: "sh" }, { ...row, text: "token=abc" },
  { ...row, text: "  " }, { ...row, text: 3 }, { ...row, text: "\0" }])("rejects malformed or unsafe rows %#", value => {
  const doc = JSON.parse(encodeTranscript([row], "json"));
  doc.rows = [value];
  expect(() => parseBackup(JSON.stringify(doc))).toThrow();
});

it("rejects unknown versions, metadata, empty and excessive payloads", () => {
  const doc = JSON.parse(encodeTranscript([row], "json"));
  for (const patch of [{ format: "v2" }, { sessionId: "forged" }, { rows: [] }, { rows: Array(5001).fill(row) }]) {
    expect(() => parseBackup(JSON.stringify({ ...doc, ...patch }))).toThrow();
  }
  expect(() => parseBackup("x".repeat(maxBytes + 1))).toThrow("large");
});

const account = "demo@example.org";
const key = recoveryKey(account, "W");
beforeEach(() => localStorage.removeItem(key));
it("uses a project and account scoped opt-in with bounded copies and a real off switch", () => {
  saveDraft(key, "1", "private");
  expect(localStorage.getItem(key)).toBeNull();
  toggleRecovery(key, true);
  for (let n = 1; n <= 6; n++) saveDraft(key, String(n), "d" + n);
  const rows = () => JSON.parse(localStorage.getItem(key)!).map((item: Row) => item.text);
  expect(rows()).toEqual(["d6", "d5", "d4", "d3", "d2"]);
  saveDraft(key, "6", "new");
  saveDraft(key, "5", "password=private");
  saveDraft(key, "4", "");
  saveDraft(key, "3", "x".repeat(32001));
  expect(rows()).toEqual(["new", "d2"]);
  expect(recoveryKey(account, "X")).not.toBe(key);
  expect(recoveryKey("other", "W")).not.toBe(key);
  expect(checkpointId(key, "a")).toBe(checkpointId(key, "a"));
  expect(checkpointId(key, "b")).not.toBe(checkpointId(key, "a"));
  toggleRecovery(key, false);
  saveDraft(key, "3", "late write");
  expect(localStorage.getItem(key)).toBeNull();
});

it("appends a template once, keeping edits intact and respecting the member prompt limit", () => {
  expect(appendTemplate("my task", "template")).toBe("my task\n\ntemplate");
  expect(appendTemplate("my task\n\ntemplate", "template")).toBeNull();
  expect(appendTemplate("x".repeat(2999), "abc")).toBeNull();
});
