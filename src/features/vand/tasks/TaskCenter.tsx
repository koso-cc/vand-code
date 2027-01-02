import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import LayoutList from "lucide-react/dist/esm/icons/layout-list";
import X from "lucide-react/dist/esm/icons/x";
import { Button } from "@/components/base/buttons/button";
import { ModalShell } from "@/components/dialogs";
import { useChatStore } from "@/features/chat/store";
import { useWorkspaceUIHooks } from "@/features/chat/workspace-ui-bridge";
import {
  collectLiveTasks, conversationFor, localProjects, projectKey, recheckAction, taskStatuses,
  type LiveTask, type Task, type TaskStatus,
} from "./task-model";
import { archiveBatchSize, useTaskArchives } from "./use-task-archives";
import { supportsWindowsVandOperations } from "../platform";
import "./tasks.copy";

interface TaskCenterProps {
  workspace: string;
  sessionId: string | null;
  openPanel?: React.RefObject<(() => void) | null>;
  quietWhenIdle?: boolean;
}

/** Mount under the account's key so an account change drops the archive and confirmations. */
export const TaskCenter = memo(function TaskCenter({ workspace, sessionId, openPanel, quietWhenIdle = false }: TaskCenterProps) {
  const { t } = useTranslation("vandTasks");
  const [open, setOpen] = useState(false);
  useImperativeHandle(openPanel, () => () => setOpen(true), []);
  const liveCount = useChatStore((state) => {
    if (!quietWhenIdle) return 0;
    const projects = localProjects(workspace, state.workspaces, state.workspaceAliases);
    return collectLiveTasks(state, projects).length;
  });
  return (
    <>
      {(!quietWhenIdle || liveCount > 0) && (
        <Button variant="ghost" size="xs" leadingIcon={LayoutList}
          aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          {t("title")}
          {quietWhenIdle && liveCount > 0 && <span className="vr-pending-count" aria-hidden="true">{liveCount}</span>}
        </Button>
      )}
      {open && <TaskCenterDialog workspace={workspace} sessionId={sessionId} onClose={() => setOpen(false)} />}
    </>
  );
});

const selectStyle = "min-h-8 w-full min-w-0 rounded-lg border border-border-button-default bg-background-primary-default px-2 text-body-2-medium text-text-primary focus-visible:outline-2 focus-visible:outline-border-focus-ring";
const statusColors: Record<TaskStatus, string> = {
  running: "bg-status-blue-background text-status-blue-text",
  queued: "bg-background-secondary-default text-text-secondary",
  completed: "bg-status-green-background text-status-green-text",
  failed: "bg-status-rose-background text-status-rose-text",
  interrupted: "bg-background-secondary-default text-text-secondary",
};

