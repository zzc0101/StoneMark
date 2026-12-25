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

function toCamel(attr: string) {
  return attr.replace(/-([a-z])/gu, (_, ch: string) => ch.toUpperCase());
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
  title = '';
  placeholder = '';
  disabled = false;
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
  listeners = new Map<string, Array<(event: any) => void>>();
  clearRectCalls = 0;
  drawImageCalls = 0;
  strokeCalls = 0;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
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

  addEventListener(type: string, listener: (event: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: any) => void) {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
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
      for (const listener of [...(cursor.listeners.get(ev.type) || [])]) {
        listener(ev);
      }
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
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      clearRect: () => { this.clearRectCalls += 1; },
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => { this.strokeCalls += 1; },
      drawImage: () => { this.drawImageCalls += 1; },
    };
  }

  toDataURL() {
    return 'data:image/png;base64,MERGED_INK_PNG';
  }

  matches(selector: string): boolean {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()));
    if (selector.startsWith('.')) {
      return selector.slice(1).split('.').every((cls) => this.classList.contains(cls));
    }
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/iu.exec(selector);
    if (attrMatch) {
      const [, attr, expected] = attrMatch;
      const actual = this.getAttribute(attr);
      if (expected === undefined) return actual !== null;
      return actual === expected;
    }
    return this.tagName === selector.toUpperCase();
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

const tick = async (times = 6) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
};

function installDomEnv() {
  const docListeners = new Map<string, Array<(event: any) => void>>();
  const winListeners = new Map<string, Array<(event: any) => void>>();
  const body = new FakeElement('body');
  const root = new FakeElement('section');
  body.append(root);

  const locationObj = {
    pathname: '/shell.html',
    search: '',
    hash: '#/workbench/annotate',
  };
  const historyCalls: string[] = [];

  const doc: any = {
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeText(text),
    createDocumentFragment: () => new FakeElement('fragment'),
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
  };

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
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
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

  return { win, doc, root, locationObj, historyCalls };
}

function createHarness(env: ReturnType<typeof installDomEnv>, options: { workspaceId?: string } = {}) {
  const workspaceId = options.workspaceId ?? `ws-${Math.random().toString(36).slice(2, 8)}`;
  const ops: string[] = [];
  const savedInputs: any[] = [];
  const savedIssues: any[] = [];
  const endedEditors: string[] = [];
  const openedPages: string[] = [];
  const toasts: string[] = [];
  let currentPageId = 'page-1';
  let captureSeq = 0;

  const index = {
    project: { name: '订单中心', entryPageId: 'page-1' },
    pages: [
      { pageId: 'page-1', name: '订单列表', path: 'orders/list.html', status: 'present' },
      { pageId: 'page-2', name: '订单详情', path: 'orders/detail.html', status: 'present' },
    ],
  };

  const makeCapture = (mode: string) => {
    captureSeq += 1;
    return {
      editorId: `editor-${captureSeq}`,
      mode,
      image: { dataUrl: `data:image/png;base64,CLEAN_${currentPageId}_${captureSeq}`, width: 1000, height: 600 },
      candidates: [
        { id: `${currentPageId}-btn-a`, kind: 'element', label: '提交按钮', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } },
        { id: `${currentPageId}-btn-b`, kind: 'element', label: '取消按钮', rect: { x: 0.4, y: 0.1, width: 0.2, height: 0.1 } },
      ],
      draft: mode === 'relocate' ? { fields: { expected: '原定位说明', actual: '', severity: 'normal', reproduction: '' }, attachments: [] } : undefined,
    };
  };

  env.win.stonemarkDesktop = {
    platform: 'win32',
    setProductSurface: async () => true,
    verifyCanvasState: async () => ({ viewVisible: true, viewRect: { x: 0, y: 0, width: 1000, height: 600 } }),
    beginReview: async (mode: string, reviewId?: string) => {
      ops.push(`beginReview:${mode}:${reviewId || ''}:${currentPageId}`);
      return makeCapture(mode);
    },
    saveReviewDraft: async (input: any) => {
      ops.push(`saveReviewDraft:${input.editorId}:continue=${Boolean(input.continueAnnotating)}`);
      savedInputs.push(input);
      const id = `review-${savedInputs.length}`;
      savedIssues.push({
        reviewId: id,
        status: 'draft',
        draft: { version: 1, fields: { ...input.fields } },
      });
      return { reviewId: id, version: 1 };
    },
    endReview: async (editorId: string) => {
      ops.push(`endReview:${editorId}`);
      endedEditors.push(editorId);
      return true;
    },
    listFeedbackIssues: async () => ({ items: [...savedIssues], nextOffset: null }),
    openPage: async (_ws: string, _rev: string, _sc: string | null, pageId: string) => {
      ops.push(`openPage:${pageId}`);
      openedPages.push(pageId);
      currentPageId = pageId;
      return true;
    },
  };

  env.win.stonemarkViewBridge = {
    snapshot: () => ({
      workspaceId,
      context: { kind: 'workspace', workspaceId },
      index,
      preview: { workspaceId, revisionId: 'R1', pageId: currentPageId, pagePath: `${currentPageId}.html`, scenarioId: null },
    }),
    bindCanvas: async (slot: unknown) => {
      ops.push(slot ? 'bindCanvas:slot' : 'bindCanvas:null');
    },
    flushCanvasBounds: async () => {},
  };

  env.win.stonemarkReviewCanvas = {
    suspend: async () => { ops.push('canvas:suspend'); },
    restore: async () => { ops.push('canvas:restore'); },
  };

  env.win.stonemarkReview = {
    refresh: async () => {},
  };

  env.win.stonemarkReviewMessage = (msg: string) => {
    toasts.push(msg);
  };

  return { workspaceId, ops, savedInputs, savedIssues, endedEditors, openedPages, toasts, getCurrentPageId: () => currentPageId };
}

