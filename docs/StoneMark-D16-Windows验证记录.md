# StoneMark D16 Windows 验证记录

2026-11-18，Windows 本机隔离资料目录的 R4 安装升级、F01–F10 代表流程、可见窗口恢复、重启及卸载保留验收通过，共 140 项通过、0 失败、0 跳过。全量自动测试为 349 通过、0 失败、6 跳过。2026-11-19 追加验证 Windows 系统默认浏览器、安装包签名状态及在线宿主，并编译了含宿主修复的 R5 解包版。

## 实现范围

发行候选版本为 0.2.0，产品名为 StoneMark，应用 ID 为 `com.stonemark.desktop`。保留内部包名 `stonemark-d01`，桌面用户资料路径沿用该名称。服务、MCP 和宿主握手读取实际包版本。

Windows 使用固定的 electron-builder 26.18.0 生成当前用户安装的 NSIS 安装包。桌面解包与安装包复用应用暂存器，包含桌面资源、本机工作区服务、MCP CLI、原型启动器运行时和许可证。

升级和卸载调用安装包内的维护检查。维护器核对当前用户 SID、完整可执行文件路径、命令行入口、服务实例、PID、helper 父进程关系及任务状态，复核后仅退出已确认空闲的旧服务。活动评审尝试、AI 宿主任务及无法确认的进程均阻止继续安装。

Mac 分发配置包含 arm64、x64 的 DMG 和 ZIP，桌面最低 macOS 版本配置为 13.0，独立原型包中的 Node 运行时要求 13.5。嵌套运行时在外层应用签名前签名并更新内容哈希，外层签名完成后执行只读校验。实机分发、签名和公证仍待目标环境验收。

## 主要变更文件

| 范围 | 文件 |
| --- | --- |
| 包版本及发行依赖 | [package.json](E:/ai-tool/StoneMark/package.json)、[package-lock.json](E:/ai-tool/StoneMark/package-lock.json)、[app-version.ts](E:/ai-tool/StoneMark/src/shared/app-version.ts) |
| 桌面资料与恢复 | [桌面 main.ts](E:/ai-tool/StoneMark/src/desktop/main.ts)、[user-data-path.ts](E:/ai-tool/StoneMark/src/desktop/user-data-path.ts)、[preview-recovery.ts](E:/ai-tool/StoneMark/src/desktop/preview-recovery.ts)、[owned-materialization.ts](E:/ai-tool/StoneMark/src/desktop/owned-materialization.ts) |
| 设置界面与诊断重连 | [shell.html](E:/ai-tool/StoneMark/src/desktop/shell.html)、[settings-panel.js](E:/ai-tool/StoneMark/src/desktop/settings-panel.js) |
| 安装实测后的功能修复 | [database.ts](E:/ai-tool/StoneMark/src/workspace-service/database.ts)、[flow-panel.js](E:/ai-tool/StoneMark/src/desktop/flow-panel.js)、[renderer.js](E:/ai-tool/StoneMark/src/desktop/renderer.js)、[review-editor.js](E:/ai-tool/StoneMark/src/desktop/review-editor.js)、[preview-server.ts](E:/ai-tool/StoneMark/src/desktop/preview-server.ts) |
| 服务与宿主版本握手 | [工作区 main.ts](E:/ai-tool/StoneMark/src/workspace-service/main.ts)、[MCP main.ts](E:/ai-tool/StoneMark/src/mcp-cli/main.ts)、[ai-host-adapters.ts](E:/ai-tool/StoneMark/src/desktop/ai-host-adapters.ts) |
| 发行构建 | [build-release.mjs](E:/ai-tool/StoneMark/scripts/build-release.mjs)、[prepare-app-directory.mjs](E:/ai-tool/StoneMark/scripts/prepare-app-directory.mjs) 及对应类型声明、[package-win.mjs](E:/ai-tool/StoneMark/scripts/package-win.mjs) |
| 安装维护与 Mac 配置 | [electron-builder.config.cjs](E:/ai-tool/StoneMark/release/electron-builder.config.cjs)、[installer.nsh](E:/ai-tool/StoneMark/release/installer.nsh)、[prepare-upgrade.cjs](E:/ai-tool/StoneMark/release/prepare-upgrade.cjs)、[mac-after-pack.cjs](E:/ai-tool/StoneMark/release/mac-after-pack.cjs)、[mac-after-sign.cjs](E:/ai-tool/StoneMark/release/mac-after-sign.cjs)、[entitlements.mac.plist](E:/ai-tool/StoneMark/release/entitlements.mac.plist) |
| 回归验证 | [d16-release.test.ts](E:/ai-tool/StoneMark/tests/d16-release.test.ts)、[preview-recovery.test.ts](E:/ai-tool/StoneMark/tests/preview-recovery.test.ts)、[settings-ui.test.ts](E:/ai-tool/StoneMark/tests/settings-ui.test.ts)、[ai-host-ui.test.ts](E:/ai-tool/StoneMark/tests/ai-host-ui.test.ts)、[owned-materialization.test.ts](E:/ai-tool/StoneMark/tests/owned-materialization.test.ts)、[verify-d16-windows.ts](E:/ai-tool/StoneMark/scripts/verify-d16-windows.ts)、[d16-read-logical-snapshot.mjs](E:/ai-tool/StoneMark/scripts/d16-read-logical-snapshot.mjs) |
| 安装实测后的定向回归 | [workspace-d09.test.ts](E:/ai-tool/StoneMark/tests/workspace-d09.test.ts)、[workspace-d10.test.ts](E:/ai-tool/StoneMark/tests/workspace-d10.test.ts)、[flow-panel-ui.test.ts](E:/ai-tool/StoneMark/tests/flow-panel-ui.test.ts)、[verification-ui.test.ts](E:/ai-tool/StoneMark/tests/verification-ui.test.ts)、[review-editor-ui.test.ts](E:/ai-tool/StoneMark/tests/review-editor-ui.test.ts)、[preview.test.ts](E:/ai-tool/StoneMark/tests/preview.test.ts)、[prototype-export.test.ts](E:/ai-tool/StoneMark/tests/prototype-export.test.ts) |
| 用户与进度文档 | [使用说明](E:/ai-tool/StoneMark/docs/StoneMark-使用说明.md)、[完整产品开发计划](E:/ai-tool/StoneMark/docs/StoneMark-完整产品开发计划.md)、本验证记录 |

