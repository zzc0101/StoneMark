import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

class FakeNode {
  parentNode: FakeElement | null = null;
  childNodes: FakeNode[] = [];
  _text = '';
  get textContent(): string {
    return this.childNodes.length ? this.childNodes.map((child) => child.textContent).join('') : this._text;
  }
  set textContent(value: string) {
    this.childNodes = [];
    this._text = String(value ?? '');
  }
  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.childNodes.indexOf(this);
    if (index >= 0) this.parentNode.childNodes.splice(index, 1);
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
    for (const token of tokens) if (token) this.set.add(token);
    this.host._className = this.toString();
  }
  remove(...tokens: string[]) {
    for (const token of tokens) this.set.delete(token);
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

function matchSimpleSelector(el: FakeElement, selector: string): boolean {
  let rest = selector.trim();
  if (!rest) return false;
  const tagMatch = /^([a-z0-9-]+)/iu.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest.startsWith('#')) {
      const m = /^#([a-z0-9_-]+)/iu.exec(rest);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('.')) {
      const m = /^\.([a-z0-9_-]+)/iu.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('[')) {
      const m = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]/iu.exec(rest);
      if (!m) return false;
      const actual = el.getAttribute(m[1]);
      if (m[2] === undefined) {
        if (actual === null) return false;
      } else if (actual !== m[2]) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

class FakeElement extends FakeNode {
  tagName: string;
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
  selected = false;
  hidden = false;
  open = false;
  draggable = false;
  rows = 0;
  width = 0;
  height = 0;
  scrolledIntoView = 0;
  _className = '';
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  classList: FakeClassList;
  dataset: Record<string, string>;
  listeners = new Map<string, Array<{ fn: (event: any) => void; once: boolean }>>();
  ownerDoc: any = null;

  constructor(tag: string, ownerDoc: any = null) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc;
    this.classList = new FakeClassList(this);
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, prop: string) => this.attrs.get(`data-${toKebab(prop)}`),
      set: (_target, prop: string, val: string) => {
        this.attrs.set(`data-${toKebab(prop)}`, String(val));
        return true;
      },
      deleteProperty: (_target, prop: string) => {
        this.attrs.delete(`data-${toKebab(prop)}`);
        return true;
      },
    });
  }

  get className() { return this._className; }
  set className(value: string) {
    this._className = String(value || '');
    this.classList.sync(this._className);
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }
  get isConnected(): boolean {
    if (!this.ownerDoc?.body) return true;
    let cursor: FakeElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDoc.body) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  contains(target: any): boolean {
    let cursor = target;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
    if (name === 'name') this.name = str;
    if (name === 'type') this.type = str;
    if (name === 'title') this.title = str;
    if (name === 'open') this.open = true;
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this._className || null;
    if (name === 'name') return this.name || null;
    if (name === 'type') return this.type || null;
    if (name === 'title') return this.title || null;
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

  appendChild(node: FakeNode) {
    this.append(node);
    return node;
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

  addEventListener(type: string, fn: (event: any) => void, options?: { once?: boolean } | boolean) {
    const once = typeof options === 'object' ? Boolean(options?.once) : false;
    const list = this.listeners.get(type) || [];
    list.push({ fn, once });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (event: any) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
  }

  dispatchEvent(event: any) {
    let stopped = false;
    const bubbles = event.bubbles ?? (event.type !== 'cancel' && event.type !== 'close');
    const ev = {
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
      ...event,
    };
    let cursor: FakeElement | null = this;
    while (cursor) {
      ev.currentTarget = cursor;
      const entries = [...(cursor.listeners.get(ev.type) || [])];
      for (const entry of entries) {
        if (entry.once) cursor.removeEventListener(ev.type, entry.fn);
        entry.fn(ev);
      }
      if (!bubbles || stopped) break;
      cursor = cursor.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    if (this.tagName === 'INPUT' && this.type === 'checkbox') {
      this.checked = !this.checked;
      this.dispatchEvent({ type: 'change' });
      return;
    }
    this.dispatchEvent({ type: 'click' });
  }

  focus() { if (this.ownerDoc) this.ownerDoc.activeElement = this; }
  select() {}
  setPointerCapture() {}
  scrollIntoView() { this.scrolledIntoView += 1; }
  showModal() { this.open = true; this.attrs.set('open', ''); }
  close() {
    if (!this.open) return;
    this.open = false;
    this.attrs.delete('open');
    this.dispatchEvent({ type: 'close', bubbles: false });
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1000, height: 600 };
  }

  getContext() {
    return {
      fillStyle: '',
      fillRect: () => {},
      drawImage: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(16) }),
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
    };
  }

  matches(selector: string): boolean {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()));
    const parts = selector.trim().split(/\s+/u);
    if (parts.length === 1) return matchSimpleSelector(this, parts[0]);
    if (!matchSimpleSelector(this, parts[parts.length - 1])) return false;
    let cursor = this.parentNode;
    let idx = parts.length - 2;
    while (cursor && idx >= 0) {
      if (matchSimpleSelector(cursor, parts[idx])) idx -= 1;
      cursor = cursor.parentNode;
    }
    return idx < 0;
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
    const results: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const tick = async (times = 8) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
};

