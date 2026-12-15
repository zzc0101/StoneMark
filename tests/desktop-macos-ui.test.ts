import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

type I18nModule = {
  translateText: (raw: string, locale?: 'zh-CN' | 'en-US') => string;
};

async function importI18n(): Promise<I18nModule> {
  return import('../src/desktop/ui/i18n.js' as string) as Promise<I18nModule>;
}

test('i18n.js 完整覆盖 macOS ⌘ 缩放提示、抓手模式与快捷键面板中英文翻译', async () => {
  const { translateText } = await importI18n();

  assert.equal(translateText('缩小画布（⌘+-）', 'en-US'), 'Zoom Out (⌘+-)');
  assert.equal(translateText('放大画布（⌘++）', 'en-US'), 'Zoom In (⌘++)');
  assert.equal(translateText('重置画布缩放（⌘+0）', 'en-US'), 'Reset Canvas Zoom (⌘+0)');
  assert.equal(translateText('缩小画布（⌘+滚轮向下 或 ⌘+-）', 'en-US'), 'Zoom Out (⌘+Wheel Down or ⌘+-)');
  assert.equal(translateText('放大画布（⌘+滚轮向上 或 ⌘++）', 'en-US'), 'Zoom In (⌘+Wheel Up or ⌘++)');
  assert.equal(
    translateText('当前画布比例，点击恢复适应窗口（⌘+滚轮缩放，⌘+0 复位）', 'en-US'),
    'Current canvas zoom, click to fit window (⌘+Wheel to zoom, ⌘+0 to reset)',
  );
  assert.equal(
    translateText('切换画布抓手模式：滚轮直接缩放、左键拖动画布（按 Esc 返回交互）', 'en-US'),
    'Toggle canvas hand mode: wheel to zoom, drag to pan (Esc to exit)',
  );
  assert.equal(
    translateText('抓手模式：滚轮直接缩放 · 左键拖动画布 · 按 Esc 退出', 'en-US'),
    'Hand mode: Wheel to zoom · Drag to pan · Press Esc to exit',
  );
  assert.equal(
    translateText('⌘+滚轮或双指捏合缩放 · 空格+拖动画布 · 双击空白处复位', 'en-US'),
    '⌘+Wheel or pinch to zoom · Space+Drag to pan · Double-click backdrop to reset',
  );
  assert.equal(translateText('⌘+滚轮 / + / - / 0', 'en-US'), '⌘+Wheel / + / - / 0');
  assert.equal(translateText('Ctrl+滚轮 / + / - / 0', 'en-US'), 'Ctrl+Wheel / + / - / 0');
  assert.equal(translateText('快捷取证', 'en-US'), 'Quick evidence capture');
});

test('app.js 快捷键弹窗在 macOS 使用 ⌘+Shift+K 与独立 kbd/span 结构以支持中英文翻译', () => {
  const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
  assert.match(appSource, /const wheelModKey = isMac \? '⌘\+滚轮' : 'Ctrl\+滚轮';/u);
  assert.match(appSource, /const quickCaptureKey = isMac \? '⌘\+Shift\+K' : 'Ctrl\+Shift\+K';/u);
  assert.match(appSource, /<kbd>\$\{wheelModKey\} \/ \+ \/ - \/ 0<\/kbd><span>缩放或复位画布<\/span>/u);
  assert.match(appSource, /<kbd>\$\{quickCaptureKey\}<\/kbd><span>快捷取证<\/span>/u);
});

test('handoff-panel.js 按平台显示 ⌘C 或 Ctrl+C 复制提示', async () => {
  const source = readFileSync('src/desktop/handoff-panel.js', 'utf8');
  const shell = readFileSync('src/desktop/shell.html', 'utf8');

  function runWithPlatform(platform: 'darwin' | 'win32') {
    const ids = [...shell.matchAll(/id="([^"]+)"/g)].map((m) => m[1]!);
    const nodes = new Map<string, any>();
    for (const id of ids) {
      const listeners = new Map<string, Array<(...args: any[]) => void>>();
      nodes.set(id, {
        id,
        value: '',
        textContent: '',
        className: '',
        hidden: false,
        disabled: false,
        open: false,
        placeholder: '',
        focus() {},
        select() {},
        showModal() { this.open = true; },
        close() { this.open = false; },
        replaceChildren() {},
        setAttribute() {},
        addEventListener(type: string, fn: (...args: any[]) => void) {
          listeners.set(type, [...(listeners.get(type) || []), fn]);
        },
        fire(type: string) {
          for (const fn of listeners.get(type) || []) fn({ preventDefault() {} });
        },
      });
    }
    const win: any = {
      stonemarkDesktop: { platform },
      stonemarkReviewCanvas: { suspend: async () => {}, restore: async () => {} },
      stonemarkFlowContext: () => ({ kind: 'workspace', workspaceId: 'ws-1' }),
    };
    const doc: any = {
      activeElement: null,
      querySelector: (sel: string) => nodes.get(sel.slice(1)) || null,
    };
    runInNewContext(source, { window: win, document: doc, Map, Set, Promise, String, Boolean, Number, Object, Array, Error, JSON });
    nodes.get('handoff-copy-selection').fire('click');
    const instMsg = nodes.get('handoff-message').textContent;
    nodes.get('handoff-select-configuration').fire('click');
    const cfgMsg = nodes.get('handoff-message').textContent;
    return { instMsg, cfgMsg };
  }

  const mac = runWithPlatform('darwin');
  assert.ok(mac.instMsg.includes('⌘C'), `macOS 应提示 ⌘C，实际：${mac.instMsg}`);
  assert.ok(!mac.instMsg.includes('Ctrl+C'));
  assert.ok(mac.cfgMsg.includes('⌘C'), `macOS 应提示 ⌘C，实际：${mac.cfgMsg}`);

  const win = runWithPlatform('win32');
  assert.ok(win.instMsg.includes('Ctrl+C'), `Windows 应提示 Ctrl+C，实际：${win.instMsg}`);
  assert.ok(win.cfgMsg.includes('Ctrl+C'), `Windows 应提示 Ctrl+C，实际：${win.cfgMsg}`);
});

