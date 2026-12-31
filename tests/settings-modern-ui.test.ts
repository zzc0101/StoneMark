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
  title = '';
  placeholder = '';
  disabled = false;
  checked = false;
  selected = false;
  hidden = false;
  open = false;
  rows = 0;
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

  get children(): TestNode[] {
    return this.childNodes.filter((n) => n.nodeType === 1);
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
  }

  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'class') return this.className || null;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  append(...items: Array<TestNode | string | null | undefined>) {
    for (const item of items) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'string') {
        const txt = new TestNode('#TEXT', 3);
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

  prepend(...items: Array<TestNode | string | null | undefined>) {
    const nodes: TestNode[] = [];
    for (const item of items) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'string') {
        const txt = new TestNode('#TEXT', 3);
        txt._text = item;
        txt.parentNode = this;
        nodes.push(txt);
      } else {
        item.remove();
        item.parentNode = this;
        nodes.push(item);
      }
    }
    this.childNodes.unshift(...nodes);
  }

  replaceChildren(...items: Array<TestNode | string | null | undefined>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...items);
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(ev: any) {
    const event = {
      type: ev?.type || '',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...ev,
    };
    const propHandler = (this as any)[`on${event.type}`];
    if (typeof propHandler === 'function') propHandler(event);
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return !event.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {}

  matches(selector: string): boolean {
    for (const part of selector.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (this.matchSingle(part)) return true;
    }
    return false;
  }

  private matchSingle(sel: string): boolean {
    let rest = sel;
    const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch) {
      if (this.id !== idMatch[1]) return false;
      rest = rest.replace(idMatch[0], '');
    }
    const attrMatches = [...rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)];
    for (const m of attrMatches) {
      const val = this.getAttribute(m[1]);
      if (m[2] === undefined) {
        if (val === null) return false;
      } else if (val !== m[2]) {
        return false;
      }
      rest = rest.replace(m[0], '');
    }
    const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of classMatches) {
      if (!this.classList.contains(m[1])) return false;
    }
    return true;
  }

  querySelectorAll(selector: string): TestNode[] {
    const out: TestNode[] = [];
    const visit = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): TestNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function installDomEnv(initialHash = '#/settings', platform = 'darwin') {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLoc = globalThis.location;
  const prevHist = globalThis.history;
  const prevStorage = globalThis.localStorage;
  const prevHTML = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevEvent = globalThis.Event;
  const prevCustomEvent = globalThis.CustomEvent;

  const html = new TestNode('html');
  const body = new TestNode('body');
  const ui = new TestNode('div');
  ui.className = 'c-ui';
  const root = new TestNode('div');
  ui.append(root);
  body.append(ui);
  html.append(body);

  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, String(v)); },
    removeItem: (k: string) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };

  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { hash: initialHash, pathname: '/shell.html', search: '' };
  const historyObj = {
    state: {},
    length: 1,
    pushState(_s: any, _t: string, url: string) {
      const hashIdx = String(url).indexOf('#');
      locationObj.hash = hashIdx >= 0 ? String(url).slice(hashIdx) : '#/';
    },
    replaceState(_s: any, _t: string, url: string) {
      const hashIdx = String(url).indexOf('#');
      locationObj.hash = hashIdx >= 0 ? String(url).slice(hashIdx) : '#/';
    },
    back() {},
  };

  const doc: any = {
    documentElement: html,
    body,
    createElement: (tag: string) => new TestNode(tag),
    createElementNS: (_ns: string, tag: string) => new TestNode(tag),
    createTextNode: (text: string) => { const n = new TestNode('#TEXT', 3); n._text = text; return n; },
    createDocumentFragment: () => new TestNode('#FRAGMENT'),
    querySelector: (sel: string) => html.querySelector(sel),
    querySelectorAll: (sel: string) => html.querySelectorAll(sel),
    addEventListener: (type: string, fn: (ev: any) => void) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      const list = docListeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  const win: any = {
    document: doc,
    location: locationObj,
    history: historyObj,
    localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (ev: any) => void) => {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      const list = winListeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent: (ev: any) => {
      for (const fn of [...(winListeners.get(ev?.type) || [])]) fn(ev);
      return true;
    },
    stonemarkDesktop: { platform },
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = locationObj as any;
  globalThis.history = historyObj as any;
  globalThis.localStorage = storage as any;
  globalThis.HTMLElement = TestNode as any;
  globalThis.Node = TestNode as any;
  if (typeof globalThis.Event === 'undefined') {
    globalThis.Event = class FakeEvent {
      type: string;
      constructor(type: string) { this.type = type; }
    } as any;
  }
  if (typeof globalThis.CustomEvent === 'undefined') {
    globalThis.CustomEvent = class FakeCustomEvent {
      type: string;
      detail: any;
      constructor(type: string, init?: any) { this.type = type; this.detail = init?.detail; }
    } as any;
  }

  return {
    ui,
    body,
    root,
    win,
    storageMap,
    locationObj,
    dispatchDocKey(event: Record<string, unknown>) {
      let prevented = false;
      let stopped = false;
      const ev = {
        type: 'keydown',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        key: '',
        code: '',
        target: new TestNode('div'),
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        ...event,
      };
      for (const fn of [...(docListeners.get('keydown') || [])]) fn(ev);
      return { prevented, stopped };
    },
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.location = prevLoc;
      globalThis.history = prevHist;
      globalThis.localStorage = prevStorage;
      globalThis.HTMLElement = prevHTML;
      globalThis.Node = prevNode;
      globalThis.Event = prevEvent;
      globalThis.CustomEvent = prevCustomEvent;
    },
  };
}

