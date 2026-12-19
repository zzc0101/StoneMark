import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  limitReviewCandidates,
  REVIEW_ELEMENT_CANDIDATE_CAP,
  REVIEW_TEXT_CANDIDATE_CAP,
  reviewCandidateScript,
  type ReviewCandidate,
} from '../src/desktop/review-dom.js';
import { makeRecordedStep, recordingEventSchema } from '../src/desktop/recording-runtime.js';

test('reviewCandidateScript 在超过 160 个可见元素的复杂页面仍能稳定采样文字候选，元素与文字互不饿死', () => {
  const makeRect = (index: number) => ({
    left: 10 + (index % 10) * 80,
    top: 10 + Math.floor(index / 10) * 20,
    right: 80 + (index % 10) * 80,
    bottom: 28 + Math.floor(index / 10) * 20,
    width: 70,
    height: 18,
  });

  const elements = Array.from({ length: 200 }, (_, i) => ({
    tagName: 'BUTTON',
    innerText: `按钮 ${i}`,
    textContent: `按钮 ${i}`,
    parentElement: {
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'data-stonemark-id' ? 'toolbar' : null),
    },
    getAttribute: (name: string) => (name === 'data-stonemark-id' ? `btn-${i}` : null),
    getBoundingClientRect: () => makeRect(i),
    closest: () => null,
  }));

  const textNodes = Array.from({ length: 185 }, (_, i) => ({
    nodeValue: `可见文案 ${i}`,
    parentElement: {
      tagName: 'P',
      getAttribute: (name: string) => (name === 'data-stonemark-id' ? `para-${i}` : null),
      closest: () => null,
    },
  }));
  // 混入应被忽略的脚本和空白文本节点
  textNodes.unshift(
    { nodeValue: '   \n\t ', parentElement: { tagName: 'P', getAttribute: () => null, closest: () => null } },
    { nodeValue: 'console.log(1)', parentElement: { tagName: 'SCRIPT', getAttribute: () => null, closest: () => null } },
  );

  let walkerIdx = 0;
  let currentRangeNode: (typeof textNodes)[number] | null = null;
  const result = runInNewContext(reviewCandidateScript, {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    scrollX: 0,
    scrollY: 120,
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    document: {
      body: {},
      querySelectorAll: () => elements,
      createTreeWalker: () => ({
        nextNode: () => (walkerIdx < textNodes.length ? textNodes[walkerIdx++] : null),
      }),
      createRange: () => ({
        selectNodeContents: (node: (typeof textNodes)[number]) => { currentRangeNode = node; },
        getBoundingClientRect: () => {
          const idx = currentRangeNode ? textNodes.indexOf(currentRangeNode) : 0;
          return makeRect(Math.max(0, idx));
        },
      }),
    },
  }) as { width: number; height: number; scale: number; scrollX: number; scrollY: number; candidates: ReviewCandidate[] };

  const elementCandidates = result.candidates.filter((item) => item.kind === 'element');
  const textCandidates = result.candidates.filter((item) => item.kind === 'text');

  assert.equal(result.width, 1440);
  assert.equal(result.height, 900);
  assert.equal(result.scrollY, 120);
  assert.equal(elementCandidates.length, REVIEW_ELEMENT_CANDIDATE_CAP, '元素候选应按独立上限采集 160 条');
  assert.equal(textCandidates.length, REVIEW_TEXT_CANDIDATE_CAP, '文字候选应按独立上限采集 160 条，不受元素上限饿死');
  assert.equal(textCandidates[0]?.label, '可见文案 0');
  assert.equal(textCandidates[0]?.text, '可见文案 0');
  assert.equal(textCandidates[0]?.scope, 'para-0');
  assert.equal(new Set(result.candidates.map((item) => item.id)).size, result.candidates.length, '候选 id 必须保持唯一');
});

