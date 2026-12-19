import { h } from './dom.js';
import { iconEl } from './icons.js';
import { formatProjectDisplayName } from './labels.js';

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

export function computeProjectPopoverPosition({
  btnRect,
  sidebarRect,
  popWidth,
  popHeight,
  viewportWidth,
  viewportHeight,
  collapsed,
  margin = 8,
}) {
  const btnWidth = Number(btnRect?.width) > 0 ? Math.round(btnRect.width) : 0;
  const effectiveWidth = !collapsed && btnWidth > 0 ? btnWidth : popWidth;
  const maxLeft = Math.max(margin, viewportWidth - effectiveWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - popHeight - margin);
  let left;
  let top;
  if (!collapsed) {
    const sidebarLimit = sidebarRect && Number(sidebarRect.right) > 0
      ? Math.max(margin, Math.min(maxLeft, sidebarRect.right - effectiveWidth - margin))
      : maxLeft;
    left = Math.max(margin, Math.min(btnRect.left, sidebarLimit));
    top = btnRect.bottom + 6;
    if (top > maxTop) top = Math.max(margin, btnRect.top - popHeight - 6);
  } else {
    left = Math.max(margin, Math.min(sidebarRect.right + 8, maxLeft));
    top = Math.max(margin, Math.min(btnRect.top, maxTop));
  }
  return {
    left: Math.round(Math.max(margin, Math.min(left, maxLeft))),
    top: Math.round(Math.max(margin, Math.min(top, maxTop))),
    width: !collapsed && btnWidth > 0 ? btnWidth : null,
  };
}

