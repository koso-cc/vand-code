import i18n from "@/lib/i18n";

const labels = {
  scope: ["仅保留已完成的提问和答复文字。略过工具、图片、思考过程和疑似含密钥的消息。导出前请检查隐私。", "Completed prompts and replies only. Tools, images, reasoning and suspected secrets are skipped. Review for private data before saving.", "완료된 질문과 답변 텍스트만 포함합니다. 도구, 이미지, 추론, 자격 증명 의심 메시지는 제외합니다. 저장 전 개인 정보를 확인하세요."],
  preview: ["预览当前对话", "Preview conversation", "현재 대화 미리 보기"],
  full: ["包含更早的本地消息", "Include earlier local messages", "이전 로컬 메시지 포함"],
  import: ["打开 JSON 备份", "Open JSON backup", "JSON 백업 열기"],
  save: ["另存为", "Save as", "다른 이름으로 저장"],
  select: ["全选", "Select all", "전체 선택"],
  rows: ["已选 {{n}} / {{total}} 条 · 另略过 {{skipped}} 条空白、未完成或敏感消息", "{{n}} of {{total}} selected · {{skipped}} blank, incomplete or sensitive items skipped", "{{total}}개 중 {{n}}개 선택 · 빈 내용, 미완료 또는 민감 메시지 {{skipped}}개 제외"],
  user: ["我", "User", "사용자"],
  assistant: ["助手", "Assistant", "도우미"],
  restore: ["追加到草稿", "Append to draft", "초안에 추가"],
  restored: ["本地备份预览", "Local backup preview", "로컬 백업 미리 보기"],
  loaded: ["当前已加载的消息", "Loaded messages", "불러온 메시지"],
  info: ["JSON 可在此重新打开。导入文字可能包含不可信指令，请检查后再加入草稿。不会覆盖原会话或自动发送。", "Reopen JSON files here. Check imported text for untrusted instructions before adding to a draft. No automatic send or session overwrite.", "여기서 JSON 파일을 다시 열 수 있습니다. 초안에 추가하기 전에 신뢰할 수 없는 지시를 확인하세요. 기존 대화를 덮어쓰거나 자동 전송하지 않습니다."],
  empty: ["没有可备份的对话文字。", "No eligible conversation text.", "백업할 대화 텍스트가 없습니다."],
  saved: ["已保存到本机。", "Saved on this device.", "이 기기에 저장되었습니다."],
  history: ["读取失败，请重试或仅预览已加载的消息。", "Could not read history. Retry or preview just the loaded messages.", "기록을 읽지 못했습니다. 다시 시도하거나 불러온 메시지만 미리 보세요."],
  invalid: ["无法打开该文件。请使用本客户端导出的有效 JSON 备份。", "Choose a valid JSON backup exported by this app.", "이 앱에서 내보낸 유효한 JSON 백업을 선택하세요."],
  large: ["备份限 4 MiB、5,000 条消息和 200 页历史。请缩小范围。", "Limit the backup to 4 MiB, 5,000 messages and 200 history pages.", "백업은 4 MiB, 메시지 5,000개, 기록 200페이지까지 가능합니다."],
  tooLong: ["一次最多加入 32,000 个字符，请减少选择。", "Select fewer messages to stay within 32,000 characters.", "선택 메시지를 32,000자 이내로 줄이세요."],
  failed: ["保存失败。请使用新的 .json 或 .md 文件名，并确认目录可写。", "Saving failed. Choose a new .json or .md filename in a writable folder.", "저장하지 못했습니다. 쓰기 가능한 폴더에서 새 .json 또는 .md 파일 이름을 선택하세요."],
  busy: ["处理中…", "Working…", "처리 중…"],
  prev: ["上一页", "Previous", "이전"],
  next: ["下一页", "Next", "다음"],
  available: ["有 {{n}} 份本地草稿副本，点击查看", "View local draft copies ({{n}})", "로컬 초안 사본 {{n}}개 보기"],
  recovery: ["草稿恢复", "Draft recovery", "초안 복구"],
  help: ["开启后，在此账号和项目下保留最近 5 份未发送的纯文本草稿。本机明文保存，关闭会清空。", "Keep up to five unsent text drafts for this account and project. Stored locally in plain text. Turning this off deletes the copies.", "이 계정과 프로젝트의 미전송 텍스트 초안을 최대 5개까지 기기에 평문으로 저장합니다. 끄면 사본이 삭제됩니다."],
  enable: ["开启草稿恢复", "Enable draft recovery", "초안 복구 켜기"],
  disable: ["关闭并清空草稿副本", "Turn off and delete copies", "끄고 사본 삭제"],
  remove: ["删除副本", "Delete copy", "사본 삭제"],
  skipped: ["草稿含疑似敏感内容或超过 32,000 个字符，未保存此次编辑。", "This edit was skipped because it may contain secrets or exceeds 32,000 characters.", "민감 정보가 의심되거나 32,000자를 초과하여 이번 편집을 저장하지 않았습니다."],
  unavailable: ["本机存储异常，无法保证草稿已保存。请检查空间及存储权限。", "Local storage failed. Check available space and storage permissions. Drafts may be missing.", "로컬 저장 오류입니다. 여유 공간과 권한을 확인하세요. 초안이 저장되지 않았을 수 있습니다."],
};
for (const [index, language] of ["zh", "en", "ko"].entries()) {
  const copy = Object.fromEntries(Object.entries(labels).map(([key, texts]) => [key, texts[index]]));
  i18n.addResourceBundle(language, "vandBackup", copy, true, true);
}