## 审查及实测修复

- 默认入口控件改为与动态选项逻辑一致的下拉框，可选择继承与登记页面。
- 设置诊断中的重试按钮接入已有安全重连操作，随后重读诊断。首页与工作区分别校验归属，面板关闭或切换后的迟到返回丢弃。
- 恢复位置按来源视图及工作区、修订、入口、场景身份归属。服务重试保留有效的失败导航位置、业务查询及片段。新预览会话使旧位置失效，错误页面完成事件保留待恢复位置。
- 预览异常提示转换为中文操作说明，恢复通知仅传定位元数据。
- 用户资料目录在 Electron 首次启动前创建，中文、空格及标准自定义资料目录参数均可解析。
- 构建缓存显式声明 CommonJS，修复缓存位于项目 ESM 目录下时构建工具无法加载的问题。
- 真实中文空格路径升级首次返回退出码 2。旧服务仍正常运行，原因是 Windows PowerShell 以本地编码输出进程 JSON，维护器按 UTF-8 解码后无法匹配中文路径。修复显式设置无 BOM UTF-8 输出，保留进程归属核验。[首次失败记录](E:/ai-tool/StoneMark/.artifacts/d16/install-smoke-20261118-120615-8c9d6f35/logs/install-0.2-upgrade.json)

## 授权后的安装验收进展

后续 R2 候选修复标注提示残留：重新打开、编辑和重新定位分别按当前模式显示目标，区域选框同步更新提示，编辑草稿优先展示已保存的重新定位目标。定向行为测试 7/7 通过。R2 全量检查共 345 项，339 通过、6 跳过、0 失败。[实际日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r2/logs/fulltest-windows-pipe-elevated.log)

R2 安装包 SHA-256 为 `056f920ca5e40cba4a697e1f6aa6c8ea6b9b7b161c324e584e2b3f07572a5c67`；修正应用 ID 元数据后的清单 SHA-256 为 `df706af72b23efcef9ed4638bce44c15564d6c7c5bfe4d43eebe34a5a9aeacd7`。主代理独立核对 173 个源码输入及封存副本、1190 个发行文件、1057 个 builder payload 文件，大小及 SHA-256 均符合清单。原清单及修正证据保留，安装包未因元数据修正改变。[R2 清单](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r2/release-manifest.json)

实际安装后的检查已覆盖首页双工作区、390×844 原生视口、可信悬停与快捷截图、MCP 领取及回报后人工关联修订和通过、活动尝试期间拒绝升级，以及窄窗设置入口。各失败轮次仍执行隔离卸载并保留项目与用户资料，具体结果保留在对应运行目录中。

独立审查发现以下待闭环事项，因此 R2 不作为最终验收通过版本：

- 合法显式入口 `orders.hover`、无场景录制被数据库要求使用项目默认入口而拒绝；自动保存错误又显示为手动暂停。已统一合法入口、修订、场景元组的校验，保留登记页面、HTML 文件、场景固定数据及冻结锚点限制。错误暂停显示实际原因，后续完整状态省略错误字段时清除旧错误。[失败证据](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T06-59-05-152Z-2932-764b51f8/verification.json)
- 设置基线已写入数据库，但界面成功刷新后额外无参调用 `renderRevisionOptions()`，导致确认框未关闭。已删除该重复调用，补充成功关闭、保存失败及工作区切换行为回归。[失败证据](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T07-08-58-982Z-39128-8fbe9312/verification.json)
- 旧验收脚本将回放区域出现文字计为通过。该轮真实结果为「已暂停、0/1 步」，只证明录制与编辑器打开，不能证明回放完成；已要求读取本次持久化运行记录，全部步骤通过且终态为 `passed` 后方可通过。

新候选须重新执行完整安装后验收，包含显式入口、基线正常关闭、实际完整回放及卸载保留校验。以下初版候选与专项记录保留作历史证据，不替代后续修复版本的结果。

上述修复通过类型检查、两份修改脚本的 `node --check`，以及 44 项定向测试。实际定向命令为 `node --experimental-sqlite --import tsx --test tests/workspace-d09.test.ts tests/workspace-d10.test.ts tests/recording.test.ts tests/flow-panel-ui.test.ts tests/verification-ui.test.ts tests/workspace-revisions.test.ts`。首次命令漏加 Node 22 所需的 `--experimental-sqlite` 而失败，更正后 44/44 通过。主代理已独审完整差异和 7 份文件哈希；修复源码冻结，进入 R3 全量与打包。

## 当前 R4 候选与自动检查

| 内容 | 记录 |
| --- | --- |
| 0.2.0 安装包 | [StoneMark-0.2.0-Setup-x64.exe](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/installer/StoneMark-0.2.0-Setup-x64.exe) |
| 文件大小 | 205101458 字节 |
| 安装包 SHA-256 | `5797265cd10e4b868d556c6910149450e066d97630625d5f03092b0274783d42` |
| 发行清单 | [release-manifest.json](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/release-manifest.json) |
| 清单 SHA-256 | `89d527fcbb1785569b38a35c949b9f90ab3de86962d65c8d473f19bab357338e` |
| 源码清单 | 174 文件，SHA-256 `faf72a4c77f87b7fd8fb16a1e56cd924feb85f68ca356f0be0afb13af8134a07` |
| 发行文件清单 | 1190 文件，SHA-256 `f9ff91e4d93537f2a55f450c010d46e30ea556160bbcc303a689d917b2e9f8cc` |
| builder payload 清单 | 1057 文件，SHA-256 `23d3e2c66a0e381e525bf77adff189219a536936eb3aabcb6442a9885c3322e7` |
| 版本与标识 | 0.2.0，`com.stonemark.desktop`，未签名 Windows x64 候选 |

