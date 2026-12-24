import { useRef, useState, type MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { useChatStore } from "@/features/chat/store";
import { invoke } from "@tauri-apps/api/core";
import type { Profile } from "../billing";
import { reviewWorkspaceBusy } from "../review/review-safety";
import { applyChanges, previewChanges, type ChangeSet } from "./integration";
import { leafSources } from "./dependencies";
import { selection, type Source, type Team } from "./team";
import { issueKey } from "./team.copy";

const muted = "text-caption-1-regular text-text-secondary";
const actions = "flex flex-wrap justify-end gap-2";
const fileKind = { add: "addFile", modify: "modifyFile", delete: "deleteFile" };

export function IntegrationPane({ source, board, busyRef, back, close }: {
  source: Source; board: Team; busyRef: MutableRefObject<boolean>; back: () => void; close: () => void;
}) {
  const { t } = useTranslation("vandTeam");
  const completed = board.rows.flatMap((r, i) => r.status === "completed" && r.tree && !r.tree.issue ? [i] : []);
  const [selected, setSelected] = useState(() => leafSources(board.rows, completed));
  const [preview, setPreview] = useState<ChangeSet>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [applied, setApplied] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const route = useChatStore(s => s.active);
  const current = route?.workspacePath === source.workspace && route.sessionId === source.sessionId &&
    route.engine === "codex" ? selection(useChatStore.getState(), source) : null;

  async function run(task: () => Promise<void>, fallback: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    heading.current?.focus();
    setBusy(true);
    setError(undefined);
    try { await task(); }
    catch (e) {
      if (!applied) setPreview(undefined);
      const key = issueKey(e);
      setError(key === "issue" || key === "changed" ? fallback : key);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  const testPrompt = t("testing");
  async function test() {
    const latest = await invoke<Profile | null>("vand_profile");
    const state = useChatStore.getState();
    const active = state.active;
    if (!latest || latest.email !== source.profile.email || latest.expires_at !== source.profile.expires_at) throw "account";
    const actual = selection(state, { ...source, profile: latest });
    if (!current || !actual || actual.model !== current.model || actual.provider !== current.provider ||
        actual.permission !== current.permission || !active || active.sessionId !== source.sessionId ||
        active.engine !== "codex" || active.workspacePath !== source.workspace) throw "route";
    if (reviewWorkspaceBusy(state, source.workspace)) throw "active";
    let started = false;
    await state.send(testPrompt, [], { permissionSnapshot: actual.permission,
      onStarted: () => { started = true; } }, active);
    if (!started) throw "sendError";
    close();
  }
  return <div className="space-y-3">
    <h3 ref={heading} tabIndex={-1} className="font-semibold outline-none">{t("integrate")}</h3>
    <p className={muted}>{source.workspace} · <code>{board.commit.slice(0, 12)}</code></p>
    {applied ? <>
      <p role="status">{t("done", { n: applied })}</p>
      {current && <>
        <p className={muted}>{t("testInfo")} {current.model} · {current.groupName || t("auto")}</p>
        <p className="rounded-lg bg-background-secondary-default p-3">{testPrompt}</p>
      </>}
      <div className={actions}>
        <Button size="small" variant="secondary" disabled={busy} onClick={back}>{t("backBoard")}</Button>
        {current && <Button size="small" variant="primary" disabled={busy}
          onClick={() => void run(test, "sendError")}>{t("sendTest")}</Button>}
      </div>
    </> : <>
      <p className={muted}>{t("explain")}</p>
      <fieldset disabled={busy} className="grid gap-2">
        <legend className="mb-2">{t("sources")}</legend>
        {completed.map(i => <label key={i} className="flex items-center gap-2">
          <input type="checkbox" checked={selected.includes(i)} onChange={e => {
            setPreview(undefined); setError(undefined);
            setSelected(e.target.checked ? [...selected, i].sort() : selected.filter(n => n !== i));
          }} />
          <b>{i + 1} · {t(board.rows[i].role)}</b>
          <code className={muted}>{board.rows[i].tree?.branch}</code>
        </label>)}
      </fieldset>
      {preview && <>
        {preview.files.map(file => <details key={file.path}
          className="rounded-lg border border-border-button-default p-2">
          <summary className="cursor-pointer select-text">
            <span className="mr-2 text-caption-1-medium">{t(fileKind[file.kind])}</span>
            <bdi>{file.path}</bdi>
            <span className={muted}> · {file.branches.map(branch =>
              "#" + (board.rows.findIndex(r => r.tree?.branch === branch) + 1)).join(" ")}</span>
            {file.conflict && <span className="ml-2 text-text-error-primary">{t("conflict")} · {file.conflict}</span>}
          </summary>
          {file.diff && <pre dir="ltr" className="mt-2 max-h-72 select-text overflow-auto rounded-md bg-background-secondary-default p-2 text-xs">
            {file.diff.split("\n").map((line, i) => <span key={i} className={line.startsWith("+") ?
              "text-status-green-text" : line.startsWith("-") ? "text-status-rose-text" : ""}>{line}{"\n"}</span>)}
          </pre>}
        </details>)}
        {preview.blocked ? <p role="alert" className="text-text-error-primary">{t("conflicts")}</p> :
          <p role="status" className={muted}>{t(preview.files.length ? "notStage" : "nothing")}</p>}
      </>}
      <div className={actions}>
        <Button variant="secondary" size="small" disabled={busy} onClick={back}>{t("backBoard")}</Button>
        {preview && !preview.blocked && preview.files.length > 0 ?
          <Button variant="primary" size="small" disabled={busy} onClick={() => void run(async () => {
            await applyChanges(source, board, selected, preview);
            setApplied(preview.files.length);
            setPreview(undefined);
          }, "applyError")}>{busy ? t("applying") : t("apply", { n: preview.files.length })}</Button> :
          <Button variant="primary" size="small" disabled={!selected.length || busy}
            onClick={() => void run(async () => setPreview(await previewChanges(source, board, selected)), "unavailable")}>
            {t(busy ? "check" : "inspect")}
          </Button>}
      </div>
    </>}
    {error && <p role="alert" className="text-text-error-primary">{t(error)}</p>}
  </div>;
}
