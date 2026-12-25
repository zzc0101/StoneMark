import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

type SidebarModule = {
  SIDEBAR_STORAGE_KEY: string;
  THEME_PREFERENCE_CYCLE: readonly string[];
  normalizeThemePreference: (pref: unknown) => string;
  nextThemePreference: (pref: unknown) => string;
  getThemeToggleMeta: (pref: unknown, isEn?: boolean) => {
    preference: string;
    icon: string;
    nextPreference: string;
    label: string;
  };
  getLocaleToggleMeta: (locale?: string) => {
    locale: string;
    icon: string;
    nextLocale: string;
    label: string;
  };
  createSidebarController: (input: Record<string, unknown>) => {
    isCollapsed: () => boolean;
    toggle: () => void;
    refreshLabels: () => void;
    destroy: () => void;
  };
};

const {
  SIDEBAR_STORAGE_KEY,
  THEME_PREFERENCE_CYCLE,
  nextThemePreference,
  getThemeToggleMeta,
  getLocaleToggleMeta,
  createSidebarController,
} = (await import(pathToFileURL(path.resolve('src/desktop/ui/sidebar.js')).href)) as SidebarModule;

const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
const rendererSource = readFileSync('src/desktop/renderer.js', 'utf8');
const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
const shellCss = readFileSync('src/desktop/styles/shell.css', 'utf8');
const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
const viewerCss = readFileSync('src/desktop/styles/viewer.css', 'utf8');
const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');

test('壳层侧边栏采用方案 1 极简合并单行底栏：左设置 + 右语言与三态主题无框小图标，彻底移除旧灰块与更多弹层', () => {
  assert.doesNotMatch(appSource, /<div class="c-topbar">/u, '壳层不应再渲染旧全局顶栏 .c-topbar');
  const sidebarMatch = appSource.match(/<aside class="c-sidebar" aria-label="主侧栏">[\s\S]*?<\/aside>/u);
  assert.ok(sidebarMatch, '应在 src/desktop/ui/app.js 中找到 <aside class="c-sidebar" aria-label="主侧栏">');
  const sidebarHtml = sidebarMatch[0];

  // 头部 Logo 槽位与折叠切换按钮（使用统一 16px SVG 图标库与现代 Tooltip）
  assert.match(sidebarHtml, /<div class="c-sidebar-head">[\s\S]*?<span data-brand-slot><\/span>[\s\S]*?<button class="c-sidebar-toggle" data-sidebar-toggle type="button" aria-expanded="true" aria-label="收起侧边栏" data-tooltip="收起侧边栏"[\s\S]*?>\$\{svgIcon\('sidebar-toggle',\s*'c-sidebar-toggle-icon'\)\}<\/button>/u);

  // 上部搜索按钮
  assert.match(sidebarHtml, /<div class="c-sidebar-search">[\s\S]*?<button class="c-cmdk-btn c-sidebar-search-btn" data-search type="button"[\s\S]*?<span class="c-sidebar-search-label">搜索<\/span><kbd>\$\{modKey\}K<\/kbd><\/button>/u);

  // 全局主导航（首页/项目/问题看板/流程/交付）
  assert.match(sidebarHtml, /<nav class="c-mainnav c-sidebar-nav c-sidebar-nav-global" aria-label="主导航" data-nav-group="global"><\/nav>/u);
  assert.doesNotMatch(sidebarHtml, /c-project-pill|data-project|c-sidebar-nav-project|c-sidebar-section-sep/u, '侧栏不应再包含选择项目下拉或当前项目分组');
  assert.match(appSource, /primaryNavKeys\s*=\s*\['home',\s*'projects',\s*'board',\s*'flows',\s*'delivery'\]/u);
  assert.match(appSource, /link\.dataset\.nav\s*=\s*page\.nav/u);
  assert.match(appSource, /if\s*\(page\.key === 'settings'\)\s*secondaryNav\?\.append\(link\)/u);

  // 方案 1 极简合并单行底栏：左设置 + 右语言切换(globe) + 三态主题切换(monitor/sun/moon)
  const footMatch = sidebarHtml.match(/<div class="c-sidebar-foot">[\s\S]*?<\/div>\s*<\/aside>/u);
  assert.ok(footMatch, '应在侧栏底部找到 .c-sidebar-foot');
  const footHtml = footMatch[0];

  assert.match(footHtml, /<nav class="c-mainnav c-sidebar-nav c-sidebar-nav-secondary" aria-label="辅助导航"><\/nav>/u);
  assert.match(footHtml, /<div class="c-sidebar-foot-tools" role="group" aria-label="外观与语言">/u);
  assert.match(
    footHtml,
    /<button class="c-sidebar-tool-btn" data-locale-toggle type="button" aria-label="切换语言：English" data-tooltip="切换语言：English" data-tooltip-pos="top" data-locale-current="zh-CN">\$\{svgIcon\('globe',\s*'c-sidebar-tool-icon'\)\}<\/button>/u,
  );
  assert.match(
    footHtml,
    /<button class="c-sidebar-tool-btn c-theme-toggle-btn" data-theme-toggle type="button" aria-label="外观：跟随系统（点击切换浅色）" data-tooltip="外观：跟随系统（点击切换浅色）" data-tooltip-pos="top" data-theme-pref="system">\$\{svgIcon\('monitor',\s*'c-sidebar-tool-icon'\)\}<\/button>/u,
  );

  // 彻底移除旧版两行灰块、分享入口、更多按钮、更多弹层与假账号占位
  assert.doesNotMatch(sidebarHtml, /c-sidebar-utils|data-share|data-more|c-sidebar-more-btn|c-topbar-account-slot|data-user|c-avatar|c-textlink/u);
  assert.doesNotMatch(appSource, /c-more-popover|openMorePopover|data-share|data-more/u, 'app.js 不应残留旧底栏分享/更多弹层逻辑');
  assert.match(
    appSource,
    /<kbd>\$\{modKey\}\\\\<\/kbd><span data-shortcut-toggle-sidebar>收起或展开侧边栏<\/span>/u,
    '快捷键帮助弹窗应包含侧边栏折叠快捷键说明',
  );
});

