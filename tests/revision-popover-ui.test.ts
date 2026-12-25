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
  focused = false;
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
      // 对齐浏览器原生 DOM：Element.prototype.append / replaceChildren 会将 null / undefined 转为文本节点 "null" / "undefined"
      const node = item instanceof MiniEl
        ? item
        : (() => { const t = new MiniEl('#text', 3); t._text = String(item); return t; })();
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

  focus() { this.focused = true; }
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 1000, top: 8, right: 1120, bottom: 36, width: 120, height: 28 }; }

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
  const docListeners = new Map<string, Array<(ev: any) => void>>();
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
    addEventListener: (type: string, fn: (ev: any) => void) => {
      docListeners.set(type, [...(docListeners.get(type) || []), fn]);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      docListeners.set(type, (docListeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatchEvent: (ev: Record<string, any>) => {
      const event: Record<string, any> = { target: body, preventDefault() {}, stopPropagation() {}, ...ev };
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
    locationObj,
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

const CJK_RE = /[\u4e00-\u9fff]/u;

function collectResidualChinese(root: MiniEl): string[] {
  const hits: string[] = [];
  const walk = (node: MiniEl) => {
    if (node.hidden) return;
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      if (parent && ['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'INPUT'].includes(parent.tagName)) return;
      const text = node.nodeValue.trim();
      if (text && CJK_RE.test(text)) hits.push(`TEXT<${parent?.tagName || '?'}>: ${text}`);
      return;
    }
    for (const attr of ['placeholder', 'title', 'aria-label', 'data-tooltip']) {
      const val = node.getAttribute(attr)?.trim();
      if (val && CJK_RE.test(val)) hits.push(`ATTR[${attr}]<${node.tagName}>: ${val}`);
    }
    for (const c of node.childNodes) walk(c);
  };
  walk(root);
  return hits;
}

test('历史版本弹层 CSS 守卫：28px 触发按钮、右对齐 332px 严防遮挡左侧画布、打开态禁用背景滚动穿透', () => {
  const css = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  assert.match(css, /\.c-ui \.c-rev-trigger\{[\s\S]*height:28px;min-height:28px;[\s\S]*border-radius:8px;/u);
  assert.match(css, /\.c-ui \.c-rev-popover\{[\s\S]*right:8px;[\s\S]*width:332px;/u);
  assert.match(css, /\.c-ui \.c-workbench-view\.c-rev-open \.c-wb-left,\s*\.c-ui \.c-workbench-view\.c-rev-open \.c-wb-right\{overflow:hidden\}/u);
  assert.match(css, /\.c-ui \.c-rev-list\{[\s\S]*overscroll-behavior:contain;/u);
});

test('单版本项目：轻态触发按钮、无裸 R1、底部安静引导提示、零原生 title', async () => {
  const env = installEnv();
  try {
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-single',
        context: { kind: 'workspace', workspaceId: 'ws-single' },
        index: {
          project: { name: 'Demo', entryPageId: 'p1' },
          pages: [{ pageId: 'p1', name: 'Home', path: 'index.html', status: 'present' }],
        },
        preview: { workspaceId: 'ws-single', revisionId: 'R1', pageId: 'p1', pagePath: 'index.html' },
        history: {
          latestRevisionId: 'R1',
          baseline: null,
          revisions: [{ revisionId: 'R1', createdAt: new Date().toISOString(), fileCount: 3 }],
          nextOffset: null,
        },
      }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      previewViewport: async () => ({ mode: 'responsive', width: 0, height: 0, displayScale: 1, isCustomZoom: false, isPanned: false }),
      onPreviewViewport: () => () => {},
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    };

    const root = new MiniEl('section');
    env.ui.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(8);

    const trigger = root.querySelector('.c-rev-trigger')!;
    assert.ok(trigger, '顶栏应渲染 .c-rev-trigger');
    assert.equal(trigger.classList.contains('c-rev-trigger-single'), true, '单版本时应启用轻态样式');
    assert.equal(trigger.querySelector('.c-rev-trigger-text')!.textContent, '第 1 版');
    assert.equal(trigger.getAttribute('data-tooltip'), '查看与切换原型历史版本');
    assert.equal(trigger.getAttribute('title'), null);

    // 打开弹层
    trigger.click();
    const popover = root.querySelector('.c-rev-popover')!;
    assert.ok(popover, '点击触发按钮应展开 .c-rev-popover');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(root.querySelectorAll('[title]').length, 0, '展开弹层后整个工作台仍应零原生 title');
    assert.doesNotMatch(popover.textContent, /\bR0*1\b/u, '弹层展示文本中不应暴露裸 R1');
    assert.ok(popover.querySelector('[data-rev-single-hint]'), '单版本时应展示友好轻提示');
    assert.match(popover.querySelector('[data-rev-single-hint]')!.textContent, /修改本地原型文件后会自动留存新版本，方便随时回看或对比验收/u);
    assert.equal(popover.querySelector('[data-rev-total-count]')!.textContent, '共 1 个版本');
    assert.equal(popover.querySelector('[data-rev-footer]')!.textContent, '共 1 个版本', '单版本页脚不得出现多余的 null 文本');
    assert.equal(popover.querySelector('[data-rev-jump-latest]'), null, '正在看最新版时不应显示「切到最新版」');
    assert.equal(popover.querySelector('[data-rev-load-more]'), null, '单版本时不应显示「加载更多历史版本」');

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('海量版本（45 条本地 + 服务端增量分页）：搜索、筛选、分页加载、切换、设基线、对比跳转、Esc 关闭及双语无残留', async () => {
  const env = installEnv();
  try {
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const nowMs = Date.now();
    // 模拟初始 45 条（R50 ~ R6），服务端还有第 2 页 5 条（R5 ~ R1）
    const initialRevisions = Array.from({ length: 45 }, (_, idx) => {
      const num = 50 - idx;
      return {
        revisionId: `R${num}`,
        createdAt: new Date(nowMs - idx * 3600_000).toISOString(),
        fileCount: 4 + (num % 5),
        summary: num === 17 ? 'Checkout spacing updated' : undefined,
      };
    });
    const extraRevisions = Array.from({ length: 5 }, (_, idx) => {
      const num = 5 - idx;
      return {
        revisionId: `R${num}`,
        createdAt: new Date(nowMs - (45 + idx) * 3600_000).toISOString(),
        fileCount: 3,
      };
    });

    const openedRevs: string[] = [];
    const baselineCalls: any[] = [];
    const historyCalls: Array<{ workspaceId: string; offset: number }> = [];
    let currentPreviewRev = 'R50';
    let bridgeListener: ((snap: any) => void) | null = null;

    const makeSnapshot = () => ({
      workspaceId: 'ws-many',
      context: { kind: 'workspace', workspaceId: 'ws-many' },
      index: {
        project: { name: 'Shop Prototype', entryPageId: 'p1' },
        pages: [{ pageId: 'p1', name: 'Order List', path: 'orders.html', status: 'present' }],
      },
      preview: { workspaceId: 'ws-many', revisionId: currentPreviewRev, pageId: 'p1', pagePath: 'orders.html' },
      history: {
        latestRevisionId: 'R50',
        baseline: { revisionId: 'R35' },
        revisions: initialRevisions,
        nextOffset: 45,
      },
    });

    env.win.stonemarkViewBridge = {
      snapshot: makeSnapshot,
      subscribe: (fn: (snap: any) => void) => { bridgeListener = fn; return () => { bridgeListener = null; }; },
      bindCanvas: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      previewViewport: async () => ({ mode: 'responsive', width: 0, height: 0, displayScale: 1, isCustomZoom: false, isPanned: false }),
      onPreviewViewport: () => () => {},
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
      openRevision: async (_ws: string, revId: string) => {
        openedRevs.push(revId);
        currentPreviewRev = revId;
        bridgeListener?.(makeSnapshot());
      },
      setRevisionBaseline: async (input: any) => {
        baselineCalls.push(input);
        return { ...input, saved: true };
      },
      revisionHistory: async (workspaceId: string, offset: number) => {
        historyCalls.push({ workspaceId, offset });
        return {
          latestRevisionId: 'R50',
          baseline: { revisionId: 'R35' },
          revisions: extraRevisions,
          nextOffset: null,
        };
      },
    };

    const translator = i18nMod.installDomAutoTranslator(env.ui);
    const root = new MiniEl('section');
    env.ui.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, search: new URLSearchParams(), cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(8);

    // 1. 触发按钮显示「第 50 版 · 最新」，且兼容隐藏 select 存在
    const trigger = root.querySelector('.c-rev-trigger')!;
    assert.equal(trigger.querySelector('.c-rev-trigger-text')!.textContent, '第 50 版 · 最新');
    assert.ok(root.querySelector('.c-wb-rev-wrap select'), '应保留隐藏兼容 select');

    // 2. 打开弹层默认显示前 20 条，锁定背景滚动穿透
    trigger.click();
    const viewEl = root.querySelector('.c-workbench-view')!;
    assert.equal(viewEl.classList.contains('c-rev-open'), true, '打开弹层时应添加 c-rev-open 禁用背景滚动穿透');
    const popover = root.querySelector('.c-rev-popover')!;
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 20, '默认应仅渲染前 20 条历史版本');
    assert.doesNotMatch(popover.textContent, /\bR(?:50|49|35|17)\b/u, '列表内不应暴露裸 R50/R35/R17');
    assert.equal(popover.querySelector('[data-rev-total-count]')!.textContent, '共 45+ 个版本');

    // 3. 分页加载更多：20 -> 40 -> 45 -> 触发 revisionHistory(ws-many, 45) 拉取至 50 条
    popover.querySelector('[data-rev-load-more]')!.click();
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 40, '第一次加载更多应展开至 40 条');
    popover.querySelector('[data-rev-load-more]')!.click();
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 45, '第二次加载更多应展开至 45 条');
    assert.equal(historyCalls.length, 0, '本地还有未展开条目时不应提前请求服务端');

    popover.querySelector('[data-rev-load-more]')!.click();
    await tick(8);
    assert.deepEqual(historyCalls, [{ workspaceId: 'ws-many', offset: 45 }], '本地展示完毕后应调用 revisionHistory 增量拉取');
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 50, '增量拉取后应展示全部 50 条版本');
    assert.equal(popover.querySelector('[data-rev-total-count]')!.textContent, '共 50 个版本');
    assert.equal(popover.querySelector('[data-rev-load-more]'), null, '全部分页拉完后应隐藏加载更多按钮');

    // 4. 搜索过滤（按版本号与摘要）
    const searchInput = popover.querySelector('[data-rev-search]')!;
    searchInput.value = '第 17 版';
    searchInput.dispatchEvent({ type: 'input' });
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 1);
    assert.equal(popover.querySelector('[data-rev-item="R17"]') !== null, true);

    searchInput.value = 'Checkout spacing';
    searchInput.dispatchEvent({ type: 'input' });
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 1);
    assert.equal(popover.querySelector('[data-rev-item="R17"]') !== null, true);

    searchInput.value = 'not-exist-keyword-xyz';
    searchInput.dispatchEvent({ type: 'input' });
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 0);
    assert.ok(popover.querySelector('[data-rev-empty]'), '无匹配时应展示空态');
    popover.querySelector('[data-rev-clear-filters]')!.click();
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 20, '清空筛选后恢复默认前 20 条');

    // 5. 分段筛选胶囊（全部 / 基线与最新）
    popover.querySelector('[data-rev-filter="key"]')!.click();
    const keyItems = popover.querySelectorAll('.c-rev-item');
    assert.equal(keyItems.length, 2, '「基线与最新」筛选应仅展示最新与基线 2 条');
    assert.ok(popover.querySelector('[data-rev-item="R50"]'));
    assert.ok(popover.querySelector('[data-rev-item="R35"]'));
    popover.querySelector('[data-rev-filter="all"]')!.click();
    assert.equal(popover.querySelectorAll('.c-rev-item').length, 20);

    // 6. 行内设为验收基线（不关闭弹层且即时更新微标）
    popover.querySelector('[data-rev-set-baseline="R40"]')!.click();
    await tick(6);
    assert.equal(baselineCalls.length, 1);
    assert.equal(baselineCalls[0].revisionId, 'R40');
    assert.ok(root.querySelector('.c-rev-popover'), '设为基线后弹层应保持打开方便确认');
    assert.ok(popover.querySelector('[data-rev-item="R40"] [data-rev-badge="baseline"]'), '第 40 版应立即亮起「基线」微标');

    // 7. 行内「与最新对比」跳转 /compare
    popover.querySelector('[data-rev-compare="R40"]')!.click();
    assert.equal(root.querySelector('.c-rev-popover'), null, '跳转对比后应关闭弹层');
    assert.equal(env.locationObj.hash, '#/compare?revision=R40&to=R50');

    // 8. 点击整行切换历史版本 + 重新打开后底部出现「切到最新版」
    env.locationObj.hash = '#/workbench';
    root.querySelector('.c-rev-trigger')!.click();
    root.querySelector('[data-rev-select="R42"]')!.click();
    assert.deepEqual(openedRevs, ['R42']);
    assert.equal(root.querySelector('.c-rev-popover'), null, '点击版本行切换后应自动关闭弹层');
    assert.equal(root.querySelector('.c-rev-trigger-text')!.textContent, '第 42 版');

    // 模拟当前正在看旧版 R42，验证底部「切到最新版」按钮与 Esc 关闭
    root.querySelector('.c-rev-trigger')!.click();
    const jumpLatestBtn = root.querySelector('[data-rev-jump-latest]')!;
    assert.ok(jumpLatestBtn, '查看旧版时底部应显示「切到最新版」按钮');
    jumpLatestBtn.click();
    assert.deepEqual(openedRevs, ['R42', 'R50']);
    assert.equal(root.querySelector('.c-rev-popover'), null);
    assert.equal(root.querySelector('.c-rev-trigger-text')!.textContent, '第 50 版 · 最新');

    // 9. Esc 自动关闭与点击外部自动关闭
    const currentTrigger = root.querySelector('.c-rev-trigger')!;
    currentTrigger.click();
    assert.ok(root.querySelector('.c-rev-popover'));
    env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(root.querySelector('.c-rev-popover'), null, '按 Esc 应自动关闭历史版本弹层');
    assert.equal(viewEl.classList.contains('c-rev-open'), false);
    assert.equal(currentTrigger.getAttribute('aria-expanded'), 'false');

    currentTrigger.click();
    assert.ok(root.querySelector('.c-rev-popover'));
    env.doc.dispatchEvent({ type: 'pointerdown', target: env.doc.body });
    assert.equal(root.querySelector('.c-rev-popover'), null, '点击弹层外部应自动关闭');

    // 10. 英文模式全弹层零中文残留
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    await tick(6);
    root.querySelector('.c-rev-trigger')!.click();
    translator.refresh();
    const enPopover = root.querySelector('.c-rev-popover')!;
    assert.ok(enPopover);
    const residual = collectResidualChinese(enPopover);
    assert.deepEqual(residual, [], `英文模式下历史版本弹层存在残留中文：\n${residual.join('\n')}`);

    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });
    translator.destroy();
    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('全部页面与历史版本弹层上下紧挨触发按钮并水平对齐，跨入画布时自动冻帧挂起防原生画布遮挡', async () => {
  const env = installEnv();
  try {
    const { positionPopoverToTrigger } = await import(pathToFileURL(path.resolve('src/desktop/ui/workbench-nav.js')).href) as any;
    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href) as any;

    // 1) 直接验证 positionPopoverToTrigger：上下紧挨 4px、左边缘对齐按钮、右越界自动钳位
    const fakeContainer = { getBoundingClientRect: () => ({ left: 60, top: 0, width: 1200, height: 800, right: 1260, bottom: 800 }) };
    const midTrigger = { getBoundingClientRect: () => ({ left: 780, top: 8, width: 122, height: 28, right: 902, bottom: 36 }) };
    const pop1 = { style: {} as Record<string, string>, getBoundingClientRect: () => ({ width: 332, height: 420 }) };
    const rect1 = positionPopoverToTrigger(pop1, midTrigger, fakeContainer);
    assert.equal(pop1.style.top, '40px', '下拉框应紧挨选择框底边下方 4px');
    assert.equal(pop1.style.left, '720px', '下拉框左边缘应对齐全部页面选择框左边缘');
    assert.equal(pop1.style.right, 'auto');
    assert.equal(rect1.left, 780);
    assert.equal(rect1.top, 40);

    const rightEdgeTrigger = { getBoundingClientRect: () => ({ left: 1080, top: 8, width: 110, height: 28, right: 1190, bottom: 36 }) };
    const pop2 = { style: {} as Record<string, string>, getBoundingClientRect: () => ({ width: 332, height: 420 }) };
    positionPopoverToTrigger(pop2, rightEdgeTrigger, fakeContainer);
    assert.equal(pop2.style.top, '40px');
    assert.equal(pop2.style.left, '860px', '接近右边界时应自动钳位保留 8px 右边距');

    // 2) 集成验证：全部页面按钮位于左侧画布上方时，打开弹层自动冻帧并 suspend 画布，关闭后 restore 并隐藏冻帧
    let suspendCalls = 0;
    let restoreCalls = 0;
    let snapshotCalls = 0;
    env.win.stonemarkReviewCanvas = {
      suspend: async () => { suspendCalls += 1; },
      restore: async () => { restoreCalls += 1; },
    };
    env.win.stonemarkDesktop = {
      ...env.win.stonemarkDesktop,
      snapshotPreviewFrame: async () => {
        snapshotCalls += 1;
        return { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', bounds: { x: 12, y: 8, width: 780, height: 640 } };
      },
      listRevisions: async () => ({ items: [{ revisionId: 'R2', createdAt: new Date().toISOString(), fileCount: 2 }], nextOffset: null }),
      listFeedbackIssues: async () => [],
      getViewportPreference: async () => ({ mode: 'desktop', width: 1440, height: 900, zoom: 'fit' }),
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-pop',
        context: { kind: 'workspace', workspaceId: 'ws-pop' },
        index: {
          project: { name: 'Demo', entryPageId: 'p1', modules: [{ id: 'm1', name: '概览' }] },
          pages: [
            { pageId: 'p1', name: '平台数据概览', path: 'overview.html', moduleId: 'm1', status: 'present' },
            { pageId: 'p2', name: '执行日志', path: 'traces.html', moduleId: 'm1', status: 'present' },
          ],
        },
        preview: { workspaceId: 'ws-pop', revisionId: 'R2', pageId: 'p1', pagePath: 'overview.html' },
        history: { latestRevisionId: 'R2', baseline: null, revisions: [{ revisionId: 'R2', createdAt: new Date().toISOString(), fileCount: 2 }], nextOffset: null },
        viewport: { mode: 'desktop', width: 1440, height: 900, zoom: 'fit', displayScale: 1, isCustomZoom: false },
      }),
      subscribe: () => () => undefined,
      subscribeViewport: () => () => undefined,
      subscribePreviewSignal: () => () => undefined,
      bindCanvas: () => undefined,
    };

    const root = env.doc.createElement('div');
    env.doc.body.append(root);
    const cleanups: Array<() => void> = [];
    mountWorkbench(root, {}, { isCurrent: () => true, cleanup: (fn: () => void) => cleanups.push(fn) });
    await tick(10);

    const viewEl = root.querySelector('.c-workbench-view')!;
    const canvasSlot = root.querySelector('.c-product-canvas')!;
    const pageTrigger = root.querySelector('[data-wb-page-trigger]')!;
    const freezeImg = root.querySelector('.c-canvas-freeze-frame')!;
    assert.ok(pageTrigger, '多页面项目应显示全部页面按钮');
    assert.ok(freezeImg, '画布槽应内置冻帧底图节点');

    viewEl.getBoundingClientRect = () => ({ left: 60, top: 0, width: 1200, height: 800, right: 1260, bottom: 800 });
    canvasSlot.getBoundingClientRect = () => ({ left: 72, top: 54, width: 828, height: 680, right: 900, bottom: 734 });
    pageTrigger.getBoundingClientRect = () => ({ left: 790, top: 8, width: 120, height: 28, right: 910, bottom: 36 });

    pageTrigger.click();
    await tick(10);

    const pagePopover = root.querySelector('[data-page-popover]')!;
    assert.ok(pagePopover, '应打开全部页面弹层');
    assert.equal(pagePopover.style.top, '40px', '全部页面弹层应紧贴选择框底边 4px');
    assert.equal(pagePopover.style.left, '730px', '全部页面弹层左边缘应精准对齐选择框左边缘');
    assert.equal(snapshotCalls, 1, '弹层跨入左侧原生画布时应截取瞬时冻帧防闪白');
    assert.equal(suspendCalls, 1, '弹层跨入左侧原生画布时应挂起原生画布防止裁切');
    assert.equal(freezeImg.hidden, false, '挂起期间应展示冻帧底图');
    assert.equal(freezeImg.style.left, '12px');
    assert.equal(freezeImg.style.width, '780px');

    env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    await tick(10);
    assert.equal(root.querySelector('[data-page-popover]'), null, '按 Esc 应关闭全部页面弹层');
    assert.equal(restoreCalls, 1, '关闭弹层后应恢复原生画布');
    assert.equal(freezeImg.hidden, true, '恢复原生画布后应隐藏冻帧底图');

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});
