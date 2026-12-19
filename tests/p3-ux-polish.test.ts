import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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
  disabled = false;
  hidden = false;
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

  get children(): MiniEl[] {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get className(): string {
    return this.attrs.get('class') || '';
  }

  set className(val: string) {
    this.attrs.set('class', String(val || ''));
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

  set textContent(val: string) {
    this._text = String(val ?? '');
    if (this.nodeType !== 3) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
    }
  }

  setAttribute(name: string, val: string) {
    this.attrs.set(name, String(val));
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  append(...items: Array<MiniEl | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      const node = typeof item === 'string'
        ? (() => { const t = new MiniEl('#text', 3); t._text = item; return t; })()
        : item;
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

  focus() {}

  getBoundingClientRect() {
    return { left: 10, top: 56, right: 194, bottom: 88, width: 184, height: 32 };
  }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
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

function installMiniDom() {
  const saved = new Map<string, unknown>();
  const keys = ['window', 'document', 'Node', 'HTMLElement', 'Element', 'localStorage', 'location', 'history', 'CustomEvent', 'Event', 'requestAnimationFrame'];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new MiniEl('html');
  const body = new MiniEl('body');
  const store = new Map<string, string>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { pathname: '/', search: '', hash: '#/' };

  const doc: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    createTextNode: (t: string) => { const n = new MiniEl('#text', 3); n._text = String(t ?? ''); return n; },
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
    Node: MiniEl,
    HTMLElement: MiniEl,
    Element: MiniEl,
    localStorage,
    location: locationObj,
    history: win.history,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    CustomEvent: class { type: string; detail?: unknown; constructor(t: string, i?: { detail?: unknown }) { this.type = t; this.detail = i?.detail; } },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
  });

  return {
    win,
    doc,
    body,
    store,
    restore: () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

test('P3 人话化格式化工具：formatRevisionLabel / formatProjectDisplayName / formatPlatformLabel 全面消除内部开发词', async () => {
  const labels = await import(pathToFileURL(path.resolve('src/desktop/ui/labels.js')).href) as {
    formatRevisionLabel: (id: unknown, opts?: Record<string, unknown>) => string;
    formatProjectDisplayName: (name: unknown, locale?: string) => string;
    formatPlatformLabel: (platform: unknown) => string;
  };

  // formatRevisionLabel：中英文、基线、最新、时间、短格式与兜底
  assert.equal(labels.formatRevisionLabel('R1', { locale: 'zh-CN' }), '第 1 版');
  assert.equal(labels.formatRevisionLabel('R1', { isBaseline: true, locale: 'zh-CN' }), '第 1 版（基线）');
  assert.equal(labels.formatRevisionLabel('R2', { isLatest: true, locale: 'zh-CN' }), '第 2 版 · 最新');
  assert.equal(labels.formatRevisionLabel('rev-3', { timestamp: '11:42', locale: 'zh-CN' }), '第 3 版 · 11:42');
  assert.equal(labels.formatRevisionLabel('R17', { locale: 'zh-CN' }), '第 17 版');
  assert.equal(labels.formatRevisionLabel('', { locale: 'zh-CN' }), '当前版本');
  assert.equal(labels.formatRevisionLabel('R1', { locale: 'en-US' }), 'v1');
  assert.equal(labels.formatRevisionLabel('R1', { isBaseline: true, locale: 'en-US' }), 'v1 (Baseline)');
  assert.equal(labels.formatRevisionLabel('R2', { isLatest: true, locale: 'en-US' }), 'v2 · Latest');
  assert.equal(labels.formatRevisionLabel('', { locale: 'en-US' }), 'Current');

  // formatProjectDisplayName：内置演示样例美化、普通项目名原样保留
  for (const legacy of ['订单验收样例 R17', '订单评审样例 R17', '订单验收样例 R18', 'orders-r17', 'orders-r18']) {
    assert.equal(labels.formatProjectDisplayName(legacy, 'zh-CN'), '订单管理示例', `${legacy} 中文应映射为订单管理示例`);
    assert.equal(labels.formatProjectDisplayName(legacy, 'en-US'), 'Order Management Demo', `${legacy} 英文应映射为 Order Management Demo`);
  }
  assert.equal(labels.formatProjectDisplayName('电商结算中心', 'zh-CN'), '电商结算中心');
  assert.equal(labels.formatProjectDisplayName('Checkout Prototype', 'en-US'), 'Checkout Prototype');

  // formatPlatformLabel：系统平台友好名称
  assert.equal(labels.formatPlatformLabel('darwin'), 'macOS');
  assert.equal(labels.formatPlatformLabel('win32'), 'Windows');
  assert.equal(labels.formatPlatformLabel('linux'), 'Linux');
});

test('P3 左上角品牌 Logo 去除「石标」印章副标，且扩充图标库完整覆盖设备/版本/图层/面板图标', async () => {
  const env = installMiniDom();
  try {
    const components = await import(pathToFileURL(path.resolve('src/desktop/ui/components.js')).href) as {
      brandLogo: () => MiniEl;
    };
    const icons = await import(pathToFileURL(path.resolve('src/desktop/ui/icons.js')).href) as {
      ICON_NAMES: readonly string[];
      svgIcon: (name: string) => string;
      iconEl: (name: string, cls?: string) => MiniEl;
    };

    const logo = components.brandLogo();
    assert.equal(logo.querySelector('.c-brand-seal'), null, '左上角品牌 Logo 不应再包含 .c-brand-seal「石标」印章副标');
    assert.ok(logo.querySelector('.c-brand-mark'), '应保留叠石图形 .c-brand-mark');
    assert.equal(logo.querySelector('.c-brand-wordmark')?.textContent, 'StoneMark');
    assert.doesNotMatch(logo.textContent, /石标/u, '左上角品牌区不应渲染「石标」文字副标');

    const addedIcons = ['monitor', 'laptop', 'tablet', 'smartphone', 'clock', 'history', 'layers', 'panel-right', 'ellipsis', 'refresh', 'folder', 'sparkles', 'compare', 'more'];
    for (const name of addedIcons) {
      assert.ok(icons.ICON_NAMES.includes(name), `icons.js 应导出图标：${name}`);
      const markup = icons.svgIcon(name);
      assert.match(markup, /width="16" height="16" viewBox="0 0 16 16"/u);
      const el = icons.iconEl(name);
      assert.equal(el.tagName, 'SVG');
    }
  } finally {
    env.restore();
  }
});

test('P3 侧栏项目胶囊与下拉弹层：0 项目不误报已打开项目，展开态与胶囊等宽不越界、折叠态向右弹出，且提供示例入口与待验收角标', async () => {
  const env = installMiniDom();
  try {
    const sidebarMod = await import(pathToFileURL(path.resolve('src/desktop/ui/sidebar.js')).href) as {
      computeProjectPopoverPosition: (input: Record<string, unknown>) => { left: number; top: number; width: number | null };
      createSidebarController: (input: Record<string, unknown>) => any;
    };

    // 1. 展开态（204px 侧栏，胶囊 left=10, width=184）：弹层严格与胶囊等宽（184px），右边缘 194 <= 204 绝不越界压住主画面
    const expanded = sidebarMod.computeProjectPopoverPosition({
      btnRect: { left: 10, top: 56, right: 194, bottom: 88, width: 184, height: 32 },
      sidebarRect: { left: 0, top: 0, right: 204, bottom: 900, width: 204, height: 900 },
      popWidth: 184,
      popHeight: 200,
      viewportWidth: 1440,
      viewportHeight: 900,
      collapsed: false,
    });
    assert.equal(expanded.left, 10);
    assert.equal(expanded.width, 184);
    assert.ok(expanded.left + (expanded.width || 0) <= 204 - 8, `展开态项目下拉右边缘不得越过侧栏分割线: ${JSON.stringify(expanded)}`);

    // 2. 折叠态（60px 侧栏）：向右弹出（left=68），使用折叠态宽度（width: null 由 .c-from-collapsed CSS 228px 控制）
    const collapsed = sidebarMod.computeProjectPopoverPosition({
      btnRect: { left: 12, top: 56, right: 48, bottom: 90, width: 36, height: 34 },
      sidebarRect: { left: 0, top: 0, right: 60, bottom: 900, width: 60, height: 900 },
      popWidth: 228,
      popHeight: 200,
      viewportWidth: 1440,
      viewportHeight: 900,
      collapsed: true,
    });
    assert.equal(collapsed.left, 68);
    assert.equal(collapsed.width, null);

    // 3. 交互验证：0 项目态胶囊不亮绿点、不误报「订单验收样例 R17」，点击弹出含「体验示例项目」入口
    const host = new MiniEl('div');
    const appRoot = new MiniEl('div');
    const sidebar = new MiniEl('aside');
    const toggleBtn = new MiniEl('button');
    const moreBtn = new MiniEl('button');
    const projectBtn = new MiniEl('button');
    const projectName = new MiniEl('span');
    projectName.className = 'c-project-name';
    projectName.textContent = '选择项目';
    projectBtn.append(projectName);
    sidebar.append(projectBtn);
    appRoot.append(sidebar);
    host.append(appRoot);
    env.body.append(host);

    let demoClicked = 0;
    let projectsData: Array<Record<string, unknown>> = [];
    const ctrl = sidebarMod.createSidebarController({
      host,
      appRoot,
      sidebar,
      toggleBtn,
      moreBtn,
      projectBtn,
      onNavigate: () => {},
      onOpenKeyboardHelp: () => {},
      onOpenDemo: async () => { demoClicked += 1; },
      loadProjects: async () => projectsData,
      win: env.win,
      doc: env.doc,
      storage: env.win.localStorage,
    });

    // 模拟未打开真实工作区（0 项目 / 内存态）：hasProject=false
    ctrl.setCurrentProject({ name: '', workspaceId: null, hasProject: false });
    assert.equal(projectBtn.classList.contains('c-has-project'), false, '0 项目态项目胶囊不得亮绿点');
    assert.equal(projectName.textContent, '选择项目', '0 项目态项目胶囊应显示「选择项目」而非内存演示名');
    assert.doesNotMatch(projectName.textContent, /订单验收样例|R17/u);

    // 0 项目点击胶囊弹出菜单：应不带 .c-from-collapsed 且含「体验示例项目」入口
    await ctrl.openProjectPopover();
    const zeroPop = host.querySelector('.c-project-popover')!;
    assert.ok(zeroPop, '0 项目态点击胶囊应弹出项目菜单');
    assert.equal(zeroPop.classList.contains('c-from-collapsed'), false, '展开态下拉不得挂 .c-from-collapsed');
    assert.equal(zeroPop.style.width, '184px', '展开态下拉应与胶囊等宽 184px');
    const demoItem = zeroPop.querySelector('.c-project-popover-demo');
    assert.ok(demoItem, '0 项目态下拉菜单应提供「体验示例项目」入口');
    demoItem!.click();
    assert.equal(demoClicked, 1, '点击下拉菜单中的「体验示例项目」应触发 onOpenDemo');

    // 有已登记项目时：演示名经 formatProjectDisplayName 友好展示，且待验收数渲染 .c-project-popover-badge
    projectsData = [
      { workspaceId: 'ws-demo', name: '订单验收样例 R17', readyForReview: 3 },
    ];
    ctrl.setCurrentProject({ name: '订单验收样例 R17', workspaceId: 'ws-demo', hasProject: true });
    assert.equal(projectBtn.classList.contains('c-has-project'), true);
    assert.equal(projectName.textContent, '订单管理示例', '胶囊展示名应经 formatProjectDisplayName 美化');

    await ctrl.openProjectPopover();
    const popWithProjects = host.querySelector('.c-project-popover')!;
    assert.match(popWithProjects.textContent, /订单管理示例/u);
    assert.doesNotMatch(popWithProjects.textContent, /订单验收样例 R17/u);
    const badge = popWithProjects.querySelector('.c-project-popover-badge');
    assert.ok(badge, '有待验收项的项目应在下拉列表显示 .c-project-popover-badge 角标');
    assert.equal(badge!.textContent, '3');

    ctrl.destroy();

    // 静态验证 app.js 仅在 context.kind === 'workspace' && workspaceId 时置 hasProject=true
    const appSrc = readFileSync('src/desktop/ui/app.js', 'utf8');
    assert.match(appSrc, /const hasProject = snapshot\.context\?\.kind === 'workspace' && Boolean\(snapshot\.workspaceId\);/u);
  } finally {
    env.restore();
  }
});

test('P3 样式与全站视图回归守卫：零 .c-kicker / .c-brand-seal 残留、页头呼吸比例、模式岛窄窗折叠、统一空态卡与演示副本命名', () => {
  const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
  const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
  const settingsCss = readFileSync('src/desktop/styles/settings.css', 'utf8');
  const flowsCss = readFileSync('src/desktop/styles/flows.css', 'utf8');
  const issuesCss = readFileSync('src/desktop/styles/issues.css', 'utf8');
  const handoffCss = readFileSync('src/desktop/styles/handoff.css', 'utf8');
  const mainTs = readFileSync('src/desktop/main.ts', 'utf8');

  // 1. 项目下拉弹层宽度与双主题样式、清理 .c-brand-seal
  assert.match(appCss, /\.c-ui \.c-project-popover\{[^}]*width:184px;min-width:184px;/u, '展开态项目下拉应严格 184px 不越界');
  assert.match(appCss, /\.c-ui \.c-project-popover\.c-from-collapsed\{[^}]*width:228px;min-width:228px;/u, '折叠态项目下拉才采用 228px');
  assert.match(appCss, /\.c-ui \.c-project-popover-badge\{/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-project-popover-badge\{/u);
  assert.doesNotMatch(appCss, /\.c-brand-seal/u, 'app.css 不应残留已下线的 .c-brand-seal');
  assert.doesNotMatch(workbenchCss, /\.c-brand-seal/u, 'workbench.css 不应残留已下线的 .c-brand-seal');

  // 2. 页头呼吸比例校准
  assert.match(appCss, /\.c-ui \.c-page-head\{[^}]*padding:20px 26px 20px;/u);
  assert.match(appCss, /\.c-ui \.c-page-head h1\{[^}]*margin:0;/u);
  assert.match(appCss, /\.c-ui \.c-page-head \.c-lead\{[^}]*margin-top:6px;/u);
  assert.match(settingsCss, /\.c-ui \.c-settings>\.c-page-head\{padding:20px 26px 20px\}/u);
  assert.match(flowsCss, /\.c-ui \.c-recording-head\{padding:14px 26px 14px\}/u);
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-page-head\{padding:20px 26px 20px\}/u);

  // 3. 图标化控件、窄窗模式岛与统一无项目叠石引导卡
  assert.match(appCss, /\.c-ui \.c-wb-icon-btn[\s\S]*?width:28px;min-width:28px;height:28px;/u);
  assert.match(appCss, /\.c-ui \.c-wb-select-wrap\{[^}]*height:28px;min-height:28px;/u);
  assert.match(appCss, /\.c-ui \.c-empty-guide-card,\s*\.c-ui \.c-workspace-empty-card\{/u);
  assert.match(appCss, /\.c-ui\[data-theme="dark"\] \.c-empty-guide-card,/u);
  assert.match(workbenchCss, /@media\(max-width:1180px\)\{[^}]*\.c-ui \.c-wb-mode-label\{display:none\}/u, '窄窗 <=1180px 应隐藏模式岛文字标签仅保留图标+快捷键徽标');
  assert.match(workbenchCss, /\.c-ui \.c-workbench-body\.c-is-no-project\{/u);
  assert.match(handoffCss, /\.c-ui \.c-handoff-rev-chip\{/u);

  // 4. 全站 18 个视图文件无 .c-kicker / R1·基线 / orders-r17 暴露
  const viewsDir = 'src/desktop/views';
  const viewFiles = readdirSync(viewsDir).filter((f) => f.endsWith('.js'));
  assert.ok(viewFiles.length >= 16, '应覆盖全站视图文件');
  for (const file of viewFiles) {
    const src = readFileSync(path.join(viewsDir, file), 'utf8');
    assert.doesNotMatch(src, /c-kicker/u, `${file} 不应残留 .c-kicker 眉标`);
    assert.doesNotMatch(src, /orders-r17/u, `${file} 不应向界面暴露 orders-r17 目录名`);
    assert.doesNotMatch(src, /R1\s*·\s*基线/u, `${file} 不应残留生硬的 R1 · 基线`);
  }

  // 5. main.ts 演示副本友好命名且不改动仓库 samples/orders-r17 源文件
  assert.match(mainTs, /rawManifest\.name\s*=\s*'订单管理示例'/u);
  const sampleManifest = JSON.parse(readFileSync('samples/orders-r17/stonemark.project.json', 'utf8'));
  assert.equal(sampleManifest.projectId, 'orders-demo', '不得修改仓库 samples/orders-r17 源文件');
});
