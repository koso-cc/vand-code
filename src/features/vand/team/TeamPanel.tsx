import { memo, useImperativeHandle, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import Users from "lucide-react/dist/esm/icons/users";
import X from "lucide-react/dist/esm/icons/x";
import { Button } from "@/components/base/buttons/button";
import { ModalShell } from "@/components/dialogs";
import { useChatStore } from "@/features/chat/store";
import { useFilesStore } from "@/features/files/store";
import { useTerminalStore } from "@/features/terminal/store";
import { COMPOSER_PERMISSIONS } from "@/components/application/ai-chat/composer-permissions";
import {
  busy, launchTeam, selection, type Offers, previewTeam, recordCleanedTrees, restoreTeam, roles, skipPending, stopMember, targetFor,
  teamKey, useTeams, type Assignment, type Member, type Preview, type Source, type Team,
} from "./team";
import { planAssignments } from "./planner";
import { MemberPicker, TeamTotals } from "./TeamRoutes";
import { loadOffers, type MemberRoute } from "./routes";
import { leafSources, removeAssignment, validDependencies } from "./dependencies";
import { IntegrationPane } from "./IntegrationPane";
import { MemberTemplate } from "./RoleTemplates";
import { issueKey } from "./team.copy";
import { supportsWindowsVandOperations } from "../platform";
import { reviewWorkspaceBusy } from "../review/review-safety";
import { projectKey } from "../tasks/task-model";

const input = "min-w-0 rounded-lg border border-border-button-default bg-background-primary-default px-2 py-1.5 text-body-2-medium text-text-primary focus-visible:outline-2 focus-visible:outline-border-focus-ring";
const card = "rounded-xl border border-border-button-default p-3";
const small = "text-caption-1-regular text-text-secondary";
const line = "flex flex-wrap items-center justify-between gap-2";

export const TeamPanel = memo(function TeamPanel({ openPanel, quietWhenIdle = false, ...source }: Source & { openPanel?: React.RefObject<(() => void) | null>; quietWhenIdle?: boolean }) {
  const { t } = useTranslation("vandTeam");
  const [open, setOpen] = useState(false);
  const workspaceKind = useChatStore(s => s.workspaces.find(w => w.path === source.workspace)?.kind);
  const running = useTeams(s => s[teamKey(source)]?.rows.filter(busy).length ?? 0);
  useImperativeHandle(workspaceKind === "worktree" ? undefined : openPanel, () => () => setOpen(true), []);
  if (workspaceKind === "worktree") return null;
  return <>
    {(!quietWhenIdle || running > 0) && (
      <Button variant="ghost" size="xs" leadingIcon={Users} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen(true)}>{t("title")}{running > 0 && <span className="vr-pending-count">{running}</span>}</Button>
    )}
    {open && <TeamDialog source={source} close={() => setOpen(false)} />}
  </>;
});