export function createSidebarController({
  host,
  appRoot,
  sidebar,
  toggleBtn,
  moreBtn,
  projectBtn = null,
  onNavigate,
  onOpenKeyboardHelp,
  onSelectProject = null,
  onOpenDemo = null,
  loadProjects = null,
  win = globalThis.window,
  doc = globalThis.document,
  storage = globalThis.localStorage,
}) {
  let userCollapsed = readStoredSidebarCollapsed(storage);
  let narrowOverride = null;
  let rafId = 0;
  let settleTimer = null;
  let popover = null;
  let projectPopover = null;
  let canvasSuspendedForPopover = false;
  let canvasSuspendedForProject = false;
  let activeProject = { name: '', workspaceId: null, hasProject: false };
  const moreMenuCanvasOwner = Symbol('sidebar-more-popover');
  const projectMenuCanvasOwner = Symbol('sidebar-project-popover');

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

  const closeProjectPopover = ({ restoreFocus = false } = {}) => {
    if (!projectPopover) return false;
    projectPopover.remove();
    projectPopover = null;
    projectBtn?.setAttribute('aria-expanded', 'false');
    doc?.removeEventListener?.('pointerdown', onProjectOutsidePointerDown, true);
    doc?.removeEventListener?.('keydown', onProjectPopoverKeydown, true);
    if (canvasSuspendedForProject) {
      canvasSuspendedForProject = false;
      void win?.stonemarkReviewCanvas?.restore?.(projectMenuCanvasOwner);
    }
    if (restoreFocus) projectBtn?.focus?.();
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

  const onProjectOutsidePointerDown = (event) => {
    if (!projectPopover) return;
    const target = event.target;
    if (projectPopover.contains(target) || projectBtn?.contains(target)) return;
    closeProjectPopover();
  };

  const onProjectPopoverKeydown = (event) => {
    if (!projectPopover) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeProjectPopover({ restoreFocus: true });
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

  const positionProjectPopover = () => {
    if (!projectPopover || !projectBtn || !sidebar) return;
    const collapsed = appRoot.classList.contains('c-sidebar-collapsed');
    projectPopover.classList.toggle('c-from-collapsed', collapsed);
    if (projectPopover.dataset) {
      projectPopover.dataset.placement = collapsed ? 'collapsed' : 'expanded';
    }
    const btnRect = projectBtn.getBoundingClientRect();
    const sidebarRect = sidebar.getBoundingClientRect();
    if (!collapsed && Number(btnRect?.width) > 0) {
      projectPopover.style.width = `${Math.round(btnRect.width)}px`;
    } else {
      projectPopover.style.width = '';
    }
    const popRect = projectPopover.getBoundingClientRect();
    const pos = computeProjectPopoverPosition({
      btnRect,
      sidebarRect,
      popWidth: popRect.width || (collapsed ? 228 : 184),
      popHeight: popRect.height || 220,
      viewportWidth: win?.innerWidth || 1440,
      viewportHeight: win?.innerHeight || 900,
      collapsed,
    });
    projectPopover.style.left = `${pos.left}px`;
    projectPopover.style.top = `${pos.top}px`;
    if (pos.width) projectPopover.style.width = `${pos.width}px`;
  };

  const openMorePopover = async () => {
    if (!moreBtn || !host) return;
    closeProjectPopover();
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
      menuItem(isEn ? 'Import Project' : '导入项目', '', () => onNavigate?.('/import')),
      menuItem(isEn ? 'States & Recovery' : '状态与异常', '', () => onNavigate?.('/states')),
      menuItem(isEn ? 'Keyboard Shortcuts' : '快捷键说明', '?', () => { void onOpenKeyboardHelp?.(); }),
      h('div', { class: 'c-more-popover-sep', role: 'separator' }),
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

  const openProjectPopover = async () => {
    if (!projectBtn || !host) return;
    closeMorePopover();
    if (projectPopover) {
      closeProjectPopover();
      return;
    }
    let projects = [];
    const reviewCounts = new Map();
    try {
      const [raw, overview] = await Promise.all([
        (typeof loadProjects === 'function'
          ? Promise.resolve(loadProjects())
          : Promise.resolve(win?.stonemarkDesktop?.listProjects?.())).catch(() => []),
        (typeof win?.stonemarkDesktop?.getGlobalOverview === 'function'
          ? Promise.resolve(win.stonemarkDesktop.getGlobalOverview()).catch(() => null)
          : Promise.resolve(null)),
      ]);
      projects = Array.isArray(raw) ? raw : (Array.isArray(raw?.items) ? raw.items : []);
      if (Array.isArray(overview?.projects)) {
        for (const p of overview.projects) {
          const pwid = p?.workspaceId || p?.id;
          const cnt = Number(p?.review ?? p?.readyForReview ?? p?.readyForReviewCount ?? 0);
          if (pwid && Number.isFinite(cnt) && cnt > 0) {
            reviewCounts.set(String(pwid), Math.round(cnt));
          }
        }
      }
    } catch {
      projects = [];
    }
    if (host.classList.contains('c-canvas-route') && win?.stonemarkReviewCanvas?.suspend) {
      canvasSuspendedForProject = true;
      try {
        await win.stonemarkReviewCanvas.suspend(projectMenuCanvasOwner);
      } catch {
        canvasSuspendedForProject = false;
      }
    }
    const locale = doc?.documentElement?.dataset?.locale === 'en-US' ? 'en-US' : 'zh-CN';
    const isEn = locale === 'en-US';
    const listNodes = [];
    if (projects.length) {
      listNodes.push(h('div', { class: 'c-project-popover-head', text: isEn ? 'Switch Project' : '切换项目' }));
      for (const item of projects.slice(0, 10)) {
        const wid = item.workspaceId || item.id || '';
        const isCurrent = Boolean(wid && activeProject.workspaceId && wid === activeProject.workspaceId);
        const rawLabel = item.name || item.title || item.directory || '';
        const label = formatProjectDisplayName(rawLabel, locale) || (isEn ? 'Untitled Project' : '未命名项目');
        const directCount = Number(
          item.review
          ?? item.readyForReview
          ?? item.readyForReviewCount
          ?? item.pendingReviewCount
          ?? item.stats?.readyForReview
          ?? 0,
        );
        const reviewCount = Math.max(
          Number.isFinite(directCount) && directCount > 0 ? Math.round(directCount) : 0,
          reviewCounts.get(String(wid)) || 0,
        );
        const badgeTip = isEn ? `${reviewCount} awaiting verification` : `${reviewCount} 项待验收`;
        listNodes.push(h('button', {
          type: 'button',
          class: `c-project-popover-item${isCurrent ? ' c-on' : ''}`,
          role: 'menuitem',
          dataset: { switchWorkspace: wid },
          onClick: () => {
            closeProjectPopover();
            if (!isCurrent) void onSelectProject?.(item);
          },
        }, [
          h('span', { class: 'c-project-popover-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'c-project-popover-label', text: label }),
          reviewCount > 0
            ? h('span', {
              class: 'c-project-popover-badge c-tabular-nums',
              text: reviewCount > 99 ? '99+' : String(reviewCount),
              title: badgeTip,
              'aria-label': badgeTip,
            })
            : null,
          isCurrent ? iconEl('check', { className: 'c-project-popover-check', doc }) : null,
        ]));
      }
      listNodes.push(h('div', { class: 'c-more-popover-sep', role: 'separator' }));
      listNodes.push(h('button', {
        type: 'button',
        class: 'c-project-popover-item c-project-popover-action',
        role: 'menuitem',
        onClick: () => {
          closeProjectPopover();
          onNavigate?.('/projects');
        },
      }, [
        iconEl('projects', { className: 'c-project-popover-icon', doc }),
        h('span', { class: 'c-project-popover-label', text: isEn ? 'All Projects' : '管理全部项目' }),
      ]));
      listNodes.push(h('button', {
        type: 'button',
        class: 'c-project-popover-item c-project-popover-action',
        role: 'menuitem',
        onClick: () => {
          closeProjectPopover();
          onNavigate?.('/import');
        },
      }, [
        iconEl('plus', { className: 'c-project-popover-icon', doc }),
        h('span', { class: 'c-project-popover-label', text: isEn ? 'Import Folder…' : '导入本地目录…' }),
      ]));
    } else {
      listNodes.push(h('div', { class: 'c-project-popover-head', text: isEn ? 'Get Started' : '开始评审' }));
      listNodes.push(h('button', {
        type: 'button',
        class: 'c-project-popover-item c-project-popover-action c-project-popover-demo',
        role: 'menuitem',
        dataset: { projectPopoverDemo: '' },
        onClick: () => {
          closeProjectPopover();
          if (typeof onOpenDemo === 'function') {
            void onOpenDemo();
          } else if (typeof win?.stonemarkDesktop?.openDemoProject === 'function') {
            void win.stonemarkDesktop.openDemoProject();
          } else {
            onNavigate?.('/projects/templates');
          }
        },
      }, [
        iconEl('sparkles', { className: 'c-project-popover-icon', doc }),
        h('span', { class: 'c-project-popover-label', text: isEn ? 'Try Demo Project' : '体验示例项目' }),
      ]));
      listNodes.push(h('button', {
        type: 'button',
        class: 'c-project-popover-item c-project-popover-action',
        role: 'menuitem',
        dataset: { projectPopoverImport: '' },
        onClick: () => {
          closeProjectPopover();
          onNavigate?.('/import');
        },
      }, [
        iconEl('folder', { className: 'c-project-popover-icon', doc }),
        h('span', { class: 'c-project-popover-label', text: isEn ? 'Import Folder…' : '导入本地目录…' }),
      ]));
      listNodes.push(h('div', { class: 'c-more-popover-sep', role: 'separator' }));
      listNodes.push(h('button', {
        type: 'button',
        class: 'c-project-popover-item c-project-popover-action',
        role: 'menuitem',
        onClick: () => {
          closeProjectPopover();
          onNavigate?.('/projects');
        },
      }, [
        iconEl('projects', { className: 'c-project-popover-icon', doc }),
        h('span', { class: 'c-project-popover-label', text: isEn ? 'All Projects' : '管理全部项目' }),
      ]));
    }

    const collapsed = appRoot.classList.contains('c-sidebar-collapsed');
    projectPopover = h('div', {
      class: `c-project-popover${collapsed ? ' c-from-collapsed' : ''}`,
      role: 'menu',
      'aria-label': isEn ? 'Switch Project' : '切换项目',
      dataset: { placement: collapsed ? 'collapsed' : 'expanded' },
    }, listNodes);
    host.append(projectPopover);
    positionProjectPopover();
    projectBtn.setAttribute('aria-expanded', 'true');
    doc?.addEventListener?.('pointerdown', onProjectOutsidePointerDown, true);
    doc?.addEventListener?.('keydown', onProjectPopoverKeydown, true);
    projectPopover.querySelector('[role="menuitem"]')?.focus?.();
  };

  const syncProjectPillLabels = () => {
    if (!projectBtn) return;
    const locale = doc?.documentElement?.dataset?.locale === 'en-US' ? 'en-US' : 'zh-CN';
    const isEn = locale === 'en-US';
    const nameEl = projectBtn.querySelector('.c-project-name');
    const formattedName = activeProject.hasProject && activeProject.name
      ? formatProjectDisplayName(activeProject.name, locale)
      : '';
    const displayName = formattedName || (isEn ? 'Select Project' : '选择项目');
    if (nameEl) nameEl.textContent = displayName;
    else projectBtn.textContent = displayName;
    projectBtn.classList?.toggle?.('c-has-project', Boolean(activeProject.hasProject));
    const tooltip = formattedName
      ? (isEn ? `Current project: ${formattedName} · Click to switch` : `当前项目：${formattedName} · 点击快速切换`)
      : (isEn ? 'No project open · Click to switch or import' : '未打开项目 · 点击切换或导入项目');
    projectBtn.setAttribute('title', tooltip);
    projectBtn.setAttribute('aria-label', tooltip);
  };

  const setCurrentProject = (info = {}) => {
    const workspaceId = info?.workspaceId || null;
    const hasProject = typeof info?.hasProject === 'boolean'
      ? info.hasProject
      : Boolean(workspaceId);
    activeProject = {
      name: hasProject && info?.name ? String(info.name) : '',
      workspaceId: hasProject ? workspaceId : null,
      hasProject,
    };
    syncProjectPillLabels();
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
    syncProjectPillLabels();
    closeMorePopover();
    closeProjectPopover();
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
  projectBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    void openProjectPopover();
  });
  sidebar?.addEventListener('transitionend', (event) => {
    if (event.target === sidebar && event.propertyName === 'width') {
      syncCanvasBounds(true);
    }
  });

  let wasNarrow = isNarrow();
  const handleResize = () => {
    closeMorePopover();
    closeProjectPopover();
    const nowNarrow = isNarrow();
    if (nowNarrow !== wasNarrow) {
      wasNarrow = nowNarrow;
      narrowOverride = null;
      applyState(true);
    }
  };
  const handleRoute = () => {
    closeMorePopover();
    closeProjectPopover();
  };
  win?.addEventListener?.('resize', handleResize);
  win?.addEventListener?.('stonemark:route', handleRoute);

  applyState(false);

  return {
    isCollapsed,
    toggle,
    openMorePopover,
    closeMorePopover,
    openProjectPopover,
    closeProjectPopover,
    setCurrentProject,
    refreshLabels: () => applyState(false),
    destroy() {
      stopBoundsAnimation();
      closeMorePopover();
      closeProjectPopover();
      win?.removeEventListener?.('resize', handleResize);
      win?.removeEventListener?.('stonemark:route', handleRoute);
    },
  };
}
