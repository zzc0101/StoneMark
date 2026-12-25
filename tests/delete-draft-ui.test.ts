import assert from 'node:assert/strict';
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
  required = false;
  selected = false;
  hidden = false;
  open = false;
  draggable = false;
  rows = 0;
  width = 0;
  height = 0;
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

  get className() {
    return this._className;
  }
  set className(value: string) {
    this._className = String(value || '');
    this.classList.sync(this._className);
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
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
    const ok = this.dispatchEvent({ type: 'click' });
    if (ok && this.tagName === 'LABEL') {
      const box = this.querySelector('input[type="checkbox"]');
      if (box && !box.disabled) box.click();
    }
  }

  focus() {
    if (this.ownerDoc) this.ownerDoc.activeElement = this;
  }

  select() {}
  setPointerCapture() {}

  showModal() {
    this.open = true;
    this.attrs.set('open', '');
  }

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
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      clearRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      drawImage: () => {},
    };
  }

  toDataURL() {
    return 'data:image/png;base64,FAKE';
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

function installDomEnv(initialHash = '#/workbench') {
  const docListeners = new Map<string, Array<(event: any) => void>>();
  const winListeners = new Map<string, Array<(event: any) => void>>();
  const doc: any = {};
  const body = new FakeElement('body', doc);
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
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag, doc),
    createTextNode: (text: string) => new FakeText(text),
    createDocumentFragment: () => new FakeElement('fragment', doc),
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

  return { win, doc, body, uiShell, root, locationObj, historyCalls, dispatchedEvents };
}

function makeIssue(reviewId: string, status: string, expected: string, extra: Record<string, any> = {}) {
  const now = '2026-12-09T10:00:00.000Z';
  return {
    reviewId,
    status,
    batchId: status === 'draft' ? null : 'batch-1',
    reviewRevisionId: status === 'readyForReview' ? 'R2' : undefined,
    updatedAt: now,
    draft: {
      reviewId,
      version: 1,
      createdAt: now,
      fields: {
        expected,
        actual: '原样式有偏差',
        severity: 'normal',
        reproduction: '',
      },
      evidence: {
        evidenceId: `ev-${reviewId}`,
        path: 'orders/list.html',
        revisionId: 'R1',
        scenarioId: null,
        viewport: { width: 1440, height: 900 },
      },
      attachments: [],
    },
    ...extra,
  };
}