const tick = (n = 4) => new Promise<void>((resolve) => {
  let left = n;
  const step = () => { if (--left <= 0) resolve(); else setTimeout(step, 0); };
  step();
});

test('设置页现代风升级：4 个 Tab 渲染、外观预览卡、语言、启动页、默认导出目录、自定义视口就地校验与 Toast 防碰撞', async () => {
  const env = installDomEnv('#/settings', 'darwin');
  try {
    let savedPrefs: any = {
      defaultViewport: { mode: 'responsive', zoom: 'fit' },
      defaultAIHost: 'codex',
      startupPage: 'home',
      defaultExportDir: null,
    };
    const savedCalls: any[] = [];
    const themeCalls: string[] = [];
    const localeCalls: string[] = [];

    env.win.stonemarkDesktop = {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      setThemePreference: async (v: string) => { themeCalls.push(v); },
      getLocalePreference: async () => 'zh-CN',
      setLocalePreference: async (v: string) => { localeCalls.push(v); },
      getAppPreferences: async () => ({ ...savedPrefs }),
      setAppPreferences: async (patch: any) => {
        savedPrefs = { ...savedPrefs, ...patch };
        savedCalls.push(patch);
        return { ...savedPrefs };
      },
      chooseDirectory: async () => '/Users/tester/Exports/StoneMark',
      getServiceStatus: async () => ({ ready: true, platform: 'darwin', version: '0.1.0', latencyMs: 14 }),
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'empty' }, workspaceId: null }),
      subscribe: () => () => {},
    };

    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    const cleanups: Array<() => void> = [];
    await mountSettings(env.root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(6);

    // 1. 4 个 Tab 带图标与正确标识
    const tabBtns = env.root.querySelectorAll('[role="tab"]');
    assert.deepEqual(tabBtns.map((b) => b.dataset.tab), ['general', 'ai', 'shortcuts', 'diagnostics']);
    assert.equal(tabBtns.every((b) => b.querySelector('svg') !== null), true, '每个设置 Tab 应带线性 SVG 图标');

    // 2. 主题 3 张迷你预览卡 + 界面语言分段胶囊 + 侧栏三态事件双向实时同步
    const themeBtns = env.root.querySelectorAll('[data-theme-option]');
    assert.deepEqual(themeBtns.map((b) => b.dataset.themeOption), ['system', 'light', 'dark']);
    const receivedThemeEvents: Array<{ theme?: string; preference?: string }> = [];
    env.win.addEventListener('stonemark:theme-changed', (ev: any) => {
      receivedThemeEvents.push(ev?.detail || {});
    });
    themeBtns[2]!.click();
    assert.equal(themeBtns[2]!.getAttribute('aria-pressed'), 'true');
    assert.equal(themeCalls.at(-1), 'dark');
    assert.equal(receivedThemeEvents.at(-1)?.preference, 'dark', '点击设置页主题预览卡应同步触发 stonemark:theme-changed 通知侧栏');

    // 模拟左下角主题按钮循环切换（dark -> system -> light），设置页三张预览卡选中态实时同步
    env.win.dispatchEvent({ type: 'stonemark:theme-changed', detail: { theme: 'light', preference: 'system' } });
    assert.equal(themeBtns[0]!.getAttribute('aria-pressed'), 'true', '侧栏切至 system 时设置页「跟随系统」卡应实时选中');
    assert.equal(themeBtns[2]!.getAttribute('aria-pressed'), 'false');

    env.win.dispatchEvent({ type: 'stonemark:theme-changed', detail: { theme: 'light', preference: 'light' } });
    assert.equal(themeBtns[1]!.getAttribute('aria-pressed'), 'true', '侧栏切至 light 时设置页「浅色模式」卡应实时选中');
    assert.equal(themeBtns[0]!.getAttribute('aria-pressed'), 'false');

    // 切到其他 Tab 时收到主题变化，切回「常规」Tab 仍准确反映最新三态
    tabBtns[1]!.click();
    env.win.dispatchEvent({ type: 'stonemark:theme-changed', detail: { theme: 'dark', preference: 'dark' } });
    tabBtns[0]!.click();
    const refreshedThemeBtns = env.root.querySelectorAll('[data-theme-option]');
    assert.equal(refreshedThemeBtns[2]!.getAttribute('aria-pressed'), 'true', '非 Tab 激活态收到主题变化，切回常规 Tab 应高亮深色模式');

    const langCard = env.root.querySelector('[data-settings-language="true"]');
    assert.ok(langCard, '应保留 data-settings-language 契约属性');
    const enBtn = env.root.querySelector('[data-locale-option="en-US"]')!;
    enBtn.click();
    assert.equal(localeCalls.at(-1), 'en-US');

    // 3. 启动默认页面切换触发底部未保存悬浮条 + .c-settings-dirty-active 防碰撞类
    const dirtyBar = env.root.querySelector('[data-settings-dirty-bar]')!;
    assert.equal(dirtyBar.classList.contains('c-show'), false);
    assert.equal(env.ui.classList.contains('c-settings-dirty-active'), false);

    const startupProjectsBtn = env.root.querySelector('[data-startup-page-option="projects"]')!;
    startupProjectsBtn.click();
    await tick();
    assert.equal(dirtyBar.classList.contains('c-show'), true);
    assert.equal(env.ui.classList.contains('c-settings-dirty-active'), true, '未保存条激活时应为 .c-ui 添加防碰撞抬升类');
    assert.equal(env.body.classList.contains('c-settings-dirty-active'), true);

    // 4. 默认导出目录选择与清除
    env.root.querySelector('[data-settings-choose-export-dir]')!.click();
    await tick();
    assert.match(env.root.querySelector('[data-settings-export-dir-label]')!.textContent, /Exports\/StoneMark|StoneMark/u);

    // 5. 自定义视口就地校验：非法宽度触发 .c-field-invalid 并阻止保存
    const vpSelect = env.root.querySelector('#c-settings-viewport')!;
    const widthInput = env.root.querySelector('#c-settings-width')!;
    const heightInput = env.root.querySelector('#c-settings-height')!;
    vpSelect.value = 'custom';
    vpSelect.dispatchEvent({ type: 'change' });
    widthInput.value = '100';
    heightInput.value = '800';
    widthInput.dispatchEvent({ type: 'input' });
    env.root.querySelector('[data-settings-dirty-save]')!.click();
    await tick(6);
    assert.equal(widthInput.classList.contains('c-field-invalid'), true, '非法自定义宽度应标红 .c-field-invalid');
    assert.equal(env.root.querySelector('[data-settings-viewport-error]')!.hidden, false, '应就地显示错误说明');
    assert.equal(savedCalls.length, 0, '校验失败时不应提交保存');

    // 修正宽高后成功保存
    widthInput.value = '1280';
    widthInput.dispatchEvent({ type: 'input' });
    assert.equal(widthInput.classList.contains('c-field-invalid'), false, '修正为合法宽度后应清除红框');
    env.root.querySelector('[data-settings-dirty-save]')!.click();
    await tick(6);
    assert.equal(savedCalls.length, 1);
    assert.equal(savedPrefs.startupPage, 'projects');
    assert.equal(savedPrefs.defaultExportDir, '/Users/tester/Exports/StoneMark');
    assert.equal(env.storageMap.get('stonemark.startupPage'), 'projects');
    assert.equal(dirtyBar.classList.contains('c-show'), false);
    assert.equal(env.ui.classList.contains('c-settings-dirty-active'), false);

    // 清除默认导出目录（改为每次询问）
    env.root.querySelector('[data-settings-clear-export-dir]')!.click();
    await tick();
    env.root.querySelector('[data-settings-dirty-save]')!.click();
    await tick(6);
    assert.equal(savedPrefs.defaultExportDir, null);

    // 6. 归属提示横条已彻底移除，常规设置页干净收口到：外观与语言 → 启动与默认偏好 → 关于 StoneMark
    assert.equal(env.root.querySelector('.c-settings-callout'), null, '常规设置页不应再渲染归属提示横条');
    assert.equal(env.root.querySelector('[data-settings-project-scope-callout]'), null);
    assert.equal(env.root.querySelector('[data-settings-goto-manage]'), null);
    assert.doesNotMatch(env.root.textContent, /前往项目管理/u);
    const generalCards = env.root.querySelector('.c-settings-panel')!.querySelectorAll('.c-settings-card');
    assert.equal(generalCards.length, 3, '常规设置页应收口为 3 张清晰卡片');
    assert.match(generalCards[0]!.textContent, /外观与语言/u);
    assert.match(generalCards[1]!.textContent, /启动与默认偏好/u);
    assert.match(generalCards[2]!.textContent, /StoneMark/u);
    assert.match(generalCards[2]!.textContent, /v\d+\.\d+\.\d+/u);

    // 7. 切换语言时保留当前 Tab 并联动刷新面板
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href) as {
      setLocale: (loc: string, opts?: Record<string, unknown>) => void;
    };
    const prevPanelCards = env.root.querySelector('.c-settings-panel')!.querySelectorAll('.c-settings-card')[0];
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    await tick(4);
    const nextPanelCards = env.root.querySelector('.c-settings-panel')!.querySelectorAll('.c-settings-card')[0];
    assert.notEqual(nextPanelCards, prevPanelCards, '语言变更时应重新渲染当前 Tab');
    assert.equal(env.root.querySelector('[data-tab="general"]')!.getAttribute('aria-selected'), 'true', '切语言后应保持留在当前 Tab');
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('设置页 AI 接入、快捷键与诊断与数据 Tab：胶囊同步、键帽平台适配、分享链接撤销、数据目录/日志与服务重启（含去黑话断言）', async () => {
  const env = installDomEnv('#/settings?tab=ai', 'darwin');
  try {
    let openDataCalls = 0;
    let openLogCalls = 0;
    let restartCalls = 0;
    let revokedTokens: string[] = [];
    const futureExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    let activeShares = [
      { token: 'tok-1', projectName: '订单验收样例 R17', title: '订单验收样例 R17', createdAt: '2026-12-23T08:00:00.000Z', expiresAt: futureExpiresAt },
    ];

    env.win.stonemarkDesktop = {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      getAppPreferences: async () => ({ defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: 'codex', startupPage: 'home', defaultExportDir: null }),
      getServiceStatus: async () => ({ ready: true, platform: 'darwin', version: '0.1.0', latencyMs: 12 }),
      getWorkspaceDiagnostics: async () => ({
        totalBytes: 204800,
        databaseBytes: 122880,
        walBytes: 4096,
        stagingBytes: 8192,
        availableBytes: 5368709120,
        diagnostics: [],
      }),
      openDataDirectory: async () => { openDataCalls += 1; return { ok: true, path: '/tmp/data' }; },
      openServiceLog: async () => { openLogCalls += 1; return { ok: true, path: '/tmp/service.log', existed: true }; },
      restartWorkspaceService: async () => { restartCalls += 1; return { ok: true, status: { ready: true, platform: 'darwin', latencyMs: 9 } }; },
      listShareSessions: async () => [...activeShares],
      revokeShareSession: async (token: string) => {
        revokedTokens.push(token);
        activeShares = activeShares.filter((s) => s.token !== token);
        return { revoked: true };
      },
      handoffSetup: async (host: string) => ({ content: `{"host":"${host}"}` }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: '', args: [], provider: '', model: '', version: 1 },
        discovery: { available: true, resolvedPath: `/usr/local/bin/${host}` },
      }),
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'workspace', workspaceId: 'ws-1' }, workspaceId: 'ws-1' }),
      subscribe: () => () => {},
    };

    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    const cleanups: Array<() => void> = [];
    await mountSettings(env.root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams('tab=ai'),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(8);

    // AI Tab：胶囊切换 Antigravity 与 select 同步，显示标准路径提示
    const agyPill = env.root.querySelector('[data-ai-host-pill="antigravity"]')!;
    agyPill.click();
    await tick(6);
    assert.equal(env.root.querySelector('[data-settings-ai-host-select]')!.value, 'antigravity');
    assert.match(env.root.textContent, /~\/\.gemini\/config\/mcp_config\.json/u);

    // 切换到快捷键 Tab：macOS 展示 ⌘ 与两组快捷键，工作台模式热键与真实绑定一致（V / H / C / R / P）
    env.root.querySelector('[data-tab="shortcuts"]')!.click();
    await tick(4);
    assert.match(env.root.textContent, /全局导航与命令/u);
    assert.match(env.root.textContent, /工作台画布与评审/u);
    assert.match(env.root.textContent, /⌘/u);
    assert.match(env.root.textContent, /V \/ H \/ C \/ R \/ P/u);
    assert.match(env.root.textContent, /C 标注/u);
    assert.match(env.root.textContent, /R 录制/u);
    assert.doesNotMatch(env.root.textContent, /V \/ H \/ A \/ P|A 标注模式/u);

    // 切换到诊断与数据 Tab
    env.root.querySelector('[data-tab="diagnostics"]')!.click();
    await tick(10);
    const diagRefreshBtn = env.root.querySelector('[data-settings-refresh-diag]')!;
    assert.equal(diagRefreshBtn.classList.contains('c-icon-tool'), true, '诊断刷新按钮应升级为 .c-icon-tool 纯图标样式');
    assert.equal(diagRefreshBtn.getAttribute('data-tooltip'), '刷新服务与存储状态');
    assert.ok(diagRefreshBtn.getAttribute('aria-label'), '诊断刷新按钮应保留 aria-label');
    const openShareBtn = env.root.querySelector('[data-settings-open-share="tok-1"]')!;
    assert.equal(openShareBtn.classList.contains('c-icon-tool'), true, '活跃分享打开按钮应升级为 .c-icon-tool 纯图标样式');
    assert.equal(openShareBtn.getAttribute('data-tooltip'), '在新窗口打开只读分享');
    assert.ok(openShareBtn.getAttribute('aria-label'), '活跃分享打开按钮应保留 aria-label');
    const diagText = env.root.textContent;
    assert.match(diagText, /运行正常/u);
    assert.match(diagText, /12 ms/u);
    assert.match(diagText, /macOS/u);
    assert.match(diagText, /评审记录库/u);
    assert.match(diagText, /临时缓存/u);
    assert.match(diagText, /本机服务、数据目录与工作区状态全部正常/u);
    assert.doesNotMatch(diagText, /\bWAL\b|\bPID\b|\bSQLite\b|\bStaging\b|\bR17\b/u, '诊断与分享界面不得向用户裸露晦涩技术黑话或内部代号');
    assert.match(diagText, /订单管理示例/u, '活跃分享列表中的示例项目名应已人话格式化');

    // 打开数据目录、查看服务日志、重启本地后台服务
    env.root.querySelector('[data-settings-open-data-dir]')!.click();
    env.root.querySelector('[data-settings-open-service-log]')!.click();
    env.root.querySelector('[data-settings-restart-service]')!.click();
    await tick(10);
    assert.equal(openDataCalls, 1);
    assert.equal(openLogCalls, 1);
    assert.equal(restartCalls, 1);

    // 撤销活跃只读分享链接后展示安静空态
    env.root.querySelector('[data-settings-revoke-share="tok-1"]')!.click();
    await tick(10);
    assert.deepEqual(revokedTokens, ['tok-1']);
    assert.match(env.root.textContent, /当前没有有效的只读分享链接/u);

    for (const fn of cleanups) fn();
  } finally {
    env.restore();
  }
});

