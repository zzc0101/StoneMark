# 石标记 StoneMark 实现方案：从可点击原型到产品

> 面向：后续接手实现与完善的 agent / 工程师。读完这份文档 + 《界面规格》+《页面与交互清单》即可开工。
>
> 三个输入源，冲突时按此优先级：
> 1. **行为**以 [产品功能与架构设计](StoneMark-产品功能与架构设计.md) 与 [方案 A 架构](StoneMark-方案A详细软件架构设计.md) 为准；
> 2. **视觉与交互细节**以 `assets/prototype` 的可点击原型为准；
> 3. **顺序与边界**以本文为准。

---

## 1. 现状

| 资产 | 位置 | 说明 |
| --- | --- | --- |
| 可点击原型 | `assets/prototype/` | 19 个页面、7 个模块目录、一套 `app.css` + `app.js` |
| 设计令牌 | `assets/prototype/tokens.json` | 颜色、字号、间距、圆角、控件尺寸 |
| 页面清单 | `assets/prototype/pages.json` | 路由、文件、主操作、状态、参数 |
| 原型截图 | `assets/prototype/previews/` | 1440×900，可作视觉回归基线 |
| 既有工程 | `src/desktop`、`src/workspace-service`、`src/mcp-cli`、`src/contracts` | Electron 45 + TypeScript + SQLite + MCP，已有完整业务逻辑 |

**原型里哪些是演示性的，必须替换：**

- 所有数据是静态的，刷新不保存；
- 「通过 / 退回 / 交给 AI / 批量操作」是 toast 或跳转，不写数据；
- 分享链接是假的，只读页没有鉴权；
- 命令面板只索引页面，不索引问题；
- 演示页是手写 HTML，不是真实预览。

**原型里哪些是最终形态，不要重做：**

- 视觉语言（纸感浅色、深林绿 + 陶土橘）；
- 信息架构与页面划分；
- 文案与术语（问题 / 验收 / 交接 / 场景）；
- 交互模式（固定画布、底部工作台、看板 + 抽屉、单一主操作）。

---

## 2. 目标

把原型变成**可用的 Electron 桌面应用**，复用现有 `src/workspace-service` 与 `src/mcp-cli`，不重写业务层。

验收标准是产品文档里的 F01–F10 全流程可走通，而不是“页面看起来像”。

---

## 3. 技术路线（推荐，低风险）

现有工程**没有前端构建链**：`shell.html` 直接加载 `renderer.js` 等原生 JS，`tsc` 只编译主进程与服务。为降低风险，推荐：

- **保留原生 JS + CSS**，不引入 React/Vite；
- 把原型的 CSS 迁入 `src/desktop/styles/app.css`，在 `shell.html` 里替换旧样式；
- 新增一层轻量视图路由与渲染助手（`src/desktop/ui/`），页面按原型结构重写 DOM；
- 数据继续走现有 `src/workspace-service/client.ts` 的 IPC 封装。

如果团队坚持要组件框架，再做独立评估——但那属于“重写”，不是“实现”。

### 3.1 目录建议

```
src/desktop/
  styles/app.css           # 从原型迁移，命名空间 .c- 前缀
  ui/
    tokens.js              # 读取 tokens（或直接写 CSS 变量）
    dom.js                 # h() / html 模板 / 事件委托
    components.js          # btn / chip / status / card / empty / skeleton / modal / toast
    router.js              # 视图路由（hash + 内存状态）
    shortcuts.js           # ⌘K / ? / g 系列 / esc
    palette.js             # 命令面板
  views/
    projects-list.js  projects-manage.js  projects-trash.js
    workbench.js      annotate.js          recording.js      present.js
    board.js          issue.js             compare.js
    flows.js          handoff.js           export.js         settings.js
    viewer.js
  main.ts                  # 现有主进程，加视图切换与窗口尺寸
  preload.cjs              # 现有桥接，按需补 API
```

### 3.2 与现有模块的对应关系

