import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import {
  attachWindowReadyShow,
  resolveStartupBackgroundColor,
  resolveStartupTheme,
  STARTUP_BG_DARK,
  STARTUP_BG_LIGHT,
  STARTUP_SHOW_FALLBACK_MS,
} from '../src/desktop/startup-window.js';

const shellHtml = readFileSync('src/desktop/shell.html', 'utf8');
const componentsSource = readFileSync('src/desktop/ui/components.js', 'utf8');
const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
const routerSource = readFileSync('src/desktop/ui/router.js', 'utf8');
const rendererSource = readFileSync('src/desktop/renderer.js', 'utf8');
const workbenchSource = readFileSync('src/desktop/views/workbench.js', 'utf8');
const workbenchNavSource = readFileSync('src/desktop/ui/workbench-nav.js', 'utf8');
const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
const appCss = readFileSync('src/desktop/styles/app.css', 'utf8');
const workbenchCss = readFileSync('src/desktop/styles/workbench.css', 'utf8');
const qualityCss = readFileSync('src/desktop/styles/quality.css', 'utf8');

type BootSplashModule = {
  BOOT_SPLASH_ID: string;
  BOOT_STATUS_ID: string;
  BOOT_INTRO_ANIMATION_MS: number;
  BOOT_MIN_HOLD_MS: number;
  BOOT_REDUCED_HOLD_MS: number;
  BOOT_MAX_WAIT_MS: number;
  BOOT_EXIT_FALLBACK_MS: number;
  BOOT_READY_BEAT_MS: number;
  BOOT_VISIBLE_FALLBACK_MS: number;
  createBootSplashController: (options?: Record<string, unknown>) => {
    syncTheme: (theme: string) => void;
    setStatus: (text: string) => void;
    markVisible: () => void;
    completeGate: (gateName: string, options?: Record<string, unknown>) => void;
    markReady: (text?: string) => void;
    dismissNow: () => void;
    isDismissed: () => boolean;
    isLeaving: () => boolean;
    getPendingGates: () => string[];
  };
};

async function importBootSplash(): Promise<BootSplashModule> {
  return import('../src/desktop/ui/boot-splash.js' as string) as Promise<BootSplashModule>;
}

function extractPrePaintScript(html: string): string {
  const match = html.match(/<title>StoneMark<\/title><script>([\s\S]*?)<\/script>/u);
  assert.ok(match, 'shell.html 应在 <head> 中内联首帧主题预涂脚本');
  return match[1];
}

