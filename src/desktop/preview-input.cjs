const { ipcRenderer } = require('electron');

const sentInput = new WeakMap();
let scrollTimer;
let recordingEnabled = false;
let recordingPaused = true;
let previewInputNotified = false;
let handMode = false;
let spaceHeld = false;
let panning = false;
let panButton = -1;
let suppressNextClick = false;
let suppressClickTimer;

ipcRenderer.on('d09:configure', (_event, state) => {
  recordingEnabled = Boolean(state && state.enabled);
  recordingPaused = Boolean(!state || state.paused);
});

ipcRenderer.on('d06:configure-canvas', (_event, state) => {
  handMode = Boolean(state && state.handMode);
  if (!handMode && panning && panButton === 0 && !spaceHeld) endPan();
  syncPanCursor();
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

function report(type, fields = {}) {
  if (!recordingEnabled || recordingPaused) return;
  let path = '';
  try { path = decodeURIComponent(window.location.pathname.replace(/^\//, '')).slice(0, 2048); } catch { return; }
  ipcRenderer.send('d09:preview-event', { type, path, ...fields });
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
  report('click', { locator: locatorFor(event.target) });
}, true);

window.addEventListener('auxclick', (event) => {
  if (event.button === 1 || suppressNextClick) {
    suppressNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

function reportInput(event) {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const element = event.target.closest('input:not(:disabled):not([readonly]),textarea:not(:disabled):not([readonly]),select:not(:disabled),[contenteditable="true"],[contenteditable=""]');
  if (!element) return;
  if (!previewInputNotified) {
    previewInputNotified = true;
    ipcRenderer.send('d06:preview-input');
  }
  const locator = locatorFor(element);
  if (element instanceof HTMLSelectElement) {
    if (event.type !== 'change') return;
    report('select', { locator, value: '示例选项' });
    return;
  }
  if (element instanceof HTMLInputElement) {
    if (element.type === 'password' || element.type === 'file' || element.type === 'hidden') return;
    if (element.type === 'checkbox' || element.type === 'radio') {
      if (event.type !== 'change') return;
      report('toggle', { locator, value: element.checked ? 'true' : 'false' });
      return;
    }
  }
  const now = Date.now();
  const previous = sentInput.get(element) || 0;
  if (now - previous < 350) return;
  sentInput.set(element, now);
  report('fill', { locator, value: '示例输入' });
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
  if (!event.isTrusted || event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey) return;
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
