import { invoke } from "@tauri-apps/api/core";
import { useChatStore } from "@/features/chat/store";
import { useFilesStore } from "@/features/files/store";
import { reviewWorkspaceBusy, reviewEditorBusy, relativeReviewPath, refreshAfterUndo } from "../review/review-safety";
import type { Source, Team } from "./team";

type FileChange = {
  path: string;
  kind: "add" | "modify" | "delete";
  branches: string[];
  diff: string;
  conflict: string | null;
};
export type ChangeSet = { token: string; files: FileChange[]; blocked: boolean };

function integrationArgs(source: Source, team: Team, selected: number[], destination?: number) {
  const { workspace, profile } = source;
  const state = useChatStore.getState();
  const parent = state.workspaces.find(w => w.path === workspace);
  if (!parent || parent.kind || parent.meta?.wsl || !selected.length ||
      new Set(selected).size !== selected.length) throw "stale";
  const branchFor = (n: number, to: boolean) => {
    const row = team.rows[n];
    const tree = row?.tree;
    if (!tree || tree.issue || row.status !== (to ? "preparing" : "completed") ||
      !state.workspaces.some(w => w.kind === "worktree" && w.parentId === parent.id &&
        w.path === tree.path && !w.meta?.wsl && (!w.meta?.worktree || (typeof w.meta.worktree === "object" && "branch" in w.meta.worktree && w.meta.worktree.branch === tree.branch)))) throw "stale";
    if (reviewWorkspaceBusy(state, tree.path)) throw "active";
    return tree.branch;
  };
  if (destination == null && reviewWorkspaceBusy(state, workspace)) throw "active";
  return { workspace, email: profile.email, commit: team.commit,
    branches: selected.map(i => branchFor(i, false)), destination: destination == null ? null : branchFor(destination, true) };
}

export async function previewChanges(source: Source, team: Team, selected: number[], destination?: number) {
  const args = integrationArgs(source, team, selected, destination);
  const result = await invoke<ChangeSet>("vand_team_preview", args);
  if (!result || typeof result.blocked !== "boolean" || !Array.isArray(result.files) ||
      !result.files.every(f => typeof f.path === "string" && relativeReviewPath(f.path) &&
        typeof f.diff === "string" && Array.isArray(f.branches))) throw "unavailable";
  return result;
}

const integrating = new Set<string>();
export async function applyChanges(source: Source, team: Team, selected: number[], snapshot: ChangeSet, destination?: number) {
  if (snapshot.blocked || !snapshot.token || snapshot.files.some(f => f.conflict)) throw "conflicts";
  const args = integrationArgs(source, team, selected, destination);
  const workspace = destination == null ? source.workspace : team.rows[destination].tree!.path;
  const paths = [workspace, ...selected.map(i => team.rows[i].tree!.path)];
  if (integrating.has(workspace)) throw "active";
  if (snapshot.files.some(file => paths.some(root => reviewEditorBusy(useFilesStore.getState(), root, file.path)))) throw "unsavedFile";
  integrating.add(workspace);
  try {
    // The native command rebuilds the preview, including its source/destination
    // identities, under the write lock. No file contents are sent from JS.
    const applied = await invoke<ChangeSet>("vand_team_apply", { ...args, token: snapshot.token });
    if (applied?.blocked || applied?.token !== snapshot.token || applied?.files?.length !== snapshot.files.length) throw "applyError";
  } finally {
    integrating.delete(workspace);
    if (snapshot.files.length) {
      void refreshAfterUndo(workspace, snapshot.files.map(file => ({
        path: file.path, kind: file.kind === "delete" ? "added" : "modified",
        added: 0, removed: 0, decision: "undone", reason: null,
      }))).catch(() => {});
    }
  }
}
