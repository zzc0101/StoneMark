import { h, frag } from './dom.js';
import { iconEl } from './icons.js';
import { translateText } from './i18n.js';
import {
  createSelect,
  enhanceSelect,
  createPopoverMenu,
  computeFloatingPosition,
  closeAllDropdowns,
  getDropdownPortalHost,
} from './dropdown.js';

const classes = (base, extra = '') => `${base}${extra ? ` ${extra}` : ''}`;
export const button = (text, { tone = 'secondary', size = '', ...props } = {}) => h('button', {
  type: 'button', ...props, class: classes('c-btn', [tone === 'primary' && 'c-primary', tone === 'danger' && 'c-danger', size === 'sm' && 'c-sm', props.class].filter(Boolean).join(' ')),
}, text);
export const primaryButton = (text, props = {}) => button(text, { ...props, tone: 'primary' });
export const secondaryButton = (text, props = {}) => button(text, props);
export const dangerButton = (text, props = {}) => button(text, { ...props, tone: 'danger' });
export const chip = (text, props = {}) => h('span', { ...props, class: classes('c-chip', props.class) }, text);
export const status = (text, state = 'draft', props = {}) => h('span', { ...props, class: classes('c-status', `c-${state} ${props.class || ''}`) }, [h('i', { 'aria-hidden': 'true' }), text]);
export const priority = (text, level = 'medium', props = {}) => h('span', { ...props, class: classes('c-pri', `c-${({ high: 'h', medium: 'm', low: 'l' })[level] || level} ${props.class || ''}`) }, text);
export const card = (children, props = {}) => h('section', { ...props, class: classes('c-card', props.class) }, children);
export const empty = (text, action) => h('div', { class: 'c-empty' }, [h('p', { text }), action]);
export function searchInput({
  value = '',
  placeholder = '搜索…',
  ariaLabel = '',
  className = '',
  inputClassName = '',
  dataset = null,
  onInput = () => {},
  onClear = null,
  onKeydown = null,
} = {}) {
  const initialValue = String(value ?? '');
  const iconWrap = h('span', { class: 'c-search-box-icon', 'aria-hidden': 'true' }, [
    iconEl('search', { size: 14 }),
  ]);
  const input = h('input', {
    class: classes('c-search-box-input', inputClassName),
    type: 'search',
    value: initialValue,
    placeholder,
    'aria-label': ariaLabel || placeholder,
    autocomplete: 'off',
    spellcheck: false,
  });
  const clearBtn = h('button', {
    type: 'button',
    class: 'c-search-box-clear',
    'aria-label': '清空搜索',
    title: '清空搜索',
    hidden: !initialValue,
    dataset: { searchClear: '' },
  }, [iconEl('close', { size: 11 })]);
  const wrap = h('div', {
    class: classes('c-search-box', [initialValue && 'c-has-value', className].filter(Boolean).join(' ')),
    dataset: { searchBox: '', ...(dataset || {}) },
  }, [iconWrap, input, clearBtn]);

  const syncClear = () => {
    const hasValue = Boolean(input.value);
    clearBtn.hidden = !hasValue;
    wrap.classList?.toggle?.('c-has-value', hasValue);
  };

  input.addEventListener('input', (event) => {
    syncClear();
    onInput(input.value, event);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      syncClear();
      onClear?.(event);
      onInput('', event);
      return;
    }
    onKeydown?.(event);
  });
  clearBtn.addEventListener('click', (event) => {
    event.preventDefault();
    input.value = '';
    syncClear();
    onClear?.(event);
    onInput('', event);
    input.focus?.();
  });

  wrap.input = input;
  wrap.clearButton = clearBtn;
  wrap.getValue = () => input.value;
  wrap.setValue = (nextValue, { emit = false } = {}) => {
    input.value = String(nextValue ?? '');
    syncClear();
    if (emit) onInput(input.value, null);
  };
  return wrap;
}
export function quietEmpty({
  icon = 'folder',
  title = '',
  description = '',
  actions = null,
  link = null,
  compact = false,
  className = '',
  dataset = null,
} = {}) {
  const cls = ['c-quiet-empty', compact ? 'c-quiet-empty-compact' : '', className].filter(Boolean).join(' ');
  const children = [];
  if (icon) {
    children.push(h('div', { class: 'c-quiet-empty-icon', 'aria-hidden': 'true' }, [
      typeof icon === 'string' ? iconEl(icon, { size: compact ? 18 : 20 }) : icon,
    ]));
  }
  if (title) {
    children.push(h('h2', { class: 'c-quiet-empty-title', text: title }));
  }
  if (description) {
    children.push(h('p', { class: 'c-quiet-empty-desc', text: description }));
  }
  const actionList = Array.isArray(actions) ? actions.filter(Boolean) : (actions ? [actions] : []);
  if (link) {
    const linkBtn = h('button', {
      type: 'button',
      class: 'c-quiet-empty-link',
      ...(link.dataset ? { dataset: link.dataset } : {}),
      ...(link.title ? { title: link.title } : {}),
      onclick: link.onClick,
    }, [h('span', { text: link.label })]);
    actionList.push(linkBtn);
  }
  if (actionList.length) {
    children.push(h('div', { class: 'c-quiet-empty-actions' }, actionList));
  }
  return h('div', { class: cls, ...(dataset ? { dataset } : {}) }, children);
}
export const skeleton = (rows = 3) => h('div', { class: 'c-skeleton', 'aria-label': '正在加载' }, Array.from({ length: rows }, (_, i) => h('i', { class: 'c-sk c-sk-row', 'aria-hidden': 'true', style: { width: `${92 - i * 8}%` } })));
export function modal(title, children, { onClose, labelId = `c-modal-${Math.random().toString(36).slice(2)}` } = {}) {
  const close = button(iconEl('close'), { class: 'c-iconbtn', 'aria-label': '关闭', onClick: onClose });
  return h('div', { class: 'c-modal-mask c-show', role: 'presentation', onClick: (event) => { if (event.target === event.currentTarget) onClose?.(); } },
    h('section', { class: 'c-modal c-dialog-unified', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': labelId }, [
      h('div', { class: 'c-mh' }, [h('span', { id: labelId, text: title }), close]),
      h('div', { class: 'c-mb' }, children),
    ]));
}
const MAX_VISIBLE_TOASTS = 3;
const TOAST_TONE_ICON = Object.freeze({
  success: 'check',
  info: 'info',
  warning: 'warning',
  error: 'close',
});
function normalizeToastOptions(opts) {
  if (typeof opts === 'string') {
    const lower = opts.trim().toLowerCase();
    const tone = (lower === 'err' || lower === 'error')
      ? 'error'
      : (lower === 'ok' || lower === 'success')
        ? 'success'
        : (lower === 'warn' || lower === 'warning')
          ? 'warning'
          : 'info';
    return { duration: tone === 'error' ? 4200 : 2800, tone, action: null };
  }
  const raw = opts && typeof opts === 'object' ? opts : {};
  const rawTone = String(raw.tone || 'info').trim().toLowerCase();
  const tone = (rawTone === 'err' || rawTone === 'error')
    ? 'error'
    : (rawTone === 'ok' || rawTone === 'success')
      ? 'success'
      : (rawTone === 'warn' || rawTone === 'warning')
        ? 'warning'
        : 'info';
  const duration = Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0
    ? Number(raw.duration)
    : (raw.action ? 4600 : (tone === 'error' ? 4200 : 2800));
  const action = raw.action && typeof raw.action === 'object' && raw.action.label
    ? { label: String(raw.action.label), onClick: typeof raw.action.onClick === 'function' ? raw.action.onClick : null, keepOpen: Boolean(raw.action.keepOpen) }
    : null;
  return { duration, tone, action };
}
export function toast(text, opts = {}) {
  const { duration, tone, action } = normalizeToastOptions(opts);
  let host = document.querySelector('.c-ui[data-c-ui-overlays]');
  if (!host) {
    host = h('div', {
      class: 'c-ui',
      dataset: { cUiOverlays: '' },
      style: { position: 'fixed', inset: '0', width: '0', height: '0', pointerEvents: 'none', background: 'transparent', zIndex: '120' },
    });
    document.body.append(host);
  }
  const activeTheme = document.documentElement?.dataset?.theme || document.querySelector('.c-ui:not([data-c-ui-overlays])')?.dataset?.theme;
  if (activeTheme && host.dataset) host.dataset.theme = activeTheme;

  let stack = host.querySelector('.c-toast-stack');
  if (!stack) {
    stack = h('div', { class: 'c-toast-stack', 'aria-live': 'polite', 'aria-relevant': 'additions removals' });
    host.append(stack);
  }

  // 超出最大堆叠数时平滑移除最旧条目（新条目 prepend 在前，最旧在末尾）
  const activeToasts = [...stack.querySelectorAll('.c-toast')].filter((el) => el.dataset?.toastLeaving !== 'true');
  while (activeToasts.length >= MAX_VISIBLE_TOASTS) {
    const oldest = activeToasts.pop();
    if (oldest) {
      if (typeof oldest.__dismissToast === 'function') oldest.__dismissToast(true);
      else oldest.remove();
    }
  }

  const toneClass = tone === 'error'
    ? ' c-toast-error'
    : tone === 'success'
      ? ' c-toast-success'
      : tone === 'warning'
        ? ' c-toast-warning'
        : '';
  const translated = translateText(text);
  const iconBadge = h('span', { class: 'c-toast-icon', 'aria-hidden': 'true' }, [
    iconEl(TOAST_TONE_ICON[tone] || 'info', { size: 12, strokeWidth: 2 }),
  ]);
  const children = [iconBadge, h('span', { class: 'c-toast-msg', text: translated })];

  let dismissTimer = null;
  let removeTimer = null;
  let dismissed = false;
  let paused = false;
  let remaining = duration;
  let startedAt = Date.now();

  const clearTimers = () => {
    if (dismissTimer !== null) { clearTimeout(dismissTimer); dismissTimer = null; }
    if (removeTimer !== null) { clearTimeout(removeTimer); removeTimer = null; }
  };

  const node = h('div', {
    class: `c-toast${toneClass}${action ? ' c-toast-has-action' : ''}`,
    role: tone === 'error' ? 'alert' : 'status',
    'aria-live': tone === 'error' ? 'assertive' : 'polite',
    dataset: { toastTone: tone },
  }, children);

  const dismiss = (immediate = false) => {
    if (dismissed) return;
    dismissed = true;
    clearTimers();
    if (node.dataset) node.dataset.toastLeaving = 'true';
    node.classList?.remove?.('c-show');
    node.classList?.add?.('c-toast-leaving');
    if (immediate) {
      node.remove();
      return;
    }
    removeTimer = setTimeout(() => {
      removeTimer = null;
      node.remove();
    }, 220);
    removeTimer?.unref?.();
  };

  const scheduleDismiss = (ms) => {
    if (dismissed || paused) return;
    if (dismissTimer !== null) { clearTimeout(dismissTimer); dismissTimer = null; }
    startedAt = Date.now();
    remaining = Math.max(0, ms);
    dismissTimer = setTimeout(() => {
      dismissTimer = null;
      dismiss(false);
    }, remaining);
    dismissTimer?.unref?.();
  };

  const pauseTimer = () => {
    if (dismissed || paused) return;
    paused = true;
    if (dismissTimer !== null) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
      const elapsed = Math.max(0, Date.now() - startedAt);
      remaining = Math.max(400, remaining - elapsed);
    }
    node.classList?.add?.('c-toast-paused');
  };

  const resumeTimer = () => {
    if (dismissed || !paused) return;
    paused = false;
    node.classList?.remove?.('c-toast-paused');
    scheduleDismiss(remaining);
  };

  if (action) {
    const actionBtn = h('button', {
      type: 'button',
      class: 'c-toast-action',
      text: translateText(action.label),
      onClick: (event) => {
        event.stopPropagation();
        try {
          action.onClick?.(node, dismiss);
        } finally {
          if (!action.keepOpen) dismiss(false);
        }
      },
    });
    node.append(actionBtn);
  }

  node.__dismissToast = dismiss;
  node.addEventListener?.('mouseenter', pauseTimer);
  node.addEventListener?.('mouseleave', resumeTimer);
  node.addEventListener?.('focusin', pauseTimer);
  node.addEventListener?.('focusout', resumeTimer);

  if (typeof stack.prepend === 'function') stack.prepend(node);
  else stack.append(node);
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!dismissed) node.classList?.add?.('c-show');
    });
  } else {
    node.classList?.add?.('c-show');
  }
  scheduleDismiss(duration);
  return node;
}
export const timeline = (events = []) => h('div', { class: 'c-tl' }, events.map((event) => h('div', { class: 'c-ev' }, [h('time', { class: 'c-tm', text: event.time || '' }), h('i', { class: 'c-dd', 'aria-hidden': 'true' }), h('span', { class: 'c-txt', text: event.text || '' })])));
export const pager = ({ page = 1, pages = 1, onChange = () => {} } = {}) => h('nav', { class: 'c-pager', 'aria-label': '分页' }, [
  button('上一页', { disabled: page <= 1, onClick: () => onChange(page - 1) }),
  h('span', { text: `第 ${page} / ${pages} 页` }),
  button('下一页', { disabled: page >= pages, onClick: () => onChange(page + 1) }),
]);
function buildPromptDescription(description, expectedValue) {
  if (!description) return null;
  const text = String(description);
  const target = typeof expectedValue === 'string' && expectedValue.length > 0 ? expectedValue : '';
  if (!target) return h('p', { class: 'c-muted c-prompt-desc', text });

  const quotedPatterns = [
    { open: '“', close: '”' },
    { open: '"', close: '"' },
  ];
  for (const { open, close } of quotedPatterns) {
    const token = `${open}${target}${close}`;
    const idx = text.lastIndexOf(token);
    if (idx >= 0) {
      const before = text.slice(0, idx) + open;
      const after = close + text.slice(idx + token.length);
      return h('p', { class: 'c-muted c-prompt-desc' }, [
        before,
        h('strong', { class: 'c-prompt-expected', text: target }),
        after,
      ]);
    }
  }

  const plainIdx = text.lastIndexOf(target);
  if (plainIdx >= 0) {
    return h('p', { class: 'c-muted c-prompt-desc' }, [
      text.slice(0, plainIdx),
      h('strong', { class: 'c-prompt-expected', text: target }),
      text.slice(plainIdx + target.length),
    ]);
  }
  return h('p', { class: 'c-muted c-prompt-desc', text });
}

