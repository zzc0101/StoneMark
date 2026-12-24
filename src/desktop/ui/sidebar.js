export const SIDEBAR_STORAGE_KEY = 'stonemark-sidebar-collapsed';
export const NARROW_SIDEBAR_BREAKPOINT = 900;

/** 三态主题切换顺序：跟随系统 → 浅色模式 → 深色模式 → 跟随系统 */
export const THEME_PREFERENCE_CYCLE = Object.freeze(['system', 'light', 'dark']);

export function normalizeThemePreference(pref) {
  return THEME_PREFERENCE_CYCLE.includes(pref) ? pref : 'system';
}

export function nextThemePreference(pref) {
  const normalized = normalizeThemePreference(pref);
  const idx = THEME_PREFERENCE_CYCLE.indexOf(normalized);
  return THEME_PREFERENCE_CYCLE[(idx + 1) % THEME_PREFERENCE_CYCLE.length];
}

export function getThemeToggleMeta(pref, isEn = false) {
  const preference = normalizeThemePreference(pref);
  if (preference === 'light') {
    return {
      preference,
      icon: 'sun',
      nextPreference: 'dark',
      label: isEn ? 'Theme: Light (Click for Dark)' : '外观：浅色模式（点击切换深色）',
    };
  }
  if (preference === 'dark') {
    return {
      preference,
      icon: 'moon',
      nextPreference: 'system',
      label: isEn ? 'Theme: Dark (Click for System)' : '外观：深色模式（点击跟随系统）',
    };
  }
  return {
    preference: 'system',
    icon: 'monitor',
    nextPreference: 'light',
    label: isEn ? 'Theme: Follow System (Click for Light)' : '外观：跟随系统（点击切换浅色）',
  };
}

export function getLocaleToggleMeta(locale = 'zh-CN') {
  const isEn = locale === 'en-US';
  return {
    locale: isEn ? 'en-US' : 'zh-CN',
    icon: 'globe',
    nextLocale: isEn ? 'zh-CN' : 'en-US',
    label: isEn ? 'Switch Language: 简体中文' : '切换语言：English',
  };
}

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

export function createSidebarController({
  appRoot,
  sidebar,
  toggleBtn,
  win = globalThis.window,
  doc = globalThis.document,
  storage = globalThis.localStorage,
}) {
  let userCollapsed = readStoredSidebarCollapsed(storage);
  let narrowOverride = null;
  let rafId = 0;
  let settleTimer = null;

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

  const applyState = (shouldSyncBounds = false) => {
    const collapsed = isCollapsed();
    const isEn = doc?.documentElement?.dataset?.locale === 'en-US';
    const isMac = win?.stonemarkDesktop?.platform === 'darwin';
    const modKey = isMac ? '⌘' : 'Ctrl+';
    appRoot.classList.toggle('c-sidebar-collapsed', collapsed);
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      const label = collapsed
        ? (isEn ? 'Expand sidebar' : '展开侧边栏')
        : (isEn ? 'Collapse sidebar' : '收起侧边栏');
      toggleBtn.setAttribute('aria-label', label);
      toggleBtn.setAttribute('data-tooltip', label);
      toggleBtn.setAttribute('data-tooltip-kbd', `${modKey}\\`);
      toggleBtn.setAttribute('data-tooltip-pos', 'right');
      toggleBtn.removeAttribute?.('title');
    }
    const searchBtn = sidebar?.querySelector?.('[data-search]');
    if (searchBtn) {
      const searchLabel = searchBtn.querySelector?.('.c-sidebar-search-label');
      const labelText = isEn ? 'Quick search…' : '快速搜索…';
      if (searchLabel) searchLabel.textContent = labelText;
      const ariaText = isEn ? 'Quick search' : '快速搜索';
      searchBtn.setAttribute('aria-label', ariaText);
      searchBtn.setAttribute('data-tooltip', ariaText);
      searchBtn.setAttribute('data-tooltip-kbd', `${modKey}K`);
      searchBtn.setAttribute('data-tooltip-pos', 'right');
      searchBtn.removeAttribute?.('title');
      if (searchBtn.dataset) searchBtn.dataset.searchStyle = 'pill-a';
    }
    const navLinks = sidebar?.querySelectorAll?.('.c-mainnav.c-sidebar-nav a');
    if (navLinks) {
      for (const link of navLinks) {
        const text = (link.querySelector?.('.c-nav-label')?.textContent || link.getAttribute?.('aria-label') || link.getAttribute?.('title') || '').trim();
        if (text) {
          if (!link.getAttribute?.('aria-label')) link.setAttribute('aria-label', text);
          if (collapsed) {
            link.setAttribute('data-tooltip', text);
            link.setAttribute('data-tooltip-pos', 'right');
          } else {
            link.removeAttribute?.('data-tooltip');
            link.removeAttribute?.('data-tooltip-pos');
          }
          link.removeAttribute?.('title');
        }
      }
    }
    const toolPos = collapsed ? 'right' : 'top';
    const toolBtns = sidebar?.querySelectorAll?.('.c-sidebar-foot-tools [data-tooltip], .c-sidebar-tool-btn');
    if (toolBtns) {
      for (const btn of toolBtns) {
        btn.setAttribute('data-tooltip-pos', toolPos);
        btn.removeAttribute?.('title');
      }
    }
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
  sidebar?.addEventListener('transitionend', (event) => {
    if (event.target === sidebar && event.propertyName === 'width') {
      syncCanvasBounds(true);
    }
  });

  let wasNarrow = isNarrow();
  const handleResize = () => {
    const nowNarrow = isNarrow();
    if (nowNarrow !== wasNarrow) {
      wasNarrow = nowNarrow;
      narrowOverride = null;
      applyState(true);
    }
  };
  win?.addEventListener?.('resize', handleResize);

  applyState(false);

  return {
    isCollapsed,
    toggle,
    refreshLabels: () => applyState(false),
    destroy() {
      stopBoundsAnimation();
      win?.removeEventListener?.('resize', handleResize);
    },
  };
}
