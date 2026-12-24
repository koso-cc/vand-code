import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { requestPermission } from "@tauri-apps/plugin-notification";
import { ipc } from "./ipc";
import i18n from "./i18n";

const mocks = vi.hoisted(() => ({
  window: {
    label: "main",
    unminimize: vi.fn(async () => {}),
    setFocus: vi.fn(async () => {}),
    isFocused: vi.fn(async () => false),
  },
  web: false,
  windows: true,
  permission: true as boolean | null,
  invoke: vi.fn(),
  getAppSettings: vi.fn(),
  requestPermission: vi.fn(async () => "granted"),
  chat: {
    active: null as object | null,
    openTabs: [] as object[],
    sessions: [] as object[],
    focusTab: vi.fn(),
    selectSession: vi.fn(async () => {}),
  },
  split: { root: null },
  dismissCenterSurfaces: vi.fn(),
  trackClicks: vi.fn(async (_callback: unknown) => () => {}),
}));

vi.mock("./platform", () => ({
  get IS_WINDOWS() { return mocks.windows; },
  get isWeb() { return mocks.web; },
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => mocks.window }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-notification", () => ({
  onAction: mocks.trackClicks,
  requestPermission: mocks.requestPermission,
}));
vi.mock("./ipc", () => ({ ipc: { getAppSettings: mocks.getAppSettings } }));
vi.mock("@/features/chat/store", () => ({
  sessionKey: (engine: string, id: string | null, path: string) => id ? engine + "/" + id : "new:" + engine + ":" + path,
  useChatStore: { getState: () => mocks.chat },
}));
vi.mock("@/features/chat/split/store", () => ({ useSplitStore: { getState: () => mocks.split } }));
vi.mock("@/features/chat/center-surfaces", () => ({ dismissCenterSurfaces: mocks.dismissCenterSurfaces }));

const SESSION = { engine: "codex", sessionId: "private-id", workspacePath: "D:/private-project" };
const KEY = "codex/private-id";
const PERMISSION = "plugin:notification|is_permission_granted";
const POST = "plugin:notification|notify";
let notifications: typeof import("./notifications");

