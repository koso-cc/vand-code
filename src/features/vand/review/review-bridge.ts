import { useSyncExternalStore } from "react";

const pendingCounts = new Map<string, number>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function publishPendingReviewCount(workspace: string, count: number) {
  const normalized = Math.max(0, count);
  if ((pendingCounts.get(workspace) ?? 0) === normalized) return;
  if (normalized === 0) pendingCounts.delete(workspace);
  else pendingCounts.set(workspace, normalized);
  notify();
}

export function useVandPendingReviewCount(workspace: string): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => pendingCounts.get(workspace) ?? 0,
  );
}

export function requestOpenTaskReview(workspace: string, filterPath?: string) {
  window.dispatchEvent(
    new CustomEvent<{ workspace: string; filterPath?: string }>("vand:open-task-review", {
      detail: { workspace, filterPath },
    }),
  );
}
