import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

class TestNode {
  nodeType = 1;
  tagName: string;
  parentNode: TestNode | null = null;
  childNodes: TestNode[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  id = '';
  name = '';
  type = '';
  value = '';
  src = '';
  alt = '';
  title = '';
  placeholder = '';
  disabled = false;
  checked = false;
  required = false;
  selected = false;
  hidden = false;
  open = false;
  draggable = false;
  rows = 0;
  width = 0;
  height = 0;
  dataset: Record<string, string>;

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
      set: (_target, prop: string, val: string) => {
        this.attrs.set(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(val));
        return true;
      },
      deleteProperty: (_target, prop: string) => {
        this.attrs.delete(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });
  }

  get parentElement(): TestNode | null {
    return this.parentNode;
  }

  get children(): TestNode[] {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get lastChild(): TestNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get isConnected(): boolean {
    let cur: TestNode | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get className(): string {
    return this.attrs.get('class') || '';
  }

  set className(value: string) {
    this.attrs.set('class', String(value || ''));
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

  set textContent(value: string) {
    this._text = String(value ?? '');
    if (this.nodeType !== 3) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
    }
  }

  setAttribute(name: string, value: string) {
    const val = String(value);
    this.attrs.set(name, val);
    if (name === 'id') this.id = val;
    if (name === 'name') this.name = val;
    if (name === 'type') this.type = val;
    if (name === 'title') this.title = val;
    if (name === 'open') this.open = true;
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name === 'name') return this.name || null;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === 'open') this.open = false;
  }

