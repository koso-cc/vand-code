import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Search from "lucide-react/dist/esm/icons/search";
import X from "lucide-react/dist/esm/icons/x";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { ModalShell } from "@/components/dialogs";
import { useChatStore } from "@/features/chat/store";
import { useFilesStore } from "@/features/files/store";
import { reviewDiff, type ReviewFile, type ReviewTask } from "./api";
import { Checkpoint } from "./Checkpoint";
import { ReviewDiff } from "./ReviewDiff";
import { reviewEditorBusy, reviewError, reviewWorkspaceBusy, undoReason } from "./review-safety";

export type ReviewTarget = { taskId: string; path: string };
type Decision = "kept" | "undone";

type DialogProps = {
  workspace: string;
  sessionId: string | null;
  initialQuery?: string;
  history: { tasks: ReviewTask[]; loading: boolean; failed: boolean; revision: number };
  saving: boolean;
  archiveError: boolean;
  onClose: () => void;
  onRetry: () => void;
  onRestore: (taskId: string, files: ReviewFile[]) => Promise<string[]>;
  onDecide: (target: ReviewTarget, file: ReviewFile, decision: Decision) => Promise<void>;
};

function sameTarget(a: ReviewTarget | null | undefined, b: ReviewTarget | null) {
  return Boolean(a && b && a.taskId === b.taskId && a.path === b.path);
}

