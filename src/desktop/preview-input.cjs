const { ipcRenderer } = require('electron');

const sentInput = new WeakMap();
let scrollTimer;
let recordingEnabled = false;
let recordingPaused = true;
let previewInputNotified = false;
let handMode = false;
let presentMode = false;
let cropOffsetX = 0;
let cropOffsetY = 0;
let spaceHeld = false;
let panning = false;
let panButton = -1;
let suppressNextClick = false;
let suppressClickTimer;
let recBadgeTimer;

ipcRenderer.on('d09:configure', (_event, state) => {
  recordingEnabled = Boolean(state && state.enabled);
  recordingPaused = Boolean(!state || state.paused);
});

ipcRenderer.on('d06:configure-canvas', (_event, state) => {
  handMode = Boolean(state && state.handMode);
  presentMode = Boolean(state && state.presentMode);
  if (state && typeof state.cropOffsetX === 'number' && Number.isFinite(state.cropOffsetX)) {
    cropOffsetX = Math.max(0, state.cropOffsetX);
  }
  if (state && typeof state.cropOffsetY === 'number' && Number.isFinite(state.cropOffsetY)) {
    cropOffsetY = Math.max(0, state.cropOffsetY);
  }
  if (presentMode) {
    spaceHeld = false;
    endPan();
  } else if (!handMode && panning && panButton === 0 && !spaceHeld) {
    endPan();
  }
  syncPanCursor();
  syncCanvasCrop();
});

function normalizedText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}

function safeId(value) {
  return typeof value === 'string' && value.length <= 160 && /^[\p{L}\p{N}][\p{L}\p{N}._:-]*$/u.test(value);
}

function isEditableTarget(node) {
  if (!(node instanceof Element)) return false;
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return true;
  if (node.isContentEditable) return true;
  return Boolean(node.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""]'));
}

function syncCanvasCrop() {
  if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return;
  const styleId = '__stonemark_canvas_crop_style';
  const existing = document.getElementById(styleId);
  if (!(cropOffsetX > 0 || cropOffsetY > 0)) {
    existing?.remove?.();
    return;
  }
  const css = `html{transform:translate3d(${-cropOffsetX}px,${-cropOffsetY}px,0)!important;transform-origin:0 0!important;}`;
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const parent = document.head || document.documentElement;
  if (!parent || typeof document.createElement !== 'function') return;
  const style = document.createElement('style');
  style.id = styleId;
  style.textContent = css;
  parent.appendChild(style);
}

if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
  document.addEventListener('DOMContentLoaded', () => {
    syncCanvasCrop();
    syncPanCursor();
  }, { once: true });
}

function syncPanCursor() {
  if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return;
  const styleId = '__stonemark_canvas_pan_style';
  const existing = document.getElementById(styleId);
  const active = panning || handMode || spaceHeld;
  if (!active) {
    existing?.remove?.();
    return;
  }
  const cursor = panning ? 'grabbing' : 'grab';
  const css = `html,body,body *{cursor:${cursor}!important;user-select:none!important;-webkit-user-select:none!important;}`;
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const parent = document.head || document.documentElement;
  if (!parent || typeof document.createElement !== 'function') return;
  const style = document.createElement('style');
  style.id = styleId;
  style.textContent = css;
  parent.appendChild(style);
}

function endPan() {
  if (!panning) return;
  panning = false;
  panButton = -1;
  syncPanCursor();
  ipcRenderer.send('d06:preview-pan', { phase: 'end' });
}

function scheduleClearSuppressedClick() {
  clearTimeout(suppressClickTimer);
  suppressClickTimer = setTimeout(() => { suppressNextClick = false; }, 250);
}

function roleFor(element) {
  const explicit = element.getAttribute('role');
  if (explicit) return explicit.slice(0, 80);
  const tag = element.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a') return 'link';
  if (tag === 'select') return element.multiple ? 'listbox' : 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    if (element.type === 'checkbox') return 'checkbox';
    if (element.type === 'radio') return 'radio';
    return 'textbox';
  }
  return undefined;
}