async function loadMountAnnotate(): Promise<(root: unknown, params?: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<void>> {
  const modulePath: string = '../src/desktop/views/annotate.js';
  const mod = await import(modulePath);
  return mod.mountAnnotate;
}

test('连续标注：保存留在标注模式、清空表单与画笔、保留候选与更新清单，退出不闪烁且重进不残留已保存表单', async () => {
  const env = installDomEnv();
  const h = createHarness(env);
  const mountAnnotate = await loadMountAnnotate();

  const cleanups: Array<() => void> = [];
  let active = true;
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams(),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups.push(fn),
  });
  await tick();

  // Single primary button check & mode toggle presence
  assert.equal(env.root.querySelectorAll('.c-primary').length, 1, '应保持唯一主按钮');
  assert.ok(env.root.querySelector('[data-mode-browse]'), '应显示顶部 浏览 模式切换');
  assert.ok(env.root.querySelector('[data-mode-annotate]')?.classList.contains('c-on'), '标注模式应高亮');

  // 1st annotation: pick candidate A, draw brush stroke, fill form, click 保存
  const candA = env.root.querySelector('[data-candidate="page-1-btn-a"]')!;
  assert.ok(candA, '应渲染候选目标');
  candA.click();

  const brushBtn = env.root.querySelector('[data-tool="pen"]')!;
  assert.ok(brushBtn, '应渲染纯图标画笔工具按钮');
  brushBtn.click();
  const shot = env.root.querySelector('.c-annotate-shot')!;
  const brushCanvas = env.root.querySelector('.c-annotate-brush')!;
  shot.dispatchEvent({ type: 'pointerdown', clientX: 100, clientY: 100, pointerId: 1 });
  shot.dispatchEvent({ type: 'pointermove', clientX: 200, clientY: 150, pointerId: 1 });
  shot.dispatchEvent({ type: 'pointerup', clientX: 200, clientY: 150, pointerId: 1 });

  const expected1 = env.root.querySelector('[name="expected"]')!;
  expected1.value = '把提交按钮改成主色';
  expected1.dispatchEvent({ type: 'input' });
  const actual1 = env.root.querySelector('[name="actual"]')!;
  actual1.value = '目前是灰色';
  actual1.dispatchEvent({ type: 'input' });
  const severity1 = env.root.querySelector('[name="severity"]')!;
  severity1.value = 'high';
  severity1.dispatchEvent({ type: 'change' });

  env.root.querySelector('[data-save-annotate]')!.click();
  await tick(10);

  assert.equal(h.savedInputs.length, 1);
  assert.equal(h.savedInputs[0].continueAnnotating, true);
  assert.equal(h.savedInputs[0].editorId, 'editor-1');
  assert.equal(h.savedInputs[0].imageDataUrl, 'data:image/png;base64,MERGED_INK_PNG');
  assert.equal(h.endedEditors.length, 0, '保存后不应结束标注会话');
  assert.equal(env.locationObj.hash, '#/workbench/annotate', '保存后不应退出标注路由');
  assert.equal(h.toasts.at(-1), '已保存，可继续标注下一处');
  assert.equal(env.root.querySelector('[name="expected"]')!.value, '', '保存后应清空期望结果');
  assert.equal(env.root.querySelector('[name="actual"]')!.value, '', '保存后应清空实际情况');
  assert.equal(env.root.querySelector('[name="severity"]')!.value, 'normal', '保存后应重置严重程度');
  assert.equal(env.root.querySelector('[data-save-annotate]')!.disabled, true, '清空目标后保存按钮应禁用');
  assert.equal(env.root.querySelector('[data-exit-annotate]')!.textContent, '完成标注', '保存后底部应明确提示完成标注');
  assert.ok(brushCanvas.clearRectCalls >= 1, '保存后应清除画笔涂鸦');
  assert.equal(env.root.querySelectorAll('.c-annotate-issue').length, 1, '右侧清单应显示第一条问题');
  assert.ok(env.root.querySelector('[data-candidate="page-1-btn-b"]'), '刷新清单后候选列表不应被抹掉');

  // 2nd annotation on the SAME frozen capture via Ctrl+Enter (no brush stroke)
  env.root.querySelector('[data-candidate="page-1-btn-b"]')!.click();
  const expected2 = env.root.querySelector('[name="expected"]')!;
  expected2.value = '取消按钮间距过窄';
  expected2.dispatchEvent({ type: 'input' });

  env.doc.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  await tick(10);

  assert.equal(h.savedInputs.length, 2);
  assert.equal(h.savedInputs[1].editorId, 'editor-1', '连续标注应复用同一取证会话');
  assert.equal(h.savedInputs[1].continueAnnotating, true);
  assert.equal(h.savedInputs[1].imageDataUrl, undefined, '第二条未涂鸦时不应混入上一条画笔');
  assert.equal(env.root.querySelectorAll('.c-annotate-issue').length, 2, '右侧清单应更新为两条问题');
  assert.equal(env.locationObj.hash, '#/workbench/annotate');

  // Explicit exit via 浏览 button -> bindCanvas(null) MUST occur before canvas:restore (no flicker)
  const opsBeforeExit = h.ops.length;
  env.root.querySelector('[data-mode-browse]')!.click();
  await tick(8);
  active = false;
  for (const fn of cleanups) fn();
  await tick(4);

  const exitOps = h.ops.slice(opsBeforeExit);
  const unbindIdx = exitOps.indexOf('bindCanvas:null');
  const restoreIdx = exitOps.indexOf('canvas:restore');
  assert.ok(unbindIdx >= 0 && restoreIdx >= 0 && unbindIdx < restoreIdx, `退出顺序应先解绑画布再恢复 suspend：${JSON.stringify(exitOps)}`);
  assert.deepEqual(h.endedEditors, ['editor-1']);
  assert.equal(env.locationObj.hash, '#/workbench');

  // Re-enter /workbench/annotate on the same page -> saved fields must NOT leak back
  env.locationObj.hash = '#/workbench/annotate';
  active = true;
  const cleanups2: Array<() => void> = [];
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams(),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups2.push(fn),
  });
  await tick();

  assert.equal(env.root.querySelector('[name="expected"]')!.value, '', '重新进入标注页不应残留已保存的期望结果');
  assert.equal(env.root.querySelector('[name="actual"]')!.value, '', '重新进入标注页不应残留已保存的实际情况');
  assert.equal(env.root.querySelector('[name="severity"]')!.value, 'normal');

  // Verify UNSAVED text IS still retained across unmount/remount
  const unsavedInput = env.root.querySelector('[name="expected"]')!;
  unsavedInput.value = '尚未保存的草稿内容';
  unsavedInput.dispatchEvent({ type: 'input' });
  active = false;
  for (const fn of cleanups2) fn();
  await tick(4);

  active = true;
  const cleanups3: Array<() => void> = [];
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams(),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups3.push(fn),
  });
  await tick();
  assert.equal(env.root.querySelector('[name="expected"]')!.value, '尚未保存的草稿内容', '未保存草稿在意外离开后仍应保留');
  active = false;
  for (const fn of cleanups3) fn();
  await tick(4);
});

