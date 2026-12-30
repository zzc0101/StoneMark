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
    const parts = selector.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu) || [];
    if (!parts.length) return false;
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

  // 3) 直接通过卡片常驻勾选框勾选：无右上角批量开关；仅选非草稿时隐藏删除草稿，混选草稿后显示且仅删草稿
  assert.equal(env.root.querySelector('[data-board-batch-toggle]'), null, '看板右上角不应再显示批量选择开关按钮');
  const batchDeleteBtn = env.root.querySelector('[data-batch-delete-drafts]')!;
  assert.equal(batchDeleteBtn.hidden, true, '未选择任何草稿时批量删除应隐藏');
  assert.equal(batchDeleteBtn.disabled, true, '未选择任何草稿时批量删除应禁用');
  assert.equal(batchDeleteBtn.getAttribute('data-tooltip'), '仅待提交草稿可删除');

  env.root.querySelector('.c-icard[data-review-id="ret-1"] .c-pick')!.click();
  env.root.querySelector('.c-icard[data-review-id="ready-1"] .c-pick')!.click();
  await tick();
  assert.equal(batchDeleteBtn.hidden, true, '仅选中非草稿时批量删除应隐藏');
  assert.equal(batchDeleteBtn.disabled, true, '仅选中非草稿时批量删除应禁用');
  assert.equal(batchDeleteBtn.getAttribute('data-tooltip'), '仅待提交草稿可删除');

  // Add draft-1 & draft-2 -> mixed selection (2 drafts + 2 non-drafts)
  env.root.querySelector('.c-icard[data-review-id="draft-1"] .c-pick')!.click();
  env.root.querySelector('.c-icard[data-review-id="draft-2"] .c-pick')!.click();
  await tick();
  assert.equal(batchDeleteBtn.hidden, false, '选中包含草稿时应显示批量删除按钮');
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
  assert.equal(batchDeleteBtn.hidden, true, '已删草稿从选择中移除后应重新隐藏删除草稿按钮');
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