function locatorFor(source) {
  const element = source instanceof Element ? source : null;
  if (!element) return undefined;
  const target = element.closest('[data-stonemark-id],button,a,input,select,textarea,[role],[contenteditable="true"],[contenteditable=""]') || element;
  const rawStoneMarkId = target.getAttribute('data-stonemark-id');
  const rawScope = target.parentElement?.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id');
  const stonemarkId = safeId(rawStoneMarkId) ? rawStoneMarkId : undefined;
  const scope = safeId(rawScope) ? rawScope : undefined;
  const ariaLabel = target.getAttribute('aria-label');
  const title = target.getAttribute('title');
  const text = normalizedText(target.innerText || target.textContent || '');
  const labelText = target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
    ? Array.from(target.labels || []).map((label) => normalizedText(label.innerText || label.textContent || '')).filter(Boolean).join(' ')
    : '';
  const name = normalizedText(ariaLabel || title || labelText || text);
  const role = roleFor(target);
  return {
    kind: 'element',
    ...(stonemarkId ? { stonemarkId: stonemarkId.slice(0, 160) } : {}),
    ...(scope ? { scope: scope.slice(0, 160) } : {}),
    ...(role ? { role } : {}),
    ...(name ? { name } : {}),
    tag: target.tagName.toLowerCase().slice(0, 32),
  };
}

function ensureRecordingFeedbackStyle() {
  if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return false;
  const styleId = '__stonemark_rec_fx_style';
  if (document.getElementById(styleId)) return true;
  const parent = document.head || document.documentElement;
  if (!parent || typeof document.createElement !== 'function') return false;
  const style = document.createElement('style');
  style.id = styleId;
  style.textContent = '@keyframes __smRecRipple{0%{transform:translate(-50%,-50%) scale(.35);opacity:.92}100%{transform:translate(-50%,-50%) scale(2.15);opacity:0}}@keyframes __smRecBadgeIn{0%{transform:translateY(6px);opacity:0}100%{transform:translateY(0);opacity:1}}';
  parent.appendChild(style);
  return true;
}

function recordingActionText(type, fields) {
  const name = normalizedText(fields?.locator?.name || fields?.locator?.stonemarkId || '').slice(0, 22);
  if (type === 'click') return name ? `+1 点击「${name}」` : '+1 点击元素';
  if (type === 'fill') return name ? `+1 输入「${name}」` : '+1 填写输入';
  if (type === 'select') {
    const val = normalizedText(fields?.value || '').slice(0, 16);
    if (name && val) return `+1 选择「${name}」→ ${val}`;
    return val ? `+1 选择「${val}」` : '+1 选择选项';
  }
  if (type === 'toggle') return name ? `+1 切换「${name}」` : '+1 切换状态';
  if (type === 'scroll') return '+1 滚动页面';
  return '+1 已记录操作';
}

function showRecordingFeedback(type, fields, coords) {
  if (typeof document === 'undefined' || !document?.body || typeof document.createElement !== 'function') return;
  try {
    ensureRecordingFeedbackStyle();
    if (coords && Number.isFinite(coords.x) && Number.isFinite(coords.y)) {
      const ripple = document.createElement('div');
      ripple.setAttribute('aria-hidden', 'true');
      ripple.style.cssText = [
        'position:fixed',
        `left:${Math.round(coords.x)}px`,
        `top:${Math.round(coords.y)}px`,
        'width:24px',
        'height:24px',
        'border-radius:50%',
        'border:2px solid #c85a32',
        'background:rgba(200,90,50,0.16)',
        'box-shadow:0 0 0 2px rgba(200,90,50,0.12)',
        'pointer-events:none',
        'z-index:2147483646',
        'animation:__smRecRipple 300ms cubic-bezier(.2,.7,.2,1) forwards',
      ].join(';');
      document.body.appendChild(ripple);
      const timer = setTimeout(() => ripple.remove?.(), 320);
      timer?.unref?.();
    }
    const badgeId = '__stonemark_rec_badge';
    let badge = typeof document.getElementById === 'function' ? document.getElementById(badgeId) : null;
    if (!badge) {
      badge = document.createElement('div');
      badge.id = badgeId;
      badge.setAttribute('aria-hidden', 'true');
      badge.style.cssText = [
        'position:fixed',
        'right:16px',
        'bottom:16px',
        'padding:6px 12px',
        'border-radius:999px',
        'background:rgba(31,56,44,0.92)',
        'color:#f6f1e7',
        'font:500 12px/1.3 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
        'border:1px solid rgba(200,90,50,0.45)',
        'box-shadow:0 6px 20px rgba(15,23,18,0.22)',
        'pointer-events:none',
        'z-index:2147483647',
        'transition:opacity 180ms ease',
        'animation:__smRecBadgeIn 160ms ease-out',
      ].join(';');
      document.body.appendChild(badge);
    }
    badge.textContent = recordingActionText(type, fields);
    badge.style.opacity = '1';
    clearTimeout(recBadgeTimer);
    recBadgeTimer = setTimeout(() => {
      if (badge) badge.style.opacity = '0';
      const rm = setTimeout(() => badge?.remove?.(), 200);
      rm?.unref?.();
    }, 1350);
    recBadgeTimer?.unref?.();
  } catch { /* 非标准 DOM 环境下静默跳过视觉反馈 */ }
}