function makeFakeTimers() {
  let nextId = 1;
  let nowMs = 0;
  const tasks = new Map<number, { at: number; fn: () => void; unrefed: boolean }>();
  const schedule = ((fn: () => void, ms = 0) => {
    const id = nextId++;
    tasks.set(id, { at: nowMs + Math.max(0, ms), fn, unrefed: false });
    return {
      id,
      unref() {
        const entry = tasks.get(id);
        if (entry) entry.unrefed = true;
      },
    } as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;
  const clear = ((handle: unknown) => {
    const id = (handle as { id?: number })?.id;
    if (typeof id === 'number') tasks.delete(id);
  }) as unknown as typeof clearTimeout;
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = Infinity;
      for (const [id, task] of tasks) {
        if (task.at <= target && task.at < earliestAt) {
          earliestAt = task.at;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const task = tasks.get(earliestId)!;
      tasks.delete(earliestId);
      nowMs = task.at;
      task.fn();
    }
    nowMs = target;
  };
  return {
    now: () => nowMs,
    schedule,
    clear,
    advance,
    pendingCount: () => tasks.size,
  };
}

class FakeClassList {
  items = new Set<string>();
  add(...names: string[]) { for (const n of names) this.items.add(n); }
  remove(...names: string[]) { for (const n of names) this.items.delete(n); }
  contains(name: string) { return this.items.has(name); }
  toggle(name: string, force?: boolean) {
    if (force === undefined) {
      if (this.items.has(name)) { this.items.delete(name); return false; }
      this.items.add(name); return true;
    }
    if (force) this.items.add(name); else this.items.delete(name);
    return force;
  }
}

class FakeElement {
  id: string;
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  classList = new FakeClassList();
  listeners = new Map<string, Set<Function>>();
  removed = false;
  constructor(id = '') { this.id = id; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  addEventListener(type: string, fn: Function) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Function) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn({ target: this, ...event });
  }
  remove() { this.removed = true; }
}

test('shell.html 包含品牌叠石启动页、与 components.js 一致的 3 块石头路径及关键首帧样式', () => {
  assert.match(shellHtml, /id="stonemark-boot-splash"/u);
  assert.match(shellHtml, /id="stonemark-boot-status"/u);
  assert.match(shellHtml, /id="stonemark-boot-critical"/u);
  assert.match(shellHtml, /正在连接本地工作区…/u);

  const stoneBlock = componentsSource.match(/const BRAND_STONE_PATHS\s*=\s*\[([\s\S]*?)\];/u)?.[1] || '';
  const componentPaths = [...stoneBlock.matchAll(/\bd:\s*'([^']+)'/gu)].map((m) => m[1]);
  assert.equal(componentPaths.length, 3, 'components.js 应定义 3 块品牌石标 SVG 路径');
  for (const pathData of componentPaths) {
    assert.ok(shellHtml.includes(`d="${pathData}"`), `shell.html 启动页应复用精确品牌石标路径：${pathData.slice(0, 24)}...`);
  }

  assert.match(shellHtml, /cubic-bezier\(\.22,1,\.36,1\)/u);
  assert.match(shellHtml, /#stonemark-boot-splash\.is-leaving\{[^}]*pointer-events:none/u);
  assert.match(shellHtml, /html\[data-stonemark-legacy="true"\] #stonemark-boot-splash\{display:none!important\}/u);
  assert.match(shellHtml, /@media \(prefers-reduced-motion:reduce\)/u);
  assert.match(shellHtml, /#EAEEF4/u);
  assert.match(shellHtml, /#0E1015/u);
});

test('shell.html 内联首帧预涂脚本按持久化主题、系统深色及 #legacy 正确初始化', () => {
  const script = extractPrePaintScript(shellHtml);

  const runScenario = ({
    hash = '#product',
    search = '',
    storedTheme = null as string | null,
    prefersDark = false,
  }) => {
    const root = { dataset: {} as Record<string, string>, style: {} as Record<string, string> };
    const win: Record<string, unknown> = {
      matchMedia: (query: string) => ({ matches: query.includes('dark') && prefersDark }),
    };
    runInNewContext(script, {
      document: { documentElement: root },
      window: win,
      location: { hash, search },
      URLSearchParams,
      localStorage: { getItem: (key: string) => (key === 'stonemark-theme' ? storedTheme : null) },
      performance: { now: () => 42 },
      Date,
    });
    return { root, win };
  };

  const lightDefault = runScenario({ storedTheme: null, prefersDark: false });
  assert.equal(lightDefault.root.dataset.theme, 'light');
  assert.equal(lightDefault.root.style.colorScheme, 'light');
  assert.equal(lightDefault.win.__stonemarkBootStartedAt, 42);

  const systemDark = runScenario({ storedTheme: 'system', prefersDark: true });
  assert.equal(systemDark.root.dataset.theme, 'dark');
  assert.equal(systemDark.root.style.colorScheme, 'dark');

  const explicitLightOverDark = runScenario({ storedTheme: 'light', prefersDark: true });
  assert.equal(explicitLightOverDark.root.dataset.theme, 'light');

  const explicitDarkOverLight = runScenario({ storedTheme: 'dark', prefersDark: false });
  assert.equal(explicitDarkOverLight.root.dataset.theme, 'dark');

  // 冷启动主进程通过 ?theme=dark 传入持久化偏好时，即使 localStorage 为空或陈旧也能在首帧精确命中深色
  const queryDarkEmptyStorage = runScenario({ search: '?theme=dark', storedTheme: null, prefersDark: false });
  assert.equal(queryDarkEmptyStorage.root.dataset.theme, 'dark');
  assert.equal(queryDarkEmptyStorage.root.style.colorScheme, 'dark');

  const queryDarkStaleStorage = runScenario({ search: '?theme=dark', storedTheme: 'light', prefersDark: false });
  assert.equal(queryDarkStaleStorage.root.dataset.theme, 'dark');

  const legacy = runScenario({ hash: '#legacy', search: '?theme=dark', storedTheme: 'dark', prefersDark: true });
  assert.equal(legacy.root.dataset.stonemarkLegacy, 'true');
  assert.equal(legacy.root.dataset.theme, undefined);
});

test('boot-splash 控制器在 #legacy 模式立即跳过并移除启动页', async () => {
  const { createBootSplashController } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const host = new FakeElement('host');
  const timers = makeFakeTimers();

  const controller = createBootSplashController({
    doc: { getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : null), documentElement: new FakeElement('html') },
    win: { location: { hash: '#legacy' }, addEventListener() {}, removeEventListener() {} },
    locationHash: '#legacy',
    host,
    now: timers.now,
    schedule: timers.schedule,
    clear: timers.clear,
  });

  assert.equal(controller.isDismissed(), true);
  assert.equal(splash.removed, true);
  assert.equal(host.classList.contains('c-boot-entering'), false);
  assert.equal(timers.pendingCount(), 0);
});

test('boot-splash 控制器保持最短展示时长避免闪烁，随后平滑退场并在 transitionend 移除 DOM', async () => {
  const { createBootSplashController, BOOT_MIN_HOLD_MS } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const statusEl = new FakeElement('stonemark-boot-status');
  statusEl.textContent = '正在连接本地工作区…';
  const host = new FakeElement('host');
  const html = new FakeElement('html');
  const timers = makeFakeTimers();
  const winListeners = new Map<string, Set<Function>>();
  const win: Record<string, unknown> = {
    location: { hash: '#product' },
    addEventListener: (t: string, fn: Function) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: Function) => { winListeners.get(t)?.delete(fn); },
  };

  const controller = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : id === 'stonemark-boot-status' ? statusEl : null),
      documentElement: html,
    },
    win,
    host,
    startedAt: 0,
    now: timers.now,
    reducedMotion: false,
    schedule: timers.schedule,
    clear: timers.clear,
  });

  assert.equal(host.classList.contains('c-boot-entering'), true);
  controller.syncTheme('dark');
  assert.equal(html.dataset.theme, 'dark');
  assert.equal(splash.dataset.theme, 'dark');

  // 工作区在 120ms 即就绪：应更新文案但保持最短停留时长
  timers.advance(120);
  for (const fn of winListeners.get('stonemark:boot-ready') || []) fn({ detail: { ok: true, kind: 'workspace' } });
  assert.equal(statusEl.textContent, '准备就绪');
  assert.equal(splash.classList.contains('is-ready'), true);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 尚未到 minHoldMs 前不退场
  timers.advance(BOOT_MIN_HOLD_MS - 150);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 到达 minHoldMs 后触发退场与主体揭示
  timers.advance(50);
  assert.equal(controller.isLeaving(), true);
  assert.equal(splash.classList.contains('is-leaving'), true);
  assert.equal(host.classList.contains('c-boot-entering'), false);
  assert.equal(host.classList.contains('c-boot-revealed'), true);
  assert.equal(splash.removed, false);

  // 仅当 opacity transitionend 触发时移除 splash
  splash.dispatch('transitionend', { propertyName: 'transform' });
  assert.equal(splash.removed, false);
  splash.dispatch('transitionend', { propertyName: 'opacity' });
  assert.equal(splash.removed, true);
  assert.equal(controller.isDismissed(), true);

  // 揭示结束后自动移除 c-boot-revealed，避免残留 transform 影响 fixed 浮层
  timers.advance(500);
  assert.equal(host.classList.contains('c-boot-revealed'), false);
});

