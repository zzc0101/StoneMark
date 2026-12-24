import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

type MainModuleExports = typeof import('../src/desktop/main.js');

let cachedMainExports: Promise<MainModuleExports> | null = null;

const ELECTRON_STUB_SOURCE = `
export const app = {
  disableHardwareAcceleration() {},
  setPath() {},
  getPath() { return '/tmp/stonemark-annotate-import-guard-test'; },
  getAppPath() { return process.cwd(); },
  whenReady() { return new Promise(() => {}); },
  on() {},
  quit() {},
  exit() {},
  dock: { setIcon() {} },
};
export class BrowserWindow {}
export const Menu = { setApplicationMenu() {}, buildFromTemplate() { return {}; } };
export class View {}
export class WebContentsView {}
export const ipcMain = { handle() {}, on() {} };
export const shell = { showItemInFolder() {}, openExternal() {}, async openPath() { return ''; } };
export const dialog = {
  async showOpenDialog() { return { canceled: true, filePaths: [] }; },
  async showSaveDialog() { return { canceled: true }; },
  async showMessageBox() { return { response: 1 }; },
};
export const nativeImage = { createFromPath() { return { isEmpty() { return true; } }; } };
export const nativeTheme = { shouldUseDarkColors: false };
export const clipboard = { writeText() {} };
export const screen = { getCursorScreenPoint() { return { x: 0, y: 0 }; } };
export default {
  app, BrowserWindow, Menu, View, WebContentsView, ipcMain, shell, dialog, nativeImage, nativeTheme, clipboard, screen,
};
`;

async function loadMainExportsWithElectronMock(): Promise<MainModuleExports> {
  if (cachedMainExports) return cachedMainExports;
  cachedMainExports = (async () => {
    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'electron') {
          return { url: 'stonemark-test:electron-import-guard', shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'stonemark-test:electron-import-guard') {
          return { format: 'module', source: ELECTRON_STUB_SOURCE, shortCircuit: true };
        }
        return nextLoad(url, context);
      },
    });
    try {
      return await import('../src/desktop/main.js');
    } finally {
      hook.deregister();
    }
  })();
  return cachedMainExports;
}

class FakeNode {
  parentNode: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  _text = '';
  get textContent(): string {
    return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text;
  }
  set textContent(value: string) {
    this.childNodes = [];
    this._text = String(value ?? '');
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
}

class FakeText extends FakeNode {
  constructor(text: string) {
    super();
    this._text = text;
  }
}

class FakeClassList {
  private set = new Set<string>();
  constructor(private host: FakeElement) {}
  sync(value: string) {
    this.set = new Set(String(value || '').split(/\s+/u).filter(Boolean));
  }
  toString() {
    return [...this.set].join(' ');
  }
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
    this.host._className = this.toString();
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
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

function toKebab(key: string) {
  return key.replace(/[A-Z]/gu, (ch) => `-${ch.toLowerCase()}`);
}

class FakeElement extends FakeNode {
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
  rows = 0;
  width = 0;
  height = 0;
  _className = '';
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  classList: FakeClassList;
  dataset: Record<string, string>;
  listeners = new Map<string, Array<(ev: any) => void>>();

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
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

  get title(): string {
    return this.attrs.get('title') || '';
  }
  set title(val: string) {
    this.attrs.set('title', String(val));
  }

