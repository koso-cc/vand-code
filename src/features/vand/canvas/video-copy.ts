import i18n from "@/lib/i18n";

const en = {
  videoExtendMode: "Extend video",
  videoFrameMode: "Use start and end frames",
  videoPreviousUrl: "Source video HTTPS URL",
  videoFirstUrl: "Start frame HTTPS URL",
  videoLastUrl: "End frame HTTPS URL (optional)",
  videoSourceRequired: "Enter a public HTTPS URL for the source video.",
  videoFirstRequired: "Enter a public HTTPS URL for the start frame.",
  videoLastInvalid: "Enter a public HTTPS URL for the end frame.",
  videoDisconnectRefs: "Disconnect the reference images to use this video mode.",
  videoUnavailable: "The selected offer no longer supports this video mode.",
  videoClearMode: "Clear video mode",
  videoPrivacy: "This sends the prompt, settings and media URLs to Vand for one paid job. The URLs are saved with the canvas and its job history. Final charges appear in Vand billing.",
};

const zh: typeof en = {
  videoExtendMode: "视频续写",
  videoFrameMode: "指定首尾帧",
  videoPreviousUrl: "源视频 HTTPS 地址",
  videoFirstUrl: "首帧 HTTPS 地址",
  videoLastUrl: "尾帧 HTTPS 地址（可选）",
  videoSourceRequired: "请填写源视频的公网 HTTPS 地址。",
  videoFirstRequired: "请填写首帧的公网 HTTPS 地址。",
  videoLastInvalid: "请填写尾帧的公网 HTTPS 地址。",
  videoDisconnectRefs: "请断开参考图后使用此视频模式。",
  videoUnavailable: "此分组的模型已不支持当前视频模式。",
  videoClearMode: "清除视频模式",
  videoPrivacy: "确认后会向 Vand 发送提示词、参数和素材地址，提交一次付费任务。素材地址保存在本机画布和任务历史中。实际扣费以 Vand 账单为准。",
};

const ko: typeof en = {
  videoExtendMode: "동영상 이어 만들기",
  videoFrameMode: "첫 프레임과 끝 프레임 지정",
  videoPreviousUrl: "원본 동영상 HTTPS 주소",
  videoFirstUrl: "첫 프레임 HTTPS 주소",
  videoLastUrl: "끝 프레임 HTTPS 주소(선택)",
  videoSourceRequired: "원본 동영상의 공개 HTTPS 주소를 입력하세요.",
  videoFirstRequired: "첫 프레임의 공개 HTTPS 주소를 입력하세요.",
  videoLastInvalid: "끝 프레임의 공개 HTTPS 주소를 입력하세요.",
  videoDisconnectRefs: "이 동영상 모드를 사용하려면 참조 이미지 연결을 해제하세요.",
  videoUnavailable: "선택한 모델은 현재 동영상 모드를 지원하지 않습니다.",
  videoClearMode: "동영상 모드 지우기",
  videoPrivacy: "프롬프트, 설정 및 미디어 주소가 Vand로 전송되며 유료 작업 하나가 제출됩니다. 미디어 주소는 캔버스와 작업 기록에 저장됩니다. 최종 요금은 Vand 청구 내역을 확인하세요.",
};

for (const [locale, copy] of Object.entries({ en, zh, ko })) {
  i18n.addResourceBundle(locale, "vandCanvas", copy, true, true);
}
