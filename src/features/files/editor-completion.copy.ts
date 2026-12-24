import i18n from "@/lib/i18n";

const zh = {
  label: "本地智能补全",
  enabled: "本地智能补全已开启 · Alt+Enter 接受，Esc 忽略",
  disabled: "本地智能补全已关闭",
};

const en: typeof zh = {
  label: "Local inline suggestions",
  enabled: "Local inline suggestions on · Alt+Enter to accept, Esc to dismiss",
  disabled: "Local inline suggestions off",
};

const ko: typeof zh = {
  label: "로컬 인라인 제안",
  enabled: "로컬 인라인 제안 켜짐 · Alt+Enter로 수락, Esc로 무시",
  disabled: "로컬 인라인 제안 꺼짐",
};

for (const [language, copy] of Object.entries({ zh, en, ko })) {
  i18n.addResourceBundle(language, "vandEditorCompletion", copy, true, true);
}