test('全局快捷键：⌘, 打开设置、⌘B 折叠侧栏、⌘1~5 切换主导航，且输入框聚焦时不误触', async () => {
  const env = installDomEnv('#/', 'darwin');
  try {
    const { installShortcuts } = await import(pathToFileURL(path.resolve('src/desktop/ui/shortcuts.js')).href);
    let toggled = 0;
    installShortcuts({ onToggleSidebar: () => { toggled += 1; } });

    // ⌘B 折叠侧栏
    const hitB = env.dispatchDocKey({ metaKey: true, key: 'b', code: 'KeyB' });
    assert.equal(hitB.prevented, true);
    assert.equal(toggled, 1);

    // ⌘, 打开设置
    const hitSettings = env.dispatchDocKey({ metaKey: true, key: ',', code: 'Comma' });
    assert.equal(hitSettings.prevented, true);
    assert.equal(env.locationObj.hash, '#/settings');

    // ⌘1~5 切换主导航
    const expectedPaths = ['#/', '#/projects', '#/board', '#/flows', '#/delivery'];
    for (let i = 1; i <= 5; i++) {
      const hitNav = env.dispatchDocKey({ metaKey: true, key: String(i), code: `Digit${i}` });
      assert.equal(hitNav.prevented, true);
      assert.equal(env.locationObj.hash, expectedPaths[i - 1]);
    }

    // 输入框聚焦时不抢焦点
    const inputEl = new TestNode('input');
    const blocked = env.dispatchDocKey({ metaKey: true, key: ',', code: 'Comma', target: inputEl });
    assert.equal(blocked.prevented, false);
    assert.equal(env.locationObj.hash, '#/delivery');
  } finally {
    env.restore();
  }
});

