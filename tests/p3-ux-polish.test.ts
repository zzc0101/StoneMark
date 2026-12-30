import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

class MiniEl {
  nodeType = 1;
  tagName: string;
  parentNode: MiniEl | null = null;
  childNodes: MiniEl[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  disabled = false;
  hidden = false;
  dataset: Record<string, string>;

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
      set: (_t, prop: string, val: string) => {
        this.attrs.set(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(val));
        return true;
      },
      deleteProperty: (_t, prop: string) => {
        this.attrs.delete(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });
  }

  get children(): MiniEl[] {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get className(): string {
    return this.attrs.get('class') || '';
  }

  set className(val: string) {
    this.attrs.set('class', String(val || ''));
  }

  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      add: (...names: string[]) => {
        const s = getSet();
        for (const n of names) if (n) s.add(n);
        this.className = [...s].join(' ');
      },
      remove: (...names: string[]) => {
        const s = getSet();
        for (const n of names) s.delete(n);
        this.className = [...s].join(' ');
      },
      contains: (name: string) => getSet().has(name),
      toggle: (name: string, force?: boolean) => {
        const s = getSet();
        const next = force === undefined ? !s.has(name) : Boolean(force);
        if (next) s.add(name);
        else s.delete(name);
        this.className = [...s].join(' ');
        return next;
      },
    };
  }

  get textContent(): string {
    if (this.nodeType === 3) return this._text;
    if (!this.childNodes.length) return this._text;
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = String(val ?? '');
    if (this.nodeType !== 3) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
    }
  }

  setAttribute(name: string, val: string) {
    this.attrs.set(name, String(val));
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  append(...items: Array<MiniEl | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      const node = typeof item === 'string'
        ? (() => { const t = new MiniEl('#text', 3); t._text = item; return t; })()
        : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...items: Array<MiniEl | string | null | undefined>) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this._text = '';
    this.append(...items);
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.childNodes.some((c) => c.contains(target));
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), fn]);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev: Record<string, any>) {
    const event: Record<string, any> = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {}

  getBoundingClientRect() {
    return { left: 10, top: 56, right: 194, bottom: 88, width: 184, height: 32 };
  }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    let rest = selector.trim();
    if (!rest) return false;
    while (rest.length) {
      const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
      if (tag) {
        if (this.tagName !== tag[0].toUpperCase()) return false;
        rest = rest.slice(tag[0].length);
        continue;
      }
      const cls = /^\.([a-z0-9_-]+)/i.exec(rest);
      if (cls) {
        if (!this.classList.contains(cls[1])) return false;
        rest = rest.slice(cls[0].length);
        continue;
      }
      const attr = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
      if (attr) {
        const [, k, v] = attr;
        const actual = this.getAttribute(k);
        if (v === undefined ? actual === null : actual !== v) return false;
        rest = rest.slice(attr[0].length);
        continue;
      }
      return false;
    }
    return true;
  }

  querySelectorAll(selector: string): MiniEl[] {
    const out: MiniEl[] = [];
    const walk = (n: MiniEl) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installMiniDom() {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new MiniEl('html');
  const body = new MiniEl('body');
  const store = new Map<string, string>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/', search: '', hash: '#/' };

  const doc: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    createTextNode: (t: string) => { const n = new MiniEl('#text', 3); n._text = String(t ?? ''); return n; },
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, [...(docListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, (docListeners.get(t) || []).filter((f) => f !== fn)),
  };

  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    document: doc,
    location: locationObj,
    localStorage,
    history: {
      pushState(_s: unknown, _t: string, url: string) {
        const idx = url.indexOf('#');
        locationObj.hash = idx >= 0 ? url.slice(idx) : '';
      },
      replaceState(_s: unknown, _t: string, url: string) {
        const idx = url.indexOf('#');
        locationObj.hash = idx >= 0 ? url.slice(idx) : '';
      },
    },
    addEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, [...(winListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: any) => {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: MiniEl,
    HTMLElement: MiniEl,
    Element: MiniEl,
    localStorage,
    location: locationObj,
    history: win.history,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
  });

  return {
    win,
    doc,
    body,
    store,
    restore: () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

test('P3 人话化格式化工具：formatRevisionLabel / formatProjectDisplayName / formatPlatformLabel 全面消除内部开发词', async () => {
  const labels = await import(pathToFileURL(path.resolve('src/desktop/ui/labels.js')).href) as {
    formatRevisionLabel: (id: unknown, opts?: Record<string, unknown>) => string;
    formatProjectDisplayName: (name: unknown, locale?: string) => string;
    formatPlatformLabel: (platform: unknown) => string;
  };

  // formatRevisionLabel：中英文、基线、最新、时间、短格式与兜底
  assert.equal(labels.formatRevisionLabel('R1', { locale: 'zh-CN' }), '第 1 版');
  assert.equal(labels.formatRevisionLabel('R1', { isBaseline: true, locale: 'zh-CN' }), '第 1 版（基线）');
  assert.equal(labels.formatRevisionLabel('R2', { isLatest: true, locale: 'zh-CN' }), '第 2 版 · 最新');
  assert.equal(labels.formatRevisionLabel('rev-3', { timestamp: '11:42', locale: 'zh-CN' }), '第 3 版 · 11:42');
  assert.equal(labels.formatRevisionLabel('R17', { locale: 'zh-CN' }), '第 17 版');
  assert.equal(labels.formatRevisionLabel('', { locale: 'zh-CN' }), '当前版本');
  assert.equal(labels.formatRevisionLabel('R1', { locale: 'en-US' }), 'v1');
  assert.equal(labels.formatRevisionLabel('R1', { isBaseline: true, locale: 'en-US' }), 'v1 (Baseline)');
  assert.equal(labels.formatRevisionLabel('R2', { isLatest: true, locale: 'en-US' }), 'v2 · Latest');
  assert.equal(labels.formatRevisionLabel('', { locale: 'en-US' }), 'Current');

  // formatProjectDisplayName：内置演示样例美化、普通项目名原样保留
  for (const legacy of ['订单验收样例 R17', '订单评审样例 R17', '订单验收样例 R18', 'orders-r17', 'orders-r18']) {
    assert.equal(labels.formatProjectDisplayName(legacy, 'zh-CN'), '订单管理示例', `${legacy} 中文应映射为订单管理示例`);
    assert.equal(labels.formatProjectDisplayName(legacy, 'en-US'), 'Order Management Demo', `${legacy} 英文应映射为 Order Management Demo`);
  }
  assert.equal(labels.formatProjectDisplayName('电商结算中心', 'zh-CN'), '电商结算中心');
  assert.equal(labels.formatProjectDisplayName('Checkout Prototype', 'en-US'), 'Checkout Prototype');

  // formatPlatformLabel：系统平台友好名称
  assert.equal(labels.formatPlatformLabel('darwin'), 'macOS');
  assert.equal(labels.formatPlatformLabel('win32'), 'Windows');
  assert.equal(labels.formatPlatformLabel('linux'), 'Linux');
});

test('P3 左上角品牌 Logo 去除「石标」印章副标，且扩充图标库完整覆盖设备/版本/图层/面板图标', async () => {
  const env = installMiniDom();
  try {
    const components = await import(pathToFileURL(path.resolve('src/desktop/ui/components.js')).href) as {
      brandLogo: () => MiniEl;
    };
    const icons = await import(pathToFileURL(path.resolve('src/desktop/ui/icons.js')).href) as {
      ICON_NAMES: readonly string[];
      svgIcon: (name: string) => string;
      iconEl: (name: string, cls?: string) => MiniEl;
    };

    const logo = components.brandLogo();
    assert.equal(logo.querySelector('.c-brand-seal'), null, '左上角品牌 Logo 不应再包含 .c-brand-seal「石标」印章副标');
    assert.ok(logo.querySelector('.c-brand-mark'), '应保留叠石图形 .c-brand-mark');
    assert.equal(logo.querySelector('.c-brand-wordmark')?.textContent, 'StoneMark');
    assert.doesNotMatch(logo.textContent, /石标/u, '左上角品牌区不应渲染「石标」文字副标');

    const addedIcons = ['monitor', 'laptop', 'tablet', 'smartphone', 'clock', 'history', 'layers', 'panel-right', 'ellipsis', 'refresh', 'folder', 'sparkles', 'compare', 'more'];
    for (const name of addedIcons) {
      assert.ok(icons.ICON_NAMES.includes(name), `icons.js 应导出图标：${name}`);
      const markup = icons.svgIcon(name);
      assert.match(markup, /width="16" height="16" viewBox="0 0 16 16"/u);
      const el = icons.iconEl(name);
      assert.equal(el.tagName, 'SVG');
    }
  } finally {
    env.restore();
  }
});

test('P3 新信息架构：侧栏彻底移除项目下拉与工作台入口，工作台提供顶部项目面包屑与无项目返回引导', async () => {
  const sidebarSrc = readFileSync('src/desktop/ui/sidebar.js', 'utf8');
  const appSrc = readFileSync('src/desktop/ui/app.js', 'utf8');
  assert.doesNotMatch(sidebarSrc, /c-project-popover|openProjectPopover|computeProjectPopoverPosition/u, 'sidebar.js 不应保留旧项目切换弹层');
  assert.doesNotMatch(appSrc, /c-project-pill|c-sidebar-nav-project|data-project-context-group/u, 'app.js 不应保留侧栏项目选择下拉与工作台分组');
  assert.match(appSrc, /primaryNavKeys\s*=\s*\['home',\s*'projects',\s*'board',\s*'flows',\s*'delivery'\]/u, '左侧主导航应只保留 5 个全局入口');
  assert.match(appSrc, /listGlobalIssues\?\.\(\{\s*status:\s*'readyForReview'\s*\}\)|listGlobalIssues\(\{\s*status:\s*'readyForReview'\s*\}\)/u, '侧栏待验收角标应优先从全局汇总接口获取');

  const env = installMiniDom();
  try {
    const wbMod = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as {
      mountWorkbench: (root: MiniEl, params?: Record<string, unknown>, ctx?: Record<string, unknown>) => void;
    };
    const root = new MiniEl('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];

    // 1. 无项目进入 /workbench：清晰引导前往「项目」页选择项目
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'empty' }, workspaceId: null }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      previewViewport: async () => ({ mode: 'responsive', displayScale: 1 }),
    };
    wbMod.mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    assert.equal(root.querySelector('.c-empty-guide-card'), null, '无激活项目进入工作台不应再渲染叠石大白卡');
    assert.equal(root.querySelector('.c-brand-mark-hero'), null, '工作台空态不应再渲染叠石大图标');
    assert.ok(root.querySelector('[data-quiet-empty="workbench"]'), '工作台无项目时应展示极简轻提示空态');
    const goProjectsBtn = root.querySelector('[data-empty-go-projects]');
    assert.ok(goProjectsBtn, '无激活项目进入工作台应提供「返回项目列表」按钮');
    goProjectsBtn!.click();
    assert.equal(env.win.location.hash, '#/projects');
    for (const fn of cleanups.splice(0)) fn();

    // 2. 有项目进入 /workbench：顶部渲染项目面包屑（返回项目 + 美化后的当前项目名）
    env.win.location.hash = '#/workbench';
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-demo',
        context: { kind: 'workspace', workspaceId: 'ws-demo' },
        index: { project: { name: '订单验收样例 R17', entryPageId: 'p1' }, pages: [{ pageId: 'p1', name: '首页', path: 'index.html', status: 'present' }] },
        preview: { workspaceId: 'ws-demo', revisionId: 'R1', pageId: 'p1', pagePath: 'index.html' },
        history: { revisions: [{ revisionId: 'R1' }] },
      }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      previewViewport: async () => ({ mode: 'responsive', displayScale: 1 }),
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    };
    wbMod.mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    const projectCrumb = root.querySelector('[data-wb-project-name]');
    const backBtn = root.querySelector('[data-wb-back-projects]');
    assert.ok(projectCrumb && backBtn, '工作台顶部应展示当前项目名称与「返回项目」按钮');
    assert.equal(projectCrumb!.textContent, '订单管理示例', '工作台面包屑项目名应经 formatProjectDisplayName 美化');
    backBtn!.click();
    assert.equal(env.win.location.hash, '#/projects', '点击「返回项目」应跳转 /projects');
    for (const fn of cleanups.splice(0)) fn();
  } finally {
    env.restore();
  }
});

