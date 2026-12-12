# StoneMark D11 Windows 验证记录

## 实现范围

MCP 提供九个工具，覆盖项目契约、工作区上下文、已发布问题与批次、领取、证据、流程、修复回报和结束尝试。进程绑定工作区，批次发布时冻结问题与关联流程，逻辑证据 ID 对应该批次最终保存的遮盖截图。

已有反馈批次提供「原对话继续」入口，可读取同一批次指令、生成 Codex、Claude Code 和 DSH 配置、复制文本和诊断本机服务。打开和复制交接内容保持批次与领取状态。

## Windows 实测

固定试包位于 `.artifacts/d11/verified-ui-fix2/StoneMark-win32-x64`。最终报告记录 46 项通过，其中一项是 Codex 使用本机 Node 的辅助诊断。其余 45 项覆盖正式分发入口、业务状态、界面和三个宿主的产品配置接入。[最终报告](../.artifacts/d11/run-1794944927305-8076-8d0fb9f4/verification.json)

| 验证范围 | 实际结果 |
| --- | --- |
| 工具与参数 | 正式 `StoneMark.exe` Node 模式完成 MCP stdio 握手，发现九个工具，公布完整修复回报参数。标准输出保持 JSON 协议。 |
| 发布范围 | 两个工作区身份独立，选中两项发布后第三草稿保持私有。批次外证据和未发布流程读取被拒绝。 |
| 图片与流程 | 逻辑证据返回最终遮盖 PNG，附件字节与摘要匹配，发布流程快照可分页读取。 |
| 领取与回报 | 并发同请求领取复用尝试。重复结束与已接受回报重试幂等，跨批次结束和新的迟到回报被拒绝。 |
| 修订身份 | R1 原证据经人工重新定位到 R2，实际从 R2 领取后修改出 R3，各修订身份与文件哈希对应。 |
| 状态与恢复 | 修改、无需修改、待重新定位和阻塞回报可读。服务与 MCP 重启保留修复和确认定位。缺失服务返回有界中文错误。 |
| 交接界面 | 工具栏和已有批次均可进入交接。三宿主配置与指令复制后的剪贴板摘要匹配。诊断列出九个工具，关键按钮可用键盘到达。 |
| 正常退出 | 桌面通过正常窗口关闭入口退出。 |

### 真实宿主接入

| 宿主 | 验证方式与结果 |
| --- | --- |
| Codex | 真实 app-server 读取界面生成的 TOML，在隔离 `CODEX_HOME` 中使用配置指定的 `StoneMark.exe` 和环境变量，发现九个工具。 |
| Claude Code | 隔离配置启动真实 CLI，在初始化事件中发现九个工具。该轮 `apiKeySource` 为 `none`，随后返回未登录结果。 |
| DSH | 真实 SDK 完成初始化、九工具发现和关闭，退出码为 0。 |

上述宿主检查覆盖本地接入。在线模型修改样例项目的整段实测仍待完成，当前修复回报验收由真实 MCP 客户端驱动。

## 2026-11-20 DSH 本地插件

「AI接入 → MCP配置」选择 DSH 后，可以把当前工作区的连接导出为本地组合包。目录内包含 `package.json` 和 `cordis.patch.yml`。DSH 安装后以官方 MCP 客户端通过 stdio 启动 StoneMark 的 MCP 入口。插件配置绑定当前工作区和本机 StoneMark 安装路径，既有批次指令可在 DSH 对话中继续使用。[使用说明](E:/ai-tool/StoneMark/docs/StoneMark-使用说明.md:55) · [组合包格式](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/bundle/README.zh.md)

`npm.cmd run typecheck`、桌面脚本语法检查和 11 项 D11 定向回归均通过。定向回归包含旧宿主配置、中文路径、按工作区绑定和导出期间切换界面的处理。Windows x64 解包构建完成。[解包目录](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/package-unpacked-r2/StoneMark-win32-x64)

Windows 全量回归启用命名管道用例，共 366 项，360 项通过、0 项失败、6 项跳过。D14 备份回归核对未领取批次时产生的失败状态、原退出码与原确认信息，导入后逐字段一致，定向 8 项通过。[全量日志](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/full-regression/npm-test-final.log) · [备份回归](E:/ai-tool/StoneMark/tests/workspace-d14-archive.test.ts:537)

使用 DSH 0.2.2-rc.1 官方 CLI 在独立 `sdk` 配置安装本地组合包成功。按安装后的配置启动随包 StoneMark MCP，通过 stdio 握手、发现九项工具，并调用 `project_get_contract` 和 `project_get_context`。返回的工作区与本轮独立服务登记的合成项目一致。[安装报告](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/e2e/logs/dsh-plugin-install-result-rerun.json) · [实际工具调用](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/e2e/logs/dsh-mcp-stdio-probe.json)

保持 SDK 输入流打开后，官方 DSH SDK 的执行器也成功调用已安装的 `project_get_context`。独立 StoneMark 服务和 DSH 返回的工作区 ID 一致，SDK 正常关闭。[SDK 工具执行记录](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/isolated-plugin-test/bound-context-25988-a0140305/dsh-sdk-gate-recheck.json)