function TeamDialog({ source, close }: { source: Source; close: () => void }) {
  const { t, i18n } = useTranslation("vandTeam");
  const canIntegrate = supportsWindowsVandOperations();
  const key = teamKey(source);
  const [saved] = useState(() => restoreTeam(key));
  const board = useTeams(s => s[key]) ?? saved;
  const [draft, setDraft] = useState(!board);
  const [goal, setGoal] = useState("");
  const [tasks, setTasks] = useState<Assignment[]>([{ role: "frontend", prompt: "" }, { role: "backend", prompt: "" }]);
  const [preview, setPreview] = useState<Preview>();
  const [integrating, setIntegrating] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const cleanupPending = useRef(false);
  const [planner, setPlanner] = useState<MemberRoute>();
  const [generating, setGenerating] = useState(false);
  const [proposed, setProposed] = useState<Assignment[]>();
  const [offers, setOffers] = useState<Offers>([]);
  const [offerError, setOfferError] = useState(false);
  useEffect(() => {
    if (!draft) return;
    let stale = false;
    void loadOffers(source.profile).then(values => {
      if (!stale) { setOffers(values); setOfferError(!values.length); }
    }, () => { if (!stale) { setOffers([]); setOfferError(true); } });
    return () => { stale = true; };
  }, [draft, source.profile]);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const [stop, setStop] = useState<Member>();
  const heading = useRef<HTMLHeadingElement>(null);
  const submitting = useRef(false);
  const ongoing = board?.rows.some(busy);
  const showForm = draft && !ongoing;
  const valid = goal.trim() && tasks.every(task => task.prompt.trim());
  const focus = () => heading.current?.focus();

  function edit(i: number, patch: Partial<Assignment>) {
    setTasks(tasks.map((task, n) => n === i ? { ...task, ...patch } : task));
  }
  function dismiss() {
    if (cleanupPending.current || generating || (integrating && submitting.current)) return;
    if (integrating) { focus(); setIntegrating(false); }
    else if (planner) { focus(); setError(undefined); setProposed(undefined); setPlanner(undefined); }
    else if (stop) { focus(); setStop(undefined); }
    else close();
  }
  async function prepare() {
    if (!valid || checking) return;
    focus();
    setChecking(true);
    setError(undefined);
    try { setPreview(await previewTeam(source)); }
    catch (e) { setError(issueKey(e)); }
    finally { setChecking(false); }
  }
  function launch() {
    if (!preview || submitting.current || !valid) return;
    focus();
    submitting.current = true;
    const assignments = tasks.map(({ role, prompt, ...rest }) => ({
      ...rest, role, prompt: [t(role) + " · " + goal.trim(), prompt.trim(), t("direction")].join("\n\n"),
    }));
    void launchTeam(source, preview, assignments, offers).catch(e => {
      setError(issueKey(e));
      setDraft(true);
    }).finally(() => { submitting.current = false; });
    setDraft(false);
    setPreview(undefined);
    setError(undefined);
  }
  function open(row: Member) {
    const state = useChatStore.getState();
    const tab = targetFor(state, source.workspace, row);
    if (!tab) { setError("stale"); return; }
    close();
    state.focusTab(tab.engine, tab.sessionId, tab.workspacePath);
  }
  async function interrupt(row: Member) {
    focus();
    setStop(undefined);
    setError(undefined);
    try { await stopMember(source.workspace, row); }
    catch { setError("stale"); }
  }
  const permission = COMPOSER_PERMISSIONS.find(p => p.id === preview?.permission);
  return <ModalShell label={t("title")} onClose={dismiss}
    className="w-[min(40rem,calc(100vw-1.5rem))] max-h-[calc(100dvh_-_2rem)] overflow-y-auto">
    <section className="space-y-3 text-body-2-medium text-text-primary [overflow-wrap:anywhere]">
      <header className={line}>
        <h2 ref={heading} tabIndex={-1} className="text-title-3-semibold outline-none">{t("title")}</h2>
        <Button variant="ghost" size="small" iconOnly leadingIcon={X} aria-label={t("translation:common.close")} disabled={cleaning} onClick={dismiss} />
      </header>
      {canIntegrate && integrating && board ? <IntegrationPane board={board} source={source} busyRef={submitting}
        back={() => { focus(); setIntegrating(false); }} close={close} />
      : planner ? <>
        <p className={small}>{t("planAsk")}</p>
        <p><strong>{planner.model} · {planner.groupName || t("auto")}</strong></p>
        <p className={card + " whitespace-pre-wrap"}>{goal.trim()}</p>
        {proposed && <>
          <Assignments tasks={proposed} />
          <p className={small}>{t("replace")}</p>
        </>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="small" disabled={generating} onClick={dismiss}>{t("back")}</Button>
          {proposed ? <Button variant="primary" size="small" onClick={() => {
            setTasks(proposed); dismiss();
          }}>{t("adopt")}</Button> : <Button variant="primary" size="small"
            disabled={generating} onClick={async () => {
              if (submitting.current) return;
              submitting.current = true;
              focus();
              setGenerating(true);
              setError(undefined);
              try {
                const current = selection(useChatStore.getState(), source);
                if (!current || current.model !== planner.model || current.provider !== planner.provider) throw "route";
                const result = await planAssignments({ goal: goal.trim(), model: planner.model,
                  provider: planner.provider, email: source.profile.email, locale: i18n.language });
                if (result.length < 2 || result.length > 4 || !validDependencies(result) ||
                  !result.every(r => roles.includes(r.role) && r.prompt.trim() && r.prompt.length <= 3000)) throw "invalid";
                setProposed(result);
              } catch (e) {
                if (!String(e).includes("VandCancelled")) {
                  setError(e === "route" ? e : "planError");
                }
              }
              finally { submitting.current = false; setGenerating(false); }
            }}>{t(generating ? "generating" : "generate")}</Button>}
        </div>
      </> : stop ? <>
        <p>{t("confirm")} · {t(stop.role)}</p>
        <p className={small}>{stop.tree?.path}</p>
        <div className="flex justify-end gap-2">
          <Button size="small" variant="secondary" autoFocus onClick={dismiss}>{t("translation:common.cancel")}</Button>
          <Button size="small" variant="primary" onClick={() => void interrupt(stop)}>{t("confirm")}</Button>
        </div>
      </> : showForm ? <>
        {!preview ? <>
          <p className={small}>{t("blank")}</p>
          <label className="block">{t("goal")}
            <textarea className={input + " mt-1.5 block w-full resize-y"} autoFocus rows={2} maxLength={3000}
              placeholder={t("goalHint")} disabled={checking} value={goal} onChange={e => setGoal(e.target.value)} />
          </label>
          <div className={line}>
            <h3>{t("division")} · {tasks.length}/4</h3>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="secondary" size="xs" disabled={!goal.trim() || checking}
                onClick={() => {
                  const route = selection(useChatStore.getState(), source);
                  setError(route ? undefined : "route");
                  if (route) { focus(); setPlanner(route); }
                }}>{t("planTasks")}</Button>
              <Button variant="secondary" size="xs" disabled={checking || tasks.length >= 4}
                onClick={() => setTasks([...tasks, { role: "tests", prompt: t("testing"),
                  dependsOn: leafSources(tasks, tasks.map((_, i) => i)) }])}>{t("joint")}</Button>
              <Button variant="secondary" size="xs" disabled={checking || tasks.length >= 4}
                onClick={() => setTasks([...tasks, { role: roles[tasks.length], prompt: "" }])}>{t("add")}</Button>
            </div>
          </div>
          {tasks.map((task, i) => <div key={i} className={card + " space-y-2"}>
            <div className="flex flex-wrap items-center gap-2">
              <b>{i + 1}</b>
              <select className={input} value={task.role} disabled={checking} aria-label={t("role", { n: i + 1 })}
                onChange={e => edit(i, { role: roles[e.target.selectedIndex] })}>
                {roles.map(id => <option key={id} value={id}>{t(id)}</option>)}
              </select>
              <div className="min-w-0 flex-[1_1_12rem]">
                <MemberPicker index={i} offers={offers} route={task.route} disabled={checking || !offers.length}
                  onChange={route => edit(i, { route })} />
              </div>
              <MemberTemplate role={task.role} prompt={task.prompt} disabled={checking} onApply={prompt => edit(i, { prompt })} />
              {tasks.length > 2 && <Button variant="ghost" iconOnly size="xs" leadingIcon={X}
                aria-label={t("remove") + " " + (i + 1)} disabled={checking}
                onClick={() => setTasks(removeAssignment(tasks, i))} />}
            </div>
            <textarea className={input + " block w-full resize-y"} rows={2} maxLength={3000}
              placeholder={t("scope")} aria-label={t("task", { n: i + 1 })} disabled={checking}
              value={task.prompt} onChange={e => edit(i, { prompt: e.target.value })} />
            {i > 0 && <div className="flex flex-wrap items-center gap-3 text-caption-1-medium">
              <span className="text-text-secondary">{t("depends")}</span>
              {tasks.slice(0, i).map((dep, n) => <label key={n} className="flex items-center gap-1.5">
                <input type="checkbox" disabled={checking} checked={task.dependsOn?.includes(n) ?? false}
                  onChange={e => edit(i, { dependsOn: e.target.checked ? [...task.dependsOn ?? [], n].sort() :
                    task.dependsOn?.filter(idx => idx !== n) })} />
                {n + 1} · {t(dep.role)}
              </label>)}
            </div>}
          </div>)}
          {offerError && <p className={small}>{t("priceError")}</p>}
        </> : <>
          <div className={card + " space-y-1.5"}>
            <div className={line}><strong>{preview.model} · {preview.groupName || t("auto")}</strong>
              <span>{t("translation:chat." + permission?.labelKey)} {preview.effort}</span></div>
            <p className={small}>{source.workspace} · {t("commit")} <code>{preview.commit.slice(0, 12)}</code></p>
            <p className={small}>Git Worktree · {preview.directory}</p>
          </div>
          <p className="whitespace-pre-wrap">{goal.trim()}</p>
          <Assignments tasks={tasks} fallback={preview} />
          {tasks.some(task => task.dependsOn?.length) && <p className={small}>{t("inherit")}</p>}
          <p className={small}>{t("direction")}</p>
          <p className={small}>{t("limit")} {t("retain")}</p>
        </>}
        <p className="rounded-lg bg-background-secondary-default p-2.5 text-caption-1-medium">{t("notice")}</p>
        <footer className="flex flex-wrap justify-end gap-2">
          {preview ? <>
            <Button variant="secondary" size="small" onClick={() => { focus(); setPreview(undefined); }}>{t("back")}</Button>
            <Button variant="primary" size="small" onClick={launch}>{t("launch", { n: tasks.length })}</Button>
          </> : <>
            {board && <Button variant="secondary" size="small" disabled={checking}
              onClick={() => { focus(); setDraft(false); setError(undefined); }}>{t("recent")}</Button>}
            <Button variant="primary" size="small" disabled={!valid || checking}
              onClick={() => void prepare()}>{t(checking ? "check" : "preview")}</Button>
          </>}
        </footer>
      </> : board && <Board key={key + board.created} board={board} source={source} cleaning={cleaning} setCleaning={setCleaning} cleanupPending={cleanupPending}
        integrate={canIntegrate ? () => { focus(); setError(undefined); setIntegrating(true); } : undefined} open={open} stop={row => { focus(); setStop(row); }}
        skip={i => { focus(); skipPending(key, i); }} start={() => {
          setGoal(""); setTasks([{ role: "frontend", prompt: "" }, { role: "backend", prompt: "" }]);
          setError(undefined); setDraft(true);
        }} />}
      {error && <p role="alert" className="text-caption-1-regular text-text-error-primary">{t(error)}</p>}
    </section>
  </ModalShell>;
}

function Assignments({ tasks, fallback }: { tasks: Assignment[]; fallback?: MemberRoute }) {
  const { t } = useTranslation("vandTeam");
  return <ol className="space-y-2">{tasks.map((task, i) => {
    const route = task.route ?? fallback;
    return <li key={i} className={card + " space-y-1"}>
      <div className={line}><b>{i + 1} · {t(task.role)}</b>
        <span className={small}>{task.dependsOn?.length ? t("depends") + " " + task.dependsOn.map(n => n + 1).join(", ") : t("roots")}</span>
      </div>
      {route && <p className={small}>{route.model} · {route.groupName || t("auto")}</p>}
      <p className="whitespace-pre-wrap">{task.prompt.trim()}</p>
    </li>;
  })}</ol>;
}

function computeWaves(rows: Member[]): number[][] {
  const depths = rows.map(() => 0);
  for (let i = 0; i < rows.length; i += 1) {
    const deps = rows[i].dependsOn ?? [];
    if (deps.length) {
      depths[i] = Math.max(...deps.map((d) => (depths[d] ?? 0) + 1));
    }
  }
  const maxDepth = depths.length ? Math.max(...depths) : 0;
  const waves: number[][] = [];
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    const indices = depths.flatMap((d, idx) => (d === depth ? [idx] : []));
    if (indices.length) waves.push(indices);
  }
  return waves;
}