test('三态主题切换与语言切换逻辑、持久化、双向同步事件与画布桥保持一致', () => {
  assert.doesNotMatch(appSource, /\[data-user\]|暂未开放用户管理/u, '不应残留假账号占位及其“暂未开放”提示');
  assert.match(appSource, /\['\[data-locale-toggle\]',\s*\(\)\s*=>\s*\{[\s\S]*?window\.stonemarkLocale\?\.toggle\?\.\(\);[\s\S]*?\}\]/u);
  assert.match(appSource, /\['\[data-theme-toggle\]',\s*\(\)\s*=>\s*\{[\s\S]*?window\.stonemarkTheme\?\.cycle[\s\S]*?\}\]/u);
  assert.match(appSource, /localStorage\.setItem\('stonemark-theme',\s*value\)/u);
  assert.match(appSource, /window\.stonemarkDesktop\?\.setThemePreference\?\.\(value\)/u);
  assert.match(appSource, /new CustomEvent\('stonemark:theme-changed',\s*\{\s*detail:\s*\{\s*theme:\s*actual,\s*preference:\s*mode\s*\}\s*\}\)/u);
  assert.match(appSource, /syncThemeToggleBtn\(preference\)/u);
  assert.match(appSource, /themeToggleBtn\.dataset\.themePref\s*=\s*meta\.preference/u);
  assert.match(appSource, /themeToggleBtn\.innerHTML\s*=\s*THEME_ICONS\[meta\.icon\]/u);
  assert.match(appSource, /installShortcuts\(\{\s*onToggleSidebar:\s*\(\)\s*=>\s*sidebarCtrl\.toggle\(\)\s*\}\)/u);
  assert.match(rendererSource, /syncCanvasBounds\(force = false\)/u);
});

