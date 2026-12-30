import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('全局操作按钮默认态具备清晰按钮轮廓且兼顾浅色与深色主题', () => {
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const projectsCss = readFileSync('src/desktop/styles/projects.css', 'utf8');
  const settingsCss = readFileSync('src/desktop/styles/settings.css', 'utf8');
  const presentOverlayCss = readFileSync('src/desktop/styles/present-overlay.css', 'utf8');
  const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');

  // 1. 纯图标操作按钮家族（含项目页回收站等）：默认态带边框、背景、阴影与 30px/8px 规格
  assert.match(
    appCss,
    /\.c-ui \.c-icon-tool,[\s\S]*?\.c-ui \.c-btn\.c-icon-btn\{[^}]*width:30px;min-width:30px;height:30px;min-height:30px;[^}]*border-radius:8px;border:1px solid var\(--line-2\);background:var\(--card\);[^}]*box-shadow:var\(--shadow-sm\);/u,
    '浅色模式下 .c-icon-tool 家族默认态应具备清晰的边框、底色与轻阴影',
  );
  assert.match(
    appCss,
    /\.c-ui\[data-theme="dark"\] \.c-icon-tool,[\s\S]*?\.c-ui\[data-theme="dark"\] \.c-btn\.c-icon-btn\{[^}]*background:rgba\(255,255,255,\.06\);border-color:var\(--line-2\);/u,
    '深色模式下 .c-icon-tool 家族默认态应具备可见底色与边框',
  );

  // 2. 次轻量按钮 .c-btn.c-ghost：默认态带柔和底色与边框，不再呈现为裸文本
  assert.match(
    appCss,
    /\.c-ui \.c-btn\.c-ghost\{background:var\(--paper-2\);border-color:var\(--line\);color:var\(--ink-2\);/u,
    '浅色模式下 .c-btn.c-ghost 默认态应具备柔和底色与细边框',
  );
  assert.match(
    appCss,
    /\.c-ui\[data-theme="dark"\] \.c-btn\.c-ghost\{border-color:var\(--line\);background:rgba\(255,255,255,\.05\);color:var\(--ink-2\);/u,
    '深色模式下 .c-btn.c-ghost 默认态应具备柔和底色与细边框',
  );
  assert.match(
    appCss,
    /\.c-ui \.c-btn\.c-ghost\.c-danger-text\{color:var\(--high\);background:rgba\(220,38,38,\.05\);border-color:rgba\(220,38,38,\.20\)\}/u,
    '浅色模式下危险轻量按钮应具备柔和危险底色与边框',
  );
  assert.match(
    appCss,
    /\.c-ui\[data-theme="dark"\] \.c-btn\.c-ghost\.c-danger-text\{color:#FCA5A5;background:rgba\(248,113,113,\.08\);border-color:rgba\(248,113,113,\.24\)\}/u,
    '深色模式下危险轻量按钮应具备柔和危险底色与边框',
  );

  // 3. 通用图标按钮 .c-iconbtn 与侧栏顶部折叠按钮 .c-sidebar-toggle
  assert.match(
    appCss,
    /\.c-ui \.c-iconbtn\{[^}]*border:1px solid var\(--line-2\);[^}]*background:var\(--card\);box-shadow:var\(--shadow-sm\);/u,
    '.c-iconbtn 应具备清晰边框与背景',
  );
  assert.match(
    appCss,
    /\.c-ui \.c-sidebar-toggle\{[^}]*border:1px solid var\(--line\);[^}]*background:rgba\(255,255,255,\.68\);/u,
    '.c-sidebar-toggle 浅色默认态应具备柔和按钮轮廓',
  );
  assert.match(
    qualityCss,
    /\.c-ui\[data-theme="dark"\] \.c-sidebar-toggle\s*\{[^}]*background:rgba\(255,255,255,\.06\);\s*border-color:var\(--line\);/u,
    '.c-sidebar-toggle 深色默认态应具备柔和按钮轮廓',
  );

  // 4. 工作台/标注行内动作按钮、历史版本行内按钮与引导卡关闭按钮
  assert.match(
    workbenchCss,
    /\.c-ui \.c-row-locate-btn\{[^}]*border:1px solid var\(--line\);background:var\(--card\);/u,
    '问题行内定位按钮应具备清晰边框与底色',
  );
  assert.match(
    workbenchCss,
    /\.c-ui \.c-row-delete-btn\{[^}]*border:1px solid var\(--line\);background:var\(--card\);/u,
    '问题行内删除按钮显现时应具备清晰边框与底色',
  );
  assert.match(
    workbenchCss,
    /\.c-ui \.c-rev-row-btn\{[^}]*border:1px solid var\(--line\);background:var\(--card\);/u,
    '历史版本弹层行内动作按钮应具备清晰边框与底色',
  );
  assert.match(
    workbenchCss,
    /\.c-ui \.c-onboarding-dismiss\{[^}]*border:1px solid var\(--line\);[^}]*background:var\(--paper-2\);/u,
    '引导卡关闭按钮应具备柔和按钮边界',
  );

  // 5. 回收站入口按钮悬停变红、回收站危险按钮、设置更新条关闭按钮与分享按钮高度对齐、演示悬浮栏按钮
  assert.match(
    projectsCss,
    /\.c-ui \.c-btn\.c-trash-entry-btn:hover:not\(:disabled\),\s*\.c-ui \.c-icon-tool\[data-projects-trash\]:hover:not\(:disabled\)\{\s*background:var\(--home-high-soft\);border-color:rgba\(220,38,38,\.36\);color:var\(--high\);/u,
    '浅色模式下回收站按钮悬停时应变为红色',
  );
  assert.match(
    projectsCss,
    /\.c-ui\[data-theme="dark"\] \.c-btn\.c-trash-entry-btn:hover:not\(:disabled\),\s*\.c-ui\[data-theme="dark"\] \.c-icon-tool\[data-projects-trash\]:hover:not\(:disabled\)\{\s*background:rgba\(248,113,113,\.16\);border-color:rgba\(248,113,113,\.42\);color:var\(--high\);/u,
    '深色模式下回收站按钮悬停时应变为红色',
  );
  assert.match(
    projectsCss,
    /\.c-ui \.c-trash-purge-btn,\.c-ui \.c-trash-empty-btn\{\s*border-color:var\(--clay-border\);background:var\(--card\);/u,
    '回收站危险按钮默认态应具备实体底色与赤陶边框',
  );
  assert.match(
    settingsCss,
    /\.c-ui \.c-share-manage-actions \.c-icon-tool\{width:26px;min-width:26px;height:26px;min-height:26px;border-radius:7px\}/u,
    '活跃只读分享行内打开图标按钮应与相邻 26px 撤销按钮齐平',
  );
  assert.match(
    settingsCss,
    /\.c-ui \.c-update-banner-close\{[^}]*border:1px solid var\(--line\);[^}]*background:var\(--paper-2\);/u,
    '全局更新悬浮提示条关闭按钮应具备柔和按钮边界',
  );
  assert.match(
    presentOverlayCss,
    /\.po-btn\s*\{[^}]*border:\s*1px solid var\(--po-line\);[^}]*background:\s*rgba\(15,\s*23,\s*42,\s*\.03\);/u,
    '演示模式悬浮控制栏按钮默认态应具备柔和按钮边界',
  );

  // 6. 工具岛内按钮与搜索框内清空叉号保持无双层套框
  assert.match(
    workbenchCss,
    /\.c-ui \.c-wb-mode-dock \.c-btn\.c-icon-tool\.c-wb-mode-btn,\s*\.c-ui \.c-wb-mode-btn\{[^}]*border:1px solid transparent;[^}]*background:transparent;box-shadow:none;/u,
    '工作台底部模式岛内部按钮应保持岛内无双层边框',
  );
  assert.match(
    workbenchCss,
    /\.c-ui \.c-rev-search-wrap \.c-btn\.c-icon-tool\.c-rev-search-clear,[\s\S]*?border-color:transparent;background:transparent;box-shadow:none;/u,
    '搜索输入框内部清空按钮应保持无外框',
  );
  assert.match(
    appCss,
    /\.c-ui \.c-annotate-toolbar \.c-btn\.c-icon-tool\.c-annotate-kind,\s*\.c-ui \.c-annotate-toolbar \.c-btn\.c-icon-tool\.c-annotate-tool\{[^}]*border-color:transparent;background:transparent;box-shadow:none;/u,
    '标注工具岛内按钮应保持岛内无双层边框',
  );
});
