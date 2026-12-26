import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { ipc } from "@/lib/ipc";
import type { Profile } from "../billing";
import {
  emptyMemory, isCredentialLike, memoryFieldLimit, memoryFields, memoryIssue, memoryKey,
  newTechnologyNames, packageCandidates, packageSizeLimit, readMemory, readNativeMemoryId,
  saveMemory, saveNativeMemoryId, type MemoryField,
} from "./memory-data";
import "./memory.copy";
import "./memory.css";

type MemoryPanelProps = {
  workspace: string;
  sessionId: string | null;
  profile: Profile;
  supportsImages: boolean;
  onInsert: (text: string) => void;
  onClose: () => void;
};

type Notice = "saved" | "cleared" | "saveError" | "clearError" | "syncedNative" | "syncError";
type PackageResult = { names: string[] } | "readingPackage" | "wrongFile" | "largeFile" | "packageError" | "tooLong";

export function MemoryPanel({ workspace, sessionId, profile, onInsert }: MemoryPanelProps) {
  const { t } = useTranslation("vandMemory");
  const storageKey = memoryKey(profile.email, workspace);
  if (!storageKey) return <p className="vand-memory__hint">{t("unavailable")}</p>;
  return <MemoryEditor key={JSON.stringify([storageKey, sessionId])} storageKey={storageKey} workspace={workspace} onInsert={onInsert} />;
}

function loadSnapshot(key: string) {
  try {
    return { memory: readMemory(key), failed: false };
  } catch {
    return { memory: null, failed: true };
  }
}

