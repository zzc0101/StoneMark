import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm, realpath as fsRealpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import type { Project } from '../src/contracts/index.js';
import {
  buildLocalDateRange,
  formatLocalDateKey,
  parseGlobalOverviewRangeInput,
  resolveGlobalOverviewRange,
} from '../src/contracts/global-overview.js';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import { buildGlobalOverview } from '../src/workspace-service/global-overview.js';

class MiniNode {
  nodeType = 1;
  tagName: string;
  children: MiniNode[] = [];
  parentElement: MiniNode | null = null;
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  disabled = false;
  hidden = false;
  value = '';

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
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
        for (const n of names) s.add(n);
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
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    this._text = String(value ?? '');
    if (this.nodeType !== 3) this.children = [];
  }

  setAttribute(name: string, value: string) {
    const val = String(value);
    this.attrs.set(name, val);
    if (name === 'value') this.value = val;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'value' && this.value) return this.value;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  append(...items: Array<MiniNode | string>) {
    for (const item of items) {
      if (!item) continue;
      if (typeof item === 'string') {
        const txt = new MiniNode('#text', 3);
        txt._text = item;
        txt.parentElement = this;
        this.children.push(txt);
      } else {
        item.parentElement = this;
        this.children.push(item);
      }
    }
  }

  replaceChildren(...items: Array<MiniNode | string>) {
    this.children = [];
    this._text = '';
    this.append(...items);
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((item) => item !== fn));
  }

  dispatchEvent(ev: { type: string; [k: string]: any }) {
    for (const fn of [...(this.listeners.get(ev.type) || [])]) {
      fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev });
    }
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, attr, expected] = attrMatch;
      const actual = this.getAttribute(attr);
      return expected === undefined ? actual !== null : actual === expected;
    }
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
    if (selector.includes('[')) {
      const [prefix, rest] = selector.split('[');
      if (prefix && !this.matches(prefix)) return false;
      return this.matches(`[${rest}`);
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.children) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createDomEnv(initialStorage: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initialStorage));
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const docListeners = new Map<string, Array<(ev: any) => void>>();
  const docElement = new MiniNode('html');
  const body = new MiniNode('body');
  const locationObj = { pathname: '/', search: '', hash: '#/' };
  const historyObj = {
    state: {},
    length: 1,
    pushState(_s: unknown, _t: string, url: string) {
      const hashIdx = url.indexOf('#');
      if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
    },
    replaceState(_s: unknown, _t: string, url: string) {
      const hashIdx = url.indexOf('#');
      if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
    },
    back() {},
  };

  const doc: any = {
    documentElement: docElement,
    body,
    createElement: (tag: string) => new MiniNode(tag),
    createElementNS: (_ns: string, tag: string) => new MiniNode(tag),
    createTextNode: (text: string) => {
      const n = new MiniNode('#text', 3);
      n._text = String(text ?? '');
      return n;
    },
    addEventListener(type: string, fn: (ev: any) => void) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent(ev: { type: string; [k: string]: any }) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  const win: any = {
    innerWidth: 1440,
    innerHeight: 900,
    location: locationObj,
    history: historyObj,
    document: doc,
    localStorage,
    addEventListener(type: string, fn: (ev: any) => void) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter((item) => item !== fn));
    },
    dispatchEvent(ev: { type: string; [k: string]: any }) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  return { win, doc, body, localStorage, store, locationObj, historyObj };
}

