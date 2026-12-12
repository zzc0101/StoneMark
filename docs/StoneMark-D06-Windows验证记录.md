# StoneMark D06 Windows 验证记录

D06 在工作台中运行固定修订的 HTML 原型。画布和系统浏览器各自建立预览会话，按用户选择打开该修订的入口和场景。工作区服务在本机回环地址提供只读文件，页面、样式、脚本和场景数据都来自同一修订。[架构设计](StoneMark-方案A详细软件架构设计.md#3-修订与预览) · [交互设计](StoneMark-本地评审详细交互设计.md#2-工作台布局)

## 操作

先启动 Windows 试包中的 `StoneMark-Service.cmd`，再打开同目录的 `StoneMark.exe`。进入项目后，选择修订和场景，点击「重新演示」。当画布中已有临时输入时，可取消重开并继续原会话，或确认从新入口开始。「系统浏览器」可以单独打开所选入口和场景，原画布仍保留当前页面和输入。

「随画布」让网页随工作台可用区域调整。选择「桌面」「移动」或输入自定义宽高，可以为原型指定固定的 CSS 视口。固定尺寸下，「适应窗口」和百分比调整的是显示比例。窗口或侧栏改变可用空间时，以画布显示的实际比例为准。

Electron 原生视口模拟分别接收网页要使用的宽高和画布显示比例。切回「随画布」后，同一个 `WebContentsView` 按当前画布的宽高重新布局，比例为 100%。[Electron WebContents 文档](https://www.electronjs.org/docs/latest/api/web-contents#contentsenabledeviceemulationparameters)

声明了测试场景的原型可读取页面 URL 中的 `stonemarkScenario`，再通过 `stonemark.project.json` 找到对应的 JSON 数据。项目内的跨页链接沿用当前场景以及自己的查询参数。选择「默认演示」时使用项目入口和原型自身的默认数据。[场景约定](StoneMark-方案A详细软件架构设计.md#22-浏览器场景约定)

## 文件变更

| 范围 | 文件与作用 |
| --- | --- |
| 工作台 | [shell.html](../src/desktop/shell.html)、[renderer.js](../src/desktop/renderer.js) 接入视口、显示比例、重新演示确认和浏览器入口。 |
| 桌面会话 | [main.ts](../src/desktop/main.ts)、[viewport.ts](../src/desktop/viewport.ts)、[preload.cjs](../src/desktop/preload.cjs)、[preview-input.cjs](../src/desktop/preview-input.cjs) 管理画布尺寸和预览权限。预览只报告发生过临时编辑，主进程由此提示用户确认重开。 |
| 只读资源 | [preview-server.ts](../src/desktop/preview-server.ts) 固定入口及场景，[workspace-service/main.ts](../src/workspace-service/main.ts) 校验入口和快照内的场景数据，[preview.test.ts](../tests/preview.test.ts) 覆盖会话规则。 |
| Windows 试包 | [package-win.mjs](../scripts/package-win.mjs) 装入原型预加载脚本，[verify-d06-windows.ts](../scripts/verify-d06-windows.ts) 验证打包后的服务、桌面会话及系统浏览器。 |
| 回归入口 | [verify.ts](../scripts/verify.ts)、[verify-d03-windows.ts](../scripts/verify-d03-windows.ts)、[verify-d04-windows.ts](../scripts/verify-d04-windows.ts)、[verify-d05-windows.ts](../scripts/verify-d05-windows.ts) 支持写入 D06 的独立证据目录。 |

## Windows 验证

2026 年 11 月 17 日在 Windows x64 上执行。开发环境使用 Node.js `22.12.0`，桌面试包使用 Electron `45.3.3`。复跑时把 `STONEMARK_PACKAGE_ROOT` 设为仓库内 `.artifacts/d06/release-candidate` 的绝对路径。

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | 通过。 |
| `npm.cmd run build` | 构建 TypeScript 和 Windows 命名管道程序通过。 |
| `npm.cmd test` | 43 项通过，2 项跳过，0 项失败。当前进程创建文件软链接返回 `EPERM`，Unix 传输用例跳过 Windows。 |
| `npm.cmd run package:win` | 通过，生成 [Windows x64 试包](../.artifacts/d06/release-candidate/StoneMark-win32-x64/)。 |
| `node --experimental-sqlite --import tsx scripts/verify-d06-windows.ts` | 44 项检查和 1 项 F6 键盘诊断通过。[D06 实机报告](../.artifacts/d06/windows-verification-1794924993505-0cadff80.json) |
| `npm.cmd run verify:d02:windows` | 8 项通过。[D02 回归报告](../.artifacts/d06/regression/windows-verification.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d03-windows.ts` | 24 项通过。[D03 回归报告](../.artifacts/d06/d03/windows-verification.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d04-windows.ts` | 26 项通过。[D04 回归报告](../.artifacts/d06/d04/windows-verification-1794924052109-cbcfc38ea4.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d05-windows.ts` | 独立回归停在画布鼠标点击。预览可见且链接命中，页面捕获层未收到自动化指针事件。[D05 回归报告](../.artifacts/d06/d05/windows-verification-1794925262617-72f5b889.json) |

回归分别使用 `.artifacts/d06/regression`、`.artifacts/d06/d03`、`.artifacts/d06/d04` 和 `.artifacts/d06/d05` 的绝对路径作为 `STONEMARK_VERIFY_ROOT`。在同一验证环境复跑已有的 D05 试包时，窗口缩窄后画布宽度为 580，原型宽度仍为 826，验收在点击前的尺寸检查处停止。[D05 旧包对照](../.artifacts/d06/d05/windows-verification-1794925384769-bd8681ff.json)

实机测得桌面 1440×900、移动 390×844、自定义 640×480。桌面 50% 和自定义 25% 的显示比例使用各自固定的 CSS 宽高。在 760×620 的窗口切回「随画布」，网页、原生预览视图和工作台画布均为 403×393。侧栏折叠和缩窄窗口后，活动会话中的详情页、表单输入和滚动位置继续保留。新修订发布后，原画布仍从 R1 读取资源。[工作台截图](../.artifacts/d06/workbench-a-1794924993505-0cadff80.png) · [原型详情截图](../.artifacts/d06/d06-detail-scene-1794924993505-0cadff80.png)

应用重启后自动打开 R2，可从「打开演示基线」回到 R1 的入口和场景。取消重新演示保留 R1 画布的输入，确认后从 R2 的「详情入口场景」重新开始。系统浏览器打开了与画布匹配的工作区、修订、场景和入口，画布中已填写的文本保留。原型渲染中检查了桌面桥接和 Node 全局对象的隔离。

同一试包还实测了从长页点击进入详情、后退到长页、前进到详情。浏览器历史操作沿用原生预览会话。[跨页与浏览器历史实测](../.artifacts/d06/windows-verification-1794923939082-05a50036.json)

macOS 尚待实机验收。