function posted() {
  return vi.mocked(invoke).mock.calls.filter(([command]) => command === POST).map(([, args]) => (args as { options: { id: number; title: string; body: string; sound?: string } }).options);
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.window.label = "main";
  mocks.window.isFocused.mockResolvedValue(false);
  mocks.web = false;
  mocks.windows = true;
  mocks.permission = true;
  mocks.chat.active = SESSION;
  mocks.chat.openTabs = [SESSION];
  mocks.chat.sessions = [{ ...SESSION, title: "Private session title", customTitle: "Private custom title" }];
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => command === PERMISSION ? mocks.permission : undefined);
  vi.mocked(ipc.getAppSettings).mockReset();
  notifications = await import("./notifications");
  notifications.updateCachedNotificationPreferences({ notifyWhenUnfocusedOnly: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("V& Code notification payloads", () => {
  it("keeps all conversation content and routing identifiers out of native payloads", async () => {
    await notifications.notifyTurnComplete(KEY, "secret code: let token = 'internal'");
    await notifications.notifyInterrupted(KEY, "private connection reason");
    await notifications.notifyTurnError(KEY, "private error text");
    await notifications.notifyQuestion(KEY, "private question");
    await notifications.notifyPlanReview(KEY, "private plan title");
    await notifications.notifyPermissionRequest(KEY, SESSION.workspacePath, "private tool details");
    expect(posted()).toEqual([
      "任务已完成", "任务已中断", "任务执行失败",
      "有一项请求需要回复", "有一项计划等待审查", "有一项操作需要授权",
    ].map((body) => ({ id: expect.any(Number), title: "V& Code", body })));
  });

  it("uses the active language and keeps web Notification options private", async () => {
    mocks.web = true;
    const browserNotification = vi.fn(function BrowserNotice() {});
    Object.assign(browserNotification, { permission: "granted" });
    vi.stubGlobal("Notification", browserNotification);
    const liveI18n = (await import("./i18n")).default;
    try {
      await liveI18n.changeLanguage("en");
      await notifications.notifyQuestion(KEY, "private question");
      expect(browserNotification).toHaveBeenCalledTimes(1);
      expect(browserNotification).toHaveBeenCalledWith("V& Code", { body: "A request needs your reply" });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      await liveI18n.changeLanguage(i18n.language);
    }
  });

  it.each([
    { windows: true, enabled: true, sound: "Default" },
    { windows: true, enabled: false, sound: undefined },
    { windows: true, enabled: null, sound: undefined },
    { windows: false, enabled: true, sound: undefined },
  ])("honors the Windows sound switch (%j)", async ({ windows, enabled, sound }) => {
    mocks.windows = windows;
    notifications.updateCachedNotificationPreferences({ notificationSoundEnabled: enabled });
    await notifications.notifyTurnComplete(KEY);
    expect(posted()).toEqual([{
      id: expect.any(Number), title: "V& Code", body: "任务已完成", ...(sound ? { sound } : {}),
    }]);
  });
});

describe("notification policy", () => {
  it("honors the master switch and each event switch", async () => {
    notifications.updateCachedNotificationPreferences({ notificationsEnabled: false });
    await notifications.notifyTurnComplete(KEY);
    expect(invoke).not.toHaveBeenCalled();
    notifications.updateCachedNotificationPreferences({
      notificationsEnabled: true, notifyOnCompletion: false, notifyOnError: false,
      notifyOnInterrupted: false, notifyOnQuestion: false,
    });
    await notifications.notifyTurnComplete(KEY);
    await notifications.notifyTurnError(KEY);
    await notifications.notifyInterrupted(KEY);
    await notifications.notifyQuestion(KEY, "");
    await notifications.notifyPlanReview(KEY);
    await notifications.notifyPermissionRequest(KEY, "");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not fall back to an error notice when interruption notices are off", async () => {
    notifications.updateCachedNotificationPreferences({ notifyOnInterrupted: false });
    await notifications.notifyInterrupted(KEY);
    await notifications.notifyTurnError(KEY);
    expect(posted()).toEqual([{ id: expect.any(Number), title: "V& Code", body: "任务执行失败" }]);
  });

  it("suppresses the visible foreground chat and alerts for an inactive chat or a background window", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    mocks.window.isFocused.mockResolvedValue(true);
    notifications.updateCachedNotificationPreferences({ notifyWhenUnfocusedOnly: true });
    await notifications.notifyTurnComplete(KEY);
    expect(posted()).toHaveLength(0);
    await notifications.notifyTurnComplete("codex/another");
    mocks.window.isFocused.mockResolvedValue(false);
    await notifications.notifyTurnComplete(KEY);
    expect(posted()).toHaveLength(2);
  });

  it("honors a switch disabled while permission is being checked", async () => {
    let resolvePermission!: (permission: boolean) => void;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => { resolvePermission = resolve; }));
    const sending = notifications.notifyTurnComplete(KEY);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith(PERMISSION));
    notifications.updateCachedNotificationPreferences({ notifyOnCompletion: false });
    resolvePermission(true);
    await sending;
    expect(posted()).toHaveLength(0);
  });

  it("deduplicates an in-flight card and completion for the same turn", async () => {
    await Promise.all([
      notifications.notifyPlanReview(KEY),
      notifications.notifyTurnComplete(KEY, undefined, true),
    ]);
    expect(posted()).toEqual([{ id: expect.any(Number), title: "V& Code", body: "有一项计划等待审查" }]);
  });

  it("still posts completion when the card switch is off or the turn keeps going", async () => {
    notifications.updateCachedNotificationPreferences({ notifyOnQuestion: false });
    await notifications.notifyQuestion(KEY, "");
    await notifications.notifyTurnComplete(KEY, undefined, true);
    notifications.updateCachedNotificationPreferences({ notifyOnQuestion: true });
    await notifications.notifyPermissionRequest(KEY, "");
    await notifications.notifyTurnComplete(KEY);
    expect(posted().map((notice) => notice.body)).toEqual(["任务已完成", "有一项操作需要授权", "任务已完成"]);
  });

  it("clears a pending card when a turn fails or is interrupted", async () => {
    await notifications.notifyQuestion(KEY, "");
    await notifications.notifyTurnError(KEY);
    await notifications.notifyTurnComplete(KEY, undefined, true);
    await notifications.notifyPlanReview(KEY);
    await notifications.notifyInterrupted(KEY);
    await notifications.notifyTurnComplete(KEY, undefined, true);
    expect(posted().map((notice) => notice.body)).toEqual([
      "有一项请求需要回复", "任务执行失败", "任务已完成", "有一项计划等待审查", "任务已中断", "任务已完成",
    ]);
  });

  it("retries an unread setting and keeps a newer switch update during an initial read", async () => {
    vi.resetModules();
    const { ipc: freshIpc } = await import("./ipc");
    const fresh = await import("./notifications");
    let resolveSettings!: (settings: Awaited<ReturnType<typeof ipc.getAppSettings>>) => void;
    vi.mocked(freshIpc.getAppSettings).mockRejectedValueOnce(new Error("unavailable"))
      .mockReturnValueOnce(new Promise((resolve) => { resolveSettings = resolve; }));
    await expect(fresh.getNotificationPreferences()).resolves.toMatchObject({ enabled: false });
    const pending = fresh.getNotificationPreferences();
    fresh.updateCachedNotificationPreferences({ notificationsEnabled: false });
    resolveSettings({ notificationsEnabled: true, notifyOnError: false } as Awaited<ReturnType<typeof ipc.getAppSettings>>);
    await expect(pending).resolves.toMatchObject({ enabled: false, onError: false });
  });
});

