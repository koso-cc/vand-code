import i18n from "@/lib/i18n";

const en = {
  templates:"Templates", batchOpen:"Batch & compare", device:"On device", cloud:"VAND cloud",
  offlineHelp:"Local rendering is free. Only this device processes your input.",
  voice:"Voice", format:"File format", rate:"Speech rate", defaultVoice:"System voice",
  spoken:"Script", spokenHint:"Paste the words to read aloud", musicBrief:"Music brief",
  musicHint:"Describe tempo, mood and instruments", beatName:"Beat editor", trackMode:"Track mode",
  instrumental:"Instrumental", standard:"Allow vocals", audioLength:"Your combined text is too long.",
  emptyPattern:"Create a pattern or enable at least one audible step.",
  renderWav:"Render WAV locally", speechError:"Cannot use this system voice. Check installed voices.",
  audioPrivacy:"Send the text and options above for one paid task. Multiple tracks may be returned. Check the final charge on your Vand bill.",
  motion:"Camera movement", motionAdd:"Append to prompt…", push:"Slow push in", pull:"Gently pull back",
  orbit:"Circle the subject", track:"Track the subject from the side", still:"Lock the camera",
  firstFrame:"Start",lastFrame:"End",saveFrame:"Save frame",nextShot:"Use this frame for the next shot",
  importHint:"Import images, MP4, WAV or MP3. Open a video to extract a frame.",
  emptyCanvas:"Add a node or choose a template to start.",
};
const zh:typeof en = {
  templates:"模板与搭建", batchOpen:"批量生成与对比", device:"本机制作", cloud:"VAND 云端",
  offlineHelp:"本机免费制作，文字和音频保存在这台设备上。",
  voice:"音色", format:"音频格式", rate:"语速", defaultVoice:"系统默认",
  spoken:"朗读文本", spokenHint:"输入要朗读的内容", musicBrief:"音乐描述", musicHint:"描述节奏、氛围和乐器",
  beatName:"节拍编辑器", trackMode:"创作模式", instrumental:"纯音乐", standard:"允许人声",
  audioLength:"合并后的文字超过长度限制。", emptyPattern:"请生成节拍，或在已启用的音轨上点亮节拍。",
  renderWav:"在本机生成 WAV", speechError:"无法使用系统音色，请检查已安装的语音包。",
  audioPrivacy:"确认后将发送以上文字与参数，提交一次付费任务。音乐任务可能返回多首作品，实际费用以 Vand 账单为准。",
  motion:"运镜提示", motionAdd:"添加到提示词…", push:"镜头缓慢向前推进", pull:"镜头平稳向后拉远",
  orbit:"镜头环绕主体运动", track:"从侧面跟随主体移动", still:"固定机位，保持构图稳定",
  firstFrame:"定位首帧",lastFrame:"定位尾帧",saveFrame:"保存当前帧",nextShot:"用当前帧续拍",
  importHint:"支持图片、MP4 视频和 WAV、MP3 音频。打开视频预览可截取画面。",
  emptyCanvas:"从工具栏添加节点，或选择模板开始。",
};
const ko:typeof en = {
  templates:"템플릿",batchOpen:"일괄 생성 및 비교",device:"기기에서",cloud:"VAND 클라우드",
  offlineHelp:"입력은 이 기기에서만 처리되며 무료입니다.",voice:"목소리",format:"파일 형식",rate:"말하기 속도",
  defaultVoice:"시스템 음성",spoken:"대본",spokenHint:"읽을 내용을 입력하세요",musicBrief:"음악 설명",
  musicHint:"리듬, 분위기와 악기를 설명하세요",beatName:"비트 편집기",trackMode:"모드",instrumental:"연주곡",
  standard:"보컬 허용",audioLength:"텍스트가 너무 깁니다.",emptyPattern:"패턴을 만들거나 소리가 나는 스텝을 켜세요.",
  renderWav:"로컬 WAV 만들기",speechError:"시스템 목소리를 사용할 수 없습니다. 음성 팩을 확인하세요.",
  audioPrivacy:"위의 텍스트와 설정으로 유료 작업 하나를 요청합니다. 음악은 여러 곡이 반환될 수 있습니다. 최종 금액은 Vand 청구 내역을 확인하세요.",
  motion:"카메라 움직임",motionAdd:"프롬프트에 추가…",push:"천천히 다가가기",pull:"부드럽게 멀어지기",
  orbit:"피사체 주위를 돌기",track:"옆에서 따라가기",still:"카메라 고정",
  firstFrame:"첫 프레임",lastFrame:"끝 프레임",saveFrame:"프레임 저장",nextShot:"다음 장면에 사용",
  importHint:"이미지, MP4, WAV, MP3를 가져오세요. 영상에서 프레임을 캡처할 수 있습니다.",
  emptyCanvas:"노드를 추가하거나 템플릿을 선택하세요.",
};
for(const [locale,copy] of Object.entries({zh,en,ko})) i18n.addResourceBundle(locale,"vandCanvas",copy,true,true);
