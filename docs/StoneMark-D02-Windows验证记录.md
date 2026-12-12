# StoneMark D02 Windows 验证记录

2026 年 11 月 17 日在 Windows x64 上执行。D02 覆盖独立工作区服务、本机通信授权、SQLite 持久化和证据对象恢复。跨平台验收按开发计划分别记录。[完整开发计划](StoneMark-完整产品开发计划.md#2-工作包依赖及验收) · [方案 A 架构设计](StoneMark-方案A详细软件架构设计.md)

| 项目 | 实测环境 |
| --- | --- |
| 操作系统 | Windows x64，系统内部版本 `10.0.26200.0` |
| 开发工具 | Node.js `22.12.0`、npm `11.12.1`、TypeScript `5.9.3` |
| 桌面和包内服务 | Electron `45.3.3`、Chromium `156.0.8078.100`、内置 Node.js `24.22.3` |

## 启动工作区

在一个 PowerShell 终端构建并启动服务。示例中的绝对路径应指向包含有效 `stonemark.project.json` 的工作目录。可重复传入 `--workspace` 授权多个目录。

```powershell
Set-Location 'E:\ai-tool\StoneMark'
npm.cmd run build
npm.cmd run service -- --workspace 'E:\项目\订单 原型'
```

把服务输出的 `ws-…` 工作区标识设为 `STONEMARK_WORKSPACE_ID`，再在另一个终端启动桌面。MCP 宿主向 CLI 传递同一环境变量，命令使用 Node.js 可执行文件，参数为 `E:/ai-tool/StoneMark/dist/mcp-cli/main.js`。桌面状态栏和 `project_get_context` 都显示该工作区的存储状态。启动客户端前可用当前用户默认通信端点，无需手动配置 `STONEMARK_PIPE`。

```powershell
Set-Location 'E:\ai-tool\StoneMark'
$env:STONEMARK_WORKSPACE_ID = 'ws-替换为服务输出的标识'
npm.cmd start
```

不指定工作区标识时，客户端打开内置订单演示。真实工作区的评审数据位于该目录的 `.stonemark`，内置演示使用应用数据目录。Windows 默认登记表位于 `%LOCALAPPDATA%\StoneMark\workspaces.json`。服务重启可读取同一登记表并恢复已授权的工作区。

从解包目录使用 `StoneMark-Service.cmd` 启动服务，首次授权时可以传相同的 `--workspace` 参数。随后启动 `StoneMark.exe`，MCP 可使用包内 `StoneMark-MCP.cmd` 作为 stdio 入口。试包位于 [Windows x64 解包目录](../.artifacts/d02/package/StoneMark-win32-x64/)。

## 持久化与授权行为

| 项目 | 实现 |
| --- | --- |
| 工作区授权 | 按显式授权目录分配独立标识。相同项目清单的不同目录各自保存数据。服务检查真实目录和其身份，拒绝未知工作区及替换后的目录。 |
| 本机通信 | Windows 命名管道授权当前用户 SID 并拒绝网络登录身份。macOS 分支使用当前用户拥有的私有目录、Unix 域套接字和端点实例租约。 |
| 事务 | 工作区的 `reviews.sqlite3` 保存证据引用、批次和处理尝试。SQLite 事务和唯一索引保证每个工作区只有一个有效尝试，已受理的同一领取请求返回原结果。 |
| 证据对象 | 内容按 SHA-256 去重。服务先写入 `staging` 并读回校验，再原子发布到 `objects` 并登记数据库引用。启动时清理本服务遗留的暂存对象，报告缺失、损坏和孤立对象。 |

系统 Node.js 与包内 Electron 对同一目录返回了不同的 `stat.dev`。Windows 授权登记改用原生文件句柄的卷序列号和 128 位目录文件 ID，开发服务和包内服务使用同一身份格式。[Windows 文件 ID](https://learn.microsoft.com/windows/win32/api/winbase/ns-winbase-file_id_info)

旧格式的 Windows 登记可通过显式传入原目录升级。服务核对目录、项目标识和旧目录文件编号，并保留匹配记录的原工作区标识和数据。

## 验收命令与证据

打包前，在当前 PowerShell 进程中设置 `$env:STONEMARK_PACKAGE_ROOT = Join-Path (Get-Location) '.artifacts/d02/package'`，得到独立的 D02 试包目录。

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出码 0。 |
| `npm.cmd run build` | 退出码 0。已生成 Electron、服务和 MCP CLI 入口及 Windows 原生辅助程序。 |
| `npm.cmd test` | 退出码 0，24 项通过、2 项跳过。覆盖 SQLite 事务、对象去重和恢复、实际命名管道与访问控制、工作区授权与替换、跨进程领取和重试，以及既有预览和 MCP。 |
| `npm.cmd run package:win` | 退出码 0。生成 Windows x64 解包试包。 |
| `npm.cmd run verify:d02:windows` | 退出码 0，8 项通过。开发版和解包版连接同一服务，回归检查了主画布截图、R17/R18 回放和系统浏览器入口。 |
| `node --experimental-sqlite --import tsx scripts/verify-d02-consumers.ts` | 退出码 0，10 项通过。系统 Node 在中文与空格路径的订单副本上保存 1,048,713 字节证据，核对原始字节与 SHA-256。停止原服务后，试包的 `StoneMark-Service.cmd` 读取原登记与证据。Electron 和 MCP 看到同一新实例及原工作区，保存序号与证据数量均为 1。MCP 拒绝未知工作区。 |

[Windows 工程与桌面回归 JSON](../.artifacts/d02/windows-verification.json) · [持久化与桌面、MCP 联合验收 JSON](../.artifacts/d02/consumers-verification.json)

## 修改文件

- 工作区服务和共享契约 `src/workspace-service/main.ts`、`client.ts`、`database.ts`、`objects.ts`、`transport.ts`、`pipe-helper.cs`，以及 `src/contracts/workspace-service.ts`。
- 桌面 `src/desktop/main.ts`、`src/desktop/renderer.js`。
- 工程与验收 `package.json`、`scripts/build-windows-pipe.mjs`、`scripts/package-win.mjs`、`scripts/verify.ts`、`scripts/verify-d02-consumers.ts`、`scripts/verify-d01-codex-claude.mjs`、`scripts/verify-d01-dsh.mjs`。
- 测试 `tests/workspace-d02.test.ts`、`workspace-database.test.ts`、`workspace-objects.test.ts`、`workspace-transport.test.ts`、`workspace-service.test.ts`、`mcp-cli.test.ts`。

## 验收边界

Windows 使用同一账户建立真实连接，测试读取实际管道 ACL，并核验当前用户许可及网络 SID 拒绝规则。第二个 Windows 账户实连和 macOS 实机验收仍待执行。全量测试按运行平台跳过 Unix 套接字用例，因 Windows 权限限制跳过文件软链接用例。目录联接防护已通过。[Windows 命名管道访问权限](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)

Windows 路线通过后可进入 D03 项目登记与目录索引。工作区的固定修订、完整批次状态和 MCP 评审操作分别按 D04、D08、D11 验收。[工作包和阶段依赖](StoneMark-完整产品开发计划.md#2-工作包依赖及验收)
