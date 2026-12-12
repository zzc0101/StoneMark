# StoneMark D08 Windows 验证记录

## 操作

从工作台的问题栏打开「问题管理」，可按状态筛选、查看原证据和处理历史。在已保存的草稿或退回项中勾选本轮反馈，选择宿主并创建反馈批次。提交使用当时保存的版本，条目和原证据随批次保存。

从「反馈批次」查看领取进度、实际开始修订、逐项回报和复验修订。已确认结束的尝试释放后，可沿用同一批次继续剩余项。收到修改回报后，服务按文件哈希或删除状态查找实际冻结的修订。

待复验项可以打开关联修订、评论、通过或带原因退回。等待修订时，可说明理由并人工关联实际版本，或回到待继续。重新定位保留原证据，并将确认的新目标记录到原批次。

## 文件变更

| 范围 | 文件与作用 |
| --- | --- |
| 契约与存储 | [review-feedback.ts](../src/contracts/review-feedback.ts)、[database.ts](../src/workspace-service/database.ts) 定义状态、反馈批次与历史，迁移已有工作区数据库并处理单次有效领取、回报幂等和修订匹配。 |
| 服务与桌面 | [main.ts](../src/workspace-service/main.ts)、[client.ts](../src/workspace-service/client.ts) 和 [desktop/main.ts](../src/desktop/main.ts) 校验工作区及私有管理操作，提供批次、问题和受限证据读取。 |
| 工作台 | [feedback-panel.js](../src/desktop/feedback-panel.js)、[shell.html](../src/desktop/shell.html)、[renderer.js](../src/desktop/renderer.js)、[preload.cjs](../src/desktop/preload.cjs)、[review-editor.js](../src/desktop/review-editor.js) 接入勾选、批次详情、评论、复验和原证据。 |
| 验证 | [workspace-d08.test.ts](../tests/workspace-d08.test.ts) 和 [verify-d08-windows.ts](../scripts/verify-d08-windows.ts) 验证状态事务及打包后的用户入口。 |

## Windows 实机验证

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | 通过。 |
| `npm.cmd test` | 56 项通过，2 项跳过，0 项失败。 |
| `npm.cmd run package:win` | 通过。[Windows x64 试包](../.artifacts/d08/verified/StoneMark-win32-x64/) |
| `node --experimental-sqlite --import tsx scripts/verify-d08-windows.ts` | 15 项检查通过。[实机报告](../.artifacts/d08/1794930931849-31792-2e54d45d60/verification.json) |

在复制的订单工作区创建三个已保存草稿，通过工作台勾选两项并建立批次。两次并发领取只有一个有效尝试，相同请求重试得到原结果。一项修改真实文件后，回报关联到 R2，另一项在结束原尝试后可以沿用批次继续。原尝试迟到的新回报被拒绝。

工作台显示 R1 原证据和 R2 复验修订，并保存了人工通过原因和评论。关闭问题面板再打开时，这些结果仍可读取。[工作台截图](../.artifacts/d08/1794930931849-31792-2e54d45d60/d08-workbench.png)

本次使用本地服务客户端模拟外部 AI 的领取与回报。真实宿主交接在 D11、D12 接入；macOS 尚待实机验证。
