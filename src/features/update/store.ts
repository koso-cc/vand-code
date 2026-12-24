import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { VAND_DOWNLOAD_URL } from "@/features/vand/links";

/** Release metadata validated by the native vand_check_update command. */
export interface UpdateRelease {
  version: string;
  newer: boolean;
  published: boolean;
  signed: boolean;
  notes: string[];
  size: number;
  sha256: string;
}

export type UpdateStage =
  | "idle"
  | "checking"
  | "available"
  | "unpublished"
  // Compatibility with existing update UI consumers.
  | "downloading"
  | "installing"
  | "restarting"
  | "latest"
  | "error";

interface UpdateStore {
  stage: UpdateStage;
  release: UpdateRelease | null;
  /** True only for a published release that native reports as newer. */
  hasUpdate: boolean;
  version?: string;
  downloadedBytes: number;
  totalBytes?: number;
  error?: string;
  lastSuccessfulCheckAt: number | null;
  isOpeningDownload: boolean;
  downloadError: boolean;
  checkForUpdates: () => Promise<void>;
  openDownloadPage: () => Promise<void>;
  /** Compatibility action that opens the same system-browser download page. */
  startUpdate: () => Promise<void>;
  dismiss: () => void;
}

const PREFERENCES_KEY = "vand-code:update-preferences:v1";

function readLastSuccessfulCheck(): number | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "null");
    const timestamp = saved?.lastSuccessfulCheckAt;
    return typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp >= 0
      ? timestamp
      : null;
  } catch {
    return null;
  }
}

function saveLastSuccessfulCheck(lastSuccessfulCheckAt: number): void {
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ lastSuccessfulCheckAt }));
  } catch {
    // The in-memory timestamp remains available when storage is blocked.
  }
}

/** Download progress 0–100, null when the total size is unknown. */
export function downloadPercent(downloadedBytes: number, totalBytes?: number): number | null {
  return totalBytes && totalBytes > 0
    ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
    : null;
}

export const useUpdateStore = create<UpdateStore>((set, get) => {
  let checkInFlight: Promise<void> | null = null;

  return {
    lastSuccessfulCheckAt: readLastSuccessfulCheck(),
    stage: "idle",
    release: null,
    hasUpdate: false,
    downloadedBytes: 0,
    isOpeningDownload: false,
    downloadError: false,

    checkForUpdates: () => {
      if (checkInFlight) return checkInFlight;
      // Assign the shared promise before notifying subscribers or invoking native.
      checkInFlight = Promise.resolve().then(async () => {
        try {
          const result = await invoke<UpdateRelease>("vand_check_update");
          const lastSuccessfulCheckAt = Date.now();
          const publishedStage = result.newer ? "available" : "latest";
          set({
            stage: result.published ? publishedStage : "unpublished",
            release: result,
            version: result.version,
            hasUpdate: result.published && result.newer,
            error: undefined,
            lastSuccessfulCheckAt,
          });
          saveLastSuccessfulCheck(lastSuccessfulCheckAt);
        } catch {
          set({
            stage: "error", error: "service-unavailable", release: null,
            version: undefined, hasUpdate: false,
          });
        } finally {
          checkInFlight = null;
        }
      });
      set({
        stage: "checking", error: undefined, release: null,
        version: undefined, hasUpdate: false, downloadError: false,
      });
      return checkInFlight;
    },

    openDownloadPage: async () => {
      const { stage, release, isOpeningDownload } = get();
      if (stage !== "available" || !release?.published || !release.newer || isOpeningDownload) return;
      set({ isOpeningDownload: true, downloadError: false });
      try {
        await invoke("plugin:opener|open_url", { url: VAND_DOWNLOAD_URL });
      } catch {
        if (get().release === release) set({ downloadError: true });
      } finally {
        set({ isOpeningDownload: false });
      }
    },

    startUpdate: () => get().openDownloadPage(),
    dismiss: () => {
      if (checkInFlight) return;
      set({
        stage: "idle", release: null, hasUpdate: false,
        version: undefined, error: undefined, downloadError: false,
      });
    },
  };
});