test('boot-splash 控制器在服务卡住时由最长安全超时强制退场，永不阻塞用户', async () => {
  const { createBootSplashController, BOOT_MAX_WAIT_MS, BOOT_EXIT_FALLBACK_MS } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const statusEl = new FakeElement('stonemark-boot-status');
  const host = new FakeElement('host');
  const timers = makeFakeTimers();

  const controller = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : id === 'stonemark-boot-status' ? statusEl : null),
      documentElement: new FakeElement('html'),
    },
    win: { location: { hash: '#product' }, addEventListener() {}, removeEventListener() {} },
    host,
    startedAt: 0,
    now: timers.now,
    reducedMotion: false,
    schedule: timers.schedule,
    clear: timers.clear,
  });

  timers.advance(BOOT_MAX_WAIT_MS - 10);
  assert.equal(splash.classList.contains('is-leaving'), false);

  timers.advance(10);
  assert.equal(splash.classList.contains('is-leaving'), true);
  assert.equal(statusEl.textContent, '正在进入工作区…');

  // 即使没有 transitionend 事件，兜底定时器也会清理 DOM
  timers.advance(BOOT_EXIT_FALLBACK_MS);
  assert.equal(splash.removed, true);
  assert.equal(controller.isDismissed(), true);
});

test('boot-splash 控制器支持 prefers-reduced-motion 与预触发 __stonemarkBootReady', async () => {
  const { createBootSplashController, BOOT_REDUCED_HOLD_MS } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const statusEl = new FakeElement('stonemark-boot-status');
  const host = new FakeElement('host');
  const timers = makeFakeTimers();

  const controller = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : id === 'stonemark-boot-status' ? statusEl : null),
      documentElement: new FakeElement('html'),
    },
    win: {
      location: { hash: '#product' },
      __stonemarkBootReady: { ok: true, kind: 'workspace' },
      addEventListener() {},
      removeEventListener() {},
    },
    host,
    startedAt: 0,
    now: timers.now,
    reducedMotion: true,
    schedule: timers.schedule,
    clear: timers.clear,
  });

  assert.equal(host.classList.contains('c-boot-entering'), false);
  assert.equal(statusEl.textContent, '准备就绪');
  timers.advance(BOOT_REDUCED_HOLD_MS + 40);
  assert.equal(splash.removed, true);
  assert.equal(controller.isDismissed(), true);
});

