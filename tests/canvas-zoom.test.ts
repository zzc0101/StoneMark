import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import {
  CANVAS_OVERFLOW_PAN_MARGIN,
  MAX_CANVAS_SCALE,
  MIN_CANVAS_SCALE,
  clampCanvasPan,
  clampCanvasScale,
  clipCanvasViewBounds,
  computeCanvasLayout,
  computeFitScale,
  computeWheelZoomScale,
  computeZoomPanOffset,
  normalizeWheelDeltaY,
  parseWheelZoomPayload,
  stepCanvasZoom,
} from '../src/desktop/canvas-zoom.js';

test('滚轮缩放计算支持放大、缩小、触控板微步、行模式、仿真缩放归一化与上下限夹紧', () => {
  assert.deepEqual(parseWheelZoomPayload({ deltaY: -120, deltaMode: 0 }), { deltaY: -120, deltaMode: 0 });
  assert.deepEqual(parseWheelZoomPayload({ deltaY: 3, deltaMode: 1, anchorX: 100, anchorY: 200, fromPreview: true }), {
    deltaY: 3,
    deltaMode: 1,
    anchorX: 100,
    anchorY: 200,
    fromPreview: true,
  });
  assert.equal(parseWheelZoomPayload({ deltaY: 0, deltaMode: 0 }), null);
  assert.equal(parseWheelZoomPayload({ deltaY: Number.NaN }), null);
  assert.equal(parseWheelZoomPayload(null), null);

  // Chromium scales wheel deltaY inversely by emulation scale; normalizing restores uniform steps
  assert.equal(normalizeWheelDeltaY(-240, 0, 0.5), -120);
  assert.equal(normalizeWheelDeltaY(-60, 0, 2.0), -120);

  const zoomedIn = computeWheelZoomScale(0.7, -120, 0);
  assert.ok(zoomedIn > 0.7 && zoomedIn <= MAX_CANVAS_SCALE, `向上滚轮应放大，实际 ${zoomedIn}`);

  const zoomedOut = computeWheelZoomScale(zoomedIn, 120, 0);
  assert.ok(zoomedOut < zoomedIn && zoomedOut >= MIN_CANVAS_SCALE, `向下滚轮应缩小，实际 ${zoomedOut}`);

  // Trackpad pinch emits small deltaY values with ctrlKey=true -> smooth proportional steps without 1% explosion
  const pinchIn = computeWheelZoomScale(1.0, -4, 0);
  assert.ok(pinchIn > 1.0 && pinchIn < 1.01, `触控板放大微步应按真实比例平滑推进，实际 ${pinchIn}`);
  const pinchOut = computeWheelZoomScale(1.0, 4, 0);
  assert.ok(pinchOut < 1.0 && pinchOut > 0.99, `触控板缩小微步应按真实比例平滑推进，实际 ${pinchOut}`);
  let microScale = 1.0;
  for (let i = 0; i < 20; i += 1) microScale = computeWheelZoomScale(microScale, -0.5, 0);
  assert.ok(microScale > 1.01 && microScale < 1.03, `高频微小触控板捏合（20次 -0.5）不应爆表，实际 ${microScale}`);
  // Discrete wheel step at small scale still advances by at least 1%
  const discreteSmall = computeWheelZoomScale(0.25, -20, 0);
  assert.ok(discreteSmall >= 0.26, `离散滚轮在低缩放比下仍应至少步进 1%，实际 ${discreteSmall}`);

  // DOM_DELTA_LINE (deltaMode = 1)
  const lineZoomIn = computeWheelZoomScale(1.0, -3, 1);
  assert.ok(lineZoomIn > 1.08, `行模式滚轮应正确换算并放大，实际 ${lineZoomIn}`);

  // Clamp at upper and lower bounds
  assert.equal(computeWheelZoomScale(MAX_CANVAS_SCALE, -240, 0), MAX_CANVAS_SCALE);
  assert.equal(computeWheelZoomScale(MIN_CANVAS_SCALE, 240, 0), MIN_CANVAS_SCALE);

  // Narrow window fit floor < 0.25 must not jump upward when zooming out
  assert.equal(computeWheelZoomScale(0.18, 120, 0, 0.18), 0.18);
  assert.equal(clampCanvasScale(0.18, 0.18), 0.18);
  assert.equal(clampCanvasScale(5.0), MAX_CANVAS_SCALE);
});

