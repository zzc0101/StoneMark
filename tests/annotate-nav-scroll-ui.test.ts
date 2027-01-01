import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

function toKebab(key: string) {
  return key.replace(/[A-Z]/gu, (ch) => `-${ch.toLowerCase()}`);
}

class MiniNode {
  parentNode: MiniEl | null = null;
  childNodes: MiniNode[] = [];
  _text = '';
  get textContent(): string {
    return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text;
  }
  set textContent(v: string) {
    this.childNodes = [];
    this._text = String(v ?? '');
  }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.childNodes.indexOf(this);
    if (i >= 0) this.parentNode.childNodes.splice(i, 1);
    this.parentNode = null;
  }
}

class MiniText extends MiniNode {
  constructor(text: string) {
    super();
    this._text = text;
  }
}

class MiniClassList {
  private set = new Set<string>();
  constructor(private host: MiniEl) {}
  sync(value: string) {
    this.set = new Set(String(value || '').split(/\s+/u).filter(Boolean));
  }
  toString() {
    return [...this.set].join(' ');
  }
  add(...tokens: string[]) {
    for (const token of tokens) if (token) this.set.add(token);
    this.host._className = this.toString();
  }
  remove(...tokens: string[]) {
    for (const token of tokens) this.set.delete(token);
    this.host._className = this.toString();
  }
  toggle(token: string, force?: boolean) {
    const on = force === undefined ? !this.set.has(token) : Boolean(force);
    if (on) this.set.add(token);
    else this.set.delete(token);
    this.host._className = this.toString();
    return on;
  }
  contains(token: string) {
    return this.set.has(token);
  }
}

