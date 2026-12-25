/**
 * StoneMark 统一下拉选择框与毛玻璃弹出菜单组件（方案 C 亮/暗双主题）。
 * - 双层同步架构：完整保留原生 <select>（id、name、data 属性、options、value、change），同时提供一致的触发器与毛玻璃弹层。
 * - Portal 挂载于主 .c-ui 根内 .c-dropdown-portal，天然继承 data-theme 与 installDomAutoTranslator 自动双语翻译。
 * - 支持视口边界翻转（flip）、左右钳位（shift）、动态 maxHeight、全局互斥、完整键盘导航与轻量化 Mock DOM 防御。
 */
import { h } from './dom.js';
import { iconEl } from './icons.js';
import { onLocaleChange, translateText } from './i18n.js';

const VALID_SIZES = new Set(['xs', 'sm', 'md']);
const VALID_PLACEMENTS = new Set(['bottom-start', 'bottom-end', 'top-start', 'top-end']);
const DEFAULT_GAP = 6;
const DEFAULT_MARGIN = 8;
const DEFAULT_MAX_HEIGHT = 320;
const MIN_FLIP_SPACE = 160;

/** 当前打开的所有统一下拉/弹出菜单实例，用于全局互斥。 */
const activeDropdowns = new Set();

let idCounter = 0;
function nextUid(prefix = 'c-dd') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

function normalizeRect(rect) {
  if (!rect) return null;
  const left = Number(rect.left);
  const top = Number(rect.top);
  const width = Number(rect.width ?? (Number(rect.right) - left));
  const height = Number(rect.height ?? (Number(rect.bottom) - top));
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  const safeW = Number.isFinite(width) && width > 0 ? width : 0;
  const safeH = Number.isFinite(height) && height > 0 ? height : 0;
  const right = Number.isFinite(Number(rect.right)) && safeW > 0 ? Number(rect.right) : left + safeW;
  const bottom = Number.isFinite(Number(rect.bottom)) && safeH > 0 ? Number(rect.bottom) : top + safeH;
  return { left, top, right, bottom, width: safeW, height: safeH };
}

function safeBoundingRect(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  try {
    return normalizeRect(el.getBoundingClientRect());
  } catch {
    return null;
  }
}

function getViewportSize() {
  const win = globalThis.window;
  const docEl = globalThis.document?.documentElement;
  const width = Number(win?.innerWidth) || Number(docEl?.clientWidth) || 1440;
  const height = Number(win?.innerHeight) || Number(docEl?.clientHeight) || 900;
  return {
    width: Math.max(240, width),
    height: Math.max(200, height),
  };
}

function dispatchNativeEvent(target, type) {
  if (!target || typeof target.dispatchEvent !== 'function') return;
  let ev;
  try {
    ev = typeof Event === 'function' ? new Event(type, { bubbles: true }) : { type, bubbles: true, target };
  } catch {
    ev = { type, bubbles: true, target };
  }
  try {
    if (!ev.target) ev.target = target;
  } catch { /* 原生 Event.target 为只读，由 dispatchEvent 自动填充 */ }
  target.dispatchEvent(ev);
}

function nodeContains(container, target) {
  if (!container || !target) return false;
  if (container === target) return true;
  if (typeof container.contains === 'function') {
    try {
      return Boolean(container.contains(target));
    } catch { /* fallback below */ }
  }
  let cur = target?.parentNode;
  while (cur) {
    if (cur === container) return true;
    cur = cur.parentNode;
  }
  return false;
}

/**
 * 关闭其他已展开的统一下拉或弹出菜单。
 * @param {object|null} [except=null]
 */
export function closeAllDropdowns(except = null) {
  for (const ctrl of [...activeDropdowns]) {
    if (ctrl && ctrl !== except) {
      ctrl.close({ restoreFocus: false });
    }
  }
}

/**
 * 纯函数：计算浮层在视口内的最佳定位（自动上下翻转、左右防溢出钳位与动态 maxHeight）。
 */
