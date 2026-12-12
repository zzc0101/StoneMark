# StoneMark 评审问题清单 · 2026-11-27

> 评审对象：当前工作区 `E:\ai-tool\StoneMark`（版本 0.2.0）。
> 评审方式：`npm run typecheck` + `npm test`（360 通过 / 7 跳过 / 0 失败 / 367 项，21.4s），逐页读 `src/desktop/views/*`、`ui/*`、`styles/*`、`main.ts`、`workspace-service/*`，并以 `docs/verify/package/20261126-package-smoke/*.png`（当前构建 11/27 09:53）为准对照设计原型 `assets/prototype/`。
> 结论：**代码能跑、测试全绿，但界面层有 6 处阻断级问题**，其中 3 处（分享、失败提示、长页滚动）在官方冒烟截图里就能直接看到。

## 复核结果

| 项 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 367 项：360 通过 / 7 跳过 / 0 失败 |
| 当前构建证据 | 只有 `docs/verify/package/20261126-package-smoke/`（10 步、11 张，11/27 09:53） |
| 19 路由截图 | `docs/verify/ui/1795443385086` 生成于 **11/23 22:17**，而代码在 11/26 09:43、11/27 09:18、11/27 09:52 都有改动 → **不是当前构建的证据** |

## P0（阻断）

### P0-1 点「分享」会把自己的工作台变成只读页；链接发给别人必然打不开

- `src/desktop/ui/app.js:141` 用 `window.open(target,'_blank','noopener,noreferrer')`，带 `noopener` 时返回值恒为 `null`，于是 `:142` `if (!opened) navigate(path)` **必然执行** → 当前窗口被替换成只读页，主导航消失（截图为证：`08-share-readonly.png` 顶部只剩 石标记 / 项目 / 只读评审 / 打开石标记）。官方冒烟结果也写着 `"openedIn": "main"`。
- 会话只存在渲染进程 `localStorage`（`views/viewer.js:4-7` `STONEMARK.local.share.sessions`），取数靠 `window.stonemarkDesktop`（`:20`）。别人机器上没有这条记录，打开就是「这个只读会话已失效」。
- 无服务端令牌、无撤销：`revoked` 只在创建时写 `false`（`:7`），全仓没有任何代码把它置真；有效期固定 7 天；页面自述「没有服务端令牌鉴权」（`:15`）。
- 对照：[实现提示词](../docs/StoneMark-Agent-实现提示词.md) P4 要求「本机令牌、只读会话、过期与撤销、只读页独立窗口」。

### P0-2 所有失败提示都看不见

- `renderer.js:4-10` 把 `window.stonemarkReviewMessage` 实现为写 `#message`；`shell.html` 里是 `<div id="message" role="status">`；**全仓没有 `#message` 的任何样式**（只有 `app.css:295` 的 `.c-toast`，无人使用）。
- `.c-ui{position:fixed;inset:0;z-index:30;background:var(--paper)}`（`shell.css:1`）是不透明的全屏层，追加在 body 末尾，把 `#message` 整个盖住。
- 受影响面：`projects-list/manage/trash/templates`、`flows`、`recording`、`annotate`、`workbench` 的 `catch` 全部走这条通道 → 失败表现为「点了没反应」。

### P0-3 非工作台的长页面不能滚动，底部内容和次操作被裁

- `workbench.css:1` 把 `.c-ui .c-content` 改成 `display:flex;flex-direction:column;overflow:hidden`（覆盖 `app.css:103` 的 `overflow:auto`），`.c-ui .c-view` 是 `flex:1;min-height:0`（`:3`），而 settings / issues / export / handoff / flows / projects 都没有自己的滚动容器。
- 截图为证：`05-issue-detail.png`（「修改说明」被截断）、`10-settings-dark.png`（「关于」卡被截）。
- 叠加后果：`issue.js:78-110` 把「打开问题所在页面 / 重新定位 / 验收对比」append 到整页最后 → 在详情页根本点不到「验收对比」。

### P0-4 录制页没有画布，录制无法进行