主代理独立读取全部源码封存副本和当前输入、发行文件及 builder payload，大小与哈希全部一致。16 项关键文件包含修后的 `preview-server.js`，其发行及安装载荷 SHA-256 均为 `93fa9a0b78e07ccd9ded1f4adf581a0b30f3e12db5fde84799990009d0d18a78`。构建环境沿用 Electron 45.3.3、electron-builder 26.18.0、构建 Node 22.12.0、随包 Node 24.22.3。[环境记录](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/release-build-context.json)

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/logs/typecheck.log) |
| `STONEMARK_D15_RUN_WINDOWS_PIPE=1 npm.cmd test` | 共 355 项，349 通过、0 失败、6 跳过。[完整日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/logs/fulltest-windows-pipe-elevated.log) |
| `STONEMARK_PACKAGE_ROOT=<R4>/current-app npm.cmd run package:win` | 构建及解包退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/logs/package-win.log) |
| `node scripts/build-release.mjs --windows --app-root <R4>/current-app/StoneMark-win32-x64/resources/app --output <R4>/installer` | 安装包构建退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/logs/installer-build.log) |

六项跳过沿用宿主专项与平台权限边界。R4 安装后的本机隔离整体验收已通过，包含实际画布、回放和导出启动器的端口范围检查。旧 0.1 阶段通过已安装程序的正常接口保存并回读代表流程与基线，作为升级数据夹具；该播种不计为旧版 F05–F07 界面通过。0.2 的对应流程已通过界面验收。

安装界面验收使用已安装应用的 Inspector/CDP 自动化。悬停取证、快捷键、录制跨页、重新定位候选、默认设置、合并方式及原型选择分别校验真实鼠标或键盘输入；首页和部分面板、回放控件使用 DOM 自动化。原生文件选择接口由测试注入本轮隔离路径，未操作系统文件选择窗口。DOM 触发不计作可信录制输入，也不将本机隔离测试表述为全部人工操作或干净操作系统验收。

原型 ZIP 使用随包 Node 和原始启动脚本提供 HTTP 服务。测试 hook 将浏览器启动调用定向到本轮独立 Edge profile，并记录 Edge 对选定 HTML 入口的实际请求。该步骤验证导出内容和浏览器访问，未覆盖系统默认浏览器关联本身。

## R4 本机隔离整体验收结果

最终运行报告为 [verification.json](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/verification.json)，SHA-256 为 `3e88edaf9e8ba0cfaf401a25f76d190a475e693a4e18423985d1c65e4990da6f`。实际执行 `node --import tsx scripts/verify-d16-windows.ts --go`，使用报告输入中的固定 0.1.0 基线、R4 安装包及清单哈希，退出 0。140 项检查全部通过，无计划项遗留。

验收代码及证据独立保存在 [最终 QA 清单](E:/ai-tool/StoneMark/.artifacts/d16/qa-final-r4-visible-20261118T1013Z/manifest.json)，清单 SHA-256 为 `9c05055b9209c870d6b90d5700d3b5834f36b4e1275ae0b8072e1da023cbf28f`，包含完整实际命令、输入版本、结果、来源及验收范围。

| 实际执行源码 | 大小与 SHA-256 |
| --- | --- |
| [verify-d16-windows.ts 副本](E:/ai-tool/StoneMark/.artifacts/d16/qa-final-r4-visible-20261118T1013Z/scripts/verify-d16-windows.ts) | 211209 字节，`c24be73834319e881cfecea8a9caeac1c0cb0a761c1072c7410cb7aaaec9cabe` |
| [d16-read-logical-snapshot.mjs 副本](E:/ai-tool/StoneMark/.artifacts/d16/qa-final-r4-visible-20261118T1013Z/scripts/d16-read-logical-snapshot.mjs) | 2868 字节，`5328b818a04dcab73914a3e050b9a3bc8e05af358edcbaa83aea2cf900bde6c5` |

两份源码及副本、17 个拷贝证据、前一轮的两份范围补充及所引用 transport 源码共 24 项，主代理逐项读取后的内容哈希全部符合清单，源文件、副本及拷贝证据的大小也符合记录。安装包及发行清单哈希再次核对相符，前一轮原清单没有覆盖。QA 源码另通过实际类型检查、辅助脚本语法检查及 14 项安装前预检。

