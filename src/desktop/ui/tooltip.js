/**
 * 统一现代全局 Tooltip 控制器（方案 C 原生轻透质感 · 单例浮层）。
 * - 声明式属性：data-tooltip（主文案）、data-tooltip-kbd（可选快捷键键帽）、data-tooltip-pos（可选 top|bottom|left|right|auto）
 * - 80ms 悬停防误触延迟 + 热切换平滑跟随 + 键盘 :focus-visible 呼出
 * - 自动避让 Electron 原生 WebContentsView 画布（.c-canvas），绝不被画布裁切
 */
import { h } from './dom.js';

export const TOOLTIP_SHOW_DELAY_MS = 80;
export const TOOLTIP_WARM_WINDOW_MS = 260;
export const TOOLTIP_GAP = 7;
export const TOOLTIP_MARGIN = 8;

const VALID_POSITIONS = new Set(['top', 'bottom', 'left', 'right']);

function normalizeRect(rect) {
  if (!rect) return null;
  const left = Number(rect.left);
  const top = Number(rect.top);
  const width = Number(rect.width ?? (Number(rect.right) - left));
  const height = Number(rect.height ?? (Number(rect.bottom) - top));
  if (!Number.isFinite(left) || !Number.isFinite(top) || !(width > 0) || !(height > 0)) {
    return null;
  }
  const right = Number.isFinite(Number(rect.right)) ? Number(rect.right) : left + width;
  const bottom = Number.isFinite(Number(rect.bottom)) ? Number(rect.bottom) : top + height;
  return { left, top, right, bottom, width, height };
}

function rectsOverlap(a, b, pad = 2) {
  if (!a || !b) return false;
  return !(
    a.right <= b.left - pad
    || a.left >= b.right + pad
    || a.bottom <= b.top - pad
    || a.top >= b.bottom + pad
  );
}

function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * 纯函数：计算 Tooltip 最佳安全坐标与弹出方向。
 * 优先满足：1) 不与 Electron 原生画布 canvasRect 重叠；2) 完整落于视口内且不遮挡目标元素；3) 遵循首选方向。
 */
export function computeTooltipPosition({
  targetRect,
  tipWidth,
  tipHeight,
  viewportWidth = 1440,
  viewportHeight = 900,
  preferredPos = '',
  canvasRect = null,
  gap = TOOLTIP_GAP,
  margin = TOOLTIP_MARGIN,
}) {
  const target = normalizeRect(targetRect) || { left: 0, top: 0, right: 28, bottom: 28, width: 28, height: 28 };
  const canvas = normalizeRect(canvasRect);
  const w = Math.max(24, Number(tipWidth) || 88);
  const hVal = Math.max(20, Number(tipHeight) || 26);
  const vw = Math.max(200, Number(viewportWidth) || 1440);
  const vh = Math.max(200, Number(viewportHeight) || 900);

  const pref = VALID_POSITIONS.has(preferredPos) ? preferredPos : '';
  const isNearTop = target.top < 54;
  const isAboveCanvas = Boolean(canvas && target.bottom <= canvas.top + 6);
  const isBelowCanvas = Boolean(canvas && target.top >= canvas.bottom - 6);

  let defaultOrder;
  if (isBelowCanvas) {
    defaultOrder = ['bottom', 'right', 'left', 'top'];
  } else if (isAboveCanvas) {
    defaultOrder = ['bottom', 'right', 'left', 'top'];
  } else if (isNearTop) {
    defaultOrder = ['bottom', 'right', 'left', 'top'];
  } else {
    defaultOrder = ['top', 'bottom', 'right', 'left'];
  }

  const order = pref
    ? [pref, ...defaultOrder.filter((dir) => dir !== pref)]
    : defaultOrder;

  const evaluate = (dir) => {
    let rawLeft;
    let rawTop;
    if (dir === 'top') {
      rawLeft = target.left + (target.width - w) / 2;
      rawTop = target.top - hVal - gap;
    } else if (dir === 'bottom') {
      rawLeft = target.left + (target.width - w) / 2;
      rawTop = target.bottom + gap;
    } else if (dir === 'right') {
      rawLeft = target.right + gap;
      rawTop = target.top + (target.height - hVal) / 2;
    } else {
      rawLeft = target.left - w - gap;
      rawTop = target.top + (target.height - hVal) / 2;
    }

    const fitsUnclamped = (
      rawLeft >= margin
      && rawLeft + w <= vw - margin
      && rawTop >= margin
      && rawTop + hVal <= vh - margin
    );

    let left = clamp(rawLeft, margin, vw - w - margin);
    let top = clamp(rawTop, margin, vh - hVal - margin);

    // 若目标位于顶栏且在左右同高弹出，确保不向下越界进入原生画布
    if (canvas && isAboveCanvas && (dir === 'left' || dir === 'right')) {
      const safeMaxTop = Math.min(vh - hVal - margin, canvas.top - hVal - 2);
      if (safeMaxTop >= margin) {
        top = clamp(top, margin, safeMaxTop);
      }
    }
    // 若目标位于底栏且在左右同高弹出，确保不向上越界进入原生画布
    if (canvas && isBelowCanvas && (dir === 'left' || dir === 'right')) {
      const safeMinTop = Math.max(margin, canvas.bottom + 2);
      if (safeMinTop <= vh - hVal - margin) {
        top = clamp(top, safeMinTop, vh - hVal - margin);
      }
    }

    const tipBox = { left, top, right: left + w, bottom: top + hVal };
    const overlapsCanvas = canvas ? rectsOverlap(tipBox, canvas, 2) : false;
    const overlapsTarget = rectsOverlap(tipBox, target, 0);

    // 综合得分：避开原生画布 > 不遮挡目标 > 原生空间充足 > 方向优先级
    const score = (
      (overlapsCanvas ? 0 : 1000)
      + (overlapsTarget ? 0 : 200)
      + (fitsUnclamped ? 60 : 0)
      + (order.length - order.indexOf(dir)) * 10
    );

    return {
      left: Math.round(left),
      top: Math.round(top),
      placement: dir,
      avoidsCanvas: !overlapsCanvas,
      fitsViewport: fitsUnclamped,
      score,
    };
  };

  let best = evaluate(order[0]);
  for (let i = 1; i < order.length; i += 1) {
    const candidate = evaluate(order[i]);
    if (candidate.score > best.score) best = candidate;
  }

  return {
    left: best.left,
    top: best.top,
    placement: best.placement,
    avoidsCanvas: best.avoidsCanvas,
  };
}