test('重新捕获画面与页签切换在编辑态下均可正常结束旧会话并重新取证', async () => {
  const env = installDomEnv();
  const h = createHarness(env);
  const mountAnnotate = await loadMountAnnotate();

  const cleanups: Array<() => void> = [];
  let active = true;
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams(),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups.push(fn),
  });
  await tick();

  // Click 重新捕获画面 while editor-1 is active
  env.root.querySelector('[data-recapture]')!.click();
  await tick(10);
  assert.deepEqual(h.endedEditors, ['editor-1'], '重新捕获画面必须先结束当前 editor');
  assert.ok(env.root.querySelector('.c-annotate-image')!.src.includes('CLEAN_page-1_2'), '应展示重新捕获的新画面');

  // Switch page to page-2 via shared page picker popover while editor-2 is active
  env.root.querySelector('[data-wb-page-trigger]')!.click();
  env.root.querySelector('[data-page-option="page-2"]')!.click();
  await tick(12);
  assert.deepEqual(h.endedEditors, ['editor-1', 'editor-2'], '切换页签应结束旧页取证');
  assert.deepEqual(h.openedPages, ['page-2'], '应调用 openPage 切换预览页');
  assert.ok(env.root.querySelector('[data-page-tab="page-2"]')!.classList.contains('c-on'));
  assert.ok(env.root.querySelector('.c-annotate-image')!.src.includes('CLEAN_page-2_3'), '切页后应自动重新取证新页面');

  // Saving on page-2 uses editor-3 cleanly
  env.root.querySelector('[data-candidate="page-2-btn-a"]')!.click();
  const expected = env.root.querySelector('[name="expected"]')!;
  expected.value = '详情页按钮位置调整';
  expected.dispatchEvent({ type: 'input' });
  env.root.querySelector('[data-save-annotate]')!.click();
  await tick(10);
  assert.equal(h.savedInputs.length, 1);
  assert.equal(h.savedInputs[0].editorId, 'editor-3');

  active = false;
  for (const fn of cleanups) fn();
  await tick(4);
});