function installDomEnv(initialHash = '#/board') {
  const docListeners = new Map<string, Array<(event: any) => void>>();
  const winListeners = new Map<string, Array<(event: any) => void>>();
  const doc: any = {};
  const body = new FakeElement('body', doc);
  const head = new FakeElement('head', doc);
  const uiShell = new FakeElement('div', doc);
  uiShell.className = 'c-ui';
  const root = new FakeElement('section', doc);
  uiShell.append(root);
  body.append(uiShell);

  const locationObj = { pathname: '/shell.html', search: '', hash: initialHash };
  const historyCalls: string[] = [];
  const dispatchedEvents: string[] = [];

  Object.assign(doc, {
    body,
    head,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag, doc),
    createTextNode: (text: string) => new FakeText(text),
    createDocumentFragment: () => new FakeElement('fragment', doc),
    getElementById: (id: string) => body.querySelector(`#${id}`) || head.querySelector(`#${id}`),
    querySelector: (selector: string) => body.querySelector(selector),
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
    addEventListener: (type: string, fn: (event: any) => void) => {
      docListeners.set(type, [...(docListeners.get(type) || []), fn]);
    },
    removeEventListener: (type: string, fn: (event: any) => void) => {
      docListeners.set(type, (docListeners.get(type) || []).filter((item) => item !== fn));
    },
    dispatchEvent: (event: any) => {
      const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...event };
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
  });

  const win: any = {
    document: doc,
    location: locationObj,
    history: {
      length: 2,
      pushState(_state: unknown, _title: string, url: string) {
        const hashIndex = url.indexOf('#');
        locationObj.hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
        historyCalls.push(locationObj.hash);
      },
      replaceState(_state: unknown, _title: string, url: string) {
        const hashIndex = url.indexOf('#');
        locationObj.hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
        historyCalls.push(locationObj.hash);
      },
      back() {},
    },
    addEventListener: (type: string, fn: (event: any) => void) => {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
    removeEventListener: (type: string, fn: (event: any) => void) => {
      winListeners.set(type, (winListeners.get(type) || []).filter((item) => item !== fn));
    },
    dispatchEvent: (event: any) => {
      const ev = typeof event === 'string' ? { type: event } : event;
      dispatchedEvents.push(ev.type);
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  class FakeImage {
    onload: (() => void) | null = null;
    naturalWidth = 100;
    naturalHeight = 60;
    private _src = '';
    get src() { return this._src; }
    set src(value: string) {
      this._src = value;
      queueMicrotask(() => this.onload?.());
    }
  }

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
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, val: string) => storage.set(key, String(val)),
      removeItem: (key: string) => storage.delete(key),
    },
    addEventListener: win.addEventListener,
    removeEventListener: win.removeEventListener,
    requestAnimationFrame: (cb: () => void) => { queueMicrotask(cb); return 1; },
    Image: FakeImage,
  });

  return { win, doc, body, uiShell, root, locationObj, historyCalls, dispatchedEvents, storage };
}

function makeCtx(searchStr = '') {
  const cleanups: Array<() => void> = [];
  let active = true;
  const controller = new AbortController();
  return {
    ctx: {
      isCurrent: () => active,
      search: new URLSearchParams(searchStr),
      signal: controller.signal,
      cleanup: (fn: () => void) => {
        cleanups.push(fn);
        return () => {
          const idx = cleanups.indexOf(fn);
          if (idx >= 0) cleanups.splice(idx, 1);
        };
      },
    },
    teardown: () => {
      active = false;
      controller.abort();
      for (const fn of [...cleanups]) fn();
    },
  };
}

