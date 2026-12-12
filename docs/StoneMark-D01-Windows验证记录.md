# StoneMark D01 Windows 验证记录

2026 年 11 月 17 日在 Windows x64 上执行。开发依据为[开发计划的 D01 开工任务单](StoneMark-完整产品开发计划.md#d01-开工任务单)和[方案 A 架构设计](StoneMark-方案A详细软件架构设计.md)。

| 项目 | 实测环境 |
| --- | --- |
| 操作系统 | Windows x64，系统内部版本 `10.0.26200.0` |
| 开发工具 | Node.js `22.12.0`、npm `11.12.1`、TypeScript `5.9.3` |
| 桌面运行时 | Electron `45.3.3`、Chromium `156.0.8078.100` |
| 浏览器 | 系统默认 Edge `157`，静态搬迁样例另用 Chrome `157.0.8103.79` |

## 开发启动

在 Windows PowerShell 中安装锁定依赖，下载 Electron 对应平台的二进制，再编译桌面、服务、MCP CLI 和 Windows 命名管道适配器。

```powershell
Set-Location 'E:\ai-tool\StoneMark'
npm.cmd ci --registry=https://registry.npmjs.org/ --cache .artifacts/d01/npm-cache
node .\node_modules\electron\install.js
npm.cmd run build
```

在一个终端执行 `npm.cmd run service`，看到工作区服务启动后，在另一个终端执行 `npm.cmd start`。桌面默认打开 R18 的审核失败场景。选择 R17 或 R18 后点「重新演示」。在订单列表进入详情，点「审核订单」，输入审核说明后提交。

宿主的 MCP stdio 配置使用 Node.js 可执行文件作为 `command`，将 `E:/ai-tool/StoneMark/dist/mcp-cli/main.js` 的绝对路径作为唯一参数。先启动工作区服务。D01 开放 `project_get_contract` 和 `project_get_context` 两个只读工具。

执行 `npm.cmd run package:win` 后，Windows x64 解包目录位于 `.artifacts/d01/package/StoneMark-win32-x64`，包含 `StoneMark.exe`、`StoneMark-Service.cmd` 和 `StoneMark-MCP.cmd`。按服务、桌面、MCP 客户端的顺序启动。工作区服务与桌面从包内读取订单样例。

## 工程与订单样例

| 验证命令 | 实际结果 |
| --- | --- |
| `npm.cmd ci --prefix .artifacts/d01/final/dependency-check --registry=https://registry.npmjs.org/ --cache .artifacts/d01/npm-cache --no-audit --no-fund` | 退出码 0，在空依赖目录安装 24 个包。 |
| `npm.cmd run typecheck` | 退出码 0，覆盖共享契约、桌面、服务、MCP CLI 和验证代码。 |
| `npm.cmd run build` | 退出码 0，生成 TypeScript 入口及 Windows 命名管道适配器。 |
| `npm.cmd test` | 同一套测试在获准的本机环境退出码 0，12 项通过。覆盖契约、真实 MCP stdio、同用户命名管道及其访问控制列表、回环预览。 |
| `npm.cmd run package:win` | 退出码 0，生成 Windows x64 解包试包。 |
| `npm.cmd run verify:d01:windows` | 退出码 0，8 项通过。独立服务、真实 MCP CLI 与从独立工作目录启动的开发版和试包均可连通，工作区及实例身份一致。回放、截图及系统浏览器入口通过。 |
| `node scripts/verify-order-sample.mjs` | 退出码 0，7 项通过。Chrome 通过普通静态 HTTP 打开含中文和空格的搬迁副本，验证两个固定修订、跨模块场景和异常分支。 |

[最终工程验证 JSON](../.artifacts/d01/final/final-verification.json)

另从系统临时目录用包内 `StoneMark.exe` 的 Node 模式分别启动服务和 MCP CLI。MCP 初始化和 `project_get_context` 成功，返回 `ws-orders-demo`、`R18`，实例号与当次包内服务的启动输出匹配。[包内独立入口实测](../.artifacts/d01/final/package-entry-verification.json)

命名管道测试用同一 Windows 账户建立连接，并读取实际访问控制列表，确认当前用户获准访问、网络登录身份被拒绝。未使用第二个 Windows 用户账户实连。受限执行环境中回环 HTTP 和命名管道分别返回 `EACCES`、`EPERM`，该环境通过 10 项，Windows 集成在获准的本机环境复测通过。[Microsoft 命名管道权限](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)

开发版和试包中的 R17 均复现提交失败时关闭弹窗并清空输入。R18 保持弹窗和已填写的审核说明，显示「库存服务暂不可用」。独立回放结束后，主画布仍保有原弹窗和输入。截图保存主画布现场，失败提示和回放检查点另见综合记录。系统默认 Edge 实际请求了同一场景的临时演示入口。[Windows 验收 JSON](../.artifacts/d01/windows-verification.json)

订单样例位于 [`samples/orders-r17`](../samples/orders-r17/) 和 [`samples/orders-r18`](../samples/orders-r18/)。R18 的 `orders.detail` 路径移至 `modules/orders/review/detail.html`，并提供已登记的归档订单页和只存在磁盘上的待登记页。搬迁验收覆盖成功和失败场景、场景参数与业务 URL 参数和片段、旧目标的唯一匹配与歧义，以及未知场景、缺失数据和默认数据。[静态搬迁验收 JSON](../.artifacts/d01/order-sample/verification.json)

[`samples/contracts`](../samples/contracts/) 的模拟记录覆盖工作区不匹配、保存中、单次有效领取、原证据和重定位分别保存、实际领取修订、同幂等请求重放、迟到新回报、匹配修订、继续处理，以及 R19 出现后 R18 演示基线仍指向原修订。问题状态的持久化和事务在 D02、D08 交付。

## 真实宿主实测

| 宿主 | MCP 接入 | 启动 | 续接 | 停止 |
| --- | --- | --- | --- | --- |
| Codex CLI `0.169.0-alpha.11.1` | 通过。`mcpServerStatus/list` 列出 StoneMark 的两个工具。 | `app-server --stdio` 初始化和只读 `thread/start` 通过。 | 失败。空测试对话调用 `thread/resume` 返回无 rollout。 | 活动轮次取消未实测。 |
| Claude Code `2.1.326` | 通过。初始化流显示 `stonemark` 已连接并列出两个工具。 | 进程启动通过。执行测试任务退出码 1，隔离配置未登录。 | 未实测。 | 活动任务取消未实测。 |
| DeepSeek Harness `0.2.2-rc.1` | 通过。真实 SDK profile 通过 MCP `tools/list` 取得两个工具名称。 | 官方 Node.js `24.22.3` 下启动 SDK profile，`initialize` 通过。 | 未实测。隔离运行未创建持久模型会话。 | SDK `shutdown` 响应成功，进程退出码 0。活动任务取消未实测。 |

宿主使用隔离的本地配置。以上 MCP 通过表示宿主已发现工具。实际 `tools/call` 由 Windows 综合验收驱动验证，三种宿主的在线模型工具调用留待有认证的环境。复跑入口为 `node scripts/verify-d01-codex-claude.mjs` 和 `node scripts/verify-d01-dsh.mjs`。需先按脚本路径准备对应版本的宿主运行时。[Codex 与 Claude Code 实测](../.artifacts/d01/hosts/verification.json) · [DeepSeek Harness 实测](../.artifacts/d01/hosts/dsh-verification.json)

Windows D02 可使用本轮的命名管道与共享契约。macOS 的启动、预览和宿主接入仍待在该平台用同一订单样例实测。完整的 MCP 评审交接和三个宿主的一键任务适配分别由 D11、D12 验收。