class MiniEl extends MiniNode {
  tagName: string;
  id = '';
  name = '';
  type = '';
  value = '';
  src = '';
  alt = '';
  placeholder = '';
  disabled = false;
  required = false;
  selected = false;
  hidden = false;
  open = false;
  draggable = false;
  rows = 0;
  width = 0;
  height = 0;
  clientWidth = 0;
  clientHeight = 0;
  scrollWidth = 0;
  scrollLeft = 0;
  _className = '';
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  classList: MiniClassList;
  dataset: Record<string, string>;
  listeners = new Map<string, Array<(event: any) => void>>();
  customRect: { left: number; top: number; width: number; height: number } | null = null;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.classList = new MiniClassList(this);
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, prop: string) => this.attrs.get(`data-${toKebab(prop)}`),
      set: (_t, prop: string, val: string) => {
        this.attrs.set(`data-${toKebab(prop)}`, String(val));
        return true;
      },
      deleteProperty: (_t, prop: string) => {
        this.attrs.delete(`data-${toKebab(prop)}`);
        return true;
      },
    });
  }

  get className() {
    return this._className;
  }
  set className(v: string) {
    this._className = String(v || '');
    this.classList.sync(this._className);
  }
  get children(): MiniEl[] {
    return this.childNodes.filter((n): n is MiniEl => n instanceof MiniEl);
  }
  get isConnected(): boolean {
    return Boolean(this.parentNode);
  }

  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
    if (name === 'name') this.name = str;
    if (name === 'open') this.open = true;
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this._className || null;
    if (name === 'name') return this.name || null;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === 'open') this.open = false;
  }

  append(...nodes: Array<MiniNode | string | null | undefined>) {
    for (const item of nodes) {
      if (item == null) continue;
      const node = typeof item === 'string' ? new MiniText(item) : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }

  prepend(...nodes: Array<MiniNode | string | null | undefined>) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const item = nodes[i];
      if (item == null) continue;
      const node = typeof item === 'string' ? new MiniText(item) : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.unshift(node);
    }
  }

  replaceChildren(...nodes: Array<MiniNode | string | null | undefined>) {
    for (const c of [...this.childNodes]) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }

  contains(target: unknown): boolean {
    if (!target) return false;
    if (target === this) return true;
    for (const c of this.childNodes) {
      if (c === target) return true;
      if (c instanceof MiniEl && c.contains(target)) return true;
    }
    return false;
  }

  addEventListener(type: string, fn: (event: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (event: any) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }

  dispatchEvent(raw: Record<string, any>) {
    let propagationStopped = false;
    const event: Record<string, any> = {
      type: raw.type,
      target: raw.target ?? this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() { propagationStopped = true; },
      ...raw,
    };
    let cursor: MiniEl | null = this;
    while (cursor) {
      event.currentTarget = cursor;
      for (const fn of [...(cursor.listeners.get(event.type) || [])]) {
        fn(event);
      }
      if (propagationStopped || !raw.bubbles) break;
      cursor = cursor.parentNode;
    }
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', bubbles: true });
  }

  focus() {}
  scrollIntoView() {}
  setPointerCapture() {}

  getContext() {
    return {
      clearRect() {},
      drawImage() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      fillRect() {},
      strokeRect() {},
      ellipse() {},
      closePath() {},
      save() {},
      restore() {},
      measureText: (t: string) => ({ width: String(t).length * 10 }),
      fillText() {},
    };
  }

  toDataURL() {
    return 'data:image/png;base64,MERGED';
  }

  getBoundingClientRect() {
    if (this.customRect) return { ...this.customRect };
    const w = Number.parseFloat(this.style.width) || 1000;
    const h = Number.parseFloat(this.style.height) || 600;
    const transform = this.style.transform || '';
    const trMatch = transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/u);
    const scMatch = transform.match(/scale\(([-\d.]+)\)/u);
    const tx = trMatch ? Number(trMatch[1]) : 0;
    const ty = trMatch ? Number(trMatch[2]) : 0;
    const s = scMatch ? Number(scMatch[1]) : 1;
    const centerX = 500 + tx;
    const centerY = 300 + ty;
    const sw = w * s;
    const sh = h * s;
    return {
      left: centerX - sw / 2,
      top: centerY - sh / 2,
      width: sw,
      height: sh,
    };
  }

  matches(selector: string): boolean {
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
    return parts.some((part) => this.matchesSingle(part));
  }

  private matchesSingle(selector: string): boolean {
    let rest = selector.trim();
    const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/u);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[1].length);
    }
    const classes = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/gu)].map((m) => m[1]);
    for (const c of classes) if (!this.classList.contains(c)) return false;
    const attrs = [...rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/gu)];
    for (const [, attr, val] of attrs) {
      const actual = this.getAttribute(attr);
      if (val === undefined) {
        if (actual === null) return false;
      } else if (actual !== val) {
        return false;
      }
    }
    return true;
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
    const tokens = selector.trim().split(/\s+/u).filter(Boolean);
    const matchesChain = (el: MiniEl) => {
      if (!el.matches(tokens[tokens.length - 1])) return false;
      if (tokens.length === 1) return true;
      let idx = tokens.length - 2;
      let p = el.parentNode;
      while (p && idx >= 0) {
        if (p.matches(tokens[idx])) idx--;
        p = p.parentNode;
      }
      return idx < 0;
    };
    const walk = (node: MiniEl) => {
      for (const child of node.children) {
        if (matchesChain(child)) out.push(child);
        walk(child);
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
  const saved = new Map<string, any>();
  const setGlobal = (k: string, v: any) => {
    saved.set(k, (globalThis as any)[k]);
    (globalThis as any)[k] = v;
  };
  const docListeners = new Map<string, Array<(e: any) => void>>();
  const winListeners = new Map<string, Array<(e: any) => void>>();
  const body = new MiniEl('body');
  const ui = new MiniEl('div');
  ui.className = 'c-ui';
  const root = new MiniEl('section');
  ui.append(root);
  body.append(ui);
  const locationObj = { hash: '#/workbench/annotate', search: '', pathname: '/' };

  const doc: any = {
    body,
    documentElement: { lang: 'zh-CN', dataset: {} },
    activeElement: null,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    createTextNode: (t: string) => new MiniText(t),
    querySelector: (sel: string) => (sel === '.c-ui' ? ui : body.querySelector(sel)),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: (e: any) => void) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (e: any) => void) => {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchKey(type: 'keydown' | 'keyup', init: Record<string, any>) {
      let stopped = false;
      const evt = {
        type,
        key: '',
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: doc,
        preventDefault() {},
        stopPropagation() { stopped = true; },
        ...init,
      };
      for (const fn of [...(docListeners.get(type) || [])]) {
        fn(evt);
        if (stopped) break;
      }
      return evt;
    },
  };

  const win: any = {
    document: doc,
    location: locationObj,
    addEventListener: (type: string, fn: (e: any) => void) => {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (e: any) => void) => {
      const list = winListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent: (evt: any) => {
      for (const fn of [...(winListeners.get(evt?.type) || [])]) fn(evt);
      return true;
    },
  };

  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('location', locationObj);
  const updateHash = (url: unknown) => {
    if (typeof url === 'string') {
      const idx = url.indexOf('#');
      if (idx >= 0) locationObj.hash = url.slice(idx);
    }
  };
  setGlobal('history', { pushState: (_s: unknown, _t: unknown, url?: unknown) => updateHash(url), replaceState: (_s: unknown, _t: unknown, url?: unknown) => updateHash(url) });
  setGlobal('Node', MiniNode);
  setGlobal('Element', MiniEl);
  setGlobal('HTMLElement', MiniEl);
  setGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 1; });
  setGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });

  return {
    doc,
    win,
    ui,
    root,
    locationObj,
    restore() {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

const tick = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('样式回归守卫：移除 .c-wb-crumb-sep 与旧版 .c-annotate-page-select、补齐 .c-annotate-view 相对定位与非拉伸适配', () => {
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  assert.doesNotMatch(workbenchCss, /\.c-wb-crumb-sep/u, 'workbench.css 不应保留 .c-wb-crumb-sep');
  assert.doesNotMatch(workbenchCss, /\.c-annotate-page-select/u, 'workbench.css 不应保留旧版 .c-annotate-page-select');
  assert.match(workbenchCss, /\.c-ui \.c-annotate-view\{position:relative;/u, '.c-annotate-view 必须设置 position:relative 承载页面弹层');
  assert.doesNotMatch(workbenchCss, /\.c-ui \.c-annotate-shot\{[^}]*aspect-ratio:16\/10/u, '.c-annotate-shot 不得再硬编码 aspect-ratio:16/10 导致截图变形');
  assert.match(workbenchCss, /\.c-ui \.c-annotate-shot:not\(\.c-has-capture\)\{[^}]*width:100%;height:100%/u, '空 .c-annotate-shot（无 c-has-capture）必须设置 width:100%;height:100% 防止坍缩成 0x0');
  assert.match(workbenchCss, /\.c-ui \.c-annotate-image\{[^}]*object-fit:contain/u, '.c-annotate-image 应改为 object-fit:contain 避免拉伸');
  assert.match(workbenchCss, /\.c-ui \.c-annotate-shot-stage\.c-is-adjusting\{/u, '应提供实时调整态布局样式');
  assert.match(workbenchCss, /\.c-ui \.c-annotate-adjust-bar\{/u, '应提供顶部轻浮调整确认条样式');
});

test('纯算法验证：等比适配 computeShotFitSize、围绕指针缩放 computeZoomPanAroundPoint、跨滚动 Pin 视口投影 computePinViewportPosition', async () => {
  const env = installMiniDom();
  try {
    const mod = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;

    // 1. 手机竖屏 390×844 与 16:9 宽屏 1920×1080 等比适配不拉伸
    const mobileFit = mod.computeShotFitSize(1000, 700, 390, 844, 32);
    assert.ok(mobileFit);
    assert.ok(Math.abs(mobileFit.width / mobileFit.height - 390 / 844) < 0.01, '手机截图应保持原始宽高比不拉伸');
    assert.ok(mobileFit.height <= 668 && mobileFit.width <= 968);

    const wideFit = mod.computeShotFitSize(1000, 700, 1920, 1080, 32);
    assert.ok(wideFit);
    assert.ok(Math.abs(wideFit.width / wideFit.height - 16 / 9) < 0.01, '16:9 截图应保持 16:9 不被压成 16:10');

    // 2. 围绕鼠标指针 (clientX=700, clientY=400) 从 1x 缩放到 2x，指针下画布点屏幕坐标不变
    const rect = { left: 100, top: 100, width: 800, height: 500 }; // center (500, 350)
    const zoomed = mod.computeZoomPanAroundPoint({ zoom: 1, panX: 0, panY: 0, nextZoom: 2, clientX: 700, clientY: 400, rect });
    assert.equal(zoomed.zoom, 2);
    assert.equal(zoomed.panX, -200, '指针在中心右侧 +200px，2x 放大后中心需左移 -200px 保持指针下内容不漂移');
    assert.equal(zoomed.panY, -50);

    // 超出边界钳制在 [0.5, 3]
    assert.equal(mod.computeZoomPanAroundPoint({ zoom: 1, panX: 0, panY: 0, nextZoom: 10 }).zoom, 3);
    assert.equal(mod.computeZoomPanAroundPoint({ zoom: 1, panX: 0, panY: 0, nextZoom: 0.1 }).zoom, 0.5);

    // 3. 跨滚动位置 Pin 视口投影与越界隐藏
    const docRectTop = { x: 120, y: 180, width: 200, height: 60 };
    const visibleAtTop = mod.computePinViewportPosition(docRectTop, { x: 0, y: 0 }, { width: 1440, height: 900 });
    assert.ok(visibleAtTop, 'scrollY=0 时顶部目标应可见');
    assert.ok(Math.abs(visibleAtTop.rect.y - 180 / 900) < 0.001);

    const hiddenAtBottom = mod.computePinViewportPosition(docRectTop, { x: 0, y: 1200 }, { width: 1440, height: 900 });
    assert.equal(hiddenAtBottom, null, '滚动到 scrollY=1200 后，顶部位置 A 的图钉应返回 null 隐藏不错位');

    const docRectBottom = { x: 200, y: 1400, width: 300, height: 80 };
    const visibleAtBottom = mod.computePinViewportPosition(docRectBottom, { x: 0, y: 1200 }, { width: 1440, height: 900 });
    assert.ok(visibleAtBottom, '滚动到 scrollY=1200 时，位于 Y=1400 的问题应准确投影到当前视口 200/900 处');
    assert.ok(Math.abs(visibleAtBottom.rect.y - 200 / 900) < 0.001);
  } finally {
    env.restore();
  }
});

test('标注模式与查看模式共享顶栏导航：无多余斜杠、共享动态 LRU 页签、可搜索弹层、Esc 优先关闭与安全退出', async () => {
  const env = installMiniDom();
  try {
    const navMod = await import(pathToFileURL(path.resolve('src/desktop/ui/workbench-nav.js')).href) as any;
    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;
    const wsId = `ws-shared-nav-${Date.now()}`;
    const pages = [
      { pageId: 'p1', moduleId: 'm1', name: '登录页', path: 'login.html', status: 'present' },
      { pageId: 'p2', moduleId: 'm1', name: '平台数据概览', path: 'overview.html', status: 'present' },
      { pageId: 'p3', moduleId: 'm2', name: '模型中心', path: 'models.html', status: 'present' },
      { pageId: 'p4', moduleId: 'm2', name: '知识库管理', path: 'kb.html', status: 'present' },
      { pageId: 'p5', moduleId: 'm2', name: '记忆管理', path: 'memory.html', status: 'present' },
      { pageId: 'p6', moduleId: 'm2', name: '链路追踪', path: 'trace.html', status: 'present' },
    ];
    // 模拟在查看模式已经访问过 p1 -> p2
    navMod.syncWorkspaceOpenTabs(wsId, pages, 'p1');
    navMod.syncWorkspaceOpenTabs(wsId, pages, 'p2');

    let currentPageId = 'p2';
    const ops: string[] = [];
    const openedPages: string[] = [];
    let captureSeq = 0;

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: wsId,
        context: { kind: 'workspace', workspaceId: wsId },
        index: {
          project: {
            name: 'AgentStudio 平台 UI 重构原型',
            entryPageId: 'p1',
            modules: [{ id: 'm1', name: '基础模块' }, { id: 'm2', name: '能力模块' }],
          },
          pages,
        },
        preview: { workspaceId: wsId, revisionId: 'R3', pageId: currentPageId, pagePath: pages.find((p) => p.pageId === currentPageId)?.path },
        history: { latestRevisionId: 'R3', baseline: { revisionId: 'R1' }, revisions: [{ revisionId: 'R3' }] },
      }),
      bindCanvas: async (slot: unknown) => { ops.push(slot ? 'bind:slot' : 'bind:null'); },
      flushCanvasBounds: async () => {},
    };
    env.win.stonemarkReviewCanvas = {
      suspend: async () => { ops.push('canvas:suspend'); },
      restore: async () => { ops.push('canvas:restore'); },
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      beginReview: async () => {
        captureSeq += 1;
        return {
          editorId: `ed-${captureSeq}`,
          image: { width: 1440, height: 900, dataUrl: `data:image/png;base64,CAP_${currentPageId}_${captureSeq}` },
          candidates: [{ id: 'c1', kind: 'element', label: '提交按钮', rect: { x: 0.2, y: 0.3, width: 0.15, height: 0.08 } }],
          captureEvidence: { revisionId: 'R3', scenarioId: null, viewport: { width: 1440, height: 900 }, scroll: { x: 0, y: 0 } },
        };
      },
      endReview: async (id: string) => { ops.push(`end:${id}`); return true; },
      openPage: async (_w: string, _r: string, _s: any, pageId: string) => {
        openedPages.push(pageId);
        currentPageId = pageId;
      },
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    };

    const cleanups: Array<() => void> = [];
    let active = true;
    await mountAnnotate(env.root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    // 1. 顶栏面包屑无多余 `/` 且展示项目名与返回按钮
    const crumb = env.root.querySelector('.c-wb-breadcrumb')!;
    assert.ok(crumb, '标注模式顶栏应包含 .c-wb-breadcrumb');
    assert.equal(crumb.querySelector('.c-wb-crumb-sep'), null, '面包屑不应包含多余的 `/` 节点');
    assert.equal(crumb.textContent.trim(), 'AgentStudio 平台 UI 重构原型');

    // 2. 延续查看模式已打开的动态页签，且移除旧版原生 <select>
    assert.deepEqual(
      env.root.querySelectorAll('.c-tabstrip .c-wb-tab-label').map((el) => el.textContent),
      ['登录页', '平台数据概览'],
      '标注模式应无缝延续查看模式已停靠的动态页签',
    );
    assert.equal(env.root.querySelector('select.c-annotate-page-select'), null, '应彻底移除旧版原生下拉框');

    // 3. 打开可搜索「全部页面」弹层，按 Esc 优先关闭弹层而不退出标注
    const trigger = env.root.querySelector('[data-wb-page-trigger]')!;
    assert.match(trigger.textContent, /全部页面 \(6\)/u);
    trigger.click();
    assert.ok(env.root.querySelector('[data-page-popover]'), '点击全部页面应打开 .c-page-popover 弹层');
    env.doc.dispatchKey('keydown', { key: 'Escape' });
    assert.equal(env.root.querySelector('[data-page-popover]'), null, 'Esc 应优先关闭页面弹层');
    assert.equal(env.locationObj.hash, '#/workbench/annotate', '关闭弹层不应离开标注页');

    // 4. 通过弹层搜索并切换到 p6（链路追踪），再通过上一页箭头切到 p5
    trigger.click();
    const searchInput = env.root.querySelector('[data-page-search]')!;
    searchInput.value = 'trace';
    searchInput.dispatchEvent({ type: 'input' });
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    await tick(10);
    assert.deepEqual(openedPages, ['p6']);
    assert.ok(env.root.querySelector('[data-page-tab="p6"]')!.classList.contains('c-on'));

    env.root.querySelector('[data-wb-page-prev]')!.click();
    await tick(10);
    assert.deepEqual(openedPages, ['p6', 'p5']);
    assert.ok(env.root.querySelector('[data-page-tab="p5"]')!.classList.contains('c-on'));

    // 5. 右侧保留只读上下文、面板收起与原样浏览/标注模式图标
    assert.ok(env.root.querySelector('.c-annotate-context'));
    assert.ok(env.root.querySelector('[data-panel-toggle]'));
    assert.equal(env.root.querySelector('[data-mode-browse] svg')?.getAttribute('data-icon'), 'eye');
    assert.equal(env.root.querySelector('[data-mode-annotate] svg')?.getAttribute('data-icon'), 'annotate');

    // 6. 全视图零原生 title 属性
    assert.deepEqual(env.root.querySelectorAll('[title]'), []);

    // 7. 点击面包屑返回按钮走 exitAnnotate('/projects') 安全退出
    const beforeExit = ops.length;
    env.root.querySelector('[data-wb-back-projects]')!.click();
    await tick(10);
    const exitOps = ops.slice(beforeExit);
    assert.ok(exitOps.includes('bind:null') && exitOps.includes('canvas:restore'));
    assert.ok(exitOps.indexOf('bind:null') < exitOps.indexOf('canvas:restore'), '退出标注应先解绑画布再恢复 suspend');
    assert.equal(env.locationObj.hash, '#/projects');

    active = false;
    for (const fn of cleanups) fn();
    await tick();
  } finally {
    env.restore();
  }
});

test('标注模式双态实时调整页面 + 抓手缩放微调 + 坐标反算 + 跨滚动位置 Pin 过滤与定位', async () => {
  const env = installMiniDom();
  try {
    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;
    const wsId = `ws-scroll-3c-${Date.now()}`;
    let currentScroll = { x: 0, y: 0 };
    let captureSeq = 0;
    const ops: string[] = [];
    const locateCalls: string[] = [];

    const drafts = [
      {
        reviewId: 'rv-top',
        status: 'draft',
        draft: {
          version: 1,
          fields: { expected: '顶部导航对齐' },
          evidence: {
            pageId: 'p1',
            path: 'long.html',
            viewport: { width: 1440, height: 900 },
            scroll: { x: 0, y: 0 },
            target: { kind: 'element', stonemarkId: 'sm-top', name: '顶部按钮', rect: { x: 144, y: 180, width: 288, height: 90 } },
          },
        },
      },
      {
        reviewId: 'rv-bottom',
        status: 'draft',
        draft: {
          version: 1,
          fields: { expected: '底部表格分页间距' },
          evidence: {
            pageId: 'p1',
            path: 'long.html',
            viewport: { width: 1440, height: 900 },
            scroll: { x: 0, y: 1200 },
            target: { kind: 'region', rect: { x: 288, y: 1470, width: 360, height: 180 } },
          },
        },
      },
    ];

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: wsId,
        context: { kind: 'workspace', workspaceId: wsId },
        index: {
          project: { name: '长页原型', entryPageId: 'p1' },
          pages: [{ pageId: 'p1', name: '长页列表', path: 'long.html', status: 'present' }],
        },
        preview: { workspaceId: wsId, revisionId: 'R1', pageId: 'p1', pagePath: 'long.html' },
        history: { latestRevisionId: 'R1', revisions: [{ revisionId: 'R1' }] },
      }),
      bindCanvas: async (slot: unknown) => { ops.push(slot ? 'bind:slot' : 'bind:null'); },
      flushCanvasBounds: async () => { ops.push('flushBounds'); },
    };
    env.win.stonemarkReviewCanvas = {
      suspend: async () => { ops.push('canvas:suspend'); },
      restore: async () => { ops.push('canvas:restore'); },
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      beginReview: async () => {
        captureSeq += 1;
        const atTop = currentScroll.y < 500;
        return {
          editorId: `ed-scroll-${captureSeq}`,
          image: { width: 1920, height: 1080, dataUrl: `data:image/png;base64,SCROLL_${currentScroll.y}_${captureSeq}` },
          candidates: atTop
            ? [{ id: 'cand-top', kind: 'element', stonemarkId: 'sm-top', label: '顶部按钮', rect: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 } }]
            : [{ id: 'cand-bot', kind: 'element', stonemarkId: 'sm-bot', label: '底部卡片', rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } }],
          captureEvidence: {
            revisionId: 'R1',
            scenarioId: null,
            path: 'long.html',
            viewport: { width: 1440, height: 900 },
            scroll: { ...currentScroll },
          },
        };
      },
      endReview: async (id: string) => { ops.push(`end:${id}`); return true; },
      listFeedbackIssues: async () => ({ items: drafts, nextOffset: null }),
      locateReviewDraft: async (rid: string) => {
        locateCalls.push(rid);
        if (rid === 'rv-top') {
          currentScroll = { x: 0, y: 0 };
          return { status: 'matched' };
        }
        return { status: 'unsupported' };
      },
    };

    const cleanups: Array<() => void> = [];
    let active = true;
    await mountAnnotate(env.root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(10);

    // 1. 工具栏视图组只保留 4 个纯图标按钮（移除多余 scroll-page）、均带 data-tooltip、零原生 title
    assert.equal(env.root.querySelector('[data-adjust-page]'), null, '应移除多余的 scroll-page（[data-adjust-page]）按钮');
    assert.equal(env.root.querySelectorAll('.c-annotate-view-group button').length, 4, '视图组应只保留 4 个纯图标按钮');
    for (const [sel, iconName] of [
      ['[data-canvas-hand]', 'hand'],
      ['[data-canvas-zoom-out]', 'zoom-out'],
      ['[data-canvas-zoom-in]', 'zoom-in'],
      ['[data-canvas-zoom-reset]', 'fit'],
    ]) {
      const btn = env.root.querySelector(sel)!;
      assert.ok(btn, `工具栏应存在 ${sel}`);
      assert.equal(btn.textContent.trim(), '', `${sel} 必须为纯图标，不含文字`);
      assert.equal(btn.querySelector('svg')?.getAttribute('data-icon'), iconName);
      assert.ok(btn.getAttribute('data-tooltip'), `${sel} 必须提供 data-tooltip`);
      assert.equal(btn.getAttribute('title'), null, `${sel} 禁止原生 title`);
    }

    // 2. 初始在 scrollY=0 时：只显示位置 A (rv-top) 的 Pin，位置 B (rv-bottom) 隐藏不错位
    assert.ok(env.root.querySelector('[data-pin-review-id="rv-top"]'), '顶部视口应显示顶部问题 Pin');
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-bottom"]'), null, '底部视口的问题在顶部不应错位显示');

    // 3. 冻结画布缩放 + 抓手平移 + 缩放后指针坐标精确反算拾取元素
    const shot = env.root.querySelector('.c-annotate-shot')!;
    const stage = env.root.querySelector('.c-annotate-shot-stage')!;
    assert.equal(shot.style.aspectRatio, '1920 / 1080', '截图容器应按真实图像宽高比适配，而非固定 16/10');

    // 放大到 150%（点两次 zoom-in）
    env.root.querySelector('[data-canvas-zoom-in]')!.click();
    env.root.querySelector('[data-canvas-zoom-in]')!.click();
    assert.equal(shot.dataset.canvasZoom, '1.5');
    assert.match(shot.style.transform, /scale\(1\.5\)/u);

    // 切换抓手并拖拽平移 (+60, +40)
    env.root.querySelector('[data-canvas-hand]')!.click();
    assert.ok(stage.classList.contains('c-hand-mode'));
    stage.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    stage.dispatchEvent({ type: 'pointermove', clientX: 260, clientY: 240, pointerId: 1 });
    stage.dispatchEvent({ type: 'pointerup', clientX: 260, clientY: 240, pointerId: 1 });
    assert.match(shot.style.transform, /translate\(60px, 40px\) scale\(1\.5\)/u);

    // 退出抓手后在变换后的实际屏幕位置点击顶部候选按钮（归一化中心 0.2, 0.25）
    env.root.querySelector('[data-canvas-hand]')!.click();
    const transformedRect = shot.getBoundingClientRect();
    shot.dispatchEvent({
      type: 'click',
      clientX: transformedRect.left + transformedRect.width * 0.2,
      clientY: transformedRect.top + transformedRect.height * 0.25,
    });
    assert.equal(env.root.querySelector('.c-annotate-target-pill')!.textContent, '顶部按钮', '缩放平移后点击候选元素坐标反算必须像素级准确');

    // 按 0 键重置画布缩放与平移
    env.doc.dispatchKey('keydown', { key: '0' });
    assert.equal(shot.dataset.canvasZoom, '1');
    assert.equal(shot.style.transform, '');

    // 4. 通过单一抓手进入实时抓手浏览态：填写表单说明验证不丢失 -> 进入调整态恢复实时 WebContentsView -> 滚到 scrollY=1200 -> 完成冻结
    const expectedInput = env.root.querySelector('[name="expected"]')!;
    expectedInput.value = '保留未保存表单说明';
    expectedInput.dispatchEvent({ type: 'input' });

    const beforeAdjust = ops.length;
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    const adjustOps = ops.slice(beforeAdjust);
    assert.ok(adjustOps.includes('end:ed-scroll-1'), '切入抓手浏览态应结束旧冻结会话');
    assert.ok(adjustOps.includes('canvas:restore'), '切入抓手浏览态应恢复实时 WebContentsView');
    assert.ok(adjustOps.includes('bind:slot'), '切入抓手浏览态应绑定画布区域给实时视图');
    assert.ok(stage.classList.contains('c-is-adjusting'), '舞台应进入 .c-is-adjusting 态');
    assert.equal(shot.classList.contains('c-has-capture'), false, '进入实时抓手浏览态后 shot 不应带 c-has-capture');
    assert.ok(env.root.querySelector('[data-adjust-page-bar]'), '顶部应呈现独立防遮挡确认轻浮条');
    assert.equal(env.root.querySelector('[data-canvas-hand]')!.getAttribute('aria-pressed'), 'true');

    // 模拟用户在实时页面滚到底部 Y=1200，然后按 Enter 结束调整重新冻结
    currentScroll = { x: 0, y: 1200 };
    env.doc.dispatchKey('keydown', { key: 'Enter' });
    await tick(12);
    assert.equal(stage.classList.contains('c-is-adjusting'), false, '完成调整后应退出调整态');
    assert.equal(shot.classList.contains('c-has-capture'), true, '冻结完成后 shot 应带 c-has-capture');
    assert.equal(env.root.querySelector('[data-adjust-page-bar]'), null);
    assert.ok(env.root.querySelector('.c-annotate-image')!.src.includes('SCROLL_1200_2'), '完成后应重新捕获新滚动位置画面');
    assert.equal(env.root.querySelector('[name="expected"]')!.value, '保留未保存表单说明', '调整页面后原有表单说明不应丢失');

    // 5. 跨滚动位置 Pin 验证：滚到 scrollY=1200 后，位置 A 的 Pin 消失，位置 B 的 Pin 精准出现
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-top"]'), null, '滚到底部后，顶部位置 A 的 Pin 必须隐藏');
    assert.ok(env.root.querySelector('[data-pin-review-id="rv-bottom"]'), '滚到底部后，底部位置 B 的 Pin 必须显示');

    // 6. 点击右侧列表中的 rv-top（同页跨滚动区域且带 DOM locator）应自动调用 locateReviewDraft 滚回顶部并重捕显示 rv-top Pin
    env.root.querySelector('[data-locate-issue="rv-top"]')!.click();
    await tick(12);
    assert.deepEqual(locateCalls, ['rv-top']);
    assert.ok(env.root.querySelector('[data-pin-review-id="rv-top"]'), '自动滚动定位并重捕后应显示 rv-top 图钉');

    // 全程零原生 title
    assert.deepEqual(env.root.querySelectorAll('[title]'), []);

    active = false;
    for (const fn of cleanups) fn();
    await tick();
  } finally {
    env.restore();
  }
});

