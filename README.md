<div align="center">

# V& Code

## [**vand.app**](https://vand.app)

**[访问 VAND 主页](https://vand.app) · [下载桌面客户端](https://vand.app/download) · [GitHub Releases](https://github.com/koso-cc/vand-code/releases) · [使用与构建说明](VAND-CODE.md)**

在自己的项目里与 AI 结对编程，也可以在 V& Canvas 编排分镜、生成图片和视频、制作配音与音乐，并在时间轴剪辑导出 MP4。支持 Windows x64、Apple Silicon 和 Intel Mac。

</div>

[![V& Code 桌面工作区](docs/workbench.webp)](https://vand.app)

*Windows 版界面预览，采用本地示例项目和模拟账户。*

## 从一个项目开始

1. 从 [vand.app](https://vand.app) 登录或注册，下载适合当前系统的 V& Code。
2. 在桌面端发起浏览器授权。默认选择多分组，也可以仅授权一个可用分组。浏览器完成确认后返回客户端。
3. 选择本地项目，查看模型和会话分组，输入任务。先阅读工具请求与文件差异，再决定是否批准。模型请求通过 VAND 网关，费用按账户和所选分组结算。
4. 在账户面板查看用量，换设备时用“退出并撤销授权”。也可以从 [密钥管理](https://vand.app/keys) 撤销遗失设备的授权。

## V& Canvas 创作画布

[![V& Canvas 提示词、图片和视频节点](docs/canvas.webp)](https://vand.app/download)

*创作画布示例使用模拟账户。图中的费用估算仅供演示，请以生成时显示的计费说明与实际结算为准。*

点击侧栏的「创作画布」即可开始，无需打开代码项目。比如要做一支咖啡短片，可以按以下步骤创作。

1. 打开「模板与搭建」，写下“三个镜头，烘焙、手冲、窗边的第一杯”。客户端会按本地规则生成可编辑的节点和连线。也可以直接从六种模板里选择。
2. 在图片或视频节点打开「批量生成与对比」，比较不同提示词和模型，最多 12 项。核对列表与费用后确认，任务会依次提交。预算用于检查预估费用，最终以账单为准。
3. 在视频预览中选一帧，作为下个镜头的参考图。用 Muse 录制旁白，用 Suno 创作配乐，分条试听和导出。
4. 也可切换到「本机制作」，编辑节拍、导出 WAV。Windows 还可用本机已安装的语音离线配音。本机制作不收取模型费用。

5. 也可以用「AI 分镜导演」生成可编辑的分镜草稿。选择文字模型和计费分组，在原生弹窗确认后才会发送。用「作品与素材库」复用角色、场景和参考图，在项目管理中收藏、搜索和归档。
6. 进入「时间轴」，加入画面、配音、音乐和字幕，调整入点与时长，预览后在本机导出最长 2 分钟的 MP4。需要系统 WebCodecs 支持 H.264，含声音时还需要 AAC。

[![时间轴剪辑示例](docs/timeline.webp)](https://vand.app/download)

[![在本机搭建三镜头分镜](docs/storyboard.webp)](https://vand.app/download)

已授权时默认选择「多媒体-特价」。云端配音和音乐需要该分组授权。确认付费前可核对实际提交内容。画布、素材、生成记录和收藏保存在本机。重启后按已有任务编号恢复查询，不会自动重复提交。

[使用说明](VAND-CODE.md#v-canvas-创作画布) · [VAND 主页](https://vand.app)

## 安装与校验

> [!IMPORTANT]
> **v1.4.0 Windows 安装包及便携包均未签名，Mac 应用未经 Apple 公证。** Mac 仅有本地临时签名，没有 Apple Developer ID 签名。系统可能拦截启动。请先核对发布来源和 SHA-256，遵循设备的安全策略。

| 系统 | 发布文件 | 安装方式 |
| --- | --- | --- |
| Windows x64 | EXE 或 ZIP | 运行安装程序，或将 ZIP 完整解压后启动 `VandCode.exe` |
| Mac · Apple Silicon | arm64 DMG | 打开映像，将 V& Code 拖入“应用程序” |
| Mac · Intel | x64 DMG | 在“关于本机”中确认处理器类型，再选择 Intel 版 |

在 [发布页](https://github.com/koso-cc/vand-code/releases) 下载对应文件与 `SHA256SUMS.txt`。Windows 用 `Get-FileHash -Algorithm SHA256 文件名`，macOS 用 `shasum -a 256 文件名`。请对照完整的 64 位十六进制值。客户端不会自动执行下载的安装包。

## 能做什么

- 按会话切换已授权分组，查看用量、余额及订阅信息。
- 在项目中检索文件与符号，引用上下文，查看代码差异，使用终端诊断与 MCP 工具。
- 将任务拆解为计划，恢复草稿，导出会话。Windows 还支持加密的变更审查记录、逐项撤销和团队工作树合并。
- Windows 通过 DPAPI、macOS 通过钥匙串保存设备授权。项目和聊天记录包含工作内容，请妥善保管本地数据目录。提交任务前确认选中的上下文允许发送给模型服务。

<details>
<summary>查看 Windows 任务审查预览</summary>

![任务审查中的代码差异与撤销操作，示例数据](docs/review.webp)

</details>

## 客户反馈与错误记录

在 **设置 → 客户反馈** 选择问题、建议或其他反馈。描述你当时的操作、预期结果和实际结果。可以先查看一条错误摘要，再决定是否随反馈附上。提交成功会显示编号。内容和提交账户仅供 VAND 管理员处理，反馈不会发布到 GitHub。请勿填写密钥、密码、对话、项目代码或其他敏感信息。

客户端默认只在本机保存错误摘要。按版本、系统、来源、类型和定位信息合并，记录次数及首次、最近一次时间。保留最近 30 天内出现的最多 100 组，可随时清空。能记录界面异常、部分启动与引擎错误，以及下次启动时发现的原生异常标记。断电、进程被强制结束等情况可能没有记录。

**自动上传默认关闭。** 在已登录的设备上主动开启后，仅发送此后登录期间新增的脱敏统计。上传字段限于上述摘要和防止重复计数的随机编号，使用现有设备授权验证。自动统计不含反馈正文、原始报错、调用栈、文件路径、代码、对话和密钥。管理员按问题查看汇总，自动统计不展示用户身份。断网后会重试，待发送队列最多 40 条。关闭上传或清空记录会丢弃待发送统计，已经发出的内容无法通过本地清空撤回。手动发送一次反馈不会开启自动上传。

## 开发与许可

详见 [本地构建](VAND-CODE.md#从源码构建) 和 [macOS 构建流程](.github/workflows/macos.yml)。仓库提供桌面端源码，不包含 VAND 的后端部署或账户数据。

项目基于 [CC GUI v1.3.1](https://github.com/zhukunpenglinyutong/desktop-cc-gui/tree/00dcbe0a827f4cb7395bd91e2b1f966366c70871)，遵循 [MIT 许可](LICENSE)。配套的 [Codex CLI](https://github.com/openai/codex) 使用 [Apache-2.0](src-tauri/licenses/Codex-LICENSE.txt)。请保留 [声明](src-tauri/licenses/Codex-NOTICE.txt) 与 [第三方许可](THIRD_PARTY_NOTICES.md)。V& Code 由 VAND 独立维护，与上游项目无官方隶属关系。

**[vand.app](https://vand.app) · [客户端下载](https://vand.app/download)**
