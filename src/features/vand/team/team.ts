import { invoke } from "@tauri-apps/api/core";
import { newId } from "@/lib/id";
import { create } from "zustand";
import { EFFORT_LEVELS } from "@/components/application/ai-chat/effort-levels";
import { useChatStore, type ChatStore } from "@/features/chat/store";
import { effectivePermission } from "@/features/chat/store/permissions";
import { persistTabs, sessionKey, type ActiveSession } from "@/features/chat/store/persistence";
import { resolveLaunchModel, resolveSessionEffort, resolveSessionProvider, runRouting } from "@/features/chat/store/stream";
import { authorizationInvalid, type Profile } from "../billing";
import { modelAuthorization } from "../modelPicker";
import { routeGroup } from "../sessionRouting";
import { projectKey } from "../tasks/task-model";

import { cancelBlocked, leafSources, validDependencies } from "./dependencies";
import { previewChanges, applyChanges } from "./integration";
import { loadMemberUsage, restoreMemberUsage, resolveRoute, type loadOffers, type MemberRoute, type MemberUsage } from "./routes";

export type Offers = Awaited<ReturnType<typeof loadOffers>>;
export const roles = ["frontend", "backend", "tests", "review", "other"] as const;
export type Role = typeof roles[number];
export type Assignment = { role: Role; prompt: string; route?: MemberRoute; dependsOn?: number[] };
export type Source = { workspace: string; sessionId: string | null; profile: Profile };
type Tree = { branch: string; path: string; issue: string | null };
type Base = { commit: string; directory: string };
export type Preview = Base & NonNullable<ReturnType<typeof selection>>;
type Status = "waiting" | "preparing" | "pending" | "creating" | "running" | "completed" | "failed" | "cancelled" | "unknown";
export interface Member {
  role: Role;
  status: Status;
  dependsOn?: number[];
  model?: string;
  provider?: string;
  groupName?: string;
  usage?: MemberUsage;
  tree?: Tree;
  issue?: string;
  runId?: string;
  sessionId?: string;
}
export interface Team {
  created: number;
  runId?: string;
  parent: string | null;
  commit: string;
  model: string;
  provider: string;
  permission: Preview["permission"];
  rows: Member[];
  unsaved?: boolean;
}

export const teamKey = ({ workspace, profile }: Source) =>
  "vand.team.v1." + JSON.stringify([profile.email.trim().toLowerCase(), projectKey(workspace)]);
export const useTeams = create<{ [key: string]: Team }>(() => ({}));

export function selection(state: ChatStore, { workspace, sessionId, profile }: Source) {
  const tab = state.openTabs.find(t => t.workspacePath === workspace && t.engine === "codex" && t.sessionId === sessionId);
  const project = state.workspaces.find(w => w.path === workspace);
  if (!tab || !project || project.kind || project.meta?.wsl || !projectKey(workspace) ||
      authorizationInvalid(profile) || !state.engines.some(e => e.id === "codex" && e.available && e.enabled !== false)) return null;
  const session = state.bySession[sessionKey("codex", sessionId, workspace)];
  if (session?.loading || (sessionId && !session)) return null;
  const model = resolveLaunchModel(tab, session, state.models.codex);
  const effort = resolveSessionEffort(tab, session, state.efforts.codex);
  const provider = resolveSessionProvider(tab, session, state.providers.codex) || "vand-auto";
  const group = routeGroup(provider);
  const selected = modelAuthorization(profile).groups.find(g => g.id === group);
  if (!model?.trim() || (provider !== "vand-auto" && !selected)) return null;
  const permission = effectivePermission(state.engines, "codex", state.permission);
  return {
    model, provider, groupName: selected?.name, effort: EFFORT_LEVELS.find(e => e === effort),
    permission: permission === "bypass" ? "auto" as const : permission,
  };
}

