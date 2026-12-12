# StoneMark D03 Windows 验证记录

D03 在本地工作区服务上增加目录登记、HTML 导入、页面索引和工作区重定位。项目清单仍以 `stonemark.project.json` 保存，评审库和证据对象留在各工作区的 `.stonemark`。[开发计划](StoneMark-完整产品开发计划.md#2-工作包依赖及验收) · [项目目录约定](StoneMark-方案A详细软件架构设计.md#2-项目目录约定)

## 启动与操作

开发版在一个 PowerShell 终端启动工作区服务，再在另一个终端启动桌面。Windows 解包版运行同一目录下的 `StoneMark-Service.cmd` 和 `StoneMark.exe`。

```powershell
Set-Location 'E:\ai-tool\StoneMark'
npm.cmd run build
npm.cmd run service
```

```powershell
Set-Location 'E:\ai-tool\StoneMark'
npm.cmd start
```

1. 点「打开目录」，在系统目录选择器选择项目目录。已有清单时核对识别结果，再打开项目。普通 HTML 目录会列出候选页面，可选择默认入口并确认各页的模块归属。点「确认初始化」才会写入清单。
2. 项目树按模块列出页面和项目相对路径。搜索支持名称、相对路径和页面 ID。「刷新项目索引」重新读取当前磁盘清单，缺失的页面、资源或场景会指出具体路径。
3. 在「待登记页面」中选择候选，确认名称和所属模块。登记保留已有页面 ID 和清单扩展字段。清单在确认期间变化时，刷新后可根据新版本再登记。
4. 「已登记工作区」显示具体目录和工作区 ID。同一项目的两个工作树分别保存评审数据。移动工作区时应一并移动 `.stonemark`，再从原工作区条目点「重新定位」选择新目录。服务核对目标项目与评审库归属，匹配时沿用原工作区 ID。Windows 若提示文件正在使用，可退出工作区服务，移动完成后重新启动服务。

如果页面在原型中改名或移动，在清单中更新相对路径并沿用原页面 ID。外部新增清单条目在刷新后进入对应模块。已有项目的候选扫描覆盖声明的模块和约定的 `modules/` 目录。普通目录导入可将平铺根页登记在模块目录 `.` 下。

## Windows 验证

2026 年 11 月 17 日在 Windows x64 上运行。开发环境使用 Node.js `22.12.0` 和 Electron `45.3.3`。将本次的 `STONEMARK_PACKAGE_ROOT` 设为仓库内 `.artifacts/d03/package` 的绝对路径。运行既有 Windows 回归前，将 `STONEMARK_VERIFY_ROOT` 设为 `.artifacts/d03/regression` 的绝对路径。

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` 和 `npm.cmd run build` | 均退出 0。 |
| `npm.cmd test` | 退出 0，35 项通过，2 项跳过。覆盖导入、清单写入冲突、路径和目录联接防护、重定位及 D02 事务。 |
| `npm.cmd run package:win` | 退出 0。生成 [Windows x64 解包试包](../.artifacts/d03/package/StoneMark-win32-x64/)。 |
| `npm.cmd run verify:d02:windows` | 退出 0，8 项通过。用本轮试包回归 MCP 连接、开发版与试包的 R17/R18 回放、截图和系统浏览器入口。[回归 JSON](../.artifacts/d03/regression/windows-verification.json) |
| `node --experimental-sqlite --import tsx scripts/verify-d03-windows.ts` | 退出 0，24 项通过。从非项目工作目录启动包内服务和桌面，驱动桌面打开目录、取消和确认初始化、补登记、搜索、索引刷新及重定位。[桌面验收 JSON](../.artifacts/d03/windows-verification.json) |

桌面验收使用含中文和空格的临时目录。普通 HTML 的嵌套页面可选作默认入口。已有项目中取消另一个目录的导入后，原项目、搜索词和结果均保留。订单样例的两个副本使用不同工作区 ID，修改甲副本后，乙副本的页面和路径保持原样。

甲副本沿用 `orders.detail` 移动文件，补登记页面和外部新增条目都能在项目树找到。缺失的 `fixtures/review-success.json` 显示具体路径。停止原服务、移动目录并重启后，从桌面重定位，确认原工作区 ID、新路径和证据原始字节。[R18 索引截图](../.artifacts/d03/d03-index-1794905299507-345b6b06.png)

## 修改文件

- 共享清单与索引 `src/contracts/index.ts`、`src/contracts/project-index.ts`。
- 工作区服务 `src/workspace-service/project-index.ts`、`main.ts`、`client.ts` 和 `management-key.ts`。
- 桌面入口和界面 `src/desktop/main.ts`、`preload.cjs`、`shell.html`、`renderer.js` 和 `preview-server.ts`。
- 验证 `tests/project-index.test.ts`、`tests/workspace-d03.test.ts`、`scripts/verify.ts` 和 `scripts/verify-d03-windows.ts`。

## 验收边界

自动化为系统选择器预置隔离目录的返回值，之后通过实际 Windows 试包的控件和 IPC 完成操作。全量测试按平台跳过 Unix 套接字用例，因当前 Windows 权限跳过文件软链接用例。目录联接防护已实测。macOS 和系统目录选择器的人工操作待验证。

索引通过「刷新项目索引」读取磁盘上的当前清单。文件观察和固定修订按计划进入 D04。[开发计划](StoneMark-完整产品开发计划.md#2-工作包依赖及验收)
