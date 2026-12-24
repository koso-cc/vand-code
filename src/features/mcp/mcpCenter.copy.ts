import i18n from "@/lib/i18n";

const zh = {
  configCount: "已配置 {{configured}} · 已启用 {{enabled}} · 已停用 {{disabled}}",
  configNoMatch: "没有符合筛选条件的配置。",
  configPaths: "配置文件路径",
  checkFilter: "连接检测结果",
  checkHint: "手动检测会临时启动配置的 stdio 命令（可能下载依赖），或连接配置的 URL 并握手。工作区内的配置需确认后执行。检测只记录这一轮的结果。",
  checkScope: "连接检测仅在手动发起后执行，结果独立于会话状态。检测全部覆盖当前引擎所有已启用且可检测的配置。",
  lastChecked: "上次手动检测 {{time}}",
  checkStatus: {
    all: "全部检测结果",
    connected: "检测通过",
    needs_auth: "需要登录",
    failed: "检测失败",
    unsupported: "不支持检测",
    unchecked: "未检测",
  },
  checkedTools: "检测通过 · {{count}} 个工具",
  runtimeFilter: "会话连接状态",
  runtimeCount: "已连接 {{connected}} · 未连接 {{disconnected}} · 状态未知 {{unknown}}",
  runtimeStatus: {
    all: "全部会话状态",
    connected: "已连接",
    disconnected: "未连接",
    unknown: "状态未知",
  },
};

const en: typeof zh = {
  configCount: "{{configured}} configured · {{enabled}} enabled · {{disabled}} disabled",
  configNoMatch: "No configurations match the filters.",
  configPaths: "Configuration file paths",
  checkFilter: "Connection check result",
  checkHint: "A manual check temporarily starts the configured stdio command (which may download dependencies) or connects to the configured URL and performs a handshake. Workspace configurations require confirmation. Results are recorded for that check.",
  checkScope: "Checks only run when requested and have their own results. Check all covers every enabled, checkable configuration for this engine.",
  lastChecked: "Last manual check at {{time}}",
  checkStatus: {
    all: "All check results",
    connected: "Check passed",
    needs_auth: "Needs sign-in",
    failed: "Check failed",
    unsupported: "Check unsupported",
    unchecked: "Unchecked",
  },
  checkedTools: "Check passed · {{count}} tools",
  runtimeFilter: "Session connection status",
  runtimeCount: "{{connected}} connected · {{disconnected}} disconnected · {{unknown}} unknown",
  runtimeStatus: {
    all: "All session statuses",
    connected: "Connected",
    disconnected: "Disconnected",
    unknown: "Status unknown",
  },
};

const ko: typeof zh = {
  configCount: "구성됨 {{configured}}개 · 활성화 {{enabled}}개 · 비활성화 {{disabled}}개",
  configNoMatch: "필터와 일치하는 구성이 없습니다.",
  configPaths: "구성 파일 경로",
  checkFilter: "연결 검사 결과",
  checkHint: "수동 검사는 구성된 stdio 명령을 임시 실행하거나 구성된 URL에 연결해 핸드셰이크를 수행합니다. 명령 실행 시 종속 항목을 내려받을 수 있습니다. 작업 공간의 구성은 확인 후 실행하며, 검사 결과는 해당 검사에만 적용됩니다.",
  checkScope: "연결 검사는 수동으로 요청할 때만 실행하며 결과는 세션 상태와 별도로 표시합니다. 전체 검사는 이 엔진에서 활성화되어 있고 검사할 수 있는 구성을 모두 포함합니다.",
  lastChecked: "마지막 수동 검사 {{time}}",
  checkStatus: {
    all: "모든 검사 결과",
    connected: "검사 통과",
    needs_auth: "로그인 필요",
    failed: "검사 실패",
    unsupported: "검사 미지원",
    unchecked: "검사 안 함",
  },
  checkedTools: "검사 통과 · 도구 {{count}}개",
  runtimeFilter: "세션 연결 상태",
  runtimeCount: "연결됨 {{connected}}개 · 연결되지 않음 {{disconnected}}개 · 상태 알 수 없음 {{unknown}}개",
  runtimeStatus: {
    all: "모든 세션 상태",
    connected: "연결됨",
    disconnected: "연결되지 않음",
    unknown: "상태 알 수 없음",
  },
};

for (const [language, copy] of Object.entries({ zh, en, ko })) {
  i18n.addResourceBundle(language, "vandMcpCenter", copy, true, true);
}