function elementCenter(element) {
  try {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    const rect = element.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  } catch {
    return null;
  }
}

function report(type, fields = {}, coords = null) {
  if (!recordingEnabled || recordingPaused) return;
  let path = '';
  try { path = decodeURIComponent(window.location.pathname.replace(/^\//, '')).slice(0, 2048); } catch { return; }
  ipcRenderer.send('d09:preview-event', { type, path, ...fields });
  showRecordingFeedback(type, fields, coords);
}

window.addEventListener('click', (event) => {
  if (suppressNextClick || handMode || spaceHeld) {
    suppressNextClick = false;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const target = event.target.closest('input[type="checkbox"],input[type="radio"],select');
  const label = event.target.closest('label');
  const labeledControl = label?.control || label?.querySelector('input[type="checkbox"],input[type="radio"],select');
  if (target || (labeledControl instanceof HTMLInputElement && (labeledControl.type === 'checkbox' || labeledControl.type === 'radio')) || labeledControl instanceof HTMLSelectElement) return;
  const coords = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
    ? { x: event.clientX, y: event.clientY }
    : elementCenter(event.target);
  report('click', { locator: locatorFor(event.target) }, coords);
}, true);

window.addEventListener('auxclick', (event) => {
  if (event.button === 1 || suppressNextClick) {
    suppressNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

const SENSITIVE_SELECT_FIELD_RE = /(?:password|passwd|pwd|secret|token|credential|api[-_]?key|private[-_]?key|ssn|id[-_]?card|passport|bank|credit[-_]?card|card[-_]?number|cvv|cvc|pin|otp|auth[-_]?code|密码|口令|密钥|令牌|凭据|身份证|护照|银行卡|信用卡|安全码|验证码)/i;
const SENSITIVE_AUTOCOMPLETE_RE = /\b(?:new-password|current-password|one-time-code|cc-number|cc-exp|cc-exp-month|cc-exp-year|cc-csc|cc-type|tel|tel-national)\b/i;
const SENSITIVE_OPTION_VALUE_RE = /(?:^|\s)(?:bearer\s+\S+|(?:access|refresh)[_-]?token=|password=|secret=)/i;

function isSensitiveSelect(element, locator) {
  if (!element) return true;
  if (
    element.getAttribute?.('data-stonemark-sensitive') === 'true'
    || element.getAttribute?.('data-sensitive') === 'true'
    || element.hasAttribute?.('data-sensitive')
    || element.dataset?.stonemarkSensitive === 'true'
  ) {
    return true;
  }
  const autocomplete = normalizedText(element.getAttribute?.('autocomplete') || '');
  if (autocomplete && SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) return true;
  const labelText = Array.from(element.labels || [])
    .map((label) => normalizedText(label.innerText || label.textContent || ''))
    .filter(Boolean)
    .join(' ');
  const metadata = [
    element.getAttribute?.('name'),
    element.getAttribute?.('id'),
    element.getAttribute?.('aria-label'),
    element.getAttribute?.('title'),
    element.getAttribute?.('data-stonemark-id'),
    labelText,
    locator?.name,
    locator?.stonemarkId,
  ].filter(Boolean).join(' ');
  return Boolean(metadata && SENSITIVE_SELECT_FIELD_RE.test(metadata));
}

function selectOptionValue(element, locator) {
  if (isSensitiveSelect(element, locator)) return '示例选项';
  const options = Array.from(element.options || []);
  let selectedOption = element.selectedOptions?.[0] || null;
  if (!selectedOption && Number.isInteger(element.selectedIndex) && element.selectedIndex >= 0) {
    selectedOption = options[element.selectedIndex] || null;
  }
  if (!selectedOption && typeof element.value === 'string' && element.value) {
    selectedOption = options.find((opt) => opt && opt.value === element.value) || null;
  }
  const explicitLabel = normalizedText(selectedOption?.getAttribute?.('label') || '');
  const visibleText = normalizedText(selectedOption?.textContent || selectedOption?.text || '');
  const optionValue = normalizedText(selectedOption?.value ?? element.value ?? '');
  const fallbackLabel = normalizedText(selectedOption?.label || '');
  const candidate = explicitLabel || visibleText || optionValue || fallbackLabel;
  if (!candidate || SENSITIVE_OPTION_VALUE_RE.test(candidate)) return '示例选项';
  return candidate;
}

function reportInput(event) {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const element = event.target.closest('input:not(:disabled):not([readonly]),textarea:not(:disabled):not([readonly]),select:not(:disabled),[contenteditable="true"],[contenteditable=""]');
  if (!element) return;
  if (!previewInputNotified) {
    previewInputNotified = true;
    ipcRenderer.send('d06:preview-input');
  }
  const locator = locatorFor(element);
  const coords = elementCenter(element);
  if (element instanceof HTMLSelectElement) {
    if (event.type !== 'change') return;
    report('select', { locator, value: selectOptionValue(element, locator) }, coords);
    return;
  }
  if (element instanceof HTMLInputElement) {
    if (element.type === 'password' || element.type === 'file' || element.type === 'hidden') return;
    if (element.type === 'checkbox' || element.type === 'radio') {
      if (event.type !== 'change') return;
      report('toggle', { locator, value: element.checked ? 'true' : 'false' }, coords);
      return;
    }
  }
  const now = Date.now();
  const previous = sentInput.get(element) || 0;
  if (now - previous < 350) return;
  sentInput.set(element, now);
  report('fill', { locator, value: '示例输入' }, coords);
}

window.addEventListener('input', reportInput, true);
window.addEventListener('change', reportInput, true);

window.addEventListener('scroll', (event) => {
  if (!event.isTrusted || event.target !== document) return;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => report('scroll', {
    x: Math.max(0, Math.min(10_000_000, window.scrollX)),
    y: Math.max(0, Math.min(10_000_000, window.scrollY)),
  }), 250);
}, true);

window.addEventListener('keydown', (event) => {
  if (!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey) return;
  if (presentMode && (event.code === 'ArrowLeft' || event.code === 'ArrowRight' || event.code === 'Space')) {
    if (isEditableTarget(event.target) || isEditableTarget(document?.activeElement)) return;
    event.preventDefault();
    if (!event.repeat) {
      const direction = event.code === 'ArrowLeft' || (event.code === 'Space' && event.shiftKey) ? 'prev' : 'next';
      ipcRenderer.send('d05:present-key', {
        key: event.code === 'Space' ? 'Space' : event.code,
        code: event.code,
        shiftKey: Boolean(event.shiftKey),
        direction,
      });
    }
    return;
  }
  if (event.code !== 'Space') return;
  if (isEditableTarget(event.target) || isEditableTarget(document?.activeElement)) return;
  event.preventDefault();
  if (!spaceHeld) {
    spaceHeld = true;
    syncPanCursor();
  }
}, true);

window.addEventListener('keyup', (event) => {
  if (event.code !== 'Space') return;
  if (spaceHeld) {
    spaceHeld = false;
    if (!panning) syncPanCursor();
  }
}, true);

window.addEventListener('mousedown', (event) => {
  if (!event.isTrusted) return;
  const isMiddle = event.button === 1;
  const isLeftPan = event.button === 0 && (handMode || spaceHeld);
  if (!isMiddle && !isLeftPan) return;
  event.preventDefault();
  event.stopPropagation();
  panning = true;
  panButton = event.button;
  suppressNextClick = true;
  syncPanCursor();
  ipcRenderer.send('d06:preview-pan', { phase: 'start' });
}, true);

window.addEventListener('mousemove', (event) => {
  if (!panning) return;
  if (typeof event.buttons === 'number') {
    const stillPressed = panButton === 1 ? (event.buttons & 4) !== 0 : (event.buttons & 1) !== 0;
    if (!stillPressed) {
      endPan();
      scheduleClearSuppressedClick();
      return;
    }
  }
  event.preventDefault();
  event.stopPropagation();
  ipcRenderer.send('d06:preview-pan', { phase: 'move' });
}, true);

window.addEventListener('mouseup', (event) => {
  if (!panning) return;
  event.preventDefault();
  event.stopPropagation();
  endPan();
  scheduleClearSuppressedClick();
}, true);

window.addEventListener('blur', () => {
  spaceHeld = false;
  endPan();
  syncPanCursor();
}, true);

window.addEventListener('wheel', (event) => {
  if (!event.isTrusted) return;
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
  const ctrlOrMeta = (event.ctrlKey || event.metaKey) && !event.altKey;
  const altOnly = event.altKey && !event.ctrlKey && !event.metaKey;
  if (!ctrlOrMeta && !altOnly && !handMode) return;
  const deltaMode = typeof event.deltaMode === 'number' ? event.deltaMode : 0;
  if (!ctrlOrMeta && !altOnly && handMode && deltaMode === 0 && Number.isFinite(event.deltaX) && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
    return;
  }
  event.preventDefault();
  ipcRenderer.send('d06:preview-wheel-zoom', {
    deltaY: event.deltaY,
    deltaMode,
    fromPreview: true,
  });
}, { passive: false, capture: true });