test('compare.js: 卷帘拖拽与键盘微调、原始标注框开关、完整相对路径变化、退回短语芯片及连续复验流', async () => {
  const env = installDomEnv('#/issues/rev-1/compare?batch=batch-A');
  const decideCalls: unknown[][] = [];
  const captureCalls: unknown[] = [];

  env.win.stonemarkViewBridge = {
    snapshot: () => ({
      workspaceId: 'ws-1',
      context: { kind: 'workspace', workspaceId: 'ws-1' },
      index: { pages: [{ pageId: 'orders.detail', name: '订单详情', path: 'modules/orders/detail.html' }] },
    }),
  };
  env.win.stonemarkDesktop = {
    getReviewVerification: async () => ({
      workspaceId: 'ws-1',
      reviewId: 'rev-1',
      batchId: 'batch-A',
      reviewRevisionId: 'R2',
      evidenceRevisionId: 'R1',
      targetRevisionId: 'R2',
      item: { reviewId: 'rev-1', batchId: 'batch-A', status: 'readyForReview', reviewRevisionId: 'R2' },
      sourceDraft: {
        fields: { expected: '主按钮间距对齐' },
        evidence: {
          path: 'modules/orders/detail.html',
          revisionId: 'R1',
          viewport: { width: 1000, height: 500 },
          scroll: { x: 0, y: 0 },
          target: { kind: 'element', name: '提交订单', rect: { x: 200, y: 100, width: 200, height: 50 } },
        },
      },
    }),
    getFeedbackEvidence: async () => 'data:image/png;base64,BEFORE',
    captureComparison: async (input: any) => {
      captureCalls.push(input);
      return { revisionId: input.revisionId, imageDataUrl: `data:image/png;base64,AFTER_${input.revisionId}` };
    },
    revisionHistory: async () => ({
      revisions: [{ revisionId: 'R3' }, { revisionId: 'R2' }, { revisionId: 'R1' }],
      nextOffset: null,
    }),
    revisionChanges: async () => ({
      changes: [
        { path: 'modules/orders/detail.html', kind: 'deleted' },
        { path: 'modules/orders/review/detail.html', kind: 'added' },
      ],
      nextOffset: null,
    }),
    listFeedbackIssues: async () => ({
      items: [
        { reviewId: 'rev-1', batchId: 'batch-A', status: 'readyForReview', updatedAt: '2026-12-10T10:00:00Z' },
        { reviewId: 'rev-other-batch', batchId: 'batch-B', status: 'readyForReview', updatedAt: '2026-12-10T12:00:00Z' },
        { reviewId: 'rev-same-batch', batchId: 'batch-A', status: 'readyForReview', updatedAt: '2026-12-10T09:00:00Z' },
      ],
      nextOffset: null,
    }),
    decideFeedbackIssue: async (...args: unknown[]) => {
      decideCalls.push(args);
      return true;
    },
  };

  const {
    mountCompare,
    formatRelativeChangePath,
    computeAnnotationOverlayBox,
    pickNextPendingIssues,
  } = await import('../src/desktop/views/compare.js' as string);

  assert.equal(formatRelativeChangePath('./modules/orders/detail.html'), 'modules/orders/detail.html');
  assert.equal(formatRelativeChangePath('/modules/orders/review/detail.html'), 'modules/orders/review/detail.html');

  const box = computeAnnotationOverlayBox({
    evidence: { viewport: { width: 1000, height: 500 }, scroll: { x: 0, y: 0 }, target: { kind: 'element', name: '提交订单', rect: { x: 200, y: 100, width: 200, height: 50 } } },
  });
  assert.deepEqual(box, { left: 20, top: 20, width: 20, height: 10, label: '提交订单' });

  const orderedNext = pickNextPendingIssues([
    { reviewId: 'rev-1', batchId: 'batch-A', status: 'readyForReview', updatedAt: '2026-12-10T10:00:00Z' },
    { reviewId: 'rev-other', batchId: 'batch-B', status: 'readyForReview', updatedAt: '2026-12-10T12:00:00Z' },
    { reviewId: 'rev-same', batchId: 'batch-A', status: 'readyForReview', updatedAt: '2026-12-10T09:00:00Z' },
  ], 'rev-1', 'batch-A');
  assert.deepEqual(orderedNext.map((x: any) => x.reviewId), ['rev-same', 'rev-other'], '同批次待验收应排在前面');

  const { ctx, teardown } = makeCtx('batch=batch-A');
  await mountCompare(env.root, { id: 'rev-1' }, ctx);
  await tick(10);

  // 1) 完整相对路径文件变化，消除同名歧义
  const diffPaths = env.root.querySelectorAll('.c-diff-path').map((el) => el.textContent);
  assert.deepEqual(diffPaths, ['modules/orders/detail.html', 'modules/orders/review/detail.html']);
  const diffKinds = env.root.querySelectorAll('.c-diff-kind').map((el) => el.textContent);
  assert.deepEqual(diffKinds, ['删除', '新增']);

  // 2) 卷帘擦拭手柄键盘微调与原始标注框显示开关
  const handle = env.root.querySelector('.c-swipe-handle')!;
  assert.ok(handle, '默认应渲染卷帘对比手柄');
  assert.equal(handle.getAttribute('aria-valuenow'), '50');
  handle.dispatchEvent({ type: 'keydown', key: 'ArrowRight', shiftKey: true });
  assert.equal(handle.getAttribute('aria-valuenow'), '60');
  assert.ok(env.root.querySelector('.c-compare-bbox'), '有原始定位框时默认透出标注框');
  const bboxToggle = env.root.querySelector('.c-compare-toggle input[type="checkbox"]')!;
  bboxToggle.click();
  assert.equal(env.root.querySelector('.c-compare-bbox'), null, '关闭开关后应隐藏标注框');

  // 3) 切换目标修订下拉 -> 重新抓图
  const revSelect = env.root.querySelector('.c-compare-rev-select')!;
  revSelect.value = 'R3';
  revSelect.dispatchEvent({ type: 'change' });
  await tick(8);
  assert.equal((captureCalls.at(-1) as any)?.revisionId, 'R3');

  // 4) 退回修改锚定弹层与快捷短语芯片
  const returnTrigger = env.root.querySelector('.c-return-anchor .c-btn')!;
  const popover = env.root.querySelector('.c-return-popover')!;
  assert.equal(popover.hidden, true);
  returnTrigger.click();
  assert.equal(popover.hidden, false, '点击退回修改应展开锚定弹层');
  env.root.querySelector('[data-return-phrase="间距偏差"]')!.click();
  env.root.querySelector('[data-return-phrase="文案不符"]')!.click();
  assert.equal(env.root.querySelector('.c-return-input')!.value, '间距偏差；文案不符');

  // 5) 连续复验流按钮「通过并验收下一条（剩 2 条）」
  const passNextBtn = env.root.querySelector('[data-compare-pass-next]')!;
  assert.equal(passNextBtn.hidden, false);
  assert.equal(passNextBtn.textContent, '通过并验收下一条（剩 2 条）');
  passNextBtn.click();
  await tick(10);
  assert.equal(decideCalls.length, 1);
  assert.equal(decideCalls[0][0], 'rev-1');
  assert.equal(decideCalls[0][2], 'pass');
  assert.equal(env.historyCalls.at(-1), '#/issues/rev-same-batch/compare?batch=batch-A');

  teardown();
});