test('合并单抓手模式：100% 点 ✋ 进入实时抓手浏览、快捷键 H 切换、点击任意标注工具零闪烁原地冻结并激活、放大态平移画布', async () => {
  const env = installMiniDom();
  try {
    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;
    const wsId = `ws-hand-scroll-${Date.now()}`;
    let captureSeq = 0;
    const adjustCalls: Array<{ active: boolean; dragScroll: boolean }> = [];
    const listenerHolder: { fn: ((payload: { code: string }) => void) | null } = { fn: null };
    let unsubCalled = false;

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: wsId,
        context: { kind: 'workspace', workspaceId: wsId },
        index: {
          project: { name: '抓手浏览测试原型', entryPageId: 'p1' },
          pages: [{ pageId: 'p1', name: '长表格页', path: 'table.html', status: 'present' }],
        },
        preview: { workspaceId: wsId, revisionId: 'R1', pageId: 'p1', pagePath: 'table.html' },
        history: { latestRevisionId: 'R1', revisions: [{ revisionId: 'R1' }] },
      }),
      bindCanvas: async () => {},
      flushCanvasBounds: async () => {},
      setAnnotateAdjustMode: async (opts: { active: boolean; dragScroll: boolean }) => {
        adjustCalls.push({ active: Boolean(opts.active), dragScroll: Boolean(opts.dragScroll) });
      },
      onAnnotateAdjustKey: (handler: (payload: { code: string }) => void) => {
        listenerHolder.fn = handler;
        return () => { unsubCalled = true; listenerHolder.fn = null; };
      },
    };
    env.win.stonemarkReviewCanvas = {
      suspend: async () => {},
      restore: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      beginReview: async () => {
        captureSeq += 1;
        return {
          editorId: `ed-hs-${captureSeq}`,
          image: { width: 1440, height: 900, dataUrl: `data:image/png;base64,HS_${captureSeq}` },
          candidates: [{ id: 'c1', kind: 'element', label: '表格行', rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.1 } }],
          captureEvidence: { revisionId: 'R1', scenarioId: null, path: 'table.html', viewport: { width: 1440, height: 900 }, scroll: { x: 0, y: 0 } },
        };
      },
      endReview: async () => true,
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    };

    const cleanups: Array<() => void> = [];
    let active = true;
    await mountAnnotate(env.root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(10);

    // 1. 视图组仅保留 4 个纯图标按钮，无 scroll-page；100% 视图下 ✋ tooltip 应为「抓手浏览（拖拽滚动或单击页面）」
    assert.equal(env.root.querySelector('[data-adjust-page]'), null);
    assert.equal(env.root.querySelectorAll('.c-annotate-view-group button').length, 4);
    const handBtn = () => env.root.querySelector('[data-canvas-hand]')!;
    assert.equal(handBtn().getAttribute('data-tooltip'), '抓手浏览（拖拽滚动或单击页面）');
    assert.equal(handBtn().textContent.trim(), '');

    // 先切换到画笔工具，验证从抓手浏览直接按 Enter 退出时能还原画笔
    env.root.querySelector('[data-tool="pen"]')!.click();
    assert.ok(env.root.querySelector('[data-tool="pen"]')!.classList.contains('c-on'));

    // 2. 100% 视图点击 ✋ 进入实时抓手浏览态并下发 { active: true, dragScroll: true }
    handBtn().click();
    await tick(8);
    assert.deepEqual(adjustCalls.at(-1), { active: true, dragScroll: true });
    assert.equal(handBtn().getAttribute('aria-pressed'), 'true');
    assert.equal(
      env.root.querySelector('[data-adjust-page-bar] .c-annotate-adjust-text')!.textContent,
      '抓手浏览中 · 可拖拽或滚轮滚动、单击打开弹窗/Tab，点击任意标注工具或按 Enter / Esc 冻结',
    );

    // 3. 在抓手浏览态期间，目标拾取按钮与矢量工具按钮必须全部保持可点击状态
    for (const sel of [
      '[data-target-kind="element"]',
      '[data-target-kind="text"]',
      '[data-target-kind="region"]',
      '[data-target-kind="page"]',
      '[data-tool="select"]',
      '[data-tool="region"]',
      '[data-tool="ellipse"]',
      '[data-tool="arrow"]',
      '[data-tool="highlight"]',
      '[data-tool="text"]',
      '[data-tool="redact"]',
      '[data-tool="pen"]',
    ]) {
      const btn = env.root.querySelector(sel)!;
      assert.ok(btn, `应存在工具按钮 ${sel}`);
      assert.equal(btn.disabled, false, `抓手浏览态下 ${sel} 必须保持可点击以便无缝冻结切回标注`);
    }

    // 4. 原型页面透传 Enter 快捷键（onAnnotateAdjustKey）自动冻结并还原之前使用的画笔工具
    const captureBeforeEnter = captureSeq;
    assert.ok(listenerHolder.fn, '必须订阅 onAnnotateAdjustKey');
    listenerHolder.fn({ code: 'Enter' });
    await tick(10);
    assert.equal(captureSeq, captureBeforeEnter + 1, '收到 Enter 透传应重新冻结捕获');
    assert.deepEqual(adjustCalls.at(-1), { active: false, dragScroll: false });
    assert.ok(env.root.querySelector('[data-tool="pen"]')!.classList.contains('c-on'), '直接退出抓手浏览态应还原进入前的画笔工具');

    // 5. 快捷键 H 进入抓手浏览态，再直接点击矩形框选工具 [data-tool="region"] 无缝冻结并激活矩形工具
    env.doc.dispatchKey('keydown', { key: 'h' });
    await tick(8);
    assert.deepEqual(adjustCalls.at(-1), { active: true, dragScroll: true });
    env.root.querySelector('[data-tool="region"]')!.click();
    await tick(10);
    assert.deepEqual(adjustCalls.at(-1), { active: false, dragScroll: false });
    assert.ok(env.root.querySelector('[data-tool="region"]')!.classList.contains('c-on'), '点击矩形工具应自动冻结并激活矩形工具');

    // 6. 再次点 ✋ 进入抓手浏览，直接点击拾取模式「拾取文字」[data-target-kind="text"] 无缝冻结并激活文字拾取
    handBtn().click();
    await tick(8);
    env.root.querySelector('[data-target-kind="text"]')!.click();
    await tick(10);
    assert.deepEqual(adjustCalls.at(-1), { active: false, dragScroll: false });
    assert.ok(env.root.querySelector('[data-target-kind="text"]')!.classList.contains('c-on'), '点击拾取文字应自动冻结并激活文字拾取模式');

    // 7. 再次点 ✋ 进入抓手浏览，再点 ✋ 原地冻结退出
    const captureBeforeToggleOff = captureSeq;
    handBtn().click();
    await tick(8);
    handBtn().click();
    await tick(10);
    assert.equal(captureSeq, captureBeforeToggleOff + 1, '再次点击 ✋ 应冻结退出抓手浏览态');
    assert.equal(env.root.querySelector('[data-adjust-page-bar]'), null);

    // 8. 放大视图（canvasZoom > 1.001）时，✋ tooltip 变为「抓手平移画布」，点击进入冻结画布平移态而不进入实时调整态
    env.root.querySelector('[data-canvas-zoom-in]')!.click();
    assert.equal(handBtn().getAttribute('data-tooltip'), '抓手平移画布');
    const callsBeforeZoomHand = adjustCalls.length;
    handBtn().click();
    await tick(6);
    assert.equal(adjustCalls.length, callsBeforeZoomHand, '放大视图点击 ✋ 不应下发实时调整态 IPC');
    assert.ok(env.root.querySelector('.c-annotate-shot-stage')!.classList.contains('c-hand-mode'));
    assert.equal(env.root.querySelector('[data-adjust-page-bar]'), null);

    // 9. 全程零原生 title，cleanup 释放监听并重置模式
    assert.deepEqual(env.root.querySelectorAll('[title]'), []);
    active = false;
    for (const fn of cleanups) fn();
    await tick();
    assert.equal(unsubCalled, true, 'cleanup 必须取消 onAnnotateAdjustKey 订阅');
    assert.deepEqual(adjustCalls.at(-1), { active: false, dragScroll: false }, 'cleanup 必须归零标注调整态');
  } finally {
    env.restore();
  }
});