export async function previewTeam(source: Source): Promise<Preview> {
  const route = selection(useChatStore.getState(), source);
  if (!route) throw "route";
  const base = await invoke<Base>("vand_team_base", { workspace: source.workspace, email: source.profile.email });
  if (!/^[0-9a-f]{40}$/.test(base.commit) || !projectKey(base.directory)) throw "repository";
  return { ...base, ...route };
}

export function busy(row: Member) {
  return ["pending", "creating", "waiting", "preparing", "running"].includes(row.status);
}

// Only the latest board per account and project. Conversation text and run
// controls do not survive in this cache. Never replay a send on restart.
export function restoreTeam(key: string): Team | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 32000) return;
    const data: Team = JSON.parse(raw);
    if (!Number.isSafeInteger(data.created) || data.created < 0 || data.created > 8.64e15 ||
        typeof data.model !== "string" || typeof data.provider !== "string" ||
        !["auto","plan","manual"].includes(data.permission) ||
        typeof data.commit !== "string" || !/^[0-9a-f]{40}$/.test(data.commit) ||
        !Array.isArray(data.rows) || data.rows.length < 2 || data.rows.length > 4 || !validDependencies(data.rows)) return;
    const rows = data.rows.map((row): Member => {
      if (!roles.includes(row.role) || (row.sessionId && typeof row.sessionId !== "string") ||
          (row.tree && (!projectKey(row.tree.path) || !/^vand-[a-f0-9]{16}$/.test(row.tree.branch)))) throw "invalid";
      return { role: row.role, tree: row.tree, dependsOn: row.dependsOn, usage: restoreMemberUsage(row.usage),
        model: typeof row.model === "string" ? row.model : data.model,
        provider: typeof row.provider === "string" ? row.provider : data.provider,
        groupName: typeof row.groupName === "string" ? row.groupName : undefined,
        sessionId: row.sessionId || undefined,
        issue: typeof row.issue === "string" ? row.issue : undefined,
        status: ["completed", "failed", "cancelled"].includes(row.status) ? row.status : "unknown" };
    });
    const runId = typeof data.runId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.runId) ? data.runId : undefined;
    return { ...data, runId, rows };
  } catch { return; }
}

function save(key: string, board: Team) {
  board = { ...board, rows: cancelBlocked(board.rows) };
  try {
    localStorage.setItem(key, JSON.stringify({ ...board, rows: board.rows.map(({ runId: _, ...row }) => row) }));
  } catch { board = { ...board, unsaved: true }; }
  useTeams.setState({ [key]: board });
}

export function recordCleanedTrees(source: Source, board: Team, removed: string[]) {
  const key = teamKey(source);
  const current = useTeams.getState()[key] ?? board;
  if (current.runId !== board.runId) return;
  save(key, { ...current, rows: current.rows.map(row => row.tree && removed.includes(row.tree.branch)
    ? { ...row, tree: undefined } : row) });
}

function stillSelected(source: Source, preview: Preview) {
  const current = selection(useChatStore.getState(), source);
  return current && current.model === preview.model && current.provider === preview.provider &&
    current.effort === preview.effort && current.permission === preview.permission;
}

export function skipPending(key: string, index: number) {
  const board = useTeams.getState()[key];
  if (!["pending", "waiting"].includes(board?.rows[index]?.status)) return;
  save(key, { ...board, rows: board.rows.map((r, i) => i === index ? { ...r, status: "cancelled" } : r) });
}

export function targetFor(state: ChatStore, workspace: string, row: Member): ActiveSession | null {
  const parent = state.workspaces.find(w => w.path === workspace);
  const path = row.tree?.path;
  if (!parent || !path || !state.workspaces.some(w => w.kind === "worktree" && w.parentId === parent.id &&
      w.path === path && !w.meta?.wsl)) return null;
  const sessionId = row.sessionId ?? null;
  if (sessionId && (state.sessions.some(s => s.engine === "codex" && s.sessionId === sessionId &&
    (s.remote || s.workspacePath !== path)) || state.openTabs.some(t => t.engine === "codex" &&
      t.sessionId === sessionId && t.workspacePath !== path))) return null;
  const tab = state.openTabs.find(t => t.engine === "codex" && t.workspacePath === path && t.sessionId === sessionId);
  return tab ?? (sessionId ? { engine: "codex", workspacePath: path, sessionId } : null);
}

