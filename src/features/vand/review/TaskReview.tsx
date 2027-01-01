import { memo, useImperativeHandle, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import ClipboardList from "lucide-react/dist/esm/icons/clipboard-list";
import { Button } from "@/components/base/buttons/button";
import { centerColumnClass } from "@/features/chat/chat-column";
import { useChatStore } from "@/features/chat/store";
import { useTauriEvent } from "@/hooks/use-tauri-event";
import { supportsWindowsVandOperations } from "../platform";
import { checkpointReview, decideReview, listReviews, type ReviewFile, type ReviewTask } from "./api";
import { ReviewDialog, type ReviewTarget } from "./ReviewDialog";
import { publishPendingReviewCount } from "./review-bridge";
import { refreshAfterUndo, relativeReviewPath } from "./review-safety";
import "./review.copy";
import "./review.css";

type History = {
  tasks: ReviewTask[];
  loading: boolean;
  failed: boolean;
  revision: number;
};

const reviewsChanged = new EventTarget();
const decidingWorkspaces = new Set<string>();
const ignoreEvent = () => () => {};

function visibleTasks(tasks: ReviewTask[]) {
  return tasks.map((task) => {
    const files = task.files.filter((file) => relativeReviewPath(file.path));
    return { ...task, files, partial: task.partial || files.length !== task.files.length };
  }).sort((a, b) => b.endedAt - a.endedAt);
}

interface TaskReviewProps {
  openPanel?: React.RefObject<(() => void) | null>;
  children?: React.ReactNode;
  workspace: string;
  sessionId: string | null;
  quietWhenIdle?: boolean;
}

export const TaskReview = memo(function TaskReview({ children, quietWhenIdle = false, ...props }: TaskReviewProps) {
  const wide = useChatStore((state) => state.wideLayout);
  if (supportsWindowsVandOperations()) {
    return <WindowsTaskReview quietWhenIdle={quietWhenIdle} wide={wide} {...props}>{children}</WindowsTaskReview>;
  }
  return (
    <div className={quietWhenIdle ? "vr-entry vr-entry-quiet px-4" : "vr-entry px-4"}>
      <div className={centerColumnClass(wide)}>
        <div className="vr-trigger-row">
          {children}
        </div>
      </div>
    </div>
  );
});

/** Review is scoped to the account, project, and active conversation. */
function WindowsTaskReview({ workspace, sessionId, children, openPanel, quietWhenIdle = false, wide }: TaskReviewProps & { wide: boolean }) {
  const { t } = useTranslation("vandReview");
  const [open, setOpen] = useState(false);
  const [initialQuery, setInitialQuery] = useState("");
  const [archiveError, setArchiveError] = useState(false);
  const [history, setHistory] = useState<History>({ tasks: [], loading: true, failed: false, revision: 0 });
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++generation.current;
    setHistory((previous) => ({ ...previous, loading: true, failed: false }));
    try {
      const tasks = visibleTasks(await listReviews(workspace));
      if (generation.current === request) {
        setHistory({ tasks, loading: false, failed: false, revision: request });
      }
    } catch {
      if (generation.current === request) {
        setHistory((previous) => ({ ...previous, loading: false, failed: true }));
      }
    }
  }, [workspace]);

  const show = useCallback(() => { setInitialQuery(""); setOpen(true); void refresh(); }, [refresh]);
  useImperativeHandle(openPanel, () => show, [show]);

  useEffect(() => {
    const onOpenReview = (event: Event) => {
      const detail = (event as CustomEvent<{ workspace?: string; filterPath?: string }>).detail;
      if (detail?.workspace !== workspace) return;
      setInitialQuery(detail.filterPath ?? "");
      setOpen(true);
      void refresh();
    };
    window.addEventListener("vand:open-task-review", onOpenReview);
    return () => window.removeEventListener("vand:open-task-review", onOpenReview);
  }, [workspace, refresh]);

  useTauriEvent(async () => {
    const unlisten = await listen("vand-reviews-changed", () => void refresh()).catch(ignoreEvent);
    // Read the initial snapshot once the listener can receive later writes.
    void refresh();
    return unlisten;
  });
  useTauriEvent(() => listen("vand-reviews-error", () => setArchiveError(true)).catch(ignoreEvent));
  useEffect(() => {
    const onDecision = (event: Event) => {
      if ((event as CustomEvent<string>).detail === workspace) void refresh();
    };
    reviewsChanged.addEventListener("decision", onDecision);
    return () => reviewsChanged.removeEventListener("decision", onDecision);
  }, [workspace, refresh]);

  async function record(taskId: string, files: ReviewFile[], decision: "kept" | "undone", batch: boolean) {
    if (decidingWorkspaces.has(workspace)) throw "busy";
    decidingWorkspaces.add(workspace);
    setSaving(true);
    try {
      const paths = files.map((file) => file.path);
      if (batch) {
        const conflicts = await checkpointReview(workspace, taskId, paths, true);
        if (conflicts.length) return conflicts;
      } else {
        await decideReview(workspace, taskId, files[0].path, decision);
      }
      if (mounted.current) {
        // Use the applied receipt immediately, and discard any list request
        // that began before it. The authoritative reload follows below.
        generation.current++;
        setHistory((previous) => ({
          ...previous,
          tasks: previous.tasks.map((task) => task.id === taskId ? {
            ...task,
            files: task.files.map((item) => paths.includes(item.path) ? { ...item, decision } : item),
          } : task),
        }));
      }
      reviewsChanged.dispatchEvent(new CustomEvent("decision", { detail: workspace }));
      if (decision === "undone") void refreshAfterUndo(workspace, files).catch(() => {});
      return [];
    } catch (err) {
      if (err === "incomplete") {
        reviewsChanged.dispatchEvent(new CustomEvent("decision", { detail: workspace }));
        void refreshAfterUndo(workspace, files).catch(() => {});
      }
      throw err;
    } finally {
      decidingWorkspaces.delete(workspace);
      if (mounted.current) setSaving(false);
    }
  }

  const pending = history.tasks.reduce((count, task) => count + task.files.filter((file) => file.decision === "pending").length, 0);
  useEffect(() => {
    publishPendingReviewCount(workspace, pending);
  }, [workspace, pending]);
  const pendingLabel = t("pendingCount", { count: pending });
  const warning = archiveError || history.failed;
  const showTrigger = !quietWhenIdle || pending > 0 || warning;

  return (
    <>
      <div className={quietWhenIdle ? "vr-entry vr-entry-quiet px-4" : "vr-entry px-4"}>
        <div className={centerColumnClass(wide)}>
          <div className="vr-trigger-row">
            {showTrigger && (
              <Button variant="ghost" size="xs" leadingIcon={ClipboardList}
                aria-haspopup="dialog" aria-expanded={open}
                aria-label={pending ? t("title") + " · " + pendingLabel : t("title")}
                onClick={show}>
                {t("title")}
                {pending > 0 && <span className="vr-pending-count" aria-hidden="true">{pending}</span>}
              </Button>
            )}
            {children}
            {warning && !open && <span role="status" className="text-caption-1-regular text-text-warning-primary">
              {archiveError ? t("archiveError") : t("listError")}
            </span>}
          </div>
        </div>
      </div>
      <span className="sr-only" role="status">{history.revision > 0 ? pendingLabel : ""}</span>
      {open && <ReviewDialog
        key={`${sessionId ?? ""}:${initialQuery}`}
        workspace={workspace} sessionId={sessionId} initialQuery={initialQuery} history={history} saving={saving}
        archiveError={archiveError} onClose={() => { if (!saving) setOpen(false); }}
        onRetry={() => void refresh()} onDecide={async (target: ReviewTarget, file, decision) => { await record(target.taskId, [file], decision, false); }}
        onRestore={(taskId, files) => record(taskId, files, "undone", true)}
      />}
    </>
  );
}
