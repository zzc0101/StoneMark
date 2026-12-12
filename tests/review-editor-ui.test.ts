import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync('src/desktop/review-editor.js', 'utf8');
const shell = readFileSync('src/desktop/shell.html', 'utf8');

class Element {
  id = '';
  value = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  complete = true;
  naturalWidth = 100;
  naturalHeight = 80;
  width = 0;
  height = 0;
  type = '';
  dataset: Record<string, string> = {};
  listeners = new Map<string, Function[]>();
  children: Element[] = [];
  onclick?: () => unknown;
  oninput?: () => unknown;
  onload?: () => unknown;
  onerror?: () => unknown;
  classList = { add() {}, remove() {} };
  ctx = {
    clearRect() {}, fillText() {}, save() {}, restore() {}, strokeRect() {}, setLineDash() {},
    beginPath() {}, lineTo() {}, moveTo() {}, stroke() {}, ellipse() {}, rect() {}, fill() {},
    drawImage() {},
  };

  constructor(id = '') { this.id = id; }
  addEventListener(name: string, listener: Function) {
    this.listeners.set(name, [...(this.listeners.get(name) || []), listener]);
  }
  async fire(name: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(name) || []) await listener({ preventDefault() {}, ...event });
    const handler = name === 'click' ? this.onclick : name === 'input' ? this.oninput : undefined;
    if (handler) await handler();
  }
  append(...children: Element[]) { this.children.push(...children); }
  replaceChildren(...children: Element[]) { this.children = children; }
  querySelectorAll(selector: string) { return selector === 'button' ? this.children.filter(child => child.type === 'button') : []; }
  setAttribute() {}
  getContext() { return this.ctx; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 80 }; }
  setPointerCapture() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; void this.fire('close'); }
  toDataURL() { return 'data:image/png;base64,fixture'; }
}

function makeEditor() {
  const ids = [...shell.matchAll(/id="([^"]+)"/gu)].map(match => match[1]);
  const nodes = new Map(ids.map(id => [id, new Element(id)]));
  nodes.get('review-image')!.naturalWidth = 100;
  nodes.get('review-image')!.naturalHeight = 80;
  const document: any = {
    activeElement: new Element('prior-focus'),
    querySelector: (selector: string) => nodes.get(selector.slice(1)) || null,
    querySelectorAll: () => [],
    createElement: (tag: string) => { const element = new Element(); element.type = tag; return element; },
  };
  const saved: any[] = [];
  const beginResults: any[] = [];
  const draft: any = {
    reviewId: 'review-a',
    evidence: { target: { kind: 'element', stonemarkId: 'old.button', name: '旧按钮' } },
    fields: { expected: '旧草稿' },
    attachments: [],
  };
  const api: any = {
    beginReview: async () => beginResults.shift(),
    openReviewDraft: async () => ({ editorId: 'edit-session', mode: 'edit', restoreFocus: false, draft, candidates: [], image: { dataUrl: 'data:image/png;base64,fixture' } }),
    endReview: async () => {},
    saveReviewDraft: async (input: any) => { saved.push(input); },
    listReviewDrafts: async () => ({ items: [], nextOffset: null }),
    focusCanvas: async () => {},
  };
  const window: any = { stonemarkDesktop: api, stonemarkReviewCanvas: { suspend: async () => {}, restore: async () => {} }, addEventListener() {} };
  runInNewContext(source, {
    window,
    document,
    Promise,
    Map,
    Set,
    confirm: () => true,
    requestAnimationFrame: (callback: Function) => callback(),
  });
  return { window, nodes, api, saved, beginResults, draft };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('新评审会话不继承旧选择提示；未选时不能保存，选择本次候选后可保存', async () => {
  const editor = makeEditor();
  const oldCandidate = { id: 'old.button', label: '旧按钮', kind: 'element', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } };
  const newCandidate = { id: 'new.button', label: '本次按钮', kind: 'element', rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 } };
  editor.beginResults.push({ editorId: 'annotate-session', mode: 'annotate', restoreFocus: false, candidates: [oldCandidate], image: { dataUrl: 'data:image/png;base64,fixture' } });
  editor.nodes.get('review-annotate')!.onclick!();
  for (let i = 0; i < 4; i++) await tick();
  assert.match(editor.nodes.get('review-target-info')!.textContent, /尚未选择目标/u);
  const firstCandidate = editor.nodes.get('review-candidates')!.children[0];
  await firstCandidate.onclick!();
  assert.equal(editor.nodes.get('review-target-info')!.textContent, '已选择：旧按钮');
  await editor.window.stonemarkReview.closeForOtherDialog();

  await editor.window.stonemarkReview.openDraft('review-a');
  assert.match(editor.nodes.get('review-target-info')!.textContent, /保留原目标：页面元素 · 旧按钮/u);
  await editor.window.stonemarkReview.closeForOtherDialog();

  editor.draft.relocation = { target: { kind: 'text', text: '已重新定位文字' } };
  await editor.window.stonemarkReview.openDraft('review-a');
  assert.match(editor.nodes.get('review-target-info')!.textContent, /保留原目标：页面文字 · 已重新定位文字/u);
  assert.equal(editor.draft.evidence.target.name, '旧按钮', '显示重新定位目标时仍保留原始证据定位');
  await editor.window.stonemarkReview.closeForOtherDialog();

  editor.beginResults.push({ editorId: 'relocate-session', mode: 'relocate', restoreFocus: false, draft: editor.draft, candidates: [newCandidate], image: { dataUrl: 'data:image/png;base64,fixture' } });
  await editor.window.stonemarkReview.relocate('review-a');
  assert.match(editor.nodes.get('review-target-info')!.textContent, /尚未选择新目标/u);
  assert.doesNotMatch(editor.nodes.get('review-target-info')!.textContent, /旧按钮|已选择/u);
  editor.nodes.get('review-expected')!.value = '修复当前按钮';
  await editor.nodes.get('review-form')!.fire('submit');
  assert.equal(editor.saved.length, 0);
  assert.match(editor.nodes.get('review-error')!.textContent, /请选择页面目标/u);

  const currentCandidate = editor.nodes.get('review-candidates')!.children[0];
  await currentCandidate.onclick!();
  assert.equal(editor.nodes.get('review-target-info')!.textContent, '已选择：本次按钮');
  await editor.nodes.get('review-form')!.fire('submit');
  assert.equal(editor.saved.length, 1);
  assert.equal(editor.saved[0].selection.kind, 'element');
  assert.equal(editor.saved[0].selection.candidateId, 'new.button');
});

