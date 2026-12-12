# StoneMark D07 Windows 验证记录

## 操作

在已登记的工作区打开原型。点击「标注」可在当前画面选元素、文字、区域或整页。在需要保留悬停菜单等瞬间状态时，使用「快捷取证」或 `Ctrl+Shift+K`。工作台在显示编辑器前截取原型当前帧，关闭编辑器后可继续原会话。

在证据图上可加圈框、箭头、文字、高亮、笔迹和不透明遮盖。填写「想怎么改」后保存草稿，可附上实际表现、严重程度、复现步骤和文件。草稿与附件通过工作区服务保存。

在问题栏打开草稿可以复看证据。定位能确认唯一目标时，画布会滚动并显示目标。目标缺失或存在歧义时，可打开原证据并在当前修订手工确认新目标。确认记录包含实际修订和页面，原证据保留。

## 文件变更

| 范围 | 文件与作用 |
| --- | --- |
| 工作台 | [shell.html](../src/desktop/shell.html)、[renderer.js](../src/desktop/renderer.js)、[preload.cjs](../src/desktop/preload.cjs) 和 [review-editor.js](../src/desktop/review-editor.js) 接入编辑器、取证入口、草稿列表和图像操作。 |
| 桌面会话 | [main.ts](../src/desktop/main.ts)、[review-dom.ts](../src/desktop/review-dom.ts) 和 [review-runtime.ts](../src/desktop/review-runtime.ts) 保存活动画布的像素和定位信息，校验编辑会话、附件和重定位。 |
| 工作区 | [review-drafts.ts](../src/contracts/review-drafts.ts)、[database.ts](../src/workspace-service/database.ts)、[main.ts](../src/workspace-service/main.ts) 和 [client.ts](../src/workspace-service/client.ts) 定义草稿与附件结构，迁移已有数据库并处理并发保存。 |
| 验证 | [workspace-d07.test.ts](../tests/workspace-d07.test.ts)、[review-runtime.test.ts](../tests/review-runtime.test.ts)、[verify-d07-windows.ts](../scripts/verify-d07-windows.ts) 和 [package-win.mjs](../scripts/package-win.mjs) 覆盖数据迁移、定位规则与打包后的工作台。 |

## Windows 实机验证

| 命令 | 实际结果 |
| --- | --- |
| `npm.cmd run typecheck` | 通过。 |
| `npm.cmd test` | 51 项通过，2 项跳过，0 项失败。 |
| `npm.cmd run package:win` | 通过。[Windows x64 试包](../.artifacts/d07/deliverable/StoneMark-win32-x64/) |
| `node --experimental-sqlite --import tsx scripts/verify-d07-windows.ts` | 15 项通过，包含取证快捷键诊断。用打包后的桌面和服务，从真实工作台打开审核弹窗、保留输入、选中提交按钮、保存遮盖后的草稿并重启恢复。[实机报告](../.artifacts/d07/windows-verification-1794928813740-762a1524.json) |

订单样例的详情页截得 1239×977 像素的证据图。保存记录包含 R1、`orders.detail`、预览宽高和 `review.submit` 定位。重启工作区服务和桌面后，问题栏可再次打开并编辑原草稿。数据库测试覆盖已有数据迁移、附件大小校验、保存冲突，以及重新定位时保留原证据。[标注编辑器](../.artifacts/d07/review-editor-evidence-1794928813740-762a1524.png) · [重启后编辑](../.artifacts/d07/restarted-review-draft-editable-1794928813740-762a1524.png)

## D16 安装包补充验收

2026 年 11 月 18 日，R4 的实际 0.1→0.2 安装升级后，悬停快捷取证、缺失和歧义目标识别、查看原证据及人工重新定位保存均通过。原证据保留在 R3；目标缺失修订为 R4、歧义修订为 R5，人工确认后的重新定位指向 R5 的 `d16-relocation-target`，原证据修订没有改写。候选点击命中可见按钮，并在截图画布上绘制了本次选区。[该轮报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-12-07-972Z-5700-8e1a8123/verification.json)

主代理目检实际保存的悬停证据图，绿色菜单及菜单文字可见。[原始证据图](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T08-12-07-972Z-5700-8e1a8123/F03-hover-evidence.png) 该轮整体验收随后在 F05 的脚本回放窗口采样处失败，D07 通过范围与总体状态分开记录。R4 安装后的 16 个关键文件已与封存包逐项核对相符。最终整体验收见 [D16 验证记录](E:/ai-tool/StoneMark/docs/StoneMark-D16-Windows验证记录.md)。macOS 尚待实机验证。

R4 最终可见窗口整体验收为 140/140，本轮再次完成上述悬停、原证据及重新定位流程，后续恢复、重启和卸载保留也通过。[最终同轮报告](E:/ai-tool/StoneMark/.artifacts/d16/run-2026-11-18T10-09-38-783Z-16328-3d2e2e40/verification.json) 主代理已目检本轮保存的悬停菜单证据，并核对原生连接的父窗口可见状态。
