// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { sha256Hex } from "@/lib/sha256";
import { createStudio, newBoard } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  notifyTurnComplete: vi.fn(async () => {}),
  notifyTurnError: vi.fn(async () => {}),
}));

const native = vi.mocked(invoke);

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
    native.mockResolvedValue(undefined);

    const studio = createStudio(email, "Large");
    const lib = studio.lib();
    const ok = studio.save({ ...lib, prompts: ["p".repeat(10_000)] }, true);
    await studio.flushSave();

    expect(ok).toBe(true);
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(native).toHaveBeenCalledWith(
      "vand_canvas_save",
      expect.objectContaining({ email }),
    );
  });
});