function installGlobals(env: ReturnType<typeof createDomEnv>) {
  const prev = {
    window: (globalThis as any).window,
    document: (globalThis as any).document,
    localStorage: (globalThis as any).localStorage,
    location: (globalThis as any).location,
    history: (globalThis as any).history,
    Node: (globalThis as any).Node,
    CustomEvent: (globalThis as any).CustomEvent,
    requestAnimationFrame: (globalThis as any).requestAnimationFrame,
  };
  (globalThis as any).window = env.win;
  (globalThis as any).document = env.doc;
  (globalThis as any).localStorage = env.localStorage;
  (globalThis as any).location = env.locationObj;
  (globalThis as any).history = env.historyObj;
  (globalThis as any).Node = MiniNode;
  (globalThis as any).CustomEvent = class CustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, opts?: { detail?: unknown }) {
      this.type = type;
      this.detail = opts?.detail;
    }
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void) => { cb(); return 1; };
  return () => {
    Object.assign(globalThis, prev);
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function makeProject(projectId: string, name: string): Project {
  return {
    schemaVersion: 1,
    projectId,
    name,
    entryPageId: 'page-home',
    modules: [
      {
        id: 'mod-main',
        directory: '.',
        pages: [{ id: 'page-home', path: 'index.html', name: '首页' }],
      },
    ],
  };
}

function localTimeIso(baseNow: Date, daysOffset: number, hours: number, minutes = 0): string {
  return new Date(
    baseNow.getFullYear(),
    baseNow.getMonth(),
    baseNow.getDate() + daysOffset,
    hours,
    minutes,
    0,
    0,
  ).toISOString();
}

function insertIssue(
  db: DatabaseSync,
  workspaceId: string,
  reviewId: string,
  status: string,
  createdAt: string,
  updatedAt: string,
) {
  const payload = {
    reviewId,
    evidence: {
      evidenceId: `ev-${reviewId}`,
      workspaceId,
      revisionId: 'R1',
      pageId: 'page-home',
      path: 'index.html',
      target: { kind: 'page' as const },
      screenshot: `shot-${reviewId}`,
      viewport: { width: 1280, height: 800 },
      scroll: { x: 0, y: 0 },
      capturedAt: createdAt,
    },
    fields: { expected: `问题 ${reviewId}`, actual: '现状', severity: 'normal', reproduction: '' },
    attachments: [],
  };
  db.prepare(
    'INSERT INTO review_drafts(review_id, payload, version, created_at, updated_at) VALUES(?, ?, 1, ?, ?)',
  ).run(reviewId, JSON.stringify(payload), createdAt, createdAt);
  db.prepare(
    `INSERT INTO review_issues(
      review_id, payload, status, batch_id, attempt_id, base_revision_id,
      target_revision_id, review_revision_id, report_json, updated_at
    ) VALUES(?, ?, ?, 'batch-1', NULL, 'R1', 'R1', NULL, NULL, ?)`,
  ).run(reviewId, JSON.stringify({ reviewId, draft: { ...payload, version: 1, createdAt, updatedAt: createdAt } }), status, updatedAt);
  if (status === 'passed') {
    db.prepare(
      'INSERT INTO feedback_events(review_id, at, kind, message, revision_id, attempt_id) VALUES(?, ?, ?, ?, NULL, NULL)',
    ).run(reviewId, updatedAt, 'passed', '通过');
  }
}

test('契约校验：GlobalOverviewRangeInput 校验合法预设、自定义范围、边界与非法输入', () => {
  const now = new Date(2026, 4, 15, 12, 0, 0, 0);

  // 默认 14 天
  const def = resolveGlobalOverviewRange(undefined, now);
  assert.deepEqual(def.range, { mode: '14d', days: 14, startDate: '2026-05-02', endDate: '2026-05-15' });
  assert.equal(def.dates.length, 14);

  // 7 天与 30 天
  const r7 = resolveGlobalOverviewRange({ days: 7 }, now);
  assert.deepEqual(r7.range, { mode: '7d', days: 7, startDate: '2026-05-09', endDate: '2026-05-15' });
  const r30 = resolveGlobalOverviewRange({ days: 30 }, now);
  assert.deepEqual(r30.range, { mode: '30d', days: 30, startDate: '2026-04-16', endDate: '2026-05-15' });
  assert.equal(r30.dates.length, 30);

  // 单日自定义区间与 365 天边界
  const single = resolveGlobalOverviewRange({ startDate: '2026-05-10', endDate: '2026-05-10' }, now);
  assert.deepEqual(single.range, { mode: 'custom', days: 1, startDate: '2026-05-10', endDate: '2026-05-10' });
  const boundary365 = resolveGlobalOverviewRange({ startDate: '2025-05-16', endDate: '2026-05-15' }, now);
  assert.equal(boundary365.range.days, 365);
  assert.equal(boundary365.dates.length, 365);

  // 非法输入拦截
  assert.throws(() => parseGlobalOverviewRangeInput({ days: 15 }), /仅支持 7、14 或 30 天/);
  assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2026-05-10' }), /同时提供/);
  assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2026-02-30', endDate: '2026-03-01' }), /日期格式无效/);
  assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2026-05-15', endDate: '2026-05-10' }), /开始日期不能晚于结束日期/);
  assert.throws(() => parseGlobalOverviewRangeInput({ startDate: '2025-05-15', endDate: '2026-05-15' }), /不能超过 365 天/);
  assert.throws(() => parseGlobalOverviewRangeInput({ extra: 1 }), /不支持的参数/);
});

test('后端 buildGlobalOverview 真实按 7/14/30 天与自定义闭区间聚合，并始终保留 trend14d 向后兼容', async () => {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'stonemark-home-range-'));
  const now = new Date(2026, 4, 15, 18, 0, 0, 0);
  try {
    const dir = path.join(sandbox, 'proj-range');
    await mkdir(path.join(dir, '.stonemark'), { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<h1>Range</h1>');
    await writeFile(path.join(dir, 'stonemark.project.json'), JSON.stringify(makeProject('proj-range', '日期范围项目')));
    const dbInit = new WorkspaceDatabase(path.join(dir, '.stonemark'), 'ws-range');
    dbInit.close();

    const db = new DatabaseSync(path.join(dir, '.stonemark', 'reviews.sqlite3'));
    try {
      // 1) 今天创建并通过
      insertIssue(db, 'ws-range', 'r-today', 'passed', localTimeIso(now, 0, 9), localTimeIso(now, 0, 10));
      // 2) 20 天前创建，19 天前通过（落入 30d 与自定义区间，不落入 trend14d）
      insertIssue(db, 'ws-range', 'r-20d', 'passed', localTimeIso(now, -20, 9), localTimeIso(now, -19, 11));
      // 3) 45 天前创建并当天通过（仅落入自定义区间）
      insertIssue(db, 'ws-range', 'r-45d', 'passed', localTimeIso(now, -45, 9), localTimeIso(now, -45, 12));
    } finally {
      db.close();
    }

    const entries = [{
      workspaceId: 'ws-range',
      directory: await fsRealpath(dir),
      projectId: 'proj-range',
      lifecycle: 'active' as const,
    }];

    // 近 30 天
    const ov30 = await buildGlobalOverview(entries, { now, range: { days: 30 } });
    assert.equal(ov30.trend14d.length, 14, 'trend14d 始终保持最近 14 天');
    assert.equal(ov30.range?.mode, '30d');
    assert.equal(ov30.range?.days, 30);
    assert.equal(ov30.trend?.length, 30);
    const day20Key = formatLocalDateKey(new Date(2026, 4, 15 - 20));
    const day19Key = formatLocalDateKey(new Date(2026, 4, 15 - 19));
    assert.deepEqual(ov30.trend?.find((p) => p.date === day20Key), { date: day20Key, created: 1, passed: 0 });
    assert.deepEqual(ov30.trend?.find((p) => p.date === day19Key), { date: day19Key, created: 0, passed: 1 });
    assert.equal(ov30.trend14d.some((p) => p.date === day20Key), false);

    // 自定义闭区间（包含 45 天前：2026-03-30 ~ 2026-04-05）
    const day45Key = formatLocalDateKey(new Date(2026, 4, 15 - 45));
    const ovCustom = await buildGlobalOverview(entries, {
      now,
      range: { startDate: '2026-03-30', endDate: '2026-04-05' },
    });
    assert.equal(ovCustom.trend14d.length, 14);
    assert.deepEqual(ovCustom.range, { mode: 'custom', days: 7, startDate: '2026-03-30', endDate: '2026-04-05' });
    assert.equal(ovCustom.trend?.length, 7);
    assert.deepEqual(ovCustom.trend?.find((p) => p.date === day45Key), { date: day45Key, created: 1, passed: 1 });
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('首页支持 7/14/30 天与自定义日期范围浮层交互、校验、稀疏 X 轴刻度、偏好持久化与 mock 兜底', async () => {
  const env = createDomEnv();
  const restore = installGlobals(env);
  try {
    const requestedOptions: Array<any> = [];
    const buildOverviewForOptions = (opts: any = {}) => {
      requestedOptions.push(opts);
      const trend14d = buildLocalDateRange('2026-12-10', '2026-12-23').map((date, idx) => ({
        date,
        created: (idx % 3) + 1,
        passed: idx % 2,
      }));
      let trend = trend14d;
      let range: any = { mode: '14d', days: 14, startDate: '2026-12-10', endDate: '2026-12-23' };
      if (opts?.startDate && opts?.endDate) {
        const dates = buildLocalDateRange(opts.startDate, opts.endDate);
        trend = dates.map((date, idx) => ({ date, created: idx % 4, passed: idx % 2 }));
        range = { mode: 'custom', days: dates.length, startDate: opts.startDate, endDate: opts.endDate };
      } else if (opts?.days === 30) {
        const dates = buildLocalDateRange('2026-11-24', '2026-12-23');
        trend = dates.map((date, idx) => ({ date, created: (idx % 4) + 1, passed: idx % 3 }));
        range = { mode: '30d', days: 30, startDate: '2026-11-24', endDate: '2026-12-23' };
      } else if (opts?.days === 7) {
        trend = trend14d.slice(-7);
        range = { mode: '7d', days: 7, startDate: trend[0]!.date, endDate: trend[6]!.date };
      }
      return {
        generatedAt: '2026-12-23T09:00:00.000Z',
        summary: {
          projectsTotal: 1,
          projectsActive7d: 1,
          issuesTotal: 10,
          draftOrReturned: 2,
          aiProcessing: 1,
          readyForReview: 2,
          passed: 5,
          avgCloseMinutes: 20,
          medianCloseMinutes: 18,
          firstPassRate: 80,
          flowsTotal: 2,
          flowsPass: 2,
          flowsFail: 0,
          flowsUnrun: 0,
        },
        priorities: [
          { key: 'high', total: 2, open: 1 },
          { key: 'medium', total: 5, open: 2 },
          { key: 'low', total: 3, open: 2 },
        ],
        projects: [{
          workspaceId: 'ws-main',
          name: '订单中心',
          directory: '/tmp/main',
          lastOpenedAt: '2026-12-23T08:00:00.000Z',
          updatedAt: '2026-12-23T08:30:00.000Z',
          draft: 2,
          ai: 1,
          review: 2,
          passed: 5,
          total: 10,
          highOpen: 1,
          flowsPass: 2,
          flowsTotal: 2,
        }],
        trend14d,
        range,
        trend,
        heatmap28d: buildLocalDateRange('2026-11-26', '2026-12-23').map((date) => ({ date, count: 1 })),
        closeHistogram: [
          { bucket: '<10m', count: 1 },
          { bucket: '10-30m', count: 3 },
          { bucket: '30-60m', count: 1 },
          { bucket: '1-3h', count: 0 },
          { bucket: '>3h', count: 0 },
        ],
        reviewQueue: [],
      };
    };

    env.win.stonemarkDesktop = {
      getGlobalOverview: async (opts?: any) => buildOverviewForOptions(opts),
      listProjects: async () => [{ workspaceId: 'ws-main', name: '订单中心' }],
      getServiceStatus: async () => ({ ready: true, platform: 'darwin' }),
    };
    env.win.stonemarkViewBridge = { snapshot: () => ({}) };

    const homeMod = await import(pathToFileURL(path.resolve('src/desktop/views/home.js')).href);
    const i18nMod = await import(pathToFileURL(path.resolve('src/desktop/ui/i18n.js')).href);
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    const root = new MiniNode('section');
    env.body.append(root);
    const cleanups: Array<() => void> = [];
    const ctx = {
      isCurrent: () => true,
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    };

    await homeMod.mountHome(root, {}, ctx);
    await tick();

    // 1. 4 项时间分段按钮
    const rangeButtons = root.querySelector('[data-home-range-switch]')!.querySelectorAll('button');
    assert.equal(rangeButtons.length, 4, '应渲染 7天 / 14天 / 30天 / 自定义 共 4 个分段按钮');
    assert.equal(rangeButtons[0]!.textContent, '近 7 天');
    assert.equal(rangeButtons[1]!.textContent, '近 14 天');
    assert.equal(rangeButtons[2]!.textContent, '近 30 天');
    assert.equal(rangeButtons[3]!.textContent, '自定义');
    assert.deepEqual(requestedOptions[0], { days: 14 });

    // 2. 切换近 30 天：持久化、请求 days: 30、30 根柱子、稀疏 X 轴刻度防重叠
    root.querySelector('[data-home-range-btn="30"]')!.click();
    await tick();
    await tick();
    assert.equal(env.store.get(homeMod.HOME_RANGE_STORAGE_KEY), '30');
    assert.deepEqual(requestedOptions[requestedOptions.length - 1], { days: 30 });
    assert.match(root.querySelector('[data-chart="trend"]')!.textContent, /近 30 天/u);
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 30);
    const xLabels30 = root.querySelectorAll('[data-x-label]');
    assert.ok(xLabels30.length >= 5 && xLabels30.length <= 9, `30 天 X 轴刻度应稀疏防重叠，当前 ${xLabels30.length}`);

    // 3. 点击自定义打开浮层，验证起止先后校验与超 365 天校验
    root.querySelector('[data-home-range-btn="custom"]')!.click();
    assert.ok(root.querySelector('.c-home-range-popover'), '点击自定义应弹出 .c-home-range-popover');
    assert.equal(root.querySelectorAll('.c-home-range-popover-row').length, 2);
    assert.ok(root.querySelector('.c-home-range-popover-actions'));

    const startInput = root.querySelector('[data-home-range-start]')!;
    const endInput = root.querySelector('[data-home-range-end]')!;
    startInput.value = '2026-12-23';
    endInput.value = '2026-12-01';
    root.querySelector('[data-home-range-apply]')!.click();
    const errNode = root.querySelector('.c-home-range-popover-err');
    assert.ok(errNode, '开始晚于结束应显示 .c-home-range-popover-err');
    assert.match(errNode!.textContent, /开始日期不能晚于结束日期/u);
    assert.ok(root.querySelector('.c-home-range-popover'), '校验失败时浮层保持打开');

    // Esc 关闭浮层
    env.win.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    assert.equal(root.querySelector('.c-home-range-popover'), null, '按 Esc 应关闭自定义日期浮层');

    // 重新打开并点外部关闭浮层
    root.querySelector('[data-home-range-btn="custom"]')!.click();
    assert.ok(root.querySelector('.c-home-range-popover'));
    env.doc.dispatchEvent({ type: 'mousedown', target: new MiniNode('div') });
    assert.equal(root.querySelector('.c-home-range-popover'), null, '点击外部应关闭自定义日期浮层');

    // 重新打开并应用合法 50 天自定义范围（2026-11-01 ~ 2026-12-20）
    root.querySelector('[data-home-range-btn="custom"]')!.click();
    root.querySelector('[data-home-range-start]')!.value = '2026-11-01';
    root.querySelector('[data-home-range-end]')!.value = '2026-12-20';
    root.querySelector('[data-home-range-apply]')!.click();
    await tick();
    await tick();

    assert.equal(root.querySelector('.c-home-range-popover'), null, '应用合法自定义范围后关闭浮层');
    assert.equal(env.store.get(homeMod.HOME_RANGE_STORAGE_KEY), 'custom');
    assert.deepEqual(
      JSON.parse(env.store.get(homeMod.HOME_CUSTOM_RANGE_STORAGE_KEY)!),
      { startDate: '2026-11-01', endDate: '2026-12-20' },
    );
    assert.deepEqual(requestedOptions[requestedOptions.length - 1], { startDate: '2026-11-01', endDate: '2026-12-20' });
    assert.equal(root.querySelector('[data-home-range-btn="custom"]')!.textContent, '11/01–12/20');
    assert.match(root.querySelector('[data-chart="trend"]')!.textContent, /11\/01 – 12\/20 吞吐趋势/u);
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 50);
    const xLabels50 = root.querySelectorAll('[data-x-label]');
    assert.ok(xLabels50.length >= 5 && xLabels50.length <= 9, `50 天自定义 X 轴刻度应稀疏防重叠，当前 ${xLabels50.length}`);

    // 4. 中英文实时切换
    i18nMod.setLocale('en-US', { persist: false, syncIpc: false });
    assert.match(root.querySelector('[data-chart="trend"]')!.textContent, /11\/01 – 12\/20 Throughput Trend/u);
    assert.equal(root.querySelector('[data-home-range-btn="30"]')!.textContent, 'Last 30d');
    i18nMod.setLocale('zh-CN', { persist: false, syncIpc: false });

    // 5. 重载恢复持久化自定义范围偏好
    for (const fn of cleanups.splice(0)) fn();
    await homeMod.mountHome(root, {}, ctx);
    await tick();
    assert.equal(root.querySelector('.c-home-page')!.getAttribute('data-home-range'), 'custom');
    assert.deepEqual(requestedOptions[requestedOptions.length - 1], { startDate: '2026-11-01', endDate: '2026-12-20' });

    // 6. 兼容历史 mock（仅返回 trend14d，无 trend / range）自动兜底补零不报错
    for (const fn of cleanups.splice(0)) fn();
    env.store.clear();
    env.win.stonemarkDesktop.getGlobalOverview = async () => ({
      summary: { projectsTotal: 0 },
      projects: [],
      trend14d: buildLocalDateRange('2026-12-10', '2026-12-23').map((date) => ({ date, created: 1, passed: 1 })),
    });
    await homeMod.mountHome(root, {}, ctx);
    await tick();
    root.querySelector('[data-home-range-btn="30"]')!.click();
    await tick();
    assert.equal(root.querySelectorAll('[data-bar-date]').length, 30, '旧 mock 缺 trend 时 30 天应自动补零为 30 天');
    assert.equal(root.querySelector('.c-home-empty-banner'), null, '0 项目仍无顶部空态横幅');
    assert.doesNotMatch(root.textContent, /打开本地目录/u, '0 项目仍无打开本地目录按钮');

    for (const fn of cleanups.splice(0)) fn();
  } finally {
    restore();
  }
});

test('IPC 与 Preload 透传契约检查：preload.cjs 与 desktop/main.ts 均透传 getGlobalOverview 可选参数', () => {
  const preloadSource = readFileSync('src/desktop/preload.cjs', 'utf8');
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  assert.match(preloadSource, /getGlobalOverview:\(options\)=>ipcRenderer\.invoke\('d15:global-overview',options\)/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:global-overview',\s*async\s*\(event,\s*rawOptions\?: unknown\)/u);
  assert.match(mainSource, /parseGlobalOverviewRangeInput\(rawOptions\)/u);
});
