import { useChatStore } from "@/features/chat/store";
import { parseDraftSessionKey, sessionKey } from "@/features/chat/store/persistence";
import { useFilesStore } from "@/features/files/store";
import { refreshAfterFileWrite } from "@/features/git/store";
import { ipc } from "@/lib/ipc";
import type { ReviewFile } from "./api";

function pathKey(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:|^\/\//i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function relativeReviewPath(path: string): boolean {
  return !/[:\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function reviewWorkspaceBusy(state: ReturnType<typeof useChatStore.getState>, workspace: string): boolean {
  const root = pathKey(workspace);
  const busy = new Set(Object.keys(state.streamingByKey));
  for (const [key, session] of Object.entries(state.bySession)) {
    if (session.streaming || session.queue.length) busy.add(key);
  }
  if (!busy.size) return false;
  const overlaps = (path: string) => {
    const other = pathKey(path);
    return other === root || other.startsWith(root + "/") || root.startsWith(other + "/");
  };
  for (const key of busy) {
    const draft = parseDraftSessionKey(key);
    if (draft && overlaps(draft.workspacePath)) return true;
  }
  const sessionIsBusy = (session: { engine: string; sessionId: string | null; workspacePath: string }) =>
    busy.has(sessionKey(session.engine, session.sessionId, session.workspacePath)) && overlaps(session.workspacePath);
  return state.openTabs.some(sessionIsBusy) || state.sessions.some(sessionIsBusy);
}

function matchesFile(path: string, workspace: string, relative: string): boolean {
  return pathKey(path) === pathKey(pathKey(workspace) + "/" + relative);
}

export function reviewEditorBusy(state: ReturnType<typeof useFilesStore.getState>, workspace: string, relative: string): boolean {
  return Object.keys(state.dirtyPaths).some((path) => matchesFile(path, workspace, relative)) ||
    Object.entries(state.fileStates).some(([path, file]) => file.saving && matchesFile(path, workspace, relative));
}

export async function refreshAfterUndo(workspace: string, changed: ReviewFile | ReviewFile[]) {
  const restored = Array.isArray(changed) ? changed : [changed];
  const files = useFilesStore.getState();
  const gitRefresh = refreshAfterFileWrite(workspace);
  const treeRefresh = async () => {
    const root = pathKey(files.root);
    const project = pathKey(workspace);
    const targets = restored.map((file) => pathKey(project + "/" + file.path))
      .filter((path) => path === root || path.startsWith(root + "/"));
    if (!files.root || !targets.length) return;
    if (!files.refreshing) {
      await files.refreshTree();
    } else {
      // A tree refresh that started before undo may have read the old entry.
      const parents = new Set(targets.map((target) => target.slice(0, target.lastIndexOf("/"))));
      await Promise.allSettled(Object.keys(files.children).filter((path) => parents.has(pathKey(path)))
        .map((parent) => files.invalidateDir(parent)));
    }
  };
  const editorRefreshes = Object.entries(files.fileStates).flatMap(([path, entry]) => {
    const file = restored.find((item) => matchesFile(path, workspace, item.path));
    if (entry.session || !file || files.dirtyPaths[path] || entry.saving) return [];
    if (file.kind === "added") {
      files.closeFile(path);
      return [];
    }
    // Protect a draft made while the disk read is pending, including after
    // the conversation pane is replaced. The ordinary reload resets drafts.
    const refreshEditor = async () => {
      const content = await ipc.readFile(path, entry.content?.encoding ?? undefined).catch(() => null);
      useFilesStore.setState((state) => {
        if (state.fileStates[path] !== entry || state.dirtyPaths[path]) return state;
        if (!content) return state;
        return {
          fileStates: {
            ...state.fileStates,
            [path]: { ...entry, content, loading: false, error: null, loadNonce: entry.loadNonce + 1 },
          },
        };
      });
    };
    return [refreshEditor()];
  });
  await Promise.allSettled([treeRefresh(), gitRefresh, ...editorRefreshes]);
}

export function reviewError(error: unknown, fallback: "diffError" | "actionError") {
  switch (error) {
    case "incomplete":
    case "changed":
    case "busy":
    case "unavailable":
    case "stale":
    case "io":
      return error;
    default:
      return fallback;
  }
}

export function undoReason(reason: string) {
  return reason === "unsupported" || reason === "concurrent" ? reason : "unverified";
}