| 范围 | 本轮实际结果 |
| --- | --- |
| 安装、升级及进程保护 | 在唯一中文空格目录安装真实 0.1.0，再原位升级到 R4；保留工作区、设置及证据。活动 attempt 阻止安装且保留服务身份；同名前缀相邻目录的自有进程未被误停。 |
| 项目、预览及证据 | 双工作区、390×844 移动视口、740×520 键盘入口、真实悬停取证、缺失与歧义识别、原证据及人工重新定位保存通过。 |
| 录制及独立回放 | `orders.list/null@R5`、`orders.detail/null@R6`、`orders.detail/review-failure@R6` 三条可信跨页流程均保存为 `saved`；本次持久运行均为 `passed`、1/1 步通过。独立回放窗口及其 URL 按本次 flow/run 身份核对。 |
| 基线与 MCP | 在最新修订为 R6 时，保存并打开 R1、`orders.list`、`review-failure` 的完整基线元组。安装版 MCP 发布 9 个工具，实际完成领取、读证据、回报、结束及界面人工复验。 |
| 备份恢复及合并 | 恢复保留原工作区身份。目标工作区从 R1 扩展为 R1–R6，新增源工作区的 4 条问题与 4 条流程；目标设置版本 1、`orders.detail/null` 保持。 |
| 原型交付 | 预检、ZIP 的 `runtime/selection.json` 与 R6、`orders.detail`、`review-failure`、`win-x64` 一致。中文空格搬运目录中的启动器运行，独立 Edge profile 实际请求选定 HTML 入口及资源。 |
| 服务与画布恢复 | 可信输入使 `hasUnsavedInput=true`，服务重启后经确认重开当前页，工作区、R6、页面、入口、场景及业务 query/hash 保持。随后对精确的原生 WebContents 注入崩溃，界面恢复后保留相同元组和地址。 |
| 窗口可见性 | 0.1.0、升级后的 0.2.0、重启后的 0.2.0 均核对本轮 exe 和窗口 ID 后显式显示。11 次原生连接的父窗口在连接前后均可见且未最小化，原生视图 ID、URL 及边界有效。 |
| 卸载及资料保留 | 从 HKCU 正常入口以 `/S /currentuser` 卸载，退出 0；程序、卸载器、登记及两条快捷方式移除，服务退出。71 个用户资料文件、6 个服务资料文件及源项目 `.stonemark` 保留。卸载前后完整逻辑快照相同，包含设置、基线、6 个修订、4 条问题及证据、4 条流程和 12 个源文件哈希。 |

本轮实际安装的 16 个关键文件大小和 SHA-256 全部符合封存发行包及 builder payload。[关键安装文件](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/installed-critical-files.json) 主代理已独立核对完整检查范围、三份持久回放、合并前后记录、恢复地址、卸载逻辑快照及关键文件；2026-11-18 另读取当前 174 个发行源码输入，大小和哈希均与 R4 源清单一致。

两次恢复后的原生截图已目检，页面实际重绘，包含当前 fixture 的按钮和输入框。[服务重连后](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/F10-service-retry-restored-native.png) · [画布崩溃恢复后](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/F10-renderer-recovered-native.png)

自然退出后再以提权只读检查核验，属于本轮路径的进程为 0、HKCU 登记为 0、快捷方式为 0，已安装的 `StoneMark.exe` 和卸载器均不存在。用户资料保留 71 个文件、服务资料保留 6 个文件，原项目甲、合并目标乙和备份恢复目录的 `.stonemark` 分别保留 20、19、20 个文件。主代理已独读该记录。[独立清理检查](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/post-cleanup-readonly-check.json)

此前另有一轮 137/137 的功能及安装链通过，原报告及脚本保留在 [独立证据目录](E:/ai-tool/StoneMark/.artifacts/d16/qa-final-r4-20261118T1004Z/manifest.json)。该轮父窗口被记录为隐藏，仅证明视图恢复及渲染；因此追加了上述父窗口可见的完整 140 项验收。两轮各自保留结果，140 项来自同一条完整运行。

R4 实际升级后的首轮已完成 16 项安装文件逐项核对，全部大小及 SHA-256 与封存发行和安装载荷一致。[实际安装文件证据](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-12-07-972Z-5700-8e1a8123/installed-critical-files.json) 该轮的新版工作区、视口、悬停证据、缺失及歧义识别、人工重定位和 MCP 人工复验均通过；后续脚本错误地从子视图查找独立回放窗口而失败，完整验收状态仍为失败。[该轮报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-12-07-972Z-5700-8e1a8123/verification.json)

一次重跑被中断，未执行脚本原有清理。随后按该唯一目录的登记卸载程序正常卸载，退出 0；程序、卸载登记及两条快捷方式均移除，无该轮进程残留。源项目 `.stonemark`、50 个用户资料文件和 4 个服务登记文件保留。主代理独立读取清理记录，确认已闭环。[中断清理证据](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-16-18-819Z-13584-89454baa/interrupted-cleanup.json) 原 pending 报告副本保留，当前报告如实标记失败。

## 2026-11-19 Windows 发布补验