test('阶梯缩放预设按顺序进退并遵守边界', () => {
  assert.equal(stepCanvasZoom(0.69, 1), 0.75);
  assert.equal(stepCanvasZoom(0.75, 1), 0.85);
  assert.equal(stepCanvasZoom(1.0, 1), 1.1);
  assert.equal(stepCanvasZoom(3.0, 1), MAX_CANVAS_SCALE);

  assert.equal(stepCanvasZoom(1.0, -1), 0.85);
  assert.equal(stepCanvasZoom(0.69, -1), 0.67);
  assert.equal(stepCanvasZoom(0.25, -1), MIN_CANVAS_SCALE);
  assert.equal(stepCanvasZoom(0.18, -1, 0.18), 0.18);
  assert.equal(stepCanvasZoom(0.18, 1, 0.18), 0.25);
});

test('统一画板布局在缩小与放大超过画布时均保持设备仿真整体缩放，不触发响应式重排，并支持平移与光标锚点缩放', () => {
  const bounds = { x: 20, y: 80, width: 1000, height: 700 };
  const fit = computeFitScale(bounds.width, bounds.height, 1440, 900, 1);
  assert.ok(Math.abs(fit - 1000 / 1440) < 1e-6);

  // 缩小至 50%：保持 1440x900 设备仿真，画板相对 clipBounds 居中缩小
  const shrunk = computeCanvasLayout(bounds, 1440, 900, 0.5);
  assert.equal(shrunk.renderMode, 'emulation');
  assert.equal(shrunk.zoomFactor, 1);
  assert.equal(shrunk.emulationScale, 0.5);
  assert.deepEqual(shrunk.clipBounds, bounds);
  assert.deepEqual(shrunk.viewBounds, { x: 140, y: 125, width: 720, height: 450 });

  // 适应窗口：保持 1440x900 设备仿真
  const fitted = computeCanvasLayout(bounds, 1440, 900, fit);
  assert.equal(fitted.renderMode, 'emulation');
  assert.equal(fitted.zoomFactor, 1);
  assert.equal(fitted.viewBounds.width, 1000);
  assert.equal(fitted.viewBounds.height, 625);

  // 放大至 150%：依然保持 1440x900 整体画板缩放（2160x1350），由 clipBounds 裁切溢出，支持自由平移
  const magnified = computeCanvasLayout(bounds, 1440, 900, 1.5);
  assert.equal(magnified.renderMode, 'emulation');
  assert.equal(magnified.zoomFactor, 1);
  assert.equal(magnified.emulationScale, 1.5);
  assert.equal(magnified.displayScale, 1.5);
  assert.deepEqual(magnified.clipBounds, bounds);
  assert.deepEqual(magnified.viewBounds, { x: -580, y: -325, width: 2160, height: 1350 });
  assert.deepEqual(magnified.visibleBounds, { x: 0, y: 0, width: 1000, height: 700 }, '物理视图必须严格裁剪在画布边界内，绝不溢出遮挡周边 UI');
  assert.equal(magnified.cropOffsetX, Math.round((580 / 1.5) * 100) / 100);
  assert.equal(magnified.cropOffsetY, Math.round((325 / 1.5) * 100) / 100);

  // 平移夹紧：放大后可平滑浏览四角（带留白边距），且不会拖丢出画布，同时物理视图始终严格落在画布槽位内
  const panned = computeCanvasLayout(bounds, 1440, 900, 1.5, 9999, -9999);
  assert.equal(panned.panX, (2160 - 1000) / 2 + CANVAS_OVERFLOW_PAN_MARGIN);
  assert.equal(panned.panY, -((1350 - 700) / 2 + CANVAS_OVERFLOW_PAN_MARGIN));
  assert.equal(panned.viewBounds.x, CANVAS_OVERFLOW_PAN_MARGIN);
  assert.deepEqual(panned.visibleBounds, { x: CANVAS_OVERFLOW_PAN_MARGIN, y: 0, width: 1000 - CANVAS_OVERFLOW_PAN_MARGIN, height: 700 - CANVAS_OVERFLOW_PAN_MARGIN });
  assert.equal(panned.cropOffsetX, 0);
  assert.ok(panned.cropOffsetY > 0);

  // 缩小画板在画布内时，visibleBounds 与 viewBounds 一致且零裁切偏移
  assert.deepEqual(shrunk.visibleBounds, shrunk.viewBounds);
  assert.equal(shrunk.cropOffsetX, 0);
  assert.equal(shrunk.cropOffsetY, 0);

  // clipCanvasViewBounds 极端越界与完全出界防御
  const fullyOutside = clipCanvasViewBounds(800, 600, { x: -900, y: -700, width: 200, height: 200 }, 1);
  assert.deepEqual(fullyOutside.visibleBounds, { x: 0, y: 0, width: 0, height: 0 });

  // 缩小时也允许在画布区域内自由拖动
  const shrunkPanned = clampCanvasPan(1000, 700, 720, 450, 500, -500);
  assert.deepEqual(shrunkPanned, { panX: 140, panY: -125 });

  // 手机视口 390x844 放大至 150%：整体画板扩展至 585x1266，保持 390x844 CSS 视口
  const mobileZoomed = computeCanvasLayout(bounds, 390, 844, 1.5);
  assert.equal(mobileZoomed.renderMode, 'emulation');
  assert.equal(mobileZoomed.emulationScale, 1.5);
  assert.equal(mobileZoomed.viewBounds.width, 585);
  assert.equal(mobileZoomed.viewBounds.height, 1266);
  assert.equal(mobileZoomed.viewBounds.x, Math.floor((1000 - 585) / 2));

  // 光标锚点缩放：以左上角 (100, 100) 为锚点从 1x 放大到 2x 时，画板应向右下反推以锁定光标下内容
  const anchored = computeZoomPanOffset({
    stageWidth: 1000,
    stageHeight: 700,
    oldScale: 1,
    newScale: 2,
    oldPanX: 0,
    oldPanY: 0,
    anchorX: 100,
    anchorY: 100,
  });
  assert.deepEqual(anchored, { panX: 400, panY: 250 });
  // 中心锚点放大时平移量保持 0
  const centered = computeZoomPanOffset({
    stageWidth: 1000,
    stageHeight: 700,
    oldScale: 1,
    newScale: 2,
    oldPanX: 0,
    oldPanY: 0,
    anchorX: 500,
    anchorY: 350,
  });
  assert.deepEqual(centered, { panX: 0, panY: 0 });
});

