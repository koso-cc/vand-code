import { readStoredJson, writeStored } from "@/lib/storage";
import { sameTab, sessionKey, type ActiveSession } from "@/features/chat/store/persistence";
import { EMPTY_SESSION, type SessionState } from "@/features/chat/store/stream";
import { invoke } from "@tauri-apps/api/core";
import type { Profile } from "./billing";

const projectKey = (path: string) => "vand.projectModel.v1." + path;
const routePrefix = (path: string) => "vand.projectRoute.v2." + encodeURIComponent(path) + ":";
const routeKey = (path: string, email: string) => routePrefix(path) + encodeURIComponent(email.trim().toLowerCase());

export type ProjectRoute = { model: string; groupId: number | null };
export type ProjectDefault = ProjectRoute | { model: string; groupId?: undefined } | { invalid: true } | null;

function validModel(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= 512;
}

export function projectModel(path: string) {
  return readStoredJson(projectKey(path), (v) =>
    validModel(v) ? v : null);
}

export function setProjectModel(path: string, model: string | null) {
  if (!path) return;
  writeStored(projectKey(path), JSON.stringify(model));
  window.dispatchEvent(new Event("vand-project-model"));
}

/** A scoped null also overrides the legacy model-only preference. */
export function projectRoute(path: string, email: string): ProjectDefault {
  try {
    const raw = email.trim() ? localStorage.getItem(routeKey(path, email)) : null;
    if (raw !== null) {
      const value: unknown = JSON.parse(raw);
      if (value === null) return null;
      if (typeof value === "object" && !Array.isArray(value) && value !== null &&
          "model" in value && validModel(value.model) && "groupId" in value &&
          (value.groupId === null || typeof value.groupId === "number" &&
            Number.isSafeInteger(value.groupId) && value.groupId > 0)) {
        return { model: value.model, groupId: value.groupId };
      }
      return { invalid: true };
    }
    const model = projectModel(path);
    return model ? { model } : null;
  } catch {
    return { invalid: true };
  }
}

export function setProjectRoute(path: string, email: string, route: ProjectRoute | null) {
  if (!path || !email.trim()) throw new Error("A project and account are required");
  if (route && (!validModel(route.model) || route.groupId !== null &&
      (!Number.isSafeInteger(route.groupId) || route.groupId <= 0))) {
    throw new Error("Invalid project model or group");
  }
  const key = routeKey(path, email);
  const value = JSON.stringify(route);
  writeStored(key, value);
  if (localStorage.getItem(key) !== value) throw new Error("Could not save project default");
  window.dispatchEvent(new Event("vand-project-model"));
}

/** Read the native account before choosing an account-scoped default, including on first launch. */
export function projectRouteForNewChat(path: string): ProjectDefault | Promise<ProjectDefault> {
  try {
    const prefix = routePrefix(path);
    const scoped = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .some((key) => key?.startsWith(prefix));
    if (!scoped) return projectRoute(path, "");
  } catch {
    return { invalid: true };
  }
  return invoke<Profile | null>("vand_profile")
    .then((profile) => profile?.email ? projectRoute(path, profile.email) : { invalid: true } as const)
    .catch(() => ({ invalid: true } as const));
}

export function routeGroup(provider?: string | null) {
  const id = /^vand-group-([1-9]\d*)$/.exec(provider ?? "")?.[1];
  return id && Number.isSafeInteger(Number(id)) ? Number(id) : null;
}

type SessionSelectionState = {
  active: ActiveSession | null;
  openTabs: ActiveSession[];
  bySession: Record<string, SessionState>;
};

// Use the pane's tab identity. A dialog opened on the left can finish after
// focus has moved right, and a new chat has no native session id yet.
export function selectVandRoute(
  state: SessionSelectionState, tab: ActiveSession, model: string, group: number | null,
) {
  const { engine, sessionId, workspacePath } = tab;
  const key = sessionKey(engine, sessionId, workspacePath);
  const current = state.bySession[key] ?? EMPTY_SESSION;
  const matches = (entry: ActiveSession) => sameTab(entry, engine, sessionId, workspacePath);
  const target = state.openTabs.find(matches);
  if (!target || engine !== "codex" || !model.trim() || current.streaming || current.loading ||
      current.queue.length || (group !== null && (!Number.isSafeInteger(group) || group <= 0))) return null;
  const provider = group === null ? "vand-auto" : "vand-group-" + group;
  const next = { ...target, model, provider: sessionId === null ? provider : undefined };
  const active = state.active && matches(state.active) ? next : state.active;
  const openTabs = state.openTabs.map((item) => matches(item) ? next : item);
  const bySession = sessionId === null ? state.bySession : {
    ...state.bySession,
    [key]: { ...current, activeProvider: provider },
  };
  return { active, openTabs, bySession, provider };
}

export function vandError(message: string | null, language: string) {
  if (!message || !language.startsWith("zh")) return message;
  const cases: [RegExp, string][] = [
    [/VandUnauthorized|\b401\b|invalid api key|key has expired/i, "设备授权已失效，请打开账户中心重新授权。"],
    [/GROUP_NOT_ALLOWED|\b403\b|not allowed to use the requested model/i, "当前分组无权使用该模型，请切换分组或重新授权。"],
    [/insufficient (balance|quota|credit)|quota[_ ]exhausted|\b402\b/i, "可用额度不足，请在账户中心核对余额和限额。"],
    [/rate.limit|\b429\b/i, "请求过于频繁，请稍后重试或切换可用分组。"],
    [/\b(502|503|504)\b|no available account/i, "所选服务暂时不可用，请稍后重试或切换分组。"],
    [/VandNetworkError|connection (refused|reset)|timed out|error sending request|dns error/i, "网关连接失败，请检查网络并在账户中心运行连接诊断。"],
  ];
  const hint = cases.find(([pattern]) => pattern.test(message))?.[1];
  return hint ? hint + "\n" + message : message;
}