test('P3 样式与全站视图回归守卫：零 .c-kicker / .c-brand-seal / .c-project-pill 残留、页头呼吸比例、模式岛窄窗折叠、统一空态卡与演示副本命名', () => {
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const settingsCss = readFileSync('src/desktop/styles/settings.css', 'utf8');
  const flowsCss = readFileSync('src/desktop/styles/flows.css', 'utf8');
  const issuesCss = readFileSync('src/desktop/styles/issues.css', 'utf8');
  const handoffCss = readFileSync('src/desktop/styles/handoff.css', 'utf8');
  const mainTs = readFileSync('src/desktop/main.ts', 'utf8');

  // 1. 清理已下线的侧栏项目选择器与 .c-brand-seal，确认全局筛选/项目标签与工作台面包屑样式存在
  assert.doesNotMatch(appCss, /\.c-project-popover|\.c-project-pill/u, 'app.css 不应残留已移除的侧栏项目选择器样式');
  assert.match(appCss, /\.c-ui \.c-project-filter-select\{/u);
  assert.match(appCss, /\.c-ui \.c-project-tag\{/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-breadcrumb\{/u);
  assert.doesNotMatch(appCss, /\.c-brand-seal/u, 'app.css 不应残留已下线的 .c-brand-seal');
  assert.doesNotMatch(workbenchCss, /\.c-brand-seal/u, 'workbench.css 不应残留已下线的 .c-brand-seal');

  // 2. 页头呼吸比例校准（方案 C 压薄通透页头）
  assert.match(appCss, /\.c-ui \.c-page-head\{[^}]*padding:14px 26px 12px;/u);
  assert.match(appCss, /\.c-ui \.c-page-head h1\{[^}]*margin:0;/u);
  assert.match(appCss, /\.c-ui \.c-page-head \.c-lead\{[^}]*margin-top:4px;/u);
  assert.match(settingsCss, /\.c-ui \.c-settings>\.c-page-head\{padding:14px 26px 12px\}/u);
  assert.match(flowsCss, /\.c-ui \.c-recording-head\{padding:14px 26px 14px\}/u);
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-page-head\{padding:14px 26px 12px\}/u);

  // 3. 图标化控件、窄窗模式岛与统一极简安静空态（无叠石大白卡）
  assert.match(appCss, /\.c-ui \.c-wb-icon-btn[\s\S]*?width:28px;min-width:28px;height:28px;/u);
  assert.match(appCss, /\.c-ui \.c-wb-select-wrap\{[^}]*height:28px;min-height:28px;/u);
  assert.match(appCss, /\.c-ui \.c-quiet-empty\{/u);
  assert.match(appCss, /\.c-ui \.c-quiet-empty-icon\{/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-quiet-empty-icon\{/u);
  assert.match(appCss, /\.c-ui \.c-quiet-empty-link\{/u);
  assert.doesNotMatch(appCss, /\.c-empty-guide-card|\.c-workspace-empty-card/u, 'app.css 不应再保留旧叠石大白卡样式');
  assert.match(workbenchCss, /@media\(max-width:1180px\)\{[^}]*\.c-ui \.c-wb-dock-kbd\{display:none\}/u, '窄窗 <=1180px 应先隐藏快捷键徽标保留中文模式名');
  assert.match(workbenchCss, /@media\(max-width:860px\)\{[^}]*\.c-ui \.c-wb-mode-label\{display:none\}/u, '更窄窗 <=860px 应再隐藏模式文字退化为纯图标');
  assert.match(workbenchCss, /\.c-ui \.c-workbench-body\.c-is-no-project\{/u);
  assert.match(workbenchCss, /\.c-ui \.c-workbench-body\.c-is-no-project \.c-quiet-empty-stage\{height:100%\}/u);
  assert.match(handoffCss, /\.c-ui \.c-handoff-rev-chip\{/u);

  // 4. 全站 18 个视图文件无 .c-kicker / R1·基线 / orders-r17 暴露
  const viewsDir = 'src/desktop/views';
  const viewFiles = readdirSync(viewsDir).filter((f) => f.endsWith('.js'));
  assert.ok(viewFiles.length >= 16, '应覆盖全站视图文件');
  for (const file of viewFiles) {
    const src = readFileSync(path.join(viewsDir, file), 'utf8');
    assert.doesNotMatch(src, /c-kicker/u, `${file} 不应残留 .c-kicker 眉标`);
    assert.doesNotMatch(src, /orders-r17/u, `${file} 不应向界面暴露 orders-r17 目录名`);
    assert.doesNotMatch(src, /R1\s*·\s*基线/u, `${file} 不应残留生硬的 R1 · 基线`);
  }

  // 5. main.ts 已移除 d03:open-demo-project 体验示例项目入口，且不改动仓库 samples/orders-r17 测试夹具源文件
  assert.doesNotMatch(mainTs, /d03:open-demo-project/u);
  const sampleManifest = JSON.parse(readFileSync('samples/orders-r17/stonemark.project.json', 'utf8'));
  assert.equal(sampleManifest.projectId, 'orders-demo', '不得修改仓库 samples/orders-r17 源文件');
});

test('全站 9 处按钮精修回归守卫：作用域隔离、尺寸边框齐平、单主按钮与无重复类', () => {
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const deliveryCss = readFileSync('src/desktop/styles/delivery.css', 'utf8');
  const flowsCss = readFileSync('src/desktop/styles/flows.css', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const settingsJs = readFileSync('src/desktop/views/settings.js', 'utf8');
  const projectsManageJs = readFileSync('src/desktop/views/projects-manage.js', 'utf8');
  const exportJs = readFileSync('src/desktop/views/export.js', 'utf8');

  // 1. delivery.css 不再污染全站 .c-input / .c-select
  assert.doesNotMatch(deliveryCss, /^\.c-ui \.c-select,\.c-ui \.c-input\{/mu, 'delivery.css 必须将 .c-select/.c-input 收紧到 .c-export-card');
  assert.match(deliveryCss, /\.c-ui \.c-export-card \.c-select,\.c-ui \.c-export-card \.c-input\{/u);

  // 2. 刷新按钮 30×30px / 8px / line-2，工作台顶栏统一 28px / line-2
  assert.match(appCss, /\.c-ui \.c-iconbtn\.c-board-refresh-btn,\s*\.c-ui \.c-iconbtn\.c-handoff-refresh-btn\{[^}]*width:30px;min-width:30px;height:30px;min-height:30px;padding:0;border-radius:8px;\s*border:1px solid var\(--line-2\);/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-back-projects\{[^}]*height:28px;min-height:28px;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-nav-row \.c-tab\{[^}]*height:28px;min-height:28px/u);

  // 3. 侧栏底部方案 1 极简单行、搜索框 34px、折叠态统一 36×36px
  assert.match(appCss, /\.c-ui \.c-sidebar-search \.c-sidebar-search-btn\{[^}]*height:34px;/u);
  assert.match(appCss, /\.c-ui \.c-sidebar-foot\{[^}]*border-top:1px solid var\(--line\);[^}]*flex-direction:row;align-items:center;/u);
  assert.match(appCss, /\.c-ui \.c-sidebar-tool-btn\{[^}]*width:28px;height:28px;[^}]*border:0;background:transparent;/u);
  assert.doesNotMatch(appCss, /\.c-sidebar-utils|\.c-sidebar-more-btn|\.c-more-popover/u);
  assert.match(appCss, /\.c-ui \.c-app\.c-sidebar-collapsed \.c-mainnav\.c-sidebar-nav a\{[^}]*width:36px;height:36px;/u);

  // 4. 暗色按钮质感 & 分段/空态链接防换行
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-btn\{background:rgba\(255,255,255,\.06\);/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-btn:hover:not\(:disabled\)\{[^}]*background:rgba\(255,255,255,\.10\)/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-btn\.c-primary\{[^}]*border-color:transparent;/u);
  assert.match(appCss, /\.c-ui \.c-viewseg button\{[^}]*white-space:nowrap;flex:none;/u);
  assert.match(appCss, /\.c-ui \.c-quiet-empty-link\{[^}]*white-space:nowrap;flex:none;/u);

  // 5. 流程详情头防溢出 + 30px 版本框 + 节奏按钮防换行
  assert.match(flowsCss, /\.c-flow-detail-head\{[^}]*flex-wrap:wrap;/u);
  assert.match(flowsCss, /\.c-ui \.c-wb-select-wrap\.c-flow-rev-wrap\{height:30px;min-height:30px;border-radius:8px\}/u);
  assert.match(flowsCss, /\.c-ui \.c-pace-seg button\{[^}]*white-space:nowrap;flex:none;/u);

  // 6. 设置页无重复 c-btn 类、无双保存冗余；项目管理危险区移除保存为模板；交付顶栏按钮对齐 30px
  assert.doesNotMatch(settingsJs, /button\([^)]*class:\s*'c-btn\b/u, 'settings.js 调用 button() 不得再传入重复 c-btn 类');
  assert.doesNotMatch(projectsManageJs, /c-danger-note[\s\S]*saveTemplate|saveTemplate[\s\S]*c-danger-note.*\[archive,\s*saveTemplate/u);
  assert.doesNotMatch(exportJs, /deliveryBackAll[\s\S]{0,60}size:\s*'sm'|size:\s*'sm'[\s\S]{0,60}deliveryBackAll/u, '交付顶栏「返回全部项目」不应使用 sm 高度');
});