test('recording.js & flows.js: 结构化步骤名、实时计时器、模板变量记忆表单、步骤编排与历史回看', async () => {
  const env = installDomEnv('#/flows');
  const catalog = {
    pages: [
      { pageId: 'orders.list', name: '订单列表', path: 'modules/orders/list.html' },
      { pageId: 'orders.detail', name: '订单详情', path: 'modules/orders/detail.html' },
    ],
  };

  const { describeStep, formatElapsedClock } = await import('../src/desktop/views/recording.js' as string);
  const { mountFlows, extractFlowVariables } = await import('../src/desktop/views/flows.js' as string);

  assert.equal(formatElapsedClock(14_200), '00:14');
  assert.equal(formatElapsedClock(3_665_000), '01:01:05');

  const clickInfo = describeStep({
    kind: 'click',
    pageId: 'orders.list',
    locator: { kind: 'element', role: 'button', name: '查看订单', tag: 'button' },
  }, catalog);
  assert.equal(clickInfo.summary, '点击 · 按钮「查看订单」 · list.html');

  const checkInfo = describeStep({
    kind: 'check',
    pageId: 'orders.detail',
    expected: { visible: true, text: '审批通过' },
  }, catalog);
  assert.equal(checkInfo.summary, '检查 · 包含文本「审批通过」 · detail.html');

  const sampleFlow = {
    flowId: 'flow-1',
    workspaceId: 'ws-1',
    version: 2,
    name: '订单审批主流程',
    revisionId: 'R2',
    entryPageId: 'orders.list',
    scenarioId: null,
    viewport: { width: 1280, height: 800, scale: 1 },
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 3200,
    steps: [
      { stepId: 's1', offsetMs: 200, pageId: 'orders.list', kind: 'click', locator: { kind: 'element', role: 'button', name: '查看订单', tag: 'button' } },
      { stepId: 's2', offsetMs: 1200, pageId: 'orders.detail', kind: 'fill', value: '{{订单号}}', locator: { kind: 'element', role: 'textbox', name: '订单编号', tag: 'input' } },
      { stepId: 's3', offsetMs: 2400, pageId: 'orders.detail', kind: 'check', expected: { visible: true, text: '已确认 {{订单号}} - {{reviewer}}' } },
    ],
  };
  assert.deepEqual(extractFlowVariables(sampleFlow), ['订单号', 'reviewer']);

  const startReplayCalls: any[] = [];
  const savedFlows: any[] = [];
  const replayHook: { fn: ((run: any) => void) | null } = { fn: null };
  const oldRun = {
    runId: 'run-old',
    workspaceId: 'ws-1',
    flow: sampleFlow,
    flowVersion: 2,
    revisionId: 'R1',
    mode: 'all',
    status: 'failed',
    startedAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:05.000Z',
    finishedAt: '2026-12-09T10:00:05.000Z',
    nextStepIndex: 2,
    results: [
      { stepId: 's1', index: 0, status: 'passed', startedAt: '2026-12-09T10:00:00.000Z', durationMs: 120, message: '已点击目标' },
      { stepId: 's2', index: 1, status: 'failed', startedAt: '2026-12-09T10:00:01.000Z', durationMs: 90, message: '历史失败提示' },
    ],
    error: '历史失败提示',
  };
  const latestRun = {
    ...oldRun,
    runId: 'run-latest',
    revisionId: 'R2',
    status: 'passed',
    updatedAt: '2026-12-10T10:00:05.000Z',
    nextStepIndex: 3,
    results: [
      { stepId: 's1', index: 0, status: 'passed', startedAt: '2026-12-10T10:00:00.000Z', durationMs: 100, message: 'ok' },
      { stepId: 's2', index: 1, status: 'passed', startedAt: '2026-12-10T10:00:01.000Z', durationMs: 100, message: 'ok' },
      { stepId: 's3', index: 2, status: 'passed', startedAt: '2026-12-10T10:00:02.000Z', durationMs: 100, message: 'ok' },
    ],
    error: null,
  };

  env.win.stonemarkViewBridge = {
    snapshot: () => ({
      workspaceId: 'ws-1',
      context: { kind: 'workspace', workspaceId: 'ws-1' },
      index: catalog,
      preview: { revisionId: 'R2' },
    }),
  };
  env.win.stonemarkDesktop = {
    revisionHistory: async () => ({ revisions: [{ revisionId: 'R2' }, { revisionId: 'R1' }], latestRevisionId: 'R2' }),
    listRecordedFlows: async () => ({ items: [sampleFlow], nextOffset: null }),
    listReplayRuns: async () => ({ items: [latestRun, oldRun], nextOffset: null }),
    saveRecordedFlow: async (payload: any, expectedVersion: number) => {
      savedFlows.push({ payload, expectedVersion });
      return { ...payload, version: expectedVersion + 1 };
    },
    startReplay: async (input: any) => {
      startReplayCalls.push(input);
      return {
        ...latestRun,
        runId: 'run-live',
        status: 'running',
        finishedAt: null,
        nextStepIndex: 1,
        results: [latestRun.results[0]],
      };
    },
    onReplayState: (cb: (run: any) => void) => { replayHook.fn = cb; return () => {}; },
  };

  // 预置上次记住的变量值
  env.storage.set('stonemark.flowVars.flow-1', JSON.stringify({ 订单号: 'ORD-998', reviewer: '林工' }));

  const { ctx, teardown } = makeCtx();
  await mountFlows(env.root, {}, ctx);
  await tick(10);

  // 1) 页头右上角录制按钮 + 非运行态隐藏 3 个常驻禁用控制按钮
  assert.ok(env.root.querySelector('.c-flows-head .c-actions [data-flows-record-new]'), '录制新流程应位于页头右上角');
  assert.equal(env.root.querySelector('[data-replay-control]'), null, '非运行态必须隐藏继续/下一步/停止按钮');

  // 2) 点击回放 -> 弹出变量预填表单 -> 记忆值已填 -> 提交附带观察模式 600ms 节奏
  env.root.querySelector('[data-replay-start="all"]')!.click();
  await tick();
  const varDialog = env.doc.querySelector('dialog.c-var-dialog')!;
  assert.ok(varDialog && varDialog.open, '含模板变量的流程回放前应弹出变量表单');
  assert.equal(varDialog.querySelector('[data-flow-var-input="订单号"]')!.value, 'ORD-998', '应自动预填上次记忆的变量值');
  varDialog.querySelector('form')!.dispatchEvent({ type: 'submit' });
  await tick(10);

  assert.equal(startReplayCalls.length, 1);
  assert.deepEqual(startReplayCalls[0].variables, { 订单号: 'ORD-998', reviewer: '林工' });
  assert.equal(startReplayCalls[0].pace, 'observe');
  assert.equal(startReplayCalls[0].stepDelayMs, 600);
  // 运行态高亮当前步并触发 scrollIntoView
  const activeRow = env.root.querySelector('.c-step-row.c-step-active')!;
  assert.ok(activeRow, '运行中应高亮当前步骤');
  assert.ok(activeRow.scrolledIntoView >= 1, '当前步骤应自动 scrollIntoView');

  // 结束运行，回到非运行态
  replayHook.fn?.({ ...latestRun, runId: 'run-live', status: 'passed' });
  await tick();

  // 3) 点击历史回放条目回看历史失败详情
  env.root.querySelector('[data-history-run-id="run-old"]')!.click();
  await tick();
  assert.ok(env.root.querySelector('.c-history-banner'), '点击历史条目应展示历史回看提示栏');
  assert.ok(env.root.textContent.includes('历史失败提示'), '应呈现历史运行的失败步骤详情');

  // 4) 编辑模式：插入等待、下移排序并保存
  env.root.querySelector('[data-flow-edit-toggle]')!.click();
  await tick();
  env.root.querySelector('[data-insert-wait-at="1"]')!.click();
  await tick();
  env.root.querySelector('[data-step-move-down="0"]')!.click();
  await tick();
  env.root.querySelector('[data-flow-save-edit]')!.click();
  await tick(10);

  assert.equal(savedFlows.length, 1);
  assert.equal(savedFlows[0].payload.steps.length, 4);
  assert.equal(savedFlows[0].payload.steps[0].kind, 'wait', '插入等待并下移首步后，等待步骤应位于第 1 步');

  // 5) 回放窗口顶部 HUD 进度文案与光环注入源码校验
  const replayDesktopSrc = readFileSync('src/desktop/replay-desktop.ts', 'utf8');
  assert.match(replayDesktopSrc, /__stonemark_replay_hud/, 'replay-desktop 应注入顶部轻盈步骤进度标签');
  assert.match(replayDesktopSrc, /__stonemark_replay_halo/, 'replay-desktop 应注入目标元素陶土光环');
  assert.match(replayDesktopSrc, /stepDelayMs/, 'replay-desktop 应支持节奏延时控制');
  assert.match(replayDesktopSrc, /function formatReplayHudLabel/, 'replay-desktop 应提供步骤进度文案格式化函数');
  assert.match(replayDesktopSrc, /scrollIntoView/, 'replay-desktop 高亮前应滚动目标元素进入视口');

  teardown();

  // 6) recording.js 实时跳动计时器胶囊与录制态呼吸红边类校验
  const recEnv = installDomEnv('#/workbench/record');
  const recHook: { fn: ((state: any) => void) | null } = { fn: null };
  recEnv.win.stonemarkViewBridge = {
    snapshot: () => ({
      workspaceId: 'ws-1',
      context: { kind: 'workspace', workspaceId: 'ws-1' },
      index: catalog,
    }),
    bindCanvas: async () => {},
    flushCanvasBounds: async () => {},
  };
  recEnv.win.stonemarkDesktop = {
    setProductSurface: async () => true,
    recordingState: async () => ({
      status: 'recording',
      elapsedMs: 14_000,
      flow: {
        flowId: 'flow-rec-1',
        workspaceId: 'ws-1',
        name: '未命名流程',
        revisionId: 'R2',
        entryPageId: 'orders.list',
        scenarioId: null,
        viewport: { width: 1280, height: 800, scale: 1 },
        startMode: 'entry',
        reconstructible: true,
        status: 'draft',
        durationMs: 14_000,
        steps: [
          { stepId: 'st-1', offsetMs: 12_000, pageId: 'orders.list', kind: 'click', locator: { kind: 'element', role: 'button', name: '查看订单', tag: 'button' } },
        ],
      },
    }),
    onRecordingState: (cb: (state: any) => void) => { recHook.fn = cb; return () => {}; },
  };
  const { mountRecording } = await import('../src/desktop/views/recording.js' as string);
  const recCtx = makeCtx();
  await mountRecording(recEnv.root, {}, recCtx.ctx);
  await tick(10);
  assert.equal(recEnv.root.querySelector('.c-recording-stage')?.classList.contains('c-is-recording'), true, '录制中应挂载 .c-is-recording 呼吸红边类');
  const timerText = recEnv.root.querySelector('[data-rec-timer-text]')?.textContent || '';
  assert.match(timerText, /^REC 00:1[45] · 1 步$/, `录制计时胶囊应展示实时计时与步数，实际为：${timerText}`);
  assert.ok(recEnv.root.textContent.includes('按钮「查看订单」'), '录制时间线应展示结构化可读步骤名');
  recHook.fn?.({ status: 'paused', elapsedMs: 14_000, flow: { steps: [{ stepId: 'st-1', offsetMs: 12_000, pageId: 'orders.list', kind: 'click' }] } });
  await tick();
  assert.equal(recEnv.root.querySelector('.c-recording-stage')?.classList.contains('c-is-recording'), false, '暂停后应移除 .c-is-recording');
  assert.ok(recEnv.root.querySelector('.c-rec-timer')?.classList.contains('c-rec-paused'));
  recCtx.teardown();
});

