import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { requestPermission, onAction } from "@tauri-apps/plugin-notification";
import { IS_WINDOWS, isWeb } from "./platform";
import { ipc, type AppSettings } from "./ipc";
import { sessionKey, useChatStore } from "@/features/chat/store";
import { useSplitStore } from "@/features/chat/split/store";
import { listPanes } from "@/features/chat/split/tree";
import { dismissCenterSurfaces } from "@/features/chat/center-surfaces";
import { notificationCopy, type NoticeKind } from "@/features/vand/notifications/notifications.copy";

let cachedSettings: Partial<AppSettings> | null = null;
let actionListener: Promise<void> | undefined;
let nextNotificationId = 1;
const MAX_TRACKED_NOTIFICATIONS = 50;
const activeNotifications = new Map<number, string>();
const cardNotices = new Map<string, Promise<boolean>>();

/** Only the main window listens, since the pet overlay also runs bootstrap. */
export function initNotificationActions(): Promise<void> {
  if (isWeb) return Promise.resolve();
  try {
    if (getCurrentWindow().label !== "main") return Promise.resolve();
  } catch {
    return Promise.resolve();
  }
  return actionListener ??= onAction(({ notification }) => {
    const id = notification?.id;
    const key = typeof id === "number" ? activeNotifications.get(id) : undefined;
    if (typeof id === "number") activeNotifications.delete(id);
    void focusAppWindow();
    if (key !== undefined) navigateToSession(key);
  }).then(() => {}, () => {
    // The native plugin starts tracking activations once it sees a listener.
    // Retry at the next post if registration failed.
    actionListener = undefined;
  });
}

export const initializeNotifications = initNotificationActions;

export async function getNotificationPreferences() {
  if (cachedSettings === null) {
    try {
      const settings = await ipc.getAppSettings();
      cachedSettings = { ...settings, ...(cachedSettings ?? {}) };
    } catch {
      // Retry on the next event. An unread master switch cannot authorize sending.
    }
  }
  return readCachedNotificationPreferences();
}

function readCachedNotificationPreferences() {
  return {
    enabled: cachedSettings !== null && (cachedSettings.notificationsEnabled ?? true),
    soundEnabled: cachedSettings?.notificationSoundEnabled ?? false,
    onCompletion: cachedSettings?.notifyOnCompletion ?? true,
    onQuestion: cachedSettings?.notifyOnQuestion ?? true,
    onInterrupted: cachedSettings?.notifyOnInterrupted ?? true,
    onError: cachedSettings?.notifyOnError ?? true,
    unfocusedOnly: cachedSettings?.notifyWhenUnfocusedOnly ?? true,
  };
}

export function updateCachedNotificationPreferences(patch: Partial<AppSettings>): void {
  cachedSettings = { ...cachedSettings, ...patch };
}

export type NotificationPermissionStatus = "granted" | "denied" | "prompt" | "unavailable";

/** Read-only. Desktop reports the plugin's permission, not Windows banner settings. */
export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  try {
    if (isWeb) {
      if (typeof window === "undefined" || !("Notification" in window)) return "unavailable";
      const permission = window.Notification.permission;
      return permission === "default" ? "prompt" : permission;
    }
    const permission = await invoke<boolean | null>("plugin:notification|is_permission_granted");
    if (permission === true) return "granted";
    if (permission === false) return "denied";
    return permission === null ? "prompt" : "unavailable";
  } catch {
    return "unavailable";
  }
}

/** Called after the user explicitly enables notifications on a platform that can prompt. */
export async function ensureNotificationPermission(): Promise<boolean> {
  const status = await getNotificationPermissionStatus();
  if (status !== "prompt" || (IS_WINDOWS && !isWeb)) return status === "granted";
  try {
    const permission = await (isWeb ? window.Notification.requestPermission() : requestPermission());
    return permission === "granted";
  } catch {
    return false;
  }
}

export async function focusAppWindow(): Promise<void> {
  if (isWeb) {
    try {
      window.focus();
    } catch {}
    return;
  }
  try {
    const win = getCurrentWindow();
    await win.unminimize();
    await win.setFocus();
  } catch {
    try {
      window.focus();
    } catch {}
  }
}

/**
 * 判断特定会话在当前界面是否处于后台或失焦状态。
 * 如果用户正在前台且目光聚焦在该会话，则返回 false（无需弹窗打扰）；
 * 否则返回 true（需要发送系统通知提醒）。
 */
export async function isSessionUnfocused(key: string): Promise<boolean> {
  // 1. document 隐藏或失去焦点（例如切到了其他软件）
  if (typeof document !== "undefined") {
    if (document.hidden || !document.hasFocus()) return true;
  }

  // 2. 桌面环境下原生窗口是否失去焦点
  if (!isWeb) {
    try {
      const focused = await getCurrentWindow().isFocused();
      if (!focused) return true;
    } catch {}
  }

  // 3. 检查当前会话是否在分屏可见视图中
  const splitRoot = useSplitStore.getState().root;
  if (splitRoot) {
    const isVisibleInSplit = listPanes(splitRoot).some((pane) => {
      const s = pane.session;
      return s ? sessionKey(s.engine, s.sessionId, s.workspacePath) === key : false;
    });
    if (isVisibleInSplit) return false;
  }

  // 4. 检查当前活跃标签页是否为当前会话
  const active = useChatStore.getState().active;
  const activeKey = active
    ? sessionKey(active.engine, active.sessionId, active.workspacePath)
    : null;
  if (key !== activeKey) return true;

  return false;
}

/**
 * 点击通知后的跳转激活处理（窗口聚焦由调用方负责）。
 */
