/**
 * Release notes shown in the release-notes center tab (ReleaseNotesPane).
 * Newest first. Keep the Chinese and English notes for each release.
 * The tab shows Korean first when a Korean translation is available.
 */

export interface ChangelogEntry {
  version: string;
  date: string;
  content: {
    en: string;
    zh: string;
    ko?: string;
  };
}

/** 版本号比较：两边都去掉可选前缀 v，忽略大小写。 */
export function sameVersion(a: string, b: string): boolean {
  return a.trim().replace(/^v/i, "").toLowerCase() === b.trim().replace(/^v/i, "").toLowerCase();
}

/** 本地版本记录里与 `version` 同名的条目；没有就是没有——不回落相邻版本，
 *  否则会把 v1.0.7 的说明挂在 v1.0.8 的标题下。 */
export function changelogEntryFor(version: string): ChangelogEntry | undefined {
  return CHANGELOG_DATA.find((entry) => sameVersion(entry.version, version));
}

export const CHANGELOG_DATA: ChangelogEntry[] = [
  {
    version: "1.6.1",
    date: "2027-01-02",
    content: {
      zh: `**V& Code v1.6.1 · 修复新建会话，改进画布选模**
- 修复普通新会话因缺少 experimentalApi 声明而无法启动的问题，保留执行清单。
- 新图片、视频节点自动匹配已授权的兼容分组。没有媒体权限时，可只读浏览模型目录或前往账户中心调整分组。
- 工具箱移至输入框底栏。用 /context 打开上下文管理，用 /tasks 打开任务中心。
- Windows 安装包和便携包未签名。macOS 仅有临时签名，未经 Apple 公证。安装前请核对 SHA-256。`,
      en: `**V& Code v1.6.1 · New chat fix and Canvas model selection**
- New chats now declare the experimentalApi capability required by the progress checklist.
- New image and video nodes select a compatible authorized group. Without media access, browse the read-only catalog or adjust groups in Account Center.
- The toolbox is now in the composer toolbar. Use /context to manage context and /tasks to open the task center.
- Windows packages are unsigned. The macOS app has an ad hoc signature only and is not notarized by Apple. Verify SHA-256 before installing.`,
      ko: `**V& Code v1.6.1 · 새 대화 오류 수정 및 캔버스 모델 선택 개선**
- 실행 목록에 필요한 experimentalApi 기능을 선언하여 새 대화가 시작되지 않던 문제를 해결했습니다.
- 새 이미지 및 동영상 노드는 권한이 있는 호환 그룹을 선택합니다. 미디어 권한이 없으면 모델 목록을 읽기 전용으로 보거나 계정 센터에서 그룹을 변경할 수 있습니다.
- 도구 상자를 입력창 하단으로 옮겼습니다. /context로 컨텍스트 관리를, /tasks로 작업 센터를 열 수 있습니다.
- Windows 패키지는 서명되지 않았습니다. macOS 앱은 임시 서명만 있으며 Apple 공증을 받지 않았습니다. 설치 전에 SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.6.0",
    date: "2026-12-27",
    content: {
      zh: `**V& Code v1.6.0 · 页面元素点选与视觉修改草稿**
- 在可信静态 HTML 预览中直接选取标题、按钮或图片。将有限的元素选择器、标签、可见文字和画面位置加入当前会话草稿，补充要求后再检查并发送。
- 页面选取期间暂停自动刷新，避免修改预览资源时丢失目标。原有位置标记和桌面、平板、手机预览保持可用。
- 预览仍运行在无桌面 IPC 权限的隔离框架中，策略阻止网络和表单请求。项目页面的可见文字视为不可信数据，只在用户手动加入并发送时传给模型。
- Windows 安装包和便携包未签名。macOS 应用未经 Apple 公证。安装前请核对 SHA-256。`,
      en: `**V& Code v1.6.0 · Select page elements for visual edits**
- Select a heading, button or image in a trusted static HTML preview. Add a bounded selector, tag, visible text and viewport position to the current draft, then review and send it with your instructions.
- Automatic reload pauses while selecting so edits do not discard the target. Existing spot markers and desktop, tablet and phone sizes remain available.
- Previews stay isolated from desktop IPC, with network and form requests blocked by policy. Visible page text is untrusted data and is sent to a model only after you add the details and send the draft.
- Windows installer and portable packages are unsigned. The macOS app is not notarized by Apple. Verify SHA-256 before installing.`,
      ko: `**V& Code v1.6.0 · 페이지 요소 선택과 시각적 수정 초안**
- 신뢰하는 정적 HTML 미리보기에서 제목, 버튼 또는 이미지를 선택하세요. 제한된 선택자, 태그, 표시 텍스트와 화면 위치를 현재 초안에 추가한 뒤 요청과 함께 검토하고 전송할 수 있습니다.
- 선택하는 동안 자동 새로 고침이 일시 중지되어 대상이 사라지지 않습니다. 기존 위치 표시와 데스크톱, 태블릿, 휴대폰 크기도 계속 사용할 수 있습니다.
- 미리보기는 데스크톱 IPC와 격리되며 네트워크 및 양식 요청은 정책으로 차단됩니다. 페이지의 표시 텍스트는 신뢰할 수 없는 데이터이며 사용자가 초안에 추가하고 전송한 뒤에만 모델로 전달됩니다.
- Windows 설치 및 휴대용 패키지는 서명되지 않았고 macOS 앱은 Apple 공증을 받지 않았습니다. 설치 전에 SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.5.0",
    date: "2026-12-27",
    content: {
      zh: `**V& Code v1.5.0 · 项目预览与费用管家**
- 在工具箱打开项目预览，选择可信的静态 HTML，切换桌面、平板与手机尺寸。标记想修改的位置，反馈可加入当前会话草稿。
- 账户中心新增费用管家，查看本次授权的用量和实扣，按账号设置日、月预算提醒。提醒不限制扣费。
- 画布与项目互传素材。画布迁移至本机 SQLite，支持保存重试和上次快照恢复。付费任务先记录再提交。
- macOS 支持加密任务审查、撤销与团队整合。清理协作工作树前检查未保留的文件和提交。
- Windows 安装包及便携包未签名，macOS 应用未经 Apple 公证。安装前请核对 SHA-256。`,
      en: `**V& Code v1.5.0 · Project preview and spending**
- Open a trusted static HTML page from the toolbox. Switch between desktop, tablet and phone sizes, mark a spot and add feedback to a draft.
- View reported charges for the current authorization. Per-account daily and monthly alerts do not stop billing.
- Move assets between Canvas and your project. Local SQLite storage supports save retries and a previous snapshot. Paid requests are recorded before submission.
- Encrypted reviews, undo and team integration now work on macOS. Cleanup checks for work that could be lost.
- Windows packages are unsigned. The macOS app is not notarized by Apple. Verify SHA-256 before installing.`,
      ko: `**V& Code v1.5.0 · 프로젝트 미리보기 및 비용 관리**
- 도구 모음에서 신뢰하는 정적 HTML 페이지를 열고 데스크톱, 태블릿, 휴대폰 크기를 전환합니다. 위치를 표시하고 초안에 의견을 추가하세요.
- 현재 인증의 실제 청구액과 사용량을 확인하세요. 계정별 일일 및 월간 예산 알림은 결제를 차단하지 않습니다.
- 캔버스와 프로젝트 간에 자료를 공유하고 로컬 SQLite에서 저장을 재시도하거나 이전 스냅샷을 복구하세요. 유료 요청은 전송 전에 기록됩니다.
- macOS에서도 암호화된 검토, 실행 취소 및 팀 통합을 사용할 수 있습니다. 작업 트리 정리 전에 손실 위험을 확인합니다.
- Windows 패키지는 서명되지 않았고 macOS 앱은 Apple 공증을 받지 않았습니다. 설치 전 SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.4.0",
    date: "2026-12-26",
    content: {
      zh: `**V& Code v1.4.0 · 从分镜到成片**
- 在时间轴拼接图片和视频，混合配音、音乐与原声，添加字幕并在本机预览和导出 MP4。最长 2 分钟，需要系统支持 H.264 和所用音轨的 AAC 编码。
- AI 分镜导演经确认后发起一次付费文字请求。逐镜头编辑提示词后创建画布，图片和视频另行确认生成。
- 在项目管理中搜索、收藏、归档和复制画布。用作品与素材库跨项目复用角色、场景和参考图。
- Windows 安装包和便携包未签名，macOS 应用未经 Apple 公证。安装前请核对 SHA-256。`,
      en: `**V& Code v1.4.0 · Storyboard to final cut**
- Sequence images and videos, mix voice, music and original audio, and add captions. Preview and export up to two minutes of MP4 locally with system H.264 and, for audio, AAC encoding.
- Confirm one billed text request for an editable AI storyboard. Images and videos require separate confirmation.
- Search, favorite, archive and duplicate projects. Reuse characters, scenes and reference media across canvases.
- Windows packages are unsigned. The macOS apps are not notarized by Apple. Check SHA-256 before installing.`,
      ko: `**V& Code v1.4.0 · 스토리보드에서 완성 영상까지**
- 화면, 음성, 음악, 자막을 편집하고 최대 2분의 MP4를 로컬에서 미리 보고 저장하세요. 시스템 H.264와 오디오용 AAC 인코더가 필요합니다.
- AI 스토리보드는 확인 후 유료 텍스트 요청을 한 번 보냅니다. 이미지와 영상 생성에는 별도 확인이 필요합니다.
- 프로젝트 검색, 즐겨찾기, 보관 및 복제를 지원합니다. 캐릭터, 장면과 참조 소재를 재사용하세요.
- Windows 패키지는 서명되지 않았으며 macOS 앱은 Apple 공증을 받지 않았습니다. 설치 전에 SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.3.0",
    date: "2026-12-26",
    content: {
      zh: `**V& Code v1.3.0 · 从分镜到配音**
- 用六种模板或一段描述在本机搭建分镜。可从视频预览截取当前画面，作为下个镜头的参考图。
- 授权「多媒体-特价」后可使用 Muse 配音与 Suno 音乐，试听并分别导出多条结果。
- 本机节拍编辑器支持试听和导出 WAV。Windows 还可使用已安装的系统语音离线配音。
- 图片和视频支持批量对比。确认清单与预估费用后依次提交，遇到失败或结果不明即停止。预算仅核对预估金额。
- Windows 文件未签名，macOS 应用未经 Apple 公证。安装前请核对 SHA-256。`,
      en: `**V& Code v1.3.0 · Storyboards and sound**
- Build a storyboard locally from a brief or one of six templates. Capture a video frame as a reference for the next shot.
- With Media Special access, use Muse speech and Suno music. Preview and export individual results.
- Edit beats and export WAV files locally. Windows also supports offline narration with installed system voices.
- Review a batch of image or video variations and their estimated costs before submitting in sequence. A failed or uncertain task stops the queue. Estimates are not a spending cap.
- Windows packages are unsigned. macOS apps are not notarized. Verify SHA-256 before installing.`,
      ko: `**V& Code v1.3.0 · 스토리보드와 사운드**
- 설명이나 템플릿 6종으로 기기에서 스토리보드를 만들고, 영상의 한 프레임을 다음 장면의 참고 이미지로 사용하세요.
- 멀티미디어 특가 그룹 승인 후 Muse 음성과 Suno 음악을 생성하고 각 결과를 미리 듣거나 저장할 수 있습니다.
- 기기에서 비트를 편집하고 WAV로 저장하세요. Windows에서는 설치된 시스템 음성으로 오프라인 내레이션도 만들 수 있습니다.
- 이미지와 동영상 작업 목록 및 예상 비용을 확인한 뒤 순차적으로 제출합니다. 작업이 실패하거나 상태가 불확실하면 중단합니다. 예산은 예상 비용 비교용입니다.
- Windows 패키지는 서명되지 않았고 macOS 앱은 공증되지 않았습니다. 설치 전 SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.2.0",
    date: "2026-12-26",
    content: {
      zh: `**V& Code v1.2.0 · 创作画布**
- 从侧栏进入 V& Canvas，连接提示词、图片和视频，在本地管理画布、素材和收藏的提示词。
- 已授权时，默认使用「多媒体-特价」。可查看图片、视频、音频和音乐模型，本版开放兼容的图片与视频生成。付费请求需要单独确认。
- 生成记录保留参数和任务状态。重开客户端后按任务编号继续查询，不自动重新生成。
- Windows 包未签名，macOS 包未经 Apple 公证。安装前请核对 SHA-256。`,
      en: `**V& Code v1.2.0 · Creative canvas**
- Connect prompts, images and videos in V& Canvas. Manage boards, assets and saved prompts locally.
- Media Special is the default when authorized. Browse four media categories and confirm each supported image or video generation before sending.
- Unfinished tasks resume by ID after restart. No automatic resubmission.
- Windows packages are unsigned. macOS packages are not notarized. Verify SHA-256 first.`,
      ko: `**V& Code v1.2.0 · 창작 캔버스**
- 프롬프트, 이미지, 동영상을 연결하고 캔버스와 자료를 로컬에 저장합니다.
- 승인된 경우 멀티미디어 특가 그룹을 기본으로 사용합니다. 이미지와 동영상 생성 전 요금을 확인하세요.
- 재시작 시 작업 ID로 조회하며 유료 요청을 자동으로 재전송하지 않습니다.
- Windows 패키지는 서명되지 않았으며 macOS 패키지는 공증되지 않았습니다. SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.1.0",
    date: "2026-12-25",
    content: {
      zh: `**V& Code v1.1.0 · 客户反馈与错误记录**
- 在「设置 → 客户反馈」私密提交问题或建议，获得反馈编号。可先预览并附上一条错误摘要。
- 客户端在本机合并重复错误，保留最近 30 天内的 100 组记录。可随时清空。
- 自动发送统计默认关闭。开启后，仅发送新增错误的类型、定位标识、版本、平台、次数和时间，不含对话、代码、路径或原始错误信息。
- Windows 包未签名，macOS 包未经 Apple 公证。请核对 SHA-256。`,
      en: `**V& Code v1.1.0 · Feedback and error history**
- Send a private report from Settings → Feedback and receive a reference number. Preview and optionally attach one error summary.
- Repeated errors are grouped locally. Keep up to 100 groups for 30 days or clear the history at any time.
- Automatic reporting is off by default. Opt in to share only new error categories, location identifiers, versions, platforms, counts and times. No chats, code, paths or raw errors are sent automatically.
- Windows downloads are unsigned. macOS downloads are not notarized. Verify SHA-256 before installing.`,
      ko: `**V& Code v1.1.0 · 피드백 및 오류 기록**
- 설정에서 비공개 피드백을 보내고 접수 번호를 확인하세요. 오류 요약 한 건을 미리 보고 첨부할 수 있습니다.
- 최근 30일간 최대 100개 그룹의 오류를 기기에 기록하며 언제든 삭제할 수 있습니다.
- 자동 전송은 기본적으로 꺼져 있습니다. 동의 후 발생한 오류의 유형, 위치 식별자, 버전, 플랫폼, 횟수 및 시간만 전송합니다.
- Windows 파일은 서명되지 않았으며 macOS 파일은 공증되지 않았습니다. SHA-256을 확인하세요.`,
    },
  },
  {
    version: "1.0.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v1.0.0 · 正式版（2026-12-24）**
- 首个正式版面向 macOS 和 Windows。使用 VAND.APP 账号连接 Codex、选择模型和计费分组，并在账户中心查看用量。
- 在本地项目中对话、查找和编辑代码，使用终端诊断、会话备份与可选的草稿恢复。
- 在「关于」访问 VAND.APP 官网、正式下载页和 GitHub 项目。在「应用版本」手动检查更新，下载对应平台的安装包并在安装前核对 SHA-256。
- 任务审查记录、补丁撤销、检查点恢复和团队改动整合可在 Windows 桌面端使用。`,
      en: `**V& Code v1.0.0 · First public release (2026-12-24)**
- The desktop app is available for macOS and Windows. Connect to Codex with your VAND.APP account, choose a model and billing group, and track usage in the account center.
- Chat in local projects, find and edit code, and use terminal diagnostics, conversation backups, and optional draft recovery.
- Open the VAND.APP website, official downloads, and the GitHub repository from About. Check for updates manually in App Version, download the installer for your platform, and verify its SHA-256 before installing.
- Task review records, patch undo, checkpoint restore, and team change integration are available on Windows desktop.`,
      ko: `**V& Code v1.0.0 · 첫 정식 릴리스 (2026-12-24)**
- macOS와 Windows를 지원합니다. VAND.APP 계정으로 Codex에 연결하고 모델과 과금 그룹을 선택하며 계정 센터에서 사용량을 확인할 수 있습니다.
- 로컬 프로젝트에서 채팅하고 코드를 검색하거나 편집할 수 있습니다. 터미널 진단, 대화 백업, 선택형 초안 복구도 제공합니다.
- 정보 화면에서 VAND.APP 공식 사이트, 공식 다운로드 페이지, GitHub 저장소를 열 수 있습니다. 앱 버전에서 업데이트를 직접 확인하고, 운영체제에 맞는 설치 파일을 내려받아 설치 전에 SHA-256을 확인하세요.
- 작업 검토 기록, 패치 되돌리기, 체크포인트 복원, 팀 변경사항 통합은 Windows 데스크톱에서 사용할 수 있습니다.`,
    },
  },
  {
    version: "0.9.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.9.0 · Windows 内测（2026-12-24）**
- 编辑器支持本地代码补全。在 /code 中跨文件查找文本和符号，从终端诊断跳到相关代码行。
- 在 MCP 面板筛选服务与检查状态。在 /roles 选择角色模板，团队成员也能追加职责说明。
- 在 /backup 预览对话，选择消息导出 Markdown 或 JSON。打开 JSON 后可把选中的文字追加到草稿。
- 按项目选择是否在本机保存草稿副本，用于意外关闭后的恢复。默认关闭，不会自动发送。`,
      en: `**V& Code v0.9.0 · Windows private preview (2026-12-24)**
- Local code completion in the editor. Find text and symbols across files with /code or jump from terminal diagnostics to source lines.
- Filter MCP services and check results. Use /roles for role templates or add a brief to a team member's assignment.
- Preview conversations with /backup and export selected messages to Markdown or JSON. Reopen JSON files to append text to a draft.
- Opt in per project to keep local draft copies for recovery after unexpected exits. Disabled by default. Nothing is sent automatically.`,
    },
  },
  {
    version: "0.8.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.8.0 · Windows 内测（2026-12-24）**
- 输入 /tools 打开工具箱。项目记忆按账号和项目保存，选用后加入草稿。
- 搜索文件并跳到指定行，在编辑器里修改代码。把截图与文本节选整理成可预览的需求。
- 从失败记录整理修复草稿，用 /test 准备复验。提交前可编辑，不会自动运行测试。
- 搜索已加载的提问，预览答复后从指定轮次分叉。保留原会话，不回滚文件。`,
      en: `**V& Code v0.8.0 · Windows private preview (2026-12-24)**
- Open the toolbox with /tools. Keep project memory per account and workspace and add it to drafts on demand.
- Jump to a file and line in the editor. Combine screenshots and text excerpts into a task brief.
- Draft a fix from a failed check and prepare verification with /test. Review before sending. Tests never run automatically from the toolbox.
- Search loaded prompts, preview a reply and branch from that turn. The original conversation and project files stay intact.`,
    },
  },
  {
    version: "0.7.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.7.0 · Windows 内测（2026-12-24）**
- 输入共同目标，可付费生成可编辑的分工草案。确认前不会启动成员任务。
- 独立任务并行执行，后续成员按依赖顺序启动，在自己的工作树接收前置改动。可追加联合测试。
- 每名成员可单独选择模型和授权分组。查看已上报的 Token 用量，支持的固定分组显示预估费用。
- 选择已完成成员，预览文本差异和冲突。确认后写入主工作区，不自动暂存、提交或推送。`,
      en: `**V& Code v0.7.0 · Windows private preview (2026-12-24)**
- Generate an editable task breakdown from a shared goal with a billable request. Review it before starting the team.
- Run independent assignments in parallel and pass upstream changes into dependent worktrees. Add a combined test task.
- Select a model and authorized billing group per member. Review reported tokens and cost estimates for supported fixed routes.
- Preview changes and conflicts from selected members. Confirm before writing text files to the main workspace. No automatic staging, commits or pushes.`,
    },
  },
  {
    version: "0.6.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.6.0 · Windows 内测（2026-12-24）**
- 在“多 Agent 协作”中安排 2 至 4 个并行任务。每个任务使用独立会话和 Git 工作树，按主会话的模型和计费分组分别计费。
- 启动前核对基准提交和任务分工。未提交内容不会复制，完成后保留各分支和目录，方便逐项审查。
- 引擎上报执行计划时，可查看各步骤进度并停止本轮运行。
- Windows 任务通知隐藏消息正文和项目路径，设置中可测试提醒。`,
      en: `**V& Code v0.6.0 · Windows private preview (2026-12-24)**
- Assign 2 to 4 parallel tasks. Each task uses a separate session and Git worktree. Each run is billed separately using the selected model and billing group.
- Review the base commit and assignments before launch. Local edits stay in the source project. Branches and worktrees remain available for review.
- Follow steps reported by the engine and stop the current run from its execution plan.
- Windows task alerts hide conversation text and project paths. Test notifications in Settings.`,
    },
  },
  {
    version: "0.5.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.5.0 · Windows 内测（2026-12-24）**
- 在任务审查中勾选多个文件，预览恢复范围。确认时重新检查，遇到冲突会列出路径并阻止整批写入。
- 检查点和审查仅覆盖可验证的文件补丁，终端命令直接写入的内容不在范围内。
- 在任务中心按项目和状态查看任务，返回原会话，停止运行中的任务或取消排队。
- 在上下文面板查看引擎报告的用量与文件引用，可手动压缩并继续原会话。`,
      en: `**V& Code v0.5.0 · Windows private preview (2026-12-24)**
- Select multiple files in Task review and preview the restore. All files are rechecked on confirmation. Conflicting paths block the entire batch.
- Checkpoints cover verified file patches. Arbitrary terminal writes are outside its scope.
- Filter tasks by project and status, return to a conversation, stop a running task or cancel a queued request.
- Inspect reported context usage and file references, start compaction and continue the conversation.`,
    },
  },
  {
    version: "0.4.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.4.0 · Windows 内测（2026-12-24）**
- 按项目查看任务历史，筛选会话。
- 按文件审查 Codex 回报的新增、修改和删除，查看对应差异。
- 保留改动时不暂存。确认后可撤销已核实的单文件改动，文件后续变化时会阻止撤销，避免覆盖。
- 审查仅覆盖可验证的文件补丁，任意终端写入不在覆盖范围内。`,
      en: `**V& Code v0.4.0 · Windows private preview (2026-12-24)**
- Browse task history by project and filter sessions.
- Review file additions, modifications, and deletions reported by Codex, with a diff for each file.
- Keep changes without staging them. Confirm before reverting a verified change to a single file. If the file has changed since verification, the revert is blocked.
- Review covers verifiable file patches only. Arbitrary terminal writes are outside its scope.`,
    },
  },
  {
    version: "0.3.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.3.0**
- 将常用模型和计费分组一起设为项目默认，新会话沿用选择，已有对话保持原样。
- 浏览器授权增加倒计时，并区分超时、浏览器和本机授权文件错误。
- 在账户中心直接调整已授权分组。重新授权前会要求确认撤销原授权。
- 点击消费柱状图查看单日消费、请求和 Token 数，复制近七天明细到表格。
- 在本机设置每日消费提醒，达到金额时显示提示。提醒不限制扣费。
- 一键复制不含账号、密钥或路径的连接诊断结果。
- “应用版本”支持手动检查及可选的启动检查，保留本机更新记录。测试版不公开下载。`,
      en: `**V& Code v0.3.0**
- Set a default model and billing group for new conversations in a project. Existing chats keep their own selections.
- See the remaining browser sign-in time and targeted troubleshooting hints.
- Change authorized groups from the account center after confirming revocation.
- Select a day to inspect charges, requests and tokens. Copy the seven-day breakdown into a spreadsheet.
- Set a local daily spend alert. Alerts do not cap charges.
- Copy diagnostic status without an account, credential or local path.
- Check for releases manually or opt into startup checks. This preview is private.`,
    },
  },
  {
    version: "0.2.0",
    date: "2026-12-24",
    content: {
      zh: `**V& Code v0.2.0**
- 按厂商、授权分组和能力搜索模型，查阅参考价格，收藏常用模型或设为项目默认。
- 会话可自动选组或指定授权分组。固定分组不可用时不会跨组计费。
- 账户中心显示近 7 天用量、余额提醒、授权分组及连接诊断。
- 主界面统一使用 V& Code 品牌。
- VAND.APP 账号入口保留在侧栏，设置中显示本机已安装版本。
- 移除上游社区、社交媒体、文档、反馈和过期版本宣传入口。`,
      en: `**V& Code v0.2.0**
- Search models, compare reference rates, save favorites and set a project default.
- Choose automatic routing or keep a conversation in one authorized group.
- View seven days of usage, credit alerts, device grants and connection diagnostics.
- The main interface now uses the V& Code brand.
- The VAND.APP account entry remains in the sidebar, and Settings shows the installed version.
- Removed upstream community, social, documentation, feedback, and outdated release-promotion links.`,
    },
  },
];
