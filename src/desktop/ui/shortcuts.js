import { back, navigate } from './router.js';
import { closePalette, openPalette } from './palette.js';

const destinations = { h: '/', w: '/workbench', b: '/board', f: '/flows', p: '/projects', s: '/settings' };
let pendingG = false;
const keysCanvasOwner = Symbol('keyboard-help');
let keysTrigger = null;
let keysOpening = false;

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

export function installShortcuts() {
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
    if (event.key === '?') {
      void openKeyboardHelp();
      return;
    }
    if (pendingG) {
      pendingG = false;
      const path = destinations[event.key.toLowerCase()];
      if (path) navigate(path);
      return;
    }
    if (event.key.toLowerCase() === 'g') {
      pendingG = true;
      setTimeout(() => { pendingG = false; }, 900);
    }
  }, true);
}
