import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { sessionKey, useChatStore } from "@/features/chat/store";
import { ipc } from "@/lib/ipc";
import { isWeb, pickSavePath } from "@/lib/platform";
import type { Profile } from "../billing";
import { collectTranscript, draftText, encodeTranscript, maxBytes, parseBackup, type Transcript } from "./transcript";
import { checkpointId, recoveryKey, saveDraft, toggleRecovery, useDraftRecovery, useRecoveryState } from "./recovery";
import "./backup.copy";

type Source = { profile: Profile; workspace: string; sessionId: string | null };
type Props = Source & { onInsert: (text: string) => void };
const muted = "text-caption-1-regular text-text-secondary";
const actions = "flex flex-wrap items-center gap-2";
const textBlock = "max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background-secondary-default p-2 text-body-2-regular";
const pageSize = 8;

export function DraftRecovery({ profile, workspace, sessionId }: Source) {
  useDraftRecovery(recoveryKey(profile.email, workspace), sessionKey("codex", sessionId, workspace));
  return null;
}

export function RecoveryHint({ profile, workspace, onOpen }: Source & { onOpen: () => void }) {
  const { t } = useTranslation("vandBackup");
  const { rows, issue } = useRecoveryState(recoveryKey(profile.email, workspace));
  if (!issue && !rows.length) return null;
  return <Button variant="secondary" size="small" onClick={onOpen}>
    {issue ? t(issue) : t("available", { n: rows.length })}
  </Button>;
}

function RecoveryPanel({ profile, workspace, sessionId, onInsert }: Props) {
  const { t } = useTranslation("vandBackup");
  const key = recoveryKey(profile.email, workspace);
  const chat = sessionKey("codex", sessionId, workspace);
  const { enabled, rows, issue } = useRecoveryState(key);
  return <section className="space-y-2 border-t border-border-button-default pt-3">
    <div className={actions + " justify-between"}>
      <h3>{t("recovery")}</h3>
      <Button size="xs" variant="secondary" onClick={() => {
        toggleRecovery(key, !enabled);
        const current = useChatStore.getState().drafts[chat];
        if (!enabled && current) saveDraft(key, checkpointId(key, chat), current);
      }}>{t(enabled ? "disable" : "enable")}</Button>
    </div>
    <p className={muted}>{t("help")}</p>
    {issue && <p role="alert">{t(issue)}</p>}
    {rows.map(row => <details className="space-y-2" key={row.id}>
      <summary className="cursor-pointer">{new Date(row.at).toLocaleString()} · {row.text.slice(0, 40)}</summary>
      <pre className={textBlock}>{row.text}</pre>
      <div className={actions}>
        <Button variant="secondary" size="xs" onClick={() => onInsert(row.text)}>{t("restore")}</Button>
        <Button variant="ghost" size="xs" onClick={() => saveDraft(key, row.id, "")}>{t("remove")}</Button>
      </div>
    </details>)}
  </section>;
}