test('三态主题循环顺序、图标与中英文 Tooltip 精确匹配（system → light → dark → system）', () => {
  assert.deepEqual([...THEME_PREFERENCE_CYCLE], ['system', 'light', 'dark']);
  assert.equal(nextThemePreference('system'), 'light');
  assert.equal(nextThemePreference('light'), 'dark');
  assert.equal(nextThemePreference('dark'), 'system');
  assert.equal(nextThemePreference('invalid'), 'light');

  const sysZh = getThemeToggleMeta('system', false);
  assert.equal(sysZh.preference, 'system');
  assert.equal(sysZh.icon, 'monitor');
  assert.equal(sysZh.label, '外观：跟随系统（点击切换浅色）');

  const lightZh = getThemeToggleMeta('light', false);
  assert.equal(lightZh.preference, 'light');
  assert.equal(lightZh.icon, 'sun');
  assert.equal(lightZh.label, '外观：浅色模式（点击切换深色）');

  const darkZh = getThemeToggleMeta('dark', false);
  assert.equal(darkZh.preference, 'dark');
  assert.equal(darkZh.icon, 'moon');
  assert.equal(darkZh.label, '外观：深色模式（点击跟随系统）');

  assert.equal(getThemeToggleMeta('system', true).label, 'Theme: Follow System (Click for Light)');
  assert.equal(getThemeToggleMeta('light', true).label, 'Theme: Light (Click for Dark)');
  assert.equal(getThemeToggleMeta('dark', true).label, 'Theme: Dark (Click for System)');

  const locZh = getLocaleToggleMeta('zh-CN');
  assert.equal(locZh.icon, 'globe');
  assert.equal(locZh.nextLocale, 'en-US');
  assert.equal(locZh.label, '切换语言：English');

  const locEn = getLocaleToggleMeta('en-US');
  assert.equal(locEn.icon, 'globe');
  assert.equal(locEn.nextLocale, 'zh-CN');
  assert.equal(locEn.label, 'Switch Language: 简体中文');
});

test('Cmd+\\ / Ctrl+\\ 快捷键支持折叠与展开侧边栏，并在输入框聚焦或模态弹窗打开时不误触', async () => {
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevLocation = globalThis.location;
  const keydownListeners: Array<(event: Record<string, unknown>) => void> = [];
  let hasOpenDialog = false;

  class FakeHTMLElement {
    tagName: string;
    isContentEditable: boolean;
    constructor(tagName = 'DIV', isContentEditable = false) {
      this.tagName = tagName;
      this.isContentEditable = isContentEditable;
    }
  }

  globalThis.HTMLElement = FakeHTMLElement as unknown as typeof HTMLElement;
  globalThis.location = { hash: '#/workbench' } as unknown as Location;
  globalThis.document = {
    addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
      if (type === 'keydown') keydownListeners.push(fn);
    },
    querySelector(selector: string) {
      if (selector === 'dialog[open]') return hasOpenDialog ? {} : null;
      return null;
    },
  } as unknown as Document;

  try {
    const { installShortcuts } = (await import(pathToFileURL(path.resolve('src/desktop/ui/shortcuts.js')).href)) as {
      installShortcuts: (options?: { onToggleSidebar?: () => void }) => void;
    };
    let toggleCount = 0;
    installShortcuts({ onToggleSidebar: () => { toggleCount += 1; } });
    assert.equal(keydownListeners.length, 1);
    const dispatchKey = (event: Record<string, unknown>) => {
      let prevented = false;
      let stopped = false;
      keydownListeners[0]!({
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        key: '',
        code: '',
        target: new FakeHTMLElement('DIV'),
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        ...event,
      });
      return { prevented, stopped };
    };

    // macOS Cmd+\ 触发切换
    const macHit = dispatchKey({ metaKey: true, key: '\\', code: 'Backslash' });
    assert.equal(toggleCount, 1);
    assert.equal(macHit.prevented, true);
    assert.equal(macHit.stopped, true);

    // Win/Linux Ctrl+\（仅依赖 code）触发切换
    const winHit = dispatchKey({ ctrlKey: true, key: '¥', code: 'Backslash' });
    assert.equal(toggleCount, 2);
    assert.equal(winHit.prevented, true);

    // 输入框、文本域、下拉框、contentEditable 聚焦时不误触
    for (const target of [
      new FakeHTMLElement('INPUT'),
      new FakeHTMLElement('TEXTAREA'),
      new FakeHTMLElement('SELECT'),
      new FakeHTMLElement('DIV', true),
    ]) {
      const ignored = dispatchKey({ metaKey: true, key: '\\', code: 'Backslash', target });
      assert.equal(ignored.prevented, false);
    }
    assert.equal(toggleCount, 2);

    // 模态弹窗打开时不误触
    hasOpenDialog = true;
    const dialogIgnored = dispatchKey({ metaKey: true, key: '\\', code: 'Backslash' });
    assert.equal(dialogIgnored.prevented, false);
    assert.equal(toggleCount, 2);
  } finally {
    globalThis.document = prevDocument;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.location = prevLocation;
  }
});