export function computeFloatingPosition({
  triggerRect,
  menuWidth = 180,
  menuHeight = 200,
  viewportWidth = 1440,
  viewportHeight = 900,
  preferredPlacement = 'bottom-start',
  matchTriggerWidth = false,
  minWidth = 0,
  gap = DEFAULT_GAP,
  margin = DEFAULT_MARGIN,
  maxMenuHeight = DEFAULT_MAX_HEIGHT,
} = {}) {
  const vw = Math.max(240, Number(viewportWidth) || 1440);
  const vh = Math.max(200, Number(viewportHeight) || 900);
  const safeGap = Number.isFinite(Number(gap)) ? Number(gap) : DEFAULT_GAP;
  const safeMargin = Number.isFinite(Number(margin)) ? Number(margin) : DEFAULT_MARGIN;
  const maxCap = Math.max(120, Number(maxMenuHeight) || DEFAULT_MAX_HEIGHT);
  const placement = VALID_PLACEMENTS.has(preferredPlacement) ? preferredPlacement : 'bottom-start';
  const [rawDir, rawAlign] = placement.split('-');

  const trigger = normalizeRect(triggerRect) || {
    left: safeMargin,
    top: safeMargin,
    right: safeMargin + 140,
    bottom: safeMargin + 30,
    width: 140,
    height: 30,
  };

  const maxAvailWidth = Math.max(140, vw - safeMargin * 2);
  const computedMinWidth = Math.min(
    maxAvailWidth,
    Math.max(
      Number(minWidth) || 0,
      matchTriggerWidth && trigger.width > 0 ? Math.ceil(trigger.width) : 0,
    ),
  );
  const width = Math.min(
    maxAvailWidth,
    Math.max(computedMinWidth, Number(menuWidth) || 0, 148),
  );

  const spaceBelow = Math.max(0, vh - trigger.bottom - safeGap - safeMargin);
  const spaceAbove = Math.max(0, trigger.top - safeGap - safeMargin);
  const estHeight = Math.max(40, Math.min(Number(menuHeight) || 200, maxCap));
  const minNeeded = Math.min(estHeight, MIN_FLIP_SPACE);

  let dir = rawDir;
  if (rawDir === 'bottom' && spaceBelow < minNeeded && spaceAbove > spaceBelow) {
    dir = 'top';
  } else if (rawDir === 'top' && spaceAbove < minNeeded && spaceBelow > spaceAbove) {
    dir = 'bottom';
  }

  const availVertical = dir === 'top' ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(104, Math.min(maxCap, Math.floor(availVertical || maxCap)));
  const renderedHeight = Math.min(estHeight, maxHeight);

  const rawLeft = rawAlign === 'end' ? trigger.right - width : trigger.left;
  const left = Math.round(clamp(rawLeft, safeMargin, Math.max(safeMargin, vw - safeMargin - width)));

  let rawTop;
  if (dir === 'top') {
    rawTop = trigger.top - safeGap - renderedHeight;
  } else {
    rawTop = trigger.bottom + safeGap;
  }
  const top = Math.round(clamp(rawTop, safeMargin, Math.max(safeMargin, vh - safeMargin - renderedHeight)));

  return {
    left,
    top,
    width: Math.round(width),
    minWidth: Math.round(computedMinWidth),
    maxHeight,
    placement: `${dir}-${rawAlign}`,
    rect: {
      left,
      top,
      right: left + Math.round(width),
      bottom: top + Math.round(renderedHeight),
      width: Math.round(width),
      height: Math.round(renderedHeight),
    },
  };
}

/**
 * 查找或创建位于主 .c-ui 根容器内的下拉弹层 Portal 宿主。
 * 放在主 .c-ui 内可同时继承亮/暗主题 Token 与 installDomAutoTranslator 自动双语翻译。
 */
export function getDropdownPortalHost(anchorEl = null) {
  const doc = globalThis.document;
  if (!doc) return null;

  let uiRoot = null;
  if (anchorEl && typeof anchorEl.closest === 'function') {
    const candidate = anchorEl.closest('.c-ui');
    if (candidate && !candidate.hasAttribute?.('data-c-ui-overlays')) {
      uiRoot = candidate;
    }
  }
  if (!uiRoot && typeof doc.querySelectorAll === 'function') {
    const allUi = [...(doc.querySelectorAll('.c-ui') || [])];
    uiRoot = allUi.find((el) => !el.hasAttribute?.('data-c-ui-overlays')) || allUi[0] || null;
  }
  const mountRoot = uiRoot || doc.body;
  if (!mountRoot) return null;

  let portal = null;
  if (typeof mountRoot.querySelector === 'function') {
    portal = mountRoot.querySelector('[data-dropdown-portal]');
  }
  if (!portal) {
    portal = h('div', {
      class: 'c-dropdown-portal',
      dataset: { dropdownPortal: '' },
    });
    mountRoot.append(portal);
  }
  return portal;
}

function renderIconNode(icon, className, size = 13) {
  if (!icon) return null;
  if (typeof icon === 'string') return iconEl(icon, { className, size });
  return icon;
}