test('boot-splash 最短展示时长与 shell.html 开场 CSS 动画总时长保持一致，确保三石与字标完整播完', async () => {
  const { BOOT_INTRO_ANIMATION_MS, BOOT_MIN_HOLD_MS } = await importBootSplash();
  const introMatches = [
    ...shellHtml.matchAll(/animation:sm-boot-(?:shadow-in|stone-bottom|stone-mid|stone-top|rise)\s+(\d+)ms\s+[^;]*?\s+(\d+)ms\s+forwards/gu),
  ];
  assert.ok(introMatches.length >= 7, 'shell.html 应包含全部 7 段开场入场动画声明');
  const maxIntroEndMs = Math.max(...introMatches.map((m) => Number(m[1]) + Number(m[2])));
  assert.equal(BOOT_INTRO_ANIMATION_MS, maxIntroEndMs, 'BOOT_INTRO_ANIMATION_MS 应精确等于 CSS 最晚入场动画落定时间');
  assert.ok(BOOT_MIN_HOLD_MS >= maxIntroEndMs, 'BOOT_MIN_HOLD_MS 不得小于开场动画总时长');
});

test('boot-splash 在动画播放期间并行等待 service 与 content 门控，全部就绪且动画播完后再退场', async () => {
  const { createBootSplashController, BOOT_MIN_HOLD_MS, BOOT_READY_BEAT_MS } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const statusEl = new FakeElement('stonemark-boot-status');
  statusEl.textContent = '正在连接本地工作区…';
  const host = new FakeElement('host');
  const html = new FakeElement('html');
  const timers = makeFakeTimers();
  const winListeners = new Map<string, Set<Function>>();
  const win: Record<string, unknown> = {
    location: { hash: '#product' },
    addEventListener: (t: string, fn: Function) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: Function) => { winListeners.get(t)?.delete(fn); },
  };

  const controller = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : id === 'stonemark-boot-status' ? statusEl : null),
      documentElement: html,
    },
    win,
    host,
    startedAt: 0,
    now: timers.now,
    reducedMotion: false,
    requiredGates: ['service', 'content'],
    schedule: timers.schedule,
    clear: timers.clear,
  });

  assert.deepEqual(controller.getPendingGates(), ['service', 'content']);

  // 150ms 服务率先就绪：切换文案等待首屏内容，不提前标记 is-ready 或退场
  timers.advance(150);
  for (const fn of winListeners.get('stonemark:boot-ready') || []) fn({ detail: { ok: true, kind: 'workspace' } });
  assert.deepEqual(controller.getPendingGates(), ['content']);
  assert.equal(statusEl.textContent, '正在加载工作区内容…');
  assert.equal(splash.classList.contains('is-ready'), false);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 350ms 首屏内容加载完成：标记 is-ready，但仍需等待开场动画播完（BOOT_MIN_HOLD_MS）
  timers.advance(200);
  controller.completeGate('content');
  assert.deepEqual(controller.getPendingGates(), []);
  assert.equal(statusEl.textContent, '准备就绪');
  assert.equal(splash.classList.contains('is-ready'), true);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 距离 BOOT_MIN_HOLD_MS 还差 10ms 时仍不退场
  timers.advance(BOOT_MIN_HOLD_MS - 360);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 完整播完开场动画后立刻退场
  timers.advance(10);
  assert.equal(controller.isLeaving(), true);
  assert.equal(splash.classList.contains('is-leaving'), true);

  // 场景 B：英文模式 + 离线服务 + 内容晚于动画结束才返回，动画播完后进入就绪短停顿即退场
  const splashB = new FakeElement('stonemark-boot-splash');
  const statusB = new FakeElement('stonemark-boot-status');
  const htmlB = new FakeElement('html');
  htmlB.dataset.locale = 'en-US';
  const timersB = makeFakeTimers();
  const controllerB = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splashB : id === 'stonemark-boot-status' ? statusB : null),
      documentElement: htmlB,
    },
    win: { location: { hash: '#product' }, addEventListener() {}, removeEventListener() {} },
    host: new FakeElement('host'),
    startedAt: 0,
    now: timersB.now,
    reducedMotion: false,
    requiredGates: ['service', 'content'],
    schedule: timersB.schedule,
    clear: timersB.clear,
  });

  timersB.advance(200);
  controllerB.completeGate('service', { ok: false });
  assert.equal(statusB.textContent, 'Loading workspace content…');

  // 动画播完后内容尚未返回：继续等待，不提前退场
  timersB.advance(BOOT_MIN_HOLD_MS);
  assert.equal(splashB.classList.contains('is-leaving'), false);

  // 内容在动画播完后完成：展示离线就绪并在 BOOT_READY_BEAT_MS 后退场
  controllerB.completeGate('content');
  assert.equal(statusB.textContent, 'Ready (Offline Mode)');
  timersB.advance(BOOT_READY_BEAT_MS - 1);
  assert.equal(splashB.classList.contains('is-leaving'), false);
  timersB.advance(1);
  assert.equal(splashB.classList.contains('is-leaving'), true);
});

