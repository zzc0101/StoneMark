import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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
  id = '';
  name = '';
  type = '';
  value = '';
  title = '';
  placeholder = '';
  disabled = false;
  checked = false;
  selected = false;
  hidden = false;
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

  get children(): MiniNode[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get parentElement(): MiniNode | null { return this.parentNode; }
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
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

  setAttribute(name: string, val: string) {
    const str = String(val);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'type') this.type = str;
    if (name === 'title') this.title = str;
    if (name === 'placeholder') this.placeholder = str;
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name === 'placeholder') return this.placeholder || this.attrs.get('placeholder') || null;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.getAttribute(name) !== null; }

  append(...items: Array<MiniNode | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      if (typeof item === 'string') {
        const txt = new MiniNode('#text', 3);
        txt._text = item;
        txt.parentNode = this;
        this.childNodes.push(txt);
      } else if (item.tagName === '#FRAGMENT') {
        for (const c of [...item.childNodes]) {
          c.parentNode = this;
          this.childNodes.push(c);
        }
        item.childNodes = [];
      } else {
        item.remove();
        item.parentNode = this;
        this.childNodes.push(item);
      }
    }
  }

  prepend(...items: Array<MiniNode | string | null | undefined>) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item == null) continue;
      const node = typeof item === 'string'
        ? (() => { const t = new MiniNode('#text', 3); t._text = item; return t; })()
        : item;
      node.remove();
      node.parentNode = this;
      this.childNodes.unshift(node);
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
      target: this as MiniNode,
      currentTarget: this as MiniNode,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...ev,
    };
    let cursor: MiniNode | null = this;
    while (cursor) {
      event.currentTarget = cursor;
      const propHandler = (cursor as any)[`on${event.type}`];
      if (typeof propHandler === 'function') propHandler(event);
      for (const fn of [...(cursor.listeners.get(event.type) || [])]) fn(event);
      cursor = cursor.parentNode;
    }
    return !event.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {
    this.focused = true;
    if (globalThis.document) (globalThis.document as any).activeElement = this;
  }

  scrollIntoView() {}

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    if (selector.includes(',')) return selector.split(',').some((s) => this.matches(s.trim()));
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
      const id = /^#([a-z0-9_-]+)/i.exec(rest);
      if (id) {
        if (this.id !== id[1]) return false;
        rest = rest.slice(id[0].length);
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

  querySelectorAll(selector: string): MiniNode[] {
    const segments = selector.trim().split(/\s+/u).filter(Boolean);
    if (segments.length > 1) {
      let current: MiniNode[] = [this];
      for (const seg of segments) {
        const next: MiniNode[] = [];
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
    const out: MiniNode[] = [];
    const walk = (n: MiniNode) => {
      for (const c of n.children) {
        if (c.matches(single)) out.push(c);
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

function createDomEnv(initialHash = '#/') {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'location', 'history', 'localStorage', 'requestAnimationFrame', 'CustomEvent', 'Event'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const html = new MiniNode('html');
  const body = new MiniNode('body');
  const ui = new MiniNode('div');
  ui.className = 'c-ui';
  ui.dataset.theme = 'light';
  const app = new MiniNode('div');
  app.className = 'c-app';
  const root = new MiniNode('div');
  app.append(root);
  ui.append(app);
  body.append(ui);
  html.append(body);

  const storage = new Map<string, string>();
  const locationObj = { pathname: '/shell.html', search: '', hash: initialHash };
  const winListeners = new Map<string, Array<(ev: any) => void>>();

  const doc: {
    documentElement: MiniNode;
    body: MiniNode;
    activeElement: MiniNode;
    createElement: (tag: string) => MiniNode;
    createElementNS: (_ns: string, tag: string) => MiniNode;
    createTextNode: (text: string) => MiniNode;
    createDocumentFragment: () => MiniNode;
    querySelector: (sel: string) => MiniNode | null;
    querySelectorAll: (sel: string) => MiniNode[];
    addEventListener: () => void;
    removeEventListener: () => void;
  } = {
    documentElement: html,
    body,
    activeElement: body,
    createElement: (tag: string) => new MiniNode(tag),
    createElementNS: (_ns: string, tag: string) => new MiniNode(tag),
    createTextNode: (text: string) => { const t = new MiniNode('#text', 3); t._text = String(text ?? ''); return t; },
    createDocumentFragment: () => new MiniNode('#FRAGMENT'),
    querySelector: (sel: string) => html.querySelector(sel),
    querySelectorAll: (sel: string) => html.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    document: doc,
    location: locationObj,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, String(v)); },
      removeItem: (k: string) => { storage.delete(k); },
    },
    history: {
      length: 2,
      pushState(_s: unknown, _t: string, url: string) {
        const idx = url.indexOf('#');
        locationObj.hash = idx >= 0 ? url.slice(idx) : '';
      },
      replaceState(_s: unknown, _t: string, url: string) {
        const idx = url.indexOf('#');
        locationObj.hash = idx >= 0 ? url.slice(idx) : '';
      },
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
    stonemarkDesktop: { platform: 'darwin' },
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: MiniNode,
    HTMLElement: MiniNode,
    Element: MiniNode,
    location: locationObj,
    history: win.history,
    localStorage: win.localStorage,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
  });

  return {
    html,
    body,
    ui,
    app,
    root,
    doc,
    win,
    locationObj,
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

test('全局搜索弹窗（⌘K）Spotlight 现代结构：大输入栏、4 分段标签与 Tab 循环、清空按钮、分类图标块、无旧文案与键帽底栏', async () => {
  const env = createDomEnv('#/');
  try {
    let themeToggled = 0;
    env.win.stonemarkTheme = {
      toggle: () => {
        themeToggled += 1;
        env.ui.dataset.theme = env.ui.dataset.theme === 'dark' ? 'light' : 'dark';
      },
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-demo',
        context: { kind: 'workspace', workspaceId: 'ws-demo' },
        index: {
          project: { name: '电商结算原型', modules: [{ id: 'm1', name: '订单' }] },
          pages: [{ pageId: 'orders.list', name: '订单列表', path: 'orders/list.html', moduleId: 'm1', status: 'present' }],
        },
        preview: { workspaceId: 'ws-demo', revisionId: 'R1', pageId: 'orders.list' },
      }),
    };

    const paletteMod = await import(pathToFileURL(path.resolve('src/desktop/ui/palette.js')).href) as {
      setSources: (sources: Record<string, unknown>) => void;
      openPalette: (initialPrefix?: string) => Promise<void>;
      closePalette: (opts?: Record<string, unknown>) => boolean;
    };

    paletteMod.setSources({
      projects: [
        { workspaceId: 'ws-demo', name: '电商结算原型', path: '/Users/demo/checkout', active: true },
        { workspaceId: 'ws-crm', name: '客户工作台', path: '/Users/demo/crm', active: false },
      ],
      issues: [
        { id: 'rev-1', workspaceId: 'ws-demo', projectName: '电商结算原型', title: '确认按钮右对齐偏差', status: 'readyForReview', pageName: '订单列表' },
      ],
    });

    await paletteMod.openPalette();
    const overlay = env.doc.querySelector('.c-cmdk')!;
    assert.ok(overlay && !overlay.hidden, '打开后命令面板应可见');

    // 1. 顶部大输入栏：放大镜、placeholder、清空按钮（初始隐藏）、语义化关闭图标按钮（不再渲染 Esc 键帽）
    assert.ok(overlay.querySelector('.c-cmdk-input-row .c-cmdk-search-icon svg'), '顶部输入栏左侧应有放大镜图标');
    const input = overlay.querySelector('.c-cmdk-input')!;
    assert.equal(input.getAttribute('placeholder'), '搜索项目、评审问题或输入快捷操作…');
    const clearBtn = overlay.querySelector('[data-cmdk-clear]')!;
    assert.equal(clearBtn.hidden, true, '空输入时圆形清空按钮应隐藏');
    assert.equal(overlay.querySelector('kbd.c-cmdk-esc'), null, '右上角不应再渲染 kbd.c-cmdk-esc');
    assert.equal(overlay.querySelector('[data-cmdk-esc]'), null, '右上角不应再残留 data-cmdk-esc');
    assert.doesNotMatch(overlay.querySelector('.c-cmdk-input-row')!.textContent, /Esc/u, '顶部输入栏不应再出现 Esc 文字');
    const closeBtn = overlay.querySelector('button.c-cmdk-close[data-cmdk-close]')!;
    assert.ok(closeBtn, '右上角应渲染语义化关闭图标按钮 button.c-cmdk-close[data-cmdk-close]');
    assert.equal(closeBtn.type, 'button');
    assert.equal(closeBtn.getAttribute('aria-label'), '关闭');
    assert.equal(closeBtn.getAttribute('data-tooltip'), '关闭');
    const closeIcon = closeBtn.querySelector('svg[data-icon="close"]')!;
    assert.ok(closeIcon, '关闭按钮内部应渲染线性关闭 SVG 图标');
    assert.equal(closeIcon.getAttribute('width'), '14');
    assert.equal(closeIcon.getAttribute('height'), '14');

    // 点击关闭按钮应关闭面板；重新打开后按 Escape 键盘快捷键仍可关闭
    closeBtn.click();
    assert.equal(overlay.hidden, true, '点击关闭图标按钮应关闭搜索面板');
    await paletteMod.openPalette();
    assert.equal(overlay.hidden, false, '重新打开后搜索面板应再次可见');
    overlay.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(overlay.hidden, true, '按键盘 Escape 键仍应正常关闭搜索面板');
    await paletteMod.openPalette();
    assert.equal(overlay.hidden, false);

    // 2. 4 个现代分类分段标签：全部 / 项目 / 问题 / 快捷操作（同时保留 data-cmdk-prefix 兼容）
    const tabs = overlay.querySelectorAll('.c-cmdk-tab');
    assert.deepEqual(tabs.map((b) => b.textContent), ['全部', '项目', '问题', '快捷操作']);
    assert.deepEqual(tabs.map((b) => b.dataset.cmdkTab), ['all', 'projects', 'issues', 'commands']);
    assert.ok(overlay.querySelector('[data-cmdk-prefix=">"]'), '应保留 > 前缀兼容标记');
    assert.ok(overlay.querySelector('[data-cmdk-prefix="#"]'), '应保留 # 前缀兼容标记');
    assert.ok(overlay.querySelector('[data-cmdk-prefix="@"]'), '应保留 @ 前缀兼容标记');

    // Tab 键循环切换：全部 -> 项目 -> 问题 -> 快捷操作 -> 全部
    overlay.dispatchEvent({ type: 'keydown', key: 'Tab' });
    assert.equal(tabs[1]!.getAttribute('aria-selected'), 'true', '按一次 Tab 应切到「项目」');
    assert.ok(overlay.querySelectorAll('.c-cmdk-item').some((el) => el.textContent.includes('客户工作台')));
    assert.ok(!overlay.querySelectorAll('.c-cmdk-item').some((el) => el.textContent.includes('确认按钮右对齐偏差')));

    overlay.dispatchEvent({ type: 'keydown', key: 'Tab' });
    assert.equal(tabs[2]!.getAttribute('aria-selected'), 'true', '再按 Tab 应切到「问题」');
    assert.equal(overlay.querySelectorAll('.c-cmdk-item').length, 1);
    assert.match(overlay.querySelector('.c-cmdk-item')!.textContent, /确认按钮右对齐偏差/u);

    overlay.dispatchEvent({ type: 'keydown', key: 'Tab' });
    assert.equal(tabs[3]!.getAttribute('aria-selected'), 'true', '再按 Tab 应切到「快捷操作」');
    const commandText = overlay.querySelector('.c-cmdk-list')!.textContent;
    assert.match(commandText, /打开本地原型目录/u);
    assert.match(commandText, /切换浅色 \/ 深色外观/u);
    assert.match(commandText, /立即切换当前窗口的浅色或深色外观/u);
    assert.match(commandText, /前往系统设置/u);
    assert.doesNotMatch(commandText, /宣纸浅色|深松墨|状态与异常|只读评审/u, '必须彻底清除过时主题副文案与内部调试视图');

    // 3. 底层 > / # / @ 前缀输入仍完全兼容 + 圆形清空按钮联动
    input.value = '#对齐';
    input.dispatchEvent({ type: 'input' });
    assert.equal(clearBtn.hidden, false, '输入内容后应展示圆形清空按钮');
    assert.equal(tabs[2]!.getAttribute('aria-selected'), 'true', '输入 # 前缀应自动高亮「问题」分类');
    assert.equal(overlay.querySelectorAll('.c-cmdk-item').length, 1);
    assert.ok(overlay.querySelector('.c-cmdk-mark')?.textContent === '对齐', '搜索词应高亮显示');

    // 点击清空按钮恢复空输入并保持焦点
    clearBtn.click();
    assert.equal(input.value, '');
    assert.equal(clearBtn.hidden, true);
    assert.equal(env.doc.activeElement, input, '点击清空按钮后应保持输入框焦点');

    // 输入 @ 兼容原型页面过滤
    input.value = '@订单列表';
    input.dispatchEvent({ type: 'input' });
    assert.equal(overlay.querySelectorAll('.c-cmdk-item').length, 1);
    assert.match(overlay.querySelector('.c-cmdk-item')!.textContent, /订单列表/u);

    // 4. 结果行左侧 32x32 图标块 + 右侧胶囊 + 选中行回车提示箭头
    const firstItem = overlay.querySelector('.c-cmdk-item')!;
    assert.ok(firstItem.querySelector('.c-cmdk-icon-box svg'), '结果行应包含左侧分类图标块');
    assert.ok(firstItem.querySelector('.c-cmdk-pill'), '结果行应包含右侧语义胶囊');
    assert.equal(firstItem.querySelector('.c-cmdk-enter-hint')?.textContent, '↵', '结果行应包含回车引导箭头');

    // 5. 快捷操作真实可执行：切换外观、前往系统设置、打开本地原型目录
    input.value = '>外观';
    input.dispatchEvent({ type: 'input' });
    overlay.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.equal(themeToggled, 1, '回车执行切换浅色/深色外观应触发 stonemarkTheme.toggle()');
    assert.equal(env.ui.dataset.theme, 'dark');

    await paletteMod.openPalette('>');
    const settingsItem = overlay.querySelectorAll('.c-cmdk-item').find((el) => el.textContent.includes('前往系统设置'));
    assert.ok(settingsItem);
    settingsItem!.click();
    assert.equal(env.locationObj.hash, '#/settings', '点击「前往系统设置」应跳转 /settings');

    await paletteMod.openPalette('>');
    const openLocalItem = overlay.querySelectorAll('.c-cmdk-item').find((el) => el.textContent.includes('打开本地原型目录'));
    assert.ok(openLocalItem);
    openLocalItem!.click();
    assert.equal(env.locationObj.hash, '#/import', '点击「打开本地原型目录」应跳转 /import');

    // 6. 底栏精致 kbd 键帽
    const footKbds = overlay.querySelectorAll('.c-cmdk-foot kbd').map((k) => k.textContent);
    assert.deepEqual(footKbds, ['↑', '↓', '↵', 'Tab']);
    const footText = overlay.querySelector('.c-cmdk-foot')!.textContent;
    assert.match(footText, /选择/u);
    assert.match(footText, /打开/u);
    assert.match(footText, /切分类/u);
  } finally {
    env.restore();
  }
});

test('统一页内 searchInput 组件、项目页与问题看板替换集成：放大镜、一键清空保持焦点与实时过滤', async () => {
  const env = createDomEnv('#/projects');
  try {
    const { searchInput } = await import(pathToFileURL(path.resolve('src/desktop/ui/components.js')).href) as {
      searchInput: (opts?: Record<string, unknown>) => MiniNode & {
        input: MiniNode;
        clearButton: MiniNode;
        getValue: () => string;
        setValue: (v: string, opts?: Record<string, unknown>) => void;
      };
    };

    const events: string[] = [];
    const box = searchInput({
      placeholder: '搜索测试…',
      ariaLabel: '搜索测试',
      onInput: (val: string) => events.push(val),
    });
    env.root.append(box);

    assert.ok(box.querySelector('.c-search-box-icon svg'), '应渲染左侧放大镜图标');
    assert.equal(box.clearButton.hidden, true, '空内容时清空按钮应隐藏');

    box.input.value = '订单';
    box.input.dispatchEvent({ type: 'input' });
    assert.equal(box.clearButton.hidden, false, '有输入时清空按钮应自动显示');
    assert.equal(box.classList.contains('c-has-value'), true);
    assert.deepEqual(events, ['订单']);

    // 点击清空按钮同步触发 onInput('') 并保持焦点
    box.clearButton.click();
    assert.equal(box.getValue(), '');
    assert.equal(box.clearButton.hidden, true);
    assert.equal(env.doc.activeElement, box.input, '清空后应保持输入框焦点');
    assert.deepEqual(events, ['订单', '']);

    // 项目页接入统一 searchInput
    env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: null }) };
    env.win.stonemarkDesktop = {
      listProjects: async () => [
        { workspaceId: 'ws-1', name: '订单管理系统', state: 'available', lastOpenedAt: '2026-12-23T08:00:00.000Z' },
        { workspaceId: 'ws-2', name: '数据看板原型', state: 'available', lastOpenedAt: '2026-12-22T08:00:00.000Z' },
      ],
      listArchivedProjects: async () => [],
      getGlobalOverview: async () => ({ projects: [] }),
      projectIndex: async () => ({ project: { modules: [] }, pages: [] }),
      listGlobalIssues: async () => ({
        projects: [{ workspaceId: 'ws-1', projectName: '订单管理系统' }],
        items: [
          {
            reviewId: 'r-1',
            workspaceId: 'ws-1',
            projectName: '订单管理系统',
            status: 'draft',
            updatedAt: '2026-12-23T08:00:00.000Z',
            draft: { version: 1, createdAt: '2026-12-23T08:00:00.000Z', fields: { expected: '表格列宽优化', severity: 'normal' }, evidence: { path: 'list.html' } },
          },
          {
            reviewId: 'r-2',
            workspaceId: 'ws-1',
            projectName: '订单管理系统',
            status: 'readyForReview',
            updatedAt: '2026-12-23T08:10:00.000Z',
            draft: { version: 1, createdAt: '2026-12-23T08:05:00.000Z', fields: { expected: '导航高亮修复', severity: 'high' }, evidence: { path: 'nav.html' } },
          },
        ],
      }),
    };

    const { mountProjectsList } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-list.js')).href) as any;
    await mountProjectsList(env.root, {}, { isCurrent: () => true, search: new URLSearchParams() });
    await tick(6);
    const projSearchBox = env.root.querySelector('.c-project-list-tools .c-search-box.c-projects-search')!;
    assert.ok(projSearchBox, '项目页应使用统一 searchInput 组件');
    const projInput = projSearchBox.querySelector('.c-search-box-input')!;
    const projClear = projSearchBox.querySelector('[data-search-clear]')!;
    projInput.value = '看板';
    projInput.dispatchEvent({ type: 'input' });
    assert.equal(env.root.querySelectorAll('.c-project-card').length, 1);
    assert.equal(projClear.hidden, false);
    projClear.click();
    assert.equal(env.root.querySelectorAll('.c-project-card').length, 2, '清空项目搜索后应恢复全部项目');

    // 问题看板接入统一 searchInput
    const { mountBoard } = await import(pathToFileURL(path.resolve('src/desktop/views/board.js')).href) as any;
    await mountBoard(env.root, {}, { isCurrent: () => true, search: new URLSearchParams(), signal: { aborted: false }, cleanup: () => {} });
    await tick(6);
    const boardSearchBox = env.root.querySelector('.c-board-tools .c-search-box.c-board-search')!;
    assert.ok(boardSearchBox, '问题看板应使用统一 searchInput 组件');
    const boardInput = boardSearchBox.querySelector('.c-search-box-input')!;
    const boardClear = boardSearchBox.querySelector('[data-search-clear]')!;
    boardInput.value = '列宽';
    boardInput.dispatchEvent({ type: 'input' });
    assert.equal(env.root.querySelectorAll('.c-icard').length, 1);
    assert.equal(boardClear.hidden, false);
    boardClear.click();
    assert.equal(env.root.querySelectorAll('.c-icard').length, 2, '清空看板搜索后应恢复全部问题');
  } finally {
    env.restore();
  }
});