test('board.js: 待验收卡片悬停微按钮与快捷抽屉草稿定位 / 待验收一键通过', async () => {
  const env = installDomEnv('#/board');
  const located: string[] = [];
  const decided: unknown[][] = [];
  let store = [
    {
      reviewId: 'draft-a',
      status: 'draft',
      batchId: null,
      updatedAt: '2026-12-10T10:00:00.000Z',
      draft: { reviewId: 'draft-a', version: 1, createdAt: '2026-12-10T10:00:00.000Z', fields: { expected: '草稿项', actual: '偏差', severity: 'normal' }, evidence: { path: 'orders/list.html' }, attachments: [] },
    },
    {
      reviewId: 'ready-a',
      status: 'readyForReview',
      batchId: 'batch-1',
      reviewRevisionId: 'R2',
      updatedAt: '2026-12-10T11:00:00.000Z',
      draft: { reviewId: 'ready-a', version: 2, createdAt: '2026-12-10T10:00:00.000Z', fields: { expected: '待验收项', actual: '偏差', severity: 'high' }, evidence: { path: 'orders/detail.html' }, attachments: [] },
    },
  ];

  env.win.stonemarkViewBridge = {
    snapshot: () => ({
      workspaceId: 'ws-1',
      context: { kind: 'workspace', workspaceId: 'ws-1' },
      index: { pages: [{ pageId: 'p1', name: '订单列表', path: 'orders/list.html' }] },
    }),
  };
  env.win.stonemarkDesktop = {
    listFeedbackIssues: async () => ({ items: store, nextOffset: null }),
    getFeedbackEvidence: async () => 'data:image/png;base64,SHOT',
    locateReviewDraft: async (id: string) => { located.push(id); return true; },
    decideFeedbackIssue: async (...args: unknown[]) => {
      decided.push(args);
      store = store.map((item) => item.reviewId === args[0] ? { ...item, status: 'passed' } : item);
      return true;
    },
  };

  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();
  await mountBoard(env.root, {}, ctx);
  await tick(10);

  // 1) 待验收卡片微按钮直达对比验收
  const cardCompare = env.root.querySelector('[data-card-compare="ready-a"]')!;
  assert.ok(cardCompare, '待验收卡片应存在对比验收微按钮');
  cardCompare.click();
  assert.equal(env.historyCalls.at(-1), '#/issues/ready-a/compare?batch=batch-1');

  // 2) 草稿抽屉提供「去画布定位」与「查看详情」
  env.root.querySelector('.c-icard[data-review-id="draft-a"] .c-t')!.click();
  await tick();
  const draftDrawer = env.doc.querySelector('dialog.c-qd')!;
  assert.ok(draftDrawer.querySelector('[data-drawer-detail="draft-a"]'), '草稿抽屉应提供查看详情');
  const locateBtn = draftDrawer.querySelector('[data-drawer-locate="draft-a"]')!;
  assert.ok(locateBtn, '草稿抽屉应提供去画布定位');
  locateBtn.click();
  await tick();
  assert.deepEqual(located, ['draft-a']);
  assert.equal(env.historyCalls.at(-1), '#/workbench');

  // 3) 待验收抽屉提供「对比验收」与「一键验收通过」
  env.root.querySelector('.c-icard[data-review-id="ready-a"] .c-t')!.click();
  await tick();
  const readyDrawer = env.doc.querySelector('dialog.c-qd')!;
  assert.ok(readyDrawer.querySelector('[data-drawer-compare="ready-a"]'), '待验收抽屉应提供对比验收');
  const quickPass = readyDrawer.querySelector('[data-drawer-pass="ready-a"]')!;
  assert.ok(quickPass, '待验收抽屉应提供一键验收通过');
  quickPass.click();
  await tick(10);
  assert.equal(decided.length, 1);
  assert.deepEqual(decided[0].slice(0, 3), ['ready-a', 'R2', 'pass']);
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已验收通过');

  teardown();
});

