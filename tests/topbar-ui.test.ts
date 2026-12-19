import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

type SidebarModule = {
  SIDEBAR_STORAGE_KEY: string;
  computeMorePopoverPosition: (input: {
    btnRect: { left: number; top: number; right: number; bottom: number };
    sidebarRect: { left: number; top: number; right: number; bottom: number };
    popWidth: number;
    popHeight: number;
    viewportWidth: number;
    viewportHeight: number;
    collapsed: boolean;
    margin?: number;
  }) => { left: number; top: number };
  createSidebarController: (input: Record<string, unknown>) => {
    isCollapsed: () => boolean;
    toggle: () => void;
    openMorePopover: () => Promise<void>;
    closeMorePopover: (opts?: { restoreFocus?: boolean }) => boolean;
    destroy: () => void;
  };
};

const {
  SIDEBAR_STORAGE_KEY,
  computeMorePopoverPosition,
  createSidebarController,
} = (await import(pathToFileURL(path.resolve('src/desktop/ui/sidebar.js')).href)) as SidebarModule;

const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
const rendererSource = readFileSync('src/desktop/renderer.js', 'utf8');
const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
const shellCss = readFileSync('src/desktop/styles/shell.css', 'utf8');
const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
const viewerCss = readFileSync('src/desktop/styles/viewer.css', 'utf8');
const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');

test('壳层使用可折叠左侧栏替代全局顶栏，保留分享图标、一键主题切换按钮与更多入口，并移除假账号占位', () => {
  assert.doesNotMatch(appSource, /<div class="c-topbar">/u, '壳层不应再渲染旧全局顶栏 .c-topbar');
  const sidebarMatch = appSource.match(/<aside class="c-sidebar" aria-label="主侧栏">[\s\S]*?<\/aside>/u);
  assert.ok(sidebarMatch, '应在 src/desktop/ui/app.js 中找到 <aside class="c-sidebar" aria-label="主侧栏">');
  const sidebarHtml = sidebarMatch[0];

  // 头部 Logo 槽位与折叠切换按钮（使用统一 16px SVG 图标库）
  assert.match(sidebarHtml, /<div class="c-sidebar-head">[\s\S]*?<span data-brand-slot><\/span>[\s\S]*?<button class="c-sidebar-toggle" data-sidebar-toggle type="button" aria-expanded="true" aria-label="收起侧边栏" title="收起侧边栏">\$\{svgIcon\('sidebar-toggle',\s*'c-sidebar-toggle-icon'\)\}<\/button>/u);

  // 上部搜索按钮
  assert.match(sidebarHtml, /<div class="c-sidebar-search">[\s\S]*?<button class="c-cmdk-btn c-sidebar-search-btn" data-search type="button"[\s\S]*?<span class="c-sidebar-search-label">搜索<\/span><kbd>\$\{modKey\}K<\/kbd><\/button>/u);

  // 中部主导航（6 项，含置顶「首页」）与底部辅助导航（设置）
  assert.match(sidebarHtml, /<nav class="c-mainnav c-sidebar-nav" aria-label="主导航"><\/nav>/u);
  assert.match(sidebarHtml, /<nav class="c-mainnav c-sidebar-nav c-sidebar-nav-secondary" aria-label="辅助导航"><\/nav>/u);
  assert.match(appSource, /primaryNavKeys\s*=\s*\['home',\s*'projects',\s*'workbench',\s*'board',\s*'flows',\s*'delivery'\]/u);
  assert.match(appSource, /link\.dataset\.nav\s*=\s*page\.nav/u);
  assert.match(appSource, /if\s*\(page\.key === 'settings'\)\s*secondaryNav\?\.append\(link\)/u);

  // 底部工具行：分享图标 + 一键深浅主题切换按钮 + 更多按钮（不再保留假账号占位）
  const utilsMatch = sidebarHtml.match(/<div class="c-sidebar-utils">[\s\S]*?<\/div>/u);
  assert.ok(utilsMatch, '应在侧栏底部找到 .c-sidebar-utils 工具行');
  const utilsHtml = utilsMatch[0];

  assert.doesNotMatch(utilsHtml, /class="c-textlink"/u, '分享按钮不应再使用旧 .c-textlink 文本样式');
  assert.doesNotMatch(utilsHtml, /class="c-avatar"/u, '侧栏不应再使用旧 .c-avatar 样式');
  assert.doesNotMatch(utilsHtml, />你<\/button>/u, '侧栏不应再渲染“你”头像文字');
  assert.doesNotMatch(utilsHtml, /c-topbar-account-slot|data-user|aria-disabled="true"/u, '假“账号”占位按钮应已彻底移除');

  assert.match(
    utilsHtml,
    /<button class="c-topbar-icon-btn" data-share type="button" aria-label="分享" title="分享">\$\{svgIcon\('share',\s*'c-topbar-icon'\)\}<\/button>/u,
  );
  assert.match(
    utilsHtml,
    /<button class="c-topbar-icon-btn c-theme-toggle-btn" data-theme-toggle type="button" aria-label="切换为深色主题" title="切换为深色主题" aria-pressed="false">\$\{svgIcon\('moon',\s*'c-topbar-icon'\)\}<\/button>/u,
  );
  assert.match(
    utilsHtml,
    /<button class="c-iconbtn c-sidebar-more-btn" data-more type="button" aria-label="更多" aria-haspopup="menu" aria-expanded="false" title="更多操作">\$\{svgIcon\('more',\s*'c-topbar-icon'\)\}<\/button>/u,
  );
  assert.match(
    appSource,
    /<kbd>\$\{modKey\}\\\\<\/kbd><span data-shortcut-toggle-sidebar>收起或展开侧边栏<\/span>/u,
    '快捷键帮助弹窗应包含侧边栏折叠快捷键说明',
  );
});

