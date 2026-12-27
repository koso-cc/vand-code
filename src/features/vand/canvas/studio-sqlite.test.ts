// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { sha256Hex } from "@/lib/sha256";
import { createStudio, newBoard, type Job, type Request } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  notifyTurnComplete: vi.fn(async () => {}),
  notifyTurnError: vi.fn(async () => {}),
}));

const native = vi.mocked(invoke);
const request: Request = { kind: "image", group: 15, model: "image-model", prompt: "ocean", references: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function payload(board = newBoard("Stored"), jobs: Job[] = []) {
  return JSON.stringify({ current: board.id, boards: [board], jobs, imported: [], prompts: [] });
}

beforeEach(() => {
  localStorage.clear();
  native.mockReset();
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: { invoke: native },
  });
});

afterEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe("V& Canvas native SQLite persistence", () => {
  it("hydrates from canvas.db and clears leftover localStorage copy", async () => {
    const email = "sqlite@example.test";
    const storageKey = "vand.canvas.v1." + sha256Hex(email);
    const board = newBoard("From SQLite");
    const dbPayload = JSON.stringify({
      current: board.id,
      boards: [board],
      jobs: [],
      imported: [],
      prompts: ["saved prompt"],
    });
    localStorage.setItem(storageKey, dbPayload);
    native.mockResolvedValueOnce(dbPayload);

    const studio = createStudio(email, "Default");
    await studio.hydrate();

    expect(native).toHaveBeenCalledWith("vand_canvas_load", { email });
    expect(studio.lib().boards[0].name).toBe("From SQLite");
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it("migrates legacy localStorage data to canvas.db on first load", async () => {
    const email = "migrate@example.test";
    const storageKey = "vand.canvas.v1." + sha256Hex(email);
    const board = newBoard("Legacy Board");
    localStorage.setItem(
      storageKey,
      JSON.stringify({ current: board.id, boards: [board], jobs: [], imported: [], prompts: [] }),
    );
    native.mockResolvedValueOnce(null).mockResolvedValueOnce(undefined);

    const studio = createStudio(email, "Default");
    await studio.hydrate();

    expect(native).toHaveBeenNthCalledWith(1, "vand_canvas_load", { email });
    expect(native).toHaveBeenNthCalledWith(
      2,
      "vand_canvas_save",
      expect.objectContaining({ email, payload: expect.stringContaining("Legacy Board") }),
    );
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it("saves directly to canvas.db without touching localStorage quota", async () => {
    const email = "large@example.test";
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    native.mockResolvedValueOnce(null).mockResolvedValue(undefined);

    const studio = createStudio(email, "Large");
    await studio.hydrate();
    const lib = studio.lib();
    const ok = studio.save({ ...lib, prompts: ["p".repeat(10_000)] }, true);
    await studio.flushSave();

    expect(ok).toBe(true);
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(native).toHaveBeenCalledWith(
      "vand_canvas_save",
      expect.objectContaining({ email, ifMissing: true }),
    );
  });

  it("cannot replace a native row created after an empty read", async () => {
    native.mockResolvedValueOnce(null).mockRejectedValue("media_canvas_exists");
    const studio = createStudio("first-write@example.test", "Default");
    await studio.hydrate();
    const [board] = studio.lib().boards;
    expect(await studio.submit(board.id, board.nodes[1].id, request, "fee", "permit")).toBe(false);
    expect(await studio.retrySave()).toBe(false);
    expect(studio.state.getState().error).toBe(true);
    expect(native.mock.calls.slice(1).every(([command, args]) => command === "vand_canvas_save" && (args as { ifMissing?: boolean }).ifMissing)).toBe(true);
  });

  it("blocks edits and polling until a shared load succeeds, and retries a failed read", async () => {
    const read = deferred<string>();
    native.mockReturnValueOnce(read.promise).mockResolvedValueOnce(payload());
    const studio = createStudio("read@example.test", "Default");
    const initial = studio.hydrate();
    const duplicate = studio.hydrate();
    expect(studio.save({ ...studio.lib(), prompts: ["premature"] }, true)).toBe(false);
    expect(await studio.flushSave()).toBe(false);
    studio.tick();
    read.reject("media_storage");
    await Promise.all([initial, duplicate]);
    expect(studio.state.getState().loadStatus).toBe("loadError");
    expect(native.mock.calls.map(([command]) => command)).toEqual(["vand_canvas_load"]);
    expect(studio.save(studio.lib(), true)).toBe(false);
    await studio.hydrate();
    expect(studio.lib().boards[0].name).toBe("Stored");
  });

  it("retains a failed migration and lets a concurrently created native board win", async () => {
    const email = "legacy@example.test";
    const key = "vand.canvas.v1." + sha256Hex(email);
    const legacy = payload(newBoard("Legacy"));
    localStorage.setItem(key, legacy);
    native.mockResolvedValueOnce(null).mockRejectedValueOnce("media_storage")
      .mockResolvedValueOnce(null).mockRejectedValueOnce("media_canvas_exists").mockResolvedValueOnce(payload());
    const studio = createStudio(email, "Default");
    await studio.hydrate();
    expect(studio.state.getState().loadStatus).toBe("loadError");
    expect(localStorage.getItem(key)).toBe(legacy);
    expect(studio.save(studio.lib(), true)).toBe(false);
    await studio.hydrate();
    expect(native.mock.calls.filter(([command]) => command === "vand_canvas_save").map(([, args]) => args))
      .toEqual([expect.objectContaining({ ifMissing: true }), expect.objectContaining({ ifMissing: true })]);
    expect(studio.lib().boards[0].name).toBe("Stored");
    expect(localStorage.getItem(key)).toBe(legacy);
  });

  it("retries the newest snapshot after an older write fails", async () => {
    const first = deferred<void>();
    native.mockResolvedValueOnce(payload()).mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined);
    const studio = createStudio("save@example.test", "Default");
    await studio.hydrate();
    studio.save({ ...studio.lib(), prompts: ["first"] }, true);
    const flush = studio.flushSave();
    await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(2));
    studio.save({ ...studio.lib(), prompts: ["newest"] }, true);
    first.reject("media_storage");
    expect(await flush).toBe(false);
    expect(studio.state.getState().error).toBe(true);
    expect(native).toHaveBeenCalledTimes(2);
    expect(await studio.retrySave()).toBe(true);
    expect(native).toHaveBeenLastCalledWith("vand_canvas_save", expect.objectContaining({ payload: expect.stringContaining('"prompts":["newest"]') }));
    expect(studio.state.getState().error).toBe(false);
  });

  it("waits for the paid journal and removes only the unsent job on failure", async () => {
    const journal = deferred<void>();
    native.mockResolvedValueOnce(payload()).mockReturnValueOnce(journal.promise).mockResolvedValueOnce(undefined);
    const studio = createStudio("preflight@example.test", "Default");
    await studio.hydrate();
    const [board] = studio.lib().boards;
    const submit = studio.submit(board.id, board.nodes[1].id, request, "fee", "permit");
    await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(2));
    studio.save({ ...studio.lib(), prompts: ["edit during write"] });
    journal.reject("media_storage");
    expect(await submit).toBe(false);
    expect(studio.lib().jobs).toEqual([]);
    expect(studio.lib().boards[0].nodes[1].data.run).toBeUndefined();
    await studio.retrySave();
    expect(native.mock.calls.map(([command]) => command)).toEqual(["vand_canvas_load", "vand_canvas_save", "vand_canvas_save"]);
    expect(native).toHaveBeenLastCalledWith("vand_canvas_save", expect.objectContaining({ payload: expect.stringContaining("edit during write") }));
  });

  it("keeps an accepted ID after a write error and resumes only via polling", async () => {
    const journal = deferred<void>();
    native.mockResolvedValueOnce(payload()).mockReturnValueOnce(journal.promise)
      .mockResolvedValueOnce({ taskId: "accepted" }).mockRejectedValueOnce("media_storage").mockResolvedValueOnce(undefined);
    const studio = createStudio("accepted@example.test", "Default");
    await studio.hydrate();
    const [board] = studio.lib().boards;
    const submit = studio.submit(board.id, board.nodes[1].id, request, "fee", "permit");
    await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(2));
    journal.resolve();
    expect(await submit).toBe(true);
    expect(studio.state.getState().error).toBe(true);
    expect(studio.lib().jobs[0]).toMatchObject({ taskId: "accepted", status: "queued" });
    await studio.retrySave();
    const saved = (native.mock.lastCall?.[1] as { payload: string }).payload;
    native.mockResolvedValueOnce(saved).mockResolvedValueOnce({ status: "running" }).mockResolvedValueOnce(undefined);
    const restart = createStudio(studio.email, "Default");
    await restart.hydrate();
    await restart.poll(restart.lib().jobs[0]);
    expect(native.mock.calls.filter(([command]) => command === "vand_media_submit")).toHaveLength(1);
    expect(native).toHaveBeenCalledWith("vand_media_poll", { email: studio.email, kind: "image", taskId: "accepted" });
  });

  it.each(["board switch", "session closed", "batch cancelled"])("does not submit after %s during the journal write", async (change) => {
    const journal = deferred<void>();
    native.mockResolvedValueOnce(payload()).mockReturnValueOnce(journal.promise).mockResolvedValue(undefined);
    const studio = createStudio("switch@example.test", "Default");
    await studio.hydrate();
    const [board] = studio.lib().boards;
    const controller = new AbortController();
    const submit = studio.submit(board.id, board.nodes[1].id, request, "fee", "permit", controller.signal);
    await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(2));
    if (change === "board switch") {
      const other = newBoard("Other");
      studio.save({ ...studio.lib(), boards: [board, other], current: other.id });
      studio.save({ ...studio.lib(), current: board.id });
    } else if (change === "session closed") studio.invalidateScope();
    else controller.abort();
    journal.resolve();
    expect(await submit).toBe(false);
    expect(studio.lib().jobs).toEqual([]);
    expect(native.mock.calls.every(([command]) => command.startsWith("vand_canvas_"))).toBe(true);
  });

  it("recovers a valid previous snapshot without replaying interrupted work or replacing the backup", async () => {
    const board = newBoard("Previous");
    const job: Job = { id: "journal", board: board.id, node: board.nodes[1].id, created: 0, request, cost: "fee", status: "sending" };
    native.mockRejectedValueOnce("media_canvas_damaged").mockResolvedValueOnce(payload(board, [job])).mockResolvedValue(undefined);
    const studio = createStudio("recover@example.test", "Default");
    await studio.hydrate();
    studio.tick();
    expect(studio.state.getState()).toMatchObject({ loadStatus: "ready", recovered: true });
    expect(studio.lib().jobs[0].status).toBe("uncertain");
    expect(native.mock.calls.map(([command]) => command)).toEqual(["vand_canvas_load", "vand_canvas_load"]);
    expect(native).toHaveBeenLastCalledWith("vand_canvas_load", { email: studio.email, previous: true });
    studio.save({ ...studio.lib(), prompts: ["recovery edit"] }, true);
    await studio.flushSave();
    expect(native).toHaveBeenLastCalledWith("vand_canvas_save", expect.objectContaining({ preservePrevious: true }));
  });

  it("preserves damaged native and legacy rows when there is no valid snapshot", async () => {
    const email = "damaged@example.test";
    const key = "vand.canvas.v1." + sha256Hex(email);
    localStorage.setItem(key, payload(newBoard("Legacy")));
    native.mockResolvedValueOnce("{}").mockResolvedValueOnce("{}");
    const studio = createStudio(email, "Default");
    await studio.hydrate();
    expect(studio.state.getState().loadStatus).toBe("damaged");
    expect(studio.save(studio.lib(), true)).toBe(false);
    expect(localStorage.getItem(key)).toContain("Legacy");
    expect(native.mock.calls.map(([command]) => command)).toEqual(["vand_canvas_load", "vand_canvas_load"]);
  });
});