test('limitReviewCandidates 独立限制元素与文字候选数量且主进程不再硬截断前 160 条', () => {
  const mixed: ReviewCandidate[] = [
    ...Array.from({ length: 180 }, (_, i) => ({
      id: `el-${i}`,
      label: `元素 ${i}`,
      kind: 'element' as const,
      rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
    })),
    ...Array.from({ length: 180 }, (_, i) => ({
      id: `txt-${i}`,
      label: `文字 ${i}`,
      kind: 'text' as const,
      rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
      text: `文字 ${i}`,
    })),
  ];
  const limited = limitReviewCandidates(mixed);
  assert.equal(limited.filter((item) => item.kind === 'element').length, REVIEW_ELEMENT_CANDIDATE_CAP);
  assert.equal(limited.filter((item) => item.kind === 'text').length, REVIEW_TEXT_CANDIDATE_CAP);
  assert.equal(limited.length, REVIEW_ELEMENT_CANDIDATE_CAP + REVIEW_TEXT_CANDIDATE_CAP);

  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  assert.match(mainSource, /limitReviewCandidates\(/);
  assert.doesNotMatch(mainSource, /sample\.candidates\.slice\(0,\s*160\)/);
});

test('preview-input.cjs 对非敏感 <select> 采录真实选项文本或值回退，对敏感字段维持脱敏', () => {
  const source = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const sent: Array<{ channel: string; payload: any }> = [];
  const ipcHandlers = new Map<string, (event: any, payload: any) => void>();
  const winRegistrations = new Map<string, Array<{ handler: (event: any) => void; options: any }>>();

  class FakeElement {
    tagName = 'DIV';
    isContentEditable = false;
    attributes = new Map<string, string>();
    dataset: Record<string, string> = {};
    parentElement: FakeElement | null = null;
    innerText = '';
    textContent = '';

    getAttribute(name: string) {
      return this.attributes.has(name) ? this.attributes.get(name)! : null;
    }

    hasAttribute(name: string) {
      return this.attributes.has(name);
    }

    closest(selector: string): FakeElement | null {
      if (selector.includes('select') && this instanceof FakeSelect) return this;
      return null;
    }
  }

  class FakeOption {
    value: string;
    textContent: string;
    label: string;
    private explicitLabel: string | null;

    constructor(opts: { value?: string; textContent?: string; label?: string; explicitLabel?: string }) {
      this.value = opts.value ?? '';
      this.textContent = opts.textContent ?? '';
      this.label = opts.label ?? opts.textContent ?? '';
      this.explicitLabel = opts.explicitLabel ?? null;
    }

    getAttribute(name: string) {
      return name === 'label' ? this.explicitLabel : null;
    }
  }

  class FakeSelect extends FakeElement {
    override tagName = 'SELECT';
    multiple = false;
    options: FakeOption[] = [];
    selectedIndex = 0;
    labels: Array<{ innerText?: string; textContent?: string }> = [];

    get selectedOptions() {
      return this.selectedIndex >= 0 && this.options[this.selectedIndex] ? [this.options[this.selectedIndex]] : [];
    }

    get value() {
      return this.selectedOptions[0]?.value ?? '';
    }
  }

  class FakeInput extends FakeElement {
    override tagName = 'INPUT';
    type = 'text';
  }

  class FakeTextArea extends FakeElement {
    override tagName = 'TEXTAREA';
  }

  const fakeWindow = {
    location: { pathname: '/modules/orders/list.html' },
    scrollX: 0,
    scrollY: 0,
    addEventListener(type: string, handler: (event: any) => void, options: any) {
      winRegistrations.set(type, [...(winRegistrations.get(type) || []), { handler, options }]);
    },
  };

  runInNewContext(source, {
    require: (id: string) => {
      if (id === 'electron') {
        return {
          ipcRenderer: {
            on(channel: string, handler: (event: any, payload: any) => void) {
              ipcHandlers.set(channel, handler);
            },
            send(channel: string, payload: unknown) {
              sent.push({ channel, payload });
            },
          },
        };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    window: fakeWindow,
    document: { activeElement: null },
    Element: FakeElement,
    HTMLInputElement: FakeInput,
    HTMLSelectElement: FakeSelect,
    HTMLTextAreaElement: FakeTextArea,
    WeakMap,
    Number,
    Math,
    Date,
    Boolean,
    Array,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
  });

  // 开启录制状态
  ipcHandlers.get('d09:configure')?.({}, { enabled: true, paused: false });
  const onChange = (winRegistrations.get('change') || [])[0]!.handler;
  const onInput = (winRegistrations.get('input') || [])[0]!.handler;
  const selectEvents = () => sent.filter((item) => item.channel === 'd09:preview-event' && item.payload?.type === 'select');

  // 1. 普通业务 select：优先采录可见文本，并通过 recordingEventSchema 与 makeRecordedStep
  const statusSelect = new FakeSelect();
  statusSelect.attributes.set('data-stonemark-id', 'orders.filter.status');
  statusSelect.attributes.set('aria-label', '订单状态');
  statusSelect.options = [
    new FakeOption({ value: 'all', textContent: '全部状态' }),
    new FakeOption({ value: 'shipped', textContent: '  已发货  ' }),
  ];
  statusSelect.selectedIndex = 1;
  onChange({ isTrusted: true, type: 'change', target: statusSelect });
  const normalEvent = selectEvents().at(-1)?.payload;
  assert.equal(normalEvent?.value, '已发货');
  const parsedStep = makeRecordedStep({
    stepId: 'step-select-1',
    offsetMs: 120,
    pageId: 'orders.list',
    event: recordingEventSchema.parse(normalEvent),
  });
  assert.equal(parsedStep.kind, 'select');
  assert.equal(parsedStep.value, '已发货');
  assert.equal(parsedStep.target, 'orders.filter.status');

  // 2. 显式 label 属性优先于 raw textContent（与 replay-desktop.ts 匹配逻辑一致）
  const explicitLabelSelect = new FakeSelect();
  explicitLabelSelect.attributes.set('name', 'priority');
  explicitLabelSelect.options = [new FakeOption({ value: 'p1', textContent: 'raw', explicitLabel: '高优先级' })];
  explicitLabelSelect.selectedIndex = 0;
  onChange({ isTrusted: true, type: 'change', target: explicitLabelSelect });
  assert.equal(selectEvents().at(-1)?.payload?.value, '高优先级');

  // 3. 可见文本为空时退回 value
  const emptyTextSelect = new FakeSelect();
  emptyTextSelect.attributes.set('name', 'region');
  emptyTextSelect.options = [new FakeOption({ value: 'cn-east', textContent: '   ', label: '' })];
  emptyTextSelect.selectedIndex = 0;
  onChange({ isTrusted: true, type: 'change', target: emptyTextSelect });
  assert.equal(selectEvents().at(-1)?.payload?.value, 'cn-east');

  // 4. 文本与 value 均为空时退回 label
  const labelFallbackSelect = new FakeSelect();
  labelFallbackSelect.attributes.set('name', 'category');
  labelFallbackSelect.options = [new FakeOption({ value: '', textContent: '', label: '默认分类' })];
  labelFallbackSelect.selectedIndex = 0;
  onChange({ isTrusted: true, type: 'change', target: labelFallbackSelect });
  assert.equal(selectEvents().at(-1)?.payload?.value, '默认分类');

  // 5. 敏感 select（data-stonemark-sensitive / autocomplete / 敏感字段名）维持安全脱敏
  const sensitiveByAttr = new FakeSelect();
  sensitiveByAttr.attributes.set('data-stonemark-sensitive', 'true');
  sensitiveByAttr.options = [new FakeOption({ value: 'secret-1', textContent: '绝密选项' })];
  onChange({ isTrusted: true, type: 'change', target: sensitiveByAttr });
  assert.equal(selectEvents().at(-1)?.payload?.value, '示例选项');

  const sensitiveByAutocomplete = new FakeSelect();
  sensitiveByAutocomplete.attributes.set('autocomplete', 'cc-exp-month');
  sensitiveByAutocomplete.options = [new FakeOption({ value: '12', textContent: '12月' })];
  onChange({ isTrusted: true, type: 'change', target: sensitiveByAutocomplete });
  assert.equal(selectEvents().at(-1)?.payload?.value, '示例选项');

  const sensitiveByName = new FakeSelect();
  sensitiveByName.attributes.set('aria-label', '绑定银行卡类型');
  sensitiveByName.options = [new FakeOption({ value: 'debit', textContent: '招商储蓄卡 6225****' })];
  onChange({ isTrusted: true, type: 'change', target: sensitiveByName });
  assert.equal(selectEvents().at(-1)?.payload?.value, '示例选项');

  // 6. input 事件与非可信 change 事件不触发 select 上报
  const beforeCount = selectEvents().length;
  onInput({ isTrusted: true, type: 'input', target: statusSelect });
  onChange({ isTrusted: false, type: 'change', target: statusSelect });
  assert.equal(selectEvents().length, beforeCount);

  // 7. recordingEventSchema 拒绝空值和超长 select 值
  assert.throws(() => recordingEventSchema.parse({ type: 'select', path: 'orders.html', value: '   ' }));
  assert.throws(() => recordingEventSchema.parse({ type: 'select', path: 'orders.html', value: 'x'.repeat(201) }));
});

test('preload.cjs 与 main.ts 完整暴露原生弹出菜单 showContextMenu 与画布右键菜单 onCanvasContextAction 桥接', async () => {
  const preloadSource = readFileSync('src/desktop/preload.cjs', 'utf8');
  const exposed: Record<string, any> = {};
  const invoked: Array<{ channel: string; args: unknown[] }> = [];
  const listeners = new Map<string, Set<(...args: any[]) => void>>();

  runInNewContext(preloadSource, {
    process: { platform: 'darwin' },
    Object,
    require: (id: string) => {
      if (id === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld(key: string, api: unknown) {
              exposed[key] = api;
            },
          },
          ipcRenderer: {
            invoke(channel: string, ...args: unknown[]) {
              invoked.push({ channel, args });
              return Promise.resolve('open-external');
            },
            on(channel: string, listener: (...args: any[]) => void) {
              if (!listeners.has(channel)) listeners.set(channel, new Set());
              listeners.get(channel)!.add(listener);
            },
            removeListener(channel: string, listener: (...args: any[]) => void) {
              listeners.get(channel)?.delete(listener);
            },
          },
        };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
  });

  const bridge = exposed.stonemarkDesktop;
  assert.ok(bridge, '应在 window.stonemarkDesktop 命名空间下暴露 API');
  assert.equal(typeof bridge.showContextMenu, 'function');
  assert.equal(typeof bridge.onCanvasContextAction, 'function');

  const items = [{ id: 'open-external', label: '在浏览器中打开' }];
  const anchor = { x: 120, y: 48 };
  const picked = await bridge.showContextMenu(items, anchor);
  assert.equal(picked, 'open-external');
  assert.deepEqual(invoked.at(-1), { channel: 'd05:show-context-menu', args: [items, anchor] });

  const received: unknown[] = [];
  const unsubscribe = bridge.onCanvasContextAction((payload: unknown) => received.push(payload));
  assert.equal(typeof unsubscribe, 'function');
  const samplePayload = { action: 'annotate-element', x: 320, y: 240, pageId: 'orders.list', revisionId: 'R18' };
  for (const listener of listeners.get('d05:canvas-context-action') || []) {
    listener({}, samplePayload);
  }
  assert.deepEqual(received, [samplePayload]);

  unsubscribe();
  for (const listener of listeners.get('d05:canvas-context-action') || []) {
    listener({}, { ...samplePayload, action: 'reset-view' });
  }
  assert.equal(received.length, 1, '取消订阅后不应再收到画布右键菜单事件');

  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  assert.match(mainSource, /ipcMain\.handle\('d05:show-context-menu'/);
  assert.match(mainSource, /view\.webContents\.on\('context-menu'/);
  assert.match(mainSource, /d05:canvas-context-action/);
  assert.match(mainSource, /Annotate Element/);
  assert.match(mainSource, /标注此元素/);
  assert.match(mainSource, /Select Region to Annotate/);
  assert.match(mainSource, /框选区域/);
  assert.match(mainSource, /Reset View/);
  assert.match(mainSource, /重置视图/);
  assert.match(mainSource, /Set as Presentation Baseline/);
  assert.match(mainSource, /设为演示基线/);
  assert.match(mainSource, /Open in Browser/);
  assert.match(mainSource, /在浏览器中打开/);
});
