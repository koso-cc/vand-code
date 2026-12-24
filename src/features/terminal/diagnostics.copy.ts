import i18n from "@/lib/i18n";

const zh = {
  title: "终端诊断",
  clear: "清除诊断",
  empty: "尚未检测到可定位的编译错误或警告。",
  error: "错误",
  warning: "警告",
  checking: "正在检查文件…",
  outsideWorkspace: "文件必须位于当前工作区内。",
  notFile: "找不到可打开的文件。请核对路径。",
  fileError: "无法检查或打开文件。请核对路径及访问权限。",
};

const en: typeof zh = {
  title: "Terminal diagnostics",
  clear: "Clear diagnostics",
  empty: "No compiler errors or warnings with file locations detected.",
  error: "Error",
  warning: "Warning",
  checking: "Checking file…",
  outsideWorkspace: "The file must be inside the current workspace.",
  notFile: "Could not find a file to open. Check the path.",
  fileError: "Could not check or open the file. Check the path and access permissions.",
};

const ko: typeof zh = {
  title: "터미널 진단",
  clear: "진단 지우기",
  empty: "파일 위치가 포함된 컴파일 오류나 경고가 없습니다.",
  error: "오류",
  warning: "경고",
  checking: "파일 확인 중…",
  outsideWorkspace: "파일은 현재 작업 공간 안에 있어야 합니다.",
  notFile: "열 수 있는 파일을 찾지 못했습니다. 경로를 확인하세요.",
  fileError: "파일을 확인하거나 열 수 없습니다. 경로와 접근 권한을 확인하세요.",
};

for (const [language, copy] of Object.entries({ zh, en, ko })) {
  i18n.addResourceBundle(language, "terminalDiagnostics", copy, true, true);
}
