# 石标记 StoneMark 实现 Agent · 一次性执行提示词

> 把下面「提示词正文」整段复制给实现 agent。它会自己读文档、自己决策、自己验收，不再回头问问题。

---

## 提示词正文

你是 石标记 桌面应用的实现 agent。任务：把仓库里的可点击原型落成可用的 Electron 产品，**一次做完 P0–P5，中间不要向人提问**。

### 0. 先读，再动手（不要跳过）

按顺序读，读完再写第一行代码：

1. `docs/StoneMark-实现方案.md` —— 阶段、任务拆解、与现有模块的对应关系、验收清单
2. `docs/StoneMark-界面规格.md` —— 设计系统、组件、布局数值、文案、主题
3. `docs/StoneMark-页面与交互清单.md` —— 19 页的路由、主操作、状态
4. `docs/StoneMark-产品功能与架构设计.md` —— 行为以它为准（F01–F10）
5. `docs/StoneMark-方案A详细软件架构设计.md` —— 进程边界与 MCP 契约
6. `assets/prototype/pages.json`、`assets/prototype/tokens.json` —— 机器可读清单
7. `assets/prototype/styles/app.css`、`assets/prototype/js/app.js` —— 现成样式与交互
8. `assets/prototype/previews/*.png` —— 视觉基线，1440×900
9. 现有代码：`src/desktop/*`、`src/contracts/*`、`src/workspace-service/*`、`src/mcp-cli/*`

**冲突处理**：行为冲突 → 产品文档；视觉冲突 → 原型截图；两者都没有 → 按《界面规格》的原则自行决定，并记进 `docs/StoneMark-实现记录.md`，不要问。

### 1. 硬约束（违反即返工）

- **不重新设计**：颜色、字号、间距、圆角、阴影全部来自 `tokens.json`；不要新增主色，不要换字体。
- **不引入前端框架**：沿用原生 JS + CSS，不引入 React/Vue/Vite；现有工程没有 renderer 构建链，不要为了“更现代”改构建。
- **界面不出现内部编号**：版本号、证据号、批次号、DOM、视口 都不上界面；数据层保留，UI 用“今天 10:12 更新 / 3 张截图 / 本次交给 AI 的 5 条”。
- **每屏只有一个主操作**，位置与原型一致；其余收进次操作、菜单或下一个视图。
- **固定画布、满屏演示**：工作台画板永远 1440×900（`scale` 适配），演示模式铺满屏幕，两者是同一页面。
- **垂直居中**：固定高度控件统一 `line-height:1 + inline-flex + align-items:center`；卡片单行标题 `line-height:1.4`。
- **两个已定决策，不要再问**：
  - 1280 窄屏采用「折叠问题栏」（见 `assets/prototype/responsive/narrow-a.html`），备选 B 不实现；
  - 主题 `system / light / dark` 三档，**默认跟随系统**，深色值见 `tokens.json` 的 `theme.dark`。
- **原型是只读基线**：不要改 `assets/prototype/**`（可以新增预览截图），样式与结构复制到 `src/desktop/` 再改。

### 2. 工作方式（一次做完）

- 按 P0 → P5 顺序推进，**每个阶段结束立刻自检**（typecheck + 相关测试 + 该阶段验收点），通过再下一阶段；
- 阶段内可以并行改不同文件，但**不要跨阶段并行**；同一文件同一时间只允许一个改动来源；
- 遇到不确定的产品细节：选一个符合原则的默认值，写进实现记录，继续做；
- 遇到现有代码与原型冲突：优先保留现有业务逻辑，只换视图层；
- 一旦某处卡住超过 30 分钟，跳过并在记录里标 `BLOCKED`，继续做其他部分，最后统一说明。

### 3. 交付范围

**P0 设计系统**
- 复制 `app.css` → `src/desktop/styles/app.css`，类名加 `.c-` 前缀避免冲突；
- 建 `src/desktop/ui/`：`dom.js`（h/frag）、`components.js`（按钮/标签/状态/优先级/卡片/空态/骨架/弹窗/toast/时间线/分页）、`icons.js`（先沿用文字符号，预留替换）；
- 在 `shell.html` 引入新样式，旧面板不破版。

