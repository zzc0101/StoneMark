# StoneMark D05 Windows 验证记录

D05 把项目首页和评审工作台接入现有 Electron 桌面入口。工作台左侧是模块与页面，中央运行固定修订的原型，右侧是可独立折叠的问题栏。顶部提供当前页、前进后退、修订、场景和系统浏览器入口。沿用石标已有的图标和配色。

## 操作

先启动 `StoneMark-Service.cmd`，再打开同目录的 `StoneMark.exe`。在首页点击「打开项目」或选择最近打开过的项目。目录位置失效时，可以从已登记工作区重新定位。最近项目保存在桌面端的用户配置目录，显示项目名、当前登记路径和最近打开时间。

完成首次扫描后，工作台从最新修订的入口加载。可通过左侧项目树搜索并打开页面，也可以操作画布中网页自己的链接。顶部显示当前页面和实际运行的修订。使用「重新演示」可按所选修订和场景开启新会话。「项目详情」可检查资源、刷新索引、补登记页面及查看修订变更。

左右侧栏可以独立收起。返回项目首页后，点击「返回工作台」可以继续原会话。按 `F6` 可在工作台和原型画布之间切换焦点，Windows 上按 `Ctrl+O` 可打开项目目录选择器。

问题栏提供工作台入口和空态。真实项目的视口与浏览器预览验收在 D06 继续，问题处理与录制分别在 D07–D08 和 D09 接入。

## 文件变更

| 范围 | 文件与作用 |
| --- | --- |
| 布局与交互 | [shell.html](../src/desktop/shell.html) 和 [renderer.js](../src/desktop/renderer.js) 实现首页、项目树、画布区域、项目详情和工具栏。 |
| 桌面会话 | [main.ts](../src/desktop/main.ts) 和 [preload.cjs](../src/desktop/preload.cjs) 同步画布边界、页面历史和键盘操作。[recent-projects.ts](../src/desktop/recent-projects.ts) 保存最近打开时间。 |
| Windows 验收 | [verify-d05-windows.ts](../scripts/verify-d05-windows.ts) 驱动打包后的桌面端。[verify.ts](../scripts/verify.ts)、[verify-d03-windows.ts](../scripts/verify-d03-windows.ts) 和 [verify-d04-windows.ts](../scripts/verify-d04-windows.ts) 将本轮回归输出到 D05 的独立目录。 |

## Windows 验证

2026 年 11 月 17 日在 Windows x64 上执行。开发环境使用 Node.js `22.12.0`，桌面试包为 Electron `45.3.3`。复跑 D05 与 D02 时，把 `STONEMARK_PACKAGE_ROOT` 设为仓库内 `.artifacts/d05/deliverable` 的绝对路径。D03 与 D04 回归使用包含工作台修复的 `.artifacts/d05/workbench-package`，随后交付包加入了 F6 的处理。

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | 退出 0。 |
| `npm.cmd run build` | 退出 0。 |
| `npm.cmd test` | 43 项通过，2 项跳过，0 项失败。 |
| `npm.cmd run package:win` | 退出 0，生成 [Windows x64 试包](../.artifacts/d05/deliverable/StoneMark-win32-x64/)。 |
| `npm.cmd run verify:d02:windows` | 8 项通过。覆盖工作区与 MCP 连接、R17/R18 独立回放、截图和系统浏览器入口。[D02 回归报告](../.artifacts/d05/regression/windows-verification.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d03-windows.ts` | 24 项通过。覆盖普通 HTML 导入、取消和登记、两个工作树隔离、索引与证据重定位及内置演示。[D03 回归报告](../.artifacts/d05/d03/windows-verification.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d04-windows.ts` | 26 项通过。覆盖自动冻结、场景与页面固定、变更面板、历史修订和服务重启恢复。[D04 回归报告](../.artifacts/d05/d04/windows-verification-1794913460455-b526678fbe.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d05-windows.ts` | 最终包 30 项通过。覆盖原生画布边界、项目树导航、前进后退、修订固定、键盘操作及两工作区的切换和恢复。[D05 验收报告](../.artifacts/d05/windows-verification-1794913599032-440dba13.json) |

将窗口内容宽度从 1100 缩至 760 个设备无关像素后，原型与画布宽度一致，详情页、已填写的文本及滚动位置保留。监听服务报出 R2 时，原画布仍停在 R1。验证还覆盖 `Ctrl+O` 打开项目入口、`Enter` 激活树项，以及 `F6` 从首页回到工作台并将焦点交给可见的展开页面树按钮。由画布按 F6 返回工作台的方向未独立实测。[最近项目截图](../.artifacts/d05/home-recent-a-1794913599032-440dba13.png) · [原型预览截图](../.artifacts/d05/preview-a-detail-1794913599032-440dba13.png)

D02、D03 和 D04 回归分别使用 `.artifacts/d05/regression`、`.artifacts/d05/d03` 与 `.artifacts/d05/d04` 的绝对路径作为 `STONEMARK_VERIFY_ROOT`。D03 验收在故意停止并重启服务时观察到短暂的服务初始化及过期修订请求日志。最终完成重定位并切回 R18 内置演示，桌面进程正常，渲染端无未处理异常。

全量测试需要可访问本机回环、命名管道和文件链接的执行环境。Windows 跳过 Unix 域套接字用例，当前系统权限下也跳过文件软链接用例。macOS 尚待实机验证。
