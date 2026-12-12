# 石标记 StoneMark 可点击原型

这是石标记 StoneMark 的产品原型：19 个页面、7 个模块目录，共用一套设计系统。用于评审交互与视觉，**不是可上线的实现**。

## 打开

直接双击 `index.html`，或从任意页面开始：

- 项目：`projects/list.html` → `projects/manage.html` → `projects/trash.html`
- 主线：`workspace/workbench.html` → `workspace/workbench-annotate.html` → `handoff/handoff.html` → `issues/board.html` → `issues/compare.html` → `delivery/export.html`
- 参考：`start/states.html`（空态与异常）、`share/viewer.html`（只读评审）

所有页面用相对路径互相跳转，可以直接用浏览器打开，不需要起服务。

## 目录

```
assets/prototype/
  index.html              原型地图（按主线排列）
  pages.json              页面清单：路由、文件、主操作、状态、参数
  tokens.json             设计令牌：颜色、字号、间距、圆角、控件尺寸
  styles/app.css          设计系统（唯一一份样式）
  js/app.js               顶栏、页签、演示页、看板数据、命令面板、快捷键
  start/      home  import  states
  projects/   list  manage  trash
  workspace/  workbench  workbench-annotate  recording  present
  issues/     board  issue  compare
  flows/      flows
  handoff/    handoff
  delivery/   export
  settings/   settings
  share/      viewer
  previews/   1440×900 截图，可作视觉回归基线
```

## 约定

- 界面不出现内部编号（版本号、证据号、批次号）；
- 每屏只有一个主操作；
- 固定高度控件统一 `line-height:1 + inline-flex` 垂直居中；
- 所有数据为演示数据，刷新不保存。

## 交接

实现方案、组件规格、逐页交互见：

- [实现方案](../docs/StoneMark-实现方案.md)
- [界面规格](../docs/StoneMark-界面规格.md)
- [页面与交互清单](../docs/StoneMark-页面与交互清单.md)