test('重新定位模式（?relocate=）保持单次保存并自动返回问题详情', async () => {
  const env = installDomEnv();
  const h = createHarness(env);
  const mountAnnotate = await loadMountAnnotate();

  const cleanups: Array<() => void> = [];
  let active = true;
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams('relocate=review-42'),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups.push(fn),
  });
  await tick();

  env.root.querySelector('[data-candidate="page-1-btn-a"]')!.click();
  const opsBeforeSave = h.ops.length;
  env.root.querySelector('[data-save-annotate]')!.click();
  await tick(10);

  assert.equal(h.savedInputs.length, 1);
  assert.equal(h.savedInputs[0].continueAnnotating, undefined, '重新定位模式不应开启连续标注');
  assert.deepEqual(h.endedEditors, ['editor-1']);
  assert.equal(env.locationObj.hash, '#/issues/review-42', '重新定位保存后应返回对应问题详情');
  const saveOps = h.ops.slice(opsBeforeSave);
  assert.ok(saveOps.indexOf('bindCanvas:null') < saveOps.indexOf('canvas:restore'), '重新定位退出时也应先解绑画布再恢复 suspend');

  active = false;
  for (const fn of cleanups) fn();
  await tick(4);
});

test('Ctrl+S 保存后继续标注，底部完成标注与直接卸载均可无闪烁清理会话', async () => {
  const env = installDomEnv();
  const h = createHarness(env);
  const mountAnnotate = await loadMountAnnotate();

  const cleanups: Array<() => void> = [];
  let active = true;
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams(),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups.push(fn),
  });
  await tick();

  // Save via window.stonemarkSaveCurrent (Ctrl+S path)
  env.root.querySelector('[data-candidate="page-1-btn-a"]')!.click();
  const expected = env.root.querySelector('[name="expected"]')!;
  expected.value = '通过快捷键保存';
  expected.dispatchEvent({ type: 'input' });
  await env.win.stonemarkSaveCurrent();
  await tick(10);

  assert.equal(h.savedInputs.length, 1);
  assert.equal(h.savedInputs[0].continueAnnotating, true);
  assert.equal(env.locationObj.hash, '#/workbench/annotate');
  assert.equal(env.root.querySelector('[data-exit-annotate]')!.textContent, '完成标注');

  // Exit via footer 完成标注 button
  const opsBeforeExit = h.ops.length;
  env.root.querySelector('[data-exit-annotate]')!.click();
  await tick(8);
  active = false;
  for (const fn of cleanups) fn();
  await tick(4);

  const exitOps = h.ops.slice(opsBeforeExit);
  assert.ok(exitOps.indexOf('bindCanvas:null') < exitOps.indexOf('canvas:restore'));
  assert.deepEqual(h.endedEditors, ['editor-1']);
  assert.equal(env.locationObj.hash, '#/workbench');

  // Remount and simulate direct route unmount (e.g. Esc / topbar nav)
  env.locationObj.hash = '#/workbench/annotate';
  active = true;
  const cleanups2: Array<() => void> = [];
  await mountAnnotate(env.root, {}, {
    isCurrent: () => active,
    search: new URLSearchParams(),
    signal: new AbortController().signal,
    cleanup: (fn: () => void) => cleanups2.push(fn),
  });
  await tick();

  const opsBeforeUnmount = h.ops.length;
  active = false;
  for (const fn of cleanups2) fn();
  await tick(8);
  const unmountOps = h.ops.slice(opsBeforeUnmount);
  assert.ok(unmountOps.indexOf('bindCanvas:null') >= 0 && unmountOps.indexOf('bindCanvas:null') < unmountOps.indexOf('canvas:restore'), `直接卸载应先解绑画布再恢复 suspend：${JSON.stringify(unmountOps)}`);
  assert.deepEqual(h.endedEditors, ['editor-1', 'editor-2']);
});