test('board 常驻勾选框、无批量开关、列表全选自动弹出批量栏，清空选择收起，空列外框一致且悬浮栏不隐身不跳动', async () => {
  const { readFileSync } = await import('node:fs');
  const issuesCss = readFileSync(new URL('../src/desktop/styles/issues.css', import.meta.url), 'utf8');
  const appCss = readFileSync(new URL('../src/desktop/styles/app.css', import.meta.url), 'utf8');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-batchbar\{[^}]*position:fixed;[^}]*opacity:1;pointer-events:auto/u, '批量栏应脱离文档流固定悬浮并显式可见');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-batchbar \[hidden\]\{display:none!important\}/u, '批量栏内部隐藏控件应显式 display:none 避免被 inline-flex 覆盖');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-icard \.c-pick\{display:block;position:absolute;/u, '看板卡片勾选框应常驻可见');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-col-h \.c-col-check\{/u, '看板列头应包含按列全选勾选框样式');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-board-slot-empty\{[^}]*border:0;border-radius:0;background:transparent;/u, '浅色模式空列应去掉多余内边框与底色');
  assert.match(issuesCss, /\.c-ui\[data-theme="dark"\] \.c-issues \.c-board-slot-empty\{[^}]*border:0;border-radius:0;background:transparent;/u, '深色模式空列应去掉多余内边框与底色');
  assert.doesNotMatch(issuesCss, /\.c-batch(?:\b|[.:])/u, 'issues.css 不应残留旧 .c-batch 模式选择器');
  assert.doesNotMatch(appCss, /\.c-batch(?:\b|[.:])/u, 'app.css 不应残留旧 .c-batch 模式选择器');
  assert.doesNotMatch(issuesCss, /\.c-ui \.c-issues \.c-lista input\[type=checkbox\]\{visibility:hidden\}/u, '列表视图复选框应常驻可见');
  assert.doesNotMatch(issuesCss, /\.c-ui \.c-issues\.c-batch \.c-icard \.c-t\{padding-right:/u, '卡片标题不得因切换模式动态改宽引起折行跳动');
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

  // 1) 右上角批量开关已移除；直接勾选卡片 .c-pick 自动弹出底部栏，点击标题始终打开抽屉，点击「清空选择」清空并收起
  assert.equal(env.root.querySelector('[data-board-batch-toggle]'), null, '右上角批量选择开关按钮应彻底移除');
  const batchbar = env.root.querySelector('.c-batchbar')!;
  const clearBtn = env.root.querySelector('[data-batch-cancel]')!;
  assert.equal(clearBtn.getAttribute('aria-label'), '清空选择');
  assert.equal(clearBtn.getAttribute('data-tooltip'), '清空选择');
  assert.equal(batchbar.hidden, true, '初始未勾选时批量栏应隐藏');

  env.root.querySelector('.c-icard[data-review-id="draft-a"] .c-pick')!.click();
  await tick();
  assert.equal(batchbar.hidden, false, '勾选卡片后应立即展示底部批量栏');
  assert.equal(batchbar.querySelector('b')?.textContent, '1');
  assert.equal(env.root.querySelector('.c-icard[data-review-id="draft-a"]')?.classList.contains('c-selected'), true);

  // 点击卡片标题始终直接打开详情抽屉，不再拦截为选中切换
  env.root.querySelector('.c-icard[data-review-id="draft-a"] .c-t')!.click();
  await tick();
  const openedDrawer = env.doc.querySelector('dialog.c-qd');
  assert.ok(openedDrawer, '已选中状态下点击卡片标题仍应直接打开快捷抽屉');
  assert.equal(batchbar.querySelector('b')?.textContent, '1', '打开抽屉不应改变勾选状态');
  openedDrawer!.querySelector('.c-qd-f .c-ghost')!.click();
  await tick();

  clearBtn.click();
  await tick();
  assert.equal(batchbar.hidden, true, '点击清空选择应隐藏批量栏');
  assert.equal(batchbar.querySelector('b')?.textContent, '0', '点击清空选择应清空已选项');
  assert.equal(env.root.querySelector('.c-icard.c-selected'), null, '清空选择后卡片不应残留选中蓝框');

  // 2) 切到列表视图：可直接单选/全选并自动弹出批量栏，点击列表行标题也始终打开抽屉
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

  env.root.querySelector('tbody tr .c-link')!.click();
  await tick();
  const listDrawer = env.doc.querySelector('dialog.c-qd');
  assert.ok(listDrawer, '列表视图已选中时点击行标题仍应直接打开快捷抽屉');
  listDrawer!.querySelector('.c-qd-f .c-ghost')!.click();
  await tick();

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

test('board 勾选不重建 DOM 不跳回顶部，且 AI 处理中 / 待验收 / 已通过分别按列动态呈现对应批量操作', async () => {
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

    const batchbar = env.root.querySelector('.c-batchbar')!;
    const hostSelectWrap = batchbar.querySelector('.c-host-select')!;
    const findBatchBtnByText = (text: string) => batchbar.querySelectorAll('button').find((btn) => btn.textContent.trim() === text)!;
    const handoffBtn = findBatchBtnByText('一起交给 AI');
    const passBtn = findBatchBtnByText('批量通过');
    const deleteDraftsBtn = env.root.querySelector('[data-batch-delete-drafts]')!;
    const compareBtn = env.root.querySelector('[data-batch-compare]')!;
    const returnAnchor = env.root.querySelector('[data-batch-return-anchor]')!;
    const viewHandoffBtn = env.root.querySelector('[data-batch-view-handoff]')!;
    const finishAttemptBtn = env.root.querySelector('[data-batch-finish-attempt]')!;
    const deliveryBtn = env.root.querySelector('[data-batch-delivery]')!;
    const archivePassedBtn = env.root.querySelector('[data-batch-archive-passed]')!;
    const copySummaryBtn = env.root.querySelector('[data-batch-copy-summary]')!;

    // 1) 直接勾选卡片时保留原 DOM 节点引用（绝不 replaceChildren 导致页面滚回顶部）
    const readyCardBefore = env.root.querySelector('.c-icard[data-review-id="ready-1"]')!;
    readyCardBefore.querySelector('.c-pick')!.click();
    await tick();
    assert.equal(env.root.querySelector('.c-icard[data-review-id="ready-1"]'), readyCardBefore, '勾选卡片不得销毁重建卡片 DOM');
    assert.equal(readyCardBefore.classList.contains('c-selected'), true);

    // 2) 待验收：仅显示批量通过 / 对比验收 / 批量退回 / 复制摘要，其他列控件均隐藏
    assert.equal(passBtn.hidden, false, '选中待验收时应显示批量通过按钮');
    assert.equal(compareBtn.hidden, false, '选中待验收时应显示对比验收按钮');
    assert.equal(returnAnchor.hidden, false, '选中待验收时应显示批量退回按钮');
    assert.equal(copySummaryBtn.hidden, false, '选中问题时应显示复制摘要');
    assert.equal(hostSelectWrap.hidden, true, '仅选中待验收时应隐藏 AI 宿主选择器');
    assert.equal(handoffBtn.hidden, true, '仅选中待验收时应隐藏一起交给 AI');
    assert.equal(deleteDraftsBtn.hidden, true, '仅选中待验收时应隐藏删除草稿');
    assert.equal(viewHandoffBtn.hidden, true, '仅选中待验收时应隐藏查看 AI 交接');
    assert.equal(finishAttemptBtn.hidden, true, '仅选中待验收时应隐藏结束尝试');
    assert.equal(deliveryBtn.hidden, true, '仅选中待验收时应隐藏前往交付');
    assert.equal(archivePassedBtn.hidden, true, '仅选中待验收时应隐藏移出列表');

    env.root.querySelector('[data-batch-return]')!.click();
    await tick();
    env.root.querySelector('[data-batch-return-phrase="间距偏差"]')!.click();
    env.root.querySelector('[data-batch-return-confirm]')!.click();
    await tick(10);
    assert.equal(decideCalls.length, 1);
    assert.deepEqual(decideCalls[0], ['ready-1', 'R2', 'return', '间距偏差', 'batch-r1']);

    // 3) AI 处理中：仅显示「查看 AI 交接」「结束尝试」「复制摘要」，隐藏其他列控件
    const aiCard = env.root.querySelector('.c-icard[data-review-id="proc-1"]')!;
    aiCard.querySelector('.c-pick')!.click();
    await tick();
    assert.equal(viewHandoffBtn.hidden, false, '选中 AI 处理中时应显示查看 AI 交接');
    assert.equal(finishAttemptBtn.hidden, false, '选中进行中尝试时应显示结束尝试');
    assert.equal(passBtn.hidden, true, '仅选中 AI 处理中时应隐藏批量通过');
    assert.equal(compareBtn.hidden, true, '仅选中 AI 处理中时应隐藏对比验收');
    assert.equal(returnAnchor.hidden, true, '仅选中 AI 处理中时应隐藏批量退回');
    assert.equal(hostSelectWrap.hidden, true, '仅选中 AI 处理中时应隐藏宿主选择');
    assert.equal(handoffBtn.hidden, true, '仅选中 AI 处理中时应隐藏一起交给 AI');
    assert.equal(deleteDraftsBtn.hidden, true, '仅选中 AI 处理中时应隐藏删除草稿');
    assert.equal(deliveryBtn.hidden, true, '仅选中 AI 处理中时应隐藏前往交付');
    assert.equal(archivePassedBtn.hidden, true, '仅选中 AI 处理中时应隐藏移出列表');
    finishAttemptBtn.click();
    await tick(10);
    assert.deepEqual(finishCalls, [['batch-ai1', 'attempt-1']]);

    // 4) 已通过：纯选「已通过」列时仅显示「前往交付」「移出列表」，隐藏「复制摘要」及其他列控件；
    //    跨列混选（含非已通过问题）时恢复显示「复制摘要」，取消非已通过后再次隐藏
    env.root.querySelector('[data-batch-cancel]')!.click();
    await tick();
    assert.equal(batchbar.hidden, true, '清空选择后批量栏应自动隐藏');
    env.root.querySelector('.c-icard[data-review-id="pass-1"] .c-pick')!.click();
    await tick();
    assert.equal(deliveryBtn.hidden, false, '选中已通过时应显示前往交付');
    assert.equal(archivePassedBtn.hidden, false, '选中已通过时应显示移出列表');
    assert.equal(archivePassedBtn.disabled, false, '选中已通过时移出列表按钮应可用');
    assert.equal(copySummaryBtn.hidden, true, '纯选已通过列时不应显示复制摘要');
    assert.equal(passBtn.hidden, true, '仅选中已通过时应隐藏批量通过');
    assert.equal(viewHandoffBtn.hidden, true, '仅选中已通过时应隐藏查看 AI 交接');
    assert.equal(hostSelectWrap.hidden, true, '仅选中已通过时应隐藏宿主选择');
    assert.equal(handoffBtn.hidden, true, '仅选中已通过时应隐藏一起交给 AI');
    assert.equal(deleteDraftsBtn.hidden, true, '仅选中已通过时应隐藏删除草稿');

    // 跨列混选（已通过 + AI 处理中）：含非 passed 状态问题，应展示「复制摘要」且可正常复制
    env.root.querySelector('.c-icard[data-review-id="proc-1"] .c-pick')!.click();
    await tick();
    assert.equal(copySummaryBtn.hidden, false, '跨列混选包含非已通过问题时应显示复制摘要');
    assert.equal(deliveryBtn.hidden, false, '跨列混选包含已通过问题时应保留前往交付');
    assert.equal(archivePassedBtn.hidden, false, '跨列混选包含已通过问题时应保留移出列表');
    copySummaryBtn.click();
    await tick();
    assert.equal(copiedTexts.length, 1);
    assert.match(copiedTexts[0]!, /AI 正在处理问题/u);
    assert.match(copiedTexts[0]!, /已通过验收问题/u);

    // 取消勾选非已通过项，重新退回纯选「已通过」：复制摘要应立即重新隐藏
    env.root.querySelector('.c-icard[data-review-id="proc-1"] .c-pick')!.click();
    await tick();
    assert.equal(copySummaryBtn.hidden, true, '取消非已通过项仅剩已通过时应重新隐藏复制摘要');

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

test('board 四列按列全选勾选框状态同步、待提交列细分能力与跨列混选并集呈现，并与列表视图共享选中态', async () => {
  const env = installDomEnv('#/board');
  attachSharedMocks(env, [
    makeIssue('draft-1', 'draft', '待提交草稿 1'),
    makeIssue('ret-1', 'returned', '退回重修 1'),
    makeIssue('reloc-1', 'needsRelocation', '需重新定位 1'),
    { ...makeIssue('proc-1', 'processing', 'AI 处理中 1'), batchId: 'b-ai', attemptId: 'att-1' },
    { ...makeIssue('ready-1', 'readyForReview', '待验收 1'), batchId: 'b-r', reviewRevisionId: 'R2' },
    // 已通过列刻意为空，用于验证空列按列全选禁用与非空列启用
  ]);

  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();
  try {
    await mountBoard(env.root, {}, ctx);
    await tick();

    const batchbar = env.root.querySelector('.c-batchbar')!;
    const hostSelectWrap = batchbar.querySelector('.c-host-select')!;
    const findBatchBtnByText = (text: string) => batchbar.querySelectorAll('button').find((btn) => btn.textContent.trim() === text)!;
    const handoffBtn = findBatchBtnByText('一起交给 AI');
    const passBtn = findBatchBtnByText('批量通过');
    const deleteDraftsBtn = env.root.querySelector('[data-batch-delete-drafts]')!;
    const compareBtn = env.root.querySelector('[data-batch-compare]')!;
    const returnAnchor = env.root.querySelector('[data-batch-return-anchor]')!;
    const viewHandoffBtn = env.root.querySelector('[data-batch-view-handoff]')!;
    const deliveryBtn = env.root.querySelector('[data-batch-delivery]')!;
    const archivePassedBtn = env.root.querySelector('[data-batch-archive-passed]')!;
    const copySummaryBtn = env.root.querySelector('[data-batch-copy-summary]')!;

    const todoColCheck = env.root.querySelector('[data-board-col-select="待提交"]')!;
    const aiColCheck = env.root.querySelector('[data-board-col-select="AI 处理中"]')!;
    const readyColCheck = env.root.querySelector('[data-board-col-select="待验收"]')!;
    const doneColCheck = env.root.querySelector('[data-board-col-select="已通过"]')!;

    // 1) 非空列按列全选可用，空列禁用
    assert.equal(todoColCheck.disabled, false);
    assert.equal(aiColCheck.disabled, false);
    assert.equal(readyColCheck.disabled, false);
    assert.equal(doneColCheck.disabled, true, '空列（已通过 0 条）列头全选应禁用');

    // 2) 待提交列仅选退回项（非 draft）：列头呈半选态，显示宿主选择+一起交给 AI，但隐藏删除草稿
    const draftCardBefore = env.root.querySelector('.c-icard[data-review-id="draft-1"]')!;
    env.root.querySelector('.c-icard[data-review-id="ret-1"] .c-pick')!.click();
    await tick();
    assert.equal(todoColCheck.checked, false);
    assert.equal((todoColCheck as any).indeterminate, true, '部分选中待提交列时列头复选框应为半选态');
    assert.equal(batchbar.hidden, false);
    assert.equal(hostSelectWrap.hidden, false, '选中 returned 应显示 AI 宿主选择器');
    assert.equal(handoffBtn.hidden, false, '选中 returned 应显示一起交给 AI');
    assert.equal(deleteDraftsBtn.hidden, true, '未选 draft 时不应显示删除草稿');
    assert.equal(passBtn.hidden, true);
    assert.equal(viewHandoffBtn.hidden, true);
    assert.equal(deliveryBtn.hidden, true);

    // 3) 点击「待提交」列头全选：不重建卡片 DOM，选中该列全部 3 条，同时显示「删除草稿」
    todoColCheck.click();
    await tick();
    assert.equal(env.root.querySelector('.c-icard[data-review-id="draft-1"]'), draftCardBefore, '按列全选不得重建卡片 DOM');
    assert.equal(todoColCheck.checked, true);
    assert.equal((todoColCheck as any).indeterminate, false);
    assert.equal(batchbar.querySelector('b')?.textContent, '3');
    assert.equal(hostSelectWrap.hidden, false);
    assert.equal(handoffBtn.hidden, false);
    assert.equal(deleteDraftsBtn.hidden, false, '全选待提交列含 draft 时应显示删除草稿');

    // 4) 跨列混选：再点击「待验收」列头全选 -> 底部栏呈并集（待提交 + 待验收 + 复制摘要），未选列继续隐藏
    readyColCheck.click();
    await tick();
    assert.equal(readyColCheck.checked, true);
    assert.equal(batchbar.querySelector('b')?.textContent, '4');
    assert.equal(hostSelectWrap.hidden, false, '跨列混选应保留待提交宿主选择器');
    assert.equal(handoffBtn.hidden, false, '跨列混选应保留一起交给 AI');
    assert.equal(deleteDraftsBtn.hidden, false, '跨列混选应保留删除草稿');
    assert.equal(passBtn.hidden, false, '跨列混选应并集显示批量通过');
    assert.equal(compareBtn.hidden, false, '跨列混选应并集显示对比验收');
    assert.equal(returnAnchor.hidden, false, '跨列混选应并集显示批量退回');
    assert.equal(copySummaryBtn.hidden, false);
    assert.equal(viewHandoffBtn.hidden, true, '未选 AI 处理中列时应保持隐藏查看 AI 交接');
    assert.equal(deliveryBtn.hidden, true, '未选已通过列时应保持隐藏前往交付');

    // 5) 再次点击「待提交」列头取消该列全选 -> 仅剩待验收 1 条，待提交控件立即隐藏
    todoColCheck.click();
    await tick();
    assert.equal(todoColCheck.checked, false);
    assert.equal((todoColCheck as any).indeterminate, false);
    assert.equal(batchbar.querySelector('b')?.textContent, '1');
    assert.equal(hostSelectWrap.hidden, true, '取消待提交列后应隐藏宿主选择器');
    assert.equal(handoffBtn.hidden, true, '取消待提交列后应隐藏一起交给 AI');
    assert.equal(deleteDraftsBtn.hidden, true, '取消待提交列后应隐藏删除草稿');
    assert.equal(passBtn.hidden, false, '仍选中的待验收列操作应保留');

    // 6) 切到列表视图共享同一份 selected 集合；清空选择后切回看板全部复位
    env.root.querySelector('[data-board-view="list"]')!.click();
    await tick();
    assert.equal(batchbar.querySelector('b')?.textContent, '1', '切到列表视图应共享看板已选项');
    assert.equal((env.root.querySelector('[data-board-select-all]') as any).indeterminate, true);
    env.root.querySelector('[data-batch-cancel]')!.click();
    await tick();
    assert.equal(batchbar.hidden, true);
    env.root.querySelector('[data-board-view="board"]')!.click();
    await tick();
    assert.equal(env.root.querySelector('[data-board-col-select="待验收"]')!.checked, false);
    assert.equal(env.root.querySelector('.c-icard.c-selected'), null);
  } finally {
    teardown();
    await tick();
  }
});

test('board 列头全选框位于最右侧且与下方卡片右上角勾选框精确垂直对齐（19px 右偏移 / 15px 尺寸）', async () => {
  const { readFileSync } = await import('node:fs');
  const appCss = readFileSync(new URL('../src/desktop/styles/app.css', import.meta.url), 'utf8');
  const issuesCss = readFileSync(new URL('../src/desktop/styles/issues.css', import.meta.url), 'utf8');

  // 像素级对齐契约：.c-cards padding-right(8px) + .c-icard border-right(1px) + .c-pick right(10px) = 19px；
  // 列头 .c-col-h 右内边距同步为 19px，且 .c-col-check 与 .c-pick 尺寸同为 15px × 15px、margin:0
  assert.match(appCss, /\.c-ui \.c-cards\{[^}]*padding:8px/u, 'app.css .c-cards 应保持 8px 内边距');
  assert.match(appCss, /\.c-ui \.c-icard\{[^}]*border:1px solid var\(--line\)/u, 'app.css .c-icard 应保持 1px 边框');
  assert.match(appCss, /\.c-ui \.c-col-h\{[^}]*padding:10px 19px 10px 12px/u, 'app.css .c-col-h 右内边距应精确为 19px');
  assert.doesNotMatch(appCss, /\.c-ui \.c-col-h \.c-c\{[^}]*margin-left:auto/u, '数量徽章应紧贴列标题文字右侧，不再被推到最右');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-col-h\{padding:10px 19px 10px 12px\}/u, 'issues.css .c-col-h 右内边距应精确为 19px');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-col-h \.c-c\{flex:none;margin-left:0\}/u, '数量徽章应紧跟标题文字显示');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-col-h \.c-col-check\{[^}]*width:15px;height:15px;margin:0 0 0 auto;flex:none/u, '列头全选框应独立右推至最右侧，尺寸为 15px×15px 且右/上下 margin 为 0');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-icard \.c-pick\{display:block;position:absolute;top:12px;right:10px;width:15px;height:15px;margin:0;/u, '卡片勾选框应为 right:10px 且 15px×15px、margin:0');

  const env = installDomEnv('#/board');
  attachSharedMocks(env, [makeIssue('pass-align', 'passed', '对齐检查问题')]);
  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();
  try {
    await mountBoard(env.root, {}, ctx);
    await tick();
    const headers = env.root.querySelectorAll('.c-col header.c-col-h');
    assert.equal(headers.length, 4);
    for (const header of headers) {
      assert.equal(header.parentNode?.classList.contains('c-col'), true);
      const classes = header.children.map((el) => el.className);
      assert.deepEqual(classes, ['c-d', 'c-n', 'c-c', 'c-col-check'], '列头子元素顺序应为 [圆点, 标题, 计数, 最右侧全选框]');
      assert.equal(header.children.at(-1)?.tagName, 'INPUT');
    }
  } finally {
    teardown();
    await tick();
  }
});