test('项目管理页承接单项目外部访问域名白名单编辑、格式校验与直接保存', async () => {
  const env = installDomEnv('#/projects/manage?workspace=ws-b', 'darwin');
  try {
    const savedCalls: Array<{ input: any; wid: string; opts: any }> = [];
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ workspaceId: 'ws-a', context: { kind: 'workspace', workspaceId: 'ws-a' } }),
      adoptWorkspace: async () => {},
    };
    env.win.stonemarkDesktop = {
      listProjects: async () => [
        { workspaceId: 'ws-a', name: '项目A' },
        { workspaceId: 'ws-b', name: '项目B' },
      ],
      projectIndex: async () => ({
        project: { name: '项目B', modules: [], entryPageId: 'p1' },
        pages: [{ pageId: 'p1', name: '首页', path: 'index.html', status: 'present' }],
        candidates: [],
        scenarios: [],
      }),
      getWorkspaceSettings: async (wid?: string) => ({
        workspaceId: wid || 'ws-a',
        version: 3,
        settings: { network: { allowedOrigins: ['https://cdn.stonemark.dev'] }, viewport: { mode: 'responsive', zoom: 'fit' } },
      }),
      saveWorkspaceSettings: async (input: any, wid: string, opts?: any) => {
        savedCalls.push({ input, wid, opts });
        return { workspaceId: wid, version: 4, settings: input.settings };
      },
    };

    const { mountProjectsManage } = await import(pathToFileURL(path.resolve('src/desktop/views/projects-manage.js')).href);
    await mountProjectsManage(env.root, {}, { isCurrent: () => true, search: new URLSearchParams('workspace=ws-b') });
    await tick(6);

    const textarea = env.root.querySelector('[data-manage-allowed-origins]')!;
    const saveBtn = env.root.querySelector('[data-manage-save-origins]')!;
    assert.ok(textarea && !textarea.disabled, '后端支持按项目读取时应允许直接编辑该项目白名单');
    assert.equal(textarea.value, 'https://cdn.stonemark.dev');

    // 非法 URL 应标红拦截
    textarea.value = 'not-a-valid-url';
    saveBtn.click();
    await tick(4);
    assert.equal(textarea.classList.contains('c-field-invalid'), true);
    assert.equal(savedCalls.length, 0);

    // 合法 URL 应通过 allowInactive: true 保存至 ws-b
    textarea.value = 'https://cdn.stonemark.dev\nhttps://assets.example.com/path';
    textarea.dispatchEvent({ type: 'input' });
    assert.equal(textarea.classList.contains('c-field-invalid'), false);
    saveBtn.click();
    await tick(6);
    assert.equal(savedCalls.length, 1);
    assert.equal(savedCalls[0]!.wid, 'ws-b');
    assert.deepEqual(savedCalls[0]!.opts, { allowInactive: true });
    assert.deepEqual(savedCalls[0]!.input.settings.network.allowedOrigins, [
      'https://cdn.stonemark.dev',
      'https://assets.example.com',
    ]);
  } finally {
    env.restore();
  }
});