test('防坍缩与零闪烁原地冻结回归：finishAdjustPageMode / recapture / triggerDelayedCapture 永不将 shot 坍缩为 0x0，且捕获失败可安全恢复', async () => {
  const env = installMiniDom();
  try {
    const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
    const hasNoCollapseCss = /\.c-ui \.c-annotate-shot:not\(\.c-has-capture\)\{[^}]*width:100%;height:100%/u.test(workbenchCss);
    assert.equal(hasNoCollapseCss, true, 'CSS 必须提供 .c-annotate-shot:not(.c-has-capture){width:100%;height:100%} 兜底');

    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;
    const wsId = `ws-no-collapse-${Date.now()}`;
    let captureSeq = 0;
    let failNextBeginReview = false;
    const adjustCalls: Array<{ active: boolean; dragScroll: boolean }> = [];
    const preCaptureSnapshots: Array<{
      phase: string;
      hasCaptureClass: boolean;
      isAdjustingClass: boolean;
      hasAdjustBar: boolean;
      inlineWidth: string;
      inlineHeight: string;
      computedRect: { width: number; height: number };
    }> = [];
    let boundSlot: MiniEl | null = null;
    let currentPhase = 'initial';

    // 模拟真实浏览器 CSS Grid 排版计算：只有满足 (CSS 防坍缩 && !c-has-capture) 或 (c-is-adjusting) 或 (明确内联宽高) 才具有非零尺寸
    const computeRealisticShotRect = (slot: MiniEl | null) => {
      if (!slot) return { width: 0, height: 0 };
      const stageEl = slot.parentNode;
      const inAdjusting = Boolean(stageEl?.classList.contains('c-is-adjusting'));
      const hasCapture = slot.classList.contains('c-has-capture');
      const inlineW = Number.parseFloat(slot.style.width) || 0;
      const inlineH = Number.parseFloat(slot.style.height) || 0;
      if (inAdjusting) return { width: 1000, height: 560 };
      if (!hasCapture && hasNoCollapseCss) return { width: 1000, height: 600 };
      if (inlineW > 0 && inlineH > 0) return { width: inlineW, height: inlineH };
      return { width: 0, height: 0 };
    };

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: wsId,
        context: { kind: 'workspace', workspaceId: wsId },
        index: {
          project: { name: '防坍缩回归项目', entryPageId: 'p1' },
          pages: [{ pageId: 'p1', name: '首页', path: 'index.html', status: 'present' }],
        },
        preview: { workspaceId: wsId, revisionId: 'R1', pageId: 'p1', pagePath: 'index.html' },
        history: { latestRevisionId: 'R1', revisions: [{ revisionId: 'R1' }] },
      }),
      bindCanvas: async (slot: MiniEl | null) => { boundSlot = slot; },
      flushCanvasBounds: async () => {},
      setAnnotateAdjustMode: async (opts: { active: boolean; dragScroll: boolean }) => {
        adjustCalls.push({ active: Boolean(opts.active), dragScroll: Boolean(opts.dragScroll) });
      },
    };
    env.win.stonemarkReviewCanvas = {
      suspend: async () => {},
      restore: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      verifyCanvasState: async () => {
        const rect = computeRealisticShotRect(boundSlot);
        return {
          viewVisible: rect.width > 0 && rect.height > 0,
          viewRect: { x: 0, y: 0, width: rect.width, height: rect.height },
        };
      },
      beginReview: async () => {
        const shotEl = env.root.querySelector('.c-annotate-shot')!;
        const stageEl = env.root.querySelector('.c-annotate-shot-stage')!;
        preCaptureSnapshots.push({
          phase: currentPhase,
          hasCaptureClass: shotEl.classList.contains('c-has-capture'),
          isAdjustingClass: stageEl.classList.contains('c-is-adjusting'),
          hasAdjustBar: Boolean(env.root.querySelector('[data-adjust-page-bar]')),
          inlineWidth: shotEl.style.width || '',
          inlineHeight: shotEl.style.height || '',
          computedRect: computeRealisticShotRect(shotEl),
        });
        if (failNextBeginReview) {
          failNextBeginReview = false;
          throw new Error('simulated capture failure');
        }
        captureSeq += 1;
        return {
          editorId: `ed-nc-${captureSeq}`,
          image: { width: 1440, height: 900, dataUrl: `data:image/png;base64,NC_${captureSeq}` },
          candidates: [{ id: 'c1', kind: 'element', label: '主按钮', rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.1 } }],
          captureEvidence: { revisionId: 'R1', scenarioId: null, path: 'index.html', viewport: { width: 1440, height: 900 }, scroll: { x: 0, y: 0 } },
        };
      },
      endReview: async () => true,
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    };

    const cleanups: Array<() => void> = [];
    let active = true;
    await mountAnnotate(env.root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(10);

    const shot = env.root.querySelector('.c-annotate-shot')!;
    const stage = env.root.querySelector('.c-annotate-shot-stage')!;
    assert.equal(shot.classList.contains('c-has-capture'), true, '首次捕获完成后 shot 必须挂载 c-has-capture');

    // 1. 点击抓手进入实时浏览 -> 直接点击矩形工具触发 finishAdjustPageMode：
    //    在 beginReview 完成前不得提前撤掉 .c-is-adjusting 与顶部提示条，且 shot 不带 c-has-capture、rect 必须非零！
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    assert.equal(shot.classList.contains('c-has-capture'), false);
    assert.equal(stage.classList.contains('c-is-adjusting'), true);

    currentPhase = 'finishAdjustPageMode';
    env.root.querySelector('[data-tool="region"]')!.click();
    await tick(12);

    const finishSnap = preCaptureSnapshots.find((s) => s.phase === 'finishAdjustPageMode')!;
    assert.ok(finishSnap, 'finishAdjustPageMode 必须成功到达 beginReview（不能因 0x0 被 verifyCanvasState 放弃）');
    assert.equal(finishSnap.isAdjustingClass, true, 'beginReview 完成前不得提前移除 c-is-adjusting');
    assert.equal(finishSnap.hasAdjustBar, true, 'beginReview 完成前不得提前移除 adjustBarEl');
    assert.equal(finishSnap.hasCaptureClass, false, 'beginReview 时 shot 不应带 c-has-capture');
    assert.ok(finishSnap.computedRect.width > 0 && finishSnap.computedRect.height > 0, 'beginReview 时 shot 必须非零不坍缩');

    assert.equal(stage.classList.contains('c-is-adjusting'), false, '新冻结图就绪后应移除 c-is-adjusting');
    assert.equal(env.root.querySelector('[data-adjust-page-bar]'), null, '新冻结图就绪后应移除 adjustBarEl');
    assert.equal(shot.classList.contains('c-has-capture'), true, '新冻结图就绪后应挂载 c-has-capture');
    assert.ok(env.root.querySelector('.c-annotate-image')!.src.includes('NC_2'), '应正常展示新冻结截图');
    assert.ok(env.root.querySelector('[data-tool="region"]')!.classList.contains('c-on'), '并无缝激活矩形工具');

    // 2. recapture 路径：清空 shot 后调用 startCapture 前不带 c-has-capture 且不坍缩
    currentPhase = 'recapture';
    env.root.querySelector('[data-recapture]')!.click();
    await tick(12);
    const recapSnap = preCaptureSnapshots.find((s) => s.phase === 'recapture')!;
    assert.ok(recapSnap, 'recapture 应正常执行 beginReview');
    assert.equal(recapSnap.hasCaptureClass, false, 'recapture 捕获前 shot 不应带 c-has-capture');
    assert.equal(recapSnap.inlineWidth, '', 'recapture 捕获前应清空旧 inline width 由 CSS 100% 撑满');
    assert.ok(recapSnap.computedRect.width > 0 && recapSnap.computedRect.height > 0);
    assert.equal(shot.classList.contains('c-has-capture'), true);

    // 3. triggerDelayedCapture 路径：倒计时触发与取消重捕前不带 c-has-capture 且不坍缩
    currentPhase = 'delayedCapture';
    env.root.querySelector('[data-delay-capture]')!.click();
    await tick(4);
    assert.equal(shot.classList.contains('c-has-capture'), false, '延迟捕获等待期间 shot 不应带 c-has-capture');
    assert.ok(computeRealisticShotRect(shot).width > 0 && computeRealisticShotRect(shot).height > 0, '延迟捕获期间 shot 必须撑满不坍缩');
    env.root.querySelector('[data-cancel-delay]')!.click();
    await tick(12);
    const delaySnap = preCaptureSnapshots.find((s) => s.phase === 'delayedCapture')!;
    assert.ok(delaySnap, '取消延迟捕获后重捕应正常执行 beginReview');
    assert.equal(delaySnap.hasCaptureClass, false);
    assert.ok(delaySnap.computedRect.width > 0 && delaySnap.computedRect.height > 0);
    assert.equal(shot.classList.contains('c-has-capture'), true);

    // 4. 异常处理：finishAdjustPageMode 中 beginReview 失败时，恢复抓手态与实时流绑定，保证不白屏、不坍缩
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    currentPhase = 'finishFail';
    failNextBeginReview = true;
    env.root.querySelector('[data-tool="arrow"]')!.click();
    await tick(12);
    assert.equal(stage.classList.contains('c-is-adjusting'), true, '捕获异常失败后应保持 c-is-adjusting');
    assert.ok(env.root.querySelector('[data-adjust-page-bar]'), '捕获异常失败后应保留顶部提示条');
    assert.equal(shot.classList.contains('c-has-capture'), false, '捕获异常失败后 shot 不应带 c-has-capture');
    assert.equal(boundSlot, shot, '捕获异常失败后必须重新将 mainView 绑定回 shot 保证画面可见');
    assert.deepEqual(adjustCalls.at(-1), { active: true, dragScroll: true }, '捕获异常失败后应恢复抓手浏览态');
    assert.ok(computeRealisticShotRect(shot).width > 0 && computeRealisticShotRect(shot).height > 0);

    active = false;
    for (const fn of cleanups) fn();
    await tick();
  } finally {
    env.restore();
  }
});