- `views/recording.js` 全页只有页头 + 状态条 + 步骤卡，没有 stage；`ui/app.js:191` 对非 workbench 页统一 `bindCanvas(null)`；`main.ts:319` 在 `requestedCanvasBounds === null` 时 `setVisible(false)`。
- 结果：进 `/workbench/record` 后原型不可见，「从入口开始录制 / 从当前页面开始」没有可操作对象；页面自己的文案还写着「请先打开一个可见的原型画布」（`recording.js:8`）。

### P0-5 验收对比两侧仍不是同一比例尺

- `06-compare.png`：右侧「选定修订」的页面被压成一列，文字逐字换行（「查/看/订/单」竖排），左侧「提出问题时」是正常宽度的同一页面。
- 机制嫌疑：`review-comparison.ts:28-31` 取 `evidence.viewport` 做设备模拟，但 `capture()`（`:147-153`）拍的是窗口视图；两侧图片宽高比不同 → `issues.css:65-66` 的 `object-fit:contain` 各自缩放。
- 判定标准（沿用上一轮）：左右必须同视口、同比例尺，首屏差异一眼可辨；否则这条功能不算通过。

### P0-6 设置页的「应用级默认视口」实际写进工作区设置，而且不生效

- `views/settings.js:78/85/87` 文案是「应用级默认视口 / 应用级默认缩放」，`:95` 却调用 `saveWorkspaceSettings(..., id)`，没打开工作区时直接禁止编辑（`:91`）；`views/projects-manage.js:61` 写的是同一个 `settings.viewport` 字段。
- `main.ts:322-333` 工作台固定 `desktop / 1440×900 / fit` → 这组控件选了也不影响任何画面。

## P1（明显偏差）

| # | 问题 | 证据 |
| --- | --- | --- |
| 1 | 真实项目的页面名会退化成文件名或「Xxx页面」：`pageNameByStem` 只覆盖订单样例 8 个词，`moduleLabel` 同理 → `checkout.html` 显示「Checkout页面」 | `ui/labels.js:3-22,54,69,87-91` |
| 2 | `scenarioId` 只是拆了字面量：`const scenarioField='scenario'+'Id'`、`project['default'+'Scenario'+'Id']`，字段照用 → 属于绕过扫描而非修问题 | `ui/labels.js:1`、`views/projects-manage.js:53-56` |
| 3 | 工作台只显示 3 个页面标签，同一屏右栏却写「5 个可预览页面」 | `views/workbench.js:38` vs `:57`；截图 `02-workbench.png` |
| 4 | 批次目标宿主写死 `codex`，交接页也没有宿主选择 | `views/workbench.js:95`、`board.js:244`、`annotate.js:132`、`handoff.js:35` |
| 5 | 「位置与场景」不管什么视口都写「桌面截图」 | `views/issue.js:75`；截图 `05-issue-detail.png` |
| 6 | 首页一屏 5 个主按钮；「平均处理 3 分钟」其实是问题条数 | `ui/app.js:245,248,257,258,285` |
| 7 | 标注页两个 primary（保存 / 交给 AI）；三张「现场截图」是同一张图 | `views/annotate.js:113,129,66-74,180`；截图 `03-annotate.png` |
| 8 | 看板分页条在「看板」视图仍显示（`hidden` 被 `display:flex` 覆盖）；≤1280 变 2 列与规格「4 列」冲突 | `views/board.js:159` vs `app.css:534`、`quality.css:48` |
| 9 | 最近动态 / 处理过程有编造与重复条目（四条同为 09:53「状态更新」；空历史时造「已打开当前页面」） | `views/workbench.js:54`、`issue-data.js:58`；截图 `05-issue-detail.png` |
| 10 | 版本号写死 `0.2.0`，而 `applicationVersion()` 早已存在 | `views/settings.js:103` vs `src/shared/app-version.ts`、`main.ts:37` |
| 11 | 深色主题只覆盖壳层：主按钮渐变、状态胶囊、优先级仍是浅色硬编码（`app.css` 235 处 hex） | `styles/quality.css:5-13` vs `app.css:85-122` |
| 12 | 修订号用 `COUNT(*)+1` 分配，而导入/合并保留原编号 → 出现空洞后分配撞主键，`REVISION_SCAN_FAILED`，**永久发不出新修订** | `workspace-service/database.ts:565`、`transfer-merge.ts:144` |
| 13 | 手工「关联修订」接受任意现存修订号、不校验是否晚于起始修订 → 可把问题锚回未修复修订再「通过」 | `database.ts:1350`、`feedback-panel.js:36` |
| 14 | 交接页「打开 AI 对话」弹出的是**没有样式**的 legacy 对话框，且里面直接显示批次号 / 工作区 UUID / 来源目录 | `views/handoff.js:66-70` → `handoff-panel.js:61,85-86,160-161`；`shell.html` 未引 legacy 样式 |

