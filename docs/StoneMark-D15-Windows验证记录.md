# StoneMark D15 Windows 验证记录

## 实现范围

工作区设置保存默认入口、场景、视口和允许的 HTTP(S) 网络来源，采用版本比较后写入。场景可继承项目默认或显式选择无场景。历史默认值在所选固定修订中失效时，保留已存值并返回具体诊断。

普通初次预览按所选修订和工作区默认值解析。显式打开演示基线时使用基线的完整修订、入口和场景。设置读取与保存只更新缓存，当前画布视口继续保留，新工作区会话初始化时应用默认视口。工具栏的显式视口操作绑定原工作区和代次。

桌面启动时握手本机工作区服务，在端点明确不存在时启动随应用提供的独立服务。多个桌面共用同一服务实例。诊断显示协议、能力、版本、进程、实际存储占用、可用空间以及带阶段、路径和错误码的异常。

服务重启及预览进程崩溃后，桌面提供原固定修订当前页面或原入口的恢复操作。业务查询参数和片段留在主进程恢复状态中。录制保存可在原渲染进程失效后继续，保存失败时保留可重试的步骤。

预览、回放、对比和独立原型导出共用来源规则。工作区数据库迁移至 v10。评审包和完整备份携带设置，旧无设置归档可导入，合并保留目标工作区设置。

原型物化使用服务端操作回执、完成标记和清理确认。桌面按 PID 和会话登记临时目录，核对目录身份后回收。正在使用的目录和仍存活的写入进程受保护，清理失败保留记录并返回诊断。

## 主要变更

| 范围 | 文件 |
| --- | --- |
| 设置与共享契约 | `src/contracts/workspace-settings.ts`、`viewport.ts`、`workspace-service.ts`、`workspace-transfer.ts`、`revisions.ts` |
| 持久化与归档 | `src/workspace-service/database.ts`、`main.ts`、`client.ts`、`workspace-transfer.ts`、`transfer-validator.ts`、`transfer-merge.ts` |
| 桌面与恢复 | `src/desktop/main.ts`、`preload.cjs`、`service-bootstrap.ts`、`preview-recovery.ts`、`workspace-settings-state.ts`、`owned-materialization.ts`、`recording-runtime.ts` |
| 界面与网络 | `src/desktop/settings-panel.js`、`renderer.js`、`verification-panel.js`、`shell.html`、`preview-server.ts`、`prototype-export.ts`、`replay-desktop.ts`、`review-comparison.ts` |
| helper 与打包 | `src/workspace-service/transport.ts`、`windows-helper-path.ts`、`scripts/build-windows-pipe.mjs`、`package-win.mjs` |
| 验证 | 设置、恢复、临时目录、网络、归档和 UI 的对应测试，以及 `scripts/verify-d15-windows.ts` |

独立审查修正了跨工作区迟到保存、视口排队归属、设置读取对当前画布的影响、对话框关闭的 owner 生命周期，以及恢复入口状态的重新发布。物化操作 ID 的查重与预留置于同一串行操作，对外将内部 ready 阶段表示为 writing。真实 Windows 独占文件句柄验证了暂存目录清理失败后服务仍能就绪。

## 固定源码和包

本轮固定版本为 0.1.0。发行目录采用两层 `StoneMark-win32-x64`，清单中的 `appDirectory` 指向实际程序目录。

| 内容 | 记录 |
| --- | --- |
| 清单 | [package-manifest.json](E:/ai-tool/StoneMark/.artifacts/d15/sealed-20261118-1015/StoneMark-win32-x64/package-manifest.json) |
| 实际程序 | [StoneMark.exe](E:/ai-tool/StoneMark/.artifacts/d15/sealed-20261118-1015/StoneMark-win32-x64/StoneMark-win32-x64/StoneMark.exe) |
| 清单 SHA-256 | `17c3324708192b948a0dd37c8c33d2df578d8c58ea57045a554b13949d55fd00` |
| 源码快照 | 222 个文件，清单哈希 `b31ef94b80e4dc10fdb83b025e9e0abf6ff48c82cd60daf2ae5e50e9ea7b4491` |
| 发行目录 | 1188 个文件，清单哈希 `b037faaed81747dcbd4a49a3eeb37dda6fc25ffc25caea671729b91bd1e9ccf2` |