function MemoryEditor({ storageKey, workspace, onInsert }: Pick<MemoryPanelProps, "onInsert"> & { storageKey: string; workspace: string }) {
  const { t } = useTranslation("vandMemory");
  const [stored, setStored] = useState(() => loadSnapshot(storageKey));
  const [draft, setDraft] = useState(stored.memory ?? emptyMemory);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [packageResult, setPackageResult] = useState<PackageResult | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const stackInput = useRef<HTMLTextAreaElement>(null);
  const clearButton = useRef<HTMLButtonElement | null>(null);
  const readGeneration = useRef(0);
  const id = useId();

  useEffect(() => () => { readGeneration.current += 1; }, []);

  const issue = memoryIssue(draft);
  const dirty = memoryFields.some((field) => draft[field].trim() !== (stored.memory ?? emptyMemory)[field]);
  const sections = memoryFields.flatMap((field) => {
    const text = draft[field].trim();
    return text ? ["### " + t(field) + "\n" + text] : [];
  });
  const preview = !issue && sections.length ? ["## " + t("promptTitle"), ...sections].join("\n\n") : "";
  const candidates = packageResult && typeof packageResult === "object"
    ? newTechnologyNames(draft.stack, packageResult.names) : [];

  function updateField(field: MemoryField, text: string) {
    setDraft((current) => ({ ...current, [field]: text }));
    setNotice(null);
    setConfirmClear(false);
  }

  function save() {
    if (!dirty || issue) return;
    try {
      const memory = saveMemory(storageKey, draft);
      setStored({ memory, failed: false });
      setDraft(memory ?? emptyMemory);
      setNotice("saved");
    } catch {
      setNotice("saveError");
    }
  }

  function clear() {
    try {
      saveMemory(storageKey, emptyMemory);
      const linkedId = readNativeMemoryId(storageKey);
      if (linkedId && typeof ipc.memoryRemove === "function") {
        void ipc.memoryRemove(linkedId).catch(() => {});
        saveNativeMemoryId(storageKey, null);
      }
      readGeneration.current += 1;
      setPackageResult(null);
      setStored({ memory: null, failed: false });
      setDraft(emptyMemory);
      setNotice("cleared");
      stackInput.current?.focus();
    } catch {
      setNotice("clearError");
      clearButton.current?.focus();
    }
    setConfirmClear(false);
  }

  async function syncToNative() {
    if (!preview || issue || syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const folder = workspace.split(/[\\/]/).filter(Boolean).at(-1) ?? workspace;
      const content = `[${folder}]\n${preview}`;
      const existingId = readNativeMemoryId(storageKey);
      let entryId: string | null = null;
      if (existingId && typeof ipc.memoryUpdate === "function") {
        try {
          const updated = await ipc.memoryUpdate(existingId, content);
          entryId = updated?.id ?? existingId;
        } catch {
          entryId = null;
        }
      }
      if (!entryId && typeof ipc.memoryAdd === "function") {
        const added = await ipc.memoryAdd({ botId: null, target: "memory", content });
        entryId = added?.id ?? null;
      }
      if (!entryId) throw new Error("Native memory unavailable");
      saveNativeMemoryId(storageKey, entryId);
      setNotice("syncedNative");
    } catch {
      setNotice("syncError");
    } finally {
      setSyncing(false);
    }
  }

  async function selectPackage(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const generation = ++readGeneration.current;
    if (file.name !== "package.json") {
      setPackageResult("wrongFile");
      return;
    }
    if (file.size > packageSizeLimit) {
      setPackageResult("largeFile");
      return;
    }
    setPackageResult("readingPackage");
    try {
      const text = await file.text();
      if (generation === readGeneration.current) setPackageResult({ names: packageCandidates(text) });
    } catch {
      if (generation === readGeneration.current) setPackageResult("packageError");
    }
  }

  function applyCandidates() {
    if (!candidates.length) return;
    const stack = [draft.stack.trim(), candidates.join(", ")].filter(Boolean).join("\n");
    if (stack.length > memoryFieldLimit) {
      setPackageResult("tooLong");
      return;
    }
    updateField("stack", stack);
    setPackageResult(null);
    stackInput.current?.focus();
  }

  const errorNotice = notice === "saveError" || notice === "clearError" || notice === "syncError";

  return (
    <div className="vand-memory">
      <p className="vand-memory__hint">{t("scope")}</p>
      {stored.failed && <p role="alert" className="vand-memory__error">{t("loadError")}</p>}
      <div className="vand-memory__columns">
        <div className="vand-memory__fields">
          {memoryFields.map((field) => {
            const invalid = draft[field].length > memoryFieldLimit || isCredentialLike(draft[field]);
            const fieldId = id + "-" + field;
            return <div key={field} className="vand-memory__field">
              <label htmlFor={fieldId}>{t(field)}</label>
              <textarea id={fieldId} ref={field === "stack" ? stackInput : undefined} rows={3} maxLength={memoryFieldLimit}
                autoComplete="off" spellCheck={false} value={draft[field]} onChange={(event) => updateField(field, event.currentTarget.value)}
                aria-invalid={invalid || undefined} aria-describedby={invalid ? id + "-error" : undefined} />
            </div>;
          })}
          <div className="vand-memory__metadata">
            <input ref={fileInput} type="file" accept=".json" hidden onChange={(event) => void selectPackage(event)} />
            <Button type="button" variant="secondary" size="small" aria-describedby={id + "-file-hint"}
              onClick={() => fileInput.current?.click()}>{t("chooseFile")}</Button>
            <p className="vand-memory__hint" id={id + "-file-hint"}>{t("packageHint")}</p>
            <div className="vand-memory__hint" role="status">
              {typeof packageResult === "string" ? t(packageResult, { limit: memoryFieldLimit })
                : packageResult ? candidates.join(", ") || t("noCandidates") : null}
            </div>
            {candidates.length > 0 && <div className="vand-memory__actions">
              <Button type="button" variant="secondary" size="small" onClick={applyCandidates}>{t("applyCandidates")}</Button>
              <Button type="button" variant="ghost" size="small" onClick={() => setPackageResult(null)}>{t("dismissCandidates")}</Button>
            </div>}
          </div>
        </div>
        <section className="vand-memory__preview" aria-labelledby={id + "-preview"}>
          <h3 id={id + "-preview"}>{t("preview")}</h3>
          {issue ? <p role="alert" className="vand-memory__error" id={id + "-error"}>
            {t(issue, { limit: memoryFieldLimit })}
          </p> : preview ? <pre>{preview}</pre> : <p className="vand-memory__hint">{t("previewEmpty")}</p>}
          {preview && <p className="vand-memory__hint">{t("insertHint")}</p>}
        </section>
      </div>
      <div id={id + "-clear"} className="vand-memory__confirm" hidden={!confirmClear}>
        {confirmClear && <>
          <p>{t("clearQuestion")}</p>
          <div className="vand-memory__actions">
            <Button type="button" variant="secondary" size="small" autoFocus onClick={() => {
              setConfirmClear(false);
              clearButton.current?.focus();
            }}>{t("cancel")}</Button>
            <Button type="button" variant="danger" size="small" onClick={clear}>{t("confirmClear")}</Button>
          </div>
        </>}
      </div>
      <div className="vand-memory__footer">
        <Button type="button" variant="ghost" size="small"
          disabled={!stored.memory && !stored.failed && !dirty}
          aria-expanded={confirmClear} aria-controls={id + "-clear"}
          onClick={(event) => {
            clearButton.current = event.currentTarget;
            setConfirmClear((current) => !current);
          }}>{t("clear")}</Button>
        <div className="vand-memory__actions">
          <Button type="button" variant="secondary" size="small" disabled={!preview || !!issue || confirmClear || syncing}
            title={t("syncHint")} onClick={() => void syncToNative()}>
            {t(syncing ? "syncingNative" : "syncNative")}
          </Button>
          <Button type="button" variant="secondary" size="small" disabled={!dirty || !!issue || confirmClear}
            onClick={save}>{t("save")}</Button>
          <Button type="button" variant="primary" size="small" disabled={!preview || confirmClear}
            onClick={() => { if (preview) onInsert(preview); }}>{t("insert")}</Button>
        </div>
      </div>
      <div className="vand-memory__hint" role="status">{notice && !errorNotice && t(notice)}</div>
      {errorNotice && <p role="alert" className="vand-memory__error">{t(notice)}</p>}
    </div>
  );
}
