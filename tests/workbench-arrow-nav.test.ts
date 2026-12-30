import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

class MiniNode {
  nodeType = 1;
  tagName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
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
  isContentEditable = false;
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

  get parentElement(): MiniNode | null { return this.parentNode; }
  get children(): MiniNode[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean { return true; }
  get className(): string { return this.attrs.get('class') || ''; }
  set className(val: string) { this.attrs.set('class', String(val || '')); }

  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/u).filter(Boolean));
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
      const txt = new MiniNode('#text', 3);
      txt._text = str;
      txt.parentNode = this;
      this.childNodes.push(txt);
    }
  }

  setAttribute(name: string, val: string) {
    if (name === 'hidden') this.hidden = true;
    if (name === 'open') this.open = true;
    this.attrs.set(name, String(val));
  }

  getAttribute(name: string): string | null {
    if (name === 'open' && this.open && !this.attrs.has('open')) return '';
    if (name === 'hidden' && this.hidden && !this.attrs.has('hidden')) return '';
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  removeAttribute(name: string) {
    if (name === 'hidden') this.hidden = false;
    if (name === 'open') this.open = false;
    this.attrs.delete(name);
  }

  hasAttribute(name: string): boolean {
    if (name === 'open' && this.open) return true;
    if (name === 'hidden' && this.hidden) return true;
    return this.attrs.has(name);
  }

  append(...items: Array<MiniNode | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      const node = typeof item === 'string'
        ? (() => { const t = new MiniNode('#text', 3); t._text = item; return t; })()
        : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }

  replaceChildren(...items: Array<MiniNode | string | null | undefined>) {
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
    const event: Record<string, any> = {
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return !event.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {}
  select() {}
  scrollIntoView() {}
  showModal() { this.open = true; this.attrs.set('open', ''); }
  close() { this.open = false; this.attrs.delete('open'); }
  getBoundingClientRect() { return { left: 10, top: 10, right: 210, bottom: 46, width: 200, height: 36 }; }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    if (selector.includes(',')) return selector.split(',').some((p) => this.matches(p.trim()));
    const parts = selector.trim().split(/\s+/u);
    const matchSingle = (el: MiniNode, s: string): boolean => {
      let rest = s.trim();
      if (!rest) return false;
      while (rest.length) {
        const notPseudo = /^:not\(([^)]+)\)/u.exec(rest);
        if (notPseudo) {
          if (matchSingle(el, notPseudo[1]!)) return false;
          rest = rest.slice(notPseudo[0].length);
          continue;
        }
        const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
        if (tag) {
          if (el.tagName !== tag[0].toUpperCase()) return false;
          rest = rest.slice(tag[0].length);
          continue;
        }
        const id = /^#([a-z0-9_-]+)/i.exec(rest);
        if (id) {
          if (el.getAttribute('id') !== id[1]) return false;
          rest = rest.slice(id[0].length);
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
          if (v === undefined ? !el.hasAttribute(k!) : actual !== v) return false;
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

  closest(selector: string): MiniNode | null {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (n: MiniNode) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class StubMutationObserver {
  observe() {}
  disconnect() {}
}

function installWorkbenchEnv(initialHash = '#/workbench') {
  const saved = new Map<string, unknown>();
  const keys = [
    'window', 'document', 'Node', 'HTMLElement', 'Element', 'MutationObserver',
    'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame', 'CSS',
  ];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new MiniNode('html');
  const body = new MiniNode('body');
  const ui = new MiniNode('div');
  ui.className = 'c-ui';
  body.append(ui);
  const store = new Map<string, string>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/', search: '', hash: initialHash };

  const doc: any = {
    documentElement: docEl,
    body,
    activeElement: body,
    createElement: (tag: string) => new MiniNode(tag),
    createElementNS: (_ns: string, tag: string) => new MiniNode(tag),
    createTextNode: (t: string) => { const n = new MiniNode('#text', 3); n._text = String(t ?? ''); return n; },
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
    Node: MiniNode,
    HTMLElement: MiniNode,
    Element: MiniNode,
    MutationObserver: StubMutationObserver,
    localStorage,
    location: locationObj,
    history: win.history,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
    CSS: { escape: (v: string) => v },
  });

  const dispatchDocKey = (overrides: Record<string, any>) => {
    let prevented = false;
    let stopped = false;
    const ev = {
      type: 'keydown',
      key: '',
      code: '',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      target: body,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      ...overrides,
    };
    for (const fn of [...(docListeners.get('keydown') || [])]) fn(ev);
    return { prevented, stopped };
  };

  return {
    win,
    doc,
    body,
    ui,
    locationObj,
    dispatchDocKey,
    restore() {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

const tick = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

function setupWorkbenchHarness(env: ReturnType<typeof installWorkbenchEnv>, options: {
  pages?: Array<{ pageId: string; moduleId?: string; name: string; path: string; status: string }>;
  initialPageId?: string;
  workspaceOpen?: boolean;
  openPageImpl?: (wsId: string, revId: string, scenario: unknown, targetPageId: string) => Promise<unknown>;
} = {}) {
  const pages = options.pages ?? [
    { pageId: 'p1', moduleId: 'm1', name: '订单列表', path: 'orders/list.html', status: 'present' },
    { pageId: 'p2', moduleId: 'm1', name: '订单详情', path: 'orders/detail.html', status: 'present' },
    { pageId: 'p3', moduleId: 'm2', name: '运营看板', path: 'ops/dashboard.html', status: 'present' },
    { pageId: 'p-missing', moduleId: 'm2', name: '已缺失页', path: 'ops/gone.html', status: 'missing' },
  ];
  let currentPageId = options.initialPageId ?? 'p2';
  const workspaceOpen = options.workspaceOpen ?? true;
  const openPageCalls: Array<[string, string, unknown, string]> = [];
  const subscribers = new Set<(value: any) => void>();
  let previewSignalCb: ((signal: any) => void) | null = null;

  const buildSnapshot = () => (workspaceOpen
    ? {
      workspaceId: 'ws-wb-keys',
      context: { kind: 'workspace', workspaceId: 'ws-wb-keys' },
      index: {
        project: {
          name: '工作台快捷键测试项目',
          entryPageId: pages[0]?.pageId || '',
          modules: [{ id: 'm1', name: '订单' }, { id: 'm2', name: '运营' }],
        },
        pages,
      },
      preview: {
        workspaceId: 'ws-wb-keys',
        revisionId: 'R5',
        scenarioId: 'default-flow',
        pageId: currentPageId,
        pagePath: pages.find((p) => p.pageId === currentPageId)?.path || '',
      },
      history: {
        latestRevisionId: 'R5',
        revisions: [{ revisionId: 'R5' }],
      },
    }
    : {
      workspaceId: null,
      context: { kind: 'empty' },
    });

  const notifySnapshot = () => {
    const snap = buildSnapshot();
    for (const fn of [...subscribers]) fn(snap);
  };

  env.win.stonemarkViewBridge = {
    snapshot: buildSnapshot,
    subscribe: (fn: (value: any) => void) => {
      subscribers.add(fn);
      return () => { subscribers.delete(fn); };
    },
    bindCanvas: async () => {},
    flushCanvasBounds: async () => {},
  };

  env.win.stonemarkDesktop = {
    platform: 'darwin',
    setProductSurface: async () => true,
    previewViewport: async () => ({ mode: 'responsive', width: 0, height: 0, displayScale: 1, isCustomZoom: false, isPanned: false, handMode: false }),
    onPreviewViewport: () => () => {},
    onProductPreviewSignal: (cb: (signal: any) => void) => {
      previewSignalCb = cb;
      return () => { previewSignalCb = null; };
    },
    onCanvasContextAction: () => () => {},
    listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    listFeedbackBatches: async () => ({ items: [], nextOffset: null }),
    openPage: async (wsId: string, revId: string, scenario: unknown, targetPageId: string) => {
      openPageCalls.push([wsId, revId, scenario, targetPageId]);
      if (options.openPageImpl) {
        const res = await options.openPageImpl(wsId, revId, scenario, targetPageId);
        currentPageId = targetPageId;
        notifySnapshot();
        return res;
      }
      currentPageId = targetPageId;
      notifySnapshot();
      return true;
    },
  };

  return {
    openPageCalls,
    getCurrentPageId: () => currentPageId,
    setCurrentPageId: (id: string) => { currentPageId = id; notifySnapshot(); },
    emitPreviewSignal: (signal: any) => { previewSignalCb?.(signal); },
  };
}

test('壳层焦点下工作台浏览模式：左右方向键切页、首/尾页安全不越界、repeat 不连发、加载中不重入及单页/无项目安全保护', async () => {
  const env = installWorkbenchEnv('#/workbench');
  const cleanups: Array<() => void> = [];
  try {
    const { installShortcuts } = await import(pathToFileURL(path.resolve('src/desktop/ui/shortcuts.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;

    installShortcuts();

    let resolvePending: () => void = () => {};
    let holdOpenPage = false;
    const harness = setupWorkbenchHarness(env, {
      initialPageId: 'p2',
      openPageImpl: async () => {
        if (holdOpenPage) {
          await new Promise<void>((resolve) => { resolvePending = resolve; });
        }
        return true;
      },
    });

    const root = new MiniNode('section');
    env.ui.append(root);
    let active = true;
    mountWorkbench(root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    // 1. 中间页 p2 按 ArrowLeft -> 切到 p1
    const left1 = env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    await tick();
    assert.equal(left1.prevented, true, '命中 ArrowLeft 应阻止默认事件');
    assert.equal(left1.stopped, true, '命中 ArrowLeft 应停止事件传播');
    assert.deepEqual(harness.openPageCalls.at(-1), ['ws-wb-keys', 'R5', 'default-flow', 'p1']);
    assert.equal(harness.getCurrentPageId(), 'p1');

    // 2. 已在首页 p1 再按 ArrowLeft -> 安全不越界、不调用 openPage
    const countAtFirst = harness.openPageCalls.length;
    const leftBoundary = env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    await tick();
    assert.equal(leftBoundary.prevented, true, '首页按 ArrowLeft 仍应消费事件防止误滚');
    assert.equal(harness.openPageCalls.length, countAtFirst, '首页按 ArrowLeft 不应越界触发切页');

    // 3. 长按 repeat: true 不连发
    const repeatRight = env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight', repeat: true });
    await tick();
    assert.equal(repeatRight.prevented, true, '长按 repeat 应阻止默认行为');
    assert.equal(harness.openPageCalls.length, countAtFirst, '长按 repeat 不得重复触发切页');

    // 4. 连续按 ArrowRight：p1 -> p2 -> p3，忽略 status=missing 页面
    env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    await tick();
    assert.equal(harness.getCurrentPageId(), 'p2');
    env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    await tick();
    assert.equal(harness.getCurrentPageId(), 'p3');

    // 5. 已在尾页 p3 再按 ArrowRight -> 安全不越界
    const countAtLast = harness.openPageCalls.length;
    const rightBoundary = env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    await tick();
    assert.equal(rightBoundary.prevented, true);
    assert.equal(harness.openPageCalls.length, countAtLast, '尾页按 ArrowRight 不应越界或切入 missing 页面');

    // 6. 正在加载中（previewLoading）不重入切页；加载完成后恢复正常
    holdOpenPage = true;
    env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    assert.equal(harness.openPageCalls.length, countAtLast + 1);
    env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    assert.equal(harness.openPageCalls.length, countAtLast + 1, '前一次切页加载未完成时不得重入触发第二次切页');
    holdOpenPage = false;
    resolvePending();
    await tick();
    assert.equal(harness.getCurrentPageId(), 'p2');

    // preview-loading 信号置为 true 时同样禁止切页
    harness.emitPreviewSignal({ type: 'preview-loading', loading: true });
    const countWhileLoading = harness.openPageCalls.length;
    env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    await tick();
    assert.equal(harness.openPageCalls.length, countWhileLoading, '收到 preview-loading=true 时不应触发切页');
    harness.emitPreviewSignal({ type: 'preview-loading', loading: false });

    // 清理并测试单页项目与无激活项目边界
    active = false;
    for (const fn of cleanups.splice(0)) fn();

    const singleHarness = setupWorkbenchHarness(env, {
      pages: [{ pageId: 'only', name: '唯一页', path: 'index.html', status: 'present' }],
      initialPageId: 'only',
    });
    active = true;
    mountWorkbench(root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();
    env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    await tick();
    assert.equal(singleHarness.openPageCalls.length, 0, '单页项目按左右方向键应安全不切页');
    for (const fn of cleanups.splice(0)) fn();

    const emptyHarness = setupWorkbenchHarness(env, { workspaceOpen: false });
    mountWorkbench(root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams(),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();
    env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    await tick();
    assert.equal(emptyHarness.openPageCalls.length, 0, '无激活项目时按左右方向键应安全不报错且不切页');
  } finally {
    for (const fn of cleanups.splice(0)) fn();
    env.restore();
  }
});

test('壳层焦点下防误触边界：修饰键、输入框、弹窗、搜索面板、页面选择器弹层、下拉菜单、版本弹层与非工作台路由均不切页', async () => {
  const env = installWorkbenchEnv('#/workbench');
  const cleanups: Array<() => void> = [];
  try {
    const { installShortcuts } = await import(pathToFileURL(path.resolve('src/desktop/ui/shortcuts.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;

    installShortcuts();
    const harness = setupWorkbenchHarness(env, { initialPageId: 'p2' });
    const root = new MiniNode('section');
    env.ui.append(root);
    mountWorkbench(root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams(),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    // 1. 携带修饰键（Ctrl / Meta / Alt / Shift）不拦截不切页
    for (const mods of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
    ]) {
      const res = env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight', ...mods });
      assert.equal(res.prevented, false, `携带修饰键 ${JSON.stringify(mods)} 不应拦截`);
    }
    assert.equal(harness.openPageCalls.length, 0);

    // 2. 输入框 / 文本域 / 下拉框 / contentEditable 内不拦截不切页
    for (const target of [
      new MiniNode('input'),
      new MiniNode('textarea'),
      new MiniNode('select'),
      (() => { const d = new MiniNode('div'); d.isContentEditable = true; return d; })(),
    ]) {
      const res = env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft', target });
      assert.equal(res.prevented, false, `${target.tagName} 内不应拦截方向键`);
    }
    assert.equal(harness.openPageCalls.length, 0);

    // 3. 全局弹窗 dialog[open] / .c-modal-mask.c-show / 命令搜索面板 .c-cmdk.c-show 打开时不切页
    const dialogEl = new MiniNode('dialog');
    dialogEl.open = true;
    env.body.append(dialogEl);
    assert.equal(env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' }).prevented, false);
    dialogEl.remove();

    const modalMask = new MiniNode('div');
    modalMask.className = 'c-modal-mask c-show';
    env.body.append(modalMask);
    assert.equal(env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' }).prevented, false);
    modalMask.remove();

    const cmdk = new MiniNode('div');
    cmdk.className = 'c-cmdk c-show';
    env.body.append(cmdk);
    assert.equal(env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' }).prevented, false);
    cmdk.remove();
    assert.equal(harness.openPageCalls.length, 0);

    // 4. 页面选择器弹层打开时不切页，关闭后恢复
    const pageTrigger = root.querySelector('[data-wb-page-trigger]') || root.querySelector('.c-wb-page-trigger');
    assert.ok(pageTrigger, '工作台顶栏应渲染页面选择器触发按钮');
    pageTrigger!.click();
    await tick();
    const resWithPagePop = env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    assert.equal(resWithPagePop.prevented, false, '打开页面选择器弹层时不应拦截方向键');
    assert.equal(harness.openPageCalls.length, 0);
    // 再次点击关闭页面选择器弹层
    pageTrigger!.click();
    await tick();

    // 5. 自定义下拉菜单（.c-dropdown.c-open 与 [data-dropdown-menu]:not([hidden])）和版本弹层（.c-rev-popover）打开时不切页
    const openDropdown = new MiniNode('div');
    openDropdown.className = 'c-dropdown c-open';
    env.body.append(openDropdown);
    assert.equal(env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' }).prevented, false, '.c-dropdown.c-open 打开时不应拦截');
    openDropdown.remove();

    const visibleMenu = new MiniNode('div');
    visibleMenu.setAttribute('data-dropdown-menu', '');
    env.body.append(visibleMenu);
    assert.equal(env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' }).prevented, false, '可见 [data-dropdown-menu] 打开时不应拦截');
    visibleMenu.setAttribute('hidden', '');
    visibleMenu.remove();

    const revPop = new MiniNode('div');
    revPop.className = 'c-rev-popover';
    env.body.append(revPop);
    assert.equal(env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' }).prevented, false, '版本弹层打开时不应拦截');
    revPop.remove();
    assert.equal(harness.openPageCalls.length, 0);

    // 6. 非工作台路由（标注 / 录制 / 演示 / 对比）不触发工作台浏览切页
    for (const otherHash of ['#/workbench/annotate', '#/workbench/record', '#/present', '#/issues/rev-1/compare']) {
      env.locationObj.hash = otherHash;
      const res = env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
      assert.equal(res.prevented, false, `${otherHash} 下不应由工作台浏览快捷键拦截`);
    }
    assert.equal(harness.openPageCalls.length, 0);

    // 切回 #/workbench 且所有弹层均关闭后恢复可正常切页
    env.locationObj.hash = '#/workbench';
    const resumed = env.dispatchDocKey({ key: 'ArrowRight', code: 'ArrowRight' });
    await tick();
    assert.equal(resumed.prevented, true);
    assert.equal(harness.getCurrentPageId(), 'p3');

    // 7. 卸载工作台（cleanup）后不再拦截或切页
    for (const fn of cleanups.splice(0)) fn();
    const afterCleanup = env.dispatchDocKey({ key: 'ArrowLeft', code: 'ArrowLeft' });
    assert.equal(afterCleanup.prevented, false, '工作台卸载后应已注销键盘处理器');
    assert.equal(harness.openPageCalls.length, 1);
  } finally {
    for (const fn of cleanups.splice(0)) fn();
    env.restore();
  }
});

test('画布内部焦点下 preview-input.cjs：工作台浏览模式拦截左右键并发送 d05:workbench-key，可编辑元素放行且与演示/标注/录制模式完全隔离', () => {
  const source = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const ipcListeners = new Map<string, (event: any, payload: any) => void>();
  const sent: Array<[string, any]> = [];
  const winListeners = new Map<string, Array<(event: any) => void>>();

  class MockElement {
    tagName: string;
    isContentEditable = false;
    attrs = new Map<string, string>();
    style: Record<string, string> = {};
    children: MockElement[] = [];
    parentElement: MockElement | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    closest(sel: string): MockElement | null {
      if (this.isContentEditable && sel.includes('contenteditable')) return this;
      if (this.tagName === 'INPUT' && sel.includes('input')) return this;
      if (this.tagName === 'TEXTAREA' && sel.includes('textarea')) return this;
      if (this.tagName === 'SELECT' && sel.includes('select')) return this;
      return this.parentElement ? this.parentElement.closest(sel) : null;
    }
    appendChild(child: MockElement) { child.parentElement = this; this.children.push(child); return child; }
    remove() {}
  }
  class MockInputElement extends MockElement { constructor() { super('input'); } }
  class MockTextAreaElement extends MockElement { constructor() { super('textarea'); } }
  class MockSelectElement extends MockElement { constructor() { super('select'); } }

  const body = new MockElement('body');
  const head = new MockElement('head');
  const doc: any = {
    body,
    head,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: () => null,
  };
  const win = {
    location: { pathname: '/orders/list.html' },
    scrollX: 0,
    scrollY: 0,
    addEventListener: (type: string, fn: (event: any) => void) => {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
  };

  runInNewContext(source, {
    require: (id: string) => {
      assert.equal(id, 'electron');
      return {
        ipcRenderer: {
          on: (channel: string, fn: (event: any, payload: any) => void) => ipcListeners.set(channel, fn),
          send: (channel: string, payload: any) => sent.push([channel, payload]),
        },
      };
    },
    window: win,
    document: doc,
    Element: MockElement,
    HTMLInputElement: MockInputElement,
    HTMLTextAreaElement: MockTextAreaElement,
    HTMLSelectElement: MockSelectElement,
    WeakMap,
    Date,
    Math,
    Number,
    Boolean,
    String,
    Array,
    decodeURIComponent,
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
  });

  const fireKeydown = (overrides: Record<string, any>) => {
    let prevented = false;
    const ev = {
      isTrusted: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      target: body,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => {},
      ...overrides,
    };
    for (const fn of winListeners.get('keydown') || []) fn(ev);
    return prevented;
  };

  const wbKeysSent = () => JSON.parse(JSON.stringify(sent.filter(([ch]) => ch === 'd05:workbench-key').map(([, p]) => p)));

  // 1. 默认及旧格式 configure-canvas（不含 workbenchBrowseMode）均不拦截左右键
  assert.equal(fireKeydown({ code: 'ArrowLeft' }), false);
  ipcListeners.get('d06:configure-canvas')!({}, { handMode: false, presentMode: false });
  assert.equal(fireKeydown({ code: 'ArrowRight' }), false);
  assert.equal(wbKeysSent().length, 0);

  // 2. 开启 workbenchBrowseMode 后正常拦截并发送 d05:workbench-key
  ipcListeners.get('d06:configure-canvas')!({}, { handMode: false, presentMode: false, workbenchBrowseMode: true });
  assert.equal(fireKeydown({ code: 'ArrowLeft' }), true);
  assert.equal(fireKeydown({ code: 'ArrowRight' }), true);
  assert.deepEqual(wbKeysSent(), [
    { key: 'ArrowLeft', code: 'ArrowLeft', direction: 'prev' },
    { key: 'ArrowRight', code: 'ArrowRight', direction: 'next' },
  ]);

  // 3. 长按 repeat 阻止默认但不连发 IPC；非信任事件与带修饰键放行
  assert.equal(fireKeydown({ code: 'ArrowRight', repeat: true }), true);
  assert.equal(wbKeysSent().length, 2, '长按 repeat 不得重复发送 d05:workbench-key');
  assert.equal(fireKeydown({ code: 'ArrowLeft', isTrusted: false }), false);
  assert.equal(fireKeydown({ code: 'ArrowLeft', shiftKey: true }), false);
  assert.equal(fireKeydown({ code: 'ArrowLeft', ctrlKey: true }), false);
  assert.equal(fireKeydown({ code: 'ArrowLeft', metaKey: true }), false);
  assert.equal(fireKeydown({ code: 'ArrowLeft', altKey: true }), false);
  assert.equal(wbKeysSent().length, 2);

  // 4. 画布内可编辑元素（event.target 或 document.activeElement）全部放行
  const inputEl = new MockInputElement();
  const textareaEl = new MockTextAreaElement();
  const selectEl = new MockSelectElement();
  const editableDiv = new MockElement('div');
  editableDiv.isContentEditable = true;
  const editableChild = new MockElement('span');
  editableDiv.appendChild(editableChild);

  for (const el of [inputEl, textareaEl, selectEl, editableDiv, editableChild]) {
    assert.equal(fireKeydown({ code: 'ArrowLeft', target: el }), false, `${el.tagName} 内应放行左右键`);
  }
  doc.activeElement = inputEl;
  assert.equal(fireKeydown({ code: 'ArrowRight', target: body }), false, 'document.activeElement 为输入框时应放行');
  doc.activeElement = body;
  assert.equal(wbKeysSent().length, 2);

  // 5. 模式隔离：演示模式走 d05:present-key、标注调整模式屏蔽切页、录制模式屏蔽切页
  ipcListeners.get('d06:configure-canvas')!({}, { handMode: false, presentMode: true, workbenchBrowseMode: true });
  assert.equal(fireKeydown({ code: 'ArrowRight' }), true);
  assert.equal(wbKeysSent().length, 2, '演示模式不应发送 d05:workbench-key');
  assert.equal(sent.filter(([ch]) => ch === 'd05:present-key').length, 1, '演示模式应继续发送 d05:present-key');

  ipcListeners.get('d06:configure-canvas')!({}, { handMode: false, presentMode: false, workbenchBrowseMode: true });
  ipcListeners.get('d06:annotate-adjust-mode')!({}, { active: true, dragScroll: true });
  assert.equal(fireKeydown({ code: 'ArrowLeft' }), false, '标注调整模式不应拦截左右键');
  assert.equal(fireKeydown({ code: 'Enter' }), true, '标注调整模式仍应保持 Enter 透传');
  assert.equal(sent.filter(([ch]) => ch === 'd06:annotate-adjust-key').length, 1);
  assert.equal(wbKeysSent().length, 2);
  ipcListeners.get('d06:annotate-adjust-mode')!({}, { active: false, dragScroll: false });

  ipcListeners.get('d09:configure')!({}, { enabled: true, paused: false });
  assert.equal(fireKeydown({ code: 'ArrowLeft' }), false, '录制模式下不应拦截左右键');
  assert.equal(wbKeysSent().length, 2);
  ipcListeners.get('d09:configure')!({}, { enabled: false, paused: true });

  // 恢复纯工作台浏览模式后再次生效
  assert.equal(fireKeydown({ code: 'ArrowLeft' }), true);
  assert.equal(wbKeysSent().length, 3);
});

test('workbench.js 接收画布转发信号 workbench-key：正常切页、防误触弹层/弹窗拦截、首尾页安全及卸载后失效', async () => {
  const env = installWorkbenchEnv('#/workbench');
  const cleanups: Array<() => void> = [];
  try {
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    const harness = setupWorkbenchHarness(env, { initialPageId: 'p2' });
    const root = new MiniNode('section');
    env.ui.append(root);
    let active = true;
    mountWorkbench(root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    // 1. 画布转发 ArrowLeft -> 切到 p1；再转发 ArrowLeft 在首页不越界
    harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowLeft', code: 'ArrowLeft', direction: 'prev' });
    await tick();
    assert.equal(harness.getCurrentPageId(), 'p1');
    const afterP1 = harness.openPageCalls.length;
    harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowLeft', code: 'ArrowLeft', direction: 'prev' });
    await tick();
    assert.equal(harness.openPageCalls.length, afterP1, '首页收到 prev 信号不应越界');

    // 2. 打开各类弹层/弹窗/搜索面板/下拉时，画布转发信号必须被静默忽略
    const blockingOverlays: Array<() => MiniNode> = [
      () => { const d = new MiniNode('dialog'); d.open = true; return d; },
      () => { const el = new MiniNode('div'); el.className = 'c-modal-mask c-show'; return el; },
      () => { const el = new MiniNode('div'); el.className = 'c-cmdk c-show'; return el; },
      () => { const el = new MiniNode('div'); el.className = 'c-dropdown c-open'; return el; },
      () => { const el = new MiniNode('div'); el.setAttribute('data-dropdown-menu', ''); return el; },
      () => { const el = new MiniNode('div'); el.setAttribute('data-page-popover', ''); return el; },
      () => { const el = new MiniNode('div'); el.className = 'c-rev-popover'; return el; },
    ];
    for (const makeOverlay of blockingOverlays) {
      const node = makeOverlay();
      env.body.append(node);
      harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowRight', code: 'ArrowRight', direction: 'next' });
      await tick();
      assert.equal(harness.openPageCalls.length, afterP1, `存在阻塞层 ${node.tagName}.${node.className} 时不应响应 workbench-key`);
      node.remove();
    }

    // 3. 关闭阻塞层后恢复正常切到 p2 -> p3
    harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowRight', code: 'ArrowRight', direction: 'next' });
    await tick();
    assert.equal(harness.getCurrentPageId(), 'p2');
    harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowRight', code: 'ArrowRight', direction: 'next' });
    await tick();
    assert.equal(harness.getCurrentPageId(), 'p3');

    // 4. 视图失活（ctx.isCurrent() === false）或清理后不再响应
    const beforeInactive = harness.openPageCalls.length;
    active = false;
    harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowLeft', code: 'ArrowLeft', direction: 'prev' });
    await tick();
    assert.equal(harness.openPageCalls.length, beforeInactive);

    for (const fn of cleanups.splice(0)) fn();
    active = true;
    harness.emitPreviewSignal({ type: 'workbench-key', key: 'ArrowLeft', code: 'ArrowLeft', direction: 'prev' });
    await tick();
    assert.equal(harness.openPageCalls.length, beforeInactive);
  } finally {
    for (const fn of cleanups.splice(0)) fn();
    env.restore();
  }
});

test('main.ts 主进程契约：workbenchBrowseMode 完整覆盖视图/导航/模式同步时机，且 d05:workbench-key 严格校验来源与状态', () => {
  const mainSrc = readFileSync('src/desktop/main.ts', 'utf8');

  // 1. configureCanvasInputView 准确同步 workbenchBrowseMode
  const configureMatch = mainSrc.match(/function configureCanvasInputView\(\): void \{[\s\S]*?\n\}/u);
  assert.ok(configureMatch, 'main.ts 应定义 configureCanvasInputView()');
  assert.match(
    configureMatch[0],
    /productSurface === 'workbench'\s*&&\s*!annotateAdjustActive\s*&&\s*!recordingIsActive\(\)\s*&&\s*!recordingStartBusy/u,
    'workbenchBrowseMode 仅在工作台非标注非录制态为 true',
  );
  assert.match(configureMatch[0], /workbenchBrowseMode:\s*activeWorkbenchBrowseMode/u);

  // 2. installPreviewStateListeners 在 did-navigate、dom-ready、did-finish-load 与初始化均同步 configureCanvasInputView
  const installMatch = mainSrc.match(/function installPreviewStateListeners\(view: WebContentsView\): void \{[\s\S]*?syncAnnotateAdjustModeView\(\);\n\}/u);
  assert.ok(installMatch, 'main.ts 应定义 installPreviewStateListeners()');
  const installBody = installMatch[0];
  assert.match(installBody, /view\.webContents\.on\('did-navigate'[\s\S]*?configureCanvasInputView\(\);/u);
  assert.match(installBody, /view\.webContents\.on\('dom-ready'[\s\S]*?configureCanvasInputView\(\);/u);
  assert.match(installBody, /view\.webContents\.on\('did-finish-load'[\s\S]*?configureCanvasInputView\(\);/u);

  // 3. 录制状态与产品表面切换同步 configureCanvasInputView
  assert.match(mainSrc, /const recordingRuntime = new RecordingRuntime\([\s\S]*?configureRecordingView\(\);\s*configureCanvasInputView\(\);/u);
  assert.match(mainSrc, /recordingStartBusy = true;\s*configureCanvasInputView\(\);/u);
  assert.match(mainSrc, /recordingStartBusy = false;\s*configureCanvasInputView\(\);/u);

  // 4. ipcMain.on('d05:workbench-key') 严格校验状态、sender、senderFrame 与按键白名单并转发 d05:product-preview-signal
  const keyHandlerMatch = mainSrc.match(/ipcMain\.on\('d05:workbench-key',\s*\(event,\s*rawInput\)\s*=>\s*\{[\s\S]*?\n\s*\}\);/u);
  assert.ok(keyHandlerMatch, 'main.ts 应监听 d05:workbench-key');
  const keyHandler = keyHandlerMatch[0];
  assert.match(keyHandler, /productSurface !== 'workbench'/u);
  assert.match(keyHandler, /annotateAdjustActive/u);
  assert.match(keyHandler, /recordingIsActive\(\)/u);
  assert.match(keyHandler, /recordingStartBusy/u);
  assert.match(keyHandler, /!mainView\s*\|\|\s*mainView\.webContents\.isDestroyed\(\)/u);
  assert.match(keyHandler, /!windowRef\s*\|\|\s*windowRef\.isDestroyed\(\)/u);
  assert.match(keyHandler, /event\.sender !== mainView\.webContents\s*\|\|\s*event\.senderFrame !== mainView\.webContents\.mainFrame/u);
  assert.match(keyHandler, /code !== 'ArrowLeft'\s*&&\s*code !== 'ArrowRight'/u);
  assert.match(keyHandler, /windowRef\.webContents\.send\('d05:product-preview-signal',\s*\{\s*type:\s*'workbench-key'/u);
});