export function BackupPanel(props: Props) {
  const { t } = useTranslation("vandBackup");
  const { sessionId, workspace } = props;
  const chat = sessionKey("codex", sessionId, workspace);
  const loading = useChatStore(state => !!state.bySession[chat]?.loading);
  const older = useChatStore(state => state.bySession[chat]?.nextBefore != null);
  const remote = useChatStore(state => state.sessions.some(s => s.sessionId === sessionId && s.remote));
  const picker = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [source, setSource] = useState("loaded");
  const [data, setData] = useState<Transcript>();
  const [excluded, setExcluded] = useState(new Set<number>());
  const [page, setPage] = useState(0);
  const rows = data?.rows ?? [];
  const selected = rows.filter((_, i) => !excluded.has(i));
  const draft = draftText(selected);
  const offset = page * pageSize;
  useEffect(() => () => task.current?.abort(), []);

  async function run(action: "loaded" | "full" | "restored" | "json" | "md", file?: File) {
    if (task.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    task.current = controller;
    setBusy(true);
    setNotice("");
    const saving = action === "json" || action === "md";
    try {
      if (saving) {
        const body = encodeTranscript(selected, action);
        const name = "VandCode-" + new Date().toISOString().replace(/[:.]/g, "-") + "." + action;
        const path = await pickSavePath(t("save"), name);
        if (!path || signal.aborted) return;
        if (!path.toLowerCase().endsWith("." + action)) throw new Error("extension");
        // Reserve a new name. Don't overwrite another backup if the dialog returns an existing path.
        await ipc.createFile(path);
        await ipc.writeFile(path, body);
        if (!signal.aborted) setNotice("saved");
        return;
      }
      setData(undefined);
      let result: Transcript;
      if (action === "restored") {
        if (!file || file.size > maxBytes) throw new Error("large");
        result = parseBackup(await file.text());
      } else {
        const session = useChatStore.getState().bySession[chat];
        if (session?.loading || (action === "full" && (remote || !sessionId))) throw new Error("history");
        result = await collectTranscript(session?.messages ?? [], action === "full" ? session?.nextBefore ?? null : null,
          cursor => ipc.loadSessionPage("codex", sessionId!, 100, cursor), signal);
      }
      if (signal.aborted) return;
      setPage(0);
      setExcluded(new Set());
      setSource(action);
      setData(result);
      if (!result.rows.length) setNotice("empty");
    } catch (error) {
      if (!signal.aborted) setNotice(error instanceof Error && error.message === "large" ? "large" :
        saving ? "failed" : action === "restored" ? "invalid" : "history");
    } finally {
      task.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return <>
    <p className={muted}>{t("scope")}</p>
    <div className={actions}>
      <Button variant="secondary" size="small" disabled={busy || loading} onClick={() => void run("loaded")}>{t("preview")}</Button>
      {older && !remote && sessionId && <Button variant="secondary" size="small" disabled={busy || loading}
        onClick={() => void run("full")}>{t("full")}</Button>}
      <Button variant="secondary" size="small" disabled={busy} onClick={() => picker.current?.click()}>{t("import")}</Button>
      <input ref={picker} type="file" accept=".json" hidden onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void run("restored", file);
      }} />
    </div>
    {busy && <p role="status">{t("busy")}</p>}
    {notice && <p role={notice === "saved" || notice === "empty" ? "status" : "alert"}>{t(notice)}</p>}
    {data && rows.length > 0 && <section className="space-y-3">
      <h3>{t(source)}</h3>
      <div className={actions}>
        <label><input type="checkbox" disabled={busy} checked={!excluded.size}
          onChange={e => setExcluded(new Set(e.target.checked ? [] : rows.keys()))} /> {t("select")}</label>
        <span className={muted}>{t("rows", { n: selected.length, total: rows.length, skipped: data.omitted })}</span>
      </div>
      <div className="max-h-64 space-y-2 overflow-auto">
        {rows.slice(offset, offset + pageSize).map((row, index) => {
          const i = index + offset;
          return <label key={i} className="block cursor-pointer">
            <input type="checkbox" checked={!excluded.has(i)} disabled={busy} onChange={() => {
              const next = new Set(excluded);
              if (next.has(i)) next.delete(i); else next.add(i);
              setExcluded(next);
            }} /> {i + 1} · {t(row.role)}
            <span className={"block " + textBlock}>{row.text}</span>
          </label>;
        })}
      </div>
      {rows.length > pageSize && <div className={actions}>
        <Button size="xs" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("prev")}</Button>
        {page + 1} / {Math.ceil(rows.length / pageSize)}
        <Button size="xs" variant="ghost" disabled={offset + pageSize >= rows.length} onClick={() => setPage(page + 1)}>{t("next")}</Button>
      </div>}
      <p className={muted}>{t("info")}</p>
      {draft === null && <p role="status">{t("tooLong")}</p>}
      <div className={actions + " justify-end"}>
        {!isWeb && (["md", "json"] as const).map(kind =>
          <Button key={kind} size="small" variant="secondary" disabled={busy || !selected.length}
            onClick={() => void run(kind)}>{t("save")} {kind === "md" ? "Markdown" : "JSON"}</Button>)}
        <Button variant="primary" size="small" disabled={!draft || busy}
          onClick={() => draft && props.onInsert(draft)}>{t("restore")}</Button>
      </div>
    </section>}
    <RecoveryPanel {...props} />
  </>;
}