function buildOptionElement(item, { role, isSelected, isFocused, index, onPick, onHover }) {
  const optionRole = role === 'listbox'
    ? 'option'
    : (item.checked !== undefined || item.selected !== undefined ? 'menuitemradio' : 'menuitem');
  const checked = Boolean(isSelected ?? item.selected ?? item.checked);
  const disabled = Boolean(item.disabled);
  const labelText = translateText(String(item.label ?? ''));
  const metaText = item.meta != null && item.meta !== '' ? translateText(String(item.meta)) : '';

  const mainChildren = [];
  if (item.icon) {
    mainChildren.push(renderIconNode(item.icon, 'c-dropdown-option-icon', 14));
  }
  mainChildren.push(h('span', { class: 'c-dropdown-option-text', text: labelText }));

  const rightChildren = [];
  if (metaText) {
    rightChildren.push(h('span', { class: 'c-dropdown-option-meta', text: metaText }));
  }
  if (item.shortcut) {
    rightChildren.push(h('kbd', { class: 'c-dropdown-option-kbd', text: String(item.shortcut) }));
  }
  if (checked && item.showCheck !== false) {
    rightChildren.push(iconEl('check', { className: 'c-dropdown-option-check', size: 13 }));
  }

  const cls = [
    'c-dropdown-option',
    checked ? 'c-is-selected' : '',
    isFocused ? 'c-is-active' : '',
    item.danger ? 'c-is-danger' : '',
    item.className || '',
  ].filter(Boolean).join(' ');

  const attrs = {
    type: 'button',
    class: cls,
    role: optionRole,
    disabled,
    tabindex: '-1',
    dataset: {
      dropdownOption: String(item.value ?? item.id ?? index),
      dropdownIndex: String(index),
      ...(item.dataset || {}),
    },
    onClick: (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (disabled) return;
      onPick(item, event);
    },
    onMouseenter: () => {
      if (!disabled) onHover(index);
    },
  };
  if (optionRole === 'option') attrs['aria-selected'] = String(checked);
  else if (optionRole === 'menuitemradio') attrs['aria-checked'] = String(checked);
  if (item.tooltip) attrs['data-tooltip'] = translateText(String(item.tooltip));

  const children = [h('span', { class: 'c-dropdown-option-main' }, mainChildren)];
  if (rightChildren.length) {
    children.push(h('span', { class: 'c-dropdown-option-end' }, rightChildren));
  }
  return h('button', attrs, children);
}

/**
 * 通用毛玻璃弹出菜单控制器（支持命令菜单、单选菜单与列表选择弹层）。
 */