在另一独立项目中，已安装插件通过官方 SDK 领取一项批次并读取冻结截图。验收脚本只将合成页面的「核验订单」改为「已核验订单」。StoneMark 从 R4 生成 R5，SDK 提交实际文件哈希并结束尝试。服务回读和 SQLite 只读复核均确认该尝试已结束，修复回报和历史关联同一尝试及 R5，问题进入「待复验」。本轮本地验收使用脚本驱动 SDK。[批次验收记录](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/e2e/logs/dsh-sdk-batch-runner-attempt9.json) · [存储复核](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/e2e/logs/dsh-sdk-result-sqlite.json)

早期验收中，Windows 桌面的渲染调试端口返回 `ECONNREFUSED`，当时使用 R2 编译后的包生成器验证安装与连接。早期真实账号隔离启动也因读取限制而停在 DSH 依赖检查。[桌面启动诊断](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/e2e/startup-diagnostic/startup-diagnostic.json) · [早期账号前置](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/auth-preflight/result-final.json)

同日补测使用 R2 的正常桌面窗口，保留 Windows 系统目录定位，通过应用的资料目录和服务参数隔离验收数据。在已打开的合成工作区选择 DSH，点击「导出 DSH 插件」，打开 Windows 原生文件夹选择器并选中含中文和空格的目录。界面显示导出成功。只读检查确认插件清单、stdio 入口和当前工作区、命名管道、服务数据目录匹配。[桌面补测记录](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/live-ui-20261120/verification.json) · [实际导出的插件清单](<E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/live-ui-20261120/export/DSH 插件包 输出/StoneMark-DSH-dc0e9d4a/package.json>)

真实账号补测通过。DSH 0.2.2-rc.1 使用官方命令安装插件后，以现有 DeepSeek 账号和 `deepseek-flash` 在临时 SDK 会话运行一条合成任务。模型调用 StoneMark 插件领取批次、读取截图证据、通过仅限指定合成页面的工具修改按钮，随后提交实际文件哈希并结束尝试。SQLite 只读复核确认 StoneMark 生成 R2，问题进入「待复验」，回报、修订和实际文件的哈希一致，文件只改动按钮文案。隔离配置停用会尝试写入凭据的浏览器连接模块及无需持久化的会话存储，原登录文件的大小和修改时间复核通过。[在线运行记录](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/live-online-20261120/dsh-live-report.json) · [持久化复核](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/live-online-20261120/stonemark-fixture/post-online/verification.json)

本轮独立服务预检通过命名管道状态查询及本机回环请求。一次 DSH CLI 预检误用 PowerShell 的 `$HOME`，在用户主目录创建了两级空目录。DSH 在调用包管理器前拒绝安装。已将两级空目录可逆移出，原误建路径已不存在，凭据和真实 DSH 桌面目录的元数据一致。[服务预检](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/preflight/preflight-report.json) · [目录恢复](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/isolation-recovery.json)

另一条无模型探针在进程内启动 SDK 时沿用默认 DSH 资料目录，生成四个默认模板。已核对模板范围并可逆移出，原误建路径已不存在，原账户文件和桌面配置目录元数据一致。后续探针使用独立子进程，在启动前核对实际资料路径。[SDK 目录恢复](E:/ai-tool/StoneMark/.artifacts/d16/dsh-plugin-20261120/sdk-isolation-recovery.json)

## 命令与回归

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | D11 最终试包冻结时通过。 |
| `npm.cmd test` | 102 项，100 项通过、0 项失败、2 项跳过，退出码为 0。 |
| `npm.cmd run package:win` | Windows 分发试包构建通过。 |
| `node --import tsx --test tests/handoff-ui.test.ts` | 后续两个静态界面修复的最终回归为 5 项通过。 |
| `node --check src/desktop/renderer.js` 与 `node --check src/desktop/feedback-panel.js` | 两个界面修复文件通过语法检查。 |
| `node --import tsx scripts/verify-d11-windows.ts` | 使用固定修复包完成最终 46 项检查。 |

[全量回归日志](../.artifacts/d11/full-test-run-final.log)保存构建与测试结果。两个静态界面修复分别补齐工作区上下文 `kind` 和关闭反馈面板的成功返回值，并在真实分发包中复验。

## 产物指纹

最终修复包保留 D11 编译产物，仅更新上述两个静态界面文件。包清单记录父包、应用文件指纹及源指纹恢复依据。[固定包清单](../.artifacts/d11/verified-ui-fix2/package-manifest.json)

最终清单 SHA-256 为 `52c2246fe5a3281611203ab05bd6154ecea9eeb2407ebd20a08fd3c994a75e26`。

## 主要文件

| 范围 | 文件 |
| --- | --- |
| 契约与存储 | `src/contracts/review-handoff.ts`、`review-drafts.ts`、`index.ts`，`src/workspace-service/database.ts`、`main.ts`、`client.ts` |
| MCP 与桌面接入 | `src/mcp-cli/main.ts`，`src/desktop/handoff-runtime.ts`、`main.ts` |
| 交接界面 | `src/desktop/handoff-panel.js`、`feedback-panel.js`、`renderer.js`、`preload.cjs`、`shell.html` |
| DSH 本地插件 | `src/desktop/handoff-runtime.ts`、`main.ts`、`preload.cjs`、`handoff-panel.js`、`shell.html`，以及对应 MCP、交接界面和 D14 备份回归用例 |
| 验证与打包 | `tests/workspace-d11.test.ts`、`mcp-cli.test.ts`、`mcp-handoff.test.ts`、`handoff-ui.test.ts`，`scripts/verify-d11-windows.ts`、`package-win.mjs` |

macOS 实机接入与分发验收尚未执行。