| 事项 | 实际结果 |
| --- | --- |
| 系统默认浏览器 | 把 140 项验收导出的原型 ZIP 解压到新的中文空格目录，运行原始 `启动演示.cmd`。通过 Windows HTTP 默认关联打开 Edge，实际请求详情 HTML、样式、脚本及场景数据，均返回 200。原型使用 R6、`orders.detail`、`review-failure`。HTTP 和 HTTPS 关联在前后均为 `MSEdgeHTM`，HTTPS 仅核对关联。只读请求观察器记录路径、状态和 UA，无浏览器重定向或查询凭据。只清理本次启动器和预览进程。[请求与清理记录](E:/ai-tool/StoneMark/.artifacts/d16/windows-supplement-20261119T065504Z/reports/default-browser-final.json) |
| Windows 安装包签名 | 对 R4 安装器及同批次 `StoneMark.exe` 实际运行 `Get-AuthenticodeSignature` 与 `signtool verify /pa`。两者均为 `NotSigned`，SignTool 各退出 1，未找到签名。安装包 SHA-256 与封存相同。本机当前用户和计算机个人证书库均无有效且带私钥的代码签名证书，现有 Windows 构建入口拒绝签名配置。正式签名和信任链验收仍待受信签名身份与签名流程。[签名检查](E:/ai-tool/StoneMark/.artifacts/d16/windows-supplement-20261119T065504Z/reports/signature.json) · [Microsoft 验证方法](https://learn.microsoft.com/en-us/windows/win32/seccrypto/using-signtool-to-verify-a-file-signature) |
| 干净 Windows | 本机 Windows 11 专业版 26200。`Win32_OptionalFeature` 返回 Hyper-V 启用、Windows Sandbox 禁用，`Get-VM` 返回当前账号无权访问。本轮没有可访问的干净 Windows 实例，干净系统安装、升级和卸载仍待实测。[环境核验](E:/ai-tool/StoneMark/.artifacts/d16/windows-supplement-20261119T065504Z/reports/sandbox-guest-readonly.json) · [微软可选功能状态定义](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-optionalfeature) |

主代理重新核对原型 ZIP、启动器、选定入口清单与随包 Node 的 SHA-256，均与 140 项验收中的原始文件相同。原型日志中的三次清单探测返回 404，随后订单样例找到根清单，根清单与所选场景数据均返回 200。请求观察器早期因 `NODE_OPTIONS` 中的 Windows 路径解析失败，修正测试路径后完成实测，原始失败记录保留。[Windows 发布补验总记录](E:/ai-tool/StoneMark/.artifacts/d16/windows-supplement-20261119T065504Z/reports/verification.json)

## 2026-11-19 Windows 在线宿主补验

专项使用 R4 解包应用、独立桌面资料目录和本地服务管道。在线任务使用为本轮创建的合成项目。

### Codex 在线交接未通过

本机 Codex 登录检查通过。回查两条隔离会话的原生工具事件，两次均发现 StoneMark MCP 工具并尝试调用 `project_get_contract` 和 `project_get_context`。四次调用均返回 `user rejected MCP tool call`。只读查询这两个会话及其独立进程日志，两轮均在 StoneMark 返回两次 `-32601`（未实现此宿主权限请求）后记录两条 `resolve_elicitation` 的 `Decline`。两次 StoneMark 验收报告均未记录弹出的审批请求。[第一次在线任务](E:/ai-tool/StoneMark/.artifacts/d16/online-hosts-20261119-070703Z/报告/codex-online-attempt-04.json) · [第二次在线任务](E:/ai-tool/StoneMark/.artifacts/d16/online-hosts-20261119-070703Z/报告/codex-online-attempt-05.json)

R4 Codex 适配器只处理命令执行和文件更改两种审批。MCP 的 `mcpServer/elicitation/request` 无对应处理，未识别的宿主请求会收到 `-32601`。R4 同时将 `turn/completed` 的 `completed` 直接记录为任务 `succeeded`，因此两次会话均显示已完成。批次实际均为 `unclaimed`、领取尝试数为 0、源文件哈希与启动前一致。[StoneMark 审批处理](E:/ai-tool/StoneMark/src/desktop/ai-host-adapters.ts:628) · [StoneMark 完成状态处理](E:/ai-tool/StoneMark/src/desktop/ai-host-adapters.ts:664) · [Codex MCP 确认请求协议](https://learn.chatgpt.com/docs/app-server#mcp-server-elicitation-requests)

随后以相同启动配置建立空线程，线程级 `mcpServerStatus/list` 显示仅 `stonemark` 已连接，发现 9 个工具，包含交接所需的 7 个。该诊断未发送模型请求，空线程已归档。[无模型线程检查](E:/ai-tool/StoneMark/.artifacts/d16/online-hosts-20261119-070703Z/报告/codex-mcp-thread-preflight-success.json)

### DSH 在线交接停在 SDK 初始化

从 R4 界面打开中文路径的合成项目，进入订单详情，在 R1 上取证并保存问题，再创建包含该问题的 DSH 批次。官方凭据模块的只读检查确认本机有 DeepSeek 账户记录。两次从 StoneMark 界面启动的真实 DSH SDK 进程均以退出码 1 结束。最终回查显示问题仍为 `unclaimed`，没有领取尝试，目标 HTML 的 SHA-256 与测试前一致。[宿主运行记录](E:/ai-tool/StoneMark/.artifacts/d16/online-dsh-20261119T072236Z/dsh-run-observation.jsonl) · [批次最终回查](E:/ai-tool/StoneMark/.artifacts/d16/online-dsh-20261119T072236Z/final-safe-state.json) · [账户只读检查](E:/ai-tool/StoneMark/.artifacts/d16/online-dsh-20261119T072236Z/dsh-readonly-preflight-metadata.json)

隔离配置合成检查 `--dump-config` 退出 0。独立 SDK 初始化在返回 `initialize` 响应前退出 1，错误为 `ERR_ACCESS_DENIED` / `FileSystemRead`。自动审批拒绝了一次仍可能读取真实用户代理配置和应用数据目录的复测。将代理、应用数据、临时文件及用户资料路径均指向本轮隔离目录后，重新实测，仍遇同一错误。该阶段未发送模型提示，未到达线上模型或修复复验。[配置检查](E:/ai-tool/StoneMark/.artifacts/d16/online-dsh-20261119T072236Z/dsh-config-preflight-safe.json) · [最终隔离初始化记录](E:/ai-tool/StoneMark/.artifacts/d16/online-dsh-20261119T072236Z/dsh-initialize-preflight.json)

后续用同一套 Node 24.22.3 和 DSH 0.2.2-rc.1 做无账号对照。两组均使用独立的用户及 SDK 目录。普通启动通过 `initialize` 和 `shutdown`，退出 0。启用上一轮为保护真实账户文件而使用的 Node 读取限制后，进程在返回初始化响应前退出 1。错误栈落在官方 SDK 查找依赖包的 `package.json` 的 `existsSync` 调用。受限复测确认被拒的候选在准许的测试和运行时目录之外，具体路径未留存。此次对照未提交模型任务，DSH 在线交接仍待验收。[无账号初始化对照](E:/ai-tool/StoneMark/.artifacts/d16/host-root-cause-20261119-dsh/probe-report.json) · [读取限制复测](E:/ai-tool/StoneMark/.artifacts/d16/host-root-cause-20261119-dsh/probe-permission-report.json) · [DSH 依赖查找](E:/ai-tool/StoneMark/.artifacts/d01/hosts/dsh-runtime/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js:1759)

一次无模型诊断误用了当前用户主目录，在 `profiles/sdk` 生成四个默认模板。已核对模板内容和哈希，并将目录可逆移入本轮隔离保留位置。原路径已清除，四个模板的哈希与移动前一致。原 DSH 账户文件的大小、创建时间、修改时间和属性与验收前一致。[恢复记录](E:/ai-tool/StoneMark/.artifacts/d16/windows-supplement-20261119T065504Z/reports/dsh-isolation-recovery.json)

本轮按要求暂缓 macOS 和 Claude Code 验证。

## Windows R5 宿主修复候选

R5 保留应用版本 `0.2.0`。本次编译包含 Codex 的 StoneMark MCP 审批队列及逐条回报核对。包内四个相关 JavaScript 文件的哈希与本轮构建输出一致。[实现及定向验证](E:/ai-tool/StoneMark/docs/StoneMark-D12-Windows验证记录.md) · [解包清单](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/payload-manifest.json)

| 检查 | 执行结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/logs/typecheck.log) |
| `STONEMARK_D15_RUN_WINDOWS_PIPE=1 npm.cmd test` | 364 项中 325 项通过、30 项失败、9 项跳过。失败包含本机命名管道拒绝连接、预览 loopback 拒绝连接、重命名和创建链接 `EPERM`、进程树清理及服务启动超时。对照 R4 日志，30 个同名用例均在当时通过。[R5 全量日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/logs/fulltest-windows-pipe.log) · [R4 全量日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r4/logs/fulltest-windows-pipe-elevated.log) |
| `npm.cmd run package:win` | 构建及 Windows x64 解包退出 0，共核对 1190 个文件。`StoneMark.exe` SHA-256 为 `cf7ff337d82f32a437d315721ef361f53a8473905a655a0c650967a66ccd0724`。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/logs/package-win.log) · [解包目录](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/current-app/StoneMark-win32-x64) |
| `node scripts/build-release.mjs --windows` | 首次构建与使用仓库内独立临时目录的复测，均在启动 NSIS 的 `makensis.exe` 时返回 `spawn UNKNOWN`。直接运行缓存中两个同版编译器的 `/VERSION` 均触发 Windows 的“无效的系统 DLL 重定位”。未生成 R5 安装器。[首次日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/logs/installer-build.log) · [复测日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/logs/installer-build-temp-local.log) · [诊断](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/logs/nsis-diagnostic-report.json) |