主代理逐项读取快照与发行文件哈希，222 个源码文件和 1188 个发行文件均与封存清单相符。D16 开发在此固定包完成后继续，D15 界面验收使用该固定程序。

## 自动检查

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。 |
| `npm.cmd test`，提权执行 | 317 项，310 通过、0 失败、7 跳过。 |
| 设置 `$env:STONEMARK_D15_RUN_WINDOWS_PIPE='1'` 后执行 `npm.cmd test`，提权运行 | 317 项，311 通过、0 失败、6 跳过，含真实 Windows 管道设置及物化回归。 |
| `npm.cmd run package:win` | 完成 Windows x64 固定包。 |

最后六项跳过为三个需要显式启用的真实宿主专项、一个 Unix 传输专项，以及当前 Windows 权限下无法创建文件软链接的两个专项。真实三宿主初始化的已有记录见 D11、D12 验证记录。

最初受限沙箱运行保留了 281 通过、27 失败、9 跳过的记录。后续提权完整运行得到上述通过结果。[受限运行日志](E:/ai-tool/StoneMark/.artifacts/d15/run-fulltest-20261118.log) · [提权完整日志](E:/ai-tool/StoneMark/.artifacts/d15/run-fulltest-20261118-elevated.log) · [Windows 管道启用后的完整日志](E:/ai-tool/StoneMark/.artifacts/d15/run-d15-windows-pipe-optin-20261118.log)

## 已完成的 Windows 界面验收

固定程序从正常入口启动，使用隔离项目、用户资料目录、服务数据目录和命名管道。最终核心报告 **34 项全部通过**，包括以下实际操作。

- 无预置服务时桌面启动服务，第二个桌面复用同一实例。
- 设置界面可达，保存默认值、继承、明确无场景、版本冲突及非法来源校验符合约定。
- 保存默认视口保留当前画布，最小窗口的模态 Tab 焦点可用。
- 从真实交付界面导出备份和原型 ZIP，桌面自有物化登记与暂存目录完成清理。
- 本机 HTTP 服务实际观察到默认 fetch 被阻止，新预览会话允许已登记来源的请求。
- 服务进程按本轮路径和 PID 核属后重启，设置仍可读取，恢复操作回到原固定页面。
- 原生渲染进程崩溃后恢复相同修订和页面，业务查询及片段保留，恢复提示中无业务参数。
- 第二个桌面从正常项目入口打开同一工作区，使用已存的 `review-success` 场景和 1120×760 CSS 像素默认视口。
- 服务中断及显式重试期间，同一原生画布保留审核弹窗、可信输入、640 像素滚动位置、826×610 CSS 视口、原修订和 dirty 状态。确认重开后回到原修订与页面，查询和片段保留。
- 录制捕获真实可信输入后，原生渲染进程崩溃，已捕获步骤自动保存为可再次读取的流程草稿。
- 未登记冻结 HTML 的 `pageId=null` 时，恢复入口仍可用，能够打开原 R1 的 `orders.list`，原生正文实际加载。
- 正常关闭桌面退出码为 0，共享服务继续以同一实例和 PID 响应。

报告 SHA-256 为 `28839cd3a381a17aed1dbac3505ee1ebe243b5ffb57954833ea77bca42443ef1`。34 项 `passed` 字段均为布尔值，两个桌面均正常退出 0，服务按本轮端点、实例、PID 和程序路径核属后收尾。[最终 34 项核心报告](E:/ai-tool/StoneMark/.artifacts/d15/run-1794973193890-33180-b983c003/verification.json)

主代理目检了恢复后的原生画布截图。[恢复后原生画布](E:/ai-tool/StoneMark/.artifacts/d15/run-1794973193890-33180-b983c003/d15-native-after-renderer-recovery.png)

文件选择使用本次 Electron 主进程中的受控选择结果，导出和恢复仍经过真实 UI、preload、IPC 与服务。业务 DOM 初始化作为夹具建立现场，可信录制输入的记录单独验证。

## 后续成品验收

安装后 F01–F10、升级及卸载保数据归入 D16 记录。D16 还补充服务断开后实际导航进入错误页的恢复、中文工作区 ID 物化，以及发行版本和用户资料目录兼容。

macOS 实机、签名公证和三个线上模型实际修改项目的完整链路仍待对应环境验收。当前记录覆盖 Windows 本机与协议夹具。
