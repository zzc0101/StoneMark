import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  value = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  open = false;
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

  get parentElement(): MiniEl | null { return this.parentNode; }
  get children(): MiniEl[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean { return true; }
  get nodeValue(): string { return this._text; }
  set nodeValue(val: string) { this._text = String(val ?? ''); }
  get className(): string { return this.attrs.get('class') || ''; }
  set className(val: string) { this.attrs.set('class', String(val || '')); }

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
    const str = String(val ?? '');
    if (this.nodeType === 3) {
      this._text = str;
      return;
    }
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this._text = '';
    if (str) {
      const txt = new MiniEl('#text', 3);
      txt._text = str;
      txt.parentNode = this;
      this.childNodes.push(txt);
    }
  }

  setAttribute(name: string, val: string) { this.attrs.set(name, String(val)); }
  getAttribute(name: string): string | null { return this.attrs.has(name) ? this.attrs.get(name)! : null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }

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
  select() {}
  scrollIntoView() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 200, bottom: 36, width: 200, height: 36 }; }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    if (selector.includes(',')) return selector.split(',').some((p) => this.matches(p.trim()));
    const parts = selector.trim().split(/\s+/u);
    const matchSingle = (el: MiniEl, s: string): boolean => {
      let rest = s.trim();
      if (!rest) return false;
      while (rest.length) {
        const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
        if (tag) {
          if (el.tagName !== tag[0].toUpperCase()) return false;
          rest = rest.slice(tag[0].length);
          continue;
        }
        const cls = /^\.([a-z0-9_-]+)/i.exec(rest);
        if (cls) {
          if (!el.classList.contains(cls[1]!)) return false;
          rest = rest.slice(cls[0].length);
          continue;
        }
        const attr = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
        if (attr) {
          const [, k, v] = attr;
          const actual = el.getAttribute(k!);
          if (v === undefined ? actual === null : actual !== v) return false;
          rest = rest.slice(attr[0].length);
          continue;
        }
        return false;
      }
      return true;
    };
    if (!matchSingle(this, parts[parts.length - 1]!)) return false;
    let cur = this.parentNode;
    let idx = parts.length - 2;
    while (cur && idx >= 0) {
      if (matchSingle(cur, parts[idx]!)) idx -= 1;
      cur = cur.parentNode;
    }
    return idx < 0;
  }

  closest(selector: string): MiniEl | null {
    let cur: MiniEl | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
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

class StubMutationObserver {
  observe() {}
  disconnect() {}
}

function installEnv() {
  const saved = new Map<string, unknown>();
  const keys = [
    'window', 'document', 'Node', 'HTMLElement', 'Element', 'MutationObserver',
    'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame', 'CSS',
  ];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new MiniEl('html');
  const body = new MiniEl('body');
  const ui = new MiniEl('div');
  ui.className = 'c-ui';
  body.append(ui);
  const store = new Map<string, string>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/', search: '', hash: '#/workbench' };

  const doc: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    createTextNode: (t: string) => { const n = new MiniEl('#text', 3); n._text = String(t ?? ''); return n; },
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: () => {},
    removeEventListener: () => {},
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
    MutationObserver: StubMutationObserver,
    localStorage,
    location: locationObj,
    history: win.history,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
    CSS: { escape: (v: string) => v },
  });

  return {
    win,
    doc,
    ui,
    store,
    restore() {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

const tick = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('工作台 CSS 排版修复守卫：顶栏防裁切、右侧栏防折行溢出、纯图标模式按钮居中、窄屏抽屉零冲突', () => {
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');
  const appJs = readFileSync('src/desktop/ui/app.js', 'utf8');

  // 1. 顶栏防裁切与下拉省略保护
  assert.match(workbenchCss, /\.c-ui \.c-wb-nav-row \.c-tabstrip\{[^}]*flex:1 1 0;min-width:0;overflow:auto;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-nav-row \.c-tab\{[^}]*flex:none;white-space:nowrap;height:28px;min-height:28px/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-page-select\{[^}]*flex:none;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-select\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-back-projects\{[^}]*width:28px;min-width:28px;height:28px;min-height:28px;/u);

  // 2. 右侧栏标题防折行 & 底部「交给 AI」按钮防溢出
  assert.match(workbenchCss, /\.c-ui \.c-wb-left \.c-head\{[^}]*flex-wrap:wrap;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-left \.c-head \.c-t\{[^}]*white-space:nowrap/u);
  assert.match(workbenchCss, /\.c-ui \.c-product-workbench \.c-wb-ai-button\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/u);

  // 3. 窄屏 <=1180px / <=860px 不再对纯图标 28x28 的 .c-wb-mode-btn 强加左右 padding
  assert.doesNotMatch(workbenchCss, /@media\(max-width:1180px\)\{[^}]*\.c-wb-mode-btn/u);
  assert.doesNotMatch(workbenchCss, /@media\(max-width:860px\)\{[^}]*\.c-wb-mode-btn/u);

  // 4. <=1080px 规则与 quality.css 的 narrow-problems & 空项目态完全不冲突
  assert.match(workbenchCss, /@media\(max-width:1080px\)\{[^}]*\.c-workbench-view:not\(\.narrow-problems\) \.c-workbench-body:not\(\.c-is-no-project\)/u);
  assert.doesNotMatch(workbenchCss, /@media\(max-width:1080px\)\{[^}]*grid-template-rows:minmax\(320px,1fr\) 280px/u);
  assert.match(qualityCss, /\.c-ui \.c-problem-tab\s*\{[^}]*writing-mode:horizontal-tb;/u);
  assert.match(qualityCss, /\.c-ui \.c-workbench-view\.c-is-no-project \.c-problem-tab/u);

  // 5. app.js 挂载 installTooltips 且窄屏抽屉文案名实相符（动态 / Activity）
  assert.match(appJs, /import \{ installTooltips \} from '\.\/tooltip\.js';/u);
  assert.match(appJs, /installTooltips\(\);/u);
  assert.match(appJs, /const label = en \? 'Activity' : '动态';/u);
});

test('工作台运行态回归：8 处 Bug 全部修复、零残留原生 title、中英文切换即时同步无中文残留', async () => {
  const env = installEnv();
  try {
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    let vpListener: ((vp: any) => void) | null = null;
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-polish',
        context: { kind: 'workspace', workspaceId: 'ws-polish' },
        index: {
          project: {
            name: '订单验收样例 R17',
            entryPageId: 'p1',
            modules: [{ id: 'm1', name: '订单' }, { id: 'm2', name: '运营' }],
          },
          pages: [
            { pageId: 'p1', moduleId: 'm1', name: '订单列表', path: 'orders.html', status: 'present' },
            { pageId: 'p2', moduleId: 'm1', name: '订单详情', path: 'detail.html', status: 'present' },
            { pageId: 'p3', moduleId: 'm1', name: '审核记录', path: 'review.html', status: 'present' },
            { pageId: 'p4', moduleId: 'm1', name: '归档订单', path: 'archived.html', status: 'present' },
            { pageId: 'p5', moduleId: 'm2', name: '运营看板', path: 'operations.html', status: 'present' },
          ],
        },
        preview: { workspaceId: 'ws-polish', revisionId: 'R12', pageId: 'p1', pagePath: 'orders.html', canGoBack: true, canGoForward: true },
        history: {
          latestRevisionId: 'R12',
          baseline: { revisionId: 'R12' },
          revisions: [{ revisionId: 'R12' }, { revisionId: 'R11' }],
          events: [
            { at: '2026-12-23T08:00:00.000Z', kind: 'created' },
            { at: '2026-12-23T09:00:00.000Z', kind: 'revisionLinked' },
          ],
        },
      }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      previewViewport: async () => ({ mode: 'responsive', width: 0, height: 0, displayScale: 1, isCustomZoom: false, isPanned: false }),
      onPreviewViewport: (fn: (vp: any) => void) => { vpListener = fn; return () => {}; },
      listFeedbackIssues: async () => ({
        items: [{
          reviewId: 'rev-polish-1',
          status: 'draft',
          draft: { version: 1, fields: { expected: 'Fix button spacing' }, evidence: { path: 'orders.html' } },
        }],
        nextOffset: null,
      }),
    };

    const translator = i18nMod.installDomAutoTranslator(env.ui);
    const root = new MiniEl('section');
    env.ui.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(8);

    // 1. 工作台内任何按钮/控件均不再残留原生 title（统一改为 data-tooltip）
    const nativeTitled = root.querySelectorAll('[title]');
    assert.deepEqual(nativeTitled.map((el) => `${el.tagName}.${el.className}`), [], '工作台内不应残留原生 title 属性');

    // 2. 全部页面下拉与问题行主体已接入 data-tooltip
    const pageSelect = root.querySelector('.c-wb-page-select')!;
    assert.ok(pageSelect, '超过 4 页时应渲染全部页面下拉框');
    assert.equal(pageSelect.getAttribute('data-tooltip'), '共 5 个已登记页面');
    const rowBody = root.querySelector('.c-issue-row-body')!;
    assert.equal(rowBody.getAttribute('data-tooltip'), '点击查看问题详情或验收对比');

    // 3. responsive 模式文案与动态历史映射
    assert.match(root.querySelector('.c-canvas-bar-meta')!.textContent, /自适应 · 随画布/u);
    assert.doesNotMatch(root.querySelector('.c-canvas-bar-meta')!.textContent, /桌面 1440/u);
    vpListener!({ mode: 'responsive', width: 1360, height: 820, displayScale: 1, isCustomZoom: false, isPanned: false });
    assert.match(root.querySelector('.c-canvas-bar-meta')!.textContent, /自适应 1360 × 820/u);
    const recentText = root.querySelector('.c-wb-recent-host')!.textContent;
    assert.match(recentText, /正在预览：订单列表/u);
    assert.match(recentText, /提出问题/u);
    assert.match(recentText, /关联修订/u);

    // 4. 勾选问题后在英文模式下无闪烁直接输出英文按钮与计数，且整个工作台含 data-tooltip 无残留中文
    const checkbox = root.querySelector('.c-issue-row-check input')!;
    checkbox.checked = true;
    checkbox.dispatchEvent({ type: 'change' });
    assert.match(root.querySelector('.c-wb-ai-button')!.textContent, /交给 .*（1）/u);

    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    await tick(8);
    translator.refresh();

    assert.match(root.querySelector('.c-wb-ai-button')!.textContent, /^Send to .+ \(1\)$/u, '英文模式下「交给 AI」按钮应同步更新为英文');
    assert.equal(root.querySelector('.c-wb-selection-note')!.textContent, '1 issue selected');
    assert.equal(root.querySelector('[data-wb-back-projects]')!.getAttribute('data-tooltip'), 'Back to Projects');
    assert.equal(root.querySelector('[data-wb-mode="annotate"]')!.getAttribute('data-tooltip'), 'Annotate Mode');
    assert.equal(root.querySelector('[data-wb-mode="annotate"]')!.getAttribute('data-tooltip-kbd'), 'C');
    assert.equal(root.querySelector('.c-wb-page-select')!.getAttribute('data-tooltip'), '5 registered pages');
    assert.equal(root.querySelector('.c-issue-row-body')!.getAttribute('data-tooltip'), 'Click to view issue detail or diff comparison');
    assert.match(root.querySelector('.c-wb-recent-host')!.textContent, /Previewing: Order List/u);
    assert.match(root.querySelector('.c-issue-row-meta')!.textContent, /Pending · Order List/u);

    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    translator.destroy();
    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('sidebar.js 展开/折叠态自动切换底部工具图标与导航项 Tooltip 方向并清除原生 title', async () => {
  const env = installEnv();
  try {
    const { createSidebarController } = await import(pathToFileURL(path.resolve('src/desktop/ui/sidebar.js')).href) as any;

    const appRoot = new MiniEl('div');
    appRoot.className = 'c-app';
    const sidebar = new MiniEl('aside');
    sidebar.className = 'c-sidebar';

    const toggleBtn = new MiniEl('button');
    toggleBtn.setAttribute('data-sidebar-toggle', '');
    toggleBtn.setAttribute('title', '旧提示');

    const nav = new MiniEl('nav');
    nav.className = 'c-mainnav c-sidebar-nav';
    const homeLink = new MiniEl('a');
    homeLink.setAttribute('title', '旧导航提示');
    const navLabel = new MiniEl('span');
    navLabel.className = 'c-nav-label';
    navLabel.textContent = '首页';
    homeLink.append(navLabel);
    nav.append(homeLink);

    const secondaryNav = new MiniEl('nav');
    secondaryNav.className = 'c-mainnav c-sidebar-nav c-sidebar-nav-secondary';
    const settingsLink = new MiniEl('a');
    settingsLink.setAttribute('title', '旧设置提示');
    const settingsLabel = new MiniEl('span');
    settingsLabel.className = 'c-nav-label';
    settingsLabel.textContent = '设置';
    settingsLink.append(settingsLabel);
    secondaryNav.append(settingsLink);

    const tools = new MiniEl('div');
    tools.className = 'c-sidebar-foot-tools';
    const localeBtn = new MiniEl('button');
    localeBtn.className = 'c-sidebar-tool-btn';
    localeBtn.setAttribute('data-locale-toggle', '');
    localeBtn.setAttribute('data-tooltip', '切换语言：English');
    localeBtn.setAttribute('data-tooltip-pos', 'top');
    localeBtn.setAttribute('title', '旧语言提示');
    const themeBtn = new MiniEl('button');
    themeBtn.className = 'c-sidebar-tool-btn c-theme-toggle-btn';
    themeBtn.setAttribute('data-theme-toggle', '');
    themeBtn.setAttribute('data-tooltip', '外观：跟随系统（点击切换浅色）');
    themeBtn.setAttribute('data-tooltip-pos', 'top');
    themeBtn.setAttribute('title', '旧主题提示');
    tools.append(localeBtn, themeBtn);

    const foot = new MiniEl('div');
    foot.className = 'c-sidebar-foot';
    foot.append(secondaryNav, tools);

    sidebar.append(toggleBtn, nav, foot);
    appRoot.append(sidebar);
    env.ui.append(appRoot);

    const ctrl = createSidebarController({
      appRoot,
      sidebar,
      toggleBtn,
      win: env.win,
      doc: env.doc,
      storage: env.win.localStorage,
    });

    // 展开态：底部 2 个无框工具图标用 top，导航项（含设置）不挂 data-tooltip，且无原生 title
    assert.equal(ctrl.isCollapsed(), false);
    assert.equal(localeBtn.getAttribute('data-tooltip-pos'), 'top');
    assert.equal(themeBtn.getAttribute('data-tooltip-pos'), 'top');
    assert.equal(localeBtn.getAttribute('title'), null);
    assert.equal(themeBtn.getAttribute('title'), null);
    assert.equal(toggleBtn.getAttribute('title'), null);
    assert.equal(homeLink.getAttribute('data-tooltip'), null);
    assert.equal(homeLink.getAttribute('title'), null);
    assert.equal(settingsLink.getAttribute('data-tooltip'), null);
    assert.equal(settingsLink.getAttribute('title'), null);

    // 折叠态：底部 2 个工具图标切为 right，导航项（含设置）自动挂 data-tooltip + right
    ctrl.toggle();
    assert.equal(ctrl.isCollapsed(), true);
    assert.equal(localeBtn.getAttribute('data-tooltip-pos'), 'right');
    assert.equal(themeBtn.getAttribute('data-tooltip-pos'), 'right');
    assert.equal(homeLink.getAttribute('data-tooltip'), '首页');
    assert.equal(homeLink.getAttribute('data-tooltip-pos'), 'right');
    assert.equal(settingsLink.getAttribute('data-tooltip'), '设置');
    assert.equal(settingsLink.getAttribute('data-tooltip-pos'), 'right');
    assert.equal(toggleBtn.getAttribute('data-tooltip'), '展开侧边栏');

    ctrl.destroy();
  } finally {
    env.restore();
  }
});

test('i18n.js EXACT_ZH_TO_EN 无任何重复键，且关键译文（高优先级、V/H/C/R/P）准确', async () => {
  const src = readFileSync('src/desktop/ui/i18n.js', 'utf8');
  const mapStart = src.indexOf('const EXACT_ZH_TO_EN = new Map([');
  const mapEnd = src.indexOf(']);', mapStart);
  const body = src.slice(mapStart, mapEnd);
  const keys = [...body.matchAll(/\[\s*'((?:[^'\\]|\\.)*)'\s*,/g)].map((m) => m[1]!);
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const k of keys) {
    if (seen.has(k)) duplicates.push(k);
    else seen.add(k);
  }
  assert.deepEqual(duplicates, [], `EXACT_ZH_TO_EN 存在重复键：${duplicates.join(', ')}`);

  const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as any;
  assert.equal(i18nMod.translateText('高', 'en-US'), 'High');
  assert.equal(i18nMod.translateText('评审问题', 'en-US'), 'Review Issues');
  assert.equal(
    i18nMod.translateText('V 浏览 · H 抓手拖曳 · C 标注 · R 录制 · P 演示模式', 'en-US'),
    'V Browse · H Hand Pan · C Annotate · R Record · P Present',
  );
});

test('工作台多页面切换器：上下页箭头顺序切页、动态最近页签停靠/淘汰/关闭与可搜索全部页面弹层', async () => {
  const env = installEnv();
  try {
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const openedPages: string[] = [];
    let currentPageId = 'p2';
    let bridgeListener: ((snap: any) => void) | null = null;
    const emitSnap = () => {
      if (typeof bridgeListener === 'function') bridgeListener(makeSnap());
    };
    const allPages = [
      { pageId: 'p1', moduleId: 'm1', name: '登录与密码重置', path: 'login.html', status: 'present' },
      { pageId: 'p2', moduleId: 'm1', name: '平台数据概览', path: 'overview.html', status: 'present' },
      { pageId: 'p3', moduleId: 'm1', name: '执行日志与智能体观测', path: 'logs.html', status: 'present' },
      { pageId: 'p4', moduleId: 'm1', name: '链路追踪详情', path: 'trace.html', status: 'present' },
      { pageId: 'p5', moduleId: 'm2', name: '模型中心', path: 'models.html', status: 'present' },
      { pageId: 'p6', moduleId: 'm2', name: '知识库管理', path: 'kb.html', status: 'present' },
      { pageId: 'p7', moduleId: 'm2', name: '记忆管理', path: 'memory.html', status: 'present' },
    ];
    const makeSnap = () => ({
      workspaceId: 'ws-pages-dyn',
      context: { kind: 'workspace', workspaceId: 'ws-pages-dyn' },
      index: {
        project: {
          name: 'AgentStudio 平台 UI 重构原型',
          entryPageId: 'p1',
          modules: [
            { id: 'm1', name: '概览与洞察' },
            { id: 'm2', name: '资产与能力' },
          ],
        },
        pages: allPages,
      },
      preview: { workspaceId: 'ws-pages-dyn', revisionId: 'R1', pageId: currentPageId, pagePath: allPages.find((p) => p.pageId === currentPageId)?.path || 'overview.html' },
      history: { latestRevisionId: 'R1', revisions: [{ revisionId: 'R1' }] },
    });

    env.win.stonemarkViewBridge = {
      snapshot: makeSnap,
      subscribe: (fn: (snap: any) => void) => { bridgeListener = fn; return () => {}; },
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      previewViewport: async () => ({ mode: 'responsive', width: 0, height: 0, displayScale: 1, isCustomZoom: false, isPanned: false }),
      onPreviewViewport: () => () => {},
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
      openPage: async (_ws: string, _rev: string, _scene: string | null, pageId: string) => {
        openedPages.push(pageId);
        currentPageId = pageId;
        emitSnap();
      },
    };

    const root = new MiniEl('section');
    env.ui.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(8);

    // 1. 初始打开仅停靠当前 1 个动态页签（不强塞清单前 4 页），单页签无关闭按钮
    assert.deepEqual(
      root.querySelectorAll('.c-tabstrip .c-wb-tab-label').map((el) => el.textContent),
      ['平台数据概览'],
      '初始打开应仅停靠当前正在预览的页面',
    );
    assert.equal(root.querySelectorAll('[data-wb-tab-close]').length, 0, '仅 1 个页签时不应显示关闭按钮');

    // 2. 左/右箭头对应上一页 / 下一页顺序切换，Tooltip 指明目标页
    const prevBtn = root.querySelector('[data-wb-page-prev]')!;
    const nextBtn = root.querySelector('[data-wb-page-next]')!;
    assert.equal(prevBtn.disabled, false);
    assert.equal(nextBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('data-tooltip'), '上一页：登录与密码重置');
    assert.equal(nextBtn.getAttribute('data-tooltip'), '下一页：执行日志与智能体观测');

    // 点击下一页：切到 p3 并自动停靠进动态页签
    nextBtn.click();
    await tick(4);
    assert.deepEqual(openedPages, ['p3']);
    assert.deepEqual(
      root.querySelectorAll('.c-tabstrip .c-wb-tab-label').map((el) => el.textContent),
      ['平台数据概览', '执行日志与智能体观测'],
    );
    assert.equal(root.querySelectorAll('[data-wb-tab-close]').length, 2, '多于 1 个动态页签时应显示关闭按钮');

    // 3. 通过可搜索「全部页面」弹层切换到 p5，停靠进动态页签并自动关闭弹层
    const trigger = root.querySelector('.c-wb-page-picker-host .c-wb-page-select')!;
    assert.match(trigger.textContent, /全部页面 \(7\)/u);
    trigger.click();
    const popover = root.querySelector('[data-page-popover]')!;
    const searchInput = popover.querySelector('[data-page-search]')!;
    searchInput.value = 'models';
    searchInput.dispatchEvent({ type: 'input' });
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await tick(4);
    assert.equal(root.querySelector('[data-page-popover]'), null);
    assert.deepEqual(
      root.querySelectorAll('.c-tabstrip .c-wb-tab-label').map((el) => el.textContent),
      ['平台数据概览', '执行日志与智能体观测', '模型中心'],
    );

    // 4. 连续打开超过 5 个页面时，自动 LRU 淘汰最久未访问页签（保留最多 5 个）
    for (const id of ['p6', 'p7', 'p4']) {
      currentPageId = id;
      emitSnap();
    }
    const labelsAfterCap = root.querySelectorAll('.c-tabstrip .c-wb-tab-label').map((el) => el.textContent);
    assert.equal(labelsAfterCap.length, 5, '动态最近页签上限应为 5 个');
    assert.equal(labelsAfterCap.includes('平台数据概览'), false, '最久未访问的 p2 应被 LRU 淘汰');
    assert.equal(root.querySelector('.c-tabstrip .c-tab.c-on')!.textContent, '链路追踪详情');

    // 5. 关闭当前页签 p4 时，应将其移除并自动切换到相邻页签
    root.querySelector('[data-wb-tab-close="p4"]')!.click();
    await tick(4);
    assert.equal(root.querySelector('[data-wb-tab-item="p4"]'), null, '被关闭的页签应移出顶栏');
    assert.equal(currentPageId, 'p7', '关闭当前页签后应自动回退到相邻页签');

    // 6. 切到第一页 p1 时，左箭头自动置灰并提示已是第一页
    currentPageId = 'p1';
    emitSnap();
    assert.equal(root.querySelector('[data-wb-page-prev]')!.disabled, true);
    assert.equal(root.querySelector('[data-wb-page-prev]')!.getAttribute('data-tooltip'), '已是第一页');

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('工作台「本次问题」支持全选/取消全选按钮联动中英文，且删除按钮不因 focus-within 常显', async () => {
  const wbCss = readFileSync(path.resolve('src/desktop/styles/workbench.css'), 'utf8');
  assert.match(wbCss, /\.c-ui \.c-row-delete-btn\{[^}]*opacity:0;pointer-events:none;/u, '删除按钮隐藏时应禁止点击穿透');
  assert.doesNotMatch(wbCss, /\.c-issue-row:focus-within \.c-row-delete-btn/u, '勾选复选框残留焦点不应导致删除按钮常显');
  assert.doesNotMatch(wbCss, /\.c-annotate-issue:focus-within \.c-row-delete-btn/u, '标注队列行内焦点残留不应导致删除按钮常显');
  assert.match(
    wbCss,
    /\.c-ui \.c-issue-row:hover \.c-row-delete-btn,\.c-ui \.c-annotate-issue:hover \.c-row-delete-btn,\.c-ui \.c-row-delete-btn:focus-visible\{opacity:1;pointer-events:auto\}/u,
    '删除按钮应仅在悬浮该行或键盘聚焦按钮本身时显示',
  );

  const env = installEnv();
  try {
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as any;
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    const snap = {
      workspaceId: 'ws-select-all',
      context: { kind: 'workspace', workspaceId: 'ws-select-all', projectName: '智能体工作台' },
      preview: { workspaceId: 'ws-select-all', revisionId: 'rev-1', pageId: 'p1', pagePath: 'index.html', pageName: '审核工作台' },
      index: {
        updatedAt: '2026-12-30T06:00:00Z',
        pages: [{ pageId: 'p1', name: '审核工作台', path: 'index.html', status: 'present' }],
      },
      history: { revisions: [{ revisionId: 'rev-1' }], events: [] },
    };

    (globalThis as any).window.stonemarkViewBridge = {
      snapshot: () => snap,
      subscribe: () => () => {},
      bindCanvas: async () => {},
      unbindCanvas: async () => {},
    };
    (globalThis as any).window.stonemarkDesktop = {
      ...((globalThis as any).window.stonemarkDesktop || {}),
      listFeedbackIssues: async () => ({
        items: [
          { reviewId: 'r-1', status: 'draft', draft: { version: 1, fields: { expected: '问题一' }, evidence: { path: 'index.html' } } },
          { reviewId: 'r-2', status: 'draft', draft: { version: 1, fields: { expected: '问题二' }, evidence: { path: 'index.html' } } },
          { reviewId: 'r-3', status: 'returned', draft: { version: 2, fields: { expected: '退回问题三' }, evidence: { path: 'index.html' } } },
        ],
        nextOffset: null,
      }),
      previewViewport: async () => ({ mode: 'responsive', width: 1200, height: 800, displayScale: 1, isCustomZoom: false }),
      onPreviewViewport: () => () => {},
      onPreviewViewportError: () => () => {},
      onProductPreviewSignal: () => () => {},
      onCanvasContextAction: () => () => {},
    };

    const root = new MiniEl('section');
    env.ui.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(8);

    const selectAllBtn = root.querySelector('[data-wb-select-all]')!;
    assert.ok(selectAllBtn, '存在待提交问题时应渲染全选按钮');
    assert.equal(selectAllBtn.textContent, '全选');
    assert.equal(selectAllBtn.getAttribute('aria-pressed'), 'false');

    // 1. 点击全选：全部 3 条勾选、提示更新、按钮变为「取消全选」
    selectAllBtn.click();
    const boxes = root.querySelectorAll('.c-issue-row-check input');
    assert.equal(boxes.length, 3);
    assert.equal(boxes.every((b) => b.checked), true);
    assert.equal(selectAllBtn.textContent, '取消全选');
    assert.equal(selectAllBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(root.querySelector('.c-wb-selection-note')!.textContent, '已选择 3 条问题');
    assert.match(root.querySelector('.c-wb-ai-button')!.textContent, /（3）/u);

    // 2. 取消单个勾选：按钮自动回到「全选」
    boxes[0]!.checked = false;
    boxes[0]!.dispatchEvent({ type: 'change' });
    assert.equal(selectAllBtn.textContent, '全选');
    assert.equal(selectAllBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(root.querySelector('.c-wb-selection-note')!.textContent, '已选择 2 条问题');

    // 3. 再点全选 -> 英文模式同步显示 Deselect All，再点击取消全选 -> Select All
    selectAllBtn.click();
    assert.equal(boxes.every((b) => b.checked), true);
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    await tick(8);
    const selectAllBtnEn = root.querySelector('[data-wb-select-all]')!;
    assert.equal(selectAllBtnEn.textContent, 'Deselect All');
    selectAllBtnEn.click();
    assert.equal(root.querySelectorAll('.c-issue-row-check input').every((b) => !b.checked), true);
    assert.equal(selectAllBtnEn.textContent, 'Select All');
    assert.equal(root.querySelector('.c-wb-selection-note')!.textContent, 'No issues selected');

    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});