export function createPopoverMenu({
  trigger = null,
  items = [],
  role = 'menu',
  ariaLabel = '',
  className = '',
  menuDataset = null,
  placement = 'bottom-start',
  minWidth = 0,
  matchTriggerWidth = false,
  maxHeight = DEFAULT_MAX_HEIGHT,
  gap = DEFAULT_GAP,
  margin = DEFAULT_MARGIN,
  portal = true,
  container = null,
  emptyText = '暂无可选项',
  onSelect = null,
  onOpenChange = null,
  onBoundsChange = null,
} = {}) {
  const menuId = nextUid('c-dd-menu');
  let menuEl = null;
  let cleanupListeners = null;
  let activeIndex = -1;
  let actionItems = [];
  let optionNodes = [];
  let destroyed = false;

  const resolveItems = () => {
    const raw = typeof items === 'function' ? items() : items;
    return Array.isArray(raw) ? raw : [];
  };

  const syncTriggerAria = (opened) => {
    if (!trigger) return;
    trigger.setAttribute?.('aria-expanded', String(Boolean(opened)));
    trigger.classList?.toggle?.('c-open', Boolean(opened));
    if (opened) trigger.setAttribute?.('aria-controls', menuId);
    else trigger.removeAttribute?.('aria-controls');
  };

  const findNextEnabledIndex = (startIndex, delta) => {
    if (!actionItems.length) return -1;
    const total = actionItems.length;
    for (let step = 0; step < total; step += 1) {
      const idx = (startIndex + delta * step + total * 2) % total;
      if (!actionItems[idx]?.disabled) return idx;
    }
    return -1;
  };

  const setActiveIndex = (nextIndex, { scroll = true } = {}) => {
    if (nextIndex < 0 || nextIndex >= optionNodes.length) return;
    if (actionItems[nextIndex]?.disabled) return;
    if (activeIndex >= 0 && optionNodes[activeIndex]) {
      optionNodes[activeIndex].classList?.remove?.('c-is-active');
    }
    activeIndex = nextIndex;
    const node = optionNodes[activeIndex];
    if (node) {
      node.classList?.add?.('c-is-active');
      if (scroll && typeof node.scrollIntoView === 'function') {
        try { node.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ }
      }
    }
  };

  const reposition = () => {
    if (!menuEl) return null;
    if (!portal) {
      const rect = safeBoundingRect(menuEl);
      onBoundsChange?.(rect);
      return rect;
    }
    const triggerRect = safeBoundingRect(trigger);
    const { width: vw, height: vh } = getViewportSize();
    const measured = safeBoundingRect(menuEl);
    const estHeight = measured && measured.height > 0
      ? measured.height
      : Math.min(maxHeight, Math.max(44, actionItems.length * 32 + 12));
    const estWidth = measured && measured.width > 0 ? measured.width : 0;

    const pos = computeFloatingPosition({
      triggerRect,
      menuWidth: estWidth,
      menuHeight: estHeight,
      viewportWidth: vw,
      viewportHeight: vh,
      preferredPlacement: placement,
      matchTriggerWidth,
      minWidth,
      gap,
      margin,
      maxMenuHeight: maxHeight,
    });

    if (menuEl.style) {
      menuEl.style.position = 'fixed';
      menuEl.style.left = `${pos.left}px`;
      menuEl.style.top = `${pos.top}px`;
      menuEl.style.right = 'auto';
      menuEl.style.bottom = 'auto';
      menuEl.style.maxHeight = `${pos.maxHeight}px`;
      if (pos.minWidth > 0) menuEl.style.minWidth = `${pos.minWidth}px`;
    }
    if (menuEl.dataset) menuEl.dataset.placement = pos.placement;
    onBoundsChange?.(pos.rect);
    return pos.rect;
  };

  const close = ({ restoreFocus = false } = {}) => {
    if (!menuEl) return;
    if (cleanupListeners) {
      cleanupListeners();
      cleanupListeners = null;
    }
    menuEl.remove?.();
    menuEl = null;
    activeIndex = -1;
    actionItems = [];
    optionNodes = [];
    activeDropdowns.delete(controller);
    syncTriggerAria(false);
    onBoundsChange?.(null);
    onOpenChange?.(false, null);
    if (restoreFocus && trigger && trigger.isConnected !== false) {
      trigger.focus?.();
    }
  };

  const pickItem = (item, event) => {
    if (!item || item.disabled) return;
    close({ restoreFocus: true });
    item.onSelect?.(item, event);
    onSelect?.(item, event);
  };

  const open = ({ initialFocus = 'selected' } = {}) => {
    if (destroyed) return null;
    if (trigger?.disabled) return null;
    if (menuEl) {
      reposition();
      return menuEl;
    }

    closeAllDropdowns(controller);

    const rawItems = resolveItems();
    actionItems = [];
    optionNodes = [];

    const menuCls = ['c-dropdown-menu', 'c-popover-surface', className].filter(Boolean).join(' ');
    const menu = h('div', {
      id: menuId,
      class: menuCls,
      role,
      'aria-label': ariaLabel ? translateText(ariaLabel) : undefined,
      dataset: {
        dropdownMenu: '',
        ...(menuDataset || {}),
      },
    });

    let selectedActionIndex = -1;
    for (const entry of rawItems) {
      if (!entry) continue;
      if (entry.type === 'separator') {
        menu.append(h('div', { class: 'c-dropdown-sep', role: 'separator' }));
        continue;
      }
      if (entry.type === 'group') {
        menu.append(h('div', { class: 'c-dropdown-group-label', text: translateText(String(entry.label ?? '')) }));
        continue;
      }
      const idx = actionItems.length;
      actionItems.push(entry);
      const isSelected = Boolean(entry.selected ?? entry.checked);
      if (isSelected && selectedActionIndex < 0 && !entry.disabled) {
        selectedActionIndex = idx;
      }
      const btn = buildOptionElement(entry, {
        role,
        isSelected,
        isFocused: false,
        index: idx,
        onPick: pickItem,
        onHover: (hoveredIdx) => setActiveIndex(hoveredIdx, { scroll: false }),
      });
      optionNodes.push(btn);
      menu.append(btn);
    }

    if (!actionItems.length) {
      menu.append(h('div', { class: 'c-dropdown-empty', text: translateText(emptyText) }));
    }

    const mountTarget = portal ? (getDropdownPortalHost(trigger) || container || globalThis.document?.body) : (container || trigger?.parentNode);
    if (!mountTarget) return null;
    mountTarget.append(menu);
    menuEl = menu;
    activeDropdowns.add(controller);
    syncTriggerAria(true);

    let targetIndex = -1;
    if (initialFocus === 'first') {
      targetIndex = findNextEnabledIndex(0, 1);
    } else if (initialFocus === 'last') {
      targetIndex = findNextEnabledIndex(actionItems.length - 1, -1);
    } else if (selectedActionIndex >= 0) {
      targetIndex = selectedActionIndex;
    } else {
      targetIndex = findNextEnabledIndex(0, 1);
    }
    if (targetIndex >= 0) setActiveIndex(targetIndex, { scroll: true });

    const rect = reposition();
    onOpenChange?.(true, rect);

    const onWheelStop = (event) => {
      event.stopPropagation?.();
    };
    const onDocPointerDown = (event) => {
      const target = event?.target;
      if (nodeContains(menu, target) || nodeContains(trigger, target)) return;
      close({ restoreFocus: false });
    };
    const onDocKeyDown = (event) => {
      if (!menuEl) return;
      const key = event?.key;
      if (key === 'Escape') {
        event.preventDefault?.();
        event.stopPropagation?.();
        close({ restoreFocus: true });
        return;
      }
      if (key === 'Tab') {
        close({ restoreFocus: false });
        return;
      }
      if (!actionItems.length) return;
      if (key === 'ArrowDown') {
        event.preventDefault?.();
        event.stopPropagation?.();
        const next = activeIndex < 0 ? findNextEnabledIndex(0, 1) : findNextEnabledIndex(activeIndex + 1, 1);
        setActiveIndex(next);
      } else if (key === 'ArrowUp') {
        event.preventDefault?.();
        event.stopPropagation?.();
        const prev = activeIndex < 0 ? findNextEnabledIndex(actionItems.length - 1, -1) : findNextEnabledIndex(activeIndex - 1, -1);
        setActiveIndex(prev);
      } else if (key === 'Home') {
        event.preventDefault?.();
        event.stopPropagation?.();
        setActiveIndex(findNextEnabledIndex(0, 1));
      } else if (key === 'End') {
        event.preventDefault?.();
        event.stopPropagation?.();
        setActiveIndex(findNextEnabledIndex(actionItems.length - 1, -1));
      } else if (key === 'Enter' || key === ' ') {
        if (activeIndex >= 0 && actionItems[activeIndex] && !actionItems[activeIndex].disabled) {
          event.preventDefault?.();
          event.stopPropagation?.();
          pickItem(actionItems[activeIndex], event);
        }
      }
    };
    const onWinResize = () => {
      reposition();
    };
    const onScrollReposition = (event) => {
      if (!menuEl) return;
      if (nodeContains(menuEl, event?.target)) return;
      reposition();
    };

    const doc = globalThis.document;
    const win = globalThis.window;
    menu.addEventListener?.('wheel', onWheelStop);
    doc?.addEventListener?.('pointerdown', onDocPointerDown, true);
    doc?.addEventListener?.('keydown', onDocKeyDown, true);
    win?.addEventListener?.('resize', onWinResize);
    win?.addEventListener?.('scroll', onScrollReposition, true);

    cleanupListeners = () => {
      menu.removeEventListener?.('wheel', onWheelStop);
      doc?.removeEventListener?.('pointerdown', onDocPointerDown, true);
      doc?.removeEventListener?.('keydown', onDocKeyDown, true);
      win?.removeEventListener?.('resize', onWinResize);
      win?.removeEventListener?.('scroll', onScrollReposition, true);
    };

    return menu;
  };

  const toggle = () => {
    if (menuEl) {
      close({ restoreFocus: false });
      return false;
    }
    return Boolean(open());
  };

  const destroy = () => {
    destroyed = true;
    close({ restoreFocus: false });
  };

  const controller = {
    open,
    close,
    toggle,
    isOpen: () => Boolean(menuEl),
    reposition,
    destroy,
    getMenuEl: () => menuEl,
  };

  return controller;
}