export async function stopMember(workspace: string, row: Member) {
  const state = useChatStore.getState();
  const target = targetFor(state, workspace, row);
  if (!target || row.status !== "running" || !row.runId ||
      runRouting.get(row.runId) !== sessionKey("codex", target.sessionId, target.workspacePath)) throw "stale";
  await state.interrupt(target, row.runId);
}

// Serialise repository metadata changes. Do not start paid requests until
// every non-skipped checkout and the final account/route check have succeeded.
export async function launchTeam(source: Source, preview: Preview, tasks: Assignment[], offers?: Offers) {
  const key = teamKey(source);
  if (useTeams.getState()[key]?.rows.some(busy)) throw "busy";
  if (!validDependencies(tasks) || tasks.some(task => task.route && (!offers || !resolveRoute(offers, source.profile, task.route)))) throw "route";
  if (tasks.length < 2 || tasks.length > 4 || tasks.some(t => !t.prompt.trim() || !roles.includes(t.role)) ||
      !stillSelected(source, preview)) throw "route";
  const { workspace, profile } = source;
  const { model, provider, permission, commit, effort } = preview;
  const start = Math.max(Date.now(), (useTeams.getState()[key]?.created ?? 0) + 1);
  const runId = newId();
  save(key, { created: start, runId, parent: source.sessionId, model, provider, permission, commit,
    rows: tasks.map(({ role, route, dependsOn }) => ({
      role, status: "pending", dependsOn, model: route?.model ?? model, provider: route?.provider ?? provider,
      groupName: route ? route.groupName : preview.groupName,
    })) });

  const current = () => useTeams.getState()[key];
  const measuring = new Set<number>();
  function measure(index: number) {
    const row = current()?.rows[index];
    if (!row?.runId || !row.sessionId || !row.tree || busy(row) || measuring.has(index)) return;
    measuring.add(index);
    void loadMemberUsage(row.sessionId, row.tree.path, offers, tasks[index].route ?? preview).then(usage => {
      const board = current();
      if (!usage || !board || board.created !== start || board.rows[index]?.runId !== row.runId) return;
      save(key, { ...board, rows: board.rows.map((r, i) => i === index ? { ...r, usage } : r) });
    }).catch(() => {});
  }
  const change = (index: number, patch: Partial<Member>) => {
    const board = current();
    if (board.created !== start || !board.rows[index]) return;
    const member = board.rows[index];
    if (patch.runId && member.runId && patch.runId !== member.runId) return;
    if (!busy(member)) {
      // The terminal event may beat the native send ACK. Only fill in a
      // missing conversation id for that same run, never reopen the row.
      if (!member.sessionId && patch.sessionId && patch.runId && member.runId === patch.runId) {
        save(key, { ...board, rows: board.rows.map((r, i) => i === index ? { ...r, sessionId: patch.sessionId } : r) });
        measure(index);
      }
      return;
    }
    save(key, { ...board, rows: board.rows.map((r, i) => i === index ? { ...r, ...patch } : r) });
    measure(index);
    if (patch.status === "completed") queueMicrotask(schedule);
  };

  const registered = (i: number) => {
    const state = useChatStore.getState();
    const parent = state.workspaces.find(w => w.path === workspace);
    const path = current().rows[i].tree?.path;
    if (!parent || !path || !state.workspaces.some(w => w.path === path && w.kind === "worktree" &&
        w.parentId === parent.id && !w.meta?.wsl) || state.openTabs.some(t => t.workspacePath === path) ||
        state.bySession[sessionKey("codex", null, path)]) throw "register";
    return path;
  };

  const recheck = async () => {
    const latest = await invoke<Profile | null>("vand_profile");
    if (!latest || latest.email !== profile.email || latest.expires_at !== profile.expires_at ||
        !stillSelected({ ...source, profile: latest }, preview)) throw "account";
    if (!current() || current().created !== start ||
        tasks.some(task => task.route && (!offers || !resolveRoute(offers, latest, task.route)))) throw "route";
  };

  const send = async (i: number, tab: ActiveSession) => {
    try {
      await useChatStore.getState().send(tasks[i].prompt, [], {
        permissionSnapshot: permission,
        onStarted: ({ runId, sessionId }) => change(i, { runId, status: "running",
          ...(sessionId && { sessionId }) }),
        onRunUpdate: (runId, sessionId, status) => change(i, {
          runId, status, ...(sessionId && { sessionId }),
        }),
      }, tab);
      if (["creating", "preparing"].includes(current().rows[i].status)) change(i, { status: "unknown" });
    } catch {
      change(i, { status: "failed", issue: "sendError" });
    }
  };

  // Reserve all tabs in the same synchronous turn, before starting any send.
  const dispatch = (indices: number[]) => {
    const tabs = indices.map((i): ActiveSession => ({
      engine: "codex", sessionId: null, workspacePath: registered(i), effort,
      model: tasks[i].route?.model ?? model, provider: tasks[i].route?.provider ?? provider,
    }));
    const state = useChatStore.getState();
    const openTabs = [...state.openTabs, ...tabs];
    persistTabs(openTabs, state.active);
    useChatStore.setState({ openTabs });
    return Promise.all(tabs.map((tab, pos) => send(indices[pos], tab)));
  };

  async function inherit(i: number) {
    try {
      await recheck();
      registered(i);
      const team = current();
      const inputs = leafSources(team.rows, tasks[i].dependsOn!);
      const diff = await previewChanges(source, team, inputs, i);
      if (diff.blocked) throw "conflicts";
      await recheck();
      registered(i);
      // Apply even an empty preview so a late upstream edit cannot be silently
      // missed. This path only writes to the newly created child worktree.
      await applyChanges(source, team, inputs, diff, i);
      await recheck();
      await dispatch([i]);
    } catch (err) {
      change(i, { status: "failed", issue: typeof err === "string" ? err : "inheritFailed" });
    }
  }

  function schedule() {
    const board = current();
    if (!board || board.created !== start) return;
    for (const [i, row] of board.rows.entries()) {
      if (row.status !== "waiting" || !row.dependsOn?.every(n => board.rows[n].status === "completed")) continue;
      // Claim first. Multiple terminal events can schedule the same microtask.
      change(i, { status: "preparing" });
      void inherit(i);
    }
  }

  let preparing = 0;
  try {
    const paths = new Set<string>();
    for (let i = 0; i < tasks.length; i++) {
      preparing = i;
      if (current().rows[i].status === "cancelled") continue;
      if (!stillSelected(source, preview)) throw "route";
      change(i, { status: "creating" });
      const tree = await invoke<Tree>("vand_team_tree", { workspace, email: profile.email, commit, runId });
      change(i, { tree });
      if (tree.issue) throw tree.issue;
      if (!tree.path || paths.has(tree.path)) throw "register";
      paths.add(tree.path);
    }
    await useChatStore.getState().refreshWorkspaces();
    await recheck();
    const roots: number[] = [];
    for (const [i, row] of current().rows.entries()) {
      if (row.status === "cancelled") continue;
      preparing = i;
      registered(i);
      if (row.dependsOn?.length) change(i, { status: "waiting" });
      else roots.push(i);
    }
    await dispatch(roots);
  } catch (error) {
    const issue = typeof error === "string" ? error : "checkout";
    change(preparing, { status: "failed", issue });
    current().rows.forEach((_, i) => change(i, { status: "cancelled", issue: "aborted" }));
    await useChatStore.getState().refreshWorkspaces();
  }
}
