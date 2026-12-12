# 石标记 StoneMark 实现记录

> 本记录只描述当前仓库的实现进度、返工时间线和可复核证据。当前有效证据统一位于 `docs/verify/`；不再引用已经失效的历史产物目录。

## 时间线

### 2026-11-22 · P0–P5 初版

完成 P0–P5 初版实现：

- **P0 · 设计系统**：迁移界面令牌、控件、卡片、状态和浮层样式。
- **P1 · 产品壳与路由**：接入产品壳、哈希路由、顶栏、快捷键和命令面板。
- **P2 · 核心三屏**：完成工作台、标注、问题详情与对比等核心评审页面。
- **P3 · 项目与流程**：完成项目登记、归档、回收站、恢复、模板和流程入口。
- **P4 · 交接与交付**：完成交接、交付、只读 Viewer、撤销和过期提示。
- **P5 · 质量**：完成主题、焦点、减少动效和窄屏布局等质量收口。

初版结论由后续的 19 路由截图、原生窗口走查和全量测试稳定性证据复核，详见[验证结果](#验证结果)。

### 2026-11-23 · UI 返工三轮

围绕视觉回归连续返工三轮：

1. **第一轮**：修复窄列布局回归，补齐只读页外壳。
2. **第二轮**：校正对比页比例尺与差异呈现，统一禁用态样式。
3. **第三轮**：收口标注页主操作，使主操作层级与页面结构一致。

### 2026-11-24 · 演示重拍

在构建后重新拍摄演示证据，保留两种窗口目标尺寸：

- `present-window-1440.png`：1440×900。
- `present-window-2560.png`：2560×1440。

本次走查的构建时间为 **2026-11-24 19:35:46**（记录中按分钟记为 19:35）。文件、尺寸和采集方式见 [`docs/verify/manual-1795520132927/README.md`](verify/manual-1795520132927/README.md)。

### 2026-11-25 · 测试稳定性

调整测试等待窗口并做连续稳定性验证：

- `start()` 启动 deadline：**30s**（`30000ms`）。
- `stop()` 退出等待：**10s**（`10000ms`）。
- 全量测试连续五次通过，每次均为 **367 项：360 通过、7 跳过、0 失败**。

五连跑和最终类型检查、构建记录见 [`docs/verify/stability-20261125-121211.md`](verify/stability-20261125-121211.md)。

### 2026-11-26 · Windows 打包冒烟

执行 `npm run package:win` 产出 `.artifacts/d01/package/StoneMark-win32-x64/StoneMark.exe`（含内置 `workspace-service`、版本化 Windows 管道 helper 与随包 Node 运行时），并直接启动打包产物走通 10 步冒烟流程：

- 首次普通启动冒烟时发现 [src/desktop/main.ts](../src/desktop/main.ts) 中 `d05:verify-canvas-state` 被限制在 `if (d03Check)` 下，导致非测试参数启动时标注页捕获超时；已去掉该门控并重新构建打包。
- 随后补齐并复验了 4 项功能/桥接缺陷：接通只读分享 `d08:published-list`（`listPublishedReviews`）、接通导出后 `d14:open-export-folder`（`openExportFolder` 仅放行本次导出的真实文件）、修复全屏演示 `.c-present-screen` 底部预留高度避免 `WebContentsView` 遮挡控制条、修复工作台「在浏览器打开」对真实工作区修订号的调用。
- 同步完成了三批产品功能与交互收口：替换 4 处 Electron 不支持的 `window.prompt()` 为原生 `<dialog>` 弹窗（并新增 `d03:choose-directory` 目录选择）、补齐归档项目查看与取消归档、录制页挂载实时预览画布、清理导入/导出/项目管理无效控件、隐藏看板模式冗余分页条、收窄全局 `Esc` 回退范围；工作台补齐全页面下拉切换/前进后退/视口/场景/修订与演示基线/录制入口，标注页替换为真实取证与附件上传，问题详情新增评论与人工关联修订，流程回放支持查看失败截图与选定目标修订；将 AI 接入（MCP 配置、连接诊断、DSH 插件、一键宿主配置）直接融合进新版 `/settings?tab=ai` 与 `/handoff`，修复首页真实统计与最近动态，修复深色主题全路由样式与 Windows 主题保存文件重命名竞态，并清理了 `docs/verify/package/` 下历史失败目录。
- 重新打包后完整走通：打开项目 → 工作台 → 标注保存一条 → 看板 → 详情 → 对比通过 → 演示全屏 → 分享只读 → 导出 → 设置切深色（含原生 AI 接入、录制画布、深色首页与归档标签复核），14 张原生/合成截图与结构化结果见 [`docs/verify/package/20261126-package-smoke/README.md`](verify/package/20261126-package-smoke/README.md)。

## 验证结果

### 当前有效证据

| 验证项 | 结果 | 证据 |
| --- | --- | --- |
| 19 路由 UI 截图 | 通过；覆盖 19 个路由，1440×900 与 1280×800 各一张，共 38 张 PNG | [`docs/verify/ui/1795443385086/README.md`](verify/ui/1795443385086/README.md)、[`result.json`](verify/ui/1795443385086/result.json) |
| 原生界面走查 | 通过；包含工作台、演示、只读页和 1440/2560 两种演示窗口截图 | [`docs/verify/manual-1795520132927/README.md`](verify/manual-1795520132927/README.md) |
| 测试稳定性 | 通过；全量测试五连跑全绿 | [`docs/verify/stability-20261125-121211.md`](verify/stability-20261125-121211.md) |
| 打包冒烟 | 通过；`npm run package:win` 产出可运行 Windows 包（含 `workspace-service` 与 pipe helper），10 步全链路走通并留存 11 张 PNG 截图 | [`docs/verify/package/20261126-package-smoke/README.md`](verify/package/20261126-package-smoke/README.md)、[`result.json`](verify/package/20261126-package-smoke/result.json) |

### 最终命令

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，退出码 0 |
| `npm run build` | 通过，退出码 0 |
| `npm test` | 五连跑均通过：360 通过、7 跳过、0 失败；Windows 实际由 `npm.cmd test` 执行 |

`npm test` 每次运行都会先执行项目的 `pretest` 构建；上述结论以稳定性记录中的五次实际运行和最终检查为准。

## 已知限制

1. CDP 的 `Page.captureScreenshot` 无法拍到 Electron 的 `WebContentsView` 内容，因此不能把 CDP 截图当作完整的原生界面证据。
2. 演示截图是**窗口视图与预览 WebContentsView 的合成图**：窗口部分来自原生窗口 `capturePage`，预览部分来自 WebContentsView `capturePage`。这也是 `present-window-1440.png` 和 `present-window-2560.png` 的采集方式。

上述限制和采集方式均记录在 [`docs/verify/manual-1795520132927/README.md`](verify/manual-1795520132927/README.md)；不影响当前测试结论，但不能将合成图误称为单次 CDP 全窗口截图。

## 遗留问题

当前只保留视觉细节，不包含已修复的功能、稳定性或验证脚本问题：

1. 不同系统显示缩放、字体栅格化和滚动条实现可能造成文字基线、细线和间距的像素级差异，仍需按目标机器做最后人工校准。
2. 1280×800 窄列下的长标题、长文件名和状态文案仍可继续做间距与截断细调；当前不影响路由截图和交互验证。
3. 1440×900 与 2560×1440 演示合成图在窗口边缘、底部控制条、阴影和圆角的最后一像素对齐上仍有视觉微调空间；不涉及功能正确性。

## 回滚说明

本次变更只更新 `docs/StoneMark-实现记录.md`。若只回滚本次文档更新，恢复该文件的上一份备份或 Git 版本即可，不需要改动代码。

当前仓库的实现目录边界如下：

- `src/`：应用、桌面端、工作区服务和契约源码。
- `scripts/`：构建、打包和验证脚本。
- `tests/`：自动化测试。
- `assets/`：品牌、原型和运行时资源。
- `samples/`：演示项目和测试夹具。
- `docs/`：设计、实现记录和 `docs/verify/` 验证证据。
- `release/`：构建或发布输出，不作为源码回滚基线。
- `package.json`、`package-lock.json`、`tsconfig.json`、`tsconfig.build.json`：项目配置。

当前 checkout 没有可用的初始 Git 提交，也不存在旧记录中所写的 `.artifacts/stonemark-p0-p5/source-baseline/` 路径，因此不能把不存在的目录当作回滚源。若要回滚整套实现，必须使用外部备份、文件系统快照或另一个包含基线的 Git 分支；回滚前先关闭 石标记 和工作区服务，并只按上述源码、脚本、测试和配置目录恢复，保留 `assets/`、`samples/` 及所需的验证证据。