function TaskCenterDialog({ workspace, sessionId, onClose }: TaskCenterProps & { onClose: () => void }) {
  const { t, i18n } = useTranslation("vandTasks");
  const workspaces = useChatStore((state) => state.workspaces);
  const aliases = useChatStore((state) => state.workspaceAliases);
  const workspaceHooks = useWorkspaceUIHooks();
  const projects = useMemo(() => {
    return localProjects(workspace, workspaces, aliases);
  }, [workspace, workspaces, aliases, workspaceHooks]);
  const [projectFilter, setProjectFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "">("");
  const [selected, setSelected] = useState<LiveTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const submitting = useRef(false);
  const mounted = useRef(false);
  const returnTo = useRef<HTMLButtonElement | null>(null);
  const projectControl = useRef<HTMLSelectElement>(null);
  const currentProject = projectKey(workspace);
  const chosenProject = projects.get(projectFilter);
  const primary = chosenProject ?? (currentProject ? projects.get(currentProject) : undefined);
  const visibleProjects = chosenProject ? [chosenProject] : [...projects.values()];
  const supportsArchives = supportsWindowsVandOperations();
  const showArchives = supportsArchives && statusFilter !== "running" && statusFilter !== "queued";
  const { archives, load } = useTaskArchives(primary, showArchives);
  const live = useChatStore(useMemo(() => selectLive(projects), [projects]));
  const sessions = useChatStore((state) => state.sessions);
  const tabs = useChatStore((state) => state.openTabs);
  const ready = visibleProjects.filter((project) => archives.get(project.key)?.status === "ready").length;
  const loading = visibleProjects.some((project) => archives.get(project.key)?.status === "loading");
  const failed = visibleProjects.some((project) => archives.get(project.key)?.status === "failed");
  const unread = visibleProjects.filter((project) => !archives.has(project.key));
  const archived = visibleProjects.flatMap((project) => archives.get(project.key)?.tasks ?? []);
  const rows = [...live, ...archived].filter((row) =>
    (!chosenProject || row.project.key === chosenProject.key) && (!statusFilter || row.status === statusFilter),
  ).sort((a, b) => {
    const order = taskStatuses.indexOf(a.status) - taskStatuses.indexOf(b.status);
    const liveOrder = a.status === "running" || a.status === "queued" || b.status === "running" || b.status === "queued";
    return (liveOrder ? order : 0) || (b.time ?? 0) - (a.time ?? 0);
  });
  const date = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "medium" }), [i18n.language]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    setSelected(null);
  }, [workspace, sessionId]);

  useLayoutEffect(() => {
    if (!selected && returnTo.current) {
      const action = returnTo.current;
      returnTo.current = null;
      (action.isConnected && !action.disabled ? action : projectControl.current)?.focus();
    }
  }, [selected]);

  function latest(task: Task) {
    const state = useChatStore.getState();
    const current = localProjects(workspace, state.workspaces, state.workspaceAliases);
    return current.has(task.project.key) ? state : null;
  }

  function openConversation(task: Task) {
    const state = latest(task);
    const target = state && conversationFor(state, task);
    if (!state || !target) {
      setFeedback("conversationUnavailable");
      return;
    }
    onClose();
    state.focusTab(target.engine, target.sessionId, target.workspacePath);
  }

  async function confirm(task: LiveTask) {
    if (submitting.current || !mounted.current) return;
    const state = latest(task);
    const target = state && recheckAction(state, task);
    if (!state || !target) {
      setSelected(null);
      setFeedback("taskChanged");
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      if (task.status === "queued") {
        state.removeQueued(task.itemId, task.sessionKey);
      } else if (task.runId) {
        await state.interrupt(target, task.runId);
      }
      if (mounted.current) setFeedback(task.status === "queued" ? "queueItemRemoved" : "stopped");
    } catch {
      if (mounted.current) setFeedback("actionFailed");
    } finally {
      submitting.current = false;
      if (mounted.current) {
        setBusy(false);
        setSelected(null);
      }
    }
  }

  function close() {
    if (submitting.current) return;
    if (selected) setSelected(null);
    else onClose();
  }

  function taskTitle(task: Task) {
    if (task.status === "running") return t("runningTask");
    if (task.status === "queued") return t("queuedTask", { position: task.position });
    return t("archivedTask");
  }

  function taskTime(time: number | null) {
    return time !== null && Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? date.format(time) : t("unknownTime");
  }

  const confirmingStop = selected?.status === "running";
  const confirmTitle = t(confirmingStop ? "stopTitle" : "cancelQueuedTitle");
  return (
    <ModalShell label={selected ? confirmTitle : t("title")} onClose={close}
      className={selected ? "w-[min(29rem,calc(100vw-1.5rem))]" : "w-[min(50rem,calc(100vw-1.5rem))]"}>
      <div hidden={Boolean(selected)} className="max-h-[calc(100dvh-3.5rem)] overflow-y-auto p-px">
        <header className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-title-3-semibold text-text-primary">{t("title")}</h2>
          <Button variant="ghost" size="small" iconOnly leadingIcon={X} onClick={close}
            aria-label={t("translation:common.close")} title={t("translation:common.close")} />
        </header>
        <div className="mb-3 flex flex-wrap gap-3">
          <label className="min-w-0 flex-[1_1_13rem] text-caption-1-regular text-text-secondary">
            {t("project")}
            <select className={selectStyle} value={chosenProject?.key ?? ""} ref={projectControl}
              onChange={(event) => setProjectFilter(event.target.value)}>
              <option value="">{t("allProjects")}</option>
              {[...projects.values()].map((project) => <option key={project.key} value={project.key}>{project.name}</option>)}
            </select>
          </label>
          <label className="min-w-0 flex-[1_1_10rem] text-caption-1-regular text-text-secondary">
            {t("status")}
            <select className={selectStyle} value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as TaskStatus | "")}>
              <option value="">{t("allStatuses")}</option>
              {(supportsArchives ? taskStatuses : ["running", "queued"] as const).map((status) => (
                <option key={status} value={status}>{t(status)}</option>
              ))}
            </select>
          </label>
        </div>
        {showArchives && <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-caption-1-regular text-text-secondary">
            {loading ? t("loading") : t("archiveCoverage", { loaded: ready, total: visibleProjects.length })}
          </p>
          {chosenProject && <Button variant="secondary" size="small" disabled={loading}
            onClick={() => { projectControl.current?.focus({ preventScroll: true }); load(chosenProject, true); }}>{t("refreshArchives")}</Button>}
          {!chosenProject && unread.length > 0 && <Button variant="secondary" size="small" disabled={loading}
            onClick={() => {
              projectControl.current?.focus({ preventScroll: true });
              unread.slice(0, archiveBatchSize).forEach((project) => load(project));
            }}>{t("loadMoreArchives")}</Button>}
        </div>}
        {showArchives && failed && <p role="status" className="mb-2 text-caption-1-regular text-text-warning-primary">{t("archiveError")}</p>}
        {feedback && <p role="status" className="mb-2 text-body-2-medium text-text-primary">{t(feedback)}</p>}
        {rows.length === 0 && !(showArchives && loading) &&
          <p className="py-3 text-body-2-medium text-text-secondary">{t("empty")}</p>}
        {rows.length > 0 && <ul className="divide-y divide-border-button-default rounded-lg border border-border-button-default">
          {rows.map((task) => {
            const source = "sourceSessionId" in task ? task.sourceSessionId : task.session.sessionId;
            const current = source !== null && source === sessionId && task.project.key === currentProject;
            const stopUnavailable = task.status === "running" && !task.runId;
            const navigable = conversationFor({ openTabs: tabs, sessions }, task) !== null;
            return <li key={task.key} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2.5 py-2">
              <div className="min-w-0 flex-[1_1_14rem]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-body-2-medium text-text-primary">{taskTitle(task)}</span>
                  <span className={"rounded-full px-2 py-0.5 text-caption-1-medium " + statusColors[task.status]}>{t(task.status)}</span>
                </div>
                <p className="flex flex-wrap gap-x-2 text-caption-1-regular text-text-secondary">
                  <bdi className="max-w-full [overflow-wrap:anywhere]">{task.project.name}</bdi>
                  <span>{taskTime(task.time)}</span>
                  {"fileCount" in task && <span>{t("files", { count: task.fileCount })}</span>}
                  {"seconds" in task && task.seconds !== null && <span>{t("duration", { seconds: task.seconds })}</span>}
                  {current && <span>{t("currentSession")}</span>}
                </p>
                {stopUnavailable && <p className="text-caption-1-regular text-text-secondary">{t("stopUnavailable")}</p>}
                {!navigable && <p className="text-caption-1-regular text-text-secondary">{t("conversationUnavailable")}</p>}
              </div>
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" size="small" disabled={!navigable} onClick={() => openConversation(task)}>{t("openConversation")}</Button>
                {"session" in task && <Button variant="secondary" size="small" disabled={!navigable || stopUnavailable}
                  onClick={(event) => {
                    returnTo.current = event.currentTarget;
                    setFeedback("");
                    setSelected(task);
                  }}>{t(task.status === "queued" ? "cancelQueued" : "stop")}</Button>}
              </div>
            </li>;
          })}
        </ul>}
      </div>
      {selected && <div className="max-h-[calc(100dvh-3.5rem)] space-y-3 overflow-y-auto p-px">
        <h2 className="text-title-3-semibold text-text-primary">{confirmTitle}</h2>
        <p className="text-body-2-medium text-text-primary">{taskTitle(selected)}</p>
        <p className="flex flex-wrap gap-x-2 text-caption-1-regular text-text-secondary">
          <bdi className="max-w-full [overflow-wrap:anywhere]">{selected.project.name}</bdi>
          <span>{taskTime(selected.time)}</span>
        </p>
        <p className="text-body-2-medium text-text-secondary">{t(confirmingStop ? "stopDescription" : "cancelQueuedDescription")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button autoFocus variant="secondary" size="small" disabled={busy} onClick={close}>{t("translation:common.cancel")}</Button>
          <Button variant="danger" size="small" disabled={busy}
            onClick={() => void confirm(selected)}>{t(confirmingStop ? "confirmStop" : "confirmCancelQueued")}</Button>
        </div>
      </div>}
    </ModalShell>
  );
}

function selectLive(projects: ReturnType<typeof localProjects>) {
  let last: LiveTask[] = [];
  return (state: ReturnType<typeof useChatStore.getState>) => {
    const next = collectLiveTasks(state, projects);
    // Chunk updates replace session state, but should not repaint the list.
    if (last.length === next.length && last.every((row, index) => {
      const item = next[index];
      return row.key === item.key && row.time === item.time && row.project === item.project &&
        row.session.workspacePath === item.session.workspacePath &&
        (row.status === "queued" && item.status === "queued" && row.position === item.position ||
          row.status === "running" && item.status === "running" && row.runId === item.runId);
    })) return last;
    last = next;
    return next;
  };
}