| 原型页面 | 落点 | 复用 / 改造 |
| --- | --- | --- |
| `workspace/workbench.html` | `views/workbench.js` | 复用 `preview-server.ts`、`WebContentsView`、`main.ts` 的会话管理 |
| `workspace/workbench-annotate.html` | `views/annotate.js` | 复用 `review-editor.js`、`review-runtime.ts`、`review-dom.ts` |
| `workspace/recording.html` | `views/recording.js` | 复用 `recording-runtime.ts` |
| `workspace/present.html` | `views/present.js` | 复用预览会话，新增全屏窗口 |
| `issues/board.html` | `views/board.js` | 复用 `feedback-panel.js` 的数据接口，新增看板/列表与批量 |
| `issues/issue.html` | `views/issue.js` | 复用 `verification-panel.js` |
| `issues/compare.html` | `views/compare.js` | 复用 `review-comparison.ts` |
| `flows/flows.html` | `views/flows.js` | 复用 `flow-panel.js`、`replay-panel.js` |
| `handoff/handoff.html` | `views/handoff.js` | 复用 `handoff-panel.js`、`ai-host-panel.js` |
| `delivery/export.html` | `views/export.js` | 复用 `delivery-panel.js`、`prototype-export.ts` |
| `settings/settings.html` | `views/settings.js` | 复用 `settings-panel.js`、`workspace-settings-state.ts` |
| `projects/*` | 新增 | `recent-projects.ts` 可复用，其余新增 |
| `share/viewer.html` | 新增 | 只读会话 + 令牌校验，暂不接服务端 |

---

## 4. 分阶段计划

每个阶段都可独立交付、独立验收。**不要跨阶段并行改同一文件。**

### P0 · 设计系统固化（约 2 天）

- 把 `app.css` 迁入 `src/desktop/styles/`，给所有类加 `.c-` 前缀避免与旧样式冲突；
- 建立 `ui/components.js`：按钮、标签、状态、优先级、卡片、空态、骨架、弹窗、toast、时间线、分页；
- `ui/dom.js`：`h(tag, props, children)` 与 `frag()`，替代字符串拼接；
- 截图回归：以 `assets/prototype/previews/*.png` 为基线，误差可接受范围由人工确认。

**验收**：`shell.html` 加载新样式后，顶栏、按钮、表单与原型一致；旧面板不破版。

### P1 · 壳与路由（约 2 天）

- `router.js`：视图注册、导航、当前项高亮、`esc` 回退；
- 顶栏（项目 / 工作台 / 问题看板 / 流程 / 交付 / 设置）+ 分享 + ⌘K + 头像；
- `shortcuts.js`：`⌘K`、`?`、`g w/b/f/p/s`、`⌘S`、`esc`；
- `palette.js`：先索引页面，后接问题搜索。

**验收**：键盘可以不摸鼠标走完所有一级页面；`⌘K` 输入能跳转。

### P2 · 核心三屏真实化（约 4 天）

- 工作台：固定 1440×900 画布、页面标签（列表/详情/审核记录）、浏览/标注切换、底部工作台；
- 标注：点选元素 → 编辑器 → 保存草稿 → 进入「本次问题」；`⌘S` 保存；
- 看板：四列 + 列表视图 + 快捷抽屉 + 批量操作，数据来自真实问题；
- 问题详情 / 对比：接 `verification` 与 `review-comparison`。

**验收**：能新建一条标注、出现在队列、提交批次、在看板看到它、点通过写回状态。

### P3 · 项目与流程（约 3 天）

- 项目列表 / 项目管理 / 回收站 / 模板；
- 页面登记、缺失检测、重定位；
- 录制一条流程、保存、回放并展示失败步骤。

**验收**：从一个空白目录导入 → 登记页面 → 录制 → 回放，全程不出画布。

### P4 · 交接与交付（约 4 天）

- 交接页接真实状态机（排队 / 处理中 / 待验收 / 中断）；
- AI 宿主适配沿用 `ai-host-adapters.ts`；
- 分享：生成令牌、只读会话、过期与撤销；
- 导出原型 / 评审包沿用 `prototype-export.ts`。

**验收**：交给 AI → 宿主改文件 → 回报 → 待验收 → 通过 → 导出可运行包。

### P5 · 质量（约 3 天）

- 可访问性：焦点环、`aria-*`、焦点陷阱、读屏标签；
- 窄屏：1280×800 下的布局规则（工作台折叠、看板两列、抽屉全宽）；
- 主题：`system / light / dark` 三档，默认跟随系统；深色变量见 `tokens.json`，设置里切换并即时生效；
- 性能：看板 500+ 条、长列表虚拟滚动；
- i18n：文案抽离到 `zh-CN.json`。

**验收**：键盘全流程；1280 下无横向滚动；暗色切换无不可读文本。

---

## 5. 任务拆解（可直接分给多个 agent）