  append(...items: Array<TestNode | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      const node = typeof item === 'string' ? (() => { const t = new TestNode('#text', 3); t._text = item; return t; })() : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
      if (this.tagName === 'SELECT' && node.nodeType === 1 && node.tagName === 'OPTION' && node.selected) {
        this.value = node.value;
      }
    }
  }

  prepend(...items: Array<TestNode | string | null | undefined>) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item == null) continue;
      const node = typeof item === 'string' ? (() => { const t = new TestNode('#text', 3); t._text = item; return t; })() : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.unshift(node);
    }
  }

  replaceChildren(...items: Array<TestNode | string | null | undefined>) {
    for (const child of this.childNodes) child.parentNode = null;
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
    for (const child of this.childNodes) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(event: Record<string, any>) {
    const ev: Record<string, any> = {
      target: this as TestNode,
      currentTarget: this as TestNode,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...event,
    };
    let cursor: TestNode | null = this;
    while (cursor) {
      ev.currentTarget = cursor;
      for (const fn of [...(cursor.listeners.get(ev.type) || [])]) fn(ev);
      cursor = cursor.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {}
  select() {}
  scrollIntoView() {}
  setPointerCapture() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1000, height: 600 };
  }

  getContext() {
    return {
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      drawImage() {},
    };
  }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    if (selector.includes(',')) return selector.split(',').some((s) => this.matches(s.trim()));
    let rest = selector.trim();
    if (!rest) return false;
    while (rest.length) {
      const tagMatch = /^[a-z][a-z0-9-]*/i.exec(rest);
      if (tagMatch) {
        if (this.tagName !== tagMatch[0].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
        continue;
      }
      const clsMatch = /^\.([a-z0-9_-]+)/i.exec(rest);
      if (clsMatch) {
        if (!this.classList.contains(clsMatch[1])) return false;
        rest = rest.slice(clsMatch[0].length);
        continue;
      }
      const idMatch = /^#([a-z0-9_-]+)/i.exec(rest);
      if (idMatch) {
        if (this.id !== idMatch[1]) return false;
        rest = rest.slice(idMatch[0].length);
        continue;
      }
      const attrMatch = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
      if (attrMatch) {
        const [, attr, expected] = attrMatch;
        const actual = this.getAttribute(attr);
        if (expected === undefined) {
          if (actual === null) return false;
        } else if (actual !== expected) {
          return false;
        }
        rest = rest.slice(attrMatch[0].length);
        continue;
      }
      return false;
    }
    return true;
  }

  closest(selector: string): TestNode | null {
    let cur: TestNode | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): TestNode[] {
    if (selector.includes(',')) {
      const seen = new Set<TestNode>();
      for (const part of selector.split(',')) {
        for (const match of this.querySelectorAll(part.trim())) seen.add(match);
      }
      return [...seen];
    }
    const segments = selector.trim().split(/\s+/u).filter(Boolean);
    if (segments.length > 1) {
      let current: TestNode[] = [this];
      for (const seg of segments) {
        const next: TestNode[] = [];
        for (const base of current) {
          for (const found of base.querySelectorAll(seg)) {
            if (!next.includes(found)) next.push(found);
          }
        }
        current = next;
      }
      return current;
    }
    const single = segments[0] || '';
    const out: TestNode[] = [];
    const walk = (node: TestNode) => {
      for (const child of node.children) {
        if (child.matches(single)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): TestNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const tick = async (times = 6) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
};

function installDomEnv(initialHash = '#/', initialStorage: Record<string, string> = {}) {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'location', 'history', 'localStorage', 'addEventListener', 'removeEventListener', 'requestAnimationFrame', 'CustomEvent', 'Event', 'Image', 'CSS'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const storage = new Map<string, string>(Object.entries(initialStorage));
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const docEl = new TestNode('html');
  const body = new TestNode('body');
  const uiShell = new TestNode('div');
  uiShell.className = 'c-ui';
  const root = new TestNode('section');
  uiShell.append(root);
  body.append(uiShell);

  const locationObj = { pathname: '/shell.html', search: '', hash: initialHash };
  const historyCalls: string[] = [];
  const historyObj = {
    length: 2,
    pushState(_s: unknown, _t: string, url: string) {
      const idx = url.indexOf('#');
      locationObj.hash = idx >= 0 ? url.slice(idx) : '';
      historyCalls.push(locationObj.hash);
    },
    replaceState(_s: unknown, _t: string, url: string) {
      const idx = url.indexOf('#');
      locationObj.hash = idx >= 0 ? url.slice(idx) : '';
      historyCalls.push(locationObj.hash);
    },
    back() {},
  };

  const doc: any = {
    documentElement: docEl,
    body,
    activeElement: body,
    createElement: (tag: string) => new TestNode(tag),
    createElementNS: (_ns: string, tag: string) => new TestNode(tag),
    createTextNode: (text: string) => { const t = new TestNode('#text', 3); t._text = String(text ?? ''); return t; },
    createDocumentFragment: () => new TestNode('fragment'),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: (ev: any) => void) => {
      docListeners.set(type, [...(docListeners.get(type) || []), fn]);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      docListeners.set(type, (docListeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatchEvent: (ev: any) => {
      const event = { target: doc.activeElement, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev };
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event);
      return !event.defaultPrevented;
    },
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    document: doc,
    location: locationObj,
    history: historyObj,
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => { storage.set(k, String(v)); },
      removeItem: (k: string) => { storage.delete(k); },
    },
    addEventListener: (type: string, fn: (ev: any) => void) => {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      winListeners.set(type, (winListeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatchEvent: (ev: any) => {
      const event = typeof ev === 'string' ? { type: ev } : ev;
      for (const fn of [...(winListeners.get(event.type) || [])]) fn(event);
      return true;
    },
  };

  class FakeEvent {
    type: string;
    detail?: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  class FakeImage {
    onload: (() => void) | null = null;
    private _src = '';
    get src() { return this._src; }
    set src(val: string) { this._src = val; queueMicrotask(() => this.onload?.()); }
  }

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: TestNode,
    HTMLElement: TestNode,
    Element: TestNode,
    location: locationObj,
    history: historyObj,
    localStorage: win.localStorage,
    addEventListener: win.addEventListener,
    removeEventListener: win.removeEventListener,
    requestAnimationFrame: (cb: () => void) => { queueMicrotask(cb); return 1; },
    CustomEvent: FakeEvent,
    Event: FakeEvent,
    Image: FakeImage,
    CSS: { escape: (v: string) => v },
  });

  const restore = () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete (globalThis as any)[k];
      else (globalThis as any)[k] = v;
    }
  };

  return { win, doc, body, uiShell, root, storage, locationObj, historyCalls, restore };
}

test('P2 统一 16px SVG 图标库完整覆盖核心与导航图标，并在四套工作台/标注/录制/演示视图替换裸字符图标', async () => {
  const env = installDomEnv();
  try {
    const iconsMod = await import(pathToFileURL(path.resolve('src/desktop/ui/icons.js')).href) as {
      svgIcon: (name: string, opts?: unknown) => string;
      iconEl: (name: string, opts?: unknown) => TestNode;
      ICON_NAMES: readonly string[];
    };

    const requiredNames = [
      'chevron-left', 'chevron-right', 'chevron-down', 'arrow-left', 'arrow-right',
      'plus', 'minus', 'close', 'more', 'search', 'locate', 'sun', 'moon', 'monitor', 'globe',
      'share', 'settings', 'sidebar-toggle', 'check', 'record', 'play', 'pause',
      'stop', 'sparkles', 'branch', 'image', 'trash', 'edit', 'copy', 'external',
      'eye', 'hand', 'annotate', 'present', 'swap', 'undo', 'redo',
      'home', 'projects', 'workbench', 'board', 'flows', 'delivery',
    ];
    for (const name of requiredNames) {
      assert.ok(iconsMod.ICON_NAMES.includes(name), `icons.js 应导出图标：${name}`);
      const markup = iconsMod.svgIcon(name);
      assert.match(markup, /<svg[^>]*class="c-svg-icon"[^>]*width="16" height="16" viewBox="0 0 16 16"/u, `${name} 应为 16×16 规范 SVG`);
      assert.match(markup, /stroke-width="1\.5" stroke-linecap="round" stroke-linejoin="round"/u, `${name} 应使用 1.5px 圆角线框`);
      const node = iconsMod.iconEl(name, 'c-test-icon');
      assert.equal(node.tagName, 'SVG');
      assert.ok(node.classList.contains('c-svg-icon'));
      assert.ok(node.classList.contains('c-test-icon'));
    }

    // 兼容无 createElementNS 的轻量测试 DOM
    const origCreateNS = env.doc.createElementNS;
    env.doc.createElementNS = undefined;
    try {
      const fallbackNode = iconsMod.iconEl('locate');
      assert.equal(fallbackNode.tagName, 'SVG');
      assert.ok(fallbackNode.classList.contains('c-svg-icon'));
    } finally {
      env.doc.createElementNS = origCreateNS;
    }

    // 校验 4 个视图及共享顶栏导航已使用 iconEl 且不再保留旧裸字符按钮
    const workbenchSrc = readFileSync('src/desktop/views/workbench.js', 'utf8');
    const workbenchNavSrc = readFileSync('src/desktop/ui/workbench-nav.js', 'utf8');
    const annotateSrc = readFileSync('src/desktop/views/annotate.js', 'utf8');
    const recordingSrc = readFileSync('src/desktop/views/recording.js', 'utf8');
    const presentSrc = readFileSync('src/desktop/views/present.js', 'utf8');
    assert.match(workbenchNavSrc, /iconEl\('arrow-left'\)/u);
    assert.match(workbenchNavSrc, /iconEl\('arrow-right'\)/u);
    assert.doesNotMatch(workbenchNavSrc, /button\('←'|button\('→'/u);
    assert.match(workbenchSrc, /iconEl\('minus'\)/u);
    assert.match(workbenchSrc, /iconEl\('plus'\)/u);
    assert.match(workbenchSrc, /iconEl\('locate'\)/u);
    assert.doesNotMatch(workbenchSrc, /button\('←'|button\('→'|button\('−'|button\('\+'|button\('⌖'/u);
    assert.match(annotateSrc, /iconEl\('locate'\)/u);
    assert.match(annotateSrc, /iconEl\('image'\)/u);
    assert.doesNotMatch(annotateSrc, /button\('⌖'|button\('＋ 添加附件'/u);
    assert.match(recordingSrc, /iconEl\('plus'\)/u);
    assert.doesNotMatch(recordingSrc, /button\('＋ 添加检查点'/u);
    assert.match(presentSrc, /iconEl\('chevron-left'\)/u);
    assert.match(presentSrc, /iconEl\('chevron-right'\)/u);
  } finally {
    env.restore();
  }
});

test('P2 可堆叠交互式 Toast 支持最多 3 条堆叠、悬停暂停、内联动作按钮及工作台避让标记与完整开场动画启动页', async () => {
  const env = installDomEnv();
  try {
    const componentsMod = await import(pathToFileURL(path.resolve('src/desktop/ui/components.js')).href) as {
      toast: (msg: string, opts?: unknown) => TestNode;
      modal: (title: string, children: unknown) => TestNode;
    };
    const bootMod = await import(pathToFileURL(path.resolve('src/desktop/ui/boot-splash.js')).href) as {
      BOOT_INTRO_ANIMATION_MS: number;
      BOOT_MIN_HOLD_MS: number;
    };

    assert.ok(
      bootMod.BOOT_MIN_HOLD_MS >= bootMod.BOOT_INTRO_ANIMATION_MS,
      '冷启动最短展示时长应覆盖完整开场动画，避免动画播放中途被截断',
    );
    assert.equal(bootMod.BOOT_MIN_HOLD_MS, 960, '冷启动最短展示时长应完整覆盖 880ms 叠石入场动画并保留收尾呼吸感');

    // 旧签名兼容 + 最多 3 条堆叠
    const t1 = componentsMod.toast('第一条提示');
    const t2 = componentsMod.toast('第二条错误', 'err');
    let actionClicked = 0;
    const t3 = componentsMod.toast('第三条带动作', {
      tone: 'success',
      duration: 60000,
      action: { label: '撤销', onClick: () => { actionClicked += 1; } },
    });
    assert.equal(env.doc.querySelectorAll('.c-toast-stack .c-toast').length, 3, '应堆叠展示 3 条 Toast');
    assert.equal(t3.getAttribute('data-toast-tone'), 'success');
    assert.equal(t1.querySelector('.c-toast-icon svg')?.getAttribute('data-icon'), 'info', 'info Toast 应渲染 info 语义图标');
    assert.equal(t2.querySelector('.c-toast-icon svg')?.getAttribute('data-icon'), 'close', 'error Toast 应渲染 close 语义图标');
    assert.equal(t3.querySelector('.c-toast-icon svg')?.getAttribute('data-icon'), 'check', 'success Toast 应渲染 check 语义图标');
    assert.equal(t1.textContent, '第一条提示', 'SVG 语义图标不应污染 Toast 文本内容');
    assert.equal(t2.textContent, '第二条错误', '错误 Toast 文本内容应保持纯净');

    // 悬停暂停 / 移出恢复
    t3.dispatchEvent({ type: 'mouseenter' });
    assert.ok(t3.classList.contains('c-toast-paused'), '悬停 Toast 时应进入暂停态');
    t3.dispatchEvent({ type: 'mouseleave' });
    assert.equal(t3.classList.contains('c-toast-paused'), false, '移出 Toast 后应恢复计时');

    // 第 4 条触发时自动淘汰最旧一条（总数仍 ≤ 3，且新条位于首位）
    const t4 = componentsMod.toast('第四条最新提示', 'warn');
    assert.equal(t4.querySelector('.c-toast-icon svg')?.getAttribute('data-icon'), 'warning', 'warning Toast 应渲染 warning 语义图标');
    const visibleToasts = env.doc.querySelectorAll('.c-toast-stack .c-toast');
    assert.equal(visibleToasts.length, 3, '堆叠上限应保持最多 3 条');
    assert.equal(visibleToasts[0]!.textContent, '第四条最新提示', '最新 Toast 应排在首位');
    assert.ok(!visibleToasts.some((el: TestNode) => el.textContent.includes('第一条提示')), '最旧的一条应已被淘汰');

    // 方案 A 轻透浮白样式契约（移除深绿底与顶部白色内高光）
    const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
    const toastBlockMatch = appCss.match(/\.c-toast,\s*\.c-ui \.c-toast\{[\s\S]*?\}/u);
    assert.ok(toastBlockMatch, 'app.css 应定义 .c-toast 基础样式');
    assert.doesNotMatch(toastBlockMatch[0], /--card-top-highlight/u, 'Toast 不应叠加白卡片顶部内高光');
    assert.match(appCss, /\.c-toast-icon,\s*\.c-ui \.c-toast-icon\{/u, 'app.css 应定义左侧柔彩语义徽章 .c-toast-icon');
    assert.match(appCss, /\.c-ui \.c-toast\.c-toast-success \.c-toast-icon\{/u, 'success Toast 应仅着柔彩图标徽章而非整块深绿底色');

    // 内联动作按钮触发回调
    const actionBtn = t3.querySelector('.c-toast-action');
    assert.ok(actionBtn, '带 action 的 Toast 应渲染内联动作按钮');
    actionBtn!.click();
    assert.equal(actionClicked, 1, '点击动作按钮应触发 onClick 回调');

    // 统一弹窗规范类 .c-dialog-unified
    const m = componentsMod.modal('测试弹窗', []);
    assert.ok(m.querySelector('.c-modal.c-dialog-unified'), 'modal 应包含统一弹窗类 .c-dialog-unified');

    // app.js 同步 body.c-on-canvas-route 及全局状态元素（侧栏已移除项目下拉选择器）
    const appSrc = readFileSync('src/desktop/ui/app.js', 'utf8');
    assert.match(appSrc, /document\.body\.classList\.toggle\('c-on-canvas-route',\s*isCanvasRoute\)/u);
    assert.match(appSrc, /data-global-rec-bar/u, '应提供全局顶部录制微条');
    assert.doesNotMatch(appSrc, /c-project-pill|data-project\b/u, '侧栏不应再包含旧的项目选择下拉按钮');
    assert.match(appSrc, /navBadge:\s*'board'/u, '问题看板导航应具备全局待验收数字角标');
    assert.match(appSrc, /approvalDot:\s*''/u, '侧栏应具备 AI 待授权脉动点');
  } finally {
    env.restore();
  }
});

test('P2 首页纯净无引导横幅与按钮，项目页点击「体验示例项目」调用 openDemoProject 并在隔离目录打开工作区', async () => {
  const env = installDomEnv('#/');
  try {
    let demoOpenCalls = 0;
    const adopted: unknown[] = [];
    env.win.stonemarkDesktop = {
      listProjects: async () => [],
      listArchivedProjects: async () => [],
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
      openDemoProject: async () => {
        demoOpenCalls += 1;
        return {
          workspaceId: 'ws-orders-demo-copy',
          name: '订单管理示例',
          directory: '/tmp/userData/demo-projects/orders-r17',
          context: { kind: 'workspace', workspaceId: 'ws-orders-demo-copy' },
          index: { pages: [] },
        };
      },
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({}),
      adoptWorkspace: async (opened: unknown) => { adopted.push(opened); },
    };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const projectsMod = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href);
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const cleanups: Array<() => void> = [];
    await homeMod.mountHome(env.root, {}, {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick();

    assert.equal(env.root.querySelector('.c-home-empty-banner'), null, '首页不应再渲染 .c-home-empty-banner 引导横幅');
    assert.equal(env.root.querySelector('[data-home-demo-launch]'), null, '首页不再保留体验示例项目按钮');
    assert.equal(env.root.querySelector('[data-home-open-project]'), null, '首页不再保留打开本地目录按钮');
    for (const fn of cleanups) fn();

    // 「体验示例项目」入口位于「项目」页顶栏，点击应调用 openDemoProject() 并进入工作台
    env.locationObj.hash = '#/projects';
    await projectsMod.mountProjectsList(env.root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams(),
    });
    await tick();

    const demoBtn = env.root.querySelector('[data-projects-launch-demo]');
    assert.ok(demoBtn, '项目页顶栏应展示体验示例项目入口');
    assert.doesNotMatch(demoBtn!.textContent, /orders-r17/u, '示例入口文案不应暴露 orders-r17 目录名');
    demoBtn!.click();
    await tick(8);

    assert.equal(demoOpenCalls, 1, '点击体验示例项目应调用 window.stonemarkDesktop.openDemoProject()');
    assert.equal(adopted.length, 1, '打开演示项目后应调用 adoptWorkspace');
    assert.equal(env.locationObj.hash, '#/workbench', '打开演示项目后应直接进入工作台');

    // 静态确认 preload.cjs 与 main.ts 在 userData 隔离副本中初始化并美化演示名，不污染安装包或仓库源码目录
    const preloadSrc = readFileSync('src/desktop/preload.cjs', 'utf8');
    const mainSrc = readFileSync('src/desktop/main.ts', 'utf8');
    assert.match(preloadSrc, /openDemoProject:\(\)=>ipcRenderer\.invoke\('d03:open-demo-project'\)/u);
    assert.match(preloadSrc, /restoreCanvasTransform:\(input\)=>ipcRenderer\.invoke\('d06:canvas-restore-transform',input\)/u);
    assert.match(mainSrc, /ipcMain\.handle\('d03:open-demo-project'/u);
    assert.match(mainSrc, /path\.join\(app\.getPath\('userData'\),\s*'demo-projects',\s*'orders-r17'\)/u);
    assert.match(mainSrc, /rawManifest\.name\s*=\s*'订单管理示例'/u);
  } finally {
    env.restore();
  }
});

test('P2 设置页无项目可预配 AI 宿主并弹出底部「未保存更改」悬浮条支持放弃与保存', async () => {
  const env = installDomEnv('#/settings');
  try {
    env.win.stonemarkDesktop = {
      getThemePreference: async () => 'light',
      getLocalePreference: async () => 'zh-CN',
      getAppPreferences: async () => ({ defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: 'codex' }),
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
      setAppPreferences: async (v: unknown) => v,
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'empty' }, workspaceId: null }),
      subscribe: () => () => {},
    };

    const settingsMod = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    const cleanups: Array<() => void> = [];
    await settingsMod.mountSettings(env.root, {}, {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(8);

    // 切换到 AI 接入页签（无项目下不禁用）
    const aiTab = env.root.querySelectorAll('[role="tab"]').find((el) => el.textContent.includes('AI'));
    assert.ok(aiTab, '设置页应包含 AI 接入页签');
    aiTab!.click();
    await tick(8);

    const cmdInput = env.root.querySelector('[data-settings-host-cmd]')!;
    const diagBtn = env.root.querySelector('[data-settings-run-diagnose]')!;
    const dirtyBar = env.root.querySelector('[data-settings-dirty-bar]')!;
    assert.ok(cmdInput && !cmdInput.disabled, '无项目时仍应允许预填宿主启动命令');
    assert.ok(diagBtn && !diagBtn.disabled, '无项目时仍应允许运行连接诊断');
    assert.equal(dirtyBar.classList.contains('c-show'), false, '初始无脏数据时未保存底栏应隐藏');

    // 修改命令触发未保存悬浮条
    cmdInput.value = '/usr/local/bin/codex';
    cmdInput.dispatchEvent({ type: 'input' });
    await tick();
    assert.equal(dirtyBar.classList.contains('c-show'), true, '修改表单后底部未保存悬浮条应平滑滑出');

    // 点击「放弃」恢复快照并隐藏底栏
    env.root.querySelector('[data-settings-dirty-discard]')!.click();
    await tick();
    assert.equal(cmdInput.value, '', '点击放弃应还原启动命令快照');
    assert.equal(dirtyBar.classList.contains('c-show'), false, '放弃后未保存悬浮条应隐藏');

    // 再次修改并点击「保存更改」
    cmdInput.value = '/opt/homebrew/bin/codex';
    cmdInput.dispatchEvent({ type: 'input' });
    await tick();
    assert.equal(dirtyBar.classList.contains('c-show'), true);
    env.root.querySelector('[data-settings-dirty-save]')!.click();
    await tick(8);
    assert.equal(dirtyBar.classList.contains('c-show'), false, '保存后未保存悬浮条应自动收起');

    // 运行无项目连接诊断
    diagBtn.click();
    await tick(8);
    assert.match(env.root.textContent, /本机服务已就绪/u);

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('P2 问题详情页支持局部无刷追加评论（Ctrl+Enter）与草稿态就地内联编辑保存', async () => {
  const env = installDomEnv('#/issues/rev-draft-1');
  try {
    let getIssueCalls = 0;
    const savedEdits: any[] = [];
    const addedComments: string[] = [];

    const baseDraft = {
      version: 1,
      fields: { expected: '按钮间距太窄', actual: '仅有 4px', severity: 'normal', reproduction: '打开订单列表' },
      evidence: { pageId: 'orders.list', path: 'modules/orders/list.html' },
      attachments: [],
    };
    env.win.stonemarkDesktop = {
      getReviewVerification: async () => {
        getIssueCalls += 1;
        return {
          item: {
            reviewId: 'rev-draft-1',
            status: 'draft',
            draft: baseDraft,
            comments: [{ commentId: 'c1', text: '初始备注', createdAt: '2026-12-16T08:00:00.000Z' }],
            history: [],
          },
          sourceDraft: baseDraft,
          reviewRevisionId: null,
          batchId: null,
          revisions: [],
        };
      },
      getFeedbackEvidence: async () => null,
      openReviewDraft: async () => ({ editorId: 'ed-inline-1', draft: { attachments: [] } }),
      saveReviewDraft: async (input: any) => {
        savedEdits.push(input);
        return { reviewId: 'rev-draft-1', fields: input.fields };
      },
      endReview: async () => true,
      commentFeedbackIssue: async (_id: string, text: string) => {
        addedComments.push(text);
        return { commentId: 'c2', text, createdAt: '2026-12-17T09:00:00.000Z' };
      },
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ workspaceId: 'ws-1', context: { kind: 'workspace', workspaceId: 'ws-1' }, index: { pages: [] } }),
    };
    env.win.stonemarkReview = { refresh: async () => {} };

    const issueMod = await import(pathToFileURL(path.resolve('src/desktop/views/issue.js')).href);
    const cleanups: Array<() => void> = [];
    await issueMod.mountIssue(env.root, { id: 'rev-draft-1' }, {
      isCurrent: () => true,
      search: new URLSearchParams(),
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(8);
    assert.equal(getIssueCalls, 1);

    // 1. 草稿就地内联编辑
    const editBtn = env.root.querySelector('[data-issue-edit-draft]')!;
    assert.ok(editBtn, '草稿态应提供内联编辑按钮');
    editBtn.click();
    const editBox = env.root.querySelector('[data-issue-inline-edit]')!;
    assert.equal(editBox.hidden, false);
    const expectedInput = editBox.querySelector('input')!;
    expectedInput.value = '按钮间距调整为 12px';
    env.root.querySelector('[data-issue-save-draft]')!.click();
    await tick(8);

    assert.equal(savedEdits.length, 1);
    assert.equal(savedEdits[0].fields.expected, '按钮间距调整为 12px');
    assert.equal(getIssueCalls, 1, '内联保存草稿不得递归重挂整个问题详情页');
    assert.match(env.root.querySelector('h1')!.textContent, /按钮间距调整为 12px/u);

    // 2. Ctrl+Enter 快捷发送评论并局部无刷追加
    const commentBox = env.root.querySelector('textarea[placeholder*="讨论"], textarea[aria-label*="评论"], .c-comments textarea')
      || env.root.querySelectorAll('textarea').at(-1)!;
    assert.ok(commentBox, '应存在评论输入框');
    commentBox.value = '请同时检查移动端断点';
    commentBox.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, metaKey: false });
    await tick(8);

    assert.deepEqual(addedComments, ['请同时检查移动端断点']);
    assert.equal(getIssueCalls, 1, '发送评论后不得递归重挂整个页面');
    assert.match(env.root.querySelector('.c-comment-list')!.textContent, /请同时检查移动端断点/u);

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('P2 浏览↔标注无缝舞台切换（预捕首帧直出 + 按 V 切回平滑恢复缩放与平移）与首次评审 3 步轻引导卡', async () => {
  const env = installDomEnv('#/workbench');
  try {
    const ops: string[] = [];
    const restoreCalls: any[] = [];
    let currentVp = {
      mode: 'desktop',
      width: 1440,
      height: 900,
      zoom: 'fit',
      displayScale: 1.5,
      isCustomZoom: true,
      panX: 60,
      panY: -30,
      isPanned: true,
      handMode: false,
      artboardRect: { x: 20, y: 10, width: 2160, height: 1350 },
    };
    let issuesList: any[] = [];
    let batchesList: any[] = [];

    env.win.stonemarkDesktop = {
      platform: 'darwin',
      setProductSurface: async () => true,
      previewViewport: async () => currentVp,
      onPreviewViewport: () => () => {},
      onProductPreviewSignal: () => () => {},
      onCanvasContextAction: () => () => {},
      stepCanvasZoom: async (action: string) => {
        ops.push(`stepZoom:${action}`);
        currentVp = { ...currentVp, displayScale: 1.75, isCustomZoom: true };
        return currentVp;
      },
      restoreCanvasTransform: async (input: any) => {
        restoreCalls.push(input);
        currentVp = { ...currentVp, displayScale: input.scale, isCustomZoom: input.isCustomZoom, panX: input.panX, panY: input.panY, isPanned: Boolean(input.panX || input.panY) };
        return currentVp;
      },
      verifyCanvasState: async () => {
        ops.push('verifyCanvasState');
        return { viewVisible: true, viewRect: { x: 0, y: 0, width: 1000, height: 600 } };
      },
      beginReview: async (mode: string) => {
        ops.push(`beginReview:${mode}`);
        return {
          editorId: 'seamless-ed-1',
          mode,
          captureEvidence: { revisionId: 'R1', scenarioId: 'review-failure', viewport: { width: 1440, height: 900 } },
          image: { dataUrl: 'data:image/png;base64,SEAMLESS_FRAME', width: 1440, height: 900 },
          candidates: [{ id: 'c-1', kind: 'element', label: '提交按钮', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }],
        };
      },
      endReview: async (id: string) => { ops.push(`endReview:${id}`); return true; },
      listFeedbackIssues: async () => ({ items: [...issuesList], nextOffset: null }),
      listFeedbackBatches: async () => ({ items: [...batchesList], nextOffset: null }),
      openPage: async () => true,
    };

    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-seamless',
        context: { kind: 'workspace', workspaceId: 'ws-seamless' },
        index: {
          project: { name: '订单演示', entryPageId: 'orders.list' },
          pages: [
            { pageId: 'orders.list', name: '订单列表', path: 'modules/orders/list.html', status: 'present' },
            { pageId: 'orders.detail', name: '订单详情', path: 'modules/orders/detail.html', status: 'present' },
          ],
        },
        preview: { workspaceId: 'ws-seamless', revisionId: 'R1', pageId: 'orders.list', pagePath: 'modules/orders/list.html', scenarioId: null },
        history: { revisions: [{ revisionId: 'R1' }], baseline: { revisionId: 'R1' } },
      }),
      subscribe: () => () => {},
      bindCanvas: async (slot: unknown) => { ops.push(slot ? 'bindCanvas:slot' : 'bindCanvas:null'); },
      flushCanvasBounds: async () => {},
    };

    env.win.stonemarkReviewCanvas = {
      suspend: async () => { ops.push('canvas:suspend'); },
      restore: async () => { ops.push('canvas:restore'); },
    };

    const { mountWorkbench } = await import(pathToFileURL(path.resolve('src/desktop/views/workbench.js')).href);
    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href);

    // Part A: 首次进入工作台 -> 验证 3 步轻引导卡位于右侧栏（不遮挡画布）及自动勾亮闭环
    let wbActive = true;
    const wbCleanups: Array<() => void> = [];
    // 先将初始 viewport 设为未缩放，验证步骤 1 初始未完成
    const savedVp = { ...currentVp };
    currentVp = { ...currentVp, displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false };
    mountWorkbench(env.root, {}, { isCurrent: () => wbActive, cleanup: (fn: () => void) => wbCleanups.push(fn) });
    await tick(8);

    const onboardingCard = env.root.querySelector('.c-wb-right [data-onboarding-card]');
    assert.ok(onboardingCard, '首次评审引导卡应停靠在右侧栏安全区（不被画布 WebContentsView 遮挡）');
    assert.equal(env.root.querySelector('.c-stage [data-onboarding-card]'), null, '引导卡不得叠加在画布舞台区域');
    assert.equal(onboardingCard!.querySelector('[data-onboarding-progress]')!.textContent, '0/3');

    // Step 1: 缩放画布自动勾亮
    env.root.querySelector('[data-canvas-zoom="in"]')!.click();
    await tick(6);
    assert.equal(env.root.querySelector('[data-onboarding-step="browse"]')!.getAttribute('data-done'), 'true');
    assert.equal(env.root.querySelector('[data-onboarding-progress]')!.textContent, '1/3');

    // Step 2 & Step 3: 出现草稿和交接记录后自动勾亮并展示庆祝态
    issuesList = [{ reviewId: 'r-1', status: 'draft', draft: { version: 1, fields: { expected: '调整边距' } } }];
    env.win.dispatchEvent(new (globalThis as any).Event('stonemark:issues-updated'));
    await tick(8);
    assert.equal(env.root.querySelector('[data-onboarding-step="annotate"]')!.getAttribute('data-done'), 'true');
    assert.equal(env.root.querySelector('[data-onboarding-progress]')!.textContent, '2/3');

    batchesList = [{ batchId: 'b-1' }];
    env.win.dispatchEvent(new (globalThis as any).Event('stonemark:issues-updated'));
    await tick(8);
    assert.equal(env.root.querySelector('[data-onboarding-step="handoff"]')!.getAttribute('data-done'), 'true');
    assert.equal(env.root.querySelector('[data-onboarding-progress]')!.textContent, '3/3');
    assert.ok(env.root.querySelector('[data-onboarding-complete]'), '三步全完成应展示轻盈庆祝完成态');

    // 一键关闭并持久化到 stonemark.onboarding.v1
    env.root.querySelector('[data-onboarding-finish]')!.click();
    assert.equal(env.root.querySelector('[data-onboarding-card]'), null, '关闭后应立即移除引导卡');
    const persisted = JSON.parse(env.storage.get('stonemark.onboarding.v1') || '{}');
    assert.equal(persisted.dismissed, true);

    // Part B: 浏览 -> 标注无缝舞台切换（卸载前预捕 + 首帧直出 + 跳过轮询）
    // 先把工作台视口同步到 150% + 平移 (60, -30)
    wbActive = false;
    for (const fn of wbCleanups.splice(0)) fn();
    currentVp = { ...savedVp };
    wbActive = true;
    mountWorkbench(env.root, {}, { isCurrent: () => wbActive, cleanup: (fn: () => void) => wbCleanups.push(fn) });
    await tick(8);
    assert.equal(env.root.querySelector('[data-onboarding-card]'), null, '已关闭引导后再次进入工作台不再弹出');

    ops.length = 0;
    // 在工作台点击「标注」
    env.root.querySelector('[data-wb-mode="annotate"]')!.click();
    await tick(8);
    assert.equal(env.locationObj.hash, '#/workbench/annotate', '应导航到标注路由');
    assert.ok(env.win.__stonemarkStageHandoff?.captured?.image?.dataUrl?.includes('SEAMLESS_FRAME'), '卸载前应预捕当前画面到舞台交接上下文');
    assert.deepEqual(ops, ['beginReview:annotate'], '点击标注时应直接预捕，无需多余轮询');

    // 卸载工作台，立即挂载标注页
    wbActive = false;
    for (const fn of wbCleanups.splice(0)) fn();
    ops.length = 0;

    let annActive = true;
    const annCleanups: Array<() => void> = [];
    await mountAnnotate(env.root, {}, {
      isCurrent: () => annActive,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => annCleanups.push(fn),
    });
    await tick(8);

    assert.ok(env.root.querySelector('.c-annotate-view.c-stage-seamless'), '标注页应命中无缝首帧直出模式');
    assert.equal(env.root.querySelector('.c-annotate-image')?.src, 'data:image/png;base64,SEAMLESS_FRAME', '标注页首帧应直接渲染预捕画面');
    assert.equal(ops.includes('verifyCanvasState'), false, '无缝交接应跳过 verifyCanvasState 轮询等待');
    assert.equal(ops.includes('bindCanvas:slot'), false, '无缝交接应跳过重复 bindCanvas(shot)');
    assert.equal(ops.filter((op) => op.startsWith('beginReview')).length, 0, '无缝交接不应重复调用 beginReview');

    // Part C: 在标注页按 V 键平滑切回浏览并恢复原缩放与平移
    env.doc.dispatchEvent({ type: 'keydown', key: 'v', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });
    await tick(8);
    assert.equal(env.locationObj.hash, '#/workbench', '在标注页按 V 应平滑切回浏览模式');
    assert.equal(env.win.__stonemarkStageHandoff?.direction, 'to-workbench', '退出标注应写入回程舞台上下文');

    annActive = false;
    for (const fn of annCleanups.splice(0)) fn();

    // 重新挂载工作台，验证首帧与主进程同步恢复原 150% 缩放与 (60, -30) 平移
    wbActive = true;
    const wbCleanups2: Array<() => void> = [];
    mountWorkbench(env.root, {}, { isCurrent: () => wbActive, cleanup: (fn: () => void) => wbCleanups2.push(fn) });
    assert.equal(env.root.querySelector('[data-canvas-zoom="reset"]')!.textContent, '150%', '切回工作台首帧即应恢复 150% 缩放倍率');
    await tick(8);
    assert.equal(restoreCalls.length, 1, '切回工作台应调用 restoreCanvasTransform 同步恢复缩放与平移');
    assert.deepEqual(restoreCalls[0], { scale: 1.5, isCustomZoom: true, panX: 60, panY: -30, handMode: false });

    wbActive = false;
    for (const fn of wbCleanups2) fn();
  } finally {
    env.restore();
  }
});