以 R4 封存源码复测，登记自有目录的同一用例在当前默认临时目录下复现重命名 `EPERM`，改用仓库内的独立临时目录后通过。R4 进程树停止对照在夹具准备阶段超时，未执行到清理断言，当前环境下该用例的失败原因仍待确认。[基线对照](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r5/baseline-owned-stop/baseline-comparison-report.json)

R4 和 R5 的直接解包程序使用相同 SHA-256 的 `StoneMark.exe`。两版分别用独立资料目录和管道做常规桌面启动，均在出现窗口前以 `0x80000003` 退出。[R4 启动记录](E:/ai-tool/StoneMark/.artifacts/d16/r4-desktop-smoke-20261120T005500Z/launch-observation.json) · [R5 启动记录](E:/ai-tool/StoneMark/.artifacts/d16/r5-desktop-smoke-20261120T005000Z/launch-observation.json)

### Codex 在线复测

核对 R5 解包清单及可执行文件哈希后，使用单独的合成项目进行无模型预检。相同启动参数下未发现额外启用的 MCP 服务。本地 `127.0.0.1` 的 HTTP 连接返回 `EACCES`，独立 TCP 探针复现同一错误。预检在发送真实模型请求前结束，在线领取、改文件、回报和人工复验还需实测。[预检报告](E:/ai-tool/StoneMark/.artifacts/d16/online-hosts-codex-preflight-20261120T004000Z/报告/codex-online-report.json)

### DSH 在线复测

无账号对照中，官方 SDK 正常通过 `initialize` 和 `shutdown`，退出 0。启用验收所用的 Node 读取限制后，公开可选依赖的清单探测仍可能返回 `ERR_ACCESS_DENIED`，严格对照未完成初始化。[普通启动](E:/ai-tool/StoneMark/.artifacts/d16/host-fixes-20261119-dsh/probe-report.json) · [限制读取](E:/ai-tool/StoneMark/.artifacts/d16/host-fixes-20261119-dsh/probe-public-roots-report.json)

使用 R5 `StoneMark.exe` 启动独立工作区服务，管道助手报告 ACL 已生效，包内服务客户端连接时返回 `EPERM`。本轮启动的独立服务已退出。真实账户的模型任务未启动，领取、改文件、回报和人工复验仍待通过。[管道诊断](E:/ai-tool/StoneMark/.artifacts/d16/host-fixes-20261119-dsh/r5-pipe-0u54lR/service-summary.json)

## R3 历史候选与自动检查

| 内容 | 记录 |
| --- | --- |
| 0.2.0 安装包 | [StoneMark-0.2.0-Setup-x64.exe](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/installer/StoneMark-0.2.0-Setup-x64.exe) |
| 文件大小 | 205100794 字节 |
| 安装包 SHA-256 | `0b42408afe8825349d8b611bb764bd3adc6e4fa94fafed65173c5b84cf1b4d0c` |
| 发行清单 | [release-manifest.json](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/release-manifest.json) |
| 清单 SHA-256 | `6f4313c44306dbf7a0c6e566950ce34703cf91c344b27cfe9b4b5d3caa02c709` |
| 源码清单 | 174 文件，SHA-256 `de6fdcf927047212f81ddf0a5837d8e51bf87740011432bb3946595d6e5cec4d` |
| 发行文件清单 | 1190 文件，SHA-256 `f541c436c55b463401a2e2e13f616327cac2c6c5055064a7925a04cb5985ee23` |
| builder payload 清单 | 1057 文件，SHA-256 `b5ba56be03c06ebe660dead589fb40e422cdbd9353992790c78b6c265e87f441` |
| 环境与版本 | Windows 11 x64、Electron 45.3.3、electron-builder 26.18.0、构建 Node 22.12.0、随包原型运行时 Node 24.22.3。[环境记录](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/release-build-context.json) |
| 应用标识 | `com.stonemark.desktop`，由冻结配置实际加载；未签名 Windows x64 候选 |