test('preview-input.cjs 合并抓手：短按 <5px 放行单击与焦点 vs 拖拽 >=5px 局部优先+触边溢出滚动且清选区/抑制误点击 + 滚轮放行 + Enter/Esc 透传', () => {
  const source = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const sent: Array<{ channel: string; payload: any }> = [];
  const ipcHandlers = new Map<string, (event: any, payload: any) => void>();
  const winListeners = new Map<string, Array<(event: any) => void>>();
  const styles = new Map<string, { id: string; textContent: string; remove: () => void }>();
  let removeAllRangesCount = 0;

  class FakeElement {
    tagName = 'DIV';
    parentElement: FakeElement | null = null;
    parentNode: FakeElement | null = null;
    scrollTop = 0;
    scrollLeft = 0;
    scrollHeight = 0;
    scrollWidth = 0;
    clientHeight = 0;
    clientWidth = 0;
    style: Record<string, string> = {};
    isContentEditable = false;
    getAttribute() { return null; }
    closest() { return null; }
  }
  class FakeInput extends FakeElement {}

  const rootScroller = new FakeElement();
  rootScroller.scrollHeight = 2000;
  rootScroller.clientHeight = 800;
  rootScroller.scrollWidth = 2200;
  rootScroller.clientWidth = 1000;

  const innerTable = new FakeElement();
  innerTable.parentElement = rootScroller;
  innerTable.parentNode = rootScroller;
  innerTable.scrollHeight = 1000;
  innerTable.clientHeight = 300; // maxScrollY = 700
  innerTable.scrollTop = 650;    // 剩余 50px 可向下滚
  innerTable.scrollWidth = 1200;
  innerTable.clientWidth = 400;  // maxScrollX = 800
  innerTable.scrollLeft = 780;   // 剩余 20px 可向右滚
  innerTable.style = { overflowY: 'auto', overflowX: 'scroll' };

  const tableCell = new FakeElement();
  tableCell.parentElement = innerTable;
  tableCell.parentNode = innerTable;

  const fakeDoc: any = {
    activeElement: null,
    scrollingElement: rootScroller,
    documentElement: rootScroller,
    head: {
      appendChild(node: any) { styles.set(node.id, node); },
    },
    getElementById(id: string) { return styles.get(id) || null; },
    createElement() {
      const node: any = { id: '', textContent: '', remove() { styles.delete(node.id); } };
      return node;
    },
    addEventListener() {},
  };

  const fakeWindow: any = {
    location: { pathname: '/orders/table.html' },
    scrollX: 0,
    scrollY: 0,
    getSelection() {
      return {
        removeAllRanges() { removeAllRangesCount += 1; },
      };
    },
    getComputedStyle(el: FakeElement) {
      return el.style || {};
    },
    scrollBy(dx: number, dy: number) {
      fakeWindow.scrollX = Math.max(0, Math.min(1200, fakeWindow.scrollX + dx));
      fakeWindow.scrollY = Math.max(0, Math.min(1200, fakeWindow.scrollY + dy));
      rootScroller.scrollLeft = fakeWindow.scrollX;
      rootScroller.scrollTop = fakeWindow.scrollY;
    },
    addEventListener(type: string, handler: (event: any) => void) {
      winListeners.set(type, [...(winListeners.get(type) || []), handler]);
    },
  };

  runInNewContext(source, {
    require: (id: string) => {
      if (id === 'electron') {
        return {
          ipcRenderer: {
            on(channel: string, handler: (event: any, payload: any) => void) { ipcHandlers.set(channel, handler); },
            send(channel: string, payload: unknown) { sent.push({ channel, payload }); },
          },
        };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    window: fakeWindow,
    document: fakeDoc,
    Element: FakeElement,
    HTMLInputElement: FakeInput,
    HTMLSelectElement: class extends FakeElement {},
    HTMLTextAreaElement: class extends FakeElement {},
    WeakMap,
    Set,
    Number,
    Math,
    Date,
    Boolean,
    Array,
    String,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
  });

  const emitWin = (type: string, event: Record<string, any>) => {
    for (const fn of winListeners.get(type) || []) fn(event);
  };

  // 1. 开启标注抓手浏览模式（同时模拟工作台 handMode 曾为 true，验证互不污染）
  ipcHandlers.get('d06:configure-canvas')?.({}, { handMode: true });
  ipcHandlers.get('d06:annotate-adjust-mode')?.({}, { active: true, dragScroll: true });
  assert.match(styles.get('__stonemark_canvas_pan_style')?.textContent || '', /cursor:grab!important/u);

  // 2. 原生滚轮放行（即使工作台曾开 handMode，在标注抓手态也不拦截去发缩放）
  let wheelPrevented = false;
  emitWin('wheel', { isTrusted: true, deltaY: 120, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, altKey: false, preventDefault() { wheelPrevented = true; } });
  assert.equal(wheelPrevented, false, '标注抓手浏览态下原生滚轮必须放行');
  assert.equal(sent.filter((m) => m.channel === 'd06:preview-wheel-zoom').length, 0);

  // 3. 短按单击（位移 < 5px）：mousedown / mousemove / mouseup / click 全部放行，不触发滚动、不拦截弹窗/Tab/输入框点击！
  let shortDownPrevented = false;
  let shortDownStopped = false;
  emitWin('mousedown', {
    isTrusted: true,
    button: 0,
    clientX: 300,
    clientY: 300,
    target: tableCell,
    preventDefault() { shortDownPrevented = true; },
    stopPropagation() { shortDownStopped = true; },
  });
  assert.equal(shortDownPrevented, false, 'mousedown 不得提前 preventDefault，保证按钮与输入框聚焦');
  assert.equal(shortDownStopped, false, 'mousedown 不得提前 stopPropagation');
  assert.match(styles.get('__stonemark_canvas_pan_style')?.textContent || '', /cursor:grab!important/u, '未超过拖拽阈值前不应切换为 grabbing');

  let shortMovePrevented = false;
  emitWin('mousemove', {
    isTrusted: true,
    buttons: 1,
    clientX: 302, // hypot(2, 3) = 3.6 < 5
    clientY: 303,
    target: tableCell,
    preventDefault() { shortMovePrevented = true; },
    stopPropagation() {},
  });
  assert.equal(shortMovePrevented, false, '位移 < 5px 不应触发拖拽拦截');
  assert.equal(innerTable.scrollTop, 650, '短按微抖动不应触发滚动');
  assert.equal(fakeWindow.scrollY, 0);

  let shortUpPrevented = false;
  emitWin('mouseup', {
    isTrusted: true,
    button: 0,
    preventDefault() { shortUpPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(shortUpPrevented, false, '短按松手不应拦截 mouseup');

  let shortClickPrevented = false;
  let shortClickStopped = false;
  emitWin('click', {
    isTrusted: true,
    target: tableCell,
    preventDefault() { shortClickPrevented = true; },
    stopPropagation() { shortClickStopped = true; },
  });
  assert.equal(shortClickPrevented, false, '短按 < 5px 必须放行原生 click 以便打开弹窗/下拉框/Tab');
  assert.equal(shortClickStopped, false);

  // 4. 左键拖拽（位移 >= 5px）：从局部容器内向上拖 100px、向左拖 60px -> 清选区、切 grabbing、先消费局部容器剩余 50px/20px，触界后自然溢出给整页 50px/40px
  emitWin('mousedown', {
    isTrusted: true,
    button: 0,
    clientX: 300,
    clientY: 300,
    target: tableCell,
    preventDefault() {},
    stopPropagation() {},
  });

  let dragMovePrevented = false;
  let dragMoveStopped = false;
  emitWin('mousemove', {
    isTrusted: true,
    buttons: 1,
    clientX: 240, // dx = -60 => deltaScrollX = +60 (内层吃 20，外层吃 40)
    clientY: 200, // dy = -100 => deltaScrollY = +100 (内层吃 50，外层吃 50)
    target: tableCell,
    preventDefault() { dragMovePrevented = true; },
    stopPropagation() { dragMoveStopped = true; },
  });
  assert.equal(dragMovePrevented, true, '超过 5px 拖拽阈值后必须拦截 mousemove');
  assert.equal(dragMoveStopped, true);
  assert.equal(removeAllRangesCount, 1, '进入拖拽时应清除意外文本选区');
  assert.match(styles.get('__stonemark_canvas_pan_style')?.textContent || '', /cursor:grabbing!important/u);
  assert.equal(innerTable.scrollTop, 700, '局部滚动容器应优先滚到底部 700');
  assert.equal(fakeWindow.scrollY, 50, '触底后剩余 50px 应自然溢出给外层整页滚动');
  assert.equal(innerTable.scrollLeft, 800, '局部滚动容器应优先向右滚到边界 800');
  assert.equal(fakeWindow.scrollX, 40, '水平触界后剩余 40px 应自然溢出给外层整页横向滚动');
  assert.equal(sent.filter((m) => m.channel === 'd06:preview-pan').length, 0, '标注抓手滚动不应误发工作台 d06:preview-pan');

  let dragUpPrevented = false;
  emitWin('mouseup', {
    isTrusted: true,
    button: 0,
    preventDefault() { dragUpPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(dragUpPrevented, true);
  assert.match(styles.get('__stonemark_canvas_pan_style')?.textContent || '', /cursor:grab!important/u, '松手后应恢复 grab 光标');

  // 5. 拖拽结束后紧随的 click 必须被拦截防止误触按钮/链接，但之后的下一次短按单击仍正常放行
  let clickPrevented = false;
  let clickStopped = false;
  emitWin('click', {
    isTrusted: true,
    target: tableCell,
    preventDefault() { clickPrevented = true; },
    stopPropagation() { clickStopped = true; },
  });
  assert.equal(clickPrevented, true, '拖拽后必须拦截 click 防止误触原型按钮');
  assert.equal(clickStopped, true);

  let nextShortClickPrevented = false;
  emitWin('click', {
    isTrusted: true,
    target: tableCell,
    preventDefault() { nextShortClickPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(nextShortClickPrevented, false, '消费完一次误点击抑制后，后续正常单击应放行');

  // 6. Enter / Escape 在非可编辑元素中透传 d06:annotate-adjust-key；在输入框中不劫持
  let inputEnterPrevented = false;
  emitWin('keydown', {
    isTrusted: true,
    code: 'Enter',
    key: 'Enter',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: new FakeInput(),
    preventDefault() { inputEnterPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(inputEnterPrevented, false, '输入框内按 Enter 不应被劫持');

  let enterPrevented = false;
  emitWin('keydown', {
    isTrusted: true,
    code: 'Enter',
    key: 'Enter',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: tableCell,
    preventDefault() { enterPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(enterPrevented, true);
  assert.equal(sent.at(-1)?.channel, 'd06:annotate-adjust-key');
  assert.deepEqual({ ...sent.at(-1)?.payload }, { code: 'Enter' });

  let escPrevented = false;
  emitWin('keydown', {
    isTrusted: true,
    code: 'Escape',
    key: 'Escape',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    target: tableCell,
    preventDefault() { escPrevented = true; },
    stopPropagation() {},
  });
  assert.equal(escPrevented, true);
  assert.equal(sent.at(-1)?.channel, 'd06:annotate-adjust-key');
  assert.deepEqual({ ...sent.at(-1)?.payload }, { code: 'Escape' });

  // 7. 退出标注调整态并关闭工作台 handMode 时完整清理样式
  ipcHandlers.get('d06:configure-canvas')?.({}, { handMode: false });
  ipcHandlers.get('d06:annotate-adjust-mode')?.({}, { active: false, dragScroll: false });
  assert.equal(styles.get('__stonemark_canvas_pan_style'), undefined);
});

test('IPC 契约守卫：preload.cjs、renderer.js、main.ts 正确暴露并同步 d06:set-annotate-adjust-mode 与 d06:annotate-adjust-key', () => {
  const preloadSrc = readFileSync('src/desktop/preload.cjs', 'utf8');
  const rendererSrc = readFileSync('src/desktop/renderer.js', 'utf8');
  const mainSrc = readFileSync('src/desktop/main.ts', 'utf8');
  assert.match(preloadSrc, /setAnnotateAdjustMode:\(opts\)=>ipcRenderer\.invoke\('d06:set-annotate-adjust-mode',opts\)/u);
  assert.match(preloadSrc, /onAnnotateAdjustKey:/u);
  assert.match(preloadSrc, /d06:annotate-adjust-key/u);
  assert.match(rendererSrc, /setAnnotateAdjustMode\(opts\)/u);
  assert.match(rendererSrc, /onAnnotateAdjustKey\(handler\)/u);
  assert.match(mainSrc, /ipcMain\.handle\('d06:set-annotate-adjust-mode'/u);
  assert.match(mainSrc, /ipcMain\.on\('d06:annotate-adjust-key'/u);
  assert.match(mainSrc, /mainView\.webContents\.send\('d06:annotate-adjust-mode'/u);
  assert.match(mainSrc, /sourceUrl:url/u, 'beginReviewCapture 应透传 sourceUrl 以识别 SPA hash/query 路由切页');
});

test('跨页图钉归属算法 matchesPinPageIdentity 与 normalizeRouteUrl：拦截跨页、未登记页与 SPA 路由串页', async () => {
  const env = installMiniDom();
  try {
    const mod = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;

    assert.equal(mod.normalizePagePath('/modules/a.html'), 'modules/a.html');
    assert.equal(
      mod.normalizeRouteUrl('http://127.0.0.1:4321/app.html?stonemarkScenario=s1&tab=a#detail'),
      '/app.html?tab=a#detail',
      'normalizeRouteUrl 应保留路径/查询参数/hash 并忽略 stonemarkScenario',
    );

    assert.equal(
      mod.matchesPinPageIdentity({ pageId: 'p1', pagePath: 'a.html' }, { pageId: 'p2', pagePath: 'b.html' }),
      false,
      '不同 pageId 不得匹配',
    );
    assert.equal(
      mod.matchesPinPageIdentity({ pageId: 'p1', pagePath: 'a.html' }, { pageId: null, pagePath: 'extra.html' }),
      false,
      '已登记页切到未登记页时不得串页',
    );
    assert.equal(
      mod.matchesPinPageIdentity({ pageId: null, pagePath: 'a.html' }, { pageId: null, pagePath: 'b.html' }),
      false,
      '两个未登记页 path 不同时不得串页',
    );
    assert.equal(
      mod.matchesPinPageIdentity(
        { pageId: 'p1', pagePath: 'spa.html', routeUrl: 'http://127.0.0.1/spa.html#/a' },
        { pageId: 'p1', pagePath: 'spa.html', routeUrl: 'http://127.0.0.1/spa.html#/b' },
      ),
      false,
      'SPA 同 HTML 不同 hash 路由不得串页',
    );
    assert.equal(
      mod.matchesPinPageIdentity(
        { pageId: 'p1', pagePath: 'spa.html', routeUrl: 'http://127.0.0.1/spa.html?stonemarkScenario=s1#/a' },
        { pageId: 'p1', pagePath: 'spa.html', routeUrl: 'http://127.0.0.1/spa.html?stonemarkScenario=s2#/a' },
      ),
      true,
      '同一路由仅场景参数不同时仍应匹配',
    );
  } finally {
    env.restore();
  }
});

test('回归：A 页面标注后通过抓手切换到 B 页面，B 页面不显示 A 页面问题序号，顶栏/切回/退出均同步为 B 页面', async () => {
  const env = installMiniDom();
  try {
    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;
    const wsId = `ws-hand-page-switch-${Date.now()}`;
    const pages = [
      { pageId: 'page-a', name: 'A 页面', path: 'page-a.html', status: 'present' },
      { pageId: 'page-b', name: 'B 页面', path: 'page-b.html', status: 'present' },
    ];
    let currentPage = pages[0];
    let captureSeq = 0;
    const openedPages: string[] = [];
    const savedDrafts: any[] = [];
    const bridgeListeners = new Set<(snap: any) => void>();

    const makeSnapshot = () => ({
      workspaceId: wsId,
      context: { kind: 'workspace', workspaceId: wsId },
      index: { project: { name: '多页切页回归', entryPageId: 'page-a' }, pages },
      preview: {
        workspaceId: wsId,
        revisionId: 'R1',
        pageId: currentPage.pageId,
        pageName: currentPage.name,
        pagePath: currentPage.path,
      },
      history: { latestRevisionId: 'R1', revisions: [{ revisionId: 'R1' }] },
    });

    const emitSnapshot = () => {
      const snap = makeSnapshot();
      for (const listener of bridgeListeners) listener(snap);
    };

    env.win.stonemarkViewBridge = {
      snapshot: makeSnapshot,
      subscribe(listener: (snap: any) => void) {
        bridgeListeners.add(listener);
        listener(makeSnapshot());
        return () => bridgeListeners.delete(listener);
      },
      bindCanvas: async () => {},
      flushCanvasBounds: async () => {},
    };
    env.win.stonemarkReviewCanvas = {
      suspend: async () => {},
      restore: async () => {},
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      beginReview: async () => {
        captureSeq += 1;
        const isPageA = currentPage.pageId === 'page-a';
        return {
          editorId: `ed-switch-${captureSeq}`,
          sourceUrl: `http://127.0.0.1:4100/${currentPage.path}`,
          image: { width: 1440, height: 900, dataUrl: `data:image/png;base64,CAP_${currentPage.pageId}_${captureSeq}` },
          candidates: isPageA
            ? [{ id: 'cand-a1', kind: 'element', stonemarkId: 'sm-a1', label: 'A页提交按钮', rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.08 } }]
            : [{ id: 'cand-b1', kind: 'element', stonemarkId: 'sm-b1', label: 'B页标题按钮', rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.08 } }],
          captureEvidence: {
            revisionId: 'R1',
            pageId: currentPage.pageId,
            path: currentPage.path,
            scenarioId: null,
            viewport: { width: 1440, height: 900 },
            scroll: { x: 0, y: 0 },
          },
        };
      },
      endReview: async () => true,
      openPage: async (_ws: string, _rev: string, _sc: string | null, targetPageId: string) => {
        openedPages.push(targetPageId);
        const found = pages.find((p) => p.pageId === targetPageId);
        if (found) currentPage = found;
        emitSnapshot();
        return true;
      },
      saveReviewDraft: async (input: any) => {
        const rid = `rv-${savedDrafts.length + 1}`;
        const isPageA = currentPage.pageId === 'page-a';
        const target = input.selection?.kind === 'region'
          ? {
            kind: 'region',
            rect: {
              x: input.selection.rect.x * 1440,
              y: input.selection.rect.y * 900,
              width: input.selection.rect.width * 1440,
              height: input.selection.rect.height * 900,
            },
          }
          : {
            kind: 'element',
            stonemarkId: isPageA ? 'sm-a1' : 'sm-b1',
            name: isPageA ? 'A页提交按钮' : 'B页标题按钮',
            rect: { x: 288, y: 270, width: 288, height: 72 },
          };
        savedDrafts.push({
          reviewId: rid,
          status: 'draft',
          draft: {
            version: 1,
            fields: { ...input.fields },
            evidence: {
              revisionId: 'R1',
              pageId: currentPage.pageId,
              path: currentPage.path,
              viewport: { width: 1440, height: 900 },
              scroll: { x: 0, y: 0 },
              target,
            },
          },
        });
        return { reviewId: rid, version: 1 };
      },
      listFeedbackIssues: async () => ({ items: [...savedDrafts], nextOffset: null }),
    };

    const cleanups: Array<() => void> = [];
    let active = true;
    await mountAnnotate(env.root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(10);

    // 1. 在 A 页面标注一个元素并保存 -> A 页面画布应显示序号 #1
    const candA = env.root.querySelector('[data-candidate="cand-a1"]')!;
    assert.ok(candA, 'A 页面应渲染候选元素 cand-a1');
    candA.click();
    const expectedInput = env.root.querySelector('[name="expected"]')!;
    expectedInput.value = 'A页面按钮配色不对';
    expectedInput.dispatchEvent({ type: 'input' });
    env.root.querySelector('[data-save-annotate]')!.click();
    await tick(12);
    assert.equal(env.root.querySelectorAll('.c-annotate-pin').length, 1, 'A 页面应显示 1 个问题序号图钉');
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-1"]')?.textContent, '1');

    // 2. 点击抓手图标进入实时抓手浏览，在原型中点击跳转到 B 页面
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    currentPage = pages[1];
    emitSnapshot();
    await tick(4);
    assert.equal(
      env.root.querySelector('.c-tab.c-on')?.getAttribute('data-page-tab'),
      'page-b',
      '抓手实时浏览跳到 B 页面时，顶栏页签应立即同步为 B 页面',
    );

    // 3. 按 Enter 完成并冻结 B 页面：B 页面画布上不得显示 A 页面的任何问题序号图钉
    env.doc.dispatchKey('keydown', { key: 'Enter' });
    await tick(12);
    assert.equal(env.root.querySelectorAll('.c-annotate-pin').length, 0, '切到 B 页面后不得显示 A 页面的问题序号图钉');
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-1"]'), null, 'A 页面的 rv-1 图钉必须隐藏');
    assert.equal(env.root.querySelector('.c-annotate-issue-num'), null, '右侧列表中 A 页面问题不应再显示当前画布序号徽章');

    // 4. 在 B 页面继续保存 1 条标注 -> 仅显示 B 页面的 #1（rv-2）
    const candB = env.root.querySelector('[data-candidate="cand-b1"]')!;
    assert.ok(candB, 'B 页面应渲染候选元素 cand-b1');
    candB.click();
    const expectedInputB = env.root.querySelector('[name="expected"]')!;
    expectedInputB.value = 'B页面标题字号偏小';
    expectedInputB.dispatchEvent({ type: 'input' });
    env.root.querySelector('[data-save-annotate]')!.click();
    await tick(12);
    assert.equal(env.root.querySelectorAll('.c-annotate-pin').length, 1, 'B 页面应仅显示 B 页面自己的 1 个问题序号');
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-1"]'), null, 'A 页面的 rv-1 仍不得出现在 B 页面');
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-2"]')?.textContent, '1', 'B 页面的 rv-2 应编号为 1');

    // 5. 顶栏点击 A 页面页签必须可以正常切回 A 页面（不能因为旧 activePageId 被短路）
    const tabA = env.root.querySelector('[data-page-tab="page-a"]')!;
    assert.ok(tabA, '顶栏应存在 A 页面页签');
    tabA.click();
    await tick(12);
    assert.deepEqual(openedPages, ['page-a'], '从抓手进入 B 页面后点击顶栏 A 页面页签必须触发切回 page-a');
    assert.equal(env.root.querySelectorAll('.c-annotate-pin').length, 1, '切回 A 页面后应仅显示 A 页面的 1 个图钉');
    assert.ok(env.root.querySelector('[data-pin-review-id="rv-1"]'), '切回 A 页面后应恢复显示 rv-1');
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-2"]'), null, '切回 A 页面后不应显示 B 页面的 rv-2');

    // 6. 再次通过抓手切到 B 页面并退出标注回到工作台，handoff.pageId 必须是 page-b
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    currentPage = pages[1];
    emitSnapshot();
    env.doc.dispatchKey('keydown', { key: 'Enter' });
    await tick(12);
    env.root.querySelector('[data-mode-browse]')!.click();
    await tick(8);
    assert.equal(env.win.__stonemarkStageHandoff?.pageId, 'page-b', '从 B 页面退出标注回到工作台时 handoff.pageId 应为 page-b');

    active = false;
    for (const fn of cleanups) fn();
    await tick();
  } finally {
    env.restore();
  }
});

test('回归：同 HTML 单页原型（SPA hash 切页与纯 JS Tab 视图切换）抓手切页后不串显旧视图问题序号', async () => {
  const env = installMiniDom();
  try {
    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as any;
    const wsId = `ws-spa-switch-${Date.now()}`;
    let currentHash = '#/view-a';
    let currentView: 'a' | 'b' = 'a';
    let captureSeq = 0;
    const savedDrafts: any[] = [];

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: wsId,
        context: { kind: 'workspace', workspaceId: wsId },
        index: {
          project: { name: 'SPA 原型', entryPageId: 'spa-root' },
          pages: [{ pageId: 'spa-root', name: '应用主页', path: 'spa.html', status: 'present' }],
        },
        preview: { workspaceId: wsId, revisionId: 'R1', pageId: 'spa-root', pagePath: 'spa.html' },
        history: { latestRevisionId: 'R1', revisions: [{ revisionId: 'R1' }] },
      }),
      bindCanvas: async () => {},
      flushCanvasBounds: async () => {},
    };
    env.win.stonemarkReviewCanvas = { suspend: async () => {}, restore: async () => {} };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      beginReview: async () => {
        captureSeq += 1;
        return {
          editorId: `ed-spa-${captureSeq}`,
          sourceUrl: `http://127.0.0.1:4100/spa.html${currentHash}`,
          image: { width: 1440, height: 900, dataUrl: `data:image/png;base64,SPA_${currentView}_${captureSeq}` },
          candidates: currentView === 'a'
            ? [{ id: 'spa-a-btn', kind: 'element', stonemarkId: 'sm-spa-a', label: 'A视图按钮', rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.08 } }]
            : [{ id: 'spa-b-btn', kind: 'element', stonemarkId: 'sm-spa-b', label: 'B视图按钮', rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.08 } }],
          captureEvidence: {
            revisionId: 'R1',
            pageId: 'spa-root',
            path: 'spa.html',
            scenarioId: null,
            viewport: { width: 1440, height: 900 },
            scroll: { x: 0, y: 0 },
          },
        };
      },
      endReview: async () => true,
      saveReviewDraft: async (input: any) => {
        const rid = `rv-spa-${savedDrafts.length + 1}`;
        savedDrafts.push({
          reviewId: rid,
          status: 'draft',
          draft: {
            version: 1,
            fields: { ...input.fields },
            evidence: {
              revisionId: 'R1',
              pageId: 'spa-root',
              path: 'spa.html',
              viewport: { width: 1440, height: 900 },
              scroll: { x: 0, y: 0 },
              target: input.selection?.kind === 'page'
                ? { kind: 'page' }
                : { kind: 'element', stonemarkId: 'sm-spa-a', name: 'A视图按钮', rect: { x: 288, y: 270, width: 288, height: 72 } },
            },
          },
        });
        return { reviewId: rid, version: 1 };
      },
      listFeedbackIssues: async () => ({ items: [...savedDrafts], nextOffset: null }),
    };

    const cleanups: Array<() => void> = [];
    let active = true;
    await mountAnnotate(env.root, {}, {
      isCurrent: () => active,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(10);

    // 1. 在 A 视图保存 1 条元素标注和 1 条整页标注
    env.root.querySelector('[data-candidate="spa-a-btn"]')!.click();
    const expectedEl = env.root.querySelector('[name="expected"]')!;
    expectedEl.value = 'A视图按钮文案需调整';
    expectedEl.dispatchEvent({ type: 'input' });
    env.root.querySelector('[data-save-annotate]')!.click();
    await tick(10);

    env.root.querySelector('[data-target-kind="page"]')!.click();
    const expectedPage = env.root.querySelector('[name="expected"]')!;
    expectedPage.value = 'A视图整体留白过多';
    expectedPage.dispatchEvent({ type: 'input' });
    env.root.querySelector('[data-save-annotate]')!.click();
    await tick(10);
    assert.equal(env.root.querySelectorAll('.c-annotate-pin').length, 2, 'A 视图应显示 2 个图钉');

    // 2. 通过抓手切换 SPA hash 路由到 #/view-b -> 元素与整页图钉均隐藏
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    currentHash = '#/view-b';
    currentView = 'b';
    env.doc.dispatchKey('keydown', { key: 'Enter' });
    await tick(12);
    assert.equal(env.root.querySelectorAll('.c-annotate-pin').length, 0, 'SPA 切换 hash 路由到 B 视图后不得显示 A 视图图钉');

    // 3. 纯 JS Tab 切换（URL hash 仍与 A 相同，但 DOM candidates 已切为 B 视图）-> A 视图的元素标注图钉也应自动隐藏
    env.root.querySelector('[data-canvas-hand]')!.click();
    await tick(8);
    currentHash = '#/view-a';
    currentView = 'b';
    env.doc.dispatchKey('keydown', { key: 'Enter' });
    await tick(12);
    assert.equal(env.root.querySelector('[data-pin-review-id="rv-spa-1"]'), null, '无 URL 变化的纯 JS Tab 切换后，不在当前视口 DOM 中的元素图钉应隐藏');

    active = false;
    for (const fn of cleanups) fn();
    await tick();
  } finally {
    env.restore();
  }
});