test('board 已通过列支持批量移出列表：二次确认、取消无调用、全局跨项目分组调用、混选保留非已通过并展示隐藏批次 toast', async () => {
  const env = installDomEnv('#/board');
  let globalStore = [
    { ...makeIssue('pass-a1', 'passed', '项目 A 已通过 1'), workspaceId: 'ws-a', projectName: '项目 A', batchId: 'batch-a1' },
    { ...makeIssue('pass-a2', 'passed', '项目 A 已通过 2'), workspaceId: 'ws-a', projectName: '项目 A', batchId: 'batch-a1' },
    { ...makeIssue('pass-b1', 'passed', '项目 B 已通过 1'), workspaceId: 'ws-b', projectName: '项目 B', batchId: 'batch-b1' },
    { ...makeIssue('ready-a1', 'readyForReview', '项目 A 待验收'), workspaceId: 'ws-a', projectName: '项目 A', batchId: 'batch-a2' },
  ];
  const archiveCalls: Array<{ input: { reviewIds: string[] }; workspaceId?: string }> = [];
  let legacyRefreshes = 0;

  env.win.stonemarkDesktop = {
    platform: 'darwin',
    listGlobalIssues: async () => ({
      projects: [
        { workspaceId: 'ws-a', name: '项目 A', projectName: '项目 A' },
        { workspaceId: 'ws-b', name: '项目 B', projectName: '项目 B' },
      ],
      items: globalStore.map((item) => ({ ...item })),
    }),
    archivePassedIssues: async (input: { reviewIds: string[] }, workspaceId?: string) => {
      archiveCalls.push({ input: { reviewIds: [...input.reviewIds] }, workspaceId });
      const archivedIds: string[] = [];
      const skippedIds: string[] = [];
      for (const id of input.reviewIds) {
        const found = globalStore.find((item) => item.reviewId === id && item.workspaceId === workspaceId);
        if (found && found.status === 'passed') {
          archivedIds.push(id);
          globalStore = globalStore.filter((item) => item.reviewId !== id);
        } else {
          skippedIds.push(id);
        }
      }
      const hiddenBatchIds = workspaceId === 'ws-a' ? ['batch-a1'] : workspaceId === 'ws-b' ? ['batch-b1'] : [];
      return { archivedIds, skippedIds, hiddenBatchIds };
    },
    getFeedbackEvidence: async () => 'data:image/png;base64,EVIDENCE',
    getReviewVerification: async (reviewId: string) => ({
      workspaceId: 'ws-a',
      item: globalStore.find((i) => i.reviewId === reviewId) || makeIssue(reviewId, 'passed', '已通过'),
      sourceDraft: makeIssue(reviewId, 'passed', '已通过').draft,
      status: 'passed',
      batchId: 'batch-a1',
      targetRevisionId: 'R1',
      history: [],
    }),
    getAppPreferences: async () => ({ defaultAIHost: 'codex' }),
    setAppPreferences: async () => ({}),
  };
  env.win.stonemarkReview = { refresh: async () => { legacyRefreshes += 1; } };
  env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: 'ws-a', index: { project: { name: '项目 A' }, pages: [] } }) };

  const { mountBoard } = await import('../src/desktop/views/board.js' as string);
  const { ctx, teardown } = makeCtx();
  try {
    await mountBoard(env.root, {}, ctx);
    await tick(10);

    const archiveBtn = env.root.querySelector('[data-batch-archive-passed]')!;
    assert.ok(archiveBtn, '底部批量栏应包含「移出列表」按钮');
    assert.equal(archiveBtn.hidden, true, '未勾选已通过项时应隐藏');
    assert.equal(archiveBtn.getAttribute('data-tooltip'), '将已通过问题从列表移除（保留历史统计与留痕）');

    // 1) 仅选待验收项：移出列表按钮仍隐藏
    env.root.querySelector('.c-icard[data-review-id="ready-a1"] .c-pick')!.click();
    await tick();
    assert.equal(archiveBtn.hidden, true, '仅选非已通过项时移出列表应保持隐藏');

    // 2) 全选「已通过」列（跨项目 ws-a 2 条 + ws-b 1 条），此时处于混选（3 已通过 + 1 待验收）
    env.root.querySelector('[data-board-col-select="已通过"]')!.click();
    await tick();
    assert.equal(archiveBtn.hidden, false, '选中已通过项时应显示移出列表');
    assert.equal(archiveBtn.disabled, false);

    // 3) 点击移出列表 -> 弹出统一确认弹窗，检查标题和正文；点击取消不触发 IPC
    archiveBtn.click();
    await tick();
    const cancelDialog = env.doc.querySelector('dialog[data-confirm-dialog]')!;
    assert.ok(cancelDialog, '点击移出列表应弹出二次确认弹窗');
    assert.match(cancelDialog.textContent, /确认移出列表？/u);
    assert.match(cancelDialog.textContent, /另有 1 条非已通过问题将保留/u);
    assert.match(cancelDialog.textContent, /选中的 3 条已通过记录/u);
    assert.match(cancelDialog.textContent, /AI 交接/u);
    assert.match(cancelDialog.textContent, /历史统计与留痕记录仍会完整保留/u);
    cancelDialog.querySelector('[data-confirm-cancel]')!.click();
    await tick();
    assert.equal(archiveCalls.length, 0, '取消确认弹窗不得调用后端接口');

    // 4) 打开 pass-a1 的快捷抽屉后再确认移出 -> 按 workspaceId 分组调用、关闭抽屉、刷新列表、派发事件、展示组合 toast
    env.root.querySelector('.c-icard[data-review-id="pass-a1"] .c-t')!.click();
    await tick();
    assert.ok(env.doc.querySelector('dialog.c-qd'), '应已打开 pass-a1 快捷抽屉');

    archiveBtn.click();
    await tick();
    env.doc.querySelector('dialog[data-confirm-dialog] [data-confirm-ok]')!.click();
    await tick(12);

    assert.equal(archiveCalls.length, 2, '跨 2 个项目应按 workspaceId 分组调用 2 次');
    const callA = archiveCalls.find((c) => c.workspaceId === 'ws-a');
    const callB = archiveCalls.find((c) => c.workspaceId === 'ws-b');
    assert.deepEqual(callA?.input.reviewIds.sort(), ['pass-a1', 'pass-a2']);
    assert.deepEqual(callB?.input.reviewIds, ['pass-b1']);
    assert.equal(env.doc.querySelector('dialog.c-qd'), null, '已移出问题对应的快捷抽屉应自动关闭');
    assert.ok(env.dispatchedEvents.includes('stonemark:issues-updated'), '移出成功后应派发 stonemark:issues-updated');
    assert.equal(legacyRefreshes, 1, '移出成功后应刷新旧评审视图');
    assert.equal(env.root.querySelectorAll('.c-icard').length, 1, '看板中已移出的 3 条记录应消失，仅剩 1 条待验收');
    assert.equal(env.root.querySelector('.c-batchbar b')?.textContent, '1', '仅剩的待验收项应保持选中态');
    assert.equal(archiveBtn.hidden, true, '已通过项移出清空后移出列表按钮应隐藏');
    assert.equal(
      env.doc.querySelector('.c-toast .c-toast-msg')?.textContent,
      '已移出 3 条已通过记录，同步隐藏 2 个已完成下发批次，保留 1 条非已通过问题',
    );
  } finally {
    teardown();
    await tick();
  }
});
