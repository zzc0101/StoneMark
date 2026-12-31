# StoneMark（石标）

**StoneMark（石标）** 是一款面向本地 HTML 原型与界面设计的**本地评审、标注、流程录制与 AI 协同交付桌面工作台**（基于 Electron + TypeScript + Node.js 本地工作区服务 + MCP 协议）。

它让产品、设计与开发团队能够直接打开本机 HTML 原型目录，在固定修订上完成画布预览、元素级取证标注、交互流程录制回放，并将冻结证据通过 MCP 精准交接给 AI 编码助手（Codex / Claude Code / DSH / Antigravity）修改源码，再回到石标中进行修订对比与人工验收。

---

## 核心特性

- **工作台浮动画板与多视口预览**
  - 支持自适应、`桌面 1440×900`、`手机 390×844` 及自定义视口预览。
  - 原生裁剪容器承载浮动画板，支持 **`25%–300%` 全程零重排等比缩放**、以鼠标指针为锚点缩放（`Ctrl/⌘ + 滚轮`、`Alt + 滚轮`、空白画布区直滚、**抓手模式**直滚），以及空格/中键/空白区/抓手拖动平移与双击复位。
- **固定修订与演示基线**
  - 自动跟踪源文件变更并生成不可变修订快照，避免演示与评审过程中因文件保存导致上下文漂移；支持设置与一键恢复「演示基线（修订 + 入口页 + 场景）」。
- **精准标注与冻结证据**
  - 支持元素拾取、区域框选、整页标注、圈注/箭头/高亮/文字/笔迹/隐私遮盖以及悬停态快捷取证（`Ctrl/⌘ + Shift + K`），完整保存截图、目标定位信息、视口与修订上下文。
- **可信流程录制与独立回放**
  - 支持从入口页或当前现场录制真实用户交互流程，暂停/恢复/编辑检查点，并在独立隔离会话中回放验证目标可达性与断言结果。
- **Agent 统一绑定与 AI 交接（MCP）闭环**
  - 内置本地 stdio MCP 服务（9 个标准契约工具：`project_get_contract`、`project_get_context`、`review_list`、`review_claim_batch`、`review_get`、`evidence_get`、`flow_get`、`review_submit_fix`、`review_finish_attempt`）。
  - 支持 **Codex、Claude Code、DSH、Antigravity** 四个本机 Agent 自动检测与幂等绑定：全局唯一 Skill（`~/.agents/skills/stonemark-ui-workflow/SKILL.md`）+ 软链挂载 + 全局指令锚点入口 + MCP 配置去重写入；AI 按最终文件 SHA-256 提交修复回报后，在石标内完成修订对比与人工通过/退回。
  - 若本机尚未检测到任何 Agent，启动 Agent 执行时自动提醒，用户可随时在「设置 → Agent 接入」中手动同步或解绑。
- **独立分享与交付导出**
  - 支持本机只读评审窗口分享（可设有效期与随时撤销）、独立可运行原型 ZIP 导出、评审包导出及工作区完整备份/恢复。
- **首次运行产品引导与现代桌面体验**
  - 首次启动提供 3 步快速上手导览（可跳过，并可在设置中随时重新打开）。
  - 可折叠左侧导航栏（`204px` 展开 / `60px` 图标栏，记住偏好，窄窗自动收拢）与全高右侧工作区。
  - 支持**浅色 / 深色 / 跟随系统**主题、**简体中文 / English 实时切换**（含 Electron 顶部原生菜单栏同步）及叠石冷启动动画。

---

## 仓库目录结构

```text
StoneMark/
├── src/
│   ├── contracts/          # 共享数据契约与校验 Schema（Zod）
│   ├── desktop/            # Electron 桌面端主进程、预加载脚本、UI 壳层、视图与国际化
│   ├── workspace-service/  # 本地工作区常驻服务（SQLite、内容寻址对象库、Windows 命名管道/Unix Socket）
│   └── mcp-cli/            # 本地 stdio MCP 服务入口
├── ui-design/              # StoneMark 自身 19 页可交互 HTML 产品 UI 设计稿
├── samples/                # 内置演示原型样例（orders-r17 / orders-r18）
├── scripts/                # 构建、Windows 管道 helper、运行时准备、打包发行与验证脚本
├── release/                # electron-builder 与 Windows NSIS / macOS 发行配置
├── tests/                  # 单元与集成测试套件（node:test + tsx）
├── assets/                 # 品牌图标资源（及本地打包用运行时目录）
└── docs/                   # 产品设计、架构说明、使用说明与各阶段验收记录
```

---

## 快速开始

### 环境要求

- **Node.js**：`22.12+`（使用内置 `node:sqlite` 实验特性）
- **操作系统**：Windows 10/11 x64（完整支持命名管道与 NSIS 安装包）或 macOS 13+

### 安装依赖与本地运行

```bash
# 1. 安装依赖
npm install

# 2. 类型检查与构建（编译 TypeScript 与 Windows 命名管道 helper）
npm run typecheck
npm run build

# 3. 启动桌面端开发运行
npm start
```

### 运行测试

```bash
# 运行全部单元与集成测试
npm test
```

---

## 打包与 Windows 安装包构建

仓库中已通过 `.gitignore` 排除体积超过 100 MB 的三平台 Node.js 运行时二进制（`assets/runtimes/`）。如需构建独立原型导出能力或完整发行安装包，先拉取并校验官方 Node.js 运行时：

```bash
# 1. 下载并 SHA-256 校验三平台 Node.js 运行时资源到 assets/runtimes/
node scripts/prepare-runtimes.mjs
```

在 Windows PowerShell 中构建解包目录与 NSIS 安装包：

```powershell
# 2. 构建并解包 Windows x64 应用目录
$env:STONEMARK_PACKAGE_ROOT = ".artifacts/d16/current-app"
npm.cmd run package:win

# 3. 封装 Windows NSIS 安装程序（输出至 .artifacts/d16/ 下指定新目录）
node scripts/build-release.mjs --windows `
  --app-root ".artifacts/d16/current-app/StoneMark-win32-x64/resources/app" `
  --output ".artifacts/d16/release-local"
```

---

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run typecheck` | 运行 `tsc --noEmit` 静态类型检查 |
| `npm run build` | 编译 TypeScript 至 `dist/` 并构建 Windows 命名管道 helper |
| `npm start` | 以开发模式启动 Electron 桌面端 |
| `npm test` | 构建并运行 `tests/*.test.ts` 测试套件 |
| `npm run service` | 单独启动本地工作区服务 |
| `npm run mcp` | 启动本地 stdio MCP 服务入口 |
| `npm run package:win` | 构建并解包 Windows x64 目录产物 |

---

## 相关文档

- [使用说明](docs/StoneMark-使用说明.md)
- [首次引导与 Agent 统一绑定设计](docs/StoneMark-首次引导与Agent统一绑定设计.md)
- [产品功能与架构设计](docs/StoneMark-产品功能与架构设计.md)
- [方案 A 详细软件架构设计](docs/StoneMark-方案A详细软件架构设计.md)
- [本地评审详细交互设计](docs/StoneMark-本地评审详细交互设计.md)
- [页面与交互清单](docs/StoneMark-页面与交互清单.md)