test('人话标签转换与防碰撞样式守卫：彻底消除 R08/R17 与内部技术黑话', async () => {
  const labels = await import(pathToFileURL(path.resolve('src/desktop/ui/labels.js')).href) as {
    formatRevisionLabel: (id: unknown, opts?: Record<string, unknown>) => string;
    humanizeTechnicalText: (text: string, locale?: string) => string;
  };
  assert.equal(labels.formatRevisionLabel('R08', { locale: 'zh-CN' }), '第 8 版');
  assert.equal(labels.formatRevisionLabel('R17', { locale: 'zh-CN' }), '第 17 版');
  assert.equal(labels.formatRevisionLabel('r08', { locale: 'en-US' }), 'v8');
  assert.equal(labels.humanizeTechnicalText('SQLite WAL 与 Staging 占用过高（R08 Origin）', 'zh-CN'), '本地记录库 运行缓存 与 暂存文件 占用过高（第 8 版 外部访问域名）');

  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const settingsCss = readFileSync('src/desktop/styles/settings.css', 'utf8');
  const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');
  assert.match(appCss, /\.c-ui\.c-settings-dirty-active \.c-toast-stack\{bottom:78px\}/u);
  assert.match(settingsCss, /\.c-ui \.c-settings>\.c-page-head\{padding:14px 26px 12px\}/u);
  assert.match(qualityCss, /\.c-ui \.c-settings-field select\s*\{[^}]*appearance:none;\s*-webkit-appearance:none;/u);
});

