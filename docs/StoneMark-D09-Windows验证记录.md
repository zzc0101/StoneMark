# StoneMark D09 Windows 验证记录

## 操作

工作台提供「从入口开始」与「从当前现场补录」两种录制起点。从入口开始会按当前选定的修订、合法入口和场景打开干净会话。补录会保留当前现场，并在流程中标明起点无法完整重建。

录制期间可暂停、继续和停止。切到标注时，原型采集暂停，关闭标注后恢复此前的录制状态。表单步骤使用可编辑的示例值，工作台操作和图像批注分别保存。

在「已保存流程」中可以修改流程名称、步骤顺序、页面、示例值、等待和检查点，关联已保存的证据。编辑按版本保存，自动保存的草稿可以在重开应用后继续编辑。

## 文件变更

| 范围 | 文件与作用 |
| --- | --- |
| 契约与存储 | [recorded-flows.ts](../src/contracts/recorded-flows.ts)、[database.ts](../src/workspace-service/database.ts)、[main.ts](../src/workspace-service/main.ts)、[client.ts](../src/workspace-service/client.ts) 定义与保存流程，迁移已有工作区数据库。 |
| 原型采集 | [preview-input.cjs](../src/desktop/preview-input.cjs)、[recording-runtime.ts](../src/desktop/recording-runtime.ts)、[main.ts](../src/desktop/main.ts) 校验活动画布与事件来源，串行保存步骤并管理录制状态。 |
| 工作台 | [flow-panel.js](../src/desktop/flow-panel.js)、[shell.html](../src/desktop/shell.html)、[renderer.js](../src/desktop/renderer.js)、[preload.cjs](../src/desktop/preload.cjs) 提供录制控制和流程编辑，协调取证与演示会话。 |
| 验证 | [workspace-d09.test.ts](../tests/workspace-d09.test.ts)、[recording.test.ts](../tests/recording.test.ts)、[verify-d09-windows.ts](../scripts/verify-d09-windows.ts) 验证流程存储、事件处理和真实 Windows 试包。 |

## 审查与定向验证

2026 年 11 月 18 日，录制运行层的 6 项定向测试通过，实际执行命令为 `node --import tsx --test tests/recording.test.ts`。`npm.cmd run typecheck`、`node --check src/desktop/preview-input.cjs` 和 `node --check src/desktop/flow-panel.js` 通过。

审查后修复了快速切换流程时旧保存回包覆盖新编辑内容的问题。切换前等待当前保存，保存失败时保留编辑器。保存回包核对工作区、流程和编辑器会话。编辑稳定目标 ID 时同步定位记录。

复选框和单选框通过可信的 `change` 事件即时记录最终状态。导航采集与存储契约统一检查凭据字段。

## Windows 实机验收

2026 年 11 月 18 日，固定试包的真实业务链通过 48 项检查。报告为 `status=passed`，包含目录打开、R1 订单列表入口、审核失败场景、可信跨页点击、打开审核弹窗、可信填写、标注暂停和恢复、证据关联、变量、等待、步骤重排、保存流程，以及服务和桌面重启后从列表重新打开编辑器。录制流程和操作前后的页面视口均为 826 × 610 CSS 像素。[整段验收报告](../.artifacts/d09/run-1794950936634-36980-73af4d67bd/verification.json)

原型按钮的 Enter 测试输入补全为 `rawKeyDown`、回车 `char`、`keyUp` 序列后，实际产生了 `isTrusted=true` 的点击并打开弹窗。填写步骤产生可信 `input`，采集结果使用示例输入。在编辑器中将填写值改为 `{{原因}}`，新增 250 毫秒等待，再用「上移」将等待排到检查点之前。保存的流程为 6 步，保留入口、修订、场景和证据关联。

试包位于 `.artifacts/d09/native-input-char-fix/StoneMark-win32-x64`，从此前固定包复制，仅替换编译后的测试输入模块。清单记录了原包来源和文件指纹，输入模块 SHA-256 为 `4dc8e11435434b9776389f094560f37bad145e9a861bc7bea43469beeb3dc04d`。[试包清单](../.artifacts/d09/native-input-char-fix/package-manifest.json)

重启后的列表验收等待目标流程行加载完成，再点击进入编辑器。早期脚本在对话框打开后立即检查列表，误将异步加载期间的空内容判为失败。辅助双帧采样在 400 毫秒内未完成，报告保留了窗口可见状态及实际 DOM 结果。

清单 SHA-256 为 `74ee382e91a409dd5e8c2816f2df75f35d0d8bbe19fbb2a17eecf2621ed4d7d7`。macOS 实机验收尚待目标环境。

## D16 成品回归

安装后验收发现显式入口不同于项目或场景默认入口时，数据库会误拒录制。已统一显式入口契约，保留页面登记、冻结 HTML 文件、场景固定数据、锚点冻结及版本校验。自动保存失败时显示实际暂停原因，恢复后的完整状态清除旧错误。相关数据库、录制及界面行为回归纳入 D16 的 44 项定向测试和 R3 全量检查；安装后的最终结果见 [D16 验证记录](E:/ai-tool/StoneMark/docs/StoneMark-D16-Windows验证记录.md)。

R4 实际安装包已通过三条可信跨页录制及完整回放代表链：`orders.list/null`、`orders.detail/null`、`orders.detail/review-failure`。第三条的显式入口与场景默认的 `orders.list` 不同。三条流程均通过界面保存为 `saved`，各自的持久回放均为 `passed`、1/1 步通过，工作区、修订、入口及场景元组保留。主代理已读取对应运行记录。[R4 代表链报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-29-45-786Z-17732-739a9205/verification.json) 该轮总体随后因备份恢复自动关闭面板后的脚本重复点击而失败，完整验收状态按 D16 单独记录。

最终 R4 可见窗口整体验收 140/140，再次完成三条录制及持久回放，后续备份、合并、故障恢复和卸载保留均通过。主代理独读本轮三份运行的 `runId`、冻结元组、全部步骤及 `passed` 终态。[最终同轮报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/verification.json)