export function promptDialog({ title = '确认操作', description = '', label = '输入内容', placeholder = '', defaultValue = '', confirmText = '确认', confirmTone = 'primary', expectedValue = null, pickDirectory = false } = {}) {
  return new Promise((resolve) => {
    const host = document.querySelector('.c-ui') || document.body;
    const owner = Symbol('prompt-dialog');
    const dialog = h('dialog', { class: 'c-prompt-dialog c-dialog-unified', 'aria-label': title });
    const input = h('input', { class: 'c-input', type: 'text', value: defaultValue, placeholder, autocomplete: 'off' });
    const confirm = button(confirmText, { tone: confirmTone, type: 'submit', disabled: expectedValue !== null && defaultValue !== expectedValue });
    const cancel = button('取消', { onClick: () => finish(null) });
    const sync = () => {
      if (expectedValue !== null) confirm.disabled = input.value !== expectedValue;
      else confirm.disabled = !input.value.trim();
    };
    input.addEventListener('input', sync);
    sync();
    const row = pickDirectory
      ? h('div', { class: 'c-prompt-input-row' }, [input, button('选择目录…', { size: 'sm', onClick: async () => { const picked = await window.stonemarkDesktop?.chooseDirectory?.(title).catch(() => null); if (picked) { input.value = picked; sync(); input.focus(); } } })])
      : input;
    const form = h('form', { class: 'c-prompt-form', onSubmit: (event) => { event.preventDefault(); if (!confirm.disabled) finish(input.value); } }, [
      h('h2', { text: title }),
      buildPromptDescription(description, expectedValue),
      h('label', { class: 'c-prompt-label' }, [h('span', { text: label }), row]),
      h('div', { class: 'c-prompt-actions' }, [cancel, confirm]),
    ]);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close?.();
      dialog.remove();
      void window.stonemarkReviewCanvas?.restore?.(owner);
      resolve(value);
    };
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(null); });
    dialog.append(form);
    host.append(dialog);
    void Promise.resolve(window.stonemarkReviewCanvas?.suspend?.(owner)).finally(() => {
      if (settled || !dialog.isConnected) return;
      dialog.showModal?.();
      input.focus?.();
      input.select?.();
    });
  });
}
export function confirmDialog({
  title = '确认操作',
  description = '',
  confirmText = '确认',
  cancelText = '取消',
  confirmTone = 'danger',
  trigger = null,
} = {}) {
  return new Promise((resolve) => {
    const host = document.querySelector('.c-ui') || document.body;
    const owner = Symbol('confirm-dialog');
    const previousFocus = trigger || document.activeElement;
    const idSeed = Math.random().toString(36).slice(2);
    const titleId = `c-confirm-title-${idSeed}`;
    const bodyId = `c-confirm-body-${idSeed}`;
    const dialog = h('dialog', {
      class: 'c-prompt-dialog c-confirm-dialog c-dialog-unified',
      'aria-labelledby': titleId,
      ...(description ? { 'aria-describedby': bodyId } : {}),
      dataset: { confirmDialog: '' },
    });
    let settled = false;
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      void window.stonemarkReviewCanvas?.restore?.(owner);
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
        previousFocus.focus();
      }
      resolve(Boolean(confirmed));
    };
    const cancel = button(cancelText, { dataset: { confirmCancel: '' }, onClick: () => finish(false) });
    const confirm = button(confirmText, {
      tone: confirmTone,
      type: 'submit',
      dataset: { confirmOk: '' },
      onClick: (event) => {
        event.preventDefault();
        finish(true);
      },
    });
    const form = h('form', {
      class: 'c-prompt-form c-confirm-form',
      onSubmit: (event) => {
        event.preventDefault();
        finish(true);
      },
    }, [
      h('h2', { id: titleId, text: title }),
      description ? h('p', { id: bodyId, class: 'c-confirm-body', text: description }) : null,
      h('div', { class: 'c-prompt-actions' }, [cancel, confirm]),
    ]);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.append(form);
    host.append(dialog);
    void Promise.resolve(window.stonemarkReviewCanvas?.suspend?.(owner)).catch(() => undefined).finally(() => {
      if (settled || !dialog.isConnected) return;
      dialog.showModal();
      cancel.focus();
    });
  });
}
export function confirmDeleteDrafts({ count = 1, skippedCount = 0, batch = false, trigger = null } = {}) {
  const isBatch = batch || count > 1 || skippedCount > 0;
  const title = isBatch ? `删除选中的 ${count} 条草稿？` : '删除这条标注？';
  const description = isBatch
    ? `${skippedCount > 0 ? `另有 ${skippedCount} 条已提交问题将保留；` : ''}将移除所选草稿记录，不会影响项目源文件。删除后无法恢复。`
    : '将移除这条草稿及其截图记录，不会影响项目源文件。删除后无法恢复。';
  return confirmDialog({
    title,
    description,
    cancelText: '取消',
    confirmText: '删除',
    confirmTone: 'danger',
    trigger,
  });
}
export function formatDeleteDraftsToast(deletedCount, skippedCount = 0) {
  if (deletedCount <= 0) {
    return skippedCount > 0 ? `未删除草稿，保留 ${skippedCount} 条已提交问题` : '未找到可删除的待提交草稿';
  }
  if (skippedCount > 0) return `已删除 ${deletedCount} 条草稿，保留 ${skippedCount} 条已提交问题`;
  return `已删除 ${deletedCount} 条草稿`;
}
export function confirmArchivePassedIssues({ count = 1, skippedCount = 0, trigger = null } = {}) {
  const skippedPrefix = skippedCount > 0 ? `另有 ${skippedCount} 条非已通过问题将保留；` : '';
  const description = `${skippedPrefix}将从问题看板列表移除选中的 ${count} 条已通过记录；若对应下发批次中的问题已全部移出，该下发指令也会同步从「AI 交接」默认列表隐藏；历史统计与留痕记录仍会完整保留。`;
  return confirmDialog({
    title: '确认移出列表？',
    description,
    cancelText: '取消',
    confirmText: '移出列表',
    confirmTone: 'danger',
    trigger,
  });
}
export function formatArchivePassedToast(archivedCount, hiddenBatchCount = 0, skippedCount = 0) {
  if (archivedCount <= 0) {
    return skippedCount > 0 ? `未移出记录，保留 ${skippedCount} 条非已通过问题` : '未找到可移出列表的已通过记录';
  }
  const parts = [`已移出 ${archivedCount} 条已通过记录`];
  if (hiddenBatchCount > 0) parts.push(`同步隐藏 ${hiddenBatchCount} 个已完成下发批次`);
  if (skippedCount > 0) parts.push(`保留 ${skippedCount} 条非已通过问题`);
  return parts.join('，');
}
const SVG_NS = 'http://www.w3.org/2000/svg';
const BRAND_STONE_PATHS = [
  { cls: 'c-brand-stone-top', d: 'M23.5 18.2 C21.8 12.6 29.8 5.2 41.2 2.4 C50.5 0.1 58.2 2.6 59.3 8.2 C60.4 13.9 52.8 21.1 41.0 23.6 C31.4 25.6 25.0 23.2 23.5 18.2 Z' },
  { cls: 'c-brand-stone-base', d: 'M17.4 31.4 C20.4 28.8 39.0 24.8 54.6 23.8 C59.4 23.5 62.2 26.4 64.4 31.2 C66.0 34.7 66.0 37.9 63.8 41.3 C61.5 44.8 58.6 46.4 54.0 46.3 L16.2 44.6 C11.6 44.4 10.1 41.1 12.2 37.3 C13.5 34.9 15.4 33.1 17.4 31.4 Z' },
  { cls: 'c-brand-stone-base', d: 'M16.5 47.4 C29.5 47.7 51.5 49.4 64.2 51.4 C68.0 52.0 70.1 54.0 71.8 57.6 C73.8 61.5 74.1 63.6 71.6 66.8 C69.4 69.5 67.2 70.3 62.6 70.4 L12.0 70.6 C6.5 70.6 2.1 66.8 2.0 62.1 C1.9 59.2 3.4 56.5 6.4 53.0 C9.8 49.0 12.4 47.3 16.5 47.4 Z' },
];
export function brandMarkSvg({ className = 'c-stone-sketch-svg', ariaLabel = '', role = null } = {}) {
  const makeSvg = (tag) => (typeof document.createElementNS === 'function' ? document.createElementNS(SVG_NS, tag) : document.createElement(tag));
  const svg = makeSvg('svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 76 72');
  svg.setAttribute('fill', 'none');
  if (ariaLabel) {
    svg.setAttribute('role', role || 'img');
    svg.setAttribute('aria-label', ariaLabel);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  for (const item of BRAND_STONE_PATHS) {
    const path = makeSvg('path');
    path.setAttribute('class', item.cls);
    path.setAttribute('d', item.d);
    svg.append(path);
  }
  return svg;
}
export function brandLogo({ href = '#/', ariaLabel = 'StoneMark 首页', label = 'StoneMark' } = {}) {
  const svg = brandMarkSvg({ className: 'c-brand-mark' });
  const titleGroup = h('span', { class: 'c-brand-text' }, [
    h('span', { class: 'c-brand-wordmark', text: label }),
  ]);
  return h('a', { class: 'c-brand', href, 'aria-label': ariaLabel, title: ariaLabel }, [
    svg,
    titleGroup,
  ]);
}
export const AI_HOST_OPTIONS = [
  ['codex', 'Codex'],
  ['claude-code', 'Claude Code'],
  ['dsh', 'DSH'],
  ['antigravity', 'Antigravity'],
];
const HOST_PREF_KEY = 'stonemark.defaultAIHost';
export function getDefaultAIHost() {
  try {
    const stored = localStorage.getItem(HOST_PREF_KEY);
    if (AI_HOST_OPTIONS.some(([id]) => id === stored)) return stored;
  } catch { /* ignore */ }
  return 'codex';
}
export function setDefaultAIHost(host) {
  if (!AI_HOST_OPTIONS.some(([id]) => id === host)) return getDefaultAIHost();
  try { localStorage.setItem(HOST_PREF_KEY, host); } catch { /* ignore */ }
  void window.stonemarkDesktop?.setAppPreferences?.({ defaultAIHost: host })?.catch?.(() => undefined);
  return host;
}
export function hostDisplayName(host) {
  return AI_HOST_OPTIONS.find(([id]) => id === host)?.[1] || host || 'AI';
}
export function hostSelectControl({
  value = getDefaultAIHost(),
  onChange = () => {},
  ariaLabel = '选择 AI 宿主',
  className = 'c-wb-select c-host-select',
  size = 'sm',
  placement = 'bottom-start',
  onBoundsChange = null,
} = {}) {
  const control = createSelect({
    value,
    options: AI_HOST_OPTIONS,
    ariaLabel,
    tooltip: ariaLabel,
    size,
    placement,
    className: 'c-host-select',
    selectClassName: className,
    onBoundsChange,
    onChange: (nextVal) => {
      const next = setDefaultAIHost(nextVal);
      onChange(next);
    },
  });
  void window.stonemarkDesktop?.getAppPreferences?.().then((prefs) => {
    const saved = prefs?.defaultAIHost;
    if (saved && AI_HOST_OPTIONS.some(([id]) => id === saved) && control.select.isConnected && control.select.value !== saved) {
      control.setValue(saved, { emit: false });
      try { localStorage.setItem(HOST_PREF_KEY, saved); } catch { /* ignore */ }
      onChange(saved);
    }
  }).catch(() => undefined);
  return control;
}
export {
  h,
  frag,
  createSelect,
  enhanceSelect,
  createPopoverMenu,
  computeFloatingPosition,
  closeAllDropdowns,
  getDropdownPortalHost,
};