test('首次运行产品使用引导：首次自动展示 3 步导览，完成后持久化且下次不再自动弹出，并支持随时手动重开', async () => {
  const env = installDomEnv('#/', 'darwin');
  try {
    const savedPrefs: unknown[] = [];
    env.win.stonemarkDesktop = {
      getAppVersion: async () => '0.1.0',
      setAppPreferences: async (payload: unknown) => {
        savedPrefs.push(payload);
        return payload;
      },
    };

    const { createOnboardingController } = await import(pathToFileURL(path.resolve('src/desktop/ui/onboarding.js')).href);
    const controller = createOnboardingController({ overlayHost: env.root });

    const opened = controller.maybeAutoOpen({ onboarding: { completed: false } });
    assert.equal(opened, true);
    assert.equal(controller.isOpen(), true);
    assert.ok(env.root.querySelector('[data-onboarding-step="1"]'), '应展示第 1 步引导');
    assert.match(env.root.textContent, /打开本地 HTML 原型/u);

    env.root.querySelector('[data-onboard-next]')!.click();
    assert.ok(env.root.querySelector('[data-onboarding-step="2"]'), '应推进到第 2 步');
    assert.match(env.root.textContent, /精准圈注取证/u);

    env.root.querySelector('[data-onboard-next]')!.click();
    assert.ok(env.root.querySelector('[data-onboarding-step="3"]'), '应推进到第 3 步');
    assert.match(env.root.textContent, /本机 Agent/u);
    assert.match(env.root.textContent, /Logo、产品布局与配色方案/u);

    env.root.querySelector('[data-onboard-next]')!.click();
    await tick(6);
    assert.equal(controller.isOpen(), false);
    assert.equal(savedPrefs.length, 1);
    assert.equal((savedPrefs[0] as { onboarding?: { completed?: boolean } }).onboarding?.completed, true);

    assert.equal(controller.maybeAutoOpen({ onboarding: { completed: true } }), false);
    assert.equal(controller.isOpen(), false);

    controller.open({ startStep: 0 });
    assert.equal(controller.isOpen(), true);
    env.root.querySelector('[data-onboard-skip]')!.click();
    assert.equal(controller.isOpen(), false);
  } finally {
    env.restore();
  }
});