test('boot-splash 在 waitForWindowShow 模式下以 markVisible 起算完整动画时长与最长安全超时', async () => {
  const { createBootSplashController, BOOT_MIN_HOLD_MS, BOOT_MAX_WAIT_MS } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const statusEl = new FakeElement('stonemark-boot-status');
  const host = new FakeElement('host');
  const timers = makeFakeTimers();

  const controller = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : id === 'stonemark-boot-status' ? statusEl : null),
      documentElement: new FakeElement('html'),
    },
    win: { location: { hash: '#product' }, addEventListener() {}, removeEventListener() {} },
    host,
    startedAt: 0,
    now: timers.now,
    waitForWindowShow: true,
    requiredGates: ['service', 'content'],
    schedule: timers.schedule,
    clear: timers.clear,
  });

  // 窗口显示前不启动动画，即使任务已提前完成也不退场
  assert.equal(splash.classList.contains('is-playing'), false);
  timers.advance(180);
  controller.completeGate('service', { ok: true });
  controller.completeGate('content');
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 窗口在 200ms 时显示：此时开始播动画，需完整播满 BOOT_MIN_HOLD_MS
  timers.advance(20);
  controller.markVisible();
  assert.equal(splash.classList.contains('is-playing'), true);
  timers.advance(BOOT_MIN_HOLD_MS - 1);
  assert.equal(splash.classList.contains('is-leaving'), false);
  timers.advance(1);
  assert.equal(splash.classList.contains('is-leaving'), true);

  // 最长等待兜底也从 markVisible 起算完整 BOOT_MAX_WAIT_MS
  const splashSlow = new FakeElement('stonemark-boot-splash');
  const statusSlow = new FakeElement('stonemark-boot-status');
  const timersSlow = makeFakeTimers();
  const controllerSlow = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splashSlow : id === 'stonemark-boot-status' ? statusSlow : null),
      documentElement: new FakeElement('html'),
    },
    win: { location: { hash: '#product' }, addEventListener() {}, removeEventListener() {} },
    host: new FakeElement('host'),
    startedAt: 0,
    now: timersSlow.now,
    waitForWindowShow: true,
    requiredGates: ['service', 'content'],
    schedule: timersSlow.schedule,
    clear: timersSlow.clear,
  });
  timersSlow.advance(200);
  controllerSlow.markVisible();
  timersSlow.advance(BOOT_MAX_WAIT_MS - 10);
  assert.equal(splashSlow.classList.contains('is-leaving'), false);
  timersSlow.advance(10);
  assert.equal(splashSlow.classList.contains('is-leaving'), true);
});