主代理重新计算安装包与各清单哈希，并逐项读取 174 个源码封存副本与当前源文件、1190 个发行文件、1057 个 builder payload 文件。大小及 SHA-256 全部一致。15 项关键文件包含本轮编译后的数据库校验、录制面板及基线设置脚本，发行文件与 builder payload 相符。QA 验收脚本单独记录，未纳入生产源码快照。

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/logs/typecheck.log) |
| `STONEMARK_D15_RUN_WINDOWS_PIPE=1 npm.cmd test` | 共 351 项，345 通过、0 失败、6 跳过。[完整日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/logs/fulltest-windows-pipe-elevated.log) |
| `STONEMARK_PACKAGE_ROOT=<R3>/current-app npm.cmd run package:win` | 构建及解包退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/logs/package-win.log) |
| `node scripts/build-release.mjs --windows --app-root <R3>/current-app/StoneMark-win32-x64/resources/app --output <R3>/installer` | 安装包构建退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final-r3/logs/installer-build.log) |

六项跳过原因与前述宿主专项及平台限制一致。R3 未改动宿主适配器，沿用此前真实初始化专项的 3/3 复测证据。R3 已进入授权范围内的完整隔离安装验收，最终安装后结果待该轮报告闭环。

R3 后续安装验收的两轮失败证据均已保留，并完成本轮程序、登记及快捷方式清理：第一轮在旧版设置资料准备时提交了格式无效的默认入口，补充实际输入值校验并精确替换后，下一轮设置保存通过。[首次报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T07-41-44-988Z-17952-f89757cc/verification.json)

下一轮旧版预览实际分配到 5060，Chromium 返回 `ERR_UNSAFE_PORT (-312)`。主代理确认 R3 仍沿用同一处 `listen(0)`，该共享模块同时用于画布、工作区预览、独立回放和导出的原型启动器。5060 位于 Chromium 的限制端口表中。[失败报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T07-44-19-707Z-40672-ac4137e5/verification.json) · [Chromium 官方实现](https://raw.githubusercontent.com/chromium/chromium/main/net/base/port_util.cc) · [Fetch 端口阻断标准](https://fetch.spec.whatwg.org/#port-blocking)

该缺陷已修复为从 49152–65535 随机选择端口并直接绑定 `127.0.0.1`，对明确的端口占用、权限及地址错误最多重试 16 次。测试覆盖真实端口占用后同一个 HTTP 服务器重新监听并响应、原占用者仍在线、临时监听器清理、上限耗尽，以及导出原型启动器的实际 HTTP 访问。类型检查通过，定向 19/19 通过。[实际测试日志](E:/ai-tool/StoneMark/.artifacts/d16/port-fix-real-20261118-155556/targeted-tests.log) · [类型检查日志](E:/ai-tool/StoneMark/.artifacts/d16/port-fix-real-20261118-155556/typecheck.log)

首次默认沙箱中的定向检查有 3 项因 loopback `EACCES` 失败；提权复测 18/18 通过，补充真实端口占用回归后为上述 19/19。首次日志保留在 [port-fix-20261118-155137](E:/ai-tool/StoneMark/.artifacts/d16/port-fix-20261118-155137/targeted-tests.log)。主代理已独立审查全部 3 份差异及源哈希。R3 保留为历史候选，后续 R4 的构建和验收结果见前节；未使用关闭浏览器端口保护的启动参数。

## 真实旧版安装基线

旧版从 D15 已固定的 0.1.0 编译结果复制生成，保留原应用代码。构建后的 PE 元数据由打包器更新，安装结果与对应的 builder payload 比对。

| 内容 | 记录 |
| --- | --- |
| 旧版安装包 | [StoneMark-0.1.0-Setup-x64.exe](E:/ai-tool/StoneMark/.artifacts/d16/baseline-0.1.0-final/StoneMark-0.1.0-Setup-x64.exe) |
| 安装包 SHA-256 | `8fc5a6299c0b0817723bcf2588f8e1d6f05873b59af60506b83f48f327230c55` |
| 来源 D15 清单 SHA-256 | `17c3324708192b948a0dd37c8c33d2df578d8c58ea57045a554b13949d55fd00` |
| 构建清单 | [build-manifest.json](E:/ai-tool/StoneMark/.artifacts/d16/baseline-0.1.0-final/build-manifest.json) |
| 清单 SHA-256 | `0da6c6692e0ba3bc0fd8c3aa7d81f7f4cad20ef6b0a4b156f3b56d524cbbb027` |
| builder payload 中的 StoneMark.exe | SHA-256 `dd63c6a4c6822485910e08eb46acfbffb73a9d4580faafa409942eaa256902c4` |

主代理独立核对 11 个关键编译及界面文件与 D15 来源相同，并逐项读取旧版 payload 的 1055 个文件，大小和 SHA-256 均符合对应清单。

## 构建依赖

NSIS 3.0.4.1 与 NSIS resources 3.4.1 来自 electron-builder 官方二进制发布地址。首次下载遇到 TLS 超时，重新下载并校验 SHA-256 后构建成功。[下载来源与哈希](E:/ai-tool/StoneMark/.artifacts/d16/windows-builder-vendor.json)

## 安装器专项回归

在同一中文空格目录完成 0.1.0 安装、启动独立服务、保存工作区设置与证据，保持旧服务运行后由修复编码的 0.2.0 安装器执行升级。安装器退出 0，旧服务退出，新安装程序启动的服务版本为 0.2.0，工作区 ID、设置版本及证据 SHA-256 相同。[升级后数据读取](E:/ai-tool/StoneMark/.artifacts/d16/install-smoke-20261118-120615-8c9d6f35/logs/service-read-0.2.0.json)

该轮专项安装包 SHA-256 为 `074a4477c02fa329dbc8f14b7ca44e3db554dbb50532a6e8d3efed7e323dccba`。安装后的 StoneMark.exe 与对应 builder payload 均为 `0ea1678009ed387dd4ac930885901aae4218feffbc5a2dc65a91f9d021462d40`。[安装后核验](E:/ai-tool/StoneMark/.artifacts/d16/install-smoke-20261118-120615-8c9d6f35/logs/install-0.2-inspection.json)

卸载使用本轮 HKCU 登记的正常卸载程序，参数为 `/S /currentuser`。等待自复制卸载过程结束后，安装目录、卸载登记、桌面和开始菜单快捷方式、服务进程均已移除。项目源文件、`.stonemark` 数据库与对象、服务登记目录保留。[卸载及保留检查](E:/ai-tool/StoneMark/.artifacts/d16/install-smoke-20261118-120615-8c9d6f35/logs/uninstall-verification.json)

## 初版 Windows 候选

| 内容 | 记录 |
| --- | --- |
| 0.2.0 安装包 | [StoneMark-0.2.0-Setup-x64.exe](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/installer/StoneMark-0.2.0-Setup-x64.exe) |
| 文件大小 | 205100554 字节 |
| 安装包 SHA-256 | `9ccbfca40ea6be4849a260197e3295396ebe409a0dcf9f48cc739d4ab0ef5903` |
| 发行清单 | [release-manifest.json](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/release-manifest.json) |
| 清单 SHA-256 | `37f60aedfd1f2c5ca6ec1100a17060322f447bb11aa23d81e4053821b63f2243` |
| 构建环境 | Electron 45.3.3、electron-builder 26.18.0，打包原型运行时 Node 24.22.3。[构建环境记录](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/release-build-context.json) |
| 签名状态 | 未签名 Windows x64 候选 |

主代理逐项读取 1190 个解包发行文件与 1057 个 builder payload 文件，大小和 SHA-256 均符合相应清单。桌面代码、设置脚本、MCP 服务、随包 Node 和管道 helper 的关键哈希对应同次固定版本。

## 初版自动检查

初版生产源码的 172 个输入文件已固定。主代理在该版封存时逐项核对副本及当时工作区的大小和 SHA-256，均与清单一致。源码清单 SHA-256 为 `5d934f18fc397e8324815926429244addaa3ed646434a16569da09f3864adf94`。[源码清单](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/source-inventory.json)

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/current-final-typecheck.log) |
| `STONEMARK_D15_RUN_WINDOWS_PIPE=1 npm.cmd test` | 共 343 项，337 通过、6 跳过、0 失败。Windows 命名管道用例实际通过。[完整日志](E:/ai-tool/StoneMark/.artifacts/d16/current-final-freeze-fulltest.log) |
| `STONEMARK_D12_NATIVE_SMOKE=1 node --import tsx --test tests/ai-host-native.test.ts` | 首轮 Codex、Claude Code 通过，DSH 初始化请求超时。保留失败记录后复测，3 项全部通过、0 跳过。[首次日志](E:/ai-tool/StoneMark/.artifacts/d16/native-host-smoke.log) · [复测日志](E:/ai-tool/StoneMark/.artifacts/d16/native-host-smoke-retry.log) |
| `STONEMARK_PACKAGE_ROOT=<sealed>/current-app npm.cmd run package:win` | 构建和 Windows 解包退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/logs/package-win.log) |
| `node scripts/build-release.mjs --windows --app-root <sealed>/current-app/StoneMark-win32-x64/resources/app --output <sealed>/installer` | NSIS 安装包构建退出 0。[日志](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/logs/installer-build.log) |

