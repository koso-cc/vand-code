import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { useChatStore } from "@/features/chat/store";
import { useFilesStore } from "@/features/files/store";
import { checkpointReview, type ReviewFile } from "./api";
import { reviewEditorBusy, reviewError, reviewWorkspaceBusy } from "./review-safety";

type Props = {
  taskId: string;
  workspace: string;
  files: ReviewFile[];
  blocked: boolean;
  onBack: () => void;
  onRestore: (taskId: string, files: ReviewFile[]) => Promise<string[]>;
  working: { current: boolean };
};

export function Checkpoint({ taskId, workspace, files, blocked, working, onBack, onRestore }: Props) {
  const { t } = useTranslation("vandReview");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [error, setError] = useState<ReturnType<typeof reviewError> | "workspaceBusy" | "editorBusy">();
  const heading = useRef<HTMLHeadingElement>(null);
  const chosen = files.filter((file) => selected.has(file.path));
  const busy = useChatStore((state) => reviewWorkspaceBusy(state, workspace));
  const dirty = useFilesStore((state) => chosen.some((file) => reviewEditorBusy(state, workspace, file.path)));
  const reason = busy ? "workspaceBusy" : dirty ? "editorBusy" : undefined;
  const disabled = blocked || pending || Boolean(reason) || !chosen.length || error === "incomplete";

  useLayoutEffect(() => { heading.current?.focus(); }, [preview]);

  function update(next: Set<string>) {
    setSelected(next);
    setConflicts([]);
    setError(undefined);
  }

  async function submit() {
    if (disabled || working.current) return;
    if (reviewWorkspaceBusy(useChatStore.getState(), workspace)) return setError("workspaceBusy");
    if (chosen.some((f) => reviewEditorBusy(useFilesStore.getState(), workspace, f.path))) return setError("editorBusy");
    heading.current?.focus({ preventScroll: true });
    working.current = true;
    setPending(true);
    setError(undefined);
    setConflicts([]);
    try {
      const problems = preview
        ? await onRestore(taskId, chosen)
        : await checkpointReview(workspace, taskId, chosen.map((f) => f.path), false);
      if (problems.length) {
        setConflicts(problems);
        setPreview(false);
      } else if (!preview) {
        setPreview(true);
      }
    } catch (err) {
      setError(reviewError(err, "actionError"));
      setPreview(false);
    } finally {
      working.current = false;
      setPending(false);
    }
  }

  return <div className="vr-checkpoint">
    <h2 ref={heading} tabIndex={-1} className="text-title-3-semibold text-text-primary">
      {t(preview ? "previewRestore" : "checkpoint")}
    </h2>
    <p className="text-caption-1-regular text-text-secondary">{t(preview ? "restoreWarning" : "checkpointScope")}</p>
    <div className="vr-feedback text-caption-1-semibold">
      <span>{t("selectedCount", { count: chosen.length })}</span>
      {!preview && <Button variant="ghost" size="xs" disabled={pending || error === "incomplete"}
        onClick={() => update(new Set(chosen.length === files.length ? [] : files.map((f) => f.path)))}>
        {t(chosen.length === files.length ? "clearAll" : "selectAll")}
      </Button>}
    </div>
    <div className="vr-restore-list">
      {(preview ? chosen : files).map((file) => <label key={file.path} className="vr-restore-file text-caption-1-regular">
        {!preview && <input type="checkbox" disabled={pending || error === "incomplete"} checked={selected.has(file.path)}
          aria-label={file.path} onChange={(e) => {
            const next = new Set(selected);
            if (e.target.checked) next.add(file.path);
            else next.delete(file.path);
            update(next);
          }} />}
        <bdi dir="ltr" className="vr-file-path">{file.path}</bdi>
        <span className={file.kind === "added" ? "text-text-error-primary" : "text-text-secondary"}>
          {t(file.kind === "added" ? "deleteNew" : file.kind === "deleted" ? "recreate" : "restoreOriginal")}
        </span>
      </label>)}
    </div>
    {conflicts.length > 0 && <div role="alert" className="vr-alert">
      {t("conflicts")}
      {conflicts.map((path) => <div key={path}><bdi className="vr-file-path" dir="ltr">{path}</bdi></div>)}
    </div>}
    {(error || reason) && <p role="alert" className="vr-alert">{t(error ?? reason!)}</p>}
    {pending && <p role="status">{t(preview ? "saving" : "translation:common.loading")}</p>}
    <div className="vr-confirm-actions">
      <Button size="small" variant="secondary" disabled={pending}
        onClick={() => preview ? setPreview(false) : onBack()}>{t(preview ? "backToSelection" : "translation:common.cancel")}</Button>
      <Button size="small" variant={preview ? "danger" : "primary"} disabled={disabled}
        onClick={() => void submit()}>{preview ? t("restoreNow", { count: chosen.length }) : t("checkRestore")}</Button>
    </div>
  </div>;
}
