import i18n from "@/lib/i18n";

const en = {
  title: "Execution plan",
  summary: "Execution plan · {{completed}}/{{total}}",
  progress: "{{completed}} of {{total}} steps completed",
  pending: "Pending",
  inProgress: "In progress",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  interrupted: "Stopped",
  close: "Close",
  openConversation: "Open conversation",
  conversationUnavailable: "The source conversation is unavailable.",
  stop: "Stop run…",
  confirmStop: "Stop this run",
  stopDescription: "This stops the selected run. Queued tasks stay in the queue.",
  cancel: "Cancel",
  stopping: "Stopping…",
  changed: "This run has changed or ended.",
  stopFailed: "Could not stop this run. Check the conversation and try again.",
};

const zh: typeof en = {
  title: "执行计划",
  summary: "执行计划 · {{completed}}/{{total}}",
  progress: "已完成 {{completed}} / {{total}} 个步骤",
  pending: "待处理",
  inProgress: "进行中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  interrupted: "已停止",
  close: "关闭",
  openConversation: "打开会话",
  conversationUnavailable: "来源会话不可用。",
  stop: "停止任务…",
  confirmStop: "停止本轮任务",
  stopDescription: "只停止选中的运行任务，保留排队任务。",
  cancel: "取消",
  stopping: "正在停止…",
  changed: "本轮任务已变化或结束。",
  stopFailed: "无法停止本轮任务。请检查会话状态后重试。",
};

const ko: typeof en = {
  title: "실행 계획",
  summary: "실행 계획 · {{completed}}/{{total}}",
  progress: "{{total}}단계 중 {{completed}}단계 완료",
  pending: "대기 중",
  inProgress: "진행 중",
  running: "실행 중",
  completed: "완료",
  failed: "실패",
  interrupted: "중지됨",
  close: "닫기",
  openConversation: "대화 열기",
  conversationUnavailable: "원본 대화를 열 수 없습니다.",
  stop: "작업 중지…",
  confirmStop: "이 실행 중지",
  stopDescription: "선택한 실행을 중지합니다. 대기 작업은 유지됩니다.",
  cancel: "취소",
  stopping: "중지 중…",
  changed: "실행이 변경되었거나 종료되었습니다.",
  stopFailed: "실행을 중지할 수 없습니다. 대화 상태를 확인한 후 다시 시도하세요.",
};

for (const [language, labels] of Object.entries({ en, zh, ko })) {
  i18n.addResourceBundle(language, "vandExecutionPlan", labels, true, true);
}