test('preview-input.cjs 支持 Ctrl/Meta/Alt+滚轮、抓手模式直接滚轮与中键/空格拖动画布，不阻断正常浏览滚动且拒绝伪造事件', () => {
  const source = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const ipcHandlers = new Map<string, (event: any, payload: any) => void>();
  const winRegistrations = new Map<string, Array<{ handler: (event: any) => void; options: any }>>();

  class FakeElement {
    isContentEditable = false;
    closest() { return null; }
  }
  class FakeInput extends FakeElement {}

  const fakeWindow = {
    location: { pathname: '/orders/list.html' },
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
    HTMLSelectElement: class extends FakeElement {},
    HTMLTextAreaElement: class extends FakeElement {},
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

  const wheelRegistrations = winRegistrations.get('wheel') || [];
  assert.equal(wheelRegistrations.length, 1, '应注册唯一的 wheel 监听器');
  assert.equal(wheelRegistrations[0]!.options?.passive, false, 'wheel 监听必须为 passive:false');
  assert.equal(wheelRegistrations[0]!.options?.capture, true, 'wheel 监听必须在捕获阶段拦截');
  const onWheel = wheelRegistrations[0]!.handler;
  const onKeyDown = (winRegistrations.get('keydown') || [])[0]!.handler;
  const onKeyUp = (winRegistrations.get('keyup') || [])[0]!.handler;
  const onMouseDown = (winRegistrations.get('mousedown') || [])[0]!.handler;
  const onMouseMove = (winRegistrations.get('mousemove') || [])[0]!.handler;
  const onMouseUp = (winRegistrations.get('mouseup') || [])[0]!.handler;

  // 1. Plain wheel without Ctrl/Meta/Alt in browse mode -> normal page scroll, NOT intercepted
  let plainPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: false, metaKey: false, altKey: false, deltaY: 120, deltaMode: 0, preventDefault() { plainPrevented = true; } });
  assert.equal(plainPrevented, false, '普通浏览模式下普通滚轮不能被拦截，需保留页面滚动');
  assert.equal(sent.length, 0);

  // 2. Trusted Ctrl + wheel -> preventDefault & forward IPC
  let ctrlPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: true, metaKey: false, altKey: false, deltaY: -120, deltaMode: 0, preventDefault() { ctrlPrevented = true; } });
  assert.equal(ctrlPrevented, true, 'Ctrl+滚轮必须调用 preventDefault');
  assert.equal(sent.at(-1)?.channel, 'd06:preview-wheel-zoom');
  assert.deepEqual({ ...(sent.at(-1)?.payload as object) }, { deltaY: -120, deltaMode: 0, fromPreview: true });

  // 3. Trusted Meta + wheel & Alt + wheel -> preventDefault & forward IPC
  let metaPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: false, metaKey: true, altKey: false, deltaY: 3, deltaMode: 1, preventDefault() { metaPrevented = true; } });
  assert.equal(metaPrevented, true);
  assert.deepEqual({ ...(sent.at(-1)?.payload as object) }, { deltaY: 3, deltaMode: 1, fromPreview: true });

  let altOnlyPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: false, metaKey: false, altKey: true, deltaY: -100, deltaMode: 0, preventDefault() { altOnlyPrevented = true; } });
  assert.equal(altOnlyPrevented, true, 'Alt+滚轮应支持缩放');
  assert.deepEqual({ ...(sent.at(-1)?.payload as object) }, { deltaY: -100, deltaMode: 0, fromPreview: true });

  // 4. Untrusted synthetic wheel event -> ignored for security
  let untrustedPrevented = false;
  onWheel({ isTrusted: false, ctrlKey: true, metaKey: false, altKey: false, deltaY: -100, deltaMode: 0, preventDefault() { untrustedPrevented = true; } });
  assert.equal(untrustedPrevented, false);

  // 5. Ctrl+Alt (AltGr) or zero deltaY -> ignored
  let altGrPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: true, metaKey: false, altKey: true, deltaY: -100, deltaMode: 0, preventDefault() { altGrPrevented = true; } });
  onWheel({ isTrusted: true, ctrlKey: true, metaKey: false, altKey: false, deltaY: 0, deltaMode: 0, preventDefault() { altGrPrevented = true; } });
  assert.equal(altGrPrevented, false);
  assert.equal(sent.length, 3);

  // 6. Middle mouse button drag -> pans canvas
  let middlePrevented = false;
  onMouseDown({ isTrusted: true, button: 1, preventDefault() { middlePrevented = true; }, stopPropagation() {} });
  onMouseMove({ isTrusted: true, buttons: 4, preventDefault() {}, stopPropagation() {} });
  onMouseUp({ isTrusted: true, button: 1, preventDefault() {}, stopPropagation() {} });
  assert.equal(middlePrevented, true);
  assert.deepEqual(
    sent.slice(-3).map((item) => [item.channel, (item.payload as any).phase]),
    [['d06:preview-pan', 'start'], ['d06:preview-pan', 'move'], ['d06:preview-pan', 'end']],
  );

  // 7. Space in input is NOT hijacked; Space outside input enables left-drag pan
  let inputSpacePrevented = false;
  onKeyDown({ isTrusted: true, code: 'Space', ctrlKey: false, metaKey: false, altKey: false, target: new FakeInput(), preventDefault() { inputSpacePrevented = true; } });
  assert.equal(inputSpacePrevented, false, '输入框内按下空格不能被拦截');

  let spacePrevented = false;
  onKeyDown({ isTrusted: true, code: 'Space', ctrlKey: false, metaKey: false, altKey: false, target: new FakeElement(), preventDefault() { spacePrevented = true; } });
  assert.equal(spacePrevented, true);
  onMouseDown({ isTrusted: true, button: 0, preventDefault() {}, stopPropagation() {} });
  onMouseUp({ isTrusted: true, button: 0, preventDefault() {}, stopPropagation() {} });
  onKeyUp({ code: 'Space' });
  assert.deepEqual(
    sent.slice(-2).map((item) => [item.channel, (item.payload as any).phase]),
    [['d06:preview-pan', 'start'], ['d06:preview-pan', 'end']],
  );

  // 8. Hand mode -> plain vertical wheel zooms directly, horizontal dominant swipe ignored
  ipcHandlers.get('d06:configure-canvas')?.({}, { handMode: true });
  let handHorizontalPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: false, metaKey: false, altKey: false, deltaX: 30, deltaY: 2, deltaMode: 0, preventDefault() { handHorizontalPrevented = true; } });
  assert.equal(handHorizontalPrevented, false, '抓手模式下纯水平双指滑动不应误触发缩放');

  let handWheelPrevented = false;
  onWheel({ isTrusted: true, ctrlKey: false, metaKey: false, altKey: false, deltaY: -120, deltaMode: 0, preventDefault() { handWheelPrevented = true; } });
  assert.equal(handWheelPrevented, true, '抓手模式下普通滚轮应直接缩放画布');
  assert.equal(sent.at(-1)?.channel, 'd06:preview-wheel-zoom');
});