| ID | 任务 | 主要文件 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| T01 | 迁移设计系统与组件库 | `src/desktop/styles/app.css`、`ui/*` | 无 | P0 验收 |
| T02 | 路由 + 顶栏 + 快捷键 + 命令面板 | `ui/router.js`、`ui/shortcuts.js`、`ui/palette.js` | T01 | P1 验收 |
| T03 | 工作台与标注 | `views/workbench.js`、`views/annotate.js` | T02 | P2 验收（标注链路） |
| T04 | 看板 / 详情 / 对比 | `views/board.js`、`issue.js`、`compare.js` | T02、T03 | P2 验收（问题链路） |
| T05 | 项目与流程 | `views/projects-*.js`、`views/flows.js`、`views/recording.js` | T02 | P3 验收 |
| T06 | 交接与交付 | `views/handoff.js`、`export.js`、`share/viewer` | T03、T04 | P4 验收 |
| T07 | 设置与诊断 | `views/settings.js` | T02 | 设置项保存生效 |
| T08 | 质量与主题 | 全局 | T03–T07 | P5 验收 |

**并行边界**：T03 与 T04 可并行（文件不重叠）；T05 依赖 T02 但不依赖 T03；T06 必须等 T03/T04 的数据接口稳定。

---

## 6. 数据契约（前端需要的形状）

沿用 `src/contracts`，不要新造字段。前端只消费以下视图模型：

```ts
type ProjectVM = {
  id: string; name: string; path: string;
  modules: number; pages: number; unregistered: number; missing: number;
  openIssues: number; reviewIssues: number; lastOpenedAt: string;
};

type IssueVM = {
  id: string; title: string;
  priority: 'high' | 'medium' | 'low';
  pageName: string; pageId: string;
  status: 'draft' | 'queued' | 'running' | 'review' | 'done' | 'rejected';
  shots: number; owner: string; updatedAt: string;
  expected?: string; actual?: string;
};

type FlowVM = { id: string; name: string; steps: number; checks: number; lastRun?: 'passed' | 'failed' | 'none' };

type HandoffVM = {
  id: string; host: 'dsh' | 'claude' | 'codex';
  state: 'running' | 'waiting-approval' | 'interrupted' | 'done';
  total: number; returned: number; review: number;
};
```

**UI 层禁止出现**：内部修订号、证据号、批次号、DOM/视口等工程词。映射关系见《界面规格》第 6 节。

---

## 7. 风险与决策点

| 风险 | 影响 | 建议 |
| --- | --- | --- |
| 原型 CSS 是全局类名，与旧 `shell.html` 冲突 | 破版 | `.c-` 前缀 + 逐屏替换，保留旧样式直到该屏迁移完 |
| 画布是固定 1440×900，与真实 `WebContentsView` 缩放不一致 | 视觉偏差 | 用外层 `transform: scale()` + `ResizeObserver` 计算缩放，业务层只认 1440×900 |
| 演示模式需要真全屏 | 体验差异 | 单独 `BrowserWindow`（fullscreen）或 `setFullScreen(true)`，控制条 2.6s 自动隐藏 |
| 无编号原则与工程内部版本号冲突 | 不确定 | 数据层保留 `revisionId`，UI 只显示“今天 10:12 更新” |
| 只读分享需要鉴权 | 安全 | 先做本机令牌 + 过期，多人协作再上服务端 |
| 看板大数据量 | 卡顿 | 列表视图分页（每页 20），看板虚拟滚动 |

**已定的两个决策：**

1. **窄屏（1280×800）采用「折叠问题栏」**：底部只保留标注编辑器，问题清单收成画布右侧的「问题 5」竖排标签，点开是覆盖抽屉。参考 `assets/prototype/responsive/narrow-a.html`；「缩短画布」方案保留在 `narrow-b.html` 作备选，不再默认实现。
2. **主题可切换，默认跟随系统**：`system / light / dark` 三档，深色值见 `tokens.json` 的 `theme.dark`；设置在「常规」里，保存后即时生效；深色在 P5 交付。


---

## 8. 总验收清单

- [ ] 19 个原型页面对应的真实视图全部可达，导航高亮正确；
- [ ] 看 → 标 → 交 → 验 → 交付 全链路走通，数据落地；
- [ ] 项目导入、登记、重定位、归档、回收站可用；
- [ ] 录制与回放可用，失败步骤有现场；
- [ ] 交给 AI 的四种状态（运行 / 等待授权 / 中断 / 完成）都可展示与恢复；
- [ ] 分享链接可打开只读页，过期后给出明确提示；
- [ ] 键盘可完成主流程，`⌘K` 可搜页面与问题；
- [ ] 1280×800 与 1440×900 下无横向滚动、无文字截断；
- [ ] 界面不出现任何内部编号；
- [ ] 每屏只有一个主操作，主操作位置与原型一致。