function attachSharedMocks(env: ReturnType<typeof installDomEnv>, initialItems: any[]) {
  let store = [...initialItems];
  const deleteCalls: Array<{ reviewIds: string[] }> = [];
  let legacyRefreshes = 0;
  const canvasOps: string[] = [];

  const index = {
    project: { name: '订单中心', entryPageId: 'page-1' },
    pages: [
      { pageId: 'page-1', name: '订单列表', path: 'orders/list.html', status: 'present' },
    ],
  };

  env.win.stonemarkDesktop = {
    platform: 'win32',
    setProductSurface: async () => true,
    verifyCanvasState: async () => ({ viewVisible: true, viewRect: { x: 0, y: 0, width: 1000, height: 600 } }),
    beginReview: async (mode: string) => ({
      editorId: 'editor-1',
      mode,
      image: { dataUrl: 'data:image/png;base64,CLEAN', width: 1000, height: 600 },
      candidates: [{ id: 'btn-1', kind: 'element', label: '提交按钮', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }],
    }),
    endReview: async () => true,
    listFeedbackIssues: async () => ({ items: store.map((item) => ({ ...item })), nextOffset: null }),
    getFeedbackEvidence: async () => 'data:image/png;base64,EVIDENCE',
    getReviewVerification: async (reviewId: string) => {
      const found = store.find((item) => item.reviewId === reviewId);
      if (!found) throw new Error('not found');
      return {
        workspaceId: 'ws-1',
        item: found,
        sourceDraft: found.draft,
        status: found.status,
        batchId: found.batchId,
        reviewRevisionId: found.reviewRevisionId,
        targetRevisionId: 'R1',
        history: [],
      };
    },
    deleteReviewDrafts: async (input: { reviewIds: string[] }) => {
      deleteCalls.push({ reviewIds: [...input.reviewIds] });
      const deletedIds: string[] = [];
      const skippedIds: string[] = [];
      for (const id of input.reviewIds) {
        const found = store.find((item) => item.reviewId === id);
        if (found && found.status === 'draft') {
          deletedIds.push(id);
          store = store.filter((item) => item.reviewId !== id);
        } else {
          skippedIds.push(id);
        }
      }
      return { deletedIds, skippedIds };
    },
    createFeedbackBatch: async () => ({ batchId: 'batch-new' }),
  };

  env.win.stonemarkViewBridge = {
    snapshot: () => ({
      workspaceId: 'ws-1',
      context: { kind: 'workspace', workspaceId: 'ws-1' },
      index,
      preview: { workspaceId: 'ws-1', revisionId: 'R1', pageId: 'page-1', pagePath: 'orders/list.html', scenarioId: null },
      history: { revisions: [{ revisionId: 'R1' }], events: [] },
    }),
    subscribe: () => () => {},
    bindCanvas: async (slot: unknown) => { canvasOps.push(slot ? 'bindCanvas:slot' : 'bindCanvas:null'); },
    flushCanvasBounds: async () => {},
  };

  env.win.stonemarkReviewCanvas = {
    suspend: async () => { canvasOps.push('suspend'); },
    restore: async () => { canvasOps.push('restore'); },
  };

  env.win.stonemarkReview = {
    refresh: async () => { legacyRefreshes += 1; },
  };

  return {
    getStore: () => store,
    deleteCalls,
    getLegacyRefreshes: () => legacyRefreshes,
    canvasOps,
  };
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

test('confirmDeleteDrafts: 单条/批量文案、原生 dialog、Esc 关闭并恢复焦点与画布', async () => {
  const env = installDomEnv();
  const mock = attachSharedMocks(env, []);
  const { confirmDeleteDrafts } = await import('../src/desktop/ui/components.js' as string);

  const trigger = env.doc.createElement('button');
  trigger.textContent = '触发按钮';
  env.root.append(trigger);
  trigger.focus();

  // Single draft dialog + Esc cancel
  const singlePromise = confirmDeleteDrafts({ count: 1, trigger });
  await tick();
  const dialog = env.doc.querySelector('dialog[data-confirm-dialog]')!;
  assert.ok(dialog, '应使用原生 <dialog>');
  assert.equal(dialog.open, true, '应通过 showModal 打开');
  assert.equal(dialog.querySelector('h2')?.textContent, '删除这条标注？');
  assert.equal(
    dialog.querySelector('.c-confirm-body')?.textContent,
    '将移除这条草稿及其截图记录，不会影响项目源文件。删除后无法恢复。',
  );
  const cancelBtn = dialog.querySelector('[data-confirm-cancel]')!;
  const okBtn = dialog.querySelector('[data-confirm-ok]')!;
  assert.equal(cancelBtn.textContent, '取消');
  assert.equal(okBtn.textContent, '删除');
  assert.equal(okBtn.classList.contains('c-danger'), true, '确认按钮必须使用危险样式');
  assert.equal(okBtn.classList.contains('c-primary'), false, '确认按钮不能使用主按钮样式');
  assert.equal(env.doc.activeElement, cancelBtn, '打开后应聚焦第一个操作控件');

  dialog.dispatchEvent({ type: 'cancel', bubbles: false });
  assert.equal(await singlePromise, false, 'Esc 应取消并返回 false');
  assert.equal(env.doc.querySelector('dialog[data-confirm-dialog]'), null, '关闭后应移除 dialog');
  assert.equal(env.doc.activeElement, trigger, '关闭后应恢复焦点至触发元素');
  assert.deepEqual(mock.canvasOps, ['suspend', 'restore']);

  // Batch mixed dialog + confirm
  const batchPromise = confirmDeleteDrafts({ count: 2, skippedCount: 3, batch: true, trigger });
  await tick();
  const batchDialog = env.doc.querySelector('dialog[data-confirm-dialog]')!;
  assert.equal(batchDialog.querySelector('h2')?.textContent, '删除选中的 2 条草稿？');
  assert.equal(
    batchDialog.querySelector('.c-confirm-body')?.textContent,
    '另有 3 条已提交问题将保留；将移除所选草稿记录，不会影响项目源文件。删除后无法恢复。',
  );
  batchDialog.querySelector('[data-confirm-ok]')!.click();
  assert.equal(await batchPromise, true, '点击删除应返回 true');
});

test('annotate 视图：仅 draft 行显示删除按钮，取消不删，确认后刷新清单并提示', async () => {
  const env = installDomEnv('#/workbench/annotate');
  const mock = attachSharedMocks(env, [
    makeIssue('draft-1', 'draft', '草稿问题一'),
    makeIssue('ret-1', 'returned', '已退回问题一'),
  ]);
  const { mountAnnotate } = await import('../src/desktop/views/annotate.js' as string);
  const { ctx, teardown } = makeCtx();

  await mountAnnotate(env.root, {}, ctx);
  await tick();

  assert.equal(env.root.querySelectorAll('.c-primary').length, 1, '标注页保持唯一主按钮');
  const delDraft = env.root.querySelector('[data-delete-draft="draft-1"]');
  const delRet = env.root.querySelector('[data-delete-draft="ret-1"]');
  assert.ok(delDraft, 'draft 行应渲染删除按钮');
  assert.equal(delDraft.getAttribute('aria-label'), '删除草稿');
  assert.equal(delDraft.getAttribute('data-tooltip'), '删除草稿');
  assert.equal(delDraft.getAttribute('title'), null);
  assert.equal(delRet, null, 'returned 行禁止渲染删除按钮');

  // Cancel confirmation -> no IPC call
  delDraft.click();
  await tick();
  const cancelDialog = env.doc.querySelector('dialog[data-confirm-dialog]')!;
  assert.ok(cancelDialog);
  cancelDialog.querySelector('[data-confirm-cancel]')!.click();
  await tick();
  assert.equal(mock.deleteCalls.length, 0, '取消确认不应调用 deleteReviewDrafts');
  assert.equal(env.root.querySelectorAll('.c-annotate-issue').length, 2);

  // Confirm deletion -> calls IPC, refreshes queue & count, dispatches event, shows toast
  env.root.querySelector('[data-delete-draft="draft-1"]')!.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
  await tick(12);

  assert.deepEqual(mock.deleteCalls, [{ reviewIds: ['draft-1'] }]);
  assert.equal(env.root.querySelectorAll('.c-annotate-issue').length, 1, '已删除草稿应从本次问题清单移除');
  assert.equal(env.root.querySelector('[data-delete-draft="draft-1"]'), null);
  assert.ok(env.root.querySelector('.c-annotate-ai-button')!.textContent.includes('（1）'), '交给 AI 数量应同步更新');
  assert.ok(env.dispatchedEvents.includes('stonemark:issues-updated'));
  assert.equal(mock.getLegacyRefreshes(), 1);
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已删除 1 条草稿');

  teardown();
  await tick();
});

test('workbench 视图：仅 draft 行显示删除按钮，不误触复选框，确认后同步清空已选与计数', async () => {
  const env = installDomEnv('#/workbench');
  const mock = attachSharedMocks(env, [
    makeIssue('draft-1', 'draft', '草稿按钮样式'),
    makeIssue('ret-1', 'returned', '已退回文案'),
  ]);
  const { mountWorkbench } = await import('../src/desktop/views/workbench.js' as string);
  const { ctx, teardown } = makeCtx();

  mountWorkbench(env.root, {}, ctx);
  await tick();

  assert.ok(env.root.querySelector('[data-delete-draft="draft-1"]'), 'draft 行应显示删除按钮');
  assert.equal(env.root.querySelector('[data-delete-draft="ret-1"]'), null, 'returned 行不显示删除按钮');

  // Check draft-1 first
  const draftRow = env.root.querySelector('.c-issue-row[data-review-id="draft-1"]')!;
  const draftCheckbox = draftRow.querySelector('input[type="checkbox"]')!;
  draftCheckbox.click();
  await tick();
  assert.equal(draftCheckbox.checked, true);
  assert.ok(env.root.querySelector('.c-wb-ai-button')!.textContent.includes('（1）'));

  // Click delete button -> must NOT toggle checkbox; cancel -> selection stays 1
  env.root.querySelector('[data-delete-draft="draft-1"]')!.click();
  await tick();
  assert.equal(draftCheckbox.checked, true, '点击删除按钮不应切换复选框');
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-cancel]')!.click();
  await tick();
  assert.equal(mock.deleteCalls.length, 0);
  assert.ok(env.root.querySelector('.c-wb-ai-button')!.textContent.includes('（1）'));

  // Confirm delete -> removes from chosen, refreshes list & AI button count
  env.root.querySelector('[data-delete-draft="draft-1"]')!.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
  await tick(12);

  assert.deepEqual(mock.deleteCalls, [{ reviewIds: ['draft-1'] }]);
  assert.equal(env.root.querySelectorAll('.c-issue-row').length, 1);
  assert.ok(env.root.querySelector('.c-wb-ai-button')!.textContent.includes('（0）'), '删除已选草稿后交给 AI 数量应归零');
  assert.equal(env.root.querySelector('.c-wb-ai-button')!.disabled, true);
  assert.equal(env.root.querySelector('.c-wb-selection-note')?.textContent, '尚未选择问题');
  assert.ok(env.dispatchedEvents.includes('stonemark:issues-updated'));
  assert.equal(mock.getLegacyRefreshes(), 1);
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已删除 1 条草稿');

  teardown();
  await tick();
});

