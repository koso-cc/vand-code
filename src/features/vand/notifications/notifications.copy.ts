import i18n from "@/lib/i18n";

const zh = {
  brand: "V& Code",
  completed: "任务已完成",
  interrupted: "任务已中断",
  failed: "任务执行失败",
  question: "有一项请求需要回复",
  plan: "有一项计划等待审查",
  approval: "有一项操作需要授权",
  test: "这是一条测试通知",
  permissionLabel: "通知权限",
  checkPermission: "检查权限",
  checking: "正在检查通知权限…",
  granted: "通知插件可发送通知，横幅与声音由 Windows 控制。",
  denied: "通知权限未授予。请检查 Windows 的系统通知设置。",
  prompt: "通知权限尚未确定。请检查 Windows 的系统通知设置。",
  unavailable: "无法读取通知权限，请重试。",
  testLabel: "测试系统通知",
  testAction: "发送测试通知",
  testing: "正在发送…",
  testHint: "发送一条通用通知，用于检查 Windows 横幅。",
  testDisabled: "开启系统通知后可发送测试通知。",
  accepted: "已提交测试通知。若未看到横幅，请检查 Windows 设置中的系统通知和勿扰模式。",
  blocked: "当前无法发送测试通知，请查看通知权限。",
  disabled: "系统通知已关闭。",
  failedToPost: "无法发送测试通知，请重试。",
};

const en: typeof zh = {
  brand: "V& Code",
  completed: "A task has completed",
  interrupted: "A task was interrupted",
  failed: "A task failed",
  question: "A request needs your reply",
  plan: "A plan is ready for review",
  approval: "An action needs your approval",
  test: "This is a test notification",
  permissionLabel: "Notification permission",
  checkPermission: "Check permission",
  checking: "Checking notification permission…",
  granted: "The notification plugin can post. Windows controls banners and sounds.",
  denied: "Notification permission was denied. Check Windows notification settings.",
  prompt: "Notification permission is undecided. Check Windows notification settings.",
  unavailable: "Couldn't check notification permission. Try again.",
  testLabel: "Test system notifications",
  testAction: "Send test notification",
  testing: "Sending…",
  testHint: "Send a generic notification to check Windows banners.",
  testDisabled: "Enable system notifications to send a test.",
  accepted: "Test notification submitted. If no banner appears, check Notifications and Do not disturb in Windows Settings.",
  blocked: "Couldn't send a test notification. Check the notification permission above.",
  disabled: "System notifications are off.",
  failedToPost: "Couldn't send the test notification. Try again.",
};

const ko: typeof zh = {
  brand: "V& Code",
  completed: "작업이 완료되었습니다",
  interrupted: "작업이 중단되었습니다",
  failed: "작업에 실패했습니다",
  question: "응답이 필요한 요청이 있습니다",
  plan: "검토가 필요한 계획이 있습니다",
  approval: "승인이 필요한 작업이 있습니다",
  test: "테스트 알림입니다",
  permissionLabel: "알림 권한",
  checkPermission: "권한 확인",
  checking: "알림 권한 확인 중…",
  granted: "알림 플러그인이 알림을 보낼 수 있습니다. 배너와 소리는 Windows에서 제어합니다.",
  denied: "알림 권한이 거부되었습니다. Windows 알림 설정을 확인하세요.",
  prompt: "알림 권한이 아직 결정되지 않았습니다. Windows 알림 설정을 확인하세요.",
  unavailable: "알림 권한을 확인할 수 없습니다. 다시 시도하세요.",
  testLabel: "시스템 알림 테스트",
  testAction: "테스트 알림 보내기",
  testing: "보내는 중…",
  testHint: "일반 알림을 보내 Windows 배너를 확인합니다.",
  testDisabled: "테스트하려면 시스템 알림을 켜세요.",
  accepted: "테스트 알림을 제출했습니다. 배너가 표시되지 않으면 Windows 설정에서 알림과 방해 금지를 확인하세요.",
  blocked: "테스트 알림을 보낼 수 없습니다. 위의 알림 권한을 확인하세요.",
  disabled: "시스템 알림이 꺼져 있습니다.",
  failedToPost: "테스트 알림을 보낼 수 없습니다. 다시 시도하세요.",
};

for (const [language, copy] of Object.entries({ zh, en, ko })) {
  i18n.addResourceBundle(language, "vandNotifications", copy, true, true);
}

export type NoticeKind = "completed" | "interrupted" | "failed" | "question" | "plan" | "approval" | "test";

export function notificationCopy(kind: NoticeKind) {
  return {
    title: i18n.t("vandNotifications:brand"),
    body: i18n.t(`vandNotifications:${kind}`),
  };
}