  get className() {
    return this._className;
  }
  set className(value: string) {
    this._className = String(value || '');
    this.classList.sync(this._className);
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
  }
  get isConnected(): boolean {
    return true;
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
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === 'open') this.open = false;
  }
  append(...nodes: Array<FakeNode | string>) {
    for (const item of nodes) {
      if (item == null) continue;
      const node = typeof item === 'string' ? new FakeText(item) : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
      if (this.tagName === 'SELECT' && node instanceof FakeElement && node.tagName === 'OPTION' && node.selected) {
        this.value = node.value;
      }
    }
  }
  prepend(...nodes: Array<FakeNode | string>) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const item = nodes[i];
      if (item == null) continue;
      const node = typeof item === 'string' ? new FakeText(item) : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.unshift(node);
    }
  }
  replaceChildren(...nodes: Array<FakeNode | string>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, listener: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: (ev: any) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(event: any) {
    const ev = {
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...event,
    };
    let cursor: FakeElement | null = this;
    while (cursor) {
      ev.currentTarget = cursor;
      for (const listener of [...(cursor.listeners.get(ev.type) || [])]) listener(ev);
      cursor = cursor.parentNode;
    }
    return !ev.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }
  focus() {}
  setPointerCapture() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1000, height: 600 };
  }
  getContext() {
    return {
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      clearRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fill: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      drawImage: () => {},
      save: () => {},
      restore: () => {},
    };
  }
  toDataURL() {
    return 'data:image/png;base64,MERGED';
  }
  matches(selector: string): boolean {
    if (selector.includes(',')) return selector.split(',').some((p) => this.matches(p.trim()));
    let rest = selector.trim();
    if (!rest) return false;
    while (rest.length) {
      const tag = /^[a-z][a-z0-9-]*/iu.exec(rest);
      if (tag) {
        if (this.tagName !== tag[0].toUpperCase()) return false;
        rest = rest.slice(tag[0].length);
        continue;
      }
      const cls = /^\.([a-z0-9_-]+)/iu.exec(rest);
      if (cls) {
        if (!this.classList.contains(cls[1])) return false;
        rest = rest.slice(cls[0].length);
        continue;
      }
      const idMatch = /^#([a-z0-9_-]+)/iu.exec(rest);
      if (idMatch) {
        if (this.id !== idMatch[1]) return false;
        rest = rest.slice(idMatch[0].length);
        continue;
      }
      const attr = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/iu.exec(rest);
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
  closest(selector: string): FakeElement | null {
    let cursor: FakeElement | null = this;
    while (cursor) {
      if (cursor.matches(selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const tick = async (times = 6) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
};

function installDomEnv() {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'location', 'history', 'localStorage', 'addEventListener', 'removeEventListener', 'requestAnimationFrame', 'Image'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const body = new FakeElement('body');
  const root = new FakeElement('section');
  body.append(root);
  const locationObj = { pathname: '/shell.html', search: '', hash: '#/workbench/annotate' };

  const doc: any = {
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (t: string) => new FakeText(t),
    createDocumentFragment: () => new FakeElement('fragment'),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, [...(docListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => docListeners.set(t, (docListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: any) => {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
  };
  const win: any = {
    document: doc,
    location: locationObj,
    history: { pushState() {}, replaceState() {}, back() {} },
    addEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, [...(winListeners.get(t) || []), fn]),
    removeEventListener: (t: string, fn: (ev: any) => void) => winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn)),
    dispatchEvent: (ev: any) => {
      const e = typeof ev === 'string' ? { type: ev } : ev;
      for (const fn of [...(winListeners.get(e.type) || [])]) fn(e);
      return true;
    },
  };
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: FakeNode,
    HTMLElement: FakeElement,
    Element: FakeElement,
    location: locationObj,
    history: win.history,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    addEventListener: win.addEventListener,
    removeEventListener: win.removeEventListener,
    requestAnimationFrame: (cb: () => void) => { queueMicrotask(cb); return 1; },
    Image: class {
      onload: (() => void) | null = null;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    },
  });

  return {
    win,
    doc,
    root,
    restore: () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

function makeValidManifest(name: string) {
  return {
    schemaVersion: 1,
    projectId: 'demo-parent',
    name,
    entryPageId: 'overview.index',
    resourceRoots: ['shared'],
    modules: [
      {
        id: 'overview',
        directory: 'modules/01-overview',
        pages: [{ id: 'overview.index', name: '总览', path: 'index.html' }],
      },
    ],
  };
}

test('icons.js 完整补齐 12 个 16×16 stroke-width=1.5 标注工具线性 SVG 图标', async () => {
  const env = installDomEnv();
  try {
    const icons = await import(pathToFileURL(path.resolve('src/desktop/ui/icons.js')).href) as {
      ICON_NAMES: readonly string[];
      svgIcon: (name: string) => string;
      iconEl: (name: string) => FakeElement;
    };
    const required = [
      'target-element',
      'text-select',
      'region-select',
      'page-full',
      'cursor',
      'rect-select',
      'ellipse',
      'arrow-up-right',
      'highlighter',
      'type',
      'redact',
      'pen',
    ];
    for (const name of required) {
      assert.ok(icons.ICON_NAMES.includes(name), `ICON_NAMES 应包含 ${name}`);
      const markup = icons.svgIcon(name);
      assert.match(markup, new RegExp(`data-icon="${name}"`), `${name} 应带 data-icon 属性`);
      assert.match(markup, /width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1\.5" stroke-linecap="round" stroke-linejoin="round"/u);
      assert.ok(markup.includes('<path ') || markup.includes('<rect ') || markup.includes('<ellipse '), `${name} 应含有效矢量路径`);
      const node = icons.iconEl(name);
      assert.equal(node.tagName, 'SVG');
      assert.equal(node.getAttribute('data-icon'), name);
      assert.equal(node.getAttribute('stroke-width'), '1.5');
    }
  } finally {
    env.restore();
  }
});

test('annotate.js 工具栏与顶栏全量纯图标化、接入 data-tooltip/data-tooltip-kbd、零原生 title 且解决中英冲突', async () => {
  const env = installDomEnv();
  try {
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      setProductSurface: async () => true,
      beginReview: async () => ({
        editorId: 'ed-icons-1',
        mode: 'annotate',
        image: { dataUrl: 'data:image/png;base64,FRAME', width: 1000, height: 600 },
        candidates: [
          { id: 'c1', kind: 'element', label: '主要按钮', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } },
        ],
        captureEvidence: { revisionId: 'R2', scenarioId: 'default', viewport: { width: 1440, height: 900 } },
      }),
      endReview: async () => true,
      listFeedbackIssues: async () => ({
        items: [{ reviewId: 'rv-1', status: 'draft', draft: { version: 1, fields: { expected: '按钮居中' }, target: { kind: 'element', rect: { x: 0.2, y: 0.2, width: 0.1, height: 0.1 } } } }],
        nextOffset: null,
      }),
    };
    env.win.stonemarkViewBridge = {
      snapshot: () => ({
        workspaceId: 'ws-icons',
        context: { kind: 'workspace', workspaceId: 'ws-icons' },
        index: {
          project: { name: 'UI 重构项目', entryPageId: 'p1' },
          pages: [
            { pageId: 'p1', name: '登录页', path: 'login.html', status: 'present' },
            { pageId: 'p2', name: '首页', path: 'home.html', status: 'present' },
          ],
        },
        preview: { workspaceId: 'ws-icons', revisionId: 'R2', pageId: 'p1', pagePath: 'login.html', scenarioId: null },
      }),
      bindCanvas: async () => {},
      flushCanvasBounds: async () => {},
    };
    env.win.stonemarkReviewCanvas = { suspend: async () => {}, restore: async () => {} };

    const { mountAnnotate } = await import(pathToFileURL(path.resolve('src/desktop/views/annotate.js')).href) as {
      mountAnnotate: (root: unknown, params?: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>;
    };
    const cleanups: Array<() => void> = [];
    await mountAnnotate(env.root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams(),
      signal: new AbortController().signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await tick(8);

    // 1. 全视图零原生 title（彻底防止与现代 Tooltip 双弹）
    const nativeTitled = env.root.querySelectorAll('[title]');
    assert.deepEqual(
      nativeTitled.map((el) => `${el.tagName}.${el.className}`),
      [],
      '标注页内任何元素均不应残留原生 title 属性',
    );

    // 2. 目标选择器 4 按钮：纯图标 + 对应图标名 + data-tooltip + aria-label
    const targetExpectations: Array<[string, string, string]> = [
      ['element', 'target-element', '拾取元素'],
      ['text', 'text-select', '拾取文字'],
      ['region', 'region-select', '框选区域'],
      ['page', 'page-full', '整页标注'],
    ];
    for (const [kind, iconName, tip] of targetExpectations) {
      const btn = env.root.querySelector(`[data-target-kind="${kind}"]`)!;
      assert.ok(btn, `应存在目标按钮 ${kind}`);
      assert.ok(btn.classList.contains('c-icon-tool'), `目标按钮 ${kind} 应使用 .c-icon-tool 样式`);
      assert.equal(btn.textContent.trim(), '', `目标按钮 ${kind} 应为纯图标，不含文字`);
      assert.equal(btn.querySelector('svg')?.getAttribute('data-icon'), iconName);
      assert.equal(btn.getAttribute('data-tooltip'), tip);
      assert.equal(btn.getAttribute('aria-label'), tip);
      assert.equal(btn.getAttribute('title'), null);
    }

    // 3. 矢量工具条 8 按钮：纯图标 + 对应图标名 + data-tooltip + aria-label
    const toolExpectations: Array<[string, string, string]> = [
      ['select', 'cursor', '拾取元素或矢量'],
      ['region', 'rect-select', '矩形框选'],
      ['ellipse', 'ellipse', '椭圆圈注'],
      ['arrow', 'arrow-up-right', '指向箭头'],
      ['highlight', 'highlighter', '荧光高亮'],
      ['text', 'type', '文字批注'],
      ['redact', 'redact', '脱敏遮盖'],
      ['pen', 'pen', '自由画笔'],
    ];
    for (const [toolId, iconName, tip] of toolExpectations) {
      const btn = env.root.querySelector(`[data-tool="${toolId}"]`)!;
      assert.ok(btn, `应存在矢量工具按钮 ${toolId}`);
      assert.ok(btn.classList.contains('c-icon-tool'), `矢量工具按钮 ${toolId} 应使用 .c-icon-tool 样式`);
      assert.equal(btn.textContent.trim(), '', `矢量工具按钮 ${toolId} 应为纯图标，不含文字`);
      assert.equal(btn.querySelector('svg')?.getAttribute('data-icon'), iconName);
      assert.equal(btn.getAttribute('data-tooltip'), tip);
      assert.equal(btn.getAttribute('aria-label'), tip);
      assert.equal(btn.getAttribute('title'), null);
    }

    // 4. 撤销 / 重做 / 清除标注 / 延迟捕获 / 顶栏模式切换按钮
    const undoBtn = env.root.querySelector('[data-undo]')!;
    const redoBtn = env.root.querySelector('[data-redo]')!;
    assert.equal(undoBtn.textContent.trim(), '', '撤销按钮应为纯图标');
    assert.equal(undoBtn.querySelector('svg')?.getAttribute('data-icon'), 'undo');
    assert.equal(undoBtn.getAttribute('data-tooltip'), '撤销上一步');
    assert.equal(undoBtn.getAttribute('aria-label'), '撤销上一步');
    assert.equal(undoBtn.getAttribute('data-tooltip-kbd'), '⌘Z');

    assert.equal(redoBtn.textContent.trim(), '', '重做按钮应为纯图标');
    assert.equal(redoBtn.querySelector('svg')?.getAttribute('data-icon'), 'redo');
    assert.equal(redoBtn.getAttribute('data-tooltip'), '重做上一步');
    assert.equal(redoBtn.getAttribute('aria-label'), '重做上一步');
    assert.equal(redoBtn.getAttribute('data-tooltip-kbd'), '⌘⇧Z');

    // 用画笔绘制一笔后验证清除标注纯图标按钮
    env.root.querySelector('[data-tool="pen"]')!.click();
    const shot = env.root.querySelector('.c-annotate-shot')!;
    shot.dispatchEvent({ type: 'pointerdown', clientX: 120, clientY: 120, pointerId: 1 });
    shot.dispatchEvent({ type: 'pointermove', clientX: 240, clientY: 180, pointerId: 1 });
    shot.dispatchEvent({ type: 'pointerup', clientX: 240, clientY: 180, pointerId: 1 });
    const clearBtn = env.root.querySelector('[data-clear-marks]')!;
    assert.ok(clearBtn, '存在矢量批注后应出现清除标注按钮');
    assert.equal(clearBtn.textContent.trim(), '', '清除标注按钮应为纯图标');
    assert.equal(clearBtn.querySelector('svg')?.getAttribute('data-icon'), 'trash');
    assert.equal(clearBtn.getAttribute('data-tooltip'), '清除标注');
    assert.equal(clearBtn.getAttribute('aria-label'), '清除标注');

    // 延迟捕获按钮纯图标 + 切换秒数后同步更新 tooltip
    const delaySelect = env.root.querySelector('[data-delay-select]')!;
    delaySelect.value = '3';
    delaySelect.dispatchEvent({ type: 'change' });
    const delayBtn = env.root.querySelector('[data-delay-capture]')!;
    assert.equal(delayBtn.textContent.trim(), '', '延迟捕获按钮应为纯图标');
    assert.equal(delayBtn.querySelector('svg')?.getAttribute('data-icon'), 'clock');
    assert.equal(delayBtn.getAttribute('data-tooltip'), '延迟 3s 捕获');
    assert.equal(delayBtn.getAttribute('aria-label'), '延迟 3s 捕获');

    // 顶栏模式切换按钮纯图标 + data-tooltip + kbd
    const browseBtn = env.root.querySelector('[data-mode-browse]')!;
    const annotateBtn = env.root.querySelector('[data-mode-annotate]')!;
    assert.equal(browseBtn.textContent.trim(), '', '顶栏浏览按钮应为纯图标');
    assert.equal(browseBtn.querySelector('svg')?.getAttribute('data-icon'), 'eye');
    assert.equal(browseBtn.getAttribute('data-tooltip'), '返回浏览模式');
    assert.equal(browseBtn.getAttribute('data-tooltip-kbd'), 'V');
    assert.equal(annotateBtn.textContent.trim(), '', '顶栏标注按钮应为纯图标');
    assert.equal(annotateBtn.querySelector('svg')?.getAttribute('data-icon'), 'annotate');
    assert.equal(annotateBtn.getAttribute('data-tooltip'), '当前处于标注取证模式');

    // 面板收起按钮切换时同步更新 data-tooltip 且不产生原生 title
    const panelBtn = env.root.querySelector('[data-panel-toggle]')!;
    assert.equal(panelBtn.getAttribute('data-tooltip'), '收起右侧标注面板');
    panelBtn.click();
    assert.equal(panelBtn.getAttribute('data-tooltip'), '展开右侧标注面板');
    assert.equal(panelBtn.getAttribute('title'), null);

    // 二次确认交互后仍零原生 title
    assert.deepEqual(env.root.querySelectorAll('[title]'), []);

    for (const fn of cleanups) fn();
    await tick(8);
  } finally {
    env.restore();
  }
});

test('findSuggestedParentProject 准确识别 1~3 层上级完整项目并遵守自身清单/深度/家目录/损坏清单/符号链接边界', async () => {
  const { findSuggestedParentProject } = await loadMainExportsWithElectronMock();
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-parent-guard-'));
  try {
    const resolvedSandbox = await realpath(sandbox);

    // 1. 构造合法父项目 + 1~4 层子目录
    const projectRoot = path.join(resolvedSandbox, 'ui-design');
    const level1 = path.join(projectRoot, 'modules');
    const level3 = path.join(projectRoot, 'modules', '01-overview', 'assets');
    const level4 = path.join(level3, 'deep');
    await mkdir(level4, { recursive: true });
    await writeFile(
      path.join(projectRoot, 'stonemark.project.json'),
      JSON.stringify(makeValidManifest('AgentStudio 平台 UI 重构原型'), null, 2),
      'utf8',
    );

    // 1 层子目录：命中父项目
    const hit1 = await findSuggestedParentProject(level1, { homeDir: resolvedSandbox });
    assert.deepEqual(hit1, { directory: projectRoot, name: 'AgentStudio 平台 UI 重构原型' });

    // 3 层子目录：仍在 3 层上限内，命中父项目
    const hit3 = await findSuggestedParentProject(level3, { homeDir: resolvedSandbox });
    assert.deepEqual(hit3, { directory: projectRoot, name: 'AgentStudio 平台 UI 重构原型' });

    // 4 层子目录：超过最多 3 层限制，返回 null
    const miss4 = await findSuggestedParentProject(level4, { homeDir: resolvedSandbox });
    assert.equal(miss4, null, '超过 3 层上级目录不应继续向上查找');

    // 2. 所选目录本身已包含 stonemark.project.json：返回 null
    const nestedProject = path.join(projectRoot, 'standalone-sub');
    await mkdir(nestedProject, { recursive: true });
    await writeFile(
      path.join(nestedProject, 'stonemark.project.json'),
      JSON.stringify(makeValidManifest('独立子项目'), null, 2),
      'utf8',
    );
    const selfHit = await findSuggestedParentProject(nestedProject, { homeDir: resolvedSandbox });
    assert.equal(selfHit, null, '目录本身已有 stonemark.project.json 时不应提醒上级项目');

    // 3. 遇到用户家目录停止：不检查 homeDir 本身也不越过 homeDir
    const fakeHome = path.join(resolvedSandbox, 'fake-home');
    const underHome = path.join(fakeHome, 'workspace-child');
    await mkdir(underHome, { recursive: true });
    await writeFile(
      path.join(fakeHome, 'stonemark.project.json'),
      JSON.stringify(makeValidManifest('不应读取的家目录项目'), null, 2),
      'utf8',
    );
    const stoppedAtHome = await findSuggestedParentProject(underHome, { homeDir: fakeHome });
    assert.equal(stoppedAtHome, null, '向上遇到用户家目录必须停止');

    // 4. 父目录清单损坏或不符合 schema：忽略并继续找更上一层合法项目
    const brokenParent = path.join(projectRoot, 'broken-parent');
    const underBroken = path.join(brokenParent, 'child');
    await mkdir(underBroken, { recursive: true });
    await writeFile(path.join(brokenParent, 'stonemark.project.json'), '{ invalid json', 'utf8');
    const skipBroken = await findSuggestedParentProject(underBroken, { homeDir: resolvedSandbox });
    assert.deepEqual(skipBroken, { directory: projectRoot, name: 'AgentStudio 平台 UI 重构原型' });

    const badSchemaParent = path.join(projectRoot, 'bad-schema-parent');
    const underBadSchema = path.join(badSchemaParent, 'child');
    await mkdir(underBadSchema, { recursive: true });
    await writeFile(path.join(badSchemaParent, 'stonemark.project.json'), JSON.stringify({ schemaVersion: 1, name: '缺字段' }), 'utf8');
    const skipBadSchema = await findSuggestedParentProject(underBadSchema, { homeDir: resolvedSandbox });
    assert.deepEqual(skipBadSchema, { directory: projectRoot, name: 'AgentStudio 平台 UI 重构原型' });

    // 5. 父目录清单为符号链接：安全忽略，不作为合法项目推荐
    const symlinkHost = path.join(resolvedSandbox, 'symlink-case');
    const symlinkChild = path.join(symlinkHost, 'sub');
    await mkdir(symlinkChild, { recursive: true });
    await symlink(
      path.join(projectRoot, 'stonemark.project.json'),
      path.join(symlinkHost, 'stonemark.project.json'),
    );
    const skipSymlink = await findSuggestedParentProject(symlinkChild, { homeDir: resolvedSandbox });
    assert.equal(skipSymlink, null, '符号链接形式的 stonemark.project.json 必须被安全忽略');
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('导入防呆主进程契约、/import 提示卡文案与方案 C 样式回归守卫', () => {
  const mainTs = readFileSync('src/desktop/main.ts', 'utf8');
  const appJs = readFileSync('src/desktop/ui/app.js', 'utf8');
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');

  // main.ts：d03:choose-inspect 扩展 suggestedParentProject，d03:open 安全校验签发 token，d03:initialize 仍只接受主 token
  assert.match(mainTs, /export async function findSuggestedParentProject\(/u);
  assert.match(mainTs, /suggestedParentProject\s*\?\s*\{\s*\.\.\.inspection,\s*suggestedParentProject\s*\}\s*:\s*inspection/u);
  assert.match(mainTs, /pendingD03Selection\?\.suggestedParent\?\.token === token/u);

  // app.js：/import 页面渲染防呆提示卡与一键改导入上级完整项目按钮，且不再渲染冗余的「从模板开始」卡片
  assert.match(appJs, /c-import-parent-guard/u);
  assert.match(appJs, /parentProjectGuard/u);
  assert.match(appJs, /useParentProject/u);
  assert.match(appJs, /检测到上级目录已有完整项目「\$\{parentName\}」/u);
  assert.match(appJs, /导入子目录可能导致共享样式与脚本加载失败/u);
  assert.match(appJs, /改导入上级完整项目/u);
  assert.doesNotMatch(appJs, /c-import-template/u, '/import 页不再渲染 .c-import-template 卡片');
  assert.doesNotMatch(appJs, /从模板开始/u, '/import 页不再渲染「从模板开始」文案');

  // app.css：标注纯图标工具栏与导入防呆提示卡亮/暗双主题样式完备，且清理了 .c-import-template 冗余样式
  assert.match(appCss, /\.c-ui \.c-annotate-toolbar \.c-annotate-target-island\{/u);
  assert.match(appCss, /\.c-ui \.c-annotate-head \.c-wb-modes\.c-annotate-modes\{/u);
  assert.match(appCss, /\.c-ui \.c-import-parent-guard\{/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-import-parent-guard-icon\{/u);
  assert.doesNotMatch(appCss, /\.c-import-template/u, 'app.css 不应残留 .c-import-template 冗余样式');
});