export function ReviewDialog({ workspace, sessionId, initialQuery = "", history, saving, archiveError, onClose, onRetry, onDecide, onRestore }: DialogProps) {
  const { t, i18n } = useTranslation("vandReview");
  const [currentOnly, setCurrentOnly] = useState(sessionId !== null && !initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [selectedTaskId, setSelectedTaskId] = useState<string>();
  const [selectedFile, setSelectedFile] = useState<ReviewTarget>();
  const [batch, setBatch] = useState<{ taskId: string; files: ReviewFile[] }>();
  const [restored, setRestored] = useState(0);
  const [confirm, setConfirm] = useState<ReviewTarget | null>(null);
  const [preview, setPreview] = useState<{ target: ReviewTarget; revision: number; patch?: string; error?: ReturnType<typeof reviewError> }>();
  const [diffAttempt, setDiffAttempt] = useState(0);
  const [actionError, setActionError] = useState<{ target: ReviewTarget; key: ReturnType<typeof reviewError> | "workspaceBusy" | "editorBusy" }>();
  const undoHint = useId();
  const confirmHint = useId();
  const submitting = useRef(false);
  const historyPanel = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);
  const restoreSelection = useRef<ReviewTarget | null>(null);
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }), [locale]);

  const scope = useMemo(() => currentOnly ? history.tasks.filter((task) => task.sessionId === sessionId) : history.tasks,
    [currentOnly, history.tasks, sessionId]);
  const search = query.trim().replace(/\\/g, "/").toLowerCase();
  const matches = useMemo(() => scope.flatMap((task) => {
    const files = search ? task.files.filter((file) => file.path.toLowerCase().includes(search)) : task.files;
    return search && !files.length ? [] : [{ task, files }];
  }), [scope, search]);
  const selection = matches.find(({ task }) => task.id === selectedTaskId) ?? matches[0];
  const task = selection?.task;
  const file = selection?.files.find((item) => selectedFile?.taskId === task?.id && item.path === selectedFile.path)
    ?? selection?.files[0];
  const eligible = task?.status === "completed"
    ? selection.files.filter((item) => item.decision === "pending" && !item.reason && item.kind !== "unknown") : [];
  const taskId = task?.id;
  const path = file?.path;
  const target = useMemo(() => taskId && path ? { taskId, path } : null, [taskId, path]);
  const selectedPreview = preview?.revision === history.revision && sameTarget(preview.target, target) ? preview : undefined;
  const diffError = selectedPreview?.error;
  const workspaceBusy = useChatStore((state) => reviewWorkspaceBusy(state, workspace));
  const editorBusy = useFilesStore((state) => Boolean(path && reviewEditorBusy(state, workspace, path)));
  const undoBlocked = workspaceBusy ? "workspaceBusy" : editorBusy ? "editorBusy" : file?.reason ? undoReason(file.reason) :
    diffError ?? (selectedPreview?.patch && /^@@ /m.test(selectedPreview.patch) ? null : selectedPreview ? "noDiff" : "checkingDiff");
  const showConfirm = Boolean(file?.decision === "pending" && sameTarget(confirm, target));
  const undoLabel = file?.kind === "added" ? t("confirmDelete") : t("confirmUndo");
  const action = sameTarget(actionError?.target, target) ? actionError?.key : undefined;

  useEffect(() => {
    if (!target) return;
    let current = true;
    reviewDiff(workspace, target.taskId, target.path).then(
      (patch) => { if (current) setPreview({ target, revision: history.revision, patch }); },
      (error: unknown) => { if (current) setPreview({ target, revision: history.revision, error: reviewError(error, "diffError") }); },
    );
    return () => { current = false; };
  }, [workspace, target, history.revision, diffAttempt]);

  useLayoutEffect(() => {
    // A successful choice unmounts the focused action. Keep keyboard
    // navigation and Escape inside the dialog, even on a slow IPC reply.
    const finished = sameTarget(restoreSelection.current, target) && file?.decision !== "pending";
    if (!saving && !showConfirm && !batch && (wasConfirming.current || finished)) {
      historyPanel.current?.querySelector<HTMLElement>(".vr-file-button[aria-pressed=true]")?.focus({ preventScroll: true });
      restoreSelection.current = null;
    }
    wasConfirming.current = showConfirm || Boolean(batch);
  }, [showConfirm, saving, file?.decision, target, batch]);

  function close() {
    if (submitting.current) return;
    if (batch) setBatch(undefined);
    else if (showConfirm) setConfirm(null);
    else onClose();
  }

  function selectFile(next: ReviewTarget) {
    if (sameTarget(target, next)) return;
    setPreview(undefined);
    setActionError(undefined);
    setConfirm(null);
    setSelectedTaskId(next.taskId);
    setSelectedFile(next);
  }

  async function submit(decision: Decision) {
    if (!target || !file || saving || submitting.current || history.loading || history.failed || file.decision !== "pending") return;
    if (decision === "undone" && (!showConfirm || undoBlocked)) return;
    // A store write can land before React has painted the disabled state.
    const block = reviewWorkspaceBusy(useChatStore.getState(), workspace) ? "workspaceBusy" :
      decision === "undone" && reviewEditorBusy(useFilesStore.getState(), workspace, target.path) ? "editorBusy" : null;
    if (block) {
      setActionError({ target, key: block });
      return;
    }
    setSelectedTaskId(target.taskId);
    setSelectedFile(target);
    submitting.current = true;
    restoreSelection.current = target;
    setActionError(undefined);
    try {
      await onDecide(target, file, decision);
      setConfirm(null);
    } catch (error) {
      restoreSelection.current = null;
      const key = reviewError(error, "actionError");
      setActionError({ target, key });
      if (key === "stale" || key === "changed" || key === "unavailable") {
        setConfirm(null);
        onRetry();
      }
    } finally {
      submitting.current = false;
    }
  }

  function time(value: number) {
    return Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? date.format(value) : t("unknown");
  }

  return (
    <ModalShell label={batch ? t("checkpoint") : showConfirm ? t("undoTitle") : t("title")} onClose={close}
      className={batch ? "vr-checkpoint-modal" : showConfirm ? "vr-confirm" : "vr-modal"}>
      <div ref={historyPanel} className="vr-dialog" hidden={showConfirm || Boolean(batch)}>
        <header className="vr-header">
          <div className="min-w-0">
            <h2 className="text-title-3-semibold text-text-primary">{t("title")}</h2>
            <p className="mt-1 text-caption-1-regular text-text-secondary">{t("scope")}</p>
          </div>
          <Button size="small" variant="ghost" iconOnly leadingIcon={X} className="shrink-0"
            aria-label={t("translation:common.close")} disabled={saving} onClick={close} />
        </header>
        <div className="vr-filters">
          <div className="vr-scope" role="group" aria-label={t("history")}>
            <Button size="small" variant="ghost" aria-pressed={currentOnly}
              disabled={sessionId === null || saving} onClick={() => {
                if (!currentOnly) { setCurrentOnly(true); setConfirm(null); setSelectedTaskId(undefined); setSelectedFile(undefined); }
              }}>{t("current")}</Button>
            <Button size="small" variant="ghost" aria-pressed={!currentOnly}
              disabled={saving} onClick={() => {
                if (currentOnly) { setCurrentOnly(false); setConfirm(null); setSelectedTaskId(undefined); setSelectedFile(undefined); }
              }}>{t("all")}</Button>
          </div>
          <Input size="small" className="vr-search" leadingIcon={Search} isDisabled={saving}
            value={query} onChange={(value) => { setQuery(value); setConfirm(null); }}
            placeholder={t("search")} />
        </div>
        {restored > 0 && <p role="status" className="vr-completed text-caption-1-regular">{t("restored", { count: restored })}</p>}
        {archiveError && <p className="vr-alert" role="status">{t("archiveError")}</p>}
        {history.failed && <div className="vr-alert vr-feedback" role="alert">
          <span>{t("listError")}</span>
          <Button size="xs" variant="secondary" disabled={saving} onClick={onRetry}>{t("retry")}</Button>
        </div>}
        <div className="vr-content" aria-busy={history.loading || saving}>
          {matches.length === 0 && (!history.failed || scope.length > 0) && (
            <p className="vr-empty text-body-medium text-text-secondary" role="status">
              {history.loading ? t("translation:common.loading") : search && scope.length ? t("noMatch") : t(currentOnly ? "emptyCurrent" : "empty")}
            </p>
          )}
          {task && (
            <>
              <section className="vr-history" aria-label={t("history")}>
                <h3 className="vr-section-label">{t("history")}</h3>
                <ul className="vr-task-list">
                  {matches.map(({ task: row, files }) => (
                    <li key={row.id}>
                      <button type="button" className="vr-nav-button vr-task-button" aria-pressed={row.id === task.id}
                        disabled={saving} onClick={() => {
                          if (row.id === task.id) return;
                          setConfirm(null);
                          setSelectedTaskId(row.id);
                          setSelectedFile(undefined);
                          setPreview(undefined);
                          setActionError(undefined);
                        }}>
                        <span className="vr-task-line">
                          <span>{time(row.endedAt)}</span>
                          <span className={row.status === "completed" ? "vr-completed" : "text-text-warning-primary"}>{t(row.status)}</span>
                        </span>
                        <span className="vr-task-line text-text-tertiary">
                          <span>{t(sessionId !== null && row.sessionId === sessionId ? "current" : "other")}</span>
                          <span>{t("fileCount", { count: files.length })}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="vr-details" aria-label={t("files")}>
                <dl className="vr-task-meta text-caption-1-regular">
                  <div><dt>{t("started")}</dt><dd>{time(task.startedAt)}</dd></div>
                  <div><dt>{t("ended")}</dt><dd>{time(task.endedAt)}</dd></div>
                  <div><dt>{t("model")}</dt><dd>{task.model || t("unknown")}</dd></div>
                </dl>
                {task.partial && <p className="vr-alert">{t("partial")}</p>}
                <div className="vr-feedback">
                  <h3 className="vr-section-label">{t("files")}</h3>
                  {eligible.length > 0 && <Button size="xs" variant="secondary" disabled={saving || history.loading || history.failed}
                    onClick={() => {
                      setSelectedTaskId(task.id);
                      setRestored(0);
                      setActionError(undefined);
                      setBatch({ taskId: task.id, files: eligible });
                    }}>{t("openCheckpoint")}</Button>}
                </div>
                {selection.files.length > 0 ? <ul className="vr-file-list">
                  {selection.files.map((item) => (
                    <li key={item.path}>
                      <button type="button" className="vr-nav-button vr-file-button"
                        aria-pressed={item.path === path} disabled={saving}
                        onClick={() => selectFile({ taskId: task.id, path: item.path })}>
                        <bdi className="vr-file-path" dir="ltr">{item.path}</bdi>
                        <span className="vr-file-kind">{t(item.kind)}</span>
                        <span className={"vr-decision vr-decision-" + item.decision}>{t(item.decision)}</span>
                        <span className="vr-file-stats"><span className="vr-add-text">+{item.added}</span> <span className="vr-remove-text">−{item.removed}</span></span>
                      </button>
                    </li>
                  ))}
                </ul> : <p className="text-caption-1-regular text-text-secondary">{t("emptyFiles")}</p>}
                {file && target && (
                  <div className="vr-file-detail">
                    <div className="vr-preview-header">
                      <h4 className="min-w-0 text-caption-1-semibold text-text-primary">
                        <bdi className="vr-file-path" dir="ltr">{file.path}</bdi>
                      </h4>
                      {file.decision === "pending" && <div className="vr-actions">
                        <Button size="small" variant="secondary" disabled={saving || history.loading || history.failed}
                          aria-disabled={workspaceBusy || undefined} aria-describedby={workspaceBusy ? undoHint : undefined}
                          onClick={() => { if (!workspaceBusy) void submit("kept"); }}>{t("keep")}</Button>
                        <Button size="small" variant="ghost" className="vr-undo-button"
                          disabled={saving || history.loading || history.failed} aria-disabled={Boolean(undoBlocked) || undefined}
                          aria-describedby={undoBlocked ? undoHint : undefined}
                          onClick={() => {
                            if (!undoBlocked && !submitting.current) {
                              setActionError(undefined);
                              setSelectedTaskId(target.taskId);
                              setSelectedFile(target);
                              setConfirm(target);
                            }
                          }}>{t("undo")}</Button>
                      </div>}
                    </div>
                    {file.decision === "pending" && undoBlocked && <p id={undoHint} className="vr-note text-text-secondary">{t(undoBlocked)}</p>}
                    {saving && <p className="vr-note" role="status">{t("saving")}</p>}
                    {action && !showConfirm && <p className="vr-note text-text-error-primary" role="alert">{t(action)}</p>}
                    {diffError ? <div className="vr-diff-message vr-feedback" role="status">
                      <span>{t(file.reason && diffError === "unavailable" ? "noDiff" : diffError)}</span>
                      {(!file.reason || diffError !== "unavailable") &&
                        <Button size="xs" variant="secondary" disabled={saving} onClick={() => {
                          setPreview(undefined);
                          setDiffAttempt((attempt) => attempt + 1);
                        }}>{t("retry")}</Button>}
                    </div> : selectedPreview?.patch !== undefined ? (
                      <ReviewDiff key={JSON.stringify([target.taskId, target.path])} patch={selectedPreview.patch} />
                    ) : <p className="vr-diff-message" role="status">{t("translation:common.loading")}</p>}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
      {batch && <Checkpoint {...batch} workspace={workspace} working={submitting} onBack={close}
        blocked={saving || history.loading || history.failed} onRestore={async (id, files) => {
          const conflicts = await onRestore(id, files);
          if (!conflicts.length) {
            setRestored(files.length);
            setBatch(undefined);
          }
          return conflicts;
        }} />}
      {showConfirm && file && (
        <div>
          <h2 className="text-title-3-semibold text-text-primary">{t("undoTitle")}</h2>
          <p className="mt-2 text-body-medium"><bdi className="vr-file-path" dir="ltr">{file.path}</bdi></p>
          <p className="mt-2 text-body-medium text-text-primary">{t(file.kind === "added" ? "removeAdded" : file.kind === "deleted" ? "restoreDeleted" : "restoreFile")}</p>
          <p className="mt-2 text-caption-1-regular text-text-secondary">{t("undoScope")} {t("undoLatest")}</p>
          {undoBlocked && <p id={confirmHint} className="mt-2 text-caption-1-regular text-text-warning-primary" role="status">{t(undoBlocked)}</p>}
          {action && <p className="mt-2 text-caption-1-regular text-text-error-primary" role="alert">{t(action)}</p>}
          {saving && <p className="mt-2 text-caption-1-regular text-text-secondary" role="status">{t("saving")}</p>}
          <div className="vr-confirm-actions">
            <Button variant="secondary" size="small" autoFocus disabled={saving}
              onClick={() => setConfirm(null)}>{t("translation:common.cancel")}</Button>
            <Button variant="danger" size="small" disabled={saving || history.loading || history.failed}
              aria-disabled={Boolean(undoBlocked) || undefined} aria-describedby={undoBlocked ? confirmHint : undefined}
              onClick={() => void submit("undone")}>{undoLabel}</Button>
          </div>
        </div>
      )}
    </ModalShell>
  );
}
