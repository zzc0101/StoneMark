import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

class FakeEl {
  static ELEMENT_NODE = 1;
  static TEXT_NODE = 3;
  nodeType = 1;
  tagName: string;
  parentNode: FakeEl | null = null;
  childNodes: FakeEl[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  value = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  rect = { left: 120, top: 120, right: 150, bottom: 150, width: 30, height: 30 };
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

  get parentElement(): FakeEl | null { return this.parentNode; }
  get children(): FakeEl[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur.tagName === 'BODY') return true;
      cur = cur.parentNode;
    }
    return false;
  }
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
    this._text = String(val ?? '');
    if (this.nodeType !== 3) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
    }
  }

  setAttribute(name: string, val: string) { this.attrs.set(name, String(val)); }
  getAttribute(name: string): string | null { return this.attrs.has(name) ? this.attrs.get(name)! : null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }

  append(...items: Array<FakeEl | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      if (typeof item === 'object' && item.nodeType === 11) {
        for (const child of [...item.childNodes]) this.append(child);
        continue;
      }
      const node = typeof item === 'string'
        ? (() => { const t = new FakeEl('#text', 3); t._text = item; return t; })()
        : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...items: Array<FakeEl | string | null | undefined>) {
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
  scrollIntoView() {}
  getBoundingClientRect() { return this.rect; }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    if (selector.includes(',')) return selector.split(',').some((p) => this.matches(p.trim()));
    if (selector === ':focus-visible') return true;
    const parts = selector.trim().split(/\s+/u);
    const matchSingle = (el: FakeEl, s: string): boolean => {
      let rest = s.trim();
      if (!rest) return false;
      while (rest.length) {
        const notMatch = /^:not\(([^)]+)\)/i.exec(rest);
        if (notMatch) {
          if (matchSingle(el, notMatch[1]!)) return false;
          rest = rest.slice(notMatch[0].length);
          continue;
        }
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

  closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createFakeDom() {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame', 'matchMedia'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new FakeEl('html');
  const body = new FakeEl('body');
  const ui = new FakeEl('div');
  ui.className = 'c-ui';
  body.append(ui);
  const store = new Map<string, string>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/', search: '', hash: '#/projects' };

  const doc: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    createTextNode: (t: string) => { const n = new FakeEl('#text', 3); n._text = String(t ?? ''); return n; },
    createDocumentFragment: () => new FakeEl('#fragment', 11),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, [...(docListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, (docListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: Record<string, any>) => {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn({ preventDefault() {}, stopPropagation() {}, ...ev });
      return true;
    },
  };

  const win: any = {
    document: doc,
    innerWidth: 1440,
    innerHeight: 900,
    location: locationObj,
    history: { pushState() {}, replaceState() {} },
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, [...(winListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: Record<string, any>) => {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn({ preventDefault() {}, stopPropagation() {}, ...ev });
      return true;
    },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: FakeEl,
    HTMLElement: FakeEl,
    Element: FakeEl,
    localStorage: win.localStorage,
    location: locationObj,
    history: win.history,
    matchMedia: win.matchMedia,
    CustomEvent: class { type: string; detail: any; constructor(t: string, init?: any) { this.type = t; this.detail = init?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
    requestAnimationFrame: win.requestAnimationFrame,
  });

  return {
    doc,
    win,
    ui,
    restore() {
      for (const k of keys) {
        if (saved.get(k) === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = saved.get(k);
      }
    },
  };
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('Tooltip 底座：installTooltips / hideTooltip / setTooltip 交互、键帽、scroll 与 Escape 隐藏及样式规范', async () => {
  const env = createFakeDom();
  try {
    const mod = await import(pathToFileURL(path.resolve('src/desktop/ui/tooltip.js')).href) as {
      installTooltips: (opts?: Record<string, unknown>) => any;
      installGlobalTooltip: (opts?: Record<string, unknown>) => any;
      hideTooltip: () => void;
      setTooltip: (el: any, text: string, opts?: { kbd?: string; pos?: string }) => any;
      computeTooltipPosition: (opts: Record<string, unknown>) => { left: number; top: number; placement: string; avoidsCanvas: boolean };
    };

    assert.equal(mod.installTooltips, mod.installGlobalTooltip, 'installTooltips 与 installGlobalTooltip 应同体导出');

    const ctrl = mod.installTooltips({ doc: env.doc, win: env.win, showDelayMs: 0 });
    const btn = new FakeEl('button');
    btn.setAttribute('title', '残留原生标题');
    btn.rect = { left: 260, top: 260, right: 290, bottom: 290, width: 30, height: 30 };
    mod.setTooltip(btn, '标注模式', { kbd: 'C', pos: 'auto' });
    env.ui.append(btn);

    assert.equal(btn.getAttribute('data-tooltip'), '标注模式');
    assert.equal(btn.getAttribute('data-tooltip-kbd'), 'C');
    assert.equal(btn.getAttribute('data-tooltip-pos'), 'auto');
    assert.equal(btn.getAttribute('title'), null, 'setTooltip 应主动移除原生 title 防止双弹');

    // mouseover 触发展示
    env.doc.dispatchEvent({ type: 'mouseover', target: btn });
    const tip = env.doc.querySelector('.c-tooltip');
    assert.ok(tip, '应创建全局单例 .c-tooltip');
    assert.equal(env.doc.querySelectorAll('.c-tooltip').length, 1);
    assert.equal(tip.classList.contains('c-tip'), false, '严禁复用已占用的 .c-tip 类名');
    assert.equal(tip.classList.contains('c-show'), true, 'mouseover 后应立即显示');
    assert.equal(tip.querySelector('.c-tooltip-label')?.textContent, '标注模式');
    assert.equal(tip.querySelector('kbd.c-tooltip-kbd')?.textContent, 'C');

    // hideTooltip 主动关闭
    mod.hideTooltip();
    assert.equal(tip.classList.contains('c-show'), false, 'hideTooltip() 应立即隐藏');

    // focusin 触发 + scroll 隐藏
    env.doc.dispatchEvent({ type: 'focusin', target: btn });
    assert.equal(tip.classList.contains('c-show'), true, 'focusin 应触发显示');
    env.doc.dispatchEvent({ type: 'scroll', target: env.doc });
    assert.equal(tip.classList.contains('c-show'), false, 'scroll 应自动隐藏 Tooltip');

    // mouseover + Escape 隐藏
    env.doc.dispatchEvent({ type: 'mouseover', target: btn });
    assert.equal(tip.classList.contains('c-show'), true);
    env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(tip.classList.contains('c-show'), false, 'Escape 应隐藏 Tooltip');

    // mouseover + mouseout 隐藏
    env.doc.dispatchEvent({ type: 'mouseover', target: btn });
    assert.equal(tip.classList.contains('c-show'), true);
    env.doc.dispatchEvent({ type: 'mouseout', target: btn, relatedTarget: env.ui });
    assert.equal(tip.classList.contains('c-show'), false, 'mouseout 离开后应隐藏 Tooltip');

    // Electron 原生 .c-canvas 避让定位验证
    const canvasRect = { left: 204, top: 44, right: 1092, bottom: 844, width: 888, height: 800 };
    const topLeftPos = mod.computeTooltipPosition({
      targetRect: { left: 214, top: 8, right: 242, bottom: 36, width: 28, height: 28 },
      tipWidth: 96,
      tipHeight: 26,
      viewportWidth: 1440,
      viewportHeight: 900,
      canvasRect,
    });
    assert.equal(topLeftPos.avoidsCanvas, true, '顶栏左侧按钮气泡不应侵入原生 .c-canvas');
    assert.equal(topLeftPos.placement, 'right', '顶栏左侧画布上方按钮应优先向右安全定位');

    const topRightPanelPos = mod.computeTooltipPosition({
      targetRect: { left: 1380, top: 8, right: 1408, bottom: 36, width: 28, height: 28 },
      tipWidth: 72,
      tipHeight: 26,
      viewportWidth: 1440,
      viewportHeight: 900,
      canvasRect,
    });
    assert.equal(topRightPanelPos.avoidsCanvas, true);
    assert.equal(topRightPanelPos.placement, 'bottom', '顶栏右侧 348px 面板上方按钮可安全向下弹');

    const bottomBarPos = mod.computeTooltipPosition({
      targetRect: { left: 560, top: 856, right: 590, bottom: 886, width: 30, height: 30 },
      tipWidth: 96,
      tipHeight: 26,
      viewportWidth: 1440,
      viewportHeight: 900,
      preferredPos: 'top',
      canvasRect,
    });
    assert.equal(bottomBarPos.avoidsCanvas, true, '工作台底部工具栏气泡绝不能向上侵入 .c-canvas');
    assert.ok(bottomBarPos.top >= canvasRect.bottom, '底部工具栏气泡应位于画布底边之外');

    const flipTopPos = mod.computeTooltipPosition({
      targetRect: { left: 400, top: 6, right: 430, bottom: 34, width: 30, height: 28 },
      tipWidth: 100,
      tipHeight: 26,
      viewportWidth: 1440,
      viewportHeight: 900,
      preferredPos: 'top',
      canvasRect: null,
    });
    assert.equal(flipTopPos.placement, 'bottom', '贴近视口顶部时 top 应自动翻转到 bottom');

    ctrl.destroy();

    // 校验 app.css 方案 C 样式契约
    const appCss = readFileSync(path.resolve('src/desktop/styles/app.css'), 'utf8');
    assert.match(appCss, /\.c-tooltip[\s\S]*z-index:\s*135/u, 'app.css 应定义 .c-tooltip z-index: 135');
    assert.match(appCss, /\.c-tooltip[\s\S]*font-size:\s*11\.5px/u, 'app.css .c-tooltip 字号应为 11.5px');
    assert.match(appCss, /@media\(prefers-reduced-motion:reduce\)[\s\S]*\.c-tooltip/u, 'app.css 应兼容 prefers-reduced-motion');
    assert.match(appCss, /\.c-icon-action/u, 'app.css 应支持统一 .c-icon-action');
    assert.match(appCss, /\.c-icon-btn/u, 'app.css 应支持统一 .c-icon-btn');
    assert.match(appCss, /\.c-home-range-popover/u, 'app.css 应具备首页自定义日期浮层样式');
  } finally {
    env.restore();
  }
});

test('图标库与五大视图（项目/看板/流程/交付/设置）纯图标按钮 + Tooltip + 快捷键修正完整回归', async () => {
  const icons = await import(pathToFileURL(path.resolve('src/desktop/ui/icons.js')).href) as {
    ICON_NAMES: readonly string[];
    svgIcon: (name: string) => string;
  };
  for (const name of ['list', 'list-checks', 'fit', 'maximize']) {
    assert.ok(icons.ICON_NAMES.includes(name), `icons.js 应包含 ${name} 图标`);
    const markup = icons.svgIcon(name);
    assert.match(markup, /width="16" height="16" viewBox="0 0 16 16"[\s\S]*stroke-width="1\.5"/u, `${name} 应为 16×16 stroke-width=1.5 线性图标`);
  }

  const env = createFakeDom();
  try {
    const sampleProject = {
      workspaceId: 'ws-ui',
      projectId: 'p-ui',
      projectName: '示例商城',
      name: '示例商城',
      directory: '/tmp/shop',
      state: 'available',
      lastOpenedAt: '2026-12-23T09:00:00.000Z',
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ workspaceId: 'ws-ui', context: { kind: 'workspace', workspaceId: 'ws-ui' }, index: { pages: [] } }),
      adoptWorkspace: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      listProjects: async () => [sampleProject],
      listArchivedProjects: async () => [],
      projectIndex: async () => ({ project: { modules: [{ id: 'm1' }] }, pages: [{ pageId: 'p1' }] }),
      openExportFolder: async () => {},
      getGlobalOverview: async () => ({ projects: [{ workspaceId: 'ws-ui', draft: 2, ai: 0, review: 1 }] }),
      listGlobalIssues: async () => ({
        projects: [sampleProject],
        items: [{
          reviewId: 'rev-ui-1',
          workspaceId: 'ws-ui',
          projectName: '示例商城',
          status: 'draft',
          updatedAt: '2026-12-23T09:00:00.000Z',
          draft: { version: 1, createdAt: '2026-12-23T09:00:00.000Z', fields: { expected: '按钮对齐', severity: 'normal' }, evidence: { path: 'index.html' } },
        }],
      }),
      listGlobalFlows: async () => ({
        projects: [sampleProject],
        flows: [{
          flowId: 'flow-ui-1',
          workspaceId: 'ws-ui',
          projectName: '示例商城',
          name: '下单流程',
          status: 'saved',
          reconstructible: true,
          steps: [{ kind: 'click', pageId: 'p1', stepId: 's1', offsetMs: 0 }],
        }],
        runs: [],
      }),
      listGlobalDeliveries: async () => ({
        projects: [sampleProject],
        items: [{
          workspaceId: 'ws-ui',
          projectId: 'p-ui',
          projectName: '示例商城',
          pageCount: 3,
          latestRevisionId: 'R2',
          revisionCount: 2,
          issues: { total: 2, passed: 1, readyForReview: 1, open: 0 },
          flowsTotal: 1,
          lastExport: null,
          activeShareCount: 1,
        }],
      }),
      revisionHistory: async () => ({ revisions: [{ revisionId: 'R2' }], latestRevisionId: 'R2' }),
      getAppSettings: async () => ({
        theme: 'system',
        locale: 'zh-CN',
        startupPage: 'home',
        defaultViewport: 'responsive',
        defaultZoom: 'fit',
        defaultHost: 'codex',
        defaultExportDir: '',
      }),
      getServiceDiagnostics: async () => ({ ok: true, version: '0.1.0', latencyMs: 4 }),
      getStorageSummary: async () => ({ totalBytes: 1024, dbBytes: 512, cacheBytes: 256, freeBytes: 1024 * 1024 }),
      listShareSessions: async () => ({
        items: [{
          token: 'tok-active-1',
          projectName: '示例商城',
          status: 'active',
          createdAt: '2026-12-23T08:00:00.000Z',
        }],
      }),
    };

    const root = new FakeEl('section');
    env.ui.append(root);
    const makeCtx = (search = '') => ({
      isCurrent: () => true,
      search: new URLSearchParams(search),
      signal: { aborted: false },
      cleanup: () => {},
    });

    const assertPureIconBtn = (el: FakeEl | null, expectedTip: string, desc: string, expectedAria = expectedTip) => {
      assert.ok(el, `${desc} 应存在`);
      assert.equal(el!.getAttribute('data-tooltip'), expectedTip, `${desc} data-tooltip 应匹配`);
      assert.equal(el!.getAttribute('aria-label'), expectedAria, `${desc} aria-label 应匹配`);
      assert.equal(el!.getAttribute('title'), null, `${desc} 不应有原生 title`);
      assert.equal(el!.textContent.trim(), '', `${desc} 应为纯图标按钮`);
    };

    // 1. 项目页（方案 A：页头精简为回收站图标 + 打开本地目录，有项目时不展示常驻体验示例项目）
    const { mountProjectsList } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href) as any;
    await mountProjectsList(root, {}, makeCtx());
    await tick(10);
    assert.equal(root.querySelector('[data-projects-manage]'), null, '项目页顶栏已移除冗余项目管理按钮');
    assert.equal(root.querySelector('[data-projects-templates]'), null, '项目页顶栏已移除项目模板按钮');
    assert.equal(root.querySelector('[data-projects-launch-demo]'), null, '有项目时不应常驻体验示例项目按钮');
    assertPureIconBtn(root.querySelector('[data-projects-trash]'), '回收站', '项目页回收站');
    assertPureIconBtn(root.querySelector('[data-project-drill-board="ws-ui"]'), '问题看板', '项目卡片问题看板');
    assertPureIconBtn(root.querySelector('[data-project-drill-flows="ws-ui"]'), '交互流程', '项目卡片交互流程');
    assertPureIconBtn(root.querySelector('[data-project-drill-delivery="ws-ui"]'), '交付与导出', '项目卡片交付与导出');
    assertPureIconBtn(root.querySelector('[data-project-more="ws-ui"]'), '更多操作', '项目卡片更多操作');
    assert.ok(root.querySelector('[data-project-cover="ws-ui"]'), '纯方案 2 项目卡片应渲染作品封面区');

    // 验证纯方案 2 封面横竖屏自动识别（横屏铺满顶对齐 / 竖屏 H5 手机画板不拉伸）与版本号/红绿灯胶囊
    env.win.stonemarkDesktop.getProjectCovers = async () => ({
      'ws-ui': { dataUrl: 'data:image/jpeg;base64,AAAA', width: 390, height: 844, revisionId: 'R3', updatedAt: Date.now() },
    });
    await mountProjectsList(root, {}, makeCtx());
    await tick(10);
    const portraitCover = root.querySelector('[data-project-cover="ws-ui"]');
    assert.ok(portraitCover?.classList.contains('c-has-cover'), '有缓存封面时应展示真实缩略图');
    assert.ok(portraitCover?.classList.contains('c-is-portrait'), '竖屏 H5 封面应自动切换为居中手机画板模式防变形');
    assert.match(portraitCover!.textContent, /第 3 版/u, '封面左上角应显示人话化版本号');
    env.win.stonemarkDesktop.getProjectCovers = undefined;

    // 2. 问题看板
    const { mountBoard } = await import(pathToFileURL(path.resolve('src/desktop/views/board.js')).href) as any;
    await mountBoard(root, {}, makeCtx());
    await tick(10);
    assertPureIconBtn(root.querySelector('[data-board-refresh]'), '刷新问题状态', '看板刷新');
    assert.equal(root.querySelector('[data-board-batch-toggle]'), null, '问题看板右上角不再展示批量选择开关按钮');
    assertPureIconBtn(root.querySelector('[data-board-view="board"]'), '看板视图', '看板视图');
    assertPureIconBtn(root.querySelector('[data-board-view="list"]'), '列表视图', '列表视图');
    assertPureIconBtn(root.querySelector('[data-batch-cancel]'), '清空选择', '批量条清空选择');

    // 3. 流程页
    const { mountFlows } = await import(pathToFileURL(path.resolve('src/desktop/views/flows.js')).href) as any;
    await mountFlows(root, {}, makeCtx());
    await tick(10);
    assertPureIconBtn(root.querySelector('[data-flow-open-workbench="ws-ui"]'), '打开工作台', '流程打开工作台');
    assertPureIconBtn(root.querySelector('[data-flow-edit-toggle]'), '编辑流程', '流程编辑');
    assertPureIconBtn(root.querySelector('[data-flow-delete="flow-ui-1"]'), '删除流程', '流程删除');

    // 4. 交付页
    const { mountExport } = await import(pathToFileURL(path.resolve('src/desktop/views/export.js')).href) as any;
    await mountExport(root, {}, makeCtx());
    await tick(10);
    assertPureIconBtn(root.querySelector('[data-delivery-refresh]'), '刷新交付状态', '交付刷新');
    assertPureIconBtn(root.querySelector('[data-delivery-open-workbench="ws-ui"]'), '打开工作台', '交付打开工作台');
    assertPureIconBtn(root.querySelector('[data-delivery-open-board="ws-ui"]'), '问题看板', '交付问题看板');

    // 5. 设置页：快捷键修复（V/H/C/R/P，C 标注 + R 录制，无错误 A 标注）与诊断/分享纯图标按钮
    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href) as any;
    await mountSettings(root, {}, makeCtx('tab=shortcuts'));
    await tick(10);
    const shortcutsText = root.textContent;
    assert.match(shortcutsText, /V \/ H \/ C \/ R \/ P/u, '设置页快捷键键帽应为 V / H / C / R / P');
    assert.match(shortcutsText, /C 标注/u, '设置页快捷键应包含 C 标注');
    assert.match(shortcutsText, /R 录制/u, '设置页快捷键应包含 R 录制');
    assert.doesNotMatch(shortcutsText, /V \/ H \/ A \/ P/u, '设置页不应再出现错误的 V / H / A / P');

    await mountSettings(root, {}, makeCtx('tab=diagnostics'));
    await tick(15);
    assertPureIconBtn(root.querySelector('[data-settings-refresh-diag]'), '刷新服务与存储状态', '设置诊断刷新按钮', '刷新状态');
    assertPureIconBtn(root.querySelector('[data-settings-open-share="tok-active-1"]'), '在新窗口打开只读分享', '设置分享打开按钮');

    // 6. 回收站现代界面：空态极简、列表展示路径/剩余天数/目录异常标与原地恢复
    const { mountProjectsTrash } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-trash.js')).href) as any;
    const restoredIds: string[] = [];
    env.win.stonemarkDesktop.listProjectTrash = async () => [];
    env.win.stonemarkDesktop.restoreProject = async (id: string) => { restoredIds.push(id); };
    await mountProjectsTrash(root, {}, makeCtx());
    await tick(10);
    assertPureIconBtn(root.querySelector('[data-trash-back]'), '返回项目列表', '回收站返回按钮');
    assert.ok(root.querySelector('[data-quiet-empty="trash"]'), '回收站为空时应渲染极简安静空态');
    assert.equal(root.querySelector('[data-trash-restore-all]')!.hidden, true, '空态不展示全部恢复');
    assert.equal(root.querySelector('[data-trash-empty-all]')!.hidden, true, '空态不展示清空回收站');

    const now = Date.now();
    const openedDirs: string[] = [];
    env.win.stonemarkDesktop.openProjectDirectory = async (id: string) => { openedDirs.push(id); return true; };
    env.win.stonemarkDesktop.listProjectTrash = async () => [
      {
        workspaceId: 'ws-del-1',
        name: '智能体工作台',
        directory: '/Users/demo/agent-studio',
        state: 'available',
        deletedAt: new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString(),
      },
      {
        workspaceId: 'ws-del-2',
        name: '旧版商城',
        directory: '/Users/demo/old-shop',
        state: 'missing',
        deletedAt: new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString(),
      },
    ];
    await mountProjectsTrash(root, {}, makeCtx());
    await tick(10);
    assert.equal(root.querySelector('[data-trash-count]')!.textContent, '2');
    assert.equal(root.querySelector('[data-trash-restore-all]')!.hidden, false, '非空时应展示全部恢复');
    assert.equal(root.querySelector('[data-trash-empty-all]')!.hidden, false, '非空时应展示清空回收站');
    assert.equal(root.querySelectorAll('[data-trash-item]').length, 2);
    const urgentTtl = root.querySelector('[data-trash-item="ws-del-1"] .c-trash-ttl');
    assert.ok(urgentTtl?.classList.contains('c-urgent'), '临期条目应高亮剩余天数');
    assert.match(root.querySelector('[data-trash-item="ws-del-2"]')!.textContent, /原目录已移动或缺失/u);

    root.querySelector('[data-trash-open-dir="ws-del-1"]')!.click();
    await tick(6);
    assert.deepEqual(openedDirs, ['ws-del-1'], '打开源目录应走专用的 openProjectDirectory(workspaceId) 通道');

    root.querySelector('[data-trash-restore="ws-del-1"]')!.click();
    await tick(10);
    assert.deepEqual(restoredIds, ['ws-del-1']);
    assert.equal(root.querySelectorAll('[data-trash-item]').length, 1);
    assert.equal(root.querySelector('[data-trash-count]')!.textContent, '1');

    // 7. promptDialog 带 expectedValue 时自动加粗高亮要求输入的确认名称（覆盖永久移除与移入回收站）
    const { promptDialog } = await import(pathToFileURL(path.resolve('src/desktop/ui/components.js')).href) as any;
    const dialogPromise = promptDialog({
      title: '移入回收站',
      description: '项目登记将在回收站保留 7 天，不会删除源目录。请输入“modules”以确认。',
      label: '确认项目名称',
      expectedValue: 'modules',
    });
    await tick(6);
    const expectedStrong = env.ui.querySelector('.c-prompt-expected');
    assert.ok(expectedStrong, '确认弹窗应使用 strong.c-prompt-expected 加粗高亮需输入的项目名称');
    assert.equal(expectedStrong!.textContent, 'modules');
    env.ui.querySelector('.c-prompt-actions button')!.click();
    assert.equal(await dialogPromise, null);
  } finally {
    env.restore();
  }
});
