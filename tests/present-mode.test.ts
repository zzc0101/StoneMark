import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import {
  computePresentCanvasLayout,
  computePresentOverlayBounds,
  isNarrowDeviceViewport,
  resolveDefaultPresentDisplayMode,
  supportsPresentDeviceToggle,
} from '../src/desktop/present-layout.js';

type Listener = (event: any) => void;

class MockNode {
  tagName: string;
  children: MockNode[] = [];
  parentNode: MockNode | null = null;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  listeners = new Map<string, Listener[]>();
  hidden = false;
  disabled = false;
  value = '';
  focused = false;
  isContentEditable = false;
  private _text = '';
  private _classes = new Set<string>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return [...this._classes].join(' ');
  }

  set className(val: string) {
    this._classes = new Set(String(val || '').split(/\s+/u).filter(Boolean));
  }

  get classList() {
    const classes = this._classes;
    return {
      add: (...names: string[]) => names.forEach((n) => n && classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      toggle: (name: string, force?: boolean) => {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name: string) => classes.has(name),
    };
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = String(val ?? '');
    this.children = [];
  }

  get childNodes(): MockNode[] {
    return this.children;
  }

  setAttribute(name: string, val: string): void {
    const str = String(val);
    if (name === 'class') {
      this.className = str;
      return;
    }
    this.attrs.set(name, str);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'class') return this.className;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  append(...items: Array<MockNode | string>): void {
    for (const item of items) {
      if (typeof item === 'string') {
        const t = new MockNode('#text');
        t.textContent = item;
        t.parentNode = this;
        this.children.push(t);
      } else if (item instanceof MockNode) {
        item.parentNode = this;
        this.children.push(item);
      }
    }
  }

  replaceChildren(...items: Array<MockNode | string>): void {
    this.children = [];
    this._text = '';
    this.append(...items);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((item) => item !== fn));
  }

  dispatchEvent(event: any): boolean {
    const evt = {
      target: this,
      currentTarget: this,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      defaultPrevented: false,
      ...event,
    };
    const list = [...(this.listeners.get(evt.type) || [])];
    for (const fn of list) fn(evt);
    return !evt.defaultPrevented;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus(): void {
    this.focused = true;
  }

  private matchesSimple(selector: string): boolean {
    const parts = selector.trim().split(/(?=[.#\[])/u).filter(Boolean);
    for (const part of parts) {
      if (part.startsWith('.')) {
        if (!this._classes.has(part.slice(1))) return false;
      } else if (part.startsWith('#')) {
        if (this.getAttribute('id') !== part.slice(1)) return false;
      } else if (part.startsWith('[')) {
        const m = part.match(/^\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/u);
        if (!m) return false;
        const val = this.getAttribute(m[1]!);
        if (m[2] === undefined) {
          if (val === null) return false;
        } else if (val !== m[2]) {
          return false;
        }
      } else if (this.tagName !== part.toUpperCase()) {
        return false;
      }
    }
    return parts.length > 0;
  }

  querySelectorAll(selector: string): MockNode[] {
    const out: MockNode[] = [];
    const walk = (node: MockNode) => {
      for (const child of node.children) {
        if (child.matchesSimple(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createMockDocument() {
  const documentElement = new MockNode('html');
  const body = new MockNode('body');
  const docListeners = new Map<string, Listener[]>();
  const doc: any = {
    documentElement,
    body,
    createElement: (tag: string) => new MockNode(tag),
    createElementNS: (_ns: string, tag: string) => new MockNode(tag),
    createTextNode: (text: string) => {
      const n = new MockNode('#text');
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: Listener) => {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: Listener) => {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent: (event: any) => {
      const evt = {
        preventDefault() { this.defaultPrevented = true; },
        defaultPrevented: false,
        ...event,
      };
      for (const fn of [...(docListeners.get(evt.type) || [])]) fn(evt);
      return !evt.defaultPrevented;
    },
  };
  return doc;
}

function createMockWindow() {
  const listeners = new Map<string, Listener[]>();
  return {
    addEventListener: (type: string, fn: Listener) => {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type: string, fn: Listener) => {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent: (event: any) => {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    },
  };
}

test('演示模式画布布局：桌面/响应式默认 100% 全屏铺满，移动端/窄屏默认居中真实设备尺寸并支持一键切换', () => {
  const screenBounds = { x: 0, y: 0, width: 1728, height: 1117 };

  // 1. 响应式与桌面默认 100% 铺满（responsiveNative = true, scale = 1，不再写死 1440×900）
  for (const pref of [
    { mode: 'responsive' as const, zoom: 'fit' as const },
    { mode: 'desktop' as const, width: 1440, height: 900, zoom: 'fit' as const },
    { mode: 'custom' as const, width: 1280, height: 800, zoom: 'fit' as const },
  ]) {
    assert.equal(resolveDefaultPresentDisplayMode(pref), 'fill');
    const result = computePresentCanvasLayout(screenBounds, pref, 'fill');
    assert.equal(result.responsiveNative, true, '桌面/响应式铺满模式应启用 responsiveNative');
    assert.equal(result.effectiveMode, 'responsive');
    assert.equal(result.targetWidth, 1728);
    assert.equal(result.targetHeight, 1117);
    assert.equal(result.layout.displayScale, 1);
    assert.equal(result.layout.emulationScale, 1);
    assert.deepEqual(result.layout.viewBounds, { x: 0, y: 0, width: 1728, height: 1117 });
  }

  // 2. 移动端 / 窄屏自定义默认按设备尺寸居中展示，避免强行拉宽破坏排版
  const mobilePref = { mode: 'mobile' as const, width: 390, height: 844, zoom: 'fit' as const };
  assert.equal(isNarrowDeviceViewport(mobilePref), true);
  assert.equal(resolveDefaultPresentDisplayMode(mobilePref), 'device');
  assert.equal(supportsPresentDeviceToggle(mobilePref), true);

  const mobileDevice = computePresentCanvasLayout(screenBounds, mobilePref, 'device');
  assert.equal(mobileDevice.responsiveNative, false);
  assert.equal(mobileDevice.effectiveMode, 'mobile');
  assert.equal(mobileDevice.targetWidth, 390);
  assert.equal(mobileDevice.targetHeight, 844);
  assert.equal(mobileDevice.layout.displayScale, 1, '足够大的屏幕上保持 1:1 真实设备尺寸');
  assert.equal(mobileDevice.layout.viewBounds.width, 390);
  assert.equal(mobileDevice.layout.viewBounds.height, 844);
  assert.equal(mobileDevice.layout.viewBounds.x, Math.floor((1728 - 390) / 2));
  assert.equal(mobileDevice.layout.viewBounds.y, Math.floor((1117 - 844) / 2));

  // 小屏窗口下移动端按设备尺寸等比自适应缩小，绝不溢出
  const smallBounds = { x: 0, y: 0, width: 1000, height: 680 };
  const smallMobile = computePresentCanvasLayout(smallBounds, mobilePref, 'device');
  assert.ok(smallMobile.layout.displayScale < 1, '窗口低于设备高度时应等比缩小');
  assert.ok(smallMobile.layout.viewBounds.height <= 680 - 24);
  assert.ok(smallMobile.layout.viewBounds.y >= 12);

  // 窄屏自定义（如平板 768×1024）同样默认居中设备尺寸
  const tabletPref = { mode: 'custom' as const, width: 768, height: 1024, zoom: 'fit' as const };
  assert.equal(isNarrowDeviceViewport(tabletPref), true);
  assert.equal(resolveDefaultPresentDisplayMode(tabletPref), 'device');

  // 移动端一键切到「铺满视口」后立刻按全屏原生渲染
  const mobileFill = computePresentCanvasLayout(screenBounds, mobilePref, 'fill');
  assert.equal(mobileFill.responsiveNative, true);
  assert.deepEqual(mobileFill.layout.viewBounds, { x: 0, y: 0, width: 1728, height: 1117 });
});

test('透明悬浮控制栏 WebContentsView bounds 计算：底部居中精准收敛且小窗安全夹紧', () => {
  const stage = { x: 0, y: 0, width: 1440, height: 900 };

  // 隐形底边居中唤醒条（面积占比极小）
  const hiddenRect = computePresentOverlayBounds(stage, { mode: 'hidden' });
  assert.equal(hiddenRect.y + hiddenRect.height, 900);
  assert.ok(hiddenRect.height <= 12 && hiddenRect.height >= 8);
  assert.equal(hiddenRect.x, Math.floor((1440 - hiddenRect.width) / 2));
  assert.ok((hiddenRect.width * hiddenRect.height) / (1440 * 900) < 0.002);

  // 默认收起态微缩胶囊（精准收敛在底部居中）
  const collapsedRect = computePresentOverlayBounds(stage, { mode: 'collapsed', width: 118, height: 54 });
  assert.equal(collapsedRect.width, 118);
  assert.equal(collapsedRect.height, 54);
  assert.equal(collapsedRect.x, Math.floor((1440 - 118) / 2));
  assert.equal(collapsedRect.y, 900 - 54);
  assert.ok((collapsedRect.width * collapsedRect.height) / (1440 * 900) < 0.006, '收起态胶囊面积应小于 0.6%');

  // 悬停展开态底部居中 Dock
  const expandedRect = computePresentOverlayBounds(stage, { mode: 'expanded', width: 420, height: 100 });
  assert.equal(expandedRect.width, 420);
  assert.equal(expandedRect.height, 100);
  assert.equal(expandedRect.x, Math.floor((1440 - 420) / 2));
  assert.equal(expandedRect.y, 900 - 100);

  // 页面目录向上居中展开态
  const dirRect = computePresentOverlayBounds(stage, { mode: 'directory', width: 420, height: 460 });
  assert.equal(dirRect.width, 420);
  assert.equal(dirRect.height, 460);
  assert.equal(dirRect.x, Math.floor((1440 - 420) / 2));
  assert.equal(dirRect.y, 900 - 460);

  // 极窄小窗边界夹紧（永不越界）
  const tinyStage = { x: 10, y: 20, width: 320, height: 240 };
  for (const mode of ['hidden', 'collapsed', 'expanded', 'directory', 'scenarios'] as const) {
    const r = computePresentOverlayBounds(tinyStage, { mode, width: 800, height: 800 });
    assert.ok(r.x >= tinyStage.x, `${mode} x 不得小于舞台左边界`);
    assert.ok(r.y >= tinyStage.y, `${mode} y 不得小于舞台顶边界`);
    assert.ok(r.x + r.width <= tinyStage.x + tinyStage.width, `${mode} 右边界不得越界`);
    assert.ok(r.y + r.height <= tinyStage.y + tinyStage.height, `${mode} 底边界不得越界`);
  }
});

test('独立悬浮控制栏 present-overlay.js：默认收起态、悬停展开、可搜索模块目录、多场景/设备切换、H 隐藏与中英文/暗色同步', async () => {
  const { createPresentOverlayController } = await import(
    pathToFileURL(path.resolve('src/desktop/views/present-overlay.js')).href
  ) as any;

  const doc = createMockDocument();
  const win = createMockWindow();
  const root = doc.createElement('div');
  root.className = 'po-stage';
  doc.body.append(root);

  const layouts: Array<{ mode: string; width?: number; height?: number }> = [];
  const actions: Array<Record<string, unknown>> = [];
  const hooks: {
    stateCb: ((s: any) => void) | null;
    cmdCb: ((c: any) => void) | null;
  } = { stateCb: null, cmdCb: null };

  const samplePages = [
    { pageId: 'p1', name: '订单列表', path: 'orders/list.html', moduleName: '订单' },
    { pageId: 'p2', name: '订单详情', path: 'orders/detail.html', moduleName: '订单' },
    { pageId: 'p3', name: '运营看板', path: 'ops/dashboard.html', moduleName: '运营' },
  ];
  const initialState = {
    theme: 'light',
    locale: 'zh-CN',
    pages: samplePages,
    currentPageId: 'p2',
    scenarios: [
      { id: '', name: '默认场景' },
      { id: 'review-failure', name: '审核失败' },
    ],
    currentScenarioId: 'review-failure',
    currentScenarioName: '审核失败',
    displayMode: 'device',
    canToggleDisplayMode: true,
  };

  const bridge = {
    ready: async () => initialState,
    setLayout: (layout: any) => { layouts.push(layout); },
    sendAction: (action: any) => { actions.push(action); },
    onState: (cb: any) => { hooks.stateCb = cb; return () => { hooks.stateCb = null; }; },
    onCommand: (cb: any) => { hooks.cmdCb = cb; return () => { hooks.cmdCb = null; }; },
  };

  const controller = createPresentOverlayController(root, bridge, {
    doc,
    win,
    collapseDelayMs: 30,
    initialState,
  });

  try {
    // 1. 默认收起态微缩胶囊（显示 2 / 3，不含静态文字「演示模式」，不含 .c-dots）
    assert.equal(controller.getMode(), 'collapsed');
    assert.equal(root.querySelector('.po-pill-count')?.textContent, '2 / 3');
    assert.equal(root.textContent.includes('演示模式'), false);
    assert.equal(root.querySelector('.c-dots'), null);
    assert.equal(layouts.at(-1)?.mode, 'collapsed');

    // 2. 鼠标悬停微缩胶囊 -> 展开底部居中 Dock
    root.querySelector('[data-present-pill]')!.dispatchEvent({ type: 'mouseenter' });
    assert.equal(controller.getMode(), 'expanded');
    assert.equal(layouts.at(-1)?.mode, 'expanded');
    assert.ok(root.querySelector('[data-action="prev"]'), '应有上一页图标按钮');
    assert.ok(root.querySelector('[data-action="next"]'), '应有下一页图标按钮');
    assert.ok(root.querySelector('[data-action="directory"]'), '应有页面目录触发器');
    assert.ok(root.querySelector('[data-action="scenarios"]'), '多场景项目应显示场景切换按钮');
    assert.ok(root.querySelector('[data-action="toggle-display-mode"]'), '窄屏/设备原型应显示铺满/设备尺寸切换按钮');
    assert.ok(root.querySelector('[data-action="annotate"]'), '应有标注当前页按钮');
    assert.ok(root.querySelector('[data-action="hide"]'), '应有隐藏悬浮条按钮');
    assert.ok(root.querySelector('[data-action="exit"]'), '应有退出演示按钮');
    assert.equal(root.textContent.includes('演示模式'), false, '展开态也不应包含无意义的静态文字「演示模式」');

    // 3. 点击页面目录触发器 -> 向上展开可搜索模块分组目录并选页
    root.querySelector('[data-action="directory"]')!.click();
    assert.equal(controller.getMode(), 'directory');
    assert.equal(layouts.at(-1)?.mode, 'directory');
    const groupLabels = root.querySelectorAll('.po-group-label').map((n: MockNode) => n.textContent);
    assert.deepEqual(groupLabels, ['订单', '运营'], '多模块页面应按模块分组展示');

    // 搜索框输入「运营」过滤出运营看板，输入含字母 h 不应触发隐藏
    const searchInput = root.querySelector('[data-present-page-search]')!;
    searchInput.value = '运营';
    searchInput.dispatchEvent({ type: 'input', target: searchInput });
    const filteredItems = root.querySelectorAll('.po-item');
    assert.equal(filteredItems.length, 1);
    assert.equal(filteredItems[0]!.dataset.pageId, 'p3');

    // 在搜索框内按 H 不得触发隐藏
    doc.dispatchEvent({ type: 'keydown', key: 'h', target: searchInput });
    assert.equal(controller.getMode(), 'directory');

    // 回车跳转选中页面并收起目录
    doc.dispatchEvent({ type: 'keydown', key: 'Enter', target: searchInput });
    assert.deepEqual(actions.at(-1), { type: 'open-page', pageId: 'p3' });
    assert.equal(controller.getMode(), 'expanded');

    // 4. 打开目录后按 Esc 先关闭目录，再按 Esc 才退出演示
    root.querySelector('[data-action="directory"]')!.click();
    assert.equal(controller.getMode(), 'directory');
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.body });
    assert.equal(controller.getMode(), 'expanded', '第一次 Esc 应先关闭目录弹层');
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.body });
    assert.deepEqual(actions.at(-1), { type: 'exit' }, '无弹层时 Esc 应退出演示');

    // 5. 多场景切换与单场景自动隐藏
    root.querySelector('[data-action="scenarios"]')!.click();
    assert.equal(controller.getMode(), 'scenarios');
    root.querySelector('[data-scenario-id=""]')!.click();
    assert.deepEqual(actions.at(-1), { type: 'select-scenario', scenarioId: '' });

    // 单场景 + 桌面原生铺满：场景按钮与设备切换按钮自动隐藏
    hooks.stateCb?.({
      ...initialState,
      theme: 'dark',
      locale: 'en-US',
      scenarios: [],
      canToggleDisplayMode: false,
      displayMode: 'fill',
    });
    assert.equal(doc.documentElement.dataset.theme, 'dark', '应实时同步暗色主题');
    assert.equal(doc.documentElement.dataset.locale, 'en-US', '应实时同步英文语言');
    assert.equal(root.querySelector('[data-action="scenarios"]'), null, '单场景项目不显示场景切换');
    assert.equal(root.querySelector('[data-action="toggle-display-mode"]'), null, '无设备切换需求时不显示切换按钮');
    assert.equal(root.querySelector('[data-action="exit"]')?.textContent, 'Exit');

    // 6. H 键与隐藏按钮：切到极薄隐形底边唤醒条，移入唤醒条再唤出
    doc.dispatchEvent({ type: 'keydown', key: 'h', target: doc.body });
    assert.equal(controller.getMode(), 'hidden');
    assert.equal(layouts.at(-1)?.mode, 'hidden');
    assert.ok(root.querySelector('[data-present-wake]'), '隐藏态应仅保留底边居中唤醒条');

    root.querySelector('[data-present-wake]')!.dispatchEvent({ type: 'mouseenter' });
    assert.equal(controller.getMode(), 'expanded');

    // 7. 离开 Dock 后自动柔和收拢回微缩胶囊
    root.querySelector('[data-present-dock]')!.dispatchEvent({ type: 'mouseleave' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(controller.getMode(), 'collapsed', '离开控制栏后应自动收拢回微缩胶囊');

    // 8. 外部命令 toggle-hidden 与翻页快捷键
    hooks.cmdCb?.({ type: 'toggle-hidden' });
    assert.equal(controller.getMode(), 'hidden');
    doc.dispatchEvent({ type: 'keydown', key: 'PageUp', target: doc.body });
    assert.deepEqual(actions.at(-1), { type: 'prev' });
    doc.dispatchEvent({ type: 'keydown', key: 'PageDown', target: doc.body });
    assert.deepEqual(actions.at(-1), { type: 'next' });
  } finally {
    controller.destroy();
  }
});

test('演示模式源码与桥接契约：全屏 inset:0、透明 WebContentsView 生命周期、Preload 最小权限与快捷键透传', () => {
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const mainSrc = readFileSync('src/desktop/main.ts', 'utf8');
  const preloadSrc = readFileSync('src/desktop/preload.cjs', 'utf8');
  const overlayPreloadSrc = readFileSync('src/desktop/present-overlay-preload.cjs', 'utf8');
  const previewInputSrc = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const presentHtml = readFileSync('src/desktop/present-overlay.html', 'utf8');

  // 1. workbench.css：.c-present-screen 全屏铺满 inset:0，不再留底部 80px 灰条
  assert.match(workbenchCss, /\.c-ui \.c-present-screen\{[^}]*inset:0;/u);
  assert.doesNotMatch(workbenchCss, /\.c-present-screen\{[^}]*inset:0 0 80px/u);
  assert.match(workbenchCss, /\.c-ui\.c-present \.c-sidebar,/u);

  // 2. main.ts：不再写死 1440×900，使用 computePresentCanvasLayout 与透明 WebContentsView
  assert.match(mainSrc, /computePresentCanvasLayout\(bounds,\s*viewportPreference,\s*presentDisplayMode\)/u);
  assert.match(mainSrc, /overlay\.setBackgroundColor\('#00000000'\)/u);
  assert.match(mainSrc, /present-overlay-preload\.cjs/u);
  assert.match(mainSrc, /present-overlay\.html/u);
  assert.match(mainSrc, /disposePresentOverlayView\(\)/u);
  assert.match(mainSrc, /d05:present-overlay-sync/u);
  assert.match(mainSrc, /d05:present-overlay-layout/u);
  assert.match(mainSrc, /d05:present-overlay-action/u);

  // 3. preview-input.cjs 支持 PageUp / PageDown / KeyH 透传
  assert.match(previewInputSrc, /event\.code === 'PageUp'/u);
  assert.match(previewInputSrc, /event\.code === 'PageDown'/u);
  assert.match(previewInputSrc, /event\.code === 'KeyH'/u);

  // 4. present-overlay-preload.cjs 正确暴露最小权限 API
  let exposedName = '';
  let exposedApi: Record<string, unknown> | null = null;
  vm.runInNewContext(overlayPreloadSrc, {
    require: (id: string) => {
      assert.equal(id, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld: (name: string, api: Record<string, unknown>) => {
            exposedName = name;
            exposedApi = api;
          },
        },
        ipcRenderer: {
          invoke: () => Promise.resolve(),
          send: () => undefined,
          on: () => undefined,
          removeListener: () => undefined,
        },
      };
    },
  });
  assert.equal(exposedName, 'stonemarkPresentOverlay');
  assert.ok(exposedApi);
  for (const fn of ['ready', 'sendAction', 'setLayout', 'onState', 'onCommand']) {
    assert.equal(typeof (exposedApi as Record<string, unknown>)[fn], 'function', `浮层 preload 应暴露 ${fn}`);
  }

  // 5. preload.cjs 暴露主壳浮层同步桥接
  assert.match(preloadSrc, /syncPresentOverlayState:/u);
  assert.match(preloadSrc, /onPresentOverlayAction:/u);
  assert.match(preloadSrc, /togglePresentOverlayHidden:/u);

  // 6. 浮层 HTML 引用正确的相对样式与模块脚本
  assert.match(presentHtml, /href="\.\/styles\/present-overlay\.css"/u);
  assert.match(presentHtml, /src="\.\/views\/present-overlay\.js"/u);
});

test('mountPresent 视图：全屏挂载、同步页面与多场景到透明浮层、响应浮层动作及设备阴影幕布更新', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLoc = (globalThis as any).location;
  const prevStorage = (globalThis as any).localStorage;
  const prevNode = (globalThis as any).Node;
  const prevElement = (globalThis as any).Element;
  const prevHtmlEl = (globalThis as any).HTMLElement;
  const doc = createMockDocument();
  const win = createMockWindow() as any;

  const uiHost = doc.createElement('div');
  uiHost.className = 'c-ui';
  const root = doc.createElement('section');
  uiHost.append(root);
  doc.body.append(uiHost);

  const syncedPayloads: any[] = [];
  const openedPages: any[] = [];
  const surfaces: string[] = [];
  const boundSlots: any[] = [];
  const hooks: {
    overlayActionCb: ((a: any) => void) | null;
    viewportCb: ((vp: any) => void) | null;
  } = { overlayActionCb: null, viewportCb: null };
  let hiddenToggleCount = 0;

  const snapshot = {
    workspaceId: 'ws-present',
    preview: { revisionId: 'R18', pageId: 'p1', scenarioId: 'review-failure' },
    index: {
      project: {
        name: '订单演示',
        entryPageId: 'p1',
        modules: [
          { id: 'm1', name: '订单' },
          { id: 'm2', name: '运营' },
        ],
      },
      pages: [
        { pageId: 'p1', name: '订单列表', path: 'orders/list.html', moduleId: 'm1', status: 'present' },
        { pageId: 'p2', name: '运营看板', path: 'ops/dashboard.html', moduleId: 'm2', status: 'present' },
      ],
      scenarios: [
        { id: 'review-failure', name: '审核失败', entryPageId: 'p1' },
        { id: 'review-success', name: '审核成功', entryPageId: 'p2' },
      ],
    },
  };

  win.location = { hash: '#/present', pathname: '/shell.html', search: '' };
  win.localStorage = { getItem: () => 'zh-CN', setItem: () => undefined };
  win.stonemarkTheme = { get: () => 'dark' };
  win.stonemarkViewBridge = {
    snapshot: () => snapshot,
    subscribe: (fn: () => void) => { fn(); return () => undefined; },
    bindCanvas: async (slot: any) => { boundSlots.push(slot); },
    flushCanvasBounds: async () => undefined,
  };
  win.stonemarkDesktop = {
    setProductSurface: async (surface: string) => { surfaces.push(surface); return true; },
    syncPresentOverlayState: async (payload: any) => {
      syncedPayloads.push(payload);
      return { displayMode: 'device', canToggleDisplayMode: true };
    },
    onPresentOverlayAction: (cb: any) => { hooks.overlayActionCb = cb; return () => { hooks.overlayActionCb = null; }; },
    onPreviewViewport: (cb: any) => { hooks.viewportCb = cb; return () => { hooks.viewportCb = null; }; },
    onProductPreviewSignal: () => () => undefined,
    togglePresentOverlayHidden: async () => { hiddenToggleCount += 1; return true; },
    openPage: async (...args: any[]) => { openedPages.push(args); return true; },
  };

  globalThis.document = doc;
  globalThis.window = win;
  (globalThis as any).location = win.location;
  (globalThis as any).localStorage = win.localStorage;
  (globalThis as any).Node = MockNode;
  (globalThis as any).Element = MockNode;
  (globalThis as any).HTMLElement = MockNode;

  const cleanups: Array<() => void> = [];
  try {
    const { mountPresent } = await import(
      pathToFileURL(path.resolve('src/desktop/views/present.js')).href
    ) as any;

    await mountPresent(root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });

    assert.ok(uiHost.classList.contains('c-present'));
    assert.deepEqual(surfaces, ['present']);
    assert.ok(boundSlots[0]?.getAttribute('id') === 'c-present-canvas');

    const lastPayload = syncedPayloads.at(-1);
    assert.ok(lastPayload, '应向原生透明浮层同步演示状态');
    assert.equal(lastPayload.theme, 'dark');
    assert.equal(lastPayload.visible, true);
    assert.equal(lastPayload.pages.length, 2);
    assert.equal(lastPayload.pages[0].moduleName, '订单');
    assert.equal(lastPayload.pages[1].moduleName, '运营');
    assert.equal(lastPayload.scenarios.length, 3, '多场景项目应包含默认场景 + 2 个命名场景');

    // 浮层触发选页、下一页、切场景
    hooks.overlayActionCb?.({ type: 'next' });
    assert.deepEqual(openedPages.at(-1), ['ws-present', 'R18', 'review-failure', 'p2']);

    hooks.overlayActionCb?.({ type: 'open-page', pageId: 'p1' });
    assert.deepEqual(openedPages.at(-1), ['ws-present', 'R18', 'review-failure', 'p1']);

    hooks.overlayActionCb?.({ type: 'select-scenario', scenarioId: 'review-success' });
    assert.deepEqual(openedPages.at(-1), ['ws-present', 'R18', 'review-success', 'p2']);

    // 移动端设备尺寸下同步幕布与阴影外框
    hooks.viewportCb?.({
      mode: 'mobile',
      width: 390,
      height: 844,
      artboardRect: { x: 525, y: 28, width: 390, height: 844 },
      stageSize: { width: 1440, height: 900 },
    });
    const screenEl = root.querySelector('.c-present-screen')!;
    const frameEl = root.querySelector('.c-present-device-frame')!;
    assert.ok(screenEl.classList.contains('c-present-device-backdrop'));
    assert.equal(frameEl.hidden, false);
    assert.equal(frameEl.style.left, '525px');
    assert.equal(frameEl.style.width, '390px');

    // 按 H 键切换浮层隐藏
    doc.dispatchEvent({ type: 'keydown', key: 'h', target: doc.body });
    assert.equal(hiddenToggleCount, 1);

    // 卸载清理
    for (const fn of cleanups) fn();
    assert.equal(uiHost.classList.contains('c-present'), false);
    assert.equal(surfaces.at(-1), 'workbench');
    assert.equal(boundSlots.at(-1), null);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    (globalThis as any).location = prevLoc;
    (globalThis as any).localStorage = prevStorage;
    (globalThis as any).Node = prevNode;
    (globalThis as any).Element = prevElement;
    (globalThis as any).HTMLElement = prevHtmlEl;
  }
});