type CleanupIssue = { branch: string; reason: string; stage: string };
type CleanupResult = { removed: string[]; issues: CleanupIssue[] };

function cleanupInUse(path: string) {
  const root = projectKey(path);
  if (!root) return true;
  const inside = (value: string) => {
    const normalized = projectKey(value);
    return normalized === root || normalized?.startsWith(root + "/") === true;
  };
  const files = useFilesStore.getState();
  const terminals = useTerminalStore.getState();
  return reviewWorkspaceBusy(useChatStore.getState(), path) || Object.keys(files.dirtyPaths).some(inside) ||
    Object.entries(files.fileStates).some(([file, state]) => state.saving && inside(file)) ||
    Object.entries(terminals.tabsByWorkspace).some(([workspace, tabs]) => tabs.length > 0 && inside(workspace));
}

function Board({ board, source, open, stop, skip, start, integrate, cleaning, setCleaning, cleanupPending }: {
  integrate?: () => void;
  cleaning: boolean;
  setCleaning: (value: boolean) => void;
  cleanupPending: React.MutableRefObject<boolean>;
  board: Team;
  source: Source;
  open: (row: Member) => void;
  stop: (row: Member) => void;
  skip: (index: number) => void;
  start: () => void;
}) {
  const { t, i18n } = useTranslation("vandTeam");
  const done = board.rows.filter(row => row.status === "completed").length;
  const [copied, setCopied] = useState<number>();
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<CleanupResult & { error?: string }>();
  const waves = useMemo(() => computeWaves(board.rows), [board.rows]);
  const worktrees = board.rows.flatMap(row => row.tree ? [row.tree] : []);
  const canCleanup = Boolean(board.runId && worktrees.length && worktrees.every(tree => !tree.issue));
  const hasCleanupIssues = Boolean(cleanupNotice?.error || cleanupNotice?.issues.length);
  const count = t("count", { n: done, total: board.rows.length });
  const runCleanup = async () => {
    if (cleanupPending.current || !canCleanup || board.rows.some(busy)) return;
    const blocked = worktrees.filter(tree => cleanupInUse(tree.path));
    if (blocked.length) {
      setConfirmCleanup(false);
      setCleanupNotice({ removed: [], issues: blocked.map(tree => ({ branch: tree.branch, reason: "cleanupBusy", stage: "preflight" })) });
      return;
    }
    const branches = worktrees.map(tree => tree.branch);
    cleanupPending.current = true;
    setCleaning(true);
    setCleanupNotice(undefined);
    try {
      const result = await invoke<CleanupResult>("vand_team_cleanup", {
        workspace: source.workspace,
        email: source.profile.email,
        commit: board.commit,
        runId: board.runId,
        branches,
      });
      if (!result || !Array.isArray(result.removed) || !Array.isArray(result.issues) ||
          new Set(result.removed).size !== result.removed.length || result.removed.some(branch => !branches.includes(branch)) ||
          result.issues.some(issue => !issue || !branches.includes(issue.branch) || result.removed.includes(issue.branch) ||
            typeof issue.reason !== "string" || !["preflight", "recheck", "worktree", "git", "branch", "registry"].includes(issue.stage)) ||
          (result.removed.length > 0 && result.issues.some(issue => issue.stage === "preflight")) ||
          (!result.issues.length && result.removed.length !== branches.length)) throw "cleanupFailed";
      if (result.removed.length) recordCleanedTrees(source, board, result.removed);
      setCleanupNotice(result);
      if (result.removed.length || result.issues.some(issue => !["preflight", "recheck"].includes(issue.stage))) {
        void useChatStore.getState().refreshWorkspaces();
      }
    } catch (error) {
      const reason = issueKey(error);
      setCleanupNotice({ removed: [], issues: [], error: reason === "issue" ? "cleanupFailed" : reason });
    } finally {
      setConfirmCleanup(false);
      cleanupPending.current = false;
      setCleaning(false);
    }
  };
  return <>
    <div className={line}><h3>{t("recent")} · {board.model}</h3><span role="status">{count}</span></div>
    <progress aria-label={count} value={done} max={board.rows.length} className="block h-1.5 w-full accent-current" />
    {waves.length > 0 && (
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-background-secondary-default p-2 text-caption-1-medium">
        {waves.map((members, wIdx) => (
          <div key={wIdx} className="flex flex-wrap items-center gap-1">
            <span className="text-text-tertiary">{t("wave", { n: wIdx + 1 })}:</span>
            {members.map((mIdx) => {
              const row = board.rows[mIdx];
              return (
                <span key={mIdx} className={"rounded-md px-1.5 py-0.5 " + (row.status === "completed"
                  ? "bg-status-green-background text-status-green-text"
                  : row.status === "failed"
                    ? "bg-status-rose-background text-status-rose-text"
                    : busy(row)
                      ? "bg-status-blue-background text-status-blue-text"
                      : "bg-background-primary-default text-text-secondary")}>
                  #{mIdx + 1} {t(row.role)}
                </span>
              );
            })}
            {wIdx < waves.length - 1 && <span className="px-0.5 text-text-tertiary">→</span>}
          </div>
        ))}
      </div>
    )}
    <p className={small}>{new Date(board.created).toLocaleString(i18n.language)} · {t("commit")} <code>{board.commit.slice(0,12)}</code></p>
    {board.rows.map((row, index) => <article key={index} className={card + " space-y-1.5"}>
      <div className={line}>
        <div className="flex items-center gap-2">
          <b>{index + 1} · {t(row.role)}</b>
          <span className={"rounded-full px-2 py-0.5 text-caption-1-medium " + (row.status === "completed" ?
            "bg-status-green-background text-status-green-text" : row.status === "failed" ?
            "bg-status-rose-background text-status-rose-text" : busy(row) ?
            "bg-status-blue-background text-status-blue-text" : "bg-background-secondary-default text-text-secondary")}>
            {t(row.status)}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {(row.status === "pending" || row.status === "waiting") && <Button variant="secondary" size="xs" onClick={() => skip(index)}>{t("skip")}</Button>}
          {row.tree && navigator.clipboard && <Button variant="ghost" size="xs" onClick={() =>
            void navigator.clipboard.writeText(row.tree!.path).then(() => setCopied(index), () => setCopied(-1))}>
            {t(copied === index ? "copied" : "copy")}</Button>}
          {row.status === "running" && row.runId && <Button variant="secondary" size="xs" onClick={() => stop(row)}>{t("stop")}</Button>}
          {row.tree && (row.sessionId || row.runId) && <Button variant="secondary" size="xs" disabled={cleaning} onClick={() => open(row)}>{t("open")}</Button>}
        </div>
      </div>
      <p className={small}>{row.model ?? board.model} · {row.groupName || (row.provider === "vand-auto" ? t("auto") : row.provider ?? board.provider)}
        {!!row.dependsOn?.length && <> · {t("depends")} {row.dependsOn.map(n => n + 1).join(", ")}</>}</p>
      {row.tree && <p className={small + " select-text"}><bdi>{row.tree.path}</bdi></p>}
      {row.issue && <p className="text-caption-1-regular text-text-warning-primary">{t(issueKey(row.issue))}</p>}
    </article>)}
    <TeamTotals rows={board.rows} />
    <p className={small}>{t("incompleteCost")}</p>
    {board.unsaved && <p role="alert">{t("unsaved")}</p>}
    {copied === -1 && <p role="alert">{t("issue")}</p>}
    {worktrees.length > 0 && <p className={small}>{t("verify")} {t(integrate ? "retain" : "retainWorktrees")}</p>}
    <p className={small}>{t("history")}</p>
    {cleanupNotice && (
      <div role={hasCleanupIssues ? "alert" : "status"} className={hasCleanupIssues ? "text-caption-1-regular text-text-error-primary" : small}>
        {cleanupNotice.error && <p>{t(cleanupNotice.error)}</p>}
        {cleanupNotice.issues.length > 0 && <p>{t(cleanupNotice.issues.every(issue => issue.stage === "preflight")
          ? "cleanupBlocked" : "cleanupPartial", { n: cleanupNotice.removed.length })}</p>}
        {!hasCleanupIssues && <p>{t("cleanupDone", { n: cleanupNotice.removed.length })}</p>}
        {cleanupNotice.issues.length > 0 && <ul className="list-disc pl-4">
          {cleanupNotice.issues.map(({ branch, reason, stage }) => <li key={branch}>
            <bdi>{branch}</bdi> · {t(issueKey(reason))}
            {!["preflight", "recheck"].includes(stage) && <> · {t(issueKey("cleanupStage_" + stage))}</>}
          </li>)}
        </ul>}
        {hasCleanupIssues && <p>{t("cleanupManual")}</p>}
      </div>
    )}
    {!board.rows.some(busy) && worktrees.length > 0 && !canCleanup && <p className={small}>{t("cleanupUnverified")} {t("cleanupManual")}</p>}
    {confirmCleanup && (canCleanup || cleaning) && !board.rows.some(busy) && (
      <div className={card + " space-y-2"}>
        <p className={small}>{t("cleanupConfirm", { n: worktrees.length })}</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="xs" disabled={cleaning} onClick={() => setConfirmCleanup(false)}>{t("translation:common.cancel")}</Button>
          <Button variant="danger" size="xs" disabled={cleaning} onClick={() => void runCleanup()}>{t(cleaning ? "cleaning" : "cleanup")}</Button>
        </div>
      </div>
    )}
    {!board.rows.some(busy) && <div className="flex flex-wrap justify-end gap-2">
      {canCleanup && !confirmCleanup && (
        <Button variant="ghost" size="small" disabled={cleaning} onClick={() => setConfirmCleanup(true)}>{t("cleanup")}</Button>
      )}
      <Button variant="secondary" size="small" disabled={cleaning} onClick={start}>{t("start")}</Button>
      {integrate && board.rows.some(row => row.status === "completed" && row.tree && !row.tree.issue) &&
        <Button variant="primary" size="small" disabled={cleaning} onClick={integrate}>{t("integrate")}</Button>}
    </div>}
  </>;
}