/**
 * 辅助方法：为元素挂载声明式 Tooltip，并清除原生 title 防止双弹。
 */
export function setTooltip(el, text, { kbd = '', pos = '', keepTitle = false } = {}) {
  if (!el) return el;
  const label = String(text ?? '').trim();
  if (label) {
    el.setAttribute('data-tooltip', label);
    if (!keepTitle) el.removeAttribute?.('title');
  } else {
    el.removeAttribute?.('data-tooltip');
  }
  const shortcut = String(kbd ?? '').trim();
  if (shortcut) el.setAttribute('data-tooltip-kbd', shortcut);
  else el.removeAttribute?.('data-tooltip-kbd');
  if (VALID_POSITIONS.has(pos)) el.setAttribute('data-tooltip-pos', pos);
  else if (pos === 'auto') el.setAttribute('data-tooltip-pos', 'auto');
  else el.removeAttribute?.('data-tooltip-pos');
  return el;
}

/**
 * 立即隐藏当前全局 Tooltip 浮层（安全无副作用）。
 */
export function hideTooltip() {
  activeInstance?.hide?.();
}

function findActiveCanvasRect(doc) {
  if (!doc?.querySelectorAll) return null;
  const candidates = doc.querySelectorAll('.c-workbench-view .c-canvas, .c-recording-stage .c-canvas');
  for (const el of candidates) {
    if (!el || el.hidden) continue;
    if (el.closest?.('[hidden]') || el.closest?.('.c-is-no-project')) continue;
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const normalized = normalizeRect(rect);
    if (normalized) return normalized;
  }
  return null;
}

function ensureOverlayHost(doc) {
  let host = doc.querySelector?.('.c-ui[data-c-ui-overlays]');
  if (!host) {
    const uiRoot = doc.querySelector?.('.c-ui');
    if (uiRoot) return uiRoot;
    host = h('div', {
      class: 'c-ui',
      dataset: { cUiOverlays: '' },
      style: { position: 'fixed', inset: '0', width: '0', height: '0', pointerEvents: 'none', background: 'transparent', zIndex: '135' },
    });
    doc.body?.append?.(host);
  }
  const activeTheme = doc.documentElement?.dataset?.theme || doc.querySelector?.('.c-ui:not([data-c-ui-overlays])')?.dataset?.theme;
  if (activeTheme && host.dataset) host.dataset.theme = activeTheme;
  return host;
}

