import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "@/version/app-version";
import type { BugEntry } from "./journal";

const KEY = "vand:bug-journal";
const NOW = new Date("2026-12-25T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
let journal: typeof import("./journal");
let unsubscribe: (() => void)[];

function saved(overrides: Partial<BugEntry> = {}): BugEntry {
  return {
    source: "error", kind: "TypeError", location: "12:34", version: "1.0.0",
    platform: "windows", count: 1,
    firstAt: NOW.toISOString(), lastAt: NOW.toISOString(), ...overrides,
  };
}

function failure(message = "private text", location = "12:34"): Error {
  const error = new TypeError(message);
  error.stack = `TypeError: ${message}\n    at render (https://app.test/assets/private-bundle.js:${location})`;
  return error;
}

describe("local bug journal", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.clear();
    vi.resetModules();
    journal = await import("./journal");
    unsubscribe = [];
  });

  afterEach(() => {
    for (const stop of unsubscribe) stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps snapshots stable and immutable until a real change", () => {
    const empty = journal.getBugEntries();
    expect(journal.getBugEntries()).toBe(empty);
    const listener = vi.fn();
    unsubscribe.push(journal.subscribeBugs(listener));

    journal.recordBug("render", failure());
    const snapshot = journal.getBugEntries();
    expect(snapshot).not.toBe(empty);
    expect(journal.getBugEntries()).toBe(snapshot);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot[0])).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    journal.recordBug("render", failure());
    expect(journal.getBugEntries()).toBe(snapshot);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("merges counts after burst suppression, orders newest first and emits one incremental event", () => {
    const added = vi.fn();
    unsubscribe.push(journal.subscribeNewBugs(added));
    journal.recordBug("render", failure());
    journal.recordBug("error", failure());
    journal.recordBug("unhandledrejection", failure());
    expect(added).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    journal.recordBug("error", failure("second location", "56:78"));
    vi.advanceTimersByTime(2000);
    journal.recordBug("render", failure());
    expect(added).toHaveBeenCalledTimes(3);
    expect(added.mock.calls[2][0]).toMatchObject({ source: "render", count: 2 });
    expect(added.mock.calls[0][0].count).toBe(1);
    expect(journal.getBugEntries()[0]).toMatchObject({
      source: "render", location: "12:34", count: 2,
      firstAt: NOW.toISOString(), lastAt: new Date(NOW.getTime() + 4000).toISOString(),
    });
  });

  it("does not replay hydration, storage events, expiry or clearing to incremental listeners", async () => {
    localStorage.setItem(KEY, JSON.stringify([saved()]));
    const added = vi.fn();
    const changed = vi.fn();
    unsubscribe.push(journal.subscribeNewBugs(added), journal.subscribeBugs(changed));
    expect(journal.getBugEntries()).toHaveLength(1);
    localStorage.setItem(KEY, JSON.stringify([saved({ count: 4 })]));
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(journal.getBugEntries()[0].count).toBe(4);
    expect(changed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30 * DAY);
    expect(journal.getBugEntries()).toEqual([]);
    journal.clearBugEntries();
    expect(added).not.toHaveBeenCalled();

    vi.resetModules();
    const restored = await import("./journal");
    expect(restored.getBugEntries()).toEqual([]);
  });

  it("restores persisted counts and deletes them durably on clear", async () => {
    journal.recordBug("error", failure());
    vi.advanceTimersByTime(2000);
    journal.recordBug("error", failure());
    vi.resetModules();
    journal = await import("./journal");
    expect(journal.getBugEntries()[0].count).toBe(2);
    const added = vi.fn();
    unsubscribe.push(journal.subscribeNewBugs(added));
    journal.clearBugEntries();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(added).not.toHaveBeenCalled();
    journal.recordBug("error", failure());
    expect(journal.getBugEntries()[0].count).toBe(1);
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("keeps at most 100 rows and expires an inactive row at 30 days", () => {
    for (let index = 0; index < 105; index++) {
      journal.recordBug("error", failure("private", `${index}:0`));
      vi.advanceTimersByTime(10);
    }
    expect(journal.getBugEntries()).toHaveLength(100);
    expect(journal.getBugEntries()[0].location).toBe("104:0");
    expect(journal.getBugEntries().some(entry => entry.location === "0:0")).toBe(false);
    vi.advanceTimersByTime(30 * DAY);
    expect(journal.getBugEntries()).toEqual([]);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([]);
  });

  it("keeps its serialized capacity small enough to restore its own long numeric versions", async () => {
    for (let index = 0; index < 10; index++) {
      journal.recordBug("error", {
        name: "Error", stack: `Error\n    at /app.js:${index}:0`, appVersion: `${"1".repeat(16000)}.0.0`,
      });
      vi.advanceTimersByTime(10);
    }
    const snapshot = journal.getBugEntries();
    expect(snapshot.length).toBeGreaterThan(0);
    expect(localStorage.getItem(KEY)!.length).toBeLessThanOrEqual(100000);
    vi.resetModules();
    journal = await import("./journal");
    expect(journal.getBugEntries()).toEqual(snapshot);
  });

  it("stores only allowlisted fields, strips message-derived fake frames and classifies platform without UA", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    vi.spyOn(navigator, "userAgent", "get").mockImplementation(() => { throw new Error("UA must stay unread"); });
    const error = failure("secret-token user-path source-code\n    at /private/message.js:999:888");
    journal.recordBug("render", error);
    const entry = journal.getBugEntries()[0];
    expect(entry).toEqual({
      source: "render", kind: "TypeError", location: "12:34", version: APP_VERSION,
      platform: "windows", count: 1, firstAt: NOW.toISOString(), lastAt: NOW.toISOString(),
    });
    const persisted = localStorage.getItem(KEY)!;
    for (const text of ["secret", "user-path", "source-code", "private", "app.test", "assets", "message.js", "999:888", "Win32"]) {
      expect(persisted).not.toContain(text);
    }
  });

  it.each(["Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError", "EvalError", "ChunkLoadError"])(
    "retains only the fixed %s kind", (name) => {
      journal.recordBug("error", { name, message: "sensitive", stack: `${name}: sensitive\n    at /local/code.js:0:99999999` });
      expect(journal.getBugEntries()[0]).toMatchObject({ kind: name, location: "0:99999999" });
    },
  );

  it("maps the caller's engine/native examples to their fixed kinds", () => {
    journal.recordBug("engine", new Error("EngineError"));
    journal.recordBug("native", new Error("NativePanic"));
    expect(journal.getBugEntries().find(entry => entry.source === "engine")?.kind).toBe("EngineError");
    expect(journal.getBugEntries().find(entry => entry.source === "native")?.kind).toBe("NativePanic");
  });

  it("uses safe defaults for unknown values and throwing error getters", () => {
    const hostile = new Proxy({}, { get: () => { throw new Error("secret getter"); } });
    expect(() => journal.recordBug("error", hostile)).not.toThrow();
    expect(journal.getBugEntries()[0]).toMatchObject({ kind: "Error", location: "" });
    journal.recordBug("engine", { toJSON() { throw new Error("must not stringify"); } });
    expect(journal.getBugEntries()[0].kind).toBe("EngineError");
  });

  it("rejects malformed rows and strips every extra field when sanitizing retry data", () => {
    const safe = saved();
    const badRows = [
      { source: "random" }, { kind: "AggregateError" }, { kind: "Error\nsecret" },
      { location: "/private/code.js:1:2" }, { location: "asset:index:1:2" }, { location: "ABCDEF12" },
      { location: "123456789:0" }, { version: "1.2" }, { version: "1.2.3-beta" },
      { location: "1:2\n" }, { location: "\n" }, { location: "012345ab\r" }, { version: "1.2.3\n" },
      { version: "1.2.3.4" }, { platform: "Win32" }, { count: -1 }, { count: 1.5 },
      { firstAt: "not-time" }, { lastAt: "2026-12-26T00:00:00.000Z" },
      { lastAt: "2026-02-30T00:00:00.000Z" },
    ].map(overrides => ({ ...safe, ...overrides }));
    expect(journal.sanitizeBugEntries(badRows)).toEqual([]);
    const clean = journal.sanitizeBugEntries([{ ...safe, message: "secret", stack: "private", userAgent: "UA", extra: "code" }]);
    expect(clean).toEqual([safe]);
    expect(Object.keys(clean[0]).sort()).toEqual([
      "count", "firstAt", "kind", "lastAt", "location", "platform", "source", "version",
    ]);
    expect(journal.sanitizeBugEntries(null)).toEqual([]);
  });

  it("accepts the full location contract and merges sanitized duplicates", () => {
    for (const location of ["", "0:0", "00000000:99999999", "012345ab", "0123456789abcdef"]) {
      expect(journal.sanitizeBugEntries([saved({ location })])[0].location).toBe(location);
    }
    const older = new Date(NOW.getTime() - DAY).toISOString();
    const values = journal.sanitizeBugEntries([
      saved({ count: 2, firstAt: older, lastAt: older }), saved({ count: 3 }),
    ]);
    expect(values).toEqual([saved({ count: 5, firstAt: older })]);
  });

  it("reads sanitizer fields once and isolates throwing getters", () => {
    let reads = 0;
    const candidate = { ...saved(), get kind() { return reads++ === 0 ? "TypeError" : "private text"; } };
    const hostile = { ...saved(), get location(): string { throw new Error("private getter"); } };
    expect(journal.sanitizeBugEntries([candidate, hostile])).toEqual([saved()]);
    expect(reads).toBe(1);
  });

  it("scrubs malformed and poisoned storage while keeping stable clean reads", () => {
    localStorage.setItem(KEY, "{invalid secret");
    expect(journal.getBugEntries()).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe("[]");
    localStorage.setItem(KEY, JSON.stringify([{ ...saved(), message: "secret", path: "/private", userAgent: "UA" }]));
    const snapshot = journal.getBugEntries();
    expect(snapshot).toEqual([saved()]);
    expect(localStorage.getItem(KEY)).not.toContain("secret");
    expect(journal.getBugEntries()).toBe(snapshot);
  });

  it("keeps working in memory across quota, read and clear failures and recovers on a later write", () => {
    journal.recordBug("error", failure());
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("denied"); });
    vi.advanceTimersByTime(2000);
    journal.recordBug("error", failure());
    expect(journal.getBugEntries()[0].count).toBe(2);
    journal.clearBugEntries();
    expect(journal.getBugEntries()).toEqual([]);
    read.mockRestore();
    expect(journal.getBugEntries()).toEqual([]);
    write.mockRestore();
    remove.mockRestore();
    journal.recordBug("native", new Error("private"));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(1);
    expect(journal.getBugEntries()[0].kind).toBe("NativePanic");
  });

  it("isolates throwing and recursive storage/subscriber paths", () => {
    const added = vi.fn(() => { journal.recordBug("error", failure("recursive")); throw new Error("callback"); });
    const changed = vi.fn(() => { journal.recordBug("error", failure("recursive")); throw new Error("callback"); });
    unsubscribe.push(journal.subscribeBugs(changed), journal.subscribeNewBugs(added));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      journal.recordBug("native", new Error("storage"));
      throw new Error("quota");
    });
    expect(() => journal.recordBug("render", failure())).not.toThrow();
    expect(added).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(journal.getBugEntries()).toHaveLength(1);
  });

  it("accepts live boot events once and keeps history restoration separate", () => {
    const added = vi.fn();
    unsubscribe.push(journal.subscribeNewBugs(added));
    const event = new CustomEvent("vand:record-boot-bug", {
      detail: saved({ source: "boot", kind: "BootTimeout", location: "", count: 1 }), cancelable: true,
    });
    expect(window.dispatchEvent(event)).toBe(false);
    expect(journal.getBugEntries()[0]).toMatchObject({ source: "boot", kind: "BootTimeout", version: APP_VERSION });
    expect(added).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(added).toHaveBeenCalledTimes(1);
    unsubscribe.pop()!();
    journal.recordBug("engine", new Error("later"));
    expect(added).toHaveBeenCalledTimes(1);
  });
});