test('preview-input.cjs: 演示模式透传方向键与空格（忽略输入框），录制点击注入陶土涟漪与浮标', () => {
  const source = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const ipcListeners = new Map<string, (event: any, payload: any) => void>();
  const sent: Array<[string, any]> = [];
  const winListeners = new Map<string, Array<(event: any) => void>>();

  class MockElement {
    tagName: string;
    id = '';
    innerText = '';
    textContent = '';
    isContentEditable = false;
    attrs = new Map<string, string>();
    style: Record<string, string> = {};
    children: MockElement[] = [];
    parentElement: MockElement | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    closest(sel: string) {
      if (sel.includes('button') && this.tagName === 'BUTTON') return this;
      if (sel.includes('input') && this.tagName === 'INPUT') return this;
      return null;
    }
    appendChild(child: MockElement) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    }
    getBoundingClientRect() { return { left: 100, top: 80, width: 120, height: 36 }; }
  }
  class MockInputElement extends MockElement {
    type = 'text';
    constructor() { super('input'); }
  }
  class MockTextAreaElement extends MockElement {}
  class MockSelectElement extends MockElement {}

  const body = new MockElement('body');
  const head = new MockElement('head');
  const doc = {
    body,
    head,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => [...body.children, ...head.children].find((el) => el.id === id) || null,
  };
  const win = {
    location: { pathname: '/modules/orders/list.html' },
    scrollX: 0,
    scrollY: 0,
    addEventListener: (type: string, fn: (event: any) => void) => {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
  };

  runInNewContext(source, {
    require: (id: string) => {
      assert.equal(id, 'electron');
      return {
        ipcRenderer: {
          on: (channel: string, fn: (event: any, payload: any) => void) => ipcListeners.set(channel, fn),
          send: (channel: string, payload: any) => sent.push([channel, payload]),
        },
      };
    },
    window: win,
    document: doc,
    Element: MockElement,
    HTMLInputElement: MockInputElement,
    HTMLTextAreaElement: MockTextAreaElement,
    HTMLSelectElement: MockSelectElement,
    WeakMap,
    Date,
    Math,
    Number,
    Boolean,
    String,
    Array,
    decodeURIComponent,
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
  });

  // 1) 演示模式按键透传
  ipcListeners.get('d06:configure-canvas')!({}, { handMode: false, presentMode: true });
  const fireKeydown = (overrides: Record<string, any>) => {
    let prevented = false;
    const ev = { isTrusted: true, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, target: body, preventDefault: () => { prevented = true; }, ...overrides };
    for (const fn of winListeners.get('keydown') || []) fn(ev);
    return prevented;
  };
  assert.equal(fireKeydown({ code: 'ArrowRight' }), true);
  assert.equal(fireKeydown({ code: 'ArrowLeft' }), true);
  assert.equal(fireKeydown({ code: 'Space' }), true);
  assert.equal(fireKeydown({ code: 'Space', shiftKey: true }), true);
  // 焦点在输入框时不拦截不透传
  const inputEl = new MockInputElement();
  assert.equal(fireKeydown({ code: 'Space', target: inputEl }), false);

  const presentKeys = JSON.parse(JSON.stringify(sent.filter(([ch]) => ch === 'd05:present-key').map(([, p]) => p)));
  assert.deepEqual(presentKeys, [
    { key: 'ArrowRight', code: 'ArrowRight', shiftKey: false, direction: 'next' },
    { key: 'ArrowLeft', code: 'ArrowLeft', shiftKey: false, direction: 'prev' },
    { key: 'Space', code: 'Space', shiftKey: false, direction: 'next' },
    { key: 'Space', code: 'Space', shiftKey: true, direction: 'prev' },
  ]);

  // 2) 录制点击反馈：发送 d09:preview-event 并注入涟漪与浮标
  ipcListeners.get('d06:configure-canvas')!({}, { handMode: false, presentMode: false });
  ipcListeners.get('d09:configure')!({}, { enabled: true, paused: false });
  const btn = new MockElement('button');
  btn.innerText = '查看订单';
  for (const fn of winListeners.get('click') || []) {
    fn({ isTrusted: true, target: btn, clientX: 160, clientY: 98, preventDefault() {}, stopPropagation() {} });
  }
  const recEvent = sent.find(([ch]) => ch === 'd09:preview-event')?.[1];
  assert.equal(recEvent?.type, 'click');
  assert.equal(recEvent?.locator?.name, '查看订单');
  const badge = doc.getElementById('__stonemark_rec_badge');
  assert.equal(badge?.textContent, '+1 点击「查看订单」');
  assert.ok(body.children.length >= 2, '应注入涟漪元素与右下角浮标');
});