test('startup-window 按持久化主题与系统深色解析精确底色，并通过 ready-to-show 与兜底超时显示窗口', () => {
  assert.equal(STARTUP_BG_LIGHT, '#EAEEF4');
  assert.equal(STARTUP_BG_DARK, '#0E1015');
  assert.equal(resolveStartupTheme('light', true), 'light');
  assert.equal(resolveStartupTheme('dark', false), 'dark');
  assert.equal(resolveStartupTheme('system', false), 'light');
  assert.equal(resolveStartupTheme('system', true), 'dark');
  assert.equal(resolveStartupBackgroundColor('light', true), '#EAEEF4');
  assert.equal(resolveStartupBackgroundColor('dark', false), '#0E1015');
  assert.equal(resolveStartupBackgroundColor('system', true), '#0E1015');

  // ready-to-show 先到时立即显示并清理兜底定时器
  const timersA = makeFakeTimers();
  const listenersA = new Map<string, () => void>();
  let showsA = 0;
  attachWindowReadyShow({
    once: (event, fn) => { listenersA.set(event, fn); },
    removeListener: (event) => { listenersA.delete(event); },
    isDestroyed: () => false,
    isVisible: () => showsA > 0,
    show: () => { showsA += 1; },
  }, { fallbackMs: STARTUP_SHOW_FALLBACK_MS, schedule: timersA.schedule, clear: timersA.clear });
  assert.equal(showsA, 0);
  listenersA.get('ready-to-show')?.();
  assert.equal(showsA, 1);
  assert.equal(timersA.pendingCount(), 0);
  timersA.advance(STARTUP_SHOW_FALLBACK_MS * 2);
  assert.equal(showsA, 1);

  // headless / CI 下未触发 ready-to-show 时由兜底定时器安全显示
  const timersB = makeFakeTimers();
  let showsB = 0;
  attachWindowReadyShow({
    once: () => {},
    isDestroyed: () => false,
    isVisible: () => false,
    show: () => { showsB += 1; },
  }, { fallbackMs: 1200, schedule: timersB.schedule, clear: timersB.clear });
  timersB.advance(1199);
  assert.equal(showsB, 0);
  timersB.advance(1);
  assert.equal(showsB, 1);

  // 窗口提前关闭时不调用 show
  const timersC = makeFakeTimers();
  const listenersC = new Map<string, () => void>();
  let showsC = 0;
  attachWindowReadyShow({
    once: (event, fn) => { listenersC.set(event, fn); },
    removeListener: (event) => { listenersC.delete(event); },
    isDestroyed: () => true,
    show: () => { showsC += 1; },
  }, { fallbackMs: 1200, schedule: timersC.schedule, clear: timersC.clear });
  listenersC.get('closed')?.();
  timersC.advance(2000);
  assert.equal(showsC, 0);
});

