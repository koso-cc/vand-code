// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { clearBugEntries, recordBug } from "./journal";
import { connectFeedback, getConsent, sendFeedback, setConsent } from "./service";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/platform", () => ({ IS_MAC: false, IS_WINDOWS: true }));
vi.mock("@/version/app-version", () => ({ APP_VERSION: "1.1.0" }));

const native = vi.mocked(invoke);
const submit = vi.fn();
let disconnect: () => void;
let scope = "scope-a";
const pending = "vand.feedback.pending.v1";
const calls = () => submit.mock.calls.map(([args]) => args.feedback);
const tick = (n = 1500) => vi.advanceTimersByTimeAsync(n);
const bug = () => recordBug("error", { name: "TypeError", stack: "TypeError: private\n at app (file:///private/secret.js:43:2)" });

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  clearBugEntries();
  scope = "scope-a";
  submit.mockReset().mockResolvedValue(27);
  native.mockImplementation(async (name, args) => {
    if (name === "vand_feedback_context") return { scope, session: scope + "-id" };
    if (name === "vand_submit_feedback") return submit(args);
    throw new Error("unknown command");
  });
  disconnect = connectFeedback();
  await tick(0);
});

afterEach(() => {
  disconnect();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("private desktop feedback", () => {
  it("sends manual feedback without opting into diagnostics and retries with the same id", async () => {
    expect(getConsent()).toBe(false);
    bug();
    await tick(5000);
    expect(submit).not.toHaveBeenCalled();
    const input = { category: "suggestion", message: " 希望支持新主题 " } as const;
    submit.mockResolvedValueOnce(0);
    await expect(sendFeedback(input)).rejects.toThrow("network");
    await expect(sendFeedback(input)).resolves.toBe(27);
    expect(calls()[1]).toEqual({ category: input.category, message: input.message.trim(),
      version: "1.1.0", platform: "windows", event_id: expect.any(String) });
    expect(calls()[0]).toEqual(calls()[1]);
    expect(getConsent()).toBe(false);
    expect(JSON.stringify(localStorage)).not.toContain(input.message.trim());
    await sendFeedback(input);
    expect(calls()[2].event_id).not.toBe(calls()[1].event_id);
  });

  it("rejects obvious secrets, empty and oversized messages before IPC", async () => {
    for (const message of ["  ", "文".repeat(2001), "sk-example12345", "Bearer example", "password=hidden"]) {
      await expect(sendFeedback({category: "bug", message})).rejects.toThrow("invalid");
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it("uploads only the new occurrence after opt-in even for an existing error", async () => {
    bug();
    expect(setConsent(true)).toBe(true);
    await tick(5000);
    expect(calls()).toHaveLength(0);
    const now = new Date().toISOString();
    bug();
    await tick();
    expect(calls()).toEqual([{ category: "automatic", message: "", platform: expect.any(String),
      version: "1.1.0", event_id: expect.any(String),
      diagnostic: { count: 1, kind: "TypeError", source: "error", location: "43:2", first_at: now, last_at: now } }]);
    expect(localStorage.getItem(pending)).toBeNull();
  });

  it("drops unsent diagnostics on revocation or clear", async () => {
    setConsent(true);
    bug();
    expect(localStorage.getItem(pending)).toBeTruthy();
    setConsent(false);
    expect(localStorage.getItem(pending)).toBeNull();
    await tick(5000);
    setConsent(true);
    bug();
    clearBugEntries();
    await tick(5000);
    expect(localStorage.getItem(pending)).toBeNull();
    expect(calls()).toHaveLength(0);
  });

  it("never carries approvals or pending submissions to a different account", async () => {
    setConsent(true);
    bug();
    disconnect();
    await expect(sendFeedback({ category: "bug", message: "测试" })).rejects.toThrow("auth");
    scope = "scope-b";
    disconnect = connectFeedback();
    await tick(5000);
    expect(getConsent()).toBe(false);
    bug();
    await tick(5000);
    expect(calls()).toHaveLength(0);
  });

  it("retries an immutable batch after a lost response, then sends only new counts", async () => {
    setConsent(true);
    submit.mockRejectedValueOnce("network");
    bug();
    await tick(2500);
    bug();
    await tick(2500);
    bug();
    await tick(16000);
    expect(calls()).toHaveLength(3);
    expect(calls()[0]).toEqual(calls()[1]);
    expect(calls()[2].event_id).not.toBe(calls()[0].event_id);
    expect(calls().map(x => x.diagnostic.count)).toEqual([1, 1, 2]);
  });

  it("rebuilds only safe, unexpired saved events after reconnect", async () => {
    setConsent(true);
    bug();
    disconnect();
    const saved = JSON.parse(localStorage.getItem(pending)!);
    const item = saved.pending[0];
    saved.pending = [
      {...item, entry: {...item.entry, location: "private/file.ts"}},
      {...item, entry: {...item.entry, lastAt: "2000-01-01T00:00:00.000Z"}},
      {...item, entry: {...item.entry, extra: "private"}},
    ];
    localStorage.setItem(pending, JSON.stringify(saved));
    disconnect = connectFeedback();
    await tick(12000);
    expect(calls()).toHaveLength(1);
    expect(calls()[0].event_id).toBe(item.id);
    expect(JSON.stringify(calls())).not.toContain("private");
  });

  it("fails closed when local storage is unavailable", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(setConsent(true)).toBe(false);
    bug();
    await tick(5000);
    expect(getConsent()).toBe(false);
    expect(calls()).toHaveLength(0);
  });
});