test('旧元素提示在手绘和键盘创建区域选择后更新，保存的目标仍是区域', async () => {
  const pointerEditor = makeEditor();
  const candidate = { id: 'old.button', label: '旧按钮', kind: 'element', rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } };
  pointerEditor.beginResults.push({ editorId: 'pointer-session', mode: 'annotate', restoreFocus: false, candidates: [candidate], image: { dataUrl: 'data:image/png;base64,fixture' } });
  pointerEditor.nodes.get('review-annotate')!.onclick!();
  for (let i = 0; i < 4; i++) await tick();
  await pointerEditor.nodes.get('review-candidates')!.children[0].onclick!();
  assert.equal(pointerEditor.nodes.get('review-target-info')!.textContent, '已选择：旧按钮');
  const pointerCanvas = pointerEditor.nodes.get('review-canvas')!;
  await pointerCanvas.fire('pointerdown', { clientX: 70, clientY: 55, pointerId: 1 });
  assert.equal(pointerEditor.nodes.get('review-target-info')!.textContent, '已选择截图区域');
  await pointerCanvas.fire('pointermove', { clientX: 90, clientY: 75, pointerId: 1 });
  await pointerCanvas.fire('pointerup', { clientX: 90, clientY: 75, pointerId: 1 });
  pointerEditor.nodes.get('review-expected')!.value = '修复截图区域';
  await pointerEditor.nodes.get('review-form')!.fire('submit');
  assert.equal(pointerEditor.saved[0].selection.kind, 'region');
  assert.ok(pointerEditor.saved[0].selection.rect.width > 0);

  const keyboardEditor = makeEditor();
  keyboardEditor.beginResults.push({ editorId: 'keyboard-session', mode: 'annotate', restoreFocus: false, candidates: [candidate], image: { dataUrl: 'data:image/png;base64,fixture' } });
  keyboardEditor.nodes.get('review-annotate')!.onclick!();
  for (let i = 0; i < 4; i++) await tick();
  await keyboardEditor.nodes.get('review-candidates')!.children[0].onclick!();
  const keyboardCanvas = keyboardEditor.nodes.get('review-canvas')!;
  await keyboardCanvas.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.equal(keyboardEditor.nodes.get('review-target-info')!.textContent, '已选择截图区域');
  keyboardEditor.nodes.get('review-expected')!.value = '键盘调整区域';
  await keyboardEditor.nodes.get('review-form')!.fire('submit');
  assert.equal(keyboardEditor.saved[0].selection.kind, 'region');
  assert.ok(keyboardEditor.saved[0].selection.rect.width > 0);
});
