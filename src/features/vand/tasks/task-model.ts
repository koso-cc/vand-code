import type { SessionMeta, Workspace } from "@/lib/ipc";
import { workspaceAllowedEngines } from "@/features/chat/workspace-ui-bridge";
import { sessionKey, type ActiveSession } from "@/features/chat/store/persistence";
import { routedRunsFor, type SessionState } from "@/features/chat/store/stream";
import type { ChatStore } from "@/features/chat/store/types";
import type { ReviewTask } from "../review/api";

const engine = "codex";
export const taskStatuses = ["running", "queued", "completed", "failed", "interrupted"] as const;
export type TaskStatus = (typeof taskStatuses)[number];

export type Project = { key: string; path: string; name: string };
type BaseTask = { key: string; project: Project; time: number | null };
export type LiveTask = BaseTask & {
  session: ActiveSession;
  sessionKey: string;
} & (
  | { status: "running"; runId: string | null }
  | { status: "queued"; itemId: string; position: number }
);
export type ArchivedTask = BaseTask & {
  status: ReviewTask["status"];
  sourceSessionId: string;
  fileCount: number;
  seconds: number | null;
};
export type Task = LiveTask | ArchivedTask;

type TaskState = Pick<ChatStore, "active" | "openTabs" | "sessions" | "bySession">;

export function projectKey(path: string): string | null {
  if (path.startsWith("/") && !path.startsWith("//")) {
    return path.replace(/\/+$/, "") || "/";
  }
  const normal = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "");
  if (!/^[a-z]:\//i.test(normal)) return null;
  return normal.replace(/\/+$/, "").toLowerCase();
}

export function localProjects(workspace: string, known: Workspace[], aliases: Record<string, string>) {
  const projects = new Map<string, Project>();
  const remote = new Set(known.flatMap((entry) => entry.meta && "wsl" in entry.meta ? [projectKey(entry.path)] : []));
  function add(path: string, name?: string) {
    const key = projectKey(path);
    if (!key || projects.has(key) || remote.has(key) || workspaceAllowedEngines(path) !== null) return;
    const folder = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
    projects.set(key, { key, path, name: name?.trim() || folder });
  }
  for (const entry of known) add(entry.path, aliases[entry.id] || entry.name);
  add(workspace);
  return projects;
}

function nativeCandidates(state: Pick<TaskState, "sessions">, id: string) {
  return state.sessions.filter((session) => session.engine === engine && session.sessionId === id);
}

function sharesLocalProject(candidates: SessionMeta[], project: Project) {
  return candidates.every((entry) => !entry.remote && projectKey(entry.workspacePath) === project.key);
}

export function collectLiveTasks(state: TaskState, projects: Map<string, Project>): LiveTask[] {
  const tasks: LiveTask[] = [];
  const candidates = new Map<string, ActiveSession>();
  const ambiguous = new Set<string>();
  const add = (session: ActiveSession, remote = false) => {
    if (session.engine !== engine) return;
    const key = sessionKey(engine, session.sessionId, session.workspacePath);
    const entry = state.bySession[key];
    if (!entry || (!running(entry) && !entry.queue.length)) return;
    const previous = candidates.get(key);
    if (remote || (previous && projectKey(previous.workspacePath) !== projectKey(session.workspacePath))) {
      ambiguous.add(key);
    }
    if (!previous) candidates.set(key, session);
  };
  state.openTabs.forEach((tab) => add(tab));
  if (state.active) add(state.active);
  state.sessions.forEach(({ engine, sessionId, workspacePath, remote }) => {
    add({ engine, sessionId, workspacePath }, remote);
  });

  for (const [key, session] of candidates) {
    const path = projectKey(session.workspacePath);
    const project = path && projects.get(path);
    if (!project || ambiguous.has(key) || workspaceAllowedEngines(session.workspacePath) !== null) continue;
    const entry = state.bySession[key];
    if (running(entry)) {
      tasks.push({ key: JSON.stringify(["run", key]), project, session, sessionKey: key,
        status: "running", time: entry.turnStartedAt, runId: singleRun(key) });
    }
    entry.queue.forEach((item, index) => {
      tasks.push({ key: JSON.stringify(["queue", key, item.id]), project, session, sessionKey: key,
        status: "queued", time: item.queuedAt, itemId: item.id, position: index + 1 });
    });
  }
  return tasks;
}

function running(entry: SessionState) {
  return entry.streaming || entry.retry !== null;
}

function singleRun(key: string) {
  const ids = routedRunsFor(key);
  return ids.length === 1 ? ids[0] : null;
}

// The review archive stores Codex's original thread ID. Its record ID is a
// separate identifier and must never be used to open a conversation.
export function archivedTasks(project: Project, records: ReviewTask[]): ArchivedTask[] {
  return records.map((record) => ({
    key: JSON.stringify(["archive", project.key, record.id]),
    project,
    status: record.status,
    sourceSessionId: record.sessionId,
    fileCount: record.files.length,
    seconds: Number.isSafeInteger(record.startedAt) && Number.isSafeInteger(record.endedAt) &&
      record.endedAt >= record.startedAt ? Math.round((record.endedAt - record.startedAt) / 1000) : null,
    time: record.endedAt,
  }));
}

export function conversationFor(state: Pick<TaskState, "openTabs" | "sessions">, task: Task): ActiveSession | null {
  const sessionId = "sourceSessionId" in task ? task.sourceSessionId : task.session.sessionId;
  if (workspaceAllowedEngines(task.project.path) !== null) return null;
  const meta = sessionId ? nativeCandidates(state, sessionId) : [];
  if (!sharesLocalProject(meta, task.project)) return null;
  const tabs = state.openTabs.filter((tab) => tab.engine === engine && tab.sessionId === sessionId);
  const inProject = (tab: ActiveSession) => projectKey(tab.workspacePath) === task.project.key;
  if (sessionId && tabs.some((tab) => !inProject(tab))) return null;
  const tab = tabs.find((tab) => inProject(tab) && (sessionId !== null ||
    ("session" in task && tab.workspacePath === task.session.workspacePath)));
  if (tab) return tab;
  if (!sessionId) return null;
  return { engine, sessionId, workspacePath: meta[0]?.workspacePath ??
    ("session" in task ? task.session.workspacePath : task.project.path) };
}

export function recheckAction(state: TaskState, task: LiveTask): ActiveSession | null {
  const session = conversationFor(state, task);
  const key = task.sessionKey;
  if (!session || sessionKey(session.engine, session.sessionId, session.workspacePath) !== key) return null;
  const entry = state.bySession[key];
  if (!entry) return null;
  if (task.status === "running") {
    return task.runId && running(entry) && entry.turnStartedAt === task.time && singleRun(key) === task.runId
      ? session : null;
  }
  const matches = entry.queue.filter((item) => item.id === task.itemId);
  return matches.length === 1 && matches[0].queuedAt === task.time ? session : null;
}