test('board 视图：卡片不增按钮，批量栏混合选择仅删草稿并报告保留数，快捷抽屉仅 draft 可删', async () => {
  const env = installDomEnv('#/board');
  const mock = attachSharedMocks(env, [
    makeIssue('draft-1', 'draft', '草稿一'),
    makeIssue('draft-2', 'draft', '草稿二'),
    makeIssue('draft-3', 'draft', '草稿三'),
    makeIssue('ret-1', 'returned', '退回问题'),
    makeIssue('ready-1', 'readyForReview', '待验收问题'),
    makeIssue('proc-1', 'processing', 'AI 处理中问题'),
    makeIssue('pass-1', 'passed', '已通过问题'),
  ]);
  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();

  await mountBoard(env.root, {}, ctx);
  await tick();

  // Verify NO delete buttons on .c-icard (only readyForReview cards may show hover compare button)
  for (const card of env.root.querySelectorAll('.c-icard')) {
    const isReady = card.getAttribute('data-review-id') === 'ready-1';
    const buttons = card.querySelectorAll('button');
    assert.equal(card.querySelector('[data-delete-draft]'), null, '看板卡片不得新增删除按钮');
    if (isReady) {
      assert.equal(buttons.length, 2, '待验收卡片仅包含标题与悬停对比验收微按钮');
      assert.ok(card.querySelector('[data-card-compare="ready-1"]'), '待验收卡片应露出对比验收微按钮');
    } else {
      assert.equal(buttons.length, 1, '非待验收卡片仅保留标题按钮');
    }
  }
  assert.equal(env.root.querySelectorAll('.c-primary').length, 1, '看板保持唯一主按钮');

  // 1) Quick drawer for non-draft (ready-1, ret-1, proc-1, pass-1) -> NO delete button
  for (const nonDraftId of ['ret-1', 'ready-1', 'proc-1', 'pass-1']) {
    env.root.querySelector(`.c-icard[data-review-id="${nonDraftId}"] .c-t`)!.click();
    await tick();
    const qd = env.doc.querySelector('dialog.c-qd')!;
    assert.ok(qd, `应打开 ${nonDraftId} 的快捷抽屉`);
    assert.equal(qd.querySelector('[data-drawer-delete-draft]'), null, `${nonDraftId} 抽屉不应显示删除草稿按钮`);
    qd.querySelector('.c-qd-f .c-ghost')!.click();
    await tick();
  }

  // 2) Quick drawer for draft-3 -> cancel then confirm
  env.root.querySelector('.c-icard[data-review-id="draft-3"] .c-t')!.click();
  await tick();
  const draftDrawer = env.doc.querySelector('dialog.c-qd')!;
  const drawerDelBtn = draftDrawer.querySelector('[data-drawer-delete-draft="draft-3"]')!;
  assert.ok(drawerDelBtn, 'draft 抽屉左侧应显示删除草稿按钮');
  assert.equal(drawerDelBtn.textContent, '删除草稿');

  // Cancel in drawer confirm -> drawer stays open
  drawerDelBtn.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-cancel]')!.click();
  await tick();
  assert.equal(mock.deleteCalls.length, 0);
  assert.ok(env.doc.querySelector('dialog.c-qd'), '取消删除后抽屉应保持打开');

  // Confirm in drawer -> deletes draft-3, closes drawer, reloads board, shows toast
  env.doc.querySelector('[data-drawer-delete-draft="draft-3"]')!.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
  await tick(12);

  assert.deepEqual(mock.deleteCalls, [{ reviewIds: ['draft-3'] }]);
  assert.equal(env.doc.querySelector('dialog.c-qd'), null, '删除后应关闭抽屉');
  assert.equal(env.root.querySelector('.c-icard[data-review-id="draft-3"]'), null, '看板应移除已删草稿');
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已删除 1 条草稿');
  assert.ok(env.dispatchedEvents.includes('stonemark:issues-updated'));

  // 3) Batch mode: select only non-drafts -> 删除草稿 disabled with tooltip
  const batchToggle = env.root.querySelector('[data-board-batch-toggle]')!;
  batchToggle.click();
  await tick();
  const batchDeleteBtn = env.root.querySelector('[data-batch-delete-drafts]')!;
  assert.equal(batchDeleteBtn.disabled, true, '未选择任何草稿时批量删除应禁用');
  assert.equal(batchDeleteBtn.getAttribute('data-tooltip'), '仅待提交草稿可删除');

  env.root.querySelector('.c-icard[data-review-id="ret-1"] .c-t')!.click();
  env.root.querySelector('.c-icard[data-review-id="ready-1"] .c-t')!.click();
  await tick();
  assert.equal(batchDeleteBtn.disabled, true, '仅选中非草稿时批量删除应禁用');
  assert.equal(batchDeleteBtn.getAttribute('data-tooltip'), '仅待提交草稿可删除');

  // Add draft-1 & draft-2 -> mixed selection (2 drafts + 2 non-drafts)
  env.root.querySelector('.c-icard[data-review-id="draft-1"] .c-t')!.click();
  env.root.querySelector('.c-icard[data-review-id="draft-2"] .c-t')!.click();
  await tick();
  assert.equal(batchDeleteBtn.disabled, false);

  // Cancel batch confirm -> no IPC call
  batchDeleteBtn.click();
  await tick();
  const batchDialog1 = env.doc.querySelector('dialog[data-confirm-dialog]')!;
  assert.equal(batchDialog1.querySelector('h2')?.textContent, '删除选中的 2 条草稿？');
  assert.ok(batchDialog1.querySelector('.c-confirm-body')?.textContent.includes('另有 2 条已提交问题将保留；'));
  batchDialog1.querySelector('[data-confirm-cancel]')!.click();
  await tick();
  assert.equal(mock.deleteCalls.length, 1);

  // Confirm batch delete -> deletes ONLY draft-1 & draft-2, preserves ret-1 & ready-1
  batchDeleteBtn.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
  await tick(12);

  assert.deepEqual(mock.deleteCalls.at(-1), { reviewIds: ['draft-1', 'draft-2'] });
  assert.equal(env.root.querySelector('.c-icard[data-review-id="draft-1"]'), null);
  assert.equal(env.root.querySelector('.c-icard[data-review-id="draft-2"]'), null);
  assert.ok(env.root.querySelector('.c-icard[data-review-id="ret-1"]'), '非草稿问题应保留');
  assert.ok(env.root.querySelector('.c-icard[data-review-id="ready-1"]'), '非草稿问题应保留');
  assert.equal(batchDeleteBtn.disabled, true, '已删草稿从选择中移除后应重新禁用删除草稿按钮');
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已删除 2 条草稿，保留 2 条已提交问题');

  teardown();
  await tick();
});