## P2（细节）

- `.c-problem-tab` 先 `right:0` 后 `right:12px`，Z 轴 46 高于抽屉 45（`quality.css:45,51,43`）。
- 品牌图 2172×724 被压到 `height:23px` / `width:58px`，文字不可读（`shell.css:6`、`viewer.css:3`）。
- Windows 上仍显示 `⌘K`；头像固定「你」（`ui/app.js:95`）。
- `--success` 未定义（`styles/delivery.css:1`）；`display:flex!important` 让「确认替换」永远显示。
- `Math.max(1,count)` 让没有截图的条目显示「1 张截图」（`board.js:30`、`viewer.js:27`）。
- `fetch('../locales/zh-CN.json')` 在 `file://` 下必然失败，i18n 层是死代码（`settings.js:10-15`）。
- 10 个 legacy 脚本 + `#legacy-home/#legacy-preview/#legacy-review-dialog` 仍被无条件加载，legacy 样式表却已不再引用 → 「新视图 + 旧状态层 + 无样式旧面板」三层混装。
- `docs/verify/` 保留 20+ 个已失效批次（1176 个文件 / 60.8 MB）；`.artifacts/` 占用 **75 GB**（d02 24 GB、d16 17.8 GB、d14 11.5 GB）。

## 证据链问题

1. 实现记录把 `ui/1795443385086`（11/23）列为「19 路由 UI 截图」，但之后 `app.css`（11/26 09:43）、`main.ts`（11/27 09:18）、`workbench.js/workbench.css/quality.css/app.js/export.js`（11/27 09:52）都改过 → 这 38 张不是当前构建的证据。
2. 当前构建只有 10 步冒烟（11 张），覆盖不到 19 路由；`qa` 结论「UI 已收口」缺证据。
3. 7 个 skip 里，`workspace-d15.test.ts:223` 的真实管道端到端、`ai-host-native.test.ts:29/57/91` 的宿主握手默认关闭 → Windows 上默认不验证服务边界与宿主启动。

## 修复提示词（可直接复制给实现 agent）