describe("permission and test notifications", () => {
  it.each([[true, "granted"], [false, "denied"], [null, "prompt"]] as const)(
    "reports permission %s without prompting", async (reported, expected) => {
      mocks.permission = reported;
      await expect(notifications.getNotificationPermissionStatus()).resolves.toBe(expected);
      if (!reported) {
        await notifications.notifyTurnComplete(KEY);
        await expect(notifications.sendTestNotification()).resolves.toEqual({ permission: expected, result: "blocked" });
        expect(posted()).toHaveLength(0);
      }
      expect(requestPermission).not.toHaveBeenCalled();
    },
  );

  it("reports a failed permission check as unavailable", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("plugin unavailable"));
    await expect(notifications.getNotificationPermissionStatus()).resolves.toBe("unavailable");
  });

  it("submits a generic test in the foreground despite type switches", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    mocks.window.isFocused.mockResolvedValue(true);
    notifications.updateCachedNotificationPreferences({ notifyWhenUnfocusedOnly: true, notifyOnCompletion: false });
    await expect(notifications.sendTestNotification()).resolves.toEqual({ permission: "granted", result: "accepted" });
    expect(posted()).toEqual([{ id: expect.any(Number), title: "V& Code", body: "这是一条测试通知" }]);
    expect(mocks.window.isFocused).not.toHaveBeenCalled();
  });

  it("reports native rejection and honors the master switch for a manual test", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === POST) throw new Error("native failure");
      return true;
    });
    await expect(notifications.sendTestNotification()).resolves.toEqual({ permission: "granted", result: "failed" });
    notifications.updateCachedNotificationPreferences({ notificationsEnabled: false });
    await expect(notifications.sendTestNotification()).resolves.toEqual({ permission: "granted", result: "disabled" });
    expect(posted()).toHaveLength(1);
  });
});

describe("click routing", () => {
  function clickLatest() {
    const onAction = mocks.trackClicks.mock.calls[0][0] as (event: { notification: { id: number } }) => void;
    onAction({ notification: { id: posted().at(-1)!.id } });
  }

  it("registers only in the main window", async () => {
    mocks.window.label = "pet-overlay";
    await notifications.initNotificationActions();
    expect(mocks.trackClicks).not.toHaveBeenCalled();
  });

  it("waits for the listener and routes through its private in-memory mapping", async () => {
    let finishRegistration!: () => void;
    mocks.trackClicks.mockReturnValueOnce(new Promise((resolve) => {
      finishRegistration = () => resolve(() => {});
    }));
    const sending = notifications.notifyTurnComplete(KEY);
    await vi.waitFor(() => expect(mocks.trackClicks).toHaveBeenCalledTimes(1));
    expect(posted()).toHaveLength(0);
    finishRegistration();
    await sending;
    clickLatest();
    expect(mocks.dismissCenterSurfaces).toHaveBeenCalledTimes(1);
    expect(mocks.chat.focusTab).toHaveBeenCalledWith(SESSION.engine, SESSION.sessionId, SESSION.workspacePath);
    await vi.waitFor(() => expect(mocks.window.setFocus).toHaveBeenCalled());
  });

  it("focuses the app when clicking a test without switching chats", async () => {
    await notifications.sendTestNotification();
    clickLatest();
    expect(mocks.chat.focusTab).not.toHaveBeenCalled();
    expect(mocks.chat.selectSession).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.window.setFocus).toHaveBeenCalled());
  });

  it("preserves pending-tab and closed-session routing", async () => {
    mocks.chat.openTabs = [{ ...SESSION, sessionId: null }];
    await notifications.notifyTurnError("new:codex:" + SESSION.workspacePath);
    clickLatest();
    expect(mocks.chat.focusTab).toHaveBeenCalledWith(SESSION.engine, null, SESSION.workspacePath);
    mocks.chat.openTabs = [];
    await notifications.notifyTurnComplete(KEY);
    clickLatest();
    expect(mocks.chat.selectSession).toHaveBeenCalledWith(SESSION.engine, SESSION.sessionId, SESSION.workspacePath);
  });
});