test('issue 详情页：仅 draft 显示非主按钮删除草稿，取消留原页，确认后删除并跳回 /board', async () => {
  const { mountIssue } = await import('../src/desktop/views/issue.js' as string);

  // Verify non-draft statuses do NOT render delete button
  for (const status of ['returned', 'readyForReview', 'processing', 'passed', 'needsRelocation']) {
    const env = installDomEnv(`#/issues/item-${status}`);
    attachSharedMocks(env, [makeIssue(`item-${status}`, status, `状态 ${status}`)]);
    const { ctx, teardown } = makeCtx();
    await mountIssue(env.root, { id: `item-${status}` }, ctx);
    await tick();
    assert.equal(env.root.querySelector('[data-issue-delete-draft]'), null, `${status} 详情页不得渲染删除草稿按钮`);
    teardown();
  }

  // Draft issue detail: cancel then confirm
  const env = installDomEnv('#/issues/draft-9');
  const mock = attachSharedMocks(env, [makeIssue('draft-9', 'draft', '详情页草稿问题')]);
  const { ctx, teardown } = makeCtx();

  await mountIssue(env.root, { id: 'draft-9' }, ctx);
  await tick();

  const delBtn = env.root.querySelector('.c-page-head .c-actions [data-issue-delete-draft="draft-9"]')!;
  assert.ok(delBtn, '草稿详情页页头应显示删除草稿按钮');
  assert.equal(delBtn.textContent, '删除草稿');
  assert.equal(delBtn.classList.contains('c-primary'), false, '删除按钮不得为主按钮');

  // Cancel -> no IPC call, stays on issue route
  delBtn.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-cancel]')!.click();
  await tick();
  assert.equal(mock.deleteCalls.length, 0);
  assert.equal(env.locationObj.hash, '#/issues/draft-9');

  // Confirm -> calls IPC, dispatches event, refreshes legacy, shows toast, navigates to /board
  delBtn.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
  await tick(12);

  assert.deepEqual(mock.deleteCalls, [{ reviewIds: ['draft-9'] }]);
  assert.ok(env.dispatchedEvents.includes('stonemark:issues-updated'));
  assert.equal(mock.getLegacyRefreshes(), 1);
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已删除 1 条草稿');
  assert.equal(env.locationObj.hash, '#/board', '删除后应平滑返回看板页');

  teardown();
  await tick();
});

