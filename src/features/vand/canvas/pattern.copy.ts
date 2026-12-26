import i18n from "@/lib/i18n";

const zh = {
  title: "节拍编辑器", expand: "放大编辑", close: "关闭放大编辑", match: "匹配提示词", matched: "已应用本地匹配的参数",
  generate: "创建节拍", regenerate: "重新生成", vary: "随机变奏", clear: "清空音符",
  empty: "点击网格手动编排，或创建节拍。", editHint: "点击开关音符，Shift+点击只选择。",
  bpm: "速度 BPM", bars: "小节数", swing: "摇摆", volume: "总音量", style: "风格", seconds: "{{value}} 秒",
  minimal: "极简", warm: "温暖", dance: "电子舞曲", ambient: "氛围", broken: "切分",
  kick: "底鼓", snare: "军鼓", hat: "踩镲", clap: "拍手", bass: "低音", tone: "合成音",
  sine: "正弦", triangle: "三角", soft: "柔和泛音", waveform: "合成音色",
  trackVolume: "音轨音量", tuning: "调音 MIDI", decay: "衰减（秒）", mute: "静音音轨", unmute: "启用音轨",
  previous: "上一小节", next: "下一小节", bar: "第 {{value}} / {{total}} 小节", barOption: "第 {{value}} 小节",
  firstHalf: "第 1–8 步", secondHalf: "第 9–16 步", grid: "第 {{bar}} 小节，第 {{from}}–{{to}} 步",
  step: "{{voice}}，第 {{bar}} 小节，第 {{step}} 步，力度 {{velocity}}%",
  selected: "第 {{bar}} 小节 · 第 {{step}} 步", velocity: "音符力度", note: "音高 MIDI",
  preview: "试听", stop: "停止试听", progress: "试听进度", playing: "正在试听", unsupported: "此环境无法试听音频。",
  failed: "试听失败，请重试。", noteHint: "C4 = 60，A4 = 69。",
};
const en: typeof zh = {
  title: "Pattern editor", expand: "Expand editor", close: "Close expanded editor", match: "Match prompt", matched: "Local prompt parameters applied",
  generate: "Create rhythm", regenerate: "Regenerate", vary: "Random variation", clear: "Clear notes",
  empty: "Edit the grid or create a rhythm.", editHint: "Click to toggle. Shift-click to select only.",
  bpm: "Tempo BPM", bars: "Bars", swing: "Swing", volume: "Master volume", style: "Style", seconds: "{{value}} s",
  minimal: "Minimal", warm: "Warm", dance: "Electronic dance", ambient: "Ambient", broken: "Syncopated",
  kick: "Kick", snare: "Snare", hat: "Hi-hat", clap: "Clap", bass: "Bass", tone: "Synth",
  sine: "Sine", triangle: "Triangle", soft: "Soft harmonics", waveform: "Synth timbre",
  trackVolume: "Track volume", tuning: "Tuning MIDI", decay: "Decay (s)", mute: "Mute track", unmute: "Enable track",
  previous: "Previous bar", next: "Next bar", bar: "Bar {{value}} / {{total}}", barOption: "Bar {{value}}",
  firstHalf: "Steps 1–8", secondHalf: "Steps 9–16", grid: "Bar {{bar}}, steps {{from}}–{{to}}",
  step: "{{voice}}, bar {{bar}}, step {{step}}, velocity {{velocity}}%",
  selected: "Bar {{bar}} · step {{step}}", velocity: "Note velocity", note: "Pitch MIDI",
  preview: "Preview", stop: "Stop preview", progress: "Preview progress", playing: "Preview playing", unsupported: "Audio preview is unavailable in this environment.",
  failed: "Could not play the preview. Try again.", noteHint: "C4 = 60, A4 = 69.",
};
const ko: typeof zh = {
  title: "패턴 편집기", expand: "크게 편집", close: "확대 편집 닫기", match: "프롬프트 적용", matched: "로컬 프롬프트 설정을 적용했습니다",
  generate: "리듬 만들기", regenerate: "다시 만들기", vary: "무작위 변주", clear: "음표 지우기",
  empty: "그리드를 편집하거나 리듬을 만드세요.", editHint: "클릭하여 켜고 끕니다. Shift+클릭은 선택만 합니다.",
  bpm: "템포 BPM", bars: "마디 수", swing: "스윙", volume: "전체 음량", style: "스타일", seconds: "{{value}}초",
  minimal: "미니멀", warm: "따뜻한", dance: "전자 댄스", ambient: "앰비언트", broken: "싱코페이션",
  kick: "킥", snare: "스네어", hat: "하이햇", clap: "클랩", bass: "베이스", tone: "신시사이저",
  sine: "사인파", triangle: "삼각파", soft: "부드러운 배음", waveform: "합성 음색",
  trackVolume: "트랙 음량", tuning: "튜닝 MIDI", decay: "감쇠 (초)", mute: "트랙 음소거", unmute: "트랙 활성화",
  previous: "이전 마디", next: "다음 마디", bar: "{{value}} / {{total}}마디", barOption: "{{value}}마디",
  firstHalf: "1–8스텝", secondHalf: "9–16스텝", grid: "{{bar}}마디, {{from}}–{{to}}스텝",
  step: "{{voice}}, {{bar}}마디, {{step}}스텝, 세기 {{velocity}}%",
  selected: "{{bar}}마디 · {{step}}스텝", velocity: "음표 세기", note: "음높이 MIDI",
  preview: "미리 듣기", stop: "미리 듣기 중지", progress: "미리 듣기 진행률", playing: "미리 듣는 중", unsupported: "이 환경에서는 오디오를 미리 들을 수 없습니다.",
  failed: "미리 듣기에 실패했습니다. 다시 시도하세요.", noteHint: "C4 = 60, A4 = 69.",
};
for (const [language, copy] of Object.entries({ zh, en, ko })) {
  i18n.addResourceBundle(language, "vandPattern", copy, true, true);
}