test('侧栏方案 1 单行底栏与全高工作区样式满足浅色、深色、折叠态、演示隐藏与无 54px 顶栏偏移约束', () => {
  assert.match(appCss, /--sidebar-w:204px;/u);
  assert.match(appCss, /--sidebar-collapsed-w:60px;/u);
  assert.match(appCss, /\.c-ui \.c-app\{[^}]*height:100vh;width:100%;display:flex;flex-direction:row;[^}]*overflow:hidden/u);
  assert.match(appCss, /\.c-ui \.c-app>\.c-content\{flex:1;min-width:0;height:100vh;min-height:0\}/u);
  assert.match(appCss, /\.c-ui \.c-sidebar\{[^}]*transition:width 180ms cubic-bezier\(\.22,1,\.36,1\);/u);
  assert.match(shellCss, /\.c-ui \.c-app\{height:100vh;width:100%;display:flex;flex-direction:row;overflow:hidden\}/u);

  // 方案 1 极简合并单行底栏样式
  assert.match(appCss, /\.c-ui \.c-sidebar-foot\{[^}]*border-top:1px solid var\(--line\);[^}]*flex-direction:row;align-items:center;/u);
  assert.match(appCss, /\.c-ui \.c-mainnav\.c-sidebar-nav\.c-sidebar-nav-secondary\{flex:1;min-width:0;padding:0;overflow:visible\}/u);
  assert.match(appCss, /\.c-ui \.c-sidebar-foot-tools\{[^}]*flex:none;display:inline-flex;align-items:center;gap:2px;/u);
  assert.match(appCss, /\.c-ui \.c-sidebar-tool-btn\{[^}]*width:28px;height:28px;[^}]*border:0;background:transparent;/u);
  assert.match(appCss, /\.c-ui \.c-sidebar-tool-btn:hover\{background:var\(--sidebar-fill\);color:var\(--ink\)\}/u);
  assert.match(appCss, /\.c-ui \.c-app\.c-sidebar-collapsed \.c-sidebar-foot\{[^}]*flex-direction:column;align-items:center;/u);
  assert.match(appCss, /\.c-ui \.c-app\.c-sidebar-collapsed \.c-sidebar-tool-btn\{[^}]*width:36px;height:36px;min-height:36px;/u);
  assert.match(appCss, /\.c-ui \.c-app\.c-sidebar-collapsed \.c-nav-badge,\s*\.c-ui\.c-annotate-focus \.c-nav-badge\{[^}]*top:-1px;right:-3px;[^}]*min-width:14px;height:14px;[^}]*background:var\(--clay\);color:#FFFFFF;/u, '收起态数字角标应使用实心底色与小尺寸外置右上角避免遮挡透字');
  assert.match(appCss, /\.c-ui \.c-app\.c-sidebar-collapsed \.c-nav-approval-dot,\s*\.c-ui\.c-annotate-focus \.c-nav-approval-dot\{[^}]*top:auto;bottom:2px;right:2px;/u, '收起态 AI 待授权红点应位于右下角避免与右上角数字角标重叠');
  assert.doesNotMatch(appCss, /\.c-sidebar-utils|\.c-more-popover|\.c-sidebar-more-btn/u, 'app.css 不应残留旧底栏灰块与更多弹层样式');

  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-sidebar\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-mainnav\.c-sidebar-nav a\.c-on\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-sidebar-tool-btn\s*\{[^}]*border:0;\s*background:transparent;/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-sidebar-tool-btn:hover\s*\{[^}]*background:var\(--sidebar-fill\);/u);
  assert.doesNotMatch(qualityCss, /\.c-sidebar-utils|\.c-more-popover|\.c-sidebar-more-btn/u, 'quality.css 不应残留旧底栏与更多弹层暗色覆盖');
  assert.match(qualityCss, /\.c-ui \.c-workbench-view\.narrow-problems \.c-wb-right\s*\{[^}]*inset:0 0 0 auto;/u);

  assert.match(workbenchCss, /\.c-ui\.c-annotate-focus \.c-sidebar-foot\{[^}]*flex-direction:column;align-items:center;/u);
  assert.match(workbenchCss, /\.c-ui\.c-annotate-focus \.c-sidebar-tool-btn\{width:36px;height:36px;min-height:36px;/u);
  assert.match(workbenchCss, /\.c-ui\.c-present \.c-sidebar,/u);
  assert.match(viewerCss, /\.c-standalone-viewer \.c-sidebar,/u);
  assert.match(viewerCss, /\.c-ui \.c-viewer-topbar\{height:50px;/u);

  // 审查全部 desktop CSS 文件中不存在残留的 54px 顶栏高度/偏移
  const stylesDir = 'src/desktop/styles';
  for (const file of readdirSync(stylesDir).filter((name) => name.endsWith('.css'))) {
    const css = readFileSync(path.join(stylesDir, file), 'utf8');
    assert.doesNotMatch(css, /calc\(\s*100vh\s*-\s*54px\s*\)/u, `${file} 不应保留 calc(100vh - 54px)`);
    assert.doesNotMatch(css, /(?:^|[;{]\s*)(?:top|inset)\s*:\s*54px/u, `${file} 不应保留 top/inset: 54px 顶栏偏移`);
  }
});

test('侧栏控制器支持折叠持久化、transitionend 画布边界同步与窄窗自动收起恢复', () => {
  const makeEl = () => {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    return {
      dataset: {} as Record<string, string>,
      classList: {
        toggle(name: string, force?: boolean) {
          const next = force === undefined ? !classes.has(name) : Boolean(force);
          if (next) classes.add(name);
          else classes.delete(name);
          return next;
        },
        contains(name: string) { return classes.has(name); },
      },
      setAttribute(k: string, v: string) { attrs.set(k, String(v)); },
      getAttribute(k: string) { return attrs.get(k) ?? null; },
      removeAttribute(k: string) { attrs.delete(k); },
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners.get(type) || [];
        listeners.set(type, list.filter((item) => item !== fn));
      },
      dispatch(type: string, event: Record<string, unknown> = {}) {
        for (const fn of listeners.get(type) || []) fn(event);
      },
      contains() { return false; },
      append() { /* noop */ },
    };
  };

  const store = new Map<string, string>();
  const storage = {
    getItem(k: string) { return store.has(k) ? store.get(k)! : null; },
    setItem(k: string, v: string) { store.set(k, String(v)); },
  };
  const winListeners = new Map<string, Array<() => void>>();
  const syncCalls: boolean[] = [];
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    stonemarkViewBridge: {
      syncCanvasBounds(force: boolean) {
        syncCalls.push(Boolean(force));
      },
    },
    addEventListener(type: string, fn: () => void) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: () => void) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter((item) => item !== fn));
    },
  };
  const doc = { addEventListener() {}, removeEventListener() {} };

  const appRoot = makeEl();
  const sidebar = makeEl();
  const toggleBtn = makeEl();

  const ctrl = createSidebarController({
    appRoot,
    sidebar,
    toggleBtn,
    win,
    doc,
    storage,
  });

  // 初始展开
  assert.equal(ctrl.isCollapsed(), false);
  assert.equal(appRoot.classList.contains('c-sidebar-collapsed'), false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(toggleBtn.getAttribute('data-tooltip'), '收起侧边栏');
  assert.equal(toggleBtn.getAttribute('title'), null);

  // 点击折叠 -> 写入 localStorage 并立即同步画布边界
  toggleBtn.dispatch('click');
  assert.equal(ctrl.isCollapsed(), true);
  assert.equal(appRoot.classList.contains('c-sidebar-collapsed'), true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(toggleBtn.getAttribute('data-tooltip'), '展开侧边栏');
  assert.equal(store.get(SIDEBAR_STORAGE_KEY), 'true');
  assert.ok(syncCalls.includes(true));

  // transitionend(width) 触发强制边界同步
  const beforeCount = syncCalls.length;
  sidebar.dispatch('transitionend', { target: sidebar, propertyName: 'width' });
  assert.equal(syncCalls.length, beforeCount + 1);
  assert.equal(syncCalls.at(-1), true);

  // 点击展开 -> 写入 false
  toggleBtn.dispatch('click');
  assert.equal(ctrl.isCollapsed(), false);
  assert.equal(store.get(SIDEBAR_STORAGE_KEY), 'false');

  // 窄窗（740x520）自动收起，但不覆写用户 localStorage 偏好；拉宽后自动恢复展开
  win.innerWidth = 740;
  win.innerHeight = 520;
  for (const fn of winListeners.get('resize') || []) fn();
  assert.equal(ctrl.isCollapsed(), true);
  assert.equal(appRoot.classList.contains('c-sidebar-collapsed'), true);
  assert.equal(store.get(SIDEBAR_STORAGE_KEY), 'false');

  win.innerWidth = 1440;
  win.innerHeight = 900;
  for (const fn of winListeners.get('resize') || []) fn();
  assert.equal(ctrl.isCollapsed(), false);
  assert.equal(appRoot.classList.contains('c-sidebar-collapsed'), false);

  ctrl.destroy();
});
