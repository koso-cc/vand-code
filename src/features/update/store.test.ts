import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateRelease } from "./store";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const PREFERENCES_KEY = "vand-code:update-preferences:v1";
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-24T12:00:00Z").getTime();
const release: UpdateRelease = {
  version: "1.0.0",
  newer: true,
  published: true,
  signed: true,
  notes: ["A clearer settings page", "Improved reliability"],
  size: 104857600,
  sha256: "a".repeat(64),
};

let useUpdateStore: typeof import("./store").useUpdateStore;

async function reloadStore() {
  vi.resetModules();
  ({ useUpdateStore } = await import("./store"));
}

function savedPreferences() {
  return JSON.parse(localStorage.getItem(PREFERENCES_KEY)!);
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  localStorage.clear();
  invoke.mockReset().mockResolvedValue(release);
  await reloadStore();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("native update checks", () => {
  it("starts idle without requesting release metadata", () => {
    expect(useUpdateStore.getState()).toMatchObject({
      stage: "idle", release: null, hasUpdate: false,
      lastSuccessfulCheckAt: null,
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem(PREFERENCES_KEY)).toBeNull();
  });

  it.each([
    [true, true, "available", true],
    [true, false, "latest", false],
    [false, true, "unpublished", false],
    [false, false, "unpublished", false],
  ] as const)("maps published=%s and newer=%s to %s", async (published, newer, stage, hasUpdate) => {
    const response = {
      ...release, published, newer,
      version: newer ? release.version : "0.9.0",
      size: published ? release.size : 0,
      sha256: published ? release.sha256 : "",
    };
    invoke.mockResolvedValueOnce(response);

    await useUpdateStore.getState().checkForUpdates();

    expect(invoke).toHaveBeenCalledExactlyOnceWith("vand_check_update");
    expect(useUpdateStore.getState()).toMatchObject({
      stage, hasUpdate, release: response, version: response.version,
      lastSuccessfulCheckAt: NOW,
    });
    expect(savedPreferences()).toEqual({ lastSuccessfulCheckAt: NOW });
  });

  it("preserves the native signed flag and release summary", async () => {
    invoke.mockResolvedValueOnce({ ...release, signed: false });
    await useUpdateStore.getState().checkForUpdates();
    expect(useUpdateStore.getState().release).toEqual({ ...release, signed: false });
  });

  it("shares an in-flight request across repeated manual clicks", async () => {
    const pending = Promise.withResolvers<UpdateRelease>();
    invoke.mockReturnValueOnce(pending.promise);

    const first = useUpdateStore.getState().checkForUpdates();
    const second = useUpdateStore.getState().checkForUpdates();
    expect(first).toBe(second);
    expect(useUpdateStore.getState().stage).toBe("checking");
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);

    pending.resolve(release);
    await first;
    expect(useUpdateStore.getState().stage).toBe("available");
  });

  it("shows a stable failure code, clears stale download data and permits retry", async () => {
    await useUpdateStore.getState().checkForUpdates();
    invoke.mockRejectedValueOnce(new Error("https://unavailable.invalid/private-details"));

    await useUpdateStore.getState().checkForUpdates();
    expect(useUpdateStore.getState()).toMatchObject({
      stage: "error", error: "service-unavailable", release: null, hasUpdate: false,
      version: undefined, lastSuccessfulCheckAt: NOW,
    });

    await useUpdateStore.getState().checkForUpdates();
    expect(useUpdateStore.getState()).toMatchObject({ stage: "available", error: undefined });
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("allows another manual check immediately", async () => {
    await useUpdateStore.getState().checkForUpdates();
    await useUpdateStore.getState().checkForUpdates();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("records successful completion time and preserves it after a failure", async () => {
    const pending = Promise.withResolvers<UpdateRelease>();
    invoke.mockReturnValueOnce(pending.promise);
    const checking = useUpdateStore.getState().checkForUpdates();
    vi.setSystemTime(NOW + 5000);
    pending.resolve(release);
    await checking;
    expect(useUpdateStore.getState().lastSuccessfulCheckAt).toBe(NOW + 5000);

    vi.setSystemTime(NOW + DAY);
    invoke.mockRejectedValueOnce(new Error("offline"));
    await useUpdateStore.getState().checkForUpdates();
    expect(savedPreferences().lastSuccessfulCheckAt).toBe(NOW + 5000);
  });
});

describe("last successful check", () => {
  it("reads a timestamp from the old startup preference without making a request", async () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ checkOnStartup: true, lastSuccessfulCheckAt: NOW }));
    await reloadStore();
    expect(useUpdateStore.getState().lastSuccessfulCheckAt).toBe(NOW);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps a successful check usable when timestamp persistence fails", async () => {
    const save = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    await useUpdateStore.getState().checkForUpdates();
    expect(save).toHaveBeenCalledOnce();
    expect(useUpdateStore.getState()).toMatchObject({ stage: "available", lastSuccessfulCheckAt: NOW });
  });
});

describe("browser download entry", () => {
  it("opens the fixed website in the system browser only after explicit action", async () => {
    await useUpdateStore.getState().checkForUpdates();
    expect(invoke).toHaveBeenCalledTimes(1);
    await useUpdateStore.getState().openDownloadPage();
    expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", {
      url: "https://vand.app/download",
    });
    expect(useUpdateStore.getState().stage).toBe("available");
  });

  it.each([
    { newer: true, published: false },
    { newer: false, published: true },
    { newer: false, published: false },
  ])("guards both download actions when %j", async (flags) => {
    invoke.mockResolvedValueOnce({ ...release, ...flags, size: 0, sha256: "" });
    await useUpdateStore.getState().openDownloadPage();
    await useUpdateStore.getState().startUpdate();
    expect(invoke).not.toHaveBeenCalled();
    await useUpdateStore.getState().checkForUpdates();
    await useUpdateStore.getState().openDownloadPage();
    await useUpdateStore.getState().startUpdate();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("makes the legacy update action open the same fixed browser page", async () => {
    await useUpdateStore.getState().checkForUpdates();
    await useUpdateStore.getState().startUpdate();
    expect(invoke.mock.calls).toEqual([
      ["vand_check_update"],
      ["plugin:opener|open_url", { url: "https://vand.app/download" }],
    ]);
  });

  it("deduplicates browser opens, reports failure and allows retry", async () => {
    await useUpdateStore.getState().checkForUpdates();
    const pending = Promise.withResolvers<void>();
    invoke.mockReturnValueOnce(pending.promise);
    const opening = useUpdateStore.getState().openDownloadPage();
    await useUpdateStore.getState().openDownloadPage();
    expect(invoke).toHaveBeenCalledTimes(2);
    pending.reject(new Error("opener unavailable"));
    await opening;
    expect(useUpdateStore.getState()).toMatchObject({
      stage: "available", downloadError: true, isOpeningDownload: false,
    });
    await useUpdateStore.getState().openDownloadPage();
    expect(useUpdateStore.getState().downloadError).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});