test('annotate 重新定位模式：从右侧清单删除正在重新定位的草稿时清理会话并退出到 /board', async () => {
  const env = installDomEnv('#/workbench/annotate?relocate=draft-1');
  const mock = attachSharedMocks(env, [
    makeIssue('draft-1', 'draft', '正在重新定位的草稿'),
    makeIssue('draft-2', 'draft', '另一条草稿'),
  ]);
  const { mountAnnotate } = await import('../src/desktop/views/annotate.js' as string);
  const { ctx, teardown } = makeCtx('relocate=draft-1');

  await mountAnnotate(env.root, {}, ctx);
  await tick();

  assert.equal(env.win.__stonemarkAnnotateActive, true);
  const opsBeforeDelete = mock.canvasOps.length;

  env.root.querySelector('[data-delete-draft="draft-1"]')!.click();
  await tick();
  env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
  await tick(12);

  assert.deepEqual(mock.deleteCalls, [{ reviewIds: ['draft-1'] }]);
  assert.equal(env.win.__stonemarkAnnotateActive, false, '删除正在重新定位的草稿后应退出标注活跃态');
  assert.equal(env.locationObj.hash, '#/board', '删除正在重新定位的草稿后应退出到看板而非留守失效编辑器');
  assert.ok(env.dispatchedEvents.includes('stonemark:issues-updated'));
  assert.equal(mock.getLegacyRefreshes(), 1);
  assert.equal(env.doc.querySelector('.c-toast')?.textContent, '已删除 1 条草稿');
  const postDeleteOps = mock.canvasOps.slice(opsBeforeDelete);
  const unbindIdx = postDeleteOps.indexOf('bindCanvas:null');
  const lastRestoreIdx = postDeleteOps.lastIndexOf('restore');
  assert.ok(unbindIdx >= 0 && lastRestoreIdx > unbindIdx, `应先解绑画布再恢复 suspend：${JSON.stringify(postDeleteOps)}`);

  teardown();
  await tick();
});