function collectSelectItems(nativeSelect, formatOption) {
  const result = [];
  const children = Array.from(nativeSelect?.children || nativeSelect?.options || []);
  const currentValue = String(nativeSelect?.value ?? '');
  let hasExplicitSelection = false;

  const pushOption = (opt) => {
    if (!opt || opt.tagName?.toUpperCase() !== 'OPTION') return;
    if (opt.hidden) return;
    const val = String(opt.value ?? '');
    const selected = val === currentValue;
    if (selected) hasExplicitSelection = true;
    const formatted = typeof formatOption === 'function' ? formatOption(opt) : null;
    const rawLabel = formatted?.label ?? opt.textContent ?? opt.text ?? val;
    result.push({
      type: 'item',
      value: val,
      label: String(rawLabel),
      meta: formatted?.meta ?? opt.dataset?.meta ?? '',
      icon: formatted?.icon ?? opt.dataset?.icon ?? null,
      disabled: Boolean(formatted?.disabled ?? opt.disabled),
      selected,
      optionEl: opt,
    });
  };

  for (const child of children) {
    const tag = child?.tagName?.toUpperCase();
    if (tag === 'OPTGROUP') {
      const groupLabel = child.getAttribute?.('label') || child.label || '';
      if (groupLabel) result.push({ type: 'group', label: groupLabel });
      for (const sub of Array.from(child.children || [])) pushOption(sub);
    } else if (tag === 'OPTION') {
      pushOption(child);
    }
  }

  if (!hasExplicitSelection) {
    const fallback = result.find((entry) => entry.type === 'item' && entry.optionEl?.selected)
      || result.find((entry) => entry.type === 'item' && !entry.disabled);
    if (fallback) fallback.selected = true;
  }

  return result;
}