test('一键主题切换按钮同步状态与持久化，分享入口保持弹窗行为，画布桥暴露 syncCanvasBounds', () => {
  assert.doesNotMatch(appSource, /\[data-user\]|暂未开放用户管理/u, '不应残留假账号占位及其“暂未开放”提示');
  assert.match(
    appSource,
    /\['\[data-theme-toggle\]',\s*\(\)\s*=>\s*\{[\s\S]*?const next = host\.dataset\.theme === 'dark' \? 'light' : 'dark';[\s\S]*?window\.stonemarkTheme\?\.set\?\.\(next\);[\s\S]*?\}\]/u,
  );
  assert.match(appSource, /localStorage\.setItem\('stonemark-theme',\s*value\)/u);
  assert.match(appSource, /window\.stonemarkDesktop\?\.setThemePreference\?\.\(value\)/u);
  assert.match(appSource, /new CustomEvent\('stonemark:theme-changed'/u);
  assert.match(appSource, /syncThemeToggleBtn\(actual\)/u);
  assert.match(appSource, /themeToggleBtn\.setAttribute\('aria-pressed',\s*String\(isDark\)\)/u);
  assert.match(appSource, /themeToggleBtn\.innerHTML\s*=\s*isDark\s*\?\s*THEME_ICON_SUN\s*:\s*THEME_ICON_MOON/u);
  assert.match(appSource, /installShortcuts\(\{\s*onToggleSidebar:\s*\(\)\s*=>\s*sidebarCtrl\.toggle\(\)\s*\}\)/u);
  assert.match(appSource, /\['\[data-share\]',\s*async\s*\(\)\s*=>\s*\{/u);
  assert.match(appSource, /modal\('本机只读评审分享'/u);
  assert.match(rendererSource, /syncCanvasBounds\(force = false\)/u);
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

test('侧栏与全高工作区样式满足浅色、深色、演示隐藏、独立只读视图与无 54px 顶栏偏移约束', () => {
  assert.match(appCss, /--sidebar-w:204px;/u);
  assert.match(appCss, /--sidebar-collapsed-w:60px;/u);
  assert.match(appCss, /\.c-ui \.c-app\{[^}]*height:100vh;width:100%;display:flex;flex-direction:row;[^}]*overflow:hidden/u);
  assert.match(appCss, /\.c-ui \.c-app>\.c-content\{flex:1;min-width:0;height:100vh;min-height:0\}/u);
  assert.match(appCss, /\.c-ui \.c-sidebar\{[^}]*transition:width 180ms cubic-bezier\(\.22,1,\.36,1\);/u);
  assert.match(shellCss, /\.c-ui \.c-app\{height:100vh;width:100%;display:flex;flex-direction:row;overflow:hidden\}/u);

  assert.match(appCss, /\.c-ui \.c-topbar-icon-btn,\.c-ui \.c-topbar-account-slot\{[^}]*width:32px;height:32px;/u);
  assert.match(appCss, /\.c-ui \.c-topbar-icon\{width:15px;height:15px;/u);
  assert.match(appCss, /\.c-ui \.c-topbar-account-slot\{[^}]*border:1px dashed var\(--line-2\);/u);
  assert.match(
    appCss,
    /\.c-ui \.c-topbar-icon-btn:focus-visible,\.c-ui \.c-topbar-account-slot:focus-visible\{[^}]*outline:2px solid var\(--clay\);outline-offset:2px;/u,
  );

  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-sidebar\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-mainnav\.c-sidebar-nav a\.c-on\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-more-popover\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-topbar-icon-btn\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-topbar-icon-btn:hover\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-topbar-account-slot\s*\{/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-topbar-account-slot:hover\s*\{/u);
  assert.match(qualityCss, /\.c-ui \.c-workbench-view\.narrow-problems \.c-wb-right\s*\{[^}]*inset:0 0 0 auto;/u);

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

test('更多菜单浮层定位在展开、折叠和 740x520 窄窗下均向上/向右弹出且永不裁切', () => {
  // 展开态（204px 侧栏，1440x900 视口）：在按钮上方弹出并停留在侧栏列内
  const expandedPos = computeMorePopoverPosition({
    btnRect: { left: 162, top: 856, right: 194, bottom: 888 },
    sidebarRect: { left: 0, top: 0, right: 204, bottom: 900 },
    popWidth: 184,
    popHeight: 196,
    viewportWidth: 1440,
    viewportHeight: 900,
    collapsed: false,
  });
  assert.ok(expandedPos.left >= 8 && expandedPos.left + 184 <= 204, `展开态应落在侧栏内: ${JSON.stringify(expandedPos)}`);
  assert.ok(expandedPos.top >= 8 && expandedPos.top + 196 <= 856, `展开态应在按钮上方且不裁切: ${JSON.stringify(expandedPos)}`);

  // 折叠态（60px 图标轨，1440x900 视口）：向右侧弹出并向上对齐按钮底部
  const collapsedPos = computeMorePopoverPosition({
    btnRect: { left: 14, top: 856, right: 46, bottom: 888 },
    sidebarRect: { left: 0, top: 0, right: 60, bottom: 900 },
    popWidth: 184,
    popHeight: 196,
    viewportWidth: 1440,
    viewportHeight: 900,
    collapsed: true,
  });
  assert.equal(collapsedPos.left, 68);
  assert.ok(collapsedPos.top >= 8 && collapsedPos.top + 196 <= 892, `折叠态不应裁切底边: ${JSON.stringify(collapsedPos)}`);

  // 窄窗（740x520，折叠态 60px）
  const narrowPos = computeMorePopoverPosition({
    btnRect: { left: 14, top: 476, right: 46, bottom: 508 },
    sidebarRect: { left: 0, top: 0, right: 60, bottom: 520 },
    popWidth: 184,
    popHeight: 196,
    viewportWidth: 740,
    viewportHeight: 520,
    collapsed: true,
  });
  assert.ok(narrowPos.left >= 8 && narrowPos.left + 184 <= 732);
  assert.ok(narrowPos.top >= 8 && narrowPos.top + 196 <= 512);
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

  const host = makeEl();
  const appRoot = makeEl();
  const sidebar = makeEl();
  const toggleBtn = makeEl();
  const moreBtn = makeEl();

  const ctrl = createSidebarController({
    host,
    appRoot,
    sidebar,
    toggleBtn,
    moreBtn,
    onNavigate: () => {},
    onOpenKeyboardHelp: () => {},
    win,
    doc,
    storage,
  });

  // 初始展开
  assert.equal(ctrl.isCollapsed(), false);
  assert.equal(appRoot.classList.contains('c-sidebar-collapsed'), false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(toggleBtn.getAttribute('title'), '收起侧边栏');

  // 点击折叠 -> 写入 localStorage 并立即同步画布边界
  toggleBtn.dispatch('click');
  assert.equal(ctrl.isCollapsed(), true);
  assert.equal(appRoot.classList.contains('c-sidebar-collapsed'), true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(toggleBtn.getAttribute('title'), '展开侧边栏');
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
