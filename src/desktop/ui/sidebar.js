import { h } from './dom.js';

export const SIDEBAR_STORAGE_KEY = 'stonemark-sidebar-collapsed';
export const NARROW_SIDEBAR_BREAKPOINT = 900;

export function readStoredSidebarCollapsed(storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(SIDEBAR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeStoredSidebarCollapsed(collapsed, storage = globalThis.localStorage) {
  try {
    storage?.setItem?.(SIDEBAR_STORAGE_KEY, String(Boolean(collapsed)));
  } catch {
    /* ignore storage failures */
  }
}

export function computeMorePopoverPosition({
  btnRect,
  sidebarRect,
  popWidth,
  popHeight,
  viewportWidth,
  viewportHeight,
  collapsed,
  margin = 8,
}) {
  const maxLeft = Math.max(margin, viewportWidth - popWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - popHeight - margin);
  let left;
  let top;
  if (!collapsed) {
    left = Math.max(margin, Math.min(sidebarRect.left + 10, maxLeft));
    top = btnRect.top - popHeight - 8;
    if (top < margin) {
      top = Math.min(maxTop, btnRect.bottom + 8);
    }
  } else {
    left = Math.max(margin, Math.min(sidebarRect.right + 8, maxLeft));
    top = btnRect.bottom - popHeight;
  }
  return {
    left: Math.round(Math.max(margin, Math.min(left, maxLeft))),
    top: Math.round(Math.max(margin, Math.min(top, maxTop))),
  };
}

export function createSidebarController({
  host,
  appRoot,
  sidebar,
  toggleBtn,
  moreBtn,
  onNavigate,
  onOpenKeyboardHelp,
  win = globalThis.window,
  doc = globalThis.document,
  storage = globalThis.localStorage,
}) {
  let userCollapsed = readStoredSidebarCollapsed(storage);
  let narrowOverride = null;
  let rafId = 0;
  let settleTimer = null;
  let popover = null;
  let canvasSuspendedForPopover = false;
  const moreMenuCanvasOwner = Symbol('sidebar-more-popover');

  const isNarrow = () => (win?.innerWidth ?? 1440) <= NARROW_SIDEBAR_BREAKPOINT;
  const isCollapsed = () => (isNarrow() ? (narrowOverride ?? true) : userCollapsed);

  const stopBoundsAnimation = () => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const syncCanvasBounds = (force = false) => {
    void win?.stonemarkViewBridge?.syncCanvasBounds?.(force);
  };

  const scheduleBoundsSync = () => {
    stopBoundsAnimation();
    syncCanvasBounds(true);
    const start = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    const tick = () => {
      syncCanvasBounds(false);
      const now = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
      if (now - start < 240 && typeof win?.requestAnimationFrame === 'function') {
        rafId = win.requestAnimationFrame(tick);
      } else {
        rafId = 0;
        syncCanvasBounds(true);
      }
    };
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
    settleTimer = setTimeout(() => {
      settleTimer = null;
      syncCanvasBounds(true);
    }, 240);
    settleTimer?.unref?.();
  };

  const closeMorePopover = ({ restoreFocus = false } = {}) => {
    if (!popover) return false;
    popover.remove();
    popover = null;
    moreBtn?.setAttribute('aria-expanded', 'false');
    doc?.removeEventListener?.('pointerdown', onOutsidePointerDown, true);
    doc?.removeEventListener?.('keydown', onPopoverKeydown, true);
    if (canvasSuspendedForPopover) {
      canvasSuspendedForPopover = false;
      void win?.stonemarkReviewCanvas?.restore?.(moreMenuCanvasOwner);
    }
    if (restoreFocus) moreBtn?.focus?.();
    return true;
  };

  const onOutsidePointerDown = (event) => {
    if (!popover) return;
    const target = event.target;
    if (popover.contains(target) || moreBtn?.contains(target)) return;
    closeMorePopover();
  };

  const onPopoverKeydown = (event) => {
    if (!popover) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMorePopover({ restoreFocus: true });
    }
  };

  const positionPopover = () => {
    if (!popover || !moreBtn || !sidebar) return;
    const btnRect = moreBtn.getBoundingClientRect();
    const sidebarRect = sidebar.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const pos = computeMorePopoverPosition({
      btnRect,
      sidebarRect,
      popWidth: popRect.width || 184,
      popHeight: popRect.height || 180,
      viewportWidth: win?.innerWidth || 1440,
      viewportHeight: win?.innerHeight || 900,
      collapsed: appRoot.classList.contains('c-sidebar-collapsed'),
    });
    popover.style.left = `${pos.left}px`;
    popover.style.top = `${pos.top}px`;
  };

  const openMorePopover = async () => {
    if (!moreBtn || !host) return;
    if (popover) {
      closeMorePopover();
      return;
    }
    const collapsed = appRoot.classList.contains('c-sidebar-collapsed');
    if (collapsed && host.classList.contains('c-canvas-route') && win?.stonemarkReviewCanvas?.suspend) {
      canvasSuspendedForPopover = true;
      try {
        await win.stonemarkReviewCanvas.suspend(moreMenuCanvasOwner);
      } catch {
        canvasSuspendedForPopover = false;
      }
    }
    const isDark = host.dataset.theme === 'dark';
    const isEn = doc?.documentElement?.dataset?.locale === 'en-US';
    const menuItem = (label, hint, action) => {
      const btn = h('button', {
        class: 'c-more-popover-item',
        type: 'button',
        role: 'menuitem',
        onClick: () => {
          closeMorePopover();
          action();
        },
      }, [
        h('span', { text: label }),
        hint ? h('small', { text: hint }) : null,
      ]);
      return btn;
    };
    popover = h('div', {
      class: 'c-more-popover',
      role: 'menu',
      'aria-label': isEn ? 'More Actions' : '更多操作',
    }, [
      menuItem(isEn ? 'Home' : '首页', '', () => onNavigate?.('/')),
      menuItem(isEn ? 'Import Project' : '导入项目', '', () => onNavigate?.('/import')),
      menuItem(isEn ? 'States & Recovery' : '状态与异常', '', () => onNavigate?.('/states')),
      menuItem(isEn ? 'Keyboard Shortcuts' : '快捷键说明', '?', () => { void onOpenKeyboardHelp?.(); }),
      h('div', { class: 'c-more-popover-sep', role: 'separator' }),
      menuItem(
        isDark ? (isEn ? 'Switch to Light Theme' : '切换为浅色主题') : (isEn ? 'Switch to Dark Theme' : '切换为深色主题'),
        isDark ? (isEn ? 'Light' : '亮色') : (isEn ? 'Dark' : '暗色'),
        () => {
          win?.stonemarkTheme?.set?.(isDark ? 'light' : 'dark');
        },
      ),
      menuItem(
        isEn ? 'Language: 简体中文' : '切换语言：English',
        isEn ? '中文' : 'EN',
        () => {
          win?.stonemarkLocale?.set?.(isEn ? 'zh-CN' : 'en-US');
        },
      ),
    ]);
    host.append(popover);
    positionPopover();
    moreBtn.setAttribute('aria-expanded', 'true');
    doc?.addEventListener?.('pointerdown', onOutsidePointerDown, true);
    doc?.addEventListener?.('keydown', onPopoverKeydown, true);
    popover.querySelector('[role="menuitem"]')?.focus?.();
  };

  const applyState = (shouldSyncBounds = false) => {
    const collapsed = isCollapsed();
    const isEn = doc?.documentElement?.dataset?.locale === 'en-US';
    appRoot.classList.toggle('c-sidebar-collapsed', collapsed);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      const label = collapsed
        ? (isEn ? 'Expand sidebar' : '展开侧边栏')
        : (isEn ? 'Collapse sidebar' : '收起侧边栏');
      toggleBtn.setAttribute('aria-label', label);
      toggleBtn.setAttribute('title', label);
    }
    closeMorePopover();
    if (shouldSyncBounds) scheduleBoundsSync();
  };

  const toggle = () => {
    if (isNarrow()) {
      narrowOverride = !isCollapsed();
    } else {
      userCollapsed = !userCollapsed;
      writeStoredSidebarCollapsed(userCollapsed, storage);
    }
    applyState(true);
  };

  toggleBtn?.addEventListener('click', toggle);
  moreBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    void openMorePopover();
  });
  sidebar?.addEventListener('transitionend', (event) => {
    if (event.target === sidebar && event.propertyName === 'width') {
      syncCanvasBounds(true);
    }
  });

  let wasNarrow = isNarrow();
  const handleResize = () => {
    closeMorePopover();
    const nowNarrow = isNarrow();
    if (nowNarrow !== wasNarrow) {
      wasNarrow = nowNarrow;
      narrowOverride = null;
      applyState(true);
    }
  };
  const handleRoute = () => {
    closeMorePopover();
  };
  win?.addEventListener?.('resize', handleResize);
  win?.addEventListener?.('stonemark:route', handleRoute);

  applyState(false);

  return {
    isCollapsed,
    toggle,
    openMorePopover,
    closeMorePopover,
    refreshLabels: () => applyState(false),
    destroy() {
      stopBoundsAnimation();
      closeMorePopover();
      win?.removeEventListener?.('resize', handleResize);
      win?.removeEventListener?.('stonemark:route', handleRoute);
    },
  };
}