test('设置页 Agent 接入支持手动扫描、一键同步全部、单个绑定与解绑，并在常规页提供重开使用引导入口', async () => {
  const env = installDomEnv('#/settings?tab=ai', 'darwin');
  try {
    let onboardingReopened = 0;
    const syncCalls: string[] = [];
    let currentAgents = [
      {
        agent: 'codex',
        label: 'Codex',
        installed: true,
        executableAvailable: true,
        command: '/usr/local/bin/codex',
        discoveryMessage: '已找到',
        status: 'unbound',
        mcpState: 'unbound',
        skillState: 'unbound',
        anchorState: 'unbound',
        mcpPath: '/Users/demo/.codex/config.toml',
        skillLinkPath: '/Users/demo/.codex/skills/stonemark-ui-workflow',
        canonicalSkillPath: '/Users/demo/.agents/skills/stonemark-ui-workflow/SKILL.md',
        anchorPath: '/Users/demo/.codex/AGENTS.md',
        userUnbound: false,
        lastSyncedAt: null,
        message: '已检测到本机 Agent，尚未绑定 StoneMark',
      },
      {
        agent: 'antigravity',
        label: 'Antigravity',
        installed: true,
        executableAvailable: true,
        command: '/usr/local/bin/agy',
        discoveryMessage: '已找到',
        status: 'bound',
        mcpState: 'bound',
        skillState: 'bound',
        anchorState: 'bound',
        mcpPath: '/Users/demo/.gemini/config/mcp_config.json',
        skillLinkPath: null,
        canonicalSkillPath: '/Users/demo/.agents/skills/stonemark-ui-workflow/SKILL.md',
        anchorPath: '/Users/demo/.gemini/GEMINI.md',
        userUnbound: false,
        lastSyncedAt: '2026-12-31T00:00:00.000Z',
        message: '已完成绑定（MCP、全局 Skill 与指令入口均已同步）',
      },
    ];
    const makeOverview = () => ({
      agents: currentAgents,
      summary: {
        total: currentAgents.length,
        installedCount: currentAgents.filter((a) => a.installed).length,
        executableCount: currentAgents.filter((a) => a.executableAvailable).length,
        boundCount: currentAgents.filter((a) => a.status === 'bound').length,
        outdatedCount: 0,
        anyInstalled: true,
        anyExecutable: true,
        anyBound: currentAgents.some((a) => a.status === 'bound'),
        canonicalSkillDir: '/Users/demo/.agents/skills/stonemark-ui-workflow',
        canonicalSkillPath: '/Users/demo/.agents/skills/stonemark-ui-workflow/SKILL.md',
        bundleVersion: 1,
      },
    });

    env.win.stonemarkOnboarding = { open: () => { onboardingReopened += 1; } };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      getAppPreferences: async () => ({ defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: 'codex', startupPage: 'home', defaultExportDir: null }),
      listAgentBindings: async () => makeOverview(),
      syncAllAgentBindings: async () => {
        syncCalls.push('all');
        currentAgents = currentAgents.map((a) => ({ ...a, status: 'bound', mcpState: 'bound', skillState: 'bound', anchorState: 'bound' }));
        return { overview: makeOverview(), results: [] };
      },
      bindAgent: async (agent: string) => {
        syncCalls.push(`bind:${agent}`);
        currentAgents = currentAgents.map((a) => (a.agent === agent ? { ...a, status: 'bound', mcpState: 'bound', skillState: 'bound', anchorState: 'bound' } : a));
        return { agent, ok: true, changed: true, overview: makeOverview() };
      },
      unbindAgent: async (agent: string) => {
        syncCalls.push(`unbind:${agent}`);
        currentAgents = currentAgents.map((a) => (a.agent === agent ? { ...a, status: 'unbound', mcpState: 'unbound', skillState: 'unbound', anchorState: 'unbound', userUnbound: true } : a));
        return { agent, ok: true, changed: true, overview: makeOverview() };
      },
      onAgentBindingsChanged: () => () => {},
    };

    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    const cleanups: Array<() => void> = [];
    await mountSettings(env.root, { tab: 'ai' }, {
      isCurrent: () => true,
      search: new URLSearchParams('tab=ai'),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(8);

    assert.ok(env.root.querySelector('[data-settings-agent-bindings="true"]'));
    assert.match(env.root.textContent, /\/Users\/demo\/\.agents\/skills\/stonemark-ui-workflow\/SKILL\.md/u);
    assert.ok(env.root.querySelector('[data-agent-binding-row="codex"]'));
    assert.ok(env.root.querySelector('[data-agent-binding-row="antigravity"]'));

    env.root.querySelector('[data-agent-bind-btn="codex"]')!.click();
    await tick(6);
    env.root.querySelector('[data-agent-unbind-btn="antigravity"]')!.click();
    await tick(6);
    env.root.querySelector('[data-settings-sync-all-agents]')!.click();
    await tick(6);

    assert.deepEqual(syncCalls, ['bind:codex', 'unbind:antigravity', 'all']);

    env.root.querySelector('[data-tab="general"]')!.click();
    await tick(6);
    const reopenBtn = env.root.querySelector('[data-settings-open-onboarding]');
    assert.ok(reopenBtn, '设置常规页应提供重新打开产品使用引导的入口');
    reopenBtn.click();
    assert.equal(onboardingReopened, 1);

    cleanups.forEach((fn) => fn());
  } finally {
    env.restore();
  }
});