test('主进程、样式与工作台画布具备无白闪启动、视图轻量淡入与非阻断加载指示', () => {
  assert.match(mainSource, /show:\s*false,\s*backgroundColor/u);
  assert.match(mainSource, /attachWindowReadyShow\(windowRef/u);
  assert.match(mainSource, /query:\s*\{\s*theme:\s*resolvedTheme(?:\s*,\s*locale:\s*startupLocale)?\s*\}/u);
  assert.match(mainSource, /query:\s*\{\s*theme:\s*resolvedViewerTheme(?:\s*,\s*locale:\s*currentLocale)?\s*\}/u);
  assert.match(mainSource, /did-start-loading/u);
  assert.match(mainSource, /type:\s*'preview-loading'/u);
  assert.match(mainSource, /finally\s*\{\s*publishPreviewLoading\(false\);\s*\}/u);

  assert.match(workbenchSource, /if \(targetPageId === preview\.pageId\) return;/u);
  assert.match(workbenchNavSource, /if \(page\.pageId === st\.activePageId\) return;/u);
  assert.match(workbenchSource, /\.finally\(\(\) => \{\s*if \(ctx\.isCurrent\?\.\(\)\) setPreviewLoading\(false\);\s*\}\)/u);
  assert.match(rendererSource, /location\.hash\.startsWith\('#\/share\/viewer'\)/u);

  assert.match(appSource, /createBootSplashController/u);
  assert.match(appSource, /requiredGates:\s*isShareViewerBoot\s*\?\s*\['content'\]\s*:\s*\['service',\s*'content'\]/u);
  assert.match(appSource, /bootSplash\.completeGate\('content'\)/u);
  assert.match(appSource, /bootSplash\.completeGate\('service'/u);
  assert.match(routerSource, /return dispatch\(\);/u);
  assert.match(appCss, /\.c-ui\.c-boot-entering \.c-app\{opacity:0;transform:translateY\(8px\)\}/u);
  assert.match(appCss, /\.c-ui \.c-view:not\(\[hidden\]\)\{animation:c-view-fade-in/u);
  assert.match(workbenchCss, /\.c-ui \.c-canvas-loading-bar\{[^}]*pointer-events:none/u);
  assert.match(workbenchCss, /\.c-ui \.c-artboard-frame::after\{[^}]*pointer-events:none/u);
  assert.match(qualityCss, /\.c-ui\[data-theme="dark"\] \.c-canvas-loading-bar/u);
  assert.match(qualityCss, /\.c-ui\.c-boot-entering \.c-app \{ opacity:1; transform:none; \}/u);
});

test('boot-splash 在真实渲染帧模式下以首帧 rAF 起算且等待入场 animationend 播完后再打开主程序', async () => {
  const { createBootSplashController, BOOT_MIN_HOLD_MS } = await importBootSplash();
  const splash = new FakeElement('stonemark-boot-splash');
  const statusEl = new FakeElement('stonemark-boot-status');
  const host = new FakeElement('host');
  const timers = makeFakeTimers();
  const rafQueue: Array<() => void> = [];
  const flushNextRaf = () => {
    const fn = rafQueue.shift();
    if (fn) fn();
  };

  const controller = createBootSplashController({
    doc: {
      getElementById: (id: string) => (id === 'stonemark-boot-splash' ? splash : id === 'stonemark-boot-status' ? statusEl : null),
      documentElement: new FakeElement('html'),
    },
    win: {
      location: { hash: '#product' },
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame: (cb: () => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame() {},
    },
    host,
    startedAt: 0,
    now: timers.now,
    waitForWindowShow: true,
    requiredGates: ['service', 'content'],
    schedule: timers.schedule,
    clear: timers.clear,
  });

  // 100ms 窗口显示，但主线程构建首页阻塞了 300ms 才画出启动动画第一帧
  timers.advance(100);
  controller.markVisible();
  controller.completeGate('service', { ok: true });
  controller.completeGate('content');
  assert.equal(splash.classList.contains('is-playing'), true);
  assert.equal(splash.classList.contains('is-ready'), true);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 模拟主线程耗时 300ms 才真正进入双 rAF 首帧绘制（t = 400ms）
  timers.advance(150);
  flushNextRaf();
  timers.advance(150);
  flushNextRaf();
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 从真正首帧(400ms)起算已过 880ms，但若 animationend 尚未触发且未满 BOOT_MIN_HOLD_MS，绝不提前退出
  timers.advance(880);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 收到最晚入场元素 animationend 后，仍需播满 BOOT_MIN_HOLD_MS（还差 BOOT_MIN_HOLD_MS - 880）
  statusEl.dispatch('animationend', { animationName: 'sm-boot-rise' });
  timers.advance(BOOT_MIN_HOLD_MS - 881);
  assert.equal(splash.classList.contains('is-leaving'), false);

  // 完整播完启动动画后才开始退场并揭示主程序
  timers.advance(1);
  assert.equal(controller.isLeaving(), true);
  assert.equal(splash.classList.contains('is-leaving'), true);
  assert.equal(host.classList.contains('c-boot-entering'), false);
  assert.equal(host.classList.contains('c-boot-revealed'), true);
});

test('preload 提前缓存 d05:window-shown 避免 app.js 晚注册监听漏接窗口显示事件', () => {
  const preloadSource = readFileSync('src/desktop/preload.cjs', 'utf8');
  assert.match(preloadSource, /let windowShownEmitted=false;/u);
  assert.match(preloadSource, /ipcRenderer\.on\('d05:window-shown',\(\)=>\{windowShownEmitted=true\}\);/u);
  assert.match(preloadSource, /onWindowShown:\(callback\)=>\{if\(windowShownEmitted\)/u);
});