/**
 * 渐进增强一个原生 <select>，外包统一触发按钮与毛玻璃弹层，同时完整保留原生 <select> DOM 与双向同步。
 */
export function enhanceSelect(nativeSelect, {
  size = 'md',
  icon = null,
  className = '',
  triggerClassName = '',
  menuClassName = '',
  placeholder = '请选择',
  tooltip = '',
  placement = 'bottom-start',
  matchTriggerWidth = true,
  minWidth = 0,
  maxHeight = 300,
  portal = true,
  emptyText = '暂无可选项',
  onOpenChange = null,
  onBoundsChange = null,
  formatOption = null,
  formatValue = null,
  wrapperDataset = null,
} = {}) {
  if (!nativeSelect) throw new Error('enhanceSelect requires a <select> element');

  const resolvedSize = VALID_SIZES.has(size) ? size : 'md';
  const rawTitle = nativeSelect.getAttribute?.('title') || '';
  const initialTooltip = tooltip || nativeSelect.getAttribute?.('data-tooltip') || rawTitle || '';
  if (rawTitle) nativeSelect.removeAttribute?.('title');

  const wrapperCls = [
    'c-dropdown',
    `c-dropdown-${resolvedSize}`,
    className,
  ].filter(Boolean).join(' ');

  const wrapper = h('div', {
    class: wrapperCls,
    dataset: {
      dropdown: '',
      dropdownSize: resolvedSize,
      ...(wrapperDataset || {}),
    },
  });

  // 保留原生 select 原有全部属性与监听，仅添加视觉隐藏类
  nativeSelect.classList?.add?.('c-dropdown-native');
  nativeSelect.setAttribute?.('tabindex', '-1');

  const labelEl = h('span', { class: 'c-dropdown-trigger-label' });
  const caretEl = iconEl('chevron-down', { className: 'c-dropdown-trigger-caret', size: 12 });
  const prefixIcon = renderIconNode(icon, 'c-dropdown-trigger-icon', resolvedSize === 'xs' ? 12 : 13);

  const triggerChildren = [prefixIcon, labelEl, caretEl].filter(Boolean);
  const ariaLabel = nativeSelect.getAttribute?.('aria-label') || '';
  const triggerBtn = h('button', {
    type: 'button',
    class: ['c-dropdown-trigger', triggerClassName].filter(Boolean).join(' '),
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
    ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
    ...(initialTooltip ? { 'data-tooltip': initialTooltip } : {}),
    dataset: { dropdownTrigger: '' },
  }, triggerChildren);

  // 若原生 select 已经在文档中，原地替换位置
  const parent = nativeSelect.parentNode;
  if (parent && typeof parent.insertBefore === 'function') {
    parent.insertBefore(wrapper, nativeSelect);
  }
  wrapper.append(nativeSelect, triggerBtn);

  const readSelectedOption = () => {
    const items = collectSelectItems(nativeSelect, formatOption);
    const chosen = items.find((entry) => entry.type === 'item' && entry.selected)
      || items.find((entry) => entry.type === 'item');
    return { items, chosen };
  };

  const sync = () => {
    const { chosen } = readSelectedOption();
    const displayText = chosen
      ? (typeof formatValue === 'function' ? String(formatValue(chosen.optionEl) ?? '') : chosen.label)
      : translateText(placeholder);
    labelEl.textContent = translateText(displayText);
    const isEmpty = !chosen;
    labelEl.classList?.toggle?.('c-is-placeholder', isEmpty);

    const isDisabled = Boolean(nativeSelect.disabled);
    triggerBtn.disabled = isDisabled;
    wrapper.classList?.toggle?.('c-is-disabled', isDisabled);
    if (isDisabled) menuCtrl.close({ restoreFocus: false });

    const isHidden = Boolean(nativeSelect.hidden);
    wrapper.hidden = isHidden;
    if (isHidden) menuCtrl.close({ restoreFocus: false });

    const latestAria = nativeSelect.getAttribute?.('aria-label');
    if (latestAria) triggerBtn.setAttribute?.('aria-label', latestAria);

    const latestTitle = nativeSelect.getAttribute?.('title');
    if (latestTitle) {
      triggerBtn.setAttribute?.('data-tooltip', latestTitle);
      nativeSelect.removeAttribute?.('title');
    }
  };

  const menuCtrl = createPopoverMenu({
    trigger: triggerBtn,
    items: () => collectSelectItems(nativeSelect, formatOption),
    role: 'listbox',
    ariaLabel: ariaLabel || placeholder,
    className: menuClassName,
    placement,
    minWidth,
    matchTriggerWidth,
    maxHeight,
    portal,
    container: wrapper,
    emptyText,
    onOpenChange,
    onBoundsChange,
    onSelect: (picked) => {
      const prevValue = String(nativeSelect.value ?? '');
      const nextValue = String(picked.value ?? '');
      const allOptions = Array.from(nativeSelect.options || nativeSelect.children || [])
        .flatMap((el) => (el?.tagName?.toUpperCase() === 'OPTGROUP' ? Array.from(el.children || []) : [el]))
        .filter((el) => el?.tagName?.toUpperCase() === 'OPTION');

      for (const opt of allOptions) {
        const match = String(opt.value ?? '') === nextValue;
        opt.selected = match;
        if (match) opt.setAttribute?.('selected', '');
        else opt.removeAttribute?.('selected');
      }
      nativeSelect.value = nextValue;
      sync();
      if (nextValue !== prevValue) {
        dispatchNativeEvent(nativeSelect, 'change');
      }
    },
  });

  triggerBtn.addEventListener('click', (event) => {
    event.preventDefault?.();
    event.stopPropagation?.();
    if (nativeSelect.disabled) return;
    menuCtrl.toggle();
  });

  triggerBtn.addEventListener('keydown', (event) => {
    if (nativeSelect.disabled) return;
    const key = event?.key;
    if (key === 'ArrowDown' || key === 'Enter' || key === ' ') {
      if (!menuCtrl.isOpen()) {
        event.preventDefault?.();
        event.stopPropagation?.();
        menuCtrl.open({ initialFocus: 'selected' });
      }
    } else if (key === 'ArrowUp') {
      if (!menuCtrl.isOpen()) {
        event.preventDefault?.();
        event.stopPropagation?.();
        menuCtrl.open({ initialFocus: 'last' });
      }
    }
  });

  const onNativeChange = () => sync();
  nativeSelect.addEventListener?.('change', onNativeChange);

  let observer = null;
  if (typeof MutationObserver === 'function') {
    try {
      observer = new MutationObserver(() => sync());
      observer.observe(nativeSelect, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['disabled', 'hidden', 'aria-label', 'title', 'selected'],
      });
    } catch {
      observer = null;
    }
  }

  const unsubLocale = onLocaleChange(() => sync());

  const setValue = (nextValue, { emit = false } = {}) => {
    const strVal = String(nextValue ?? '');
    nativeSelect.value = strVal;
    const allOptions = Array.from(nativeSelect.options || nativeSelect.children || [])
      .flatMap((el) => (el?.tagName?.toUpperCase() === 'OPTGROUP' ? Array.from(el.children || []) : [el]))
      .filter((el) => el?.tagName?.toUpperCase() === 'OPTION');
    for (const opt of allOptions) {
      const match = String(opt.value ?? '') === strVal;
      opt.selected = match;
      if (match) opt.setAttribute?.('selected', '');
      else opt.removeAttribute?.('selected');
    }
    sync();
    if (emit) dispatchNativeEvent(nativeSelect, 'change');
  };

  const setOptions = (nextOptions = [], nextValue = undefined) => {
    const nodes = nextOptions.map((item) => {
      const [val, label, extra] = Array.isArray(item)
        ? [item[0], item[1], {}]
        : [item?.value ?? '', item?.label ?? item?.text ?? '', item || {}];
      return h('option', {
        value: String(val ?? ''),
        text: String(label ?? ''),
        disabled: Boolean(extra.disabled),
        selected: nextValue !== undefined ? String(val ?? '') === String(nextValue ?? '') : Boolean(extra.selected),
        ...(extra.meta ? { dataset: { meta: String(extra.meta) } } : {}),
      });
    });
    if (typeof nativeSelect.replaceChildren === 'function') {
      nativeSelect.replaceChildren(...nodes);
    } else {
      while (nativeSelect.firstChild) nativeSelect.removeChild(nativeSelect.firstChild);
      nativeSelect.append(...nodes);
    }
    if (nextValue !== undefined) {
      nativeSelect.value = String(nextValue ?? '');
    } else {
      const firstSelected = nodes.find((n) => n.selected) || nodes[0];
      if (firstSelected) nativeSelect.value = String(firstSelected.value ?? '');
    }
    sync();
  };

  const destroy = () => {
    menuCtrl.destroy();
    observer?.disconnect?.();
    unsubLocale?.();
    nativeSelect.removeEventListener?.('change', onNativeChange);
  };

  sync();

  wrapper.select = nativeSelect;
  wrapper.trigger = triggerBtn;
  wrapper.menu = menuCtrl;
  wrapper.sync = sync;
  wrapper.open = (opts) => menuCtrl.open(opts);
  wrapper.close = (opts) => menuCtrl.close(opts);
  wrapper.isOpen = () => menuCtrl.isOpen();
  wrapper.getValue = () => nativeSelect.value;
  wrapper.setValue = setValue;
  wrapper.setOptions = setOptions;
  wrapper.destroy = destroy;
  wrapper.focus = () => triggerBtn.focus?.();

  Object.defineProperty(wrapper, 'value', {
    configurable: true,
    get: () => nativeSelect.value,
    set: (val) => setValue(val, { emit: false }),
  });
  Object.defineProperty(wrapper, 'disabled', {
    configurable: true,
    get: () => Boolean(nativeSelect.disabled),
    set: (val) => {
      nativeSelect.disabled = Boolean(val);
      sync();
    },
  });

  return wrapper;
}