test('board 列表常驻复选框与表头全选自动弹出批量栏，看板退出清空选中，悬浮栏不隐身不跳动且标注摘要为更多操作', async () => {
  const { readFileSync } = await import('node:fs');
  const issuesCss = readFileSync(new URL('../src/desktop/styles/issues.css', import.meta.url), 'utf8');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-batchbar\{[^}]*position:fixed;[^}]*opacity:1;pointer-events:auto/u, '批量栏应脱离文档流固定悬浮并显式可见');
  assert.doesNotMatch(issuesCss, /\.c-ui \.c-issues \.c-lista input\[type=checkbox\]\{visibility:hidden\}/u, '列表视图复选框应常驻可见');
  assert.doesNotMatch(issuesCss, /\.c-ui \.c-issues\.c-batch \.c-icard \.c-t\{padding-right:/u, '进入批量选择不得改变卡片标题宽度引起折行跳动');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-viewseg button\{[^}]*width:auto;[^}]*padding:0 11px/u, '对比页等文字分段按钮应自适应宽度不重叠');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-board-tools \.c-viewseg button\{width:28px;padding:0/u, '仅看板纯图标分段按钮使用 28px 固定宽');
  assert.match(issuesCss, /\.c-ui \.c-issues textarea\.c-input,\.c-ui \.c-issues \.c-issue-comment-input\{[^}]*height:auto;min-height:76px;padding:9px 12px/u, '评论多行输入框不得被单行 c-input 高度压扁');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-issue-comment-actions\{[^}]*padding:0\}/u, '评论底部动作栏应取消 c-actions 左右 26px 缩进');
  assert.match(issuesCss, /\.c-ui \.c-card-details \.c-evidence-count\{[^}]*height:20px;[^}]*white-space:nowrap/u, '看板卡片截图计数应保持 20px 胶囊对齐且不折行');

  const handoffCss = readFileSync(new URL('../src/desktop/styles/handoff.css', import.meta.url), 'utf8');
  assert.match(handoffCss, /\.c-handoff-status-wrap\{display:inline-flex;align-items:center;gap:7px/u, '交接页顶部状态区应水平居中对齐');
  assert.match(handoffCss, /\.c-ui \.c-handoff-live-dot\{display:inline-block;width:7px;height:7px/u, '交接呼吸圆点应为 inline-block 正圆而非竖条');

  const annotateSrc = readFileSync(new URL('../src/desktop/views/annotate.js', import.meta.url), 'utf8');
  assert.match(annotateSrc, /h\('summary',\s*\{\s*text:\s*'更多操作'\s*\}\)/u, '标注折叠摘要应为「更多操作」');

  const env = installDomEnv('#/board');
  attachSharedMocks(env, [
    makeIssue('draft-a', 'draft', '草稿 A'),
    makeIssue('ready-b', 'readyForReview', '待验收 B'),
  ]);
  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();
  await mountBoard(env.root, {}, ctx);
  await tick();

  // 1) 看板进入批量模式并选中 -> 再次点击右上角按钮退出时应清空选中并隐藏批量栏
  const batchToggle = env.root.querySelector('[data-board-batch-toggle]')!;
  const batchbar = env.root.querySelector('.c-batchbar')!;
  assert.equal(batchbar.hidden, true, '初始批量栏隐藏');
  batchToggle.click();
  await tick();
  assert.equal(batchbar.hidden, false, '进入批量模式应立即展示底部批量栏');
  env.root.querySelector('.c-icard[data-review-id="draft-a"] .c-t')!.click();
  await tick();
  assert.equal(batchbar.querySelector('b')?.textContent, '1');
  batchToggle.click();
  await tick();
  assert.equal(batchbar.hidden, true, '退出批量模式应隐藏批量栏');
  assert.equal(batchbar.querySelector('b')?.textContent, '0', '退出批量模式应清空已选项');
  assert.equal(env.root.querySelector('.c-icard.c-selected'), null, '退出批量模式后卡片不应残留选中蓝框');

  // 2) 切到列表视图：未点批量选择按钮也可直接单选/全选并自动弹出批量栏
  env.root.querySelector('[data-board-view="list"]')!.click();
  await tick();
  const selectAll = env.root.querySelector('[data-board-select-all]')!;
  assert.ok(selectAll, '列表表头应包含全选复选框');
  const rowChecks = env.root.querySelectorAll('.c-list-check');
  assert.equal(rowChecks.length, 2, '列表每行应常驻复选框');
  rowChecks[0]!.click();
  await tick();
  assert.equal(batchbar.hidden, false, '列表勾选单行应自动弹出底部批量栏');
  assert.equal(batchbar.querySelector('b')?.textContent, '1');
  assert.equal((env.root.querySelector('[data-board-select-all]') as any).indeterminate, true, '部分选中时表头全选应为半选态');

  // 点击表头全选 -> 选中全部 2 条
  env.root.querySelector('[data-board-select-all]')!.click();
  await tick();
  assert.equal(batchbar.querySelector('b')?.textContent, '2');
  assert.equal(env.root.querySelector('[data-board-select-all]')!.checked, true);

  // 再次点击表头全选 -> 取消全选并自动收起批量栏
  env.root.querySelector('[data-board-select-all]')!.click();
  await tick();
  assert.equal(batchbar.querySelector('b')?.textContent, '0');
  assert.equal(batchbar.hidden, true, '取消所有勾选后批量栏应自动收起');

  teardown();
  await tick();
});

