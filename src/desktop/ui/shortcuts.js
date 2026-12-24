import { back, navigate } from './router.js';
import { closePalette, openPalette } from './palette.js';

const destinations = { h: '/', w: '/workbench', b: '/board', f: '/flows', p: '/projects', s: '/settings' };
const primaryNavDestinations = { '1': '/', '2': '/projects', '3': '/board', '4': '/flows', '5': '/delivery' };
let pendingG = false;
let pendingGTimer = null;
const keysCanvasOwner = Symbol('keyboard-help');
let keysTrigger = null;
let keysOpening = false;
let workbenchKeyHandler = null;

export function registerWorkbenchKeyHandler(handler) {
  if (typeof handler !== 'function') return () => {};
  workbenchKeyHandler = handler;
  return () => {
    if (workbenchKeyHandler === handler) workbenchKeyHandler = null;
  };
}

function isModalOrOverlayOpen() {
  if (document.querySelector('dialog[open]')) return true;
  if (document.querySelector('.c-modal-mask.c-show')) return true;
  if (document.querySelector('.c-cmdk.c-show')) return true;
  return false;
}

export async function openKeyboardHelp() {
  const dialog = document.querySelector('#stonemark-keys');
  if (!dialog || dialog.open || keysOpening) return;
  keysOpening = true;
  keysTrigger = document.activeElement;
  try {
    await window.stonemarkReviewCanvas?.suspend(keysCanvasOwner);
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('[data-close-keys]')?.focus();
  } catch (error) {
    await window.stonemarkReviewCanvas?.restore(keysCanvasOwner);
    throw error;
  } finally { keysOpening = false; }
}

export function closeKeyboardHelp() {
  const dialog = document.querySelector('#stonemark-keys');
  if (!dialog?.open) return false;
  dialog.close();
  void window.stonemarkReviewCanvas?.restore(keysCanvasOwner).then(() => {
    if (keysTrigger && keysTrigger !== document.body && keysTrigger.isConnected) keysTrigger.focus?.();
    else void window.stonemarkDesktop?.focusCanvas?.();
    keysTrigger = null;
  });
  return true;
}

export function installShortcuts(options = {}) {
  const toggleSidebar = typeof options?.onToggleSidebar === 'function'
    ? options.onToggleSidebar
    : () => document.querySelector('[data-sidebar-toggle]')?.click();

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const modifier = event.metaKey || event.ctrlKey;

    if (event.key === 'Escape' && closePalette()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && document.querySelector('#stonemark-keys[open]')) {
      event.preventDefault();
      event.stopPropagation();
      closeKeyboardHelp();
      return;
    }
    if (event.key === 'Escape' && !editing && !document.querySelector('dialog[open]')) {
      const currentHash = (location.hash.slice(1) || '/').split('?')[0];
      if (!['/', '/projects', '/workbench', '/board', '/flows', '/delivery', '/settings', '/present', '/share/viewer'].includes(currentHash)) {
        back();
      }
      return;
    }
    if (modifier && !event.altKey && !event.shiftKey && !editing && !isModalOrOverlayOpen() && (event.key === '\\' || event.code === 'Backslash' || String(event.key || '').toLowerCase() === 'b' || event.code === 'KeyB')) {
      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
      return;
    }
    if (modifier && !event.altKey && !event.shiftKey && !editing && !isModalOrOverlayOpen() && (event.key === ',' || event.code === 'Comma')) {
      event.preventDefault();
      event.stopPropagation();
      navigate('/settings');
      return;
    }
    if (modifier && !event.altKey && !event.shiftKey && !editing && !isModalOrOverlayOpen()) {
      const digit = primaryNavDestinations[event.key]
        ? event.key
        : (typeof event.code === 'string' && /^Digit[1-5]$/.test(event.code) ? event.code.slice(5) : null);
      if (digit && primaryNavDestinations[digit]) {
        event.preventDefault();
        event.stopPropagation();
        navigate(primaryNavDestinations[digit]);
        return;
      }
    }
    if (modifier && event.shiftKey && event.key.toLowerCase() === 'k') return;
    if (modifier && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openPalette();
      return;
    }
    if (modifier && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (typeof window.stonemarkSaveCurrent === 'function') window.stonemarkSaveCurrent();
      else if (typeof window.stonemarkViewBridge?.saveCurrent === 'function') window.stonemarkViewBridge.saveCurrent();
      else if (!document.body.classList.contains('c-product-mode')) document.querySelector('#review-save')?.click();
      return;
    }
    if (editing || modifier || event.altKey) return;
    if (isModalOrOverlayOpen()) return;
    if (event.key === '?') {
      void openKeyboardHelp();
      return;
    }
    if (pendingG) {
      pendingG = false;
      if (pendingGTimer !== null) {
        clearTimeout(pendingGTimer);
        pendingGTimer = null;
      }
      const path = destinations[event.key.toLowerCase()];
      if (path) {
        event.preventDefault();
        navigate(path);
      }
      return;
    }
    const lowerKey = String(event.key || '').toLowerCase();
    if (lowerKey === 'g' && !event.shiftKey) {
      pendingG = true;
      if (pendingGTimer !== null) clearTimeout(pendingGTimer);
      pendingGTimer = setTimeout(() => {
        pendingG = false;
        pendingGTimer = null;
      }, 900);
      pendingGTimer?.unref?.();
      return;
    }
    const currentHash = (location.hash.slice(1) || '/').split('?')[0];
    if (currentHash === '/workbench' && typeof workbenchKeyHandler === 'function' && !event.shiftKey) {
      const handled = workbenchKeyHandler(lowerKey, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }, true);
}