/**
 * 一步创建带有隐藏同步原生 <select> 的统一下拉选择控件。
 */
export function createSelect({
  id = '',
  name = '',
  value = '',
  options = [],
  ariaLabel = '',
  tooltip = '',
  disabled = false,
  hidden = false,
  size = 'md',
  icon = null,
  className = '',
  selectClassName = '',
  triggerClassName = '',
  menuClassName = '',
  dataset = null,
  wrapperDataset = null,
  placeholder = '请选择',
  placement = 'bottom-start',
  matchTriggerWidth = true,
  minWidth = 0,
  maxHeight = 300,
  portal = true,
  emptyText = '暂无可选项',
  onChange = null,
  onOpenChange = null,
  onBoundsChange = null,
  formatOption = null,
  formatValue = null,
} = {}) {
  const selectProps = {
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(selectClassName ? { class: selectClassName } : {}),
    ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
    disabled: Boolean(disabled),
    hidden: Boolean(hidden),
    ...(dataset ? { dataset } : {}),
  };

  const optionNodes = options.map((entry) => {
    const [optVal, optLabel, extra] = Array.isArray(entry)
      ? [entry[0], entry[1], {}]
      : [entry?.value ?? '', entry?.label ?? entry?.text ?? '', entry || {}];
    const strVal = String(optVal ?? '');
    const selected = value !== '' && value !== undefined && value !== null
      ? strVal === String(value)
      : Boolean(extra.selected);
    return h('option', {
      value: strVal,
      text: String(optLabel ?? ''),
      disabled: Boolean(extra.disabled),
      selected,
      ...(extra.meta ? { dataset: { meta: String(extra.meta) } } : {}),
    });
  });

  const nativeSelect = h('select', selectProps, optionNodes);
  if (value !== undefined && value !== null && (value !== '' || optionNodes.some((n) => n.value === ''))) {
    nativeSelect.value = String(value);
  } else if (optionNodes.length) {
    const picked = optionNodes.find((n) => n.selected) || optionNodes[0];
    if (picked) nativeSelect.value = String(picked.value ?? '');
  }

  if (typeof onChange === 'function') {
    nativeSelect.addEventListener('change', (event) => {
      onChange(nativeSelect.value, event);
    });
  }

  return enhanceSelect(nativeSelect, {
    size,
    icon,
    className,
    triggerClassName,
    menuClassName,
    placeholder,
    tooltip,
    placement,
    matchTriggerWidth,
    minWidth,
    maxHeight,
    portal,
    emptyText,
    onOpenChange,
    onBoundsChange,
    formatOption,
    formatValue,
    wrapperDataset,
  });
}
