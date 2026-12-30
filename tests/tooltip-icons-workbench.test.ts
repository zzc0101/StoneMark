import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

class DomEl {
  nodeType = 1;
  tagName: string;
  parentNode: DomEl | null = null;
  childNodes: DomEl[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  value = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  rect = { left: 100, top: 100, right: 128, bottom: 128, width: 28, height: 28 };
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

  get parentElement(): DomEl | null { return this.parentNode; }
  get children(): DomEl[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean {
    let cur: DomEl | null = this;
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

  append(...items: Array<DomEl | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      const node = typeof item === 'string'
        ? (() => { const t = new DomEl('#text', 3); t._text = item; return t; })()
        : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...items: Array<DomEl | string | null | undefined>) {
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
    const matchSingle = (el: DomEl, s: string): boolean => {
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

  closest(selector: string): DomEl | null {
    let cur: DomEl | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): DomEl[] {
    const out: DomEl[] = [];
    const walk = (n: DomEl) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): DomEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installTestDom() {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new DomEl('html');
  const body = new DomEl('body');
  const ui = new DomEl('div');
  ui.className = 'c-ui';
  body.append(ui);
  const store = new Map<string, string>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/', search: '', hash: '#/workbench' };

  const doc: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new DomEl(tag),
    createElementNS: (_ns: string, tag: string) => new DomEl(tag),
    createTextNode: (t: string) => { const n = new DomEl('#text', 3); n._text = String(t ?? ''); return n; },
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, [...(docListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, (docListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: Record<string, any>) => {
      const event: Record<string, any> = { preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event);
      return true;
    },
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
    Node: DomEl,
    HTMLElement: DomEl,
    Element: DomEl,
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
    ui,
    store,
    restore: () => {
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

test('Tooltip 定位算法：自动翻转视口边界，并严格避让工作台原生画布 (.c-canvas)', async () => {
  const { computeTooltipPosition } = await import(pathToFileURL(path.resolve('src/desktop/ui/tooltip.js')).href) as {
    computeTooltipPosition: (input: Record<string, unknown>) => { left: number; top: number; placement: string; avoidsCanvas: boolean };
  };

  // 工作台原生画布矩形：位于左侧栏 204px 与右侧栏 348px 之间，顶栏 44px 与底栏 56px 之间
  const canvasRect = { left: 216, top: 54, right: 1080, bottom: 836, width: 864, height: 782 };

  // 1. 顶栏画布正上方按钮（如返回项目 / 后退）：若向下弹会撞画布，自动向右同高弹出且不侵入画布上沿
  const topOverCanvas = computeTooltipPosition({
    targetRect: { left: 218, top: 8, right: 246, bottom: 36, width: 28, height: 28 },
    tipWidth: 96,
    tipHeight: 26,
    viewportWidth: 1440,
    viewportHeight: 900,
    canvasRect,
  });
  assert.equal(topOverCanvas.avoidsCanvas, true, '顶栏画布正上方按钮的 Tooltip 必须避开原生画布');
  assert.equal(topOverCanvas.placement, 'right', '画布正上方顶栏按钮应向右贴边同高弹出');
  assert.ok(topOverCanvas.top + 26 <= canvasRect.top, '顶栏同高弹出底部不得越入画布上沿');

  // 2. 顶栏右侧栏上方按钮（如视口 / 更多）：下方是 DOM 右侧栏而非画布，可安全向下弹
  const topOverPanel = computeTooltipPosition({
    targetRect: { left: 1350, top: 8, right: 1378, bottom: 36, width: 28, height: 28 },
    tipWidth: 88,
    tipHeight: 26,
    viewportWidth: 1440,
    viewportHeight: 900,
    canvasRect,
  });
  assert.equal(topOverPanel.avoidsCanvas, true, '右侧栏上方顶栏按钮向下弹不应与画布重叠');
  assert.equal(topOverPanel.placement, 'bottom');

  // 3. 底部工具岛模式按钮：上方紧贴画布，必须向底栏安全区（左/右/下）弹出，绝不越过画布底沿
  const bottomDock = computeTooltipPosition({
    targetRect: { left: 600, top: 850, right: 628, bottom: 878, width: 28, height: 28 },
    tipWidth: 92,
    tipHeight: 26,
    viewportWidth: 1440,
    viewportHeight: 900,
    canvasRect,
  });
  assert.equal(bottomDock.avoidsCanvas, true, '底部工具岛按钮必须避开原生画布');
  assert.ok(bottomDock.top >= canvasRect.bottom, '底部工具岛 Tooltip 顶部绝不得越入画布底沿');

  // 4. 非画布页面接近顶部边缘时自动翻转到 bottom
  const topFlip = computeTooltipPosition({
    targetRect: { left: 500, top: 10, right: 530, bottom: 40, width: 30, height: 30 },
    tipWidth: 100,
    tipHeight: 26,
    viewportWidth: 1440,
    viewportHeight: 900,
    preferredPos: 'top',
    canvasRect: null,
  });
  assert.equal(topFlip.placement, 'bottom', '无画布页面紧贴顶部时应自动翻转到下方');
});

test('installGlobalTooltip：单例 .c-tooltip（不复用 .c-tip）、80ms 延迟轻弹、键帽渲染、键盘呼出与 Esc 隐藏', async () => {
  const env = installTestDom();
  try {
    const { installGlobalTooltip } = await import(pathToFileURL(path.resolve('src/desktop/ui/tooltip.js')).href) as {
      installGlobalTooltip: (opts?: Record<string, unknown>) => {
        show: (el: unknown, immediate?: boolean) => void;
        hide: () => void;
        destroy: () => void;
        getElement: () => DomEl | null;
      };
    };

    const btn = new DomEl('button');
    btn.setAttribute('data-tooltip', '标注模式');
    btn.setAttribute('data-tooltip-kbd', 'C');
    btn.setAttribute('title', '残留原生提示');
    btn.rect = { left: 300, top: 300, right: 328, bottom: 328, width: 28, height: 28 };
    env.ui.append(btn);

    const ctrl = installGlobalTooltip({ doc: env.doc, win: env.win, showDelayMs: 20 });

    // 悬停触发：20ms 延迟后才显示，并自动移除残留原生 title
    env.doc.dispatchEvent({ type: 'pointerover', target: btn });
    assert.equal(ctrl.getElement()?.classList.contains('c-show') ?? false, false, '延迟未到前不应立即显示');
    await new Promise((resolve) => setTimeout(resolve, 45));

    const tip = ctrl.getElement()!;
    assert.ok(tip, '应创建全局单例 .c-tooltip');
    assert.equal(tip.classList.contains('c-tooltip'), true);
    assert.equal(tip.classList.contains('c-tip'), false, '严禁复用顶部引导的 .c-tip');
    assert.equal(tip.classList.contains('c-show'), true);
    assert.equal(tip.querySelector('.c-tooltip-label')?.textContent, '标注模式');
    assert.equal(tip.querySelector('.c-tooltip-kbd')?.textContent, 'C');
    assert.equal(btn.getAttribute('title'), null, '应清理残留原生 title 避免双弹');

    // Esc 立即隐藏
    env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(tip.classList.contains('c-show'), false);

    // 键盘焦点呼出立即显示
    env.doc.dispatchEvent({ type: 'keydown', key: 'Tab' });
    env.doc.dispatchEvent({ type: 'focusin', target: btn });
    assert.equal(tip.classList.contains('c-show'), true, '键盘焦点呼出应立即显示 Tooltip');

    // pointerout 隐藏
    env.doc.dispatchEvent({ type: 'pointerout', target: btn, relatedTarget: null });
    assert.equal(tip.classList.contains('c-show'), false);

    ctrl.destroy();
  } finally {
    env.restore();
  }
});

test('工作台排版/文字 Bug 修复：responsive 视口文案、短版本名、正在预览空格、shortHistoryMessage、合并缩放按钮与纯图标模式岛', async () => {
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');

  // CSS 排版修复守卫
  assert.match(workbenchCss, /\.c-ui \.c-wb-nav-row \.c-tabstrip\{[^}]*flex:1 1 0;min-width:0;/u, '顶栏 tabstrip 必须可收缩防裁切');
  assert.match(workbenchCss, /\.c-ui \.c-wb-nav-row \.c-tab\{[^}]*flex:none;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-page-select\{[^}]*flex:none;/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-left \.c-head\{[^}]*flex-wrap:wrap;?/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-left \.c-head \.c-t\{[^}]*white-space:nowrap;?/u);
  assert.match(workbenchCss, /\.c-ui \.c-product-workbench \.c-wb-ai-button\{[^}]*overflow:hidden;text-overflow:ellipsis;?/u);
  assert.match(appCss, /\.c-ui \.c-wb-select-wrap>select\{[^}]*text-overflow:ellipsis;/u);
  assert.match(appCss, /\.c-ui \.c-icon-tool/u, 'app.css 应定义统一 .c-icon-tool 家族');
  assert.match(appCss, /\.c-tooltip,[\s\S]*?z-index:135;/u, 'app.css 应定义 z-index:135 的 .c-tooltip');
  assert.match(appCss, /\.c-ui \.c-home-range-popover\{/u, 'app.css 应支持首页自定义日期浮层样式');
  assert.match(appCss, /\.c-ui \.c-home-range-popover-row\{/u);
  assert.match(appCss, /\.c-ui \.c-home-range-popover-err\{/u);
  assert.match(appCss, /\.c-ui \.c-home-range-popover-actions\{/u);

  const env = installTestDom();
  try {
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as {
      setLocale: (loc: string, opts?: Record<string, unknown>) => void;
    };
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    let vpListener: ((vp: any) => void) | null = null;
    let issuesCalls = 0;
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-1',
        context: { kind: 'workspace', workspaceId: 'ws-1' },
        index: {
          project: { name: '电商结算中心', entryPageId: 'p1' },
          pages: [{ pageId: 'p1', name: 'checkout', path: 'checkout.html', status: 'present' }],
        },
        preview: { workspaceId: 'ws-1', revisionId: 'R12', pageId: 'p1', pagePath: 'checkout.html', canGoBack: true, canGoForward: false },
        history: {
          latestRevisionId: 'R12',
          baseline: { revisionId: 'R12' },
          revisions: [{ revisionId: 'R12' }, { revisionId: 'R11' }],
          events: [{ at: '2026-12-23T08:00:00.000Z', kind: 'revisionLinked' }],
        },
      }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      previewViewport: async () => ({ mode: 'responsive', width: 0, height: 0, displayScale: 1, isCustomZoom: false, isPanned: false }),
      onPreviewViewport: (fn: (vp: any) => void) => { vpListener = fn; return () => {}; },
      listFeedbackIssues: async () => {
        issuesCalls += 1;
        return {
          items: [{
            reviewId: 'rev-1',
            status: 'draft',
            draft: { version: 1, fields: { expected: '按钮间距对齐' }, evidence: { path: 'checkout.html' } },
          }],
          nextOffset: null,
        };
      },
    };

    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    const root = new DomEl('section');
    env.ui.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(8);

    // 1. responsive 无宽高 -> 自适应 · 随画布；有宽高 -> 自适应 W × H
    assert.match(root.querySelector('.c-canvas-bar-meta')!.textContent, /自适应 · 随画布/u);
    assert.equal(root.querySelector('[data-wb-viewport]')!.getAttribute('data-tooltip'), '预览视口 · 自适应 · 随画布');
    vpListener!({ mode: 'responsive', width: 1200, height: 780, displayScale: 1, isCustomZoom: false, isPanned: false });
    assert.match(root.querySelector('.c-canvas-bar-meta')!.textContent, /自适应 1200 × 780/u);

    // 2. revSelect 使用 short: true（无冗长括号）
    const revSelect = root.querySelector('.c-wb-rev-wrap select')!;
    const firstOpt = revSelect.querySelector('option')!;
    assert.doesNotMatch(firstOpt.textContent, /第 12 版（基线） · 最新/u, 'revSelect 应传 short: true 避免截断');

    // 3. 正在预览：checkout（带冒号空格不粘连） & event.kind 映射友好中文
    const recentText = root.querySelector('.c-wb-recent-host')!.textContent;
    assert.match(recentText, /正在预览：checkout/u);
    assert.match(recentText, /关联修订/u, 'event.kind 应映射为友好中文 shortHistoryMessage');
    assert.doesNotMatch(recentText, /revisionLinked/u);

    // 4. 返回项目为纯图标 chevron-left + data-tooltip + 无原生 title
    const backBtn = root.querySelector('[data-wb-back-projects]')!;
    assert.equal(backBtn.querySelector('[data-icon="chevron-left"]') !== null, true, '返回项目应使用 chevron-left');
    assert.equal(backBtn.getAttribute('data-tooltip'), '返回项目列表');
    assert.equal(backBtn.getAttribute('aria-label'), '返回项目列表');
    assert.equal(backBtn.getAttribute('title'), null);

    // 5. 底部 5 模式按钮改为清爽纯图标 + data-tooltip + 键帽 V/H/C/R/P
    const expectedModes = [
      ['browse', '浏览模式', 'V'],
      ['hand', '抓手模式', 'H'],
      ['annotate', '标注模式', 'C'],
      ['record', '录制流程', 'R'],
      ['present', '演示模式', 'P'],
    ];
    for (const [mode, tip, kbd] of expectedModes) {
      const btn = root.querySelector(`[data-wb-mode="${mode}"]`)!;
      assert.ok(btn, `应存在模式按钮 ${mode}`);
      assert.equal(btn.getAttribute('data-tooltip'), tip);
      assert.equal(btn.getAttribute('data-tooltip-kbd'), kbd);
      assert.equal(btn.getAttribute('aria-label'), tip);
      assert.equal(btn.getAttribute('title'), null);
      assert.equal(btn.querySelector('.c-wb-mode-label'), null, '模式按钮应为纯图标，不内嵌文字');
    }

    // 6. 缩放预设合并为单个按钮（无独立 .c-wb-zoom-caret），barResetBtn 有 fit 图标 + Tooltip
    assert.equal(root.querySelector('.c-wb-zoom-caret'), null, '不应再保留重复的独立 zoomCaretBtn');
    const zoomBtn = root.querySelector('[data-canvas-zoom="reset"]')!;
    assert.equal(zoomBtn.textContent, '100%');
    assert.equal(zoomBtn.getAttribute('aria-label'), '缩放比例预设');
    assert.equal(zoomBtn.getAttribute('data-tooltip'), '缩放比例预设');
    const resetBtn = root.querySelector('[data-canvas-reset-bar]')!;
    assert.ok(resetBtn.querySelector('[data-icon="fit"]'), '重置视图按钮应使用 fit 图标');
    assert.equal(resetBtn.getAttribute('data-tooltip'), '重置视图（适应窗口）');
    assert.equal(resetBtn.getAttribute('data-tooltip-kbd'), '0');

    // 7. 问题行删除换 trash 图标 + Tooltip
    const delBtn = root.querySelector('[data-delete-draft="rev-1"]')!;
    assert.ok(delBtn.querySelector('[data-icon="trash"]'), '工作台问题行删除应改用 trash 图标');
    assert.equal(delBtn.getAttribute('data-tooltip'), '删除草稿');
    assert.equal(delBtn.getAttribute('title'), null);

    // 8. onLocaleChange 补刷 renderItems()
    const beforeCalls = issuesCalls;
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    await tick(6);
    assert.ok(issuesCalls > beforeCalls, '切换语言时应触发 renderItems() 刷新右侧问题区');
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('全站纯图标按钮瘦身：项目页、问题看板、流程页、交付页与图标库完整无遗漏且保留主 CTA', async () => {
  const icons = await import(pathToFileURL(path.resolve('src/desktop/ui/icons.js')).href) as {
    ICON_NAMES: readonly string[];
  };
  for (const name of ['list', 'list-checks', 'fit']) {
    assert.ok(icons.ICON_NAMES.includes(name), `icons.js 应新增图标 ${name}`);
  }

  const env = installTestDom();
  try {
    const sampleProject = {
      workspaceId: 'ws-a',
      projectId: 'p-a',
      projectName: '订单中心',
      name: '订单中心',
      directory: '/tmp/orders',
      state: 'available',
      lastOpenedAt: '2026-12-23T08:00:00.000Z',
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ workspaceId: 'ws-a', context: { kind: 'workspace', workspaceId: 'ws-a' }, index: { pages: [] } }),
      adoptWorkspace: async () => {},
    };
    env.win.stonemarkDesktop = {
      listProjects: async () => [sampleProject],
      listArchivedProjects: async () => [],
      projectIndex: async () => ({ project: { modules: [{ id: 'm1' }] }, pages: [{ pageId: 'p1' }] }),
      openExportFolder: async () => {},
      getGlobalOverview: async () => ({ projects: [{ workspaceId: 'ws-a', draft: 1, ai: 0, review: 0 }] }),
      listGlobalIssues: async () => ({
        projects: [sampleProject],
        items: [{
          reviewId: 'r-1',
          workspaceId: 'ws-a',
          projectName: '订单中心',
          status: 'draft',
          updatedAt: '2026-12-23T08:00:00.000Z',
          draft: { version: 1, createdAt: '2026-12-23T08:00:00.000Z', fields: { expected: '测试问题', severity: 'normal' }, evidence: { path: 'index.html' } },
        }],
      }),
      listGlobalFlows: async () => ({
        projects: [sampleProject],
        flows: [{
          flowId: 'f-1',
          workspaceId: 'ws-a',
          projectName: '订单中心',
          name: '结算流程',
          status: 'saved',
          reconstructible: true,
          steps: [{ kind: 'click', pageId: 'p1', stepId: 's1', offsetMs: 0 }],
        }],
        runs: [],
      }),
      listGlobalDeliveries: async () => ({
        projects: [sampleProject],
        items: [{
          workspaceId: 'ws-a',
          projectId: 'p-a',
          projectName: '订单中心',
          pageCount: 2,
          latestRevisionId: 'R1',
          revisionCount: 1,
          issues: { total: 1, passed: 0, readyForReview: 0, open: 1 },
          flowsTotal: 1,
          lastExport: null,
          activeShareCount: 0,
        }],
      }),
      revisionHistory: async () => ({ revisions: [{ revisionId: 'R1' }], latestRevisionId: 'R1' }),
    };

    const root = new DomEl('section');
    env.ui.append(root);
    const makeCtx = () => ({ isCurrent: () => true, search: new URLSearchParams(), signal: { aborted: false }, cleanup: () => {} });

    const assertIconButton = (el: DomEl | null, expectedTip: string, desc: string) => {
      assert.ok(el, `${desc} 应存在`);
      assert.equal(el!.getAttribute('data-tooltip'), expectedTip, `${desc} data-tooltip 应匹配`);
      assert.equal(el!.getAttribute('aria-label'), expectedTip, `${desc} aria-label 应匹配`);
      assert.equal(el!.getAttribute('title'), null, `${desc} 不应残留原生 title`);
      assert.equal(el!.textContent.trim(), '', `${desc} 应为纯图标按钮`);
    };

    // 1. 项目页（方案 A：顶栏精简为回收站图标 + 打开本地目录，有项目时隐藏体验示例项目）
    const { mountProjectsList } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href) as any;
    await mountProjectsList(root, {}, makeCtx());
    await tick(8);
    assert.equal(root.querySelector('[data-projects-manage]'), null, '项目页顶栏移除冗余项目管理');
    assert.equal(root.querySelector('[data-projects-templates]'), null, '项目页顶栏移除项目模板');
    assert.equal(root.querySelector('[data-projects-launch-demo]'), null, '有项目时隐藏体验示例项目');
    assertIconButton(root.querySelector('[data-projects-trash]'), '回收站', '项目页顶栏回收站');
    assert.match(root.querySelector('[data-projects-open-local]')!.textContent, /打开本地目录/u, '主 CTA 保留文字');
    assert.match(root.querySelector('[data-project-open-canvas="ws-a"]')!.textContent, /进入工作台/u, '卡片主 CTA 保留文字');
    assertIconButton(root.querySelector('[data-project-drill-board="ws-a"]'), '问题看板', '卡片快捷看板');
    assertIconButton(root.querySelector('[data-project-drill-flows="ws-a"]'), '交互流程', '卡片快捷流程');
    assertIconButton(root.querySelector('[data-project-drill-delivery="ws-a"]'), '交付与导出', '卡片快捷交付');
    assertIconButton(root.querySelector('[data-project-more="ws-a"]'), '更多操作', '卡片更多操作');
    assert.ok(root.querySelector('[data-project-cover="ws-a"]'), '纯方案 2 项目卡片应具备作品封面区');

    // 2. 问题看板
    const { mountBoard } = await import(pathToFileURL(path.resolve('src/desktop/views/board.js')).href) as any;
    await mountBoard(root, {}, makeCtx());
    await tick(8);
    assertIconButton(root.querySelector('[data-board-refresh]'), '刷新问题状态', '看板刷新');
    assert.equal(root.querySelector('[data-board-batch-toggle]'), null, '问题看板右上角不再展示批量选择开关按钮');
    assertIconButton(root.querySelector('[data-board-view="board"]'), '看板视图', '看板视图切换');
    assertIconButton(root.querySelector('[data-board-view="list"]'), '列表视图', '列表视图切换');
    assertIconButton(root.querySelector('[data-batch-cancel]'), '清空选择', '批量条清空选择按钮');
    assert.match(root.querySelector('.c-board-create')!.textContent, /新建标注/u, '新建标注主 CTA 保留文字');

    // 3. 流程页
    const { mountFlows } = await import(pathToFileURL(path.resolve('src/desktop/views/flows.js')).href) as any;
    await mountFlows(root, {}, makeCtx());
    await tick(8);
    assertIconButton(root.querySelector('[data-flow-open-workbench="ws-a"]'), '打开工作台', '流程详情打开工作台');
    assertIconButton(root.querySelector('[data-flow-edit-toggle]'), '编辑流程', '流程详情编辑流程');
    assertIconButton(root.querySelector('[data-flow-delete="f-1"]'), '删除流程', '流程详情删除流程');

    // 4. 交付页
    const { mountExport } = await import(pathToFileURL(path.resolve('src/desktop/views/export.js')).href) as any;
    await mountExport(root, {}, makeCtx());
    await tick(8);
    assertIconButton(root.querySelector('[data-delivery-refresh]'), '刷新交付状态', '交付顶栏刷新');
    assertIconButton(root.querySelector('[data-delivery-open-workbench="ws-a"]'), '打开工作台', '交付卡片打开工作台');
    assertIconButton(root.querySelector('[data-delivery-open-board="ws-a"]'), '问题看板', '交付卡片问题看板');
    assert.match(root.querySelector('[data-delivery-open-project="ws-a"]')!.textContent, /进入交付导出/u, '交付主 CTA 保留文字');
  } finally {
    env.restore();
  }
});