test('workbench.js 在 macOS 下展示触控板友好提示，并过滤空白区水平与微小惯性误触同时保留捏合缩放', async () => {
  const wheelCalls: any[] = [];
  class MiniNode {
    parentNode: MiniElement | null = null;
    childNodes: MiniNode[] = [];
    _text = '';
    get textContent(): string { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text; }
    set textContent(v: string) { this.childNodes = []; this._text = String(v ?? ''); }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) this.parentNode.childNodes.splice(i, 1);
      this.parentNode = null;
    }
  }
  class MiniText extends MiniNode { constructor(text: string) { super(); this._text = text; } }
  class MiniElement extends MiniNode {
    tagName: string;
    id = '';
    value = '';
    title = '';
    disabled = false;
    hidden = false;
    selected = false;
    checked = false;
    type = '';
    attrs = new Map<string, string>();
    classes = new Set<string>();
    listeners = new Map<string, Array<{ fn: (e: any) => void; options?: any }>>();
    dataset: Record<string, string>;
    style: Record<string, string> = {};
    classList = {
      add: (...items: string[]) => items.forEach((i) => i && this.classes.add(i)),
      remove: (...items: string[]) => items.forEach((i) => i && this.classes.delete(i)),
      toggle: (item: string, force?: boolean) => {
        const on = force === undefined ? !this.classes.has(item) : Boolean(force);
        if (on) this.classes.add(item); else this.classes.delete(item);
        return on;
      },
      contains: (item: string) => this.classes.has(item),
    };
    constructor(tag: string) {
      super();
      this.tagName = tag.toUpperCase();
      this.dataset = new Proxy({} as Record<string, string>, {
        get: (_t, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`),
        set: (_t, prop: string, val: string) => { this.attrs.set(`data-${prop.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`, String(val)); return true; },
      });
    }
    get className() { return [...this.classes].join(' '); }
    set className(v: string) { this.classes = new Set(String(v || '').split(/\s+/u).filter(Boolean)); }
    get children(): MiniElement[] { return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement); }
    get isConnected() { return true; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 700, right: 1000, bottom: 700 }; }
    closest(selector: string): MiniElement | null {
      let cur: MiniElement | null = this;
      while (cur) { if (cur.matches(selector)) return cur; cur = cur.parentNode; }
      return null;
    }
    setAttribute(name: string, value: string) {
      const str = String(value);
      this.attrs.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
    }
    getAttribute(name: string) {
      if (name === 'id') return this.id || null;
      if (name === 'class') return this.className || null;
      return this.attrs.get(name) ?? null;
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
    replaceChildren(...nodes: Array<MiniNode | string | null | undefined>) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      this.append(...nodes);
    }
    addEventListener(type: string, fn: (e: any) => void, options?: any) {
      this.listeners.set(type, [...(this.listeners.get(type) || []), { fn, options }]);
    }
    removeEventListener(type: string, fn: (e: any) => void) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item.fn !== fn));
    }
    dispatchEvent(event: any) {
      event.target ??= this;
      event.currentTarget = this;
      event.defaultPrevented ??= false;
      event.preventDefault ??= () => { event.defaultPrevented = true; };
      event.stopPropagation ??= () => {};
      for (const entry of [...(this.listeners.get(event.type) || [])]) entry.fn(event);
      return !event.defaultPrevented;
    }
    matches(selector: string): boolean {
      if (selector.startsWith('#')) return this.id === selector.slice(1);
      if (selector.startsWith('.')) return selector.slice(1).split('.').every((c) => this.classes.has(c));
      return this.tagName === selector.toUpperCase();
    }
    querySelectorAll(selector: string): MiniElement[] {
      const out: MiniElement[] = [];
      const walk = (el: MiniElement) => {
        for (const child of el.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  const body = new MiniElement('body');
  const root = new MiniElement('section');
  body.append(root);
  const currentVp = { mode: 'desktop', width: 1440, height: 900, zoom: 'fit', displayScale: 0.7, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false };
  const doc: any = { body, createElement: (tag: string) => new MiniElement(tag), createTextNode: (t: string) => new MiniText(t), querySelector: (s: string) => body.querySelector(s), querySelectorAll: (s: string) => body.querySelectorAll(s) };
  const win: any = {
    document: doc,
    location: { hash: '#/workbench', pathname: '/shell.html', search: '' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
    stonemarkDesktop: {
      platform: 'darwin',
      previewViewport: async () => currentVp,
      onPreviewViewport: () => () => {},
      zoomCanvasByWheel: async (payload: any) => { wheelCalls.push(payload); return currentVp; },
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    },
    stonemarkViewBridge: {
      snapshot: () => ({
        workspaceId: 'ws-mac',
        context: { kind: 'workspace', workspaceId: 'ws-mac' },
        index: { project: { name: 'macOS测试', entryPageId: 'p1' }, pages: [{ pageId: 'p1', name: '首页', path: 'index.html', status: 'present' }] },
        preview: { workspaceId: 'ws-mac', revisionId: 'R1', pageId: 'p1', pagePath: 'index.html', scenarioId: null },
        history: { revisions: [{ revisionId: 'R1' }] },
      }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    },
  };
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: MiniNode,
    HTMLElement: MiniElement,
    Element: MiniElement,
    location: win.location,
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, String(v)) },
  });

  const modPath: string = '../src/desktop/views/workbench.js';
  const { mountWorkbench } = await import(modPath);
  const cleanups: Array<() => void> = [];
  mountWorkbench(root, {}, { isCurrent: () => true, cleanup: (fn: () => void) => cleanups.push(fn) });
  await new Promise((resolve) => setImmediate(resolve));

  const stage = root.querySelector('.c-stage')!;
  const canvasWrap = root.querySelector('.c-canvas')!;
  const canvasBar = root.querySelector('.c-canvas-bar')!;
  assert.ok(canvasBar.textContent.includes('双指捏合缩放'), 'macOS 状态栏应展示触控板捏合提示');
  assert.ok(canvasBar.textContent.includes('空格+拖动画布'), 'macOS 状态栏应保留空格拖动提示');
  assert.ok(!canvasBar.textContent.includes('中键'), 'macOS 状态栏不应提示依赖中键');

  // 水平主导滑动（空白区无修饰键）不应触发缩放
  const horizontalEv = { type: 'wheel', target: canvasWrap, deltaX: 25, deltaY: 3, deltaMode: 0, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  stage.dispatchEvent(horizontalEv);
  assert.equal(horizontalEv.defaultPrevented, false);
  assert.equal(wheelCalls.length, 0);

  // macOS 空白区微小惯性抖动（|deltaY| < 4，无修饰键）不应触发缩放
  const tinyInertiaEv = { type: 'wheel', target: canvasWrap, deltaX: 0, deltaY: 1.5, deltaMode: 0, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  stage.dispatchEvent(tinyInertiaEv);
  assert.equal(tinyInertiaEv.defaultPrevented, false);
  assert.equal(wheelCalls.length, 0);

  // 触控板捏合（ctrlKey: true，微小浮点 deltaY）必须正常响应
  const pinchEv = { type: 'wheel', target: canvasWrap, clientX: 200, clientY: 200, deltaX: 0, deltaY: -0.5, deltaMode: 0, ctrlKey: true, metaKey: false, altKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  stage.dispatchEvent(pinchEv);
  assert.equal(pinchEv.defaultPrevented, true);
  assert.equal(wheelCalls.length, 1);
  assert.equal(wheelCalls[0].deltaY, -0.5);

  for (const fn of cleanups) fn();
});

test('settings.js Antigravity MCP 配置路径与 macOS CSS 细节优化均已生效', () => {
  const settingsSource = readFileSync('src/desktop/views/settings.js', 'utf8');
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');

  assert.ok(settingsSource.includes('~/.gemini/antigravity/mcp_config.json'), 'Antigravity MCP 路径提示应与标准目录一致');
  assert.match(appCss, /--mono:"SF Mono",Menlo,Monaco,/u, '等宽字体栈应优先 SF Mono / Menlo / Monaco');
  assert.match(appCss, /\.c-ui \.c-content\{[^}]*overscroll-behavior:contain/u);
  assert.match(workbenchCss, /\.c-ui \.c-content\{[^}]*overscroll-behavior:contain/u);
  assert.match(workbenchCss, /\.c-ui \.c-wb-select\{[^}]*appearance:none;-webkit-appearance:none;/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] ::-webkit-scrollbar-thumb\s*\{/u);
  assert.match(qualityCss, /\.c-ui \.c-settings-field select\s*\{[^}]*appearance:none;\s*-webkit-appearance:none;/u);
});
