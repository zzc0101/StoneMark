import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const importDesktopModule = (rel: string) => import(pathToFileURL(path.resolve(rel)).href) as Promise<any>;

type Listener = (ev: any) => void;

class MockElement {
  tagName: string;
  nodeType: number;
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  listeners = new Map<string, Listener[]>();
  _text = '';
  _value = '';
  disabled = false;
  hidden = false;
  selected = false;
  focused = false;
  scrolledIntoView = 0;
  rect = { left: 100, top: 120, right: 260, bottom: 150, width: 160, height: 30 };

  constructor(tag: string, nodeType = 1) {
    this.tagName = tag.toUpperCase();
    this.nodeType = nodeType;
  }

  get className() { return this.attrs.get('class') || ''; }
  set className(v: string) { this.attrs.set('class', String(v || '')); }

  get id() { return this.attrs.get('id') || ''; }
  set id(v: string) {
    if (v) this.attrs.set('id', String(v));
    else this.attrs.delete('id');
  }

  get name() { return this.attrs.get('name') || ''; }
  set name(v: string) {
    if (v) this.attrs.set('name', String(v));
    else this.attrs.delete('name');
  }

  get isConnected() {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get firstChild() { return this.children[0] || null; }

  get value() {
    if (this.tagName === 'SELECT') {
      if (this._value !== '' || this.children.some((c) => c.tagName === 'OPTION' && c.value === '')) {
        return this._value;
      }
      const selectedOpt = this.children.find((c) => c.tagName === 'OPTION' && c.selected)
        || this.children.find((c) => c.tagName === 'OPTION');
      return selectedOpt ? selectedOpt.value : '';
    }
    return this._value;
  }
  set value(v: string) { this._value = String(v ?? ''); }

  get textContent(): string {
    if (this.nodeType === 3) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
    this.children = [];
  }

  get classList() {
    const getList = () => this.className.split(/\s+/).filter(Boolean);
    return {
      add: (...cls: string[]) => {
        const set = new Set(getList());
        for (const c of cls) if (c) set.add(c);
        this.className = [...set].join(' ');
      },
      remove: (...cls: string[]) => {
        const set = new Set(getList());
        for (const c of cls) set.delete(c);
        this.className = [...set].join(' ');
      },
      toggle: (c: string, force?: boolean) => {
        const set = new Set(getList());
        const next = force === undefined ? !set.has(c) : Boolean(force);
        if (next) set.add(c); else set.delete(c);
        this.className = [...set].join(' ');
        return next;
      },
      contains: (c: string) => getList().includes(c),
    };
  }

  setAttribute(k: string, v: string) {
    const val = String(v ?? '');
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
    if (k === 'disabled') this.disabled = true;
    if (k === 'hidden') this.hidden = true;
    if (k === 'selected') this.selected = true;
    this.attrs.set(k, val);
  }

  getAttribute(k: string): string | null {
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    return this.attrs.has(k) ? this.attrs.get(k)! : null;
  }

  hasAttribute(k: string): boolean {
    return this.getAttribute(k) !== null;
  }

  removeAttribute(k: string) {
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
    if (k === 'disabled') this.disabled = false;
    if (k === 'hidden') this.hidden = false;
    if (k === 'selected') this.selected = false;
    this.attrs.delete(k);
  }

  append(...nodes: Array<MockElement | string>) {
    for (const raw of nodes) {
      const node = typeof raw === 'string' ? new MockElement('#text', 3) : raw;
      if (typeof raw === 'string') node._text = raw;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }

  insertBefore(newNode: MockElement, refNode: MockElement | null) {
    if (newNode.parentNode) newNode.remove();
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    newNode.parentNode = this;
    if (idx < 0) this.children.push(newNode);
    else this.children.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild(child: MockElement) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: Array<MockElement | string>) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.removeChild(this);
  }

  contains(target: any): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), fn]);
  }

  removeEventListener(type: string, fn: Listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev: any) {
    const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
    try { if (!event.target) event.target = this; } catch { /* ignore */ }
    event.currentTarget = this;
    if (!event.preventDefault) event.preventDefault = () => {};
    if (!event.stopPropagation) event.stopPropagation = () => {};
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() { this.focused = true; }
  scrollIntoView() { this.scrolledIntoView += 1; }
  getBoundingClientRect() { return { ...this.rect }; }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    const parts = selector.trim().split(/\s+/);
    const matchSingle = (el: MockElement, sel: string): boolean => {
      let rest = sel;
      while (rest.length) {
        const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
        if (tag) {
          if (el.tagName !== tag[0].toUpperCase()) return false;
          rest = rest.slice(tag[0].length);
          continue;
        }
        const idMatch = /^#([a-z0-9_-]+)/i.exec(rest);
        if (idMatch) {
          if (el.id !== idMatch[1]) return false;
          rest = rest.slice(idMatch[0].length);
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

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const walk = (n: MockElement) => {
      for (const c of n.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installTestEnv() {
  const saved = new Map<string, unknown>();
  const keys = [
    'window', 'document', 'Node', 'HTMLElement', 'Element', 'localStorage',
    'CustomEvent', 'Event', 'MutationObserver', 'requestAnimationFrame',
  ];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new MockElement('html');
  const body = new MockElement('body');
  const ui = new MockElement('div');
  ui.className = 'c-ui';
  ui.dataset.theme = 'light';
  const overlayHost = new MockElement('div');
  overlayHost.className = 'c-ui';
  overlayHost.setAttribute('data-c-ui-overlays', '');
  body.append(ui, overlayHost);

  const docListeners = new Map<string, Listener[]>();
  const winListeners = new Map<string, Listener[]>();
  const storage = new Map<string, string>();

  const doc: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
    createTextNode: (text: string) => { const n = new MockElement('#text', 3); n._text = String(text ?? ''); return n; },
    createDocumentFragment: () => new MockElement('#fragment', 11),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (t: string, fn: Listener) => docListeners.set(t, [...(docListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: Listener) => docListeners.set(t, (docListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: any) => {
      if (!ev.preventDefault) ev.preventDefault = () => {};
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  const localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
    removeItem: (k: string) => { storage.delete(k); },
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    document: doc,
    localStorage,
    stonemarkDesktop: {},
    addEventListener: (t: string, fn: Listener) => winListeners.set(t, [...(winListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: Listener) => winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: any) => {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: MockElement,
    HTMLElement: MockElement,
    Element: MockElement,
    localStorage,
    MutationObserver: undefined,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; bubbles?: boolean; constructor(t: string, i?: { bubbles?: boolean }) { this.type = t; this.bubbles = i?.bubbles; } },
  });

  return {
    doc,
    win,
    body,
    ui,
    overlayHost,
    storage,
    restore() {
      for (const [k, v] of saved.entries()) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

test('computeFloatingPosition 自动处理上下翻转、左右防溢出与动态 maxHeight', async () => {
  const { computeFloatingPosition } = await importDesktopModule('src/desktop/ui/dropdown.js');

  // 1. 常规向下左对齐
  const normal = computeFloatingPosition({
    triggerRect: { left: 120, top: 80, right: 280, bottom: 110, width: 160, height: 30 },
    menuWidth: 180,
    menuHeight: 160,
    viewportWidth: 1440,
    viewportHeight: 900,
    preferredPlacement: 'bottom-start',
    matchTriggerWidth: true,
  });
  assert.equal(normal.placement, 'bottom-start');
  assert.equal(normal.left, 120);
  assert.equal(normal.top, 116);
  assert.equal(normal.minWidth, 160);

  // 2. 靠近底部时自动向上翻转
  const flipped = computeFloatingPosition({
    triggerRect: { left: 200, top: 840, right: 360, bottom: 870, width: 160, height: 30 },
    menuWidth: 180,
    menuHeight: 180,
    viewportWidth: 1440,
    viewportHeight: 900,
    preferredPlacement: 'bottom-start',
  });
  assert.equal(flipped.placement, 'top-start');
  assert.ok(flipped.top < 840, '翻转后弹层应在触发器上方');

  // 3. 靠近右边界时自动向内钳位不溢出
  const shifted = computeFloatingPosition({
    triggerRect: { left: 1360, top: 100, right: 1430, bottom: 130, width: 70, height: 30 },
    menuWidth: 220,
    menuHeight: 150,
    viewportWidth: 1440,
    viewportHeight: 900,
    preferredPlacement: 'bottom-start',
  });
  assert.ok(shifted.left + shifted.width <= 1440 - 8, '弹层右侧不得超出视口留白');
});

test('createSelect / enhanceSelect 完整保留原生 select、Portal 挂载主 .c-ui 并双向同步', async () => {
  const env = installTestEnv();
  try {
    const { createSelect, enhanceSelect, closeAllDropdowns } = await importDesktopModule('src/desktop/ui/dropdown.js');
    const changedValues: string[] = [];

    const dd = createSelect({
      id: 'test-vp-select',
      name: 'viewport',
      value: 'responsive',
      ariaLabel: '默认预览视口',
      tooltip: '选择默认视口',
      size: 'sm',
      icon: 'monitor',
      dataset: { testSelect: 'vp' },
      options: [
        ['responsive', '自适应'],
        ['desktop', '桌面'],
        ['mobile', '手机'],
      ],
      onChange: (val: string) => changedValues.push(val),
    });
    env.ui.append(dd);

    // 1. 完整保留原生 select 标识与属性
    const native = env.ui.querySelector('#test-vp-select')!;
    assert.ok(native, '应保留原生 #test-vp-select');
    assert.equal(native.tagName, 'SELECT');
    assert.equal(native.name, 'viewport');
    assert.equal(native.getAttribute('data-test-select'), 'vp');
    assert.equal(native.classList.contains('c-dropdown-native'), true);
    assert.equal(native.getAttribute('title'), null, '禁止原生 title 属性');
    assert.equal(dd.trigger.getAttribute('data-tooltip'), '选择默认视口');
    assert.equal(dd.trigger.getAttribute('title'), null);
    assert.equal(dd.classList.contains('c-dropdown-sm'), true);
    assert.equal(dd.trigger.querySelector('.c-dropdown-trigger-label')!.textContent, '自适应');

    // 2. 点击触发器展开弹层，挂载至主 .c-ui 内 .c-dropdown-portal（而非外部 overlays 容器）
    dd.trigger.click();
    assert.equal(dd.trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(dd.trigger.classList.contains('c-open'), true);
    const portal = env.ui.querySelector('[data-dropdown-portal]');
    assert.ok(portal, '应在主 .c-ui 内创建 .c-dropdown-portal');
    assert.equal(env.overlayHost.querySelector('[data-dropdown-menu]'), null, '不得挂载到外部 overlays 容器以免丢翻译');
    const menu = portal!.querySelector('[data-dropdown-menu]')!;
    assert.ok(menu);
    const opts = menu.querySelectorAll('.c-dropdown-option');
    assert.equal(opts.length, 3);
    assert.equal(opts[0]!.getAttribute('aria-selected'), 'true');

    // 3. 点击弹层选项 → 更新原生 select.value 并派发 change、恢复焦点
    opts[1]!.click();
    assert.equal(native.value, 'desktop');
    assert.equal(dd.value, 'desktop');
    assert.deepEqual(changedValues, ['desktop']);
    assert.equal(dd.trigger.querySelector('.c-dropdown-trigger-label')!.textContent, '桌面');
    assert.equal(dd.trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(dd.trigger.focused, true);

    // 4. 外部代码或单测直接改原生 select.value + 派发 change → 触发器实时同步
    native.value = 'mobile';
    native.dispatchEvent(new Event('change', { bubbles: true }));
    assert.equal(dd.trigger.querySelector('.c-dropdown-trigger-label')!.textContent, '手机');
    assert.deepEqual(changedValues, ['desktop', 'mobile']);

    // 5. 动态替换 options + sync()
    dd.setOptions([['custom', '自定义'], ['fit', '适应窗口']], 'fit');
    assert.equal(native.value, 'fit');
    assert.equal(dd.trigger.querySelector('.c-dropdown-trigger-label')!.textContent, '适应窗口');

    // 6. enhanceSelect 自动迁移原生 title → data-tooltip，并同步 disabled / hidden
    const rawSelect = env.doc.createElement('select');
    rawSelect.id = 'legacy-enhanced';
    rawSelect.setAttribute('title', '原提示');
    const o1 = env.doc.createElement('option');
    o1.value = 'a';
    o1.textContent = '选项 A';
    rawSelect.append(o1);
    rawSelect.value = 'a';
    env.ui.append(rawSelect);

    const enhanced = enhanceSelect(rawSelect, { size: 'xs' });
    assert.equal(rawSelect.getAttribute('title'), null, 'enhanceSelect 应移除原生 title');
    assert.equal(enhanced.trigger.getAttribute('data-tooltip'), '原提示');
    assert.equal(enhanced.classList.contains('c-dropdown-xs'), true);
    rawSelect.disabled = true;
    enhanced.sync();
    assert.equal(enhanced.trigger.disabled, true);
    assert.equal(enhanced.classList.contains('c-is-disabled'), true);

    closeAllDropdowns();
    dd.destroy();
    enhanced.destroy();
  } finally {
    env.restore();
  }
});

test('createPopoverMenu 键盘导航（↑/↓/Home/End/Enter/Esc/Tab）、外部点击、全局互斥与 onBoundsChange 联动', async () => {
  const env = installTestEnv();
  try {
    const { createPopoverMenu, createSelect } = await importDesktopModule('src/desktop/ui/dropdown.js');

    const triggerA = env.doc.createElement('button');
    triggerA.textContent = '视口';
    env.ui.append(triggerA);

    const pickedIds: string[] = [];
    const boundsLog: Array<object | null> = [];
    const menuA = createPopoverMenu({
      trigger: triggerA,
      ariaLabel: '预览视口断点',
      items: [
        { id: 'responsive', label: '自适应', meta: '随画布', selected: true },
        { id: 'disabled-item', label: '不可用', disabled: true },
        { type: 'separator' },
        { id: 'desktop', label: '桌面', meta: '1440×900', shortcut: 'D' },
        { id: 'mobile', label: '手机', meta: '390×844' },
      ],
      onSelect: (item: any) => pickedIds.push(item.id),
      onBoundsChange: (rect: any) => boundsLog.push(rect),
    });

    // 1. 打开并推送边界
    menuA.open();
    assert.equal(menuA.isOpen(), true);
    assert.equal(boundsLog.length, 1);
    assert.ok(boundsLog[0] && typeof (boundsLog[0] as any).width === 'number');

    // 2. ArrowDown 自动跳过 disabled 与 separator，从 0(responsive) 跳到 2(desktop)
    env.doc.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    const optsA = menuA.getMenuEl()!.querySelectorAll('.c-dropdown-option');
    assert.equal(optsA[2]!.classList.contains('c-is-active'), true, '应跳过禁用项与分隔线高亮 desktop');

    // 3. End 跳到最后一项 mobile，Home 回到首项 responsive
    env.doc.dispatchEvent({ type: 'keydown', key: 'End' });
    assert.equal(optsA[3]!.classList.contains('c-is-active'), true);
    env.doc.dispatchEvent({ type: 'keydown', key: 'Home' });
    assert.equal(optsA[0]!.classList.contains('c-is-active'), true);

    // 4. ArrowDown + Enter 确认选择 desktop 并关闭、通知 onBoundsChange(null)
    env.doc.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    env.doc.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.deepEqual(pickedIds, ['desktop']);
    assert.equal(menuA.isOpen(), false);
    assert.equal(boundsLog[boundsLog.length - 1], null);
    assert.equal(triggerA.focused, true);

    // 5. Esc 关闭恢复焦点
    triggerA.focused = false;
    menuA.open();
    env.doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(menuA.isOpen(), false);
    assert.equal(triggerA.focused, true);

    // 6. 全局互斥：打开第二个下拉时自动关闭第一个
    const ddB = createSelect({
      ariaLabel: '排序',
      options: [['recent', '最近打开'], ['name', '名称']],
    });
    env.ui.append(ddB);
    menuA.open();
    assert.equal(menuA.isOpen(), true);
    ddB.trigger.click();
    assert.equal(ddB.isOpen(), true);
    assert.equal(menuA.isOpen(), false, '打开其他下拉应互斥关闭先前菜单');

    // 7. 点击外部关闭
    const outside = env.doc.createElement('div');
    env.ui.append(outside);
    env.doc.dispatchEvent({ type: 'pointerdown', target: outside });
    assert.equal(ddB.isOpen(), false);

    menuA.destroy();
    ddB.destroy();
  } finally {
    env.restore();
  }
});

test('hostSelectControl 升级为统一下拉控件且支持双语实时切换零中文残留', async () => {
  const env = installTestEnv();
  try {
    const { hostSelectControl, createSelect } = await importDesktopModule('src/desktop/ui/components.js');
    const { setLocale } = await importDesktopModule('src/desktop/ui/i18n.js');

    const seen: string[] = [];
    const hostCtrl = hostSelectControl({ value: 'codex', onChange: (next: string) => seen.push(next) });
    env.ui.append(hostCtrl);

    assert.equal(hostCtrl.classList.contains('c-dropdown'), true);
    assert.equal(hostCtrl.classList.contains('c-dropdown-sm'), true);
    assert.equal(hostCtrl.classList.contains('c-host-select'), true);
    assert.equal(hostCtrl.select.tagName, 'SELECT');
    assert.equal(hostCtrl.getAttribute('title'), null);
    assert.equal(hostCtrl.trigger.getAttribute('title'), null);
    assert.equal(hostCtrl.trigger.getAttribute('data-tooltip'), '选择 Agent');

    hostCtrl.trigger.click();
    const menu = env.ui.querySelector('[data-dropdown-menu]')!;
    const claudeOpt = menu.querySelectorAll('.c-dropdown-option')[1]!;
    claudeOpt.click();
    assert.equal(hostCtrl.value, 'claude-code');
    assert.equal(hostCtrl.select.value, 'claude-code');
    assert.deepEqual(seen, ['claude-code']);

    // 切换英文环境，验证内置空态/占位符文案零中文残留
    const emptyDd = createSelect({ ariaLabel: '选择 AI 宿主', options: [] });
    env.ui.append(emptyDd);
    setLocale('en-US');
    assert.equal(emptyDd.trigger.querySelector('.c-dropdown-trigger-label')!.textContent, 'Select…');
    emptyDd.trigger.click();
    const emptyText = env.ui.querySelector('.c-dropdown-empty')!.textContent;
    assert.equal(emptyText, 'No options available');
    assert.equal(/[\u4e00-\u9fff]/u.test(emptyText), false);

    setLocale('zh-CN');
    hostCtrl.destroy();
    emptyDd.destroy();
  } finally {
    env.restore();
  }
});

test('样式基座符合红线：app.css 含统一下拉类与 select.c-input 兜底，且无禁止的旧 popover 类名', () => {
  const appCss = fs.readFileSync(path.join(process.cwd(), 'src/desktop/styles/app.css'), 'utf8');
  const qualityCss = fs.readFileSync(path.join(process.cwd(), 'src/desktop/styles/quality.css'), 'utf8');

  assert.match(appCss, /\.c-ui select\.c-input\{[^}]*appearance:none;-webkit-appearance:none;/u);
  assert.match(appCss, /\.c-ui \.c-dropdown-trigger\{/u);
  assert.match(appCss, /\.c-ui \.c-dropdown-menu\{/u);
  assert.match(appCss, /\.c-ui \.c-popover-surface/u);
  assert.match(appCss, /\.c-ui \.c-dropdown-portal\{/u);
  assert.doesNotMatch(appCss, /\.c-project-popover\b/u);
  assert.doesNotMatch(appCss, /\.c-more-popover\b/u);
  assert.match(qualityCss, /\.c-ui \.c-settings-field select \{[^}]*appearance:none; -webkit-appearance:none;/u);
});