test('侧栏搜索框样式 A（纯净浮起白胶囊）文案联动、暗色适配与页内 30px 对齐样式守卫', async () => {
  const env = createDomEnv('#/');
  try {
    const sidebar = new MiniNode('aside');
    const searchBtn = new MiniNode('button');
    searchBtn.setAttribute('data-search', '');
    searchBtn.className = 'c-cmdk-btn c-sidebar-search-btn';
    const labelSpan = new MiniNode('span');
    labelSpan.className = 'c-sidebar-search-label';
    labelSpan.textContent = '搜索';
    const kbd = new MiniNode('kbd');
    kbd.textContent = '⌘K';
    searchBtn.append(labelSpan, kbd);
    sidebar.append(searchBtn);

    const { createSidebarController } = await import(pathToFileURL(path.resolve('src/desktop/ui/sidebar.js')).href) as any;
    const ctrl = createSidebarController({
      host: env.ui,
      appRoot: env.app,
      sidebar,
      toggleBtn: new MiniNode('button'),
      moreBtn: new MiniNode('button'),
      onNavigate: () => {},
      onOpenKeyboardHelp: () => {},
      win: env.win,
      doc: env.doc,
      storage: env.win.localStorage,
    });

    assert.equal(labelSpan.textContent, '快速搜索…', '侧栏搜索框中文文案应升级为「快速搜索…」');
    assert.equal(searchBtn.dataset.searchStyle, 'pill-a');

    // 切换英文后联动更新
    env.html.dataset.locale = 'en-US';
    ctrl.refreshLabels();
    assert.equal(labelSpan.textContent, 'Quick search…', '英文模式下侧栏搜索框应自动同步为 Quick search…');
    ctrl.destroy();
  } finally {
    env.restore();
  }

  // 样式文件核心契约检查
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const projectsCss = readFileSync('src/desktop/styles/projects.css', 'utf8');
  const issuesCss = readFileSync('src/desktop/styles/issues.css', 'utf8');
  const settingsCss = readFileSync('src/desktop/styles/settings.css', 'utf8');

  // 侧栏搜索框样式 A：亮色纯白浮起胶囊 + 暗色半透明亮槽微高光 + 折叠态 36×36
  assert.match(appCss, /\.c-ui \.c-sidebar-search \.c-sidebar-search-btn\{[^}]*height:34px;[^}]*background:#FFFFFF;/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-sidebar \.c-sidebar-search \.c-sidebar-search-btn\{[^}]*background:rgba\(255,255,255,\.075\);[^}]*inset 0 1px 0 rgba\(255,255,255,\.09\)/u);
  assert.match(appCss, /\.c-ui \.c-app\.c-sidebar-collapsed \.c-sidebar-search \.c-sidebar-search-btn\{width:36px;height:36px;/u);

  // 全局搜索弹窗：52px 大输入栏、关闭图标按钮（无旧 .c-cmdk-esc）、无衬线副文案、32×32 分类图标块
  assert.match(appCss, /\.c-ui \.c-cmdk-input-row\{[^}]*height:52px;/u);
  assert.doesNotMatch(appCss, /\.c-cmdk-esc\b/u, 'app.css 不应再残留旧 .c-cmdk-esc 样式');
  assert.match(appCss, /\.c-ui \.c-cmdk-close\{[^}]*width:26px;height:26px;min-height:26px;[^}]*border:1px solid transparent;background:transparent;/u);
  assert.match(appCss, /\.c-ui \.c-cmdk-close \.c-svg-icon\{width:14px;height:14px\}/u);
  assert.match(appCss, /\.c-ui \.c-cmdk-close:hover\{[^}]*background:var\(--sidebar-fill\);border-color:var\(--line\);color:var\(--ink\)\}/u);
  assert.match(appCss, /\.c-ui \.c-cmdk-close:focus-visible\{[^}]*border-color:var\(--accent\);/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-cmdk-close:hover\{[^}]*background:rgba\(255,255,255,\.08\);border-color:var\(--line-2\);color:var\(--ink\)\}/u);
  assert.match(appCss, /\.c-ui \.c-cmdk-icon-box\{[^}]*width:32px;height:32px;/u);
  assert.match(appCss, /\.c-ui \.c-cmdk-item-sub\{[^}]*font-family:var\(--sans\);/u);
  assert.doesNotMatch(appCss, /\.c-ui \.c-cmdk-item-sub\{[^}]*font-family:var\(--mono\)/u, '结果副文案不应再使用生硬等宽字体');

  // 页内搜索框 30px 对齐与设置页归属横条 CSS 彻底清除
  assert.match(appCss, /\.c-ui \.c-search-box\{[^}]*height:30px;min-height:30px;/u);
  assert.match(projectsCss, /\.c-ui \.c-project-list-tools \.c-search-box\{[^}]*height:30px\}/u);
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-board-tools \.c-search-box\{[^}]*height:30px\}/u);
  assert.doesNotMatch(settingsCss, /\.c-settings-callout/u, 'settings.css 不应再残留归属提示横条样式');
});