test('preview-input.cjs 收到 cropOffsetX/Y 时正确注入与清理内部画布平移裁切样式', () => {
  const source = readFileSync('src/desktop/preview-input.cjs', 'utf8');
  const ipcHandlers = new Map<string, (event: any, payload: any) => void>();
  const styles = new Map<string, { id: string; textContent: string; remove: () => void }>();

  const fakeDoc = {
    activeElement: null,
    head: {
      appendChild(node: any) {
        styles.set(node.id, node);
      },
    },
    getElementById(id: string) {
      return styles.get(id) || null;
    },
    createElement(tag: string) {
      const el: any = {
        tagName: tag.toUpperCase(),
        id: '',
        textContent: '',
        remove() { styles.delete(this.id); },
      };
      return el;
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
            send() {},
          },
        };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    window: { location: { pathname: '/' }, scrollX: 0, scrollY: 0, addEventListener() {} },
    document: fakeDoc,
    Element: class {},
    HTMLInputElement: class {},
    HTMLSelectElement: class {},
    HTMLTextAreaElement: class {},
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

  const cfg = ipcHandlers.get('d06:configure-canvas')!;
  assert.ok(cfg);
  cfg({}, { handMode: false, presentMode: false, cropOffsetX: 216.47, cropOffsetY: 17.65 });
  const cropStyle = styles.get('__stonemark_canvas_crop_style');
  assert.ok(cropStyle, '存在正裁切偏移时应注入画布平移样式');
  assert.match(cropStyle.textContent, /translate3d\(-216\.47px,-17\.65px,0\)/u);

  cfg({}, { handMode: false, presentMode: false, cropOffsetX: 0, cropOffsetY: 0 });
  assert.equal(styles.get('__stonemark_canvas_crop_style'), undefined, '裁切偏移归零时应彻底移除注入样式');
});

