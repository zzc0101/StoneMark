# StoneMark D04 Windows 验证记录

D04 在已登记工作区内发现源文件内容变化，冻结项目清单、页面、静态资源和场景数据。SQLite 记录修订关系、文件对象和演示基线，文件原字节使用 D02 的对象存储。数据保存在工作区的 `.stonemark`，随工作区重定位。[开发计划](StoneMark-完整产品开发计划.md#2-工作包依赖及验收) · [修订与预览架构](StoneMark-方案A详细软件架构设计.md#3-修订与预览)

目录监听在连续保存后等待约 400 毫秒再扫描，空闲时约每 5 秒重扫一次以补齐遗漏。服务核对两轮文件清单与内容后才提交新修订。读取失败或保存期间仍可打开上一可用修订。首次成功发布的修订保留为演示基线。每次打开预览会明确选择一个修订，后续页面、样式、脚本和场景数据均从该修订的文件对象读取。[Node.js 文件观察文档](https://nodejs.org/download/release/v22.12.0/docs/api/fs.html#fswatchfilename-options-listener)

## 操作

在 Windows 试包目录先启动 `StoneMark-Service.cmd`，再打开 `StoneMark.exe`。使用「打开目录」打开项目，或从「已登记工作区」选择。初次扫描完成后，在工具栏的「修订」和「场景」控件选择版本与场景，点击「重新演示」。编辑器保存文件生成新修订后，当前预览继续固定在先前打开的修订，可以从原页面操作并跨页跳转。要预览新版，选择新修订后再次点击「重新演示」。

项目面板的「查看修订变更」按父修订列出新增、修改和删除的文件。修订列表标记当前最新修订和演示基线。需要在系统浏览器查看时，可从相同的修订与场景创建独立预览。

普通 HTML 目录的页面与静态资源可直接参与扫描。场景 JSON 随场景声明冻结，其他供页面加载的 JSON 通过清单中的 `resourceRoots` 声明后纳入修订。

开发版继续从仓库分别执行 `npm.cmd run service` 和 `npm.cmd start`。源文件变化后可查看最新修订和已有修订。工作区目录失效时，先按 D03 的步骤恢复目录绑定。[D03 工作区操作](StoneMark-D03-Windows验证记录.md#启动与操作)

## 文件变更

| 范围 | 文件与作用 |
| --- | --- |
| 修订契约 | [revisions.ts](../src/contracts/revisions.ts) 定义修订和文件差异，[workspace-service.ts](../src/contracts/workspace-service.ts) 定义工作区服务请求与返回值。 |
| 工作区服务 | [revision-monitor.ts](../src/workspace-service/revision-monitor.ts) 监听与补扫公开资源，[database.ts](../src/workspace-service/database.ts) 迁移数据表并事务化发布，[main.ts](../src/workspace-service/main.ts) 和 [client.ts](../src/workspace-service/client.ts) 接入历史、基线、变更清单和预览会话。 |
| 桌面与预览 | [preview-server.ts](../src/desktop/preview-server.ts) 提供只读快照文件，[main.ts](../src/desktop/main.ts)、[preload.cjs](../src/desktop/preload.cjs) 和 [renderer.js](../src/desktop/renderer.js) 接入修订选择、场景和变更清单。 |
| 验证 | [revision-monitor.test.ts](../tests/revision-monitor.test.ts)、[workspace-revisions.test.ts](../tests/workspace-revisions.test.ts) 和 [workspace-d04.test.ts](../tests/workspace-d04.test.ts) 验证监听、迁移及服务恢复。[verify-d04-windows.ts](../scripts/verify-d04-windows.ts) 验证 Windows 试包，[verify.ts](../scripts/verify.ts) 支持使用 D04 的产物目录运行既有回归。 |

## Windows 验证

2026 年 11 月 17 日在 Windows x64 上执行，开发环境为 Node.js `22.12.0`，试包为 Electron `45.3.3`。打包时将 `STONEMARK_PACKAGE_ROOT` 设为 `.artifacts/d04/package` 的绝对路径。跑既有 Windows 回归时将 `STONEMARK_VERIFY_ROOT` 设为 `.artifacts/d04/regression` 的绝对路径。

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。 |
| `npm.cmd run build` | 退出 0。 |
| `npm.cmd test` | 43 项通过，2 项跳过，0 项失败。覆盖 D02 数据库迁移、历史去重和基线、资源目录重叠、监听、漏事件补扫及恢复。 |
| `npm.cmd run package:win` | 退出 0，生成 [Windows x64 试包](../.artifacts/d04/package/StoneMark-win32-x64/)。 |
| `npm.cmd run verify:d02:windows` | 8 项通过。覆盖既有工作区服务、MCP、R17/R18 演示回放、截图和系统浏览器入口。[回归记录](../.artifacts/d04/regression/windows-verification.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d04-windows.ts` | 23 项通过。实际启动试包服务和桌面端，核对自动冻结、跨页、修订切换、变更面板、基线和服务重启恢复。[D04 验收记录](../.artifacts/d04/windows-verification-1794907840279-21052c4a8e.json) |

验收脚本以独立的验收子目录为当前工作目录启动试包。服务通过 `StoneMark-Service.cmd --workspace` 登记带中文和空格的目录，并生成 R1。连续保存 HTML、CSS、JS 和场景 JSON 后，后台自动发布一个 R2，基线仍指向 R1。保持打开的 R1 在跨页并返回首页时仍读取旧文件，重新选择 R2 后页面、样式、脚本和数据一起更新。从桌面打开「查看修订变更」可见四个变更文件。[R1 预览截图](../.artifacts/d04/r1-1794907840279-21052c4a8e.png) · [R2 预览截图](../.artifacts/d04/r2-1794907840279-21052c4a8e.png)

损坏源清单并删除源脚本后，扫描报告失败，R2 仍是最近可用修订。用既有登记表重启服务后，仍可加载该修订的 HTML，CSS、JS 和场景 JSON 与冻结前的 SHA-256 一致。

全量测试以本机权限重跑，通过回环、命名管道与目录联接相关测试。Windows 跳过 Unix 域套接字测试，当前系统权限也使文件软链接用例跳过。macOS 试包尚待实机验证。界面调整留到后续阶段。