test('board 勾选不重建 DOM 不跳回顶部，且 AI 处理中 / 待验收 / 已通过分别提供对应批量操作', async () => {
  const env = installDomEnv('#/board');
  const readyItem = { ...makeIssue('ready-1', 'readyForReview', '待验收问题'), batchId: 'batch-r1', reviewRevisionId: 'R2' };
  const aiItem = { ...makeIssue('proc-1', 'processing', 'AI 正在处理问题'), batchId: 'batch-ai1', attemptId: 'attempt-1' };
  const passItem = { ...makeIssue('pass-1', 'passed', '已通过验收问题'), reviewRevisionId: 'R2' };
  attachSharedMocks(env, [readyItem, aiItem, passItem]);

  const decideCalls: any[] = [];
  const finishCalls: any[] = [];
  const copiedTexts: string[] = [];
  env.win.stonemarkDesktop.decideFeedbackIssue = async (...args: any[]) => { decideCalls.push(args); return {}; };
  env.win.stonemarkDesktop.finishFeedbackAttempt = async (...args: any[]) => { finishCalls.push(args); return {}; };
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text: string) => { copiedTexts.push(text); } } },
    configurable: true,
    writable: true,
  });

  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();
  try {
    await mountBoard(env.root, {}, ctx);
    await tick();

    // 1) 勾选卡片时保留原 DOM 节点引用（绝不 replaceChildren 导致页面滚回顶部）
    const batchToggle = env.root.querySelector('[data-board-batch-toggle]')!;
    const readyCardBefore = env.root.querySelector('.c-icard[data-review-id="ready-1"]')!;
    batchToggle.click();
    await tick();
    assert.equal(env.root.querySelector('.c-icard[data-review-id="ready-1"]'), readyCardBefore, '开启批量模式不得销毁重建卡片 DOM');
    readyCardBefore.querySelector('.c-t')!.click();
    await tick();
    assert.equal(env.root.querySelector('.c-icard[data-review-id="ready-1"]'), readyCardBefore, '勾选卡片不得销毁重建卡片 DOM');
    assert.equal(readyCardBefore.classList.contains('c-selected'), true);

    // 2) 待验收：显示对比验收与批量退回，执行批量退回
    assert.equal(env.root.querySelector('[data-batch-compare]')!.hidden, false, '选中待验收时应显示对比验收按钮');
    assert.equal(env.root.querySelector('[data-batch-return-anchor]')!.hidden, false, '选中待验收时应显示批量退回按钮');
    env.root.querySelector('[data-batch-return]')!.click();
    await tick();
    env.root.querySelector('[data-batch-return-phrase="间距偏差"]')!.click();
    env.root.querySelector('[data-batch-return-confirm]')!.click();
    await tick(10);
    assert.equal(decideCalls.length, 1);
    assert.deepEqual(decideCalls[0], ['ready-1', 'R2', 'return', '间距偏差', 'batch-r1']);

    // 3) AI 处理中：显示「查看 AI 交接」与「结束尝试」
    const aiCard = env.root.querySelector('.c-icard[data-review-id="proc-1"]')!;
    aiCard.querySelector('.c-t')!.click();
    await tick();
    assert.equal(env.root.querySelector('[data-batch-view-handoff]')!.hidden, false, '选中 AI 处理中时应显示查看 AI 交接');
    assert.equal(env.root.querySelector('[data-batch-finish-attempt]')!.hidden, false, '选中进行中尝试时应显示结束尝试');
    env.root.querySelector('[data-batch-finish-attempt]')!.click();
    await tick(10);
    assert.deepEqual(finishCalls, [['batch-ai1', 'attempt-1']]);

    // 4) 已通过：显示「前往交付」与「复制摘要」
    env.root.querySelector('[data-batch-cancel]')!.click();
    await tick();
    batchToggle.click();
    await tick();
    env.root.querySelector('.c-icard[data-review-id="pass-1"] .c-t')!.click();
    await tick();
    assert.equal(env.root.querySelector('[data-batch-delivery]')!.hidden, false, '选中已通过时应显示前往交付');
    assert.equal(env.root.querySelector('[data-batch-copy-summary]')!.hidden, false, '选中问题时应显示复制摘要');
    env.root.querySelector('[data-batch-copy-summary]')!.click();
    await tick();
    assert.equal(copiedTexts.length, 1);
    assert.match(copiedTexts[0]!, /已通过验收问题/u);

    // 5) 列表视图勾选也不重建行 DOM
    env.root.querySelector('[data-board-view="list"]')!.click();
    await tick();
    const rowBefore = env.root.querySelector('tbody tr[data-review-id="pass-1"]')!;
    rowBefore.querySelector('.c-list-check')!.click();
    await tick();
    assert.equal(env.root.querySelector('tbody tr[data-review-id="pass-1"]'), rowBefore, '列表勾选不得销毁重建行 DOM');
  } finally {
    teardown();
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    } else {
      delete (globalThis as any).navigator;
    }
    await tick();
  }
});