class MiniNode {
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  _text = '';
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text; }
  set textContent(v: string) { this.childNodes = []; this._text = String(v ?? ''); }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.childNodes.indexOf(this);
    if (i >= 0) this.parentNode.childNodes.splice(i, 1);
    this.parentNode = null;
  }
}

class MiniText extends MiniNode {
  constructor(text: string) { super(); this._text = text; }
}

class MiniElement extends MiniNode {
  tagName: string;
  id = '';
  value = '';
  title = '';
  disabled = false;
  hidden = false;
  selected = false;
  checked = false;
  type = '';
  attrs = new Map<string, string>();
  classes = new Set<string>();
  listeners = new Map<string, Array<{ fn: (e: any) => void; options?: any }>>();
  dataset: Record<string, string>;
  style: Record<string, string> = {};
  classList = {
    add: (...items: string[]) => items.forEach((i) => i && this.classes.add(i)),
    remove: (...items: string[]) => items.forEach((i) => i && this.classes.delete(i)),
    toggle: (item: string, force?: boolean) => {
      const on = force === undefined ? !this.classes.has(item) : Boolean(force);
      if (on) this.classes.add(item); else this.classes.delete(item);
      return on;
    },
    contains: (item: string) => this.classes.has(item),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`),
      set: (_t, prop: string, val: string) => {
        this.attrs.set(`data-${prop.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`, String(val));
        return true;
      },
    });
  }

  get className() { return [...this.classes].join(' '); }
  set className(v: string) { this.classes = new Set(String(v || '').split(/\s+/u).filter(Boolean)); }
  get children(): MiniElement[] { return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement); }
  get isConnected() { return true; }

  getBoundingClientRect() { return { left: 10, top: 100, width: 1000, height: 700, right: 1010, bottom: 800 }; }
  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  setAttribute(name: string, value: string) {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
  }
  getAttribute(name: string) {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    return this.attrs.get(name) ?? null;
  }
  append(...nodes: Array<MiniNode | string | null | undefined>) {
    for (const item of nodes) {
      if (item == null) continue;
      const node = typeof item === 'string' ? new MiniText(item) : item;
      if (node.parentNode) node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  replaceChildren(...nodes: Array<MiniNode | string | null | undefined>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: (e: any) => void, options?: any) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), { fn, options }]);
  }
  removeEventListener(type: string, fn: (e: any) => void) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item.fn !== fn));
  }
  dispatchEvent(event: any) {
    event.target ??= this;
    event.currentTarget = this;
    event.defaultPrevented ??= false;
    event.preventDefault ??= () => { event.defaultPrevented = true; };
    event.stopPropagation ??= () => {};
    for (const entry of [...(this.listeners.get(event.type) || [])]) entry.fn(event);
    return !event.defaultPrevented;
  }
  click() { if (!this.disabled) this.dispatchEvent({ type: 'click' }); }
  matches(selector: string): boolean {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return selector.slice(1).split('.').every((c) => this.classes.has(c));
    const attr = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/iu.exec(selector);
    if (attr) return attr[2] === undefined ? this.getAttribute(attr[1]!) !== null : this.getAttribute(attr[1]!) === attr[2];
    return this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (el: MiniElement) => {
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

test('workbench.js 支持空白画布直接滚轮缩放、抓手模式、拖拽平移、画板框同步并在卸载时清理监听', async () => {
  const wheelCalls: any[] = [];
  const stepCalls: string[] = [];
  const panCalls: any[] = [];
  const handCalls: boolean[] = [];
  let viewportListener: ((vp: any) => void) | null = null;
  const emitViewport = (vp: any) => { viewportListener?.(vp); };
  let currentVp: any = {
    mode: 'desktop',
    width: 1440,
    height: 900,
    zoom: 'fit',
    displayScale: 0.7,
    isCustomZoom: false,
    panX: 0,
    panY: 0,
    isPanned: false,
    handMode: false,
    artboardRect: { x: 40, y: 35, width: 1008, height: 630 },
  };

  const body = new MiniElement('body');
  const root = new MiniElement('section');
  body.append(root);
  const winListeners = new Map<string, Array<(e: any) => void>>();
  const storage = new Map<string, string>();
  const doc: any = {
    body,
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => new MiniText(text),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
  };
  const win: any = {
    document: doc,
    location: { hash: '#/workbench', pathname: '/shell.html', search: '' },
    addEventListener: (type: string, fn: (e: any) => void) => winListeners.set(type, [...(winListeners.get(type) || []), fn]),
    removeEventListener: (type: string, fn: (e: any) => void) => winListeners.set(type, (winListeners.get(type) || []).filter((f) => f !== fn)),
    dispatchEvent: () => true,
    stonemarkDesktop: {
      platform: 'win32',
      previewViewport: async () => currentVp,
      onPreviewViewport: (cb: (vp: any) => void) => {
        viewportListener = cb;
        return () => { viewportListener = null; };
      },
      zoomCanvasByWheel: async (input: any) => {
        wheelCalls.push(input);
        currentVp = { ...currentVp, displayScale: input.deltaY < 0 ? 1.15 : 0.5, isCustomZoom: true, artboardRect: { x: -100, y: -50, width: 1656, height: 1035 } };
        return currentVp;
      },
      stepCanvasZoom: async (action: string) => {
        stepCalls.push(action);
        if (action === 'in') currentVp = { ...currentVp, displayScale: 1.25, isCustomZoom: true };
        else if (action === 'out') currentVp = { ...currentVp, displayScale: 0.25, isCustomZoom: true };
        else currentVp = { ...currentVp, displayScale: 0.7, isCustomZoom: false, panX: 0, panY: 0, isPanned: false };
        return currentVp;
      },
      panCanvas: async (input: any) => {
        panCalls.push(input);
        if (input.phase === 'move') currentVp = { ...currentVp, panX: 40, panY: -20, isPanned: true };
        return currentVp;
      },
      setCanvasHandMode: async (enabled: boolean) => {
        handCalls.push(enabled);
        currentVp = { ...currentVp, handMode: enabled };
        return currentVp;
      },
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    },
    stonemarkViewBridge: {
      snapshot: () => ({
        workspaceId: 'ws-zoom',
        context: { kind: 'workspace', workspaceId: 'ws-zoom' },
        index: { project: { name: '缩放测试', entryPageId: 'p1' }, pages: [{ pageId: 'p1', name: '首页', path: 'index.html', status: 'present' }] },
        preview: { workspaceId: 'ws-zoom', revisionId: 'R1', pageId: 'p1', pagePath: 'index.html', scenarioId: null },
        history: { revisions: [{ revisionId: 'R1' }] },
      }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
    },
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    Node: MiniNode,
    HTMLElement: MiniElement,
    Element: MiniElement,
    location: win.location,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
    },
  });

  const modPath: string = '../src/desktop/views/workbench.js';
  const { mountWorkbench } = await import(modPath);
  const cleanups: Array<() => void> = [];
  let active = true;
  mountWorkbench(root, {}, { isCurrent: () => active, cleanup: (fn: () => void) => cleanups.push(fn) });
  await new Promise((resolve) => setImmediate(resolve));

  const stage = root.querySelector('.c-stage')!;
  const canvasWrap = root.querySelector('.c-canvas')!;
  const canvasBar = root.querySelector('.c-canvas-bar')!;
  const artboardFrame = root.querySelector('.c-artboard-frame')!;
  const zoomValue = root.querySelector('[data-canvas-zoom="reset"]')!;
  const zoomIn = root.querySelector('[data-canvas-zoom="in"]')!;
  const zoomOut = root.querySelector('[data-canvas-zoom="out"]')!;
  const handBtn = root.querySelector('[data-canvas-hand]')!;
  assert.equal(zoomValue.textContent, '70%', '初始化应同步显示当前画布缩放百分比');
  assert.equal(artboardFrame.style.width, '1008px', '画板视觉外框应与 artboardRect 同步');
  assert.equal(artboardFrame.style.left, '40px');
  assert.ok(canvasBar.textContent.includes('1440 × 900'), '底部画布状态栏应显示视口与操作提示');
  assert.ok(!canvasBar.textContent.includes('null'), '底部画布状态栏不得渲染 null 文本');

  // Verify passive: false on stage wheel listener
  const stageWheelEntries = stage.listeners.get('wheel') || [];
  assert.equal(stageWheelEntries.length, 1);
  assert.deepEqual(stageWheelEntries[0]!.options, { passive: false });

  // Wheel on canvas status bar -> NOT intercepted
  const barEv = { type: 'wheel', target: canvasBar, ctrlKey: false, metaKey: false, altKey: false, deltaY: -100, deltaMode: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  stage.dispatchEvent(barEv);
  assert.equal(barEv.defaultPrevented, false);
  assert.equal(wheelCalls.length, 0);

  // Plain wheel on dotted canvas backdrop -> zooms with cursor anchor!
  const backdropEv = { type: 'wheel', target: canvasWrap, clientX: 210, clientY: 300, ctrlKey: false, metaKey: false, altKey: false, deltaY: -120, deltaMode: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  stage.dispatchEvent(backdropEv);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backdropEv.defaultPrevented, true, '空白画布区域直接滚轮应缩放画布');
  assert.deepEqual(wheelCalls, [{ deltaY: -120, deltaMode: 0, anchorX: 200, anchorY: 200 }]);
  assert.equal(zoomValue.textContent, '115%');
  assert.equal(zoomValue.classList.contains('c-is-custom'), true);
  assert.equal(artboardFrame.style.width, '1656px');

  // Hand mode toggle button
  handBtn.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(handCalls, [true]);
  assert.equal(handBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(canvasWrap.classList.contains('c-hand-mode'), true);

  // Drag pan on canvas backdrop
  canvasWrap.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1 });
  canvasWrap.dispatchEvent({ type: 'pointermove', pointerId: 1 });
  canvasWrap.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(panCalls.map((p) => p.phase), ['start', 'move', 'end']);

  // Toolbar + / - / reset controls
  zoomIn.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(zoomValue.textContent, '125%');

  zoomOut.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(zoomValue.textContent, '25%');
  assert.equal(zoomOut.disabled, true, '缩放到下限时缩小按钮应禁用');

  zoomValue.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(zoomValue.textContent, '70%');
  assert.equal(zoomValue.classList.contains('c-is-custom'), false);
  assert.deepEqual(stepCalls, ['in', 'out', 'reset']);

  // Live update from main process (e.g., wheel zoom from inside WebContentsView)
  emitViewport({ ...currentVp, displayScale: 1.5, isCustomZoom: true, artboardRect: { x: -580, y: -325, width: 2160, height: 1350 } });
  assert.equal(zoomValue.textContent, '150%');
  assert.equal(zoomValue.classList.contains('c-is-custom'), true);
  assert.equal(artboardFrame.style.width, '2160px');

  // Cleanup must remove listeners (no leaks)
  active = false;
  for (const fn of cleanups) fn();
  assert.equal((stage.listeners.get('wheel') || []).length, 0, '卸载工作台后必须移除 stage wheel 监听器');
  assert.equal((canvasWrap.listeners.get('pointerdown') || []).length, 0, '卸载工作台后必须移除拖拽监听');
  assert.equal(viewportListener, null);
});

test('main.ts 在跨文档导航及加载完成后无条件清空 d06Key 并重新应用画布视口仿真，避免工作台默认适应窗口切页后缩放失效', () => {
  const source = readFileSync('src/desktop/main.ts', 'utf8');
  assert.match(
    source,
    /function reapplyMainCanvasViewport\(view: WebContentsView\): void \{[\s\S]*?d06Key = undefined;[\s\S]*?setBounds\(\);[\s\S]*?\}/u,
    '应提供 reapplyMainCanvasViewport 清空 d06Key 并重新应用 setBounds',
  );
  assert.match(
    source,
    /view\.webContents\.on\('did-navigate',[\s\S]*?reapplyMainCanvasViewport\(view\);[\s\S]*?\}\);/u,
    'did-navigate 后应重新应用画布视口仿真（覆盖切页与 BFCache 前进/后退）',
  );
  assert.match(
    source,
    /view\.webContents\.on\('dom-ready',[\s\S]*?reapplyMainCanvasViewport\(view\);[\s\S]*?\}\);/u,
    'dom-ready 时应尽早重新应用画布视口仿真以减少首帧闪动',
  );
  assert.match(
    source,
    /view\.webContents\.on\('did-finish-load',[\s\S]*?reapplyMainCanvasViewport\(view\);[\s\S]*?\}\);/u,
    'did-finish-load 后应无条件兜底重新应用画布视口仿真，不得漏掉工作台默认适应窗口状态',
  );
  assert.doesNotMatch(
    source,
    /if \(productSurface === 'present' \|\| workbenchZoomScale !== null \|\| workbenchPanX !== 0 \|\| workbenchPanY !== 0\)/u,
    '不应再使用仅限演示模式或自定义缩放平移的残缺条件限制视口重设',
  );
});
