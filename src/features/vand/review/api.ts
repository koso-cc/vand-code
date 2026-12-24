import { invoke } from "@tauri-apps/api/core";

export type ReviewFile = {
  path: string;
  kind: "added" | "modified" | "deleted" | "unknown";
  added: number;
  removed: number;
  decision: "pending" | "kept" | "undone";
  reason: string | null;
};

export type ReviewTask = {
  id: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  status: "completed" | "failed" | "interrupted";
  model: string;
  partial: boolean;
  files: ReviewFile[];
};

export function listReviews(workspace: string) {
  return invoke<ReviewTask[]>("vand_review_list", { workspace });
}

export function reviewDiff(workspace: string, taskId: string, path: string) {
  return invoke<string>("vand_review_diff", { workspace, taskId, path });
}

export function decideReview(workspace: string, taskId: string, path: string, decision: "kept" | "undone") {
  return invoke<void>("vand_review_decide", { workspace, taskId, path, decision });
}

/** An empty result means every selected path passed. Only apply=true writes. */
export function checkpointReview(workspace: string, taskId: string, paths: string[], apply: boolean) {
  return invoke<string[]>("vand_review_checkpoint", { workspace, taskId, paths, apply });
}