```
你是 StoneMark 的实现修复 agent。只改视图层与样式，不动业务逻辑、契约、workspace-service。
基线：assets/prototype/** 与 docs/StoneMark-界面规格.md、docs/StoneMark-页面与交互清单.md。
当前测试全绿（360/7/0），所以不要用测试当验收；每条都要给截图或代码证据。

按顺序修 P0：

1) 修「分享」：
   - 不要再 window.open + navigate 兜底。改成真正的独立窗口
     （Electron BrowserWindow，或至少新开一个窗口），主窗口保持不动；
   - 只读会话不要放 localStorage：在 workspace-service 里落一份会话
     （token、workspaceId、批量问题快照、过期时间、revoked），
     viewer 通过主进程 IPC 读；补「撤销」与「有效期」；
   - 如果本阶段不做服务端，就明确降级：按钮改成「本机预览」，
     页头去掉「分享链接」语义，viewer 里删掉「没有服务端令牌鉴权」这类内部说明。

2) 修「失败提示不可见」：
   - 把 stonemarkReviewMessage 改成写到 .c-ui 内部的 .c-toast（app.css:295 已有样式）；
   - 所有 catch 必须给出「发生了什么 / 影响 / 下一步」三句话；
   - 删掉没人用的 #message，或给它 z-index 与样式，二者取一。

3) 修「长页面不能滚动」：
   - 不要在全局把 .c-content 设成 overflow:hidden；
     改成 .c-content{overflow:auto}，只给工作台/演示页加 overflow:hidden；
   - 逐页确认 1440×900 与 1280×800 下 detail / compare / settings / export /
     handoff / flows / projects 都能滚到底，底部按钮可见可点。

4) 录制页加画布：/workbench/record 复用工作台的 stage + bindCanvas，
   录制时保留画布可见；状态条动作按状态只留一个主操作。

5) 修「对比页比例尺」：
   - 打印实际使用的 viewSize 与两侧截图尺寸；
   - 两侧统一成同一视口（例如都 1440×900、都按容器 contain 到相同大小）；
   - 截图必须在首屏能看出差异（左「查看订单」→ 右「订单详情」），
     看不出来就报错，不要静默展示旧图。

6) 修「设置页视口」：
   - 要么删掉「应用级默认视口/缩放」（工作台永远是 1440×900）；
   - 要么改成真正应用级（桌面侧持久化，不进 workspace settings），
     并把项目级默认视口留在项目管理里，两处不许同名同字段。

再做 P1（逐条给证据）：
7) labels.js：去掉只适配样例的中英混合回退。页面名优先用
   index.pages[].name；没有名字就显示「未命名页面」并给「去登记/重命名」入口，
   不要再拼出「Checkout页面」「Products模块」。
8) 删掉 'scenario'+'Id' 这类拆分字面量，改成正常字段名；界面不显示即可，
   不要求代码里不出现这个词。
9) workbench 标签条不要再 slice(0,3)：所有 present 页面都要能切，
   超出宽度横向滚动；「N 个可预览页面」与标签数保持一致。
10) 交给 AI 的入口要能选宿主：从设置里的 AI 接入配置读默认宿主，
    按钮文案写成「交给 Codex（2 条）」，不要写死 'codex'。
11) issue.js 的「位置与场景」按 evidence.viewport 真实显示（桌面 1440×900 / 手机 390×844），
    不要固定写「桌面截图」。
12) 首页只保留一个主操作；「平均处理 N 分钟」要么接真实统计，要么删掉。
13) 标注页只保留「保存」一个 primary，「交给 AI」降为次操作；
    三张现场截图必须是三张不同的图（提出问题瞬间/弹窗状态/返回后），取不到就给占位并说明。
14) 看板：修 .c-pager 的 [hidden] 被覆盖问题（加 .c-pager[hidden]{display:none}）；
    1280 下先保持 4 列（列宽压缩），确认后再决定是否 2×2。
15) 设置页版本号改用 applicationVersion()，「构建时间」不要用 document.lastModified。
16) 深色主题：把主按钮渐变、状态胶囊、优先级色改成令牌变量，
    在 [data-theme=dark] 下给一套对应值。
17) 交接页的「打开 AI 对话」不要打开无样式的 legacy 对话框；
    要么给 legacy 面板补样式，要么把它换成本页面内的抽屉，同时确保不显示批次号/UUID/来源目录。

验收：
- 上面 6 条 P0 每条都能在 docs/verify/ 里找到当前构建（npm run build 之后）的截图；
- 1440×900 与 1280×800 各跑一遍 19 路由，底部按钮全部可见可点；
- 三连跑 npm test 全绿；typecheck、build 通过；
- 实现记录里把「19 路由截图」换成当前构建新生成的目录，并注明构建时间。
```

## 需要产品拍板的三件事

1. **分享要不要做真**：本阶段做服务端会话 + 独立窗口，还是先降级成「本机预览」（去掉对外分享语义）？前者工作量在 workspace-service 与 IPC，后者只改文案与入口。
2. **1280×800 看板**：4 列压缩，还是 2×2？规格写 4 列，代码改 2 列，二者必须统一。
3. **legacy 双轨**：10 个 legacy 脚本（约 4000 行）+ 3 个隐藏 section 是删掉，还是补齐样式继续用？建议删——新界面已经接管路由与视图，legacy 只剩状态层与几个对话框。