全量检查跳过三项需显式启用的真实宿主探测、两项受当前 Windows 文件符号链接权限限制的用例，以及一项 Unix socket 用例。宿主专项另行实际运行。Codex 验证初始化和自有进程退出，Claude Code 验证无凭据下有界初始化结果，DSH 验证 Node 24 SDK 初始化与关闭。该专项使用隔离宿主资料目录，未提交在线模型任务。

## 初版安装预检与授权记录

初版 Windows 安装包通过了清单、来源与安装前冲突预检。此前默认沙箱创建安装器进程返回 `spawn UNKNOWN`，随后提权执行被自动审批拒绝，理由是需要用户直接授权真实安装、升级、卸载及注册表、快捷方式写入。该轮实际安装未完成。[该轮报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T04-55-12-526Z-28472-aa130d8f/verification.json)

用户已于 2026-11-18 明确选择「授权本次隔离安装验收」，覆盖隔离目录中的 0.1→0.2 安装升级、完整界面验收、当前用户注册表和快捷方式写入，以及结束后卸载测试程序并保留测试数据。该授权解除当时的审批阻塞，后续安装实测以 R4 记录为准。此前的具体命令、自动审批拒绝原文、预检结果及脚本哈希保留在审批记录中。[审批记录](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T04-55-12-526Z-28472-aa130d8f/approval-block.json)

初版验收脚本已固定，主代理当时核对源文件与副本 SHA-256 相同。主脚本为 `6cc1fcd471011a520093a36c627af4b887c1b8f8d85893e225194fc745da8cb5`，逻辑快照辅助脚本为 `5328b818a04dcab73914a3e050b9a3bc8e05af358edcbaa83aea2cf900bde6c5`。[初版脚本清单](E:/ai-tool/StoneMark/.artifacts/d16/sealed-0.2.0-final/qa-harness/qa-harness-manifest.json) 后续修正的回放断言及异步界面等待另行封存，该初版脚本不代表修后最终验收结果。

安装验收使用 Windows 11 x64 本机的独立目录、资料目录、管道和服务登记目录。Windows 正式签名、干净系统安装及真实宿主端到端交接的当前结果见本页 2026-11-19 专项记录。