function navigateToSession(key: string): void {
  const state = useChatStore.getState();
  const tab = state.openTabs.find(
    (t) => sessionKey(t.engine, t.sessionId, t.workspacePath) === key,
  );
  const session = tab
    ? undefined
    : state.sessions.find((s) => sessionKey(s.engine, s.sessionId, s.workspacePath) === key);
  // Gone (e.g. deleted since): leave whatever the user has open alone.
  if (!tab && !session) return;

  // A file, diff, browser or plugin page in the center would keep covering
  // the session; clear it first, as the tab strip and the sidebar do.
  dismissCenterSurfaces();

  // 1. 已打开的页签：与页签条同一入口。A pending tab has no session id yet
  //    (its first turn failed early); selectSession would add a second tab.
  if (tab) {
    state.focusTab(tab.engine, tab.sessionId, tab.workspacePath);
    return;
  }

  // 2. 页签已关闭：按会话列表重新打开
  if (session) void state.selectSession(session.engine, session.sessionId, session.workspacePath);
}

/** The OS payload accepts only localized, fixed text. Session routing stays in memory. */
async function postNotification(kind: NoticeKind, soundEnabled: boolean, key?: string): Promise<boolean> {
  const { title, body } = notificationCopy(kind);
  if (isWeb) {
    try {
      const notice = new window.Notification(title, { body });
      notice.onclick = (event) => {
        event.preventDefault();
        void focusAppWindow();
        if (key !== undefined) navigateToSession(key);
      };
      return true;
    } catch {
      return false;
    }
  }

  const id = (nextNotificationId++ & 0x7fffffff) || 1;
  if (key !== undefined) {
    const oldest = activeNotifications.keys().next().value;
    if (activeNotifications.size >= MAX_TRACKED_NOTIFICATIONS && oldest !== undefined) {
      activeNotifications.delete(oldest);
    }
    activeNotifications.set(id, key);
  }
  try {
    // Await command acceptance. The plugin displays the toast asynchronously.
    await invoke("plugin:notification|notify", {
      options: { id, title, body, ...(IS_WINDOWS && soundEnabled ? { sound: "Default" } : {}) },
    });
    return true;
  } catch {
    activeNotifications.delete(id);
    console.warn("[notifications] failed to post a desktop notification");
    return false;
  }
}

type SessionNoticeKind = Exclude<NoticeKind, "test">;
const noticeSwitch = {
  completed: "onCompletion",
  interrupted: "onInterrupted",
  failed: "onError",
  question: "onQuestion",
  plan: "onQuestion",
  approval: "onQuestion",
} as const;

async function postSessionNotice(key: string, kind: SessionNoticeKind): Promise<boolean> {
  try {
    const gate = noticeSwitch[kind];
    const prefs = await getNotificationPreferences();
    if (!prefs.enabled || !prefs[gate]) return false;
    if (await getNotificationPermissionStatus() !== "granted") return false;
    await initNotificationActions();
    const current = readCachedNotificationPreferences();
    if (!current.enabled || !current[gate]) return false;
    const visible = current.unfocusedOnly && !(await isSessionUnfocused(key));
    // Focus checks can await native IPC. Honor any settings changes during it.
    const latest = readCachedNotificationPreferences();
    if (!latest.enabled || !latest[gate] || (latest.unfocusedOnly && visible)) return false;
    return await postNotification(kind, latest.soundEnabled, key);
  } catch {
    console.warn("[notifications] failed to raise a session notice");
    return false;
  }
}

export type TestNotificationResult = {
  permission: NotificationPermissionStatus;
  result: "accepted" | "blocked" | "disabled" | "failed";
};

/** A deliberate test follows the master and sound switches, even in the foreground. */
export async function sendTestNotification(): Promise<TestNotificationResult> {
  const permission = await getNotificationPermissionStatus();
  if (permission !== "granted") return { permission, result: "blocked" };
  await initNotificationActions();
  const prefs = await getNotificationPreferences();
  if (!prefs.enabled) return { permission, result: "disabled" };
  const posted = await postNotification("test", prefs.soundEnabled);
  return { permission, result: posted ? "accepted" : "failed" };
}

function trackCardNotice(key: string, kind: "question" | "plan" | "approval"): Promise<void> {
  const posted = postSessionNotice(key, kind);
  cardNotices.delete(key);
  const oldest = cardNotices.keys().next().value;
  if (cardNotices.size >= MAX_TRACKED_NOTIFICATIONS && oldest !== undefined) cardNotices.delete(oldest);
  cardNotices.set(key, posted);
  return posted.then(() => {});
}

/** Keep the existing event signatures. Their display text stays inside the app. */
export async function notifyTurnComplete(key: string, _summary?: string, awaitsUser = false): Promise<void> {
  // Capture and clear before awaiting so a slow notice cannot consume the next turn's card.
  const card = cardNotices.get(key);
  cardNotices.delete(key);
  if (awaitsUser && card && await card) return;
  await postSessionNotice(key, "completed");
}

export async function notifyInterrupted(key: string, _reason?: string): Promise<void> {
  cardNotices.delete(key);
  await postSessionNotice(key, "interrupted");
}

export async function notifyTurnError(key: string, _errorText?: string): Promise<void> {
  cardNotices.delete(key);
  await postSessionNotice(key, "failed");
}

export function notifyQuestion(key: string, _questionText: string): Promise<void> {
  return trackCardNotice(key, "question");
}

export function notifyPlanReview(key: string, _planTitle?: string): Promise<void> {
  return trackCardNotice(key, "plan");
}

export function notifyPermissionRequest(key: string, _path: string, _detail?: string): Promise<void> {
  return trackCardNotice(key, "approval");
}