function matchesFocusVisible(el) {
  if (!el || typeof el.matches !== 'function') return true;
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

let activeInstance = null;

/**
 * 在文档上挂载全局单例现代 Tooltip 底座（重复调用幂等，返回控制器）。
 */
export function installGlobalTooltip({
  doc = globalThis.document,
  win = globalThis.window,
  showDelayMs = TOOLTIP_SHOW_DELAY_MS,
  warmWindowMs = TOOLTIP_WARM_WINDOW_MS,
} = {}) {
  if (activeInstance && activeInstance._doc === doc && activeInstance._win === win) {
    return activeInstance;
  }
  if (!doc || !win) {
    return {
      show: () => {},
      hide: () => {},
      updatePosition: () => {},
      destroy: () => {},
      getElement: () => null,
    };
  }

  let tipEl = null;
  let currentTarget = null;
  let showTimer = null;
  let visible = false;
  let lastHiddenAt = 0;
  let lastInteractionKeyboard = false;
  let destroyed = false;

  const clearTimer = () => {
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const ensureTipEl = () => {
    const host = ensureOverlayHost(doc);
    if (!tipEl || !tipEl.isConnected) {
      const existing = host?.querySelector?.('.c-tooltip');
      if (existing) {
        tipEl = existing;
      } else {
        tipEl = h('div', {
          class: 'c-tooltip',
          role: 'tooltip',
          'aria-hidden': 'true',
          dataset: { tooltipSingleton: '' },
        });
        host?.append?.(tipEl);
      }
    }
    const activeTheme = doc.documentElement?.dataset?.theme || doc.querySelector?.('.c-ui:not([data-c-ui-overlays])')?.dataset?.theme;
    if (activeTheme && host?.dataset) host.dataset.theme = activeTheme;
    return tipEl;
  };

  const renderContent = (el, text, kbd) => {
    const children = [h('span', { class: 'c-tooltip-label', text })];
    if (kbd) {
      children.push(h('kbd', { class: 'c-tooltip-kbd', text: kbd }));
    }
    el.replaceChildren(...children);
  };

  const positionFor = (target) => {
    if (!tipEl || !target || typeof target.getBoundingClientRect !== 'function') return;
    const targetRect = target.getBoundingClientRect();
    const tipRect = typeof tipEl.getBoundingClientRect === 'function' ? tipEl.getBoundingClientRect() : null;
    const labelLen = (target.getAttribute?.('data-tooltip') || '').length;
    const kbdLen = (target.getAttribute?.('data-tooltip-kbd') || '').length;
    const fallbackWidth = Math.max(48, Math.min(280, labelLen * 11 + (kbdLen ? kbdLen * 8 + 20 : 0) + 18));
    const tipWidth = tipRect && tipRect.width > 0 ? tipRect.width : fallbackWidth;
    const tipHeight = tipRect && tipRect.height > 0 ? tipRect.height : 26;
    const pos = computeTooltipPosition({
      targetRect,
      tipWidth,
      tipHeight,
      viewportWidth: win.innerWidth || 1440,
      viewportHeight: win.innerHeight || 900,
      preferredPos: target.getAttribute?.('data-tooltip-pos') || '',
      canvasRect: findActiveCanvasRect(doc),
    });
    tipEl.style.left = `${pos.left}px`;
    tipEl.style.top = `${pos.top}px`;
    tipEl.setAttribute('data-placement', pos.placement);
    if (tipEl.dataset) tipEl.dataset.avoidsCanvas = String(pos.avoidsCanvas);
  };

  const showNow = (target) => {
    if (destroyed || !target || target.isConnected === false) return;
    const text = (target.getAttribute?.('data-tooltip') || '').trim();
    if (!text) {
      hide(true);
      return;
    }
    // 防止残留原生 title 导致浏览器与自定义 Tooltip 双弹
    if (target.getAttribute?.('title')) {
      target.removeAttribute?.('title');
    }
    const kbd = (target.getAttribute?.('data-tooltip-kbd') || '').trim();
    const el = ensureTipEl();
    currentTarget = target;
    renderContent(el, text, kbd);
    positionFor(target);
    el.classList.add('c-show');
    el.setAttribute('aria-hidden', 'false');
    visible = true;
  };

  const scheduleShow = (target, immediate = false) => {
    if (destroyed || !target) return;
    clearTimer();
    const text = (target.getAttribute?.('data-tooltip') || '').trim();
    if (!text) return;
    const now = Date.now();
    const isWarm = visible || (lastHiddenAt > 0 && now - lastHiddenAt <= warmWindowMs);
    if (immediate || isWarm || showDelayMs <= 0) {
      showNow(target);
      return;
    }
    currentTarget = target;
    showTimer = setTimeout(() => {
      showTimer = null;
      if (currentTarget === target) showNow(target);
    }, showDelayMs);
    showTimer?.unref?.();
  };

  const hide = (immediate = false) => {
    clearTimer();
    if (visible) lastHiddenAt = Date.now();
    visible = false;
    currentTarget = null;
    if (tipEl) {
      tipEl.classList.remove('c-show');
      tipEl.setAttribute('aria-hidden', 'true');
      if (immediate) {
        tipEl.style.left = '-9999px';
        tipEl.style.top = '-9999px';
      }
    }
  };

  const resolveTooltipTarget = (node) => {
    if (!node || typeof node.closest !== 'function') return null;
    const hit = node.closest('[data-tooltip]');
    if (!hit) return null;
    const text = (hit.getAttribute?.('data-tooltip') || '').trim();
    return text ? hit : null;
  };

  const onPointerOver = (event) => {
    lastInteractionKeyboard = false;
    const target = resolveTooltipTarget(event.target);
    if (!target) {
      if (currentTarget) hide();
      return;
    }
    if (target === currentTarget) {
      if (visible) positionFor(target);
      if (visible || showTimer !== null) return;
    }
    scheduleShow(target, false);
  };

  const onPointerOut = (event) => {
    if (!currentTarget) return;
    const related = event.relatedTarget;
    if (related && currentTarget.contains?.(related)) return;
    const nextTarget = resolveTooltipTarget(related);
    if (nextTarget && nextTarget !== currentTarget) {
      scheduleShow(nextTarget, false);
      return;
    }
    hide();
  };

  const onPointerDown = () => {
    lastInteractionKeyboard = false;
    hide();
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      hide();
      return;
    }
    if (event.key === 'Tab' || event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      lastInteractionKeyboard = true;
    }
  };

  const onFocusIn = (event) => {
    const target = resolveTooltipTarget(event.target);
    if (!target) {
      if (currentTarget) hide();
      return;
    }
    if (lastInteractionKeyboard || matchesFocusVisible(target)) {
      scheduleShow(target, true);
    }
  };

  const onFocusOut = () => {
    hide();
  };

  const onScrollOrResize = () => {
    if (visible && currentTarget) hide();
  };

  const onRouteChange = () => hide(true);

  doc.addEventListener?.('pointerover', onPointerOver, true);
  doc.addEventListener?.('pointerout', onPointerOut, true);
  doc.addEventListener?.('mouseover', onPointerOver, true);
  doc.addEventListener?.('mouseout', onPointerOut, true);
  doc.addEventListener?.('pointerdown', onPointerDown, true);
  doc.addEventListener?.('keydown', onKeyDown, true);
  doc.addEventListener?.('focusin', onFocusIn, true);
  doc.addEventListener?.('focusout', onFocusOut, true);
  doc.addEventListener?.('scroll', onScrollOrResize, true);
  win.addEventListener?.('resize', onScrollOrResize);
  win.addEventListener?.('blur', onRouteChange);
  win.addEventListener?.('stonemark:route', onRouteChange);

  const controller = {
    _doc: doc,
    _win: win,
    show: (target, immediate = true) => scheduleShow(target, immediate),
    hide: () => hide(true),
    updatePosition: () => { if (visible && currentTarget) positionFor(currentTarget); },
    getElement: () => tipEl,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      hide(true);
      tipEl?.remove?.();
      tipEl = null;
      doc.removeEventListener?.('pointerover', onPointerOver, true);
      doc.removeEventListener?.('pointerout', onPointerOut, true);
      doc.removeEventListener?.('mouseover', onPointerOver, true);
      doc.removeEventListener?.('mouseout', onPointerOut, true);
      doc.removeEventListener?.('pointerdown', onPointerDown, true);
      doc.removeEventListener?.('keydown', onKeyDown, true);
      doc.removeEventListener?.('focusin', onFocusIn, true);
      doc.removeEventListener?.('focusout', onFocusOut, true);
      doc.removeEventListener?.('scroll', onScrollOrResize, true);
      win.removeEventListener?.('resize', onScrollOrResize);
      win.removeEventListener?.('blur', onRouteChange);
      win.removeEventListener?.('stonemark:route', onRouteChange);
      if (activeInstance === controller) activeInstance = null;
    },
  };

  activeInstance = controller;
  return controller;
}

/** 统一别名导出（等价于 installGlobalTooltip）。 */
export const installTooltips = installGlobalTooltip;
