# StoneMark D10 Windows 验证记录

2026 年 11 月 18 日，在 Windows x64 上使用独立测试目录、工作区服务、用户配置目录和真实 Windows 试包执行。

## 操作入口

工作区工具栏的「独立回放」打开流程选择。选中已保存流程后，可以选择目标修订、填写示例变量，并执行完整流程或单步回放。变量支持 `{{订单号}}` 这样的名称。

回放使用独立 Chromium 会话，沿流程保存的入口、场景和视口运行。结果显示各步状态、期望、实际状态、耗时和失败截图。工具栏可以重新打开运行结果或停止正在等待的回放。

## 实际结果

[联合验收报告](../.artifacts/d10/run-1794939465159-4556-446d150c72/verification.json)的 48 项检查全部通过。

| 验收场景 | 实际结果 |
| --- | --- |
| 从真实项目面板打开 | 工作区服务与画布身份一致，R1 订单列表使用审核失败场景。 |
| 从工具栏进入回放 | 选择已保存流程，切换目标修订并填写变量后启动。 |
| R1 流程在 R2 回放 | 五步通过，详情页沿稳定页面 ID 找到移动后的路径，审核弹窗和填写值保留。 |
| R1 失败复现 | 在弹窗可见性检查处失败，保存已执行步骤与现场 PNG，并显示失败原因。 |
| 目标缺失与歧义 | 分别停在对应步骤，保存结果。 |
| 单步执行 | 每次执行后保存步骤结果，可以继续完成流程。 |
| 固定视口 | 实际 CSS 尺寸分别精确匹配 1280 × 720 和 1600 × 1000。 |
| 主画布保留 | 所有回放完成后，原 R1 的 URL、修订、审核弹窗、输入和滚动位置保持。 |
| 等待期间停止 | 回放停止并持久化当前步骤的停止状态。 |
| 关闭与重启 | 正常关闭工作台后，服务仍可读取停止结果。重启服务和桌面后，历史列表与详情可读。 |

## 构建与检查

| 命令 | 结果 |
| --- | --- |
| `npm.cmd run typecheck` | 冻结试包源码检查通过。 |
| `node --import tsx --test tests/replay.test.ts tests/recording.test.ts` | 18 项通过。 |
| `node --import tsx --test tests/replay-ui.test.ts` | 3 项通过。 |
| `node --experimental-sqlite --import tsx --test tests/workspace-d10.test.ts tests/workspace-d09.test.ts tests/workspace-d08.test.ts tests/workspace-d07.test.ts tests/contracts.test.ts` | 29 项通过。 |
| 修改的桌面 JS/CJS 的 `node --check` | 通过。 |
| `npm.cmd run package:win` | Windows x64 试包生成成功。 |
| `node --import tsx scripts/verify-d10-windows.ts` | 最终联合验收通过，48 项检查全部通过。 |

固定试包位于 `.artifacts/d10/verified/StoneMark-win32-x64`。[包文件清单](../.artifacts/d10/verified/package-manifest.json)记录构建时间、应用主进程、回放模块、服务及静态界面的 SHA-256。

## 审查后修复

首次实测发现独立窗口在首次页面加载前启用设备仿真会使桌面进程失去响应。初始化调整为先建立可用渲染帧，再启用仿真和加载固定修订。目标页面加载与跨页导航后重新应用视口，并等待实际 CSS 尺寸匹配。所用 Electron 版本的原生仿真实现依赖渲染视图已经存在。[Electron v45.3.3 源码](https://github.com/electron/electron/blob/v45.3.3/shell/browser/api/electron_api_web_contents.cc#L3570)

同时修复了回放等待期间停止按钮不可用、查看历史覆盖活动运行、旧保存响应覆盖新编辑内容、复选框重复操作，以及跨修订回放被数据校验拒绝的问题。结果保存使用版本校验和待确认快照，提交结果未知时先核对同一份内容。

## 后续回归

并行开发 D11 时的一次全量测试记录了 91 项，其中 84 项通过、5 项失败、2 项跳过。四项失败来自旧版本迁移夹具保留新增表，另一项来自修订扫描测试按固定 100 毫秒等待。[首次全量日志](../.artifacts/d10/full-test-run.log)

迁移夹具已恢复为对应旧版本的真实表结构。扫描测试改为等待修订发布回调并关闭在途扫描。D11 随后的 `npm.cmd test` 实际退出码为 0，共 101 项、99 项通过、0 项失败、2 项跳过。[修复后全量日志](../.artifacts/d11/full-test-run.log)

D10 当时的主画布准备操作用于验证回放隔离。后续 D09 已完成 48 项可信输入录制整段验收，结果见 [D09 验证记录](E:/ai-tool/StoneMark/docs/StoneMark-D09-Windows验证记录.md)。

D16 安装回归另修复了显式流程入口不同于场景默认入口时的存储限制，允许合法的入口、场景组合；回放目标仍须包含对应 HTML 文件和场景固定数据。完整回放验收按本次运行 ID 核对持久化终态和全部步骤结果，结果见 [D16 验证记录](E:/ai-tool/StoneMark/docs/StoneMark-D16-Windows验证记录.md)。

R4 安装后的默认入口、无场景自定义入口及带场景自定义入口三条代表链已实际保存并回放，三份持久运行均为 `passed`、1/1 步通过。独立回放的真实 `BrowserWindow.webContents` 身份及高位本机端口也通过核验。[R4 代表链报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-29-45-786Z-17732-739a9205/verification.json) 该轮总体在后续备份恢复后的脚本重复关闭面板处失败，未据此标记 D16 全部通过。

最终 R4 可见窗口整体验收为 140/140。三条流程的持久回放再次全部通过，独立窗口 ID、WebContents ID、实际跨页 URL 和本次 flow/run 身份对应，后续恢复及卸载保留均通过。[最终同轮报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/verification.json)

## 文件变更

| 范围 | 文件 |
| --- | --- |
| 共享契约 | `src/contracts/replay-runs.ts` |
| 存储与服务 | `src/workspace-service/database.ts`、`main.ts`、`client.ts` |
| 独立回放 | `src/desktop/replay-runtime.ts`、`replay-desktop.ts`、`main.ts` |
| 工作台 | `src/desktop/replay-panel.js`、`flow-panel.js`、`preload.cjs`、`renderer.js`、`shell.html` |
| 打包与验证 | `scripts/package-win.mjs`、`verify-d10-windows.ts`、`tests/replay.test.ts`、`replay-ui.test.ts`、`workspace-d10.test.ts` |