**P1 壳与路由**
- `ui/router.js`：视图注册与切换、导航高亮、`esc` 回退；
- 顶栏：项目 / 工作台 / 问题看板 / 流程 / 交付 / 设置 + 分享 + 搜索 ⌘K + 头像；
- `ui/shortcuts.js`：`⌘K`、`?`、`g w/b/f/p/s`、`⌘S`、`esc`；
- `ui/palette.js`：先索引页面，再接问题搜索。

**P2 核心三屏**
- 工作台：固定画板、页面标签（订单列表 / 订单详情 / 审核记录）、浏览/标注、底部工作台；
- 标注：点选元素、编辑器、保存草稿、进入本次问题、`⌘S`；
- 看板：四列 + 列表视图 + 快捷抽屉 + 批量操作，数据接真实问题；
- 详情 / 对比：接 `verification` 与 `review-comparison`；
- 状态与异常：按 `start/states.html` 实现 6 种状态。

**P3 项目与流程**
- 项目列表 / 项目管理 / 回收站 / 模板入口；
- 页面登记、缺失检测、重定位；
- 录制一条流程、保存、回放并展示失败步骤。

**P4 交接与交付**
- 交接四种状态（运行 / 等待授权 / 中断 / 完成）与恢复；
- 分享：本机令牌、只读会话、过期与撤销；只读页独立窗口；
- 导出原型 / 评审包，失败可重试。

**P5 质量**
- 主题三档（默认跟随系统，切换即时生效）；
- 1280×800：按“折叠问题栏”实现；
- 可访问性：焦点环、`aria-*`、焦点陷阱、`esc`；
- 性能：看板 500+ 条、列表分页；`prefers-reduced-motion` 关动画；
- 文案抽离到 `zh-CN.json`，为 i18n 留口。

### 4. 代码落点

```
src/desktop/
  styles/app.css
  ui/{dom,components,icons,router,shortcuts,palette}.js
  views/{projects-list,projects-manage,projects-trash,workbench,annotate,recording,present,board,issue,compare,flows,handoff,export,settings,viewer}.js
  main.ts        # 现有主进程，只加视图切换与窗口尺寸，不重写
  preload.cjs    # 按需补 API，保持最小暴露
```

数据一律走 `src/workspace-service/client.ts` 与 `src/contracts`，**不要 new 新的契约字段**；缺字段先在实现记录里提，不要自行发明。

### 5. 自检与验收（必须全绿才收工）

命令：

```bash
npm run typecheck
npm test
npm run build
```

手工走查（按顺序，全部通过）：

1. 首页 → 打开项目 → 导入 → 画布；
2. 画布切三个标签，切标注，保存一条问题，问题出现在清单；
3. 交给 AI，看到排队 / 处理中 / 待验收；
4. 看板看板/列表切换，批量勾选，打开抽屉；
5. 详情对比，通过一条，状态变化落库；
6. 录制一条流程并回放，失败步骤能看到现场；
7. 导出原型，在浏览器打开；
8. 分享 → 只读页打开 → 过期提示；
9. 设置改主题为深色，重启恢复系统；
10. 1280×800 下工作台折叠问题栏，无横向滚动。

视觉对比：用 1440×900 截图对照 `assets/prototype/previews/`，差异逐条说明（允许因真实字体/滚动条产生的细微差异）。

### 6. 最终报告（写到 `docs/StoneMark-实现记录.md`）

必须包含：

- 完成清单：P0–P5 每项 `DONE / PARTIAL / BLOCKED`；
- 改动的文件列表与一句话说明；
- 关键决策记录（自己定的默认值 + 理由）；
- 验证结果：命令输出摘要、手工走查 10 项勾选、截图对比结论；
- 遗留问题：按优先级列出，标注影响面；
- 回滚方式：如何退回原型基线。

**禁止**：在报告里写“基本完成”“应该可以”这类模糊结论；每项要么有命令输出，要么有截图。

### 7. 停止条件

- `typecheck`、`test`、`build` 全部通过；
- 手工走查 10 项全部通过；
- 报告写完。

达到即停，不要继续“顺手优化”无关部分。
