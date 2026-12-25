import { h, button, closeAllDropdowns } from './components.js';
import { iconEl } from './icons.js';
import { moduleLabel, pageLabel, formatProjectDisplayName } from './labels.js';

/** 顶栏动态最近页签最大停靠数量（超出后按 LRU 淘汰最久未访问页签）。 */
export const MAX_RECENT_PAGE_TABS = 5;

/** 工作台查看模式与标注模式共享的动态页签状态存储（按 workspaceId 隔离）。 */
export const workspaceOpenTabsStore = new Map();

/**
 * 同步指定工作区的动态 LRU 最近页签集合。
 * @param {string} workspaceId
 * @param {Array<{pageId: string}>} allPages
 * @param {string} activePageId
 * @returns {{ tabIds: string[], lru: string[] }}
 */
export function syncWorkspaceOpenTabs(workspaceId, allPages, activePageId) {
  const wsKey = workspaceId || '__default__';
  const validIds = new Set((allPages || []).map((item) => item.pageId));
  let state = workspaceOpenTabsStore.get(wsKey);
  if (!state) {
    state = { tabIds: [], lru: [] };
    workspaceOpenTabsStore.set(wsKey, state);
  }
  state.tabIds = state.tabIds.filter((id) => validIds.has(id));
  state.lru = state.lru.filter((id) => validIds.has(id));

  const resolvedActive = activePageId && validIds.has(activePageId)
    ? activePageId
    : (allPages?.[0]?.pageId || '');
  if (resolvedActive) {
    state.lru = [...state.lru.filter((id) => id !== resolvedActive), resolvedActive];
    if (!state.tabIds.includes(resolvedActive)) {
      state.tabIds.push(resolvedActive);
    }
    while (state.tabIds.length > MAX_RECENT_PAGE_TABS) {
      const evictId = state.lru.find((id) => id !== resolvedActive && state.tabIds.includes(id));
      if (!evictId) break;
      state.tabIds = state.tabIds.filter((id) => id !== evictId);
      state.lru = state.lru.filter((id) => id !== evictId);
    }
  }
  return state;
}

/**
 * 计算当前页面的上一页与下一页。
 * @param {Array<{pageId: string}>} allPages
 * @param {string} activePageId
 * @returns {{ prevPage: object|null, nextPage: object|null }}
 */
export function getAdjacentPages(allPages, activePageId) {
  const list = Array.isArray(allPages) ? allPages : [];
  if (!list.length) return { prevPage: null, nextPage: null };
  const currentId = activePageId || '';
  const idx = list.findIndex((item) => item.pageId === currentId);
  if (idx < 0) {
    return { prevPage: null, nextPage: list.length > 1 ? list[1] : null };
  }
  return {
    prevPage: idx > 0 ? list[idx - 1] : null,
    nextPage: idx < list.length - 1 ? list[idx + 1] : null,
  };
}

/**
 * 将下拉弹层精准定位到触发按钮正下方：上下紧挨、水平优先与触发按钮左边缘对齐，
 * 超出容器右/左边界时自动钳位在容器内侧留白内；在无真实布局测量环境返回 null 以回退 CSS 默认位置。
 */
export function positionPopoverToTrigger(popover, trigger, container, options = {}) {
  if (!popover || !trigger || !container) return null;
  if (typeof trigger.getBoundingClientRect !== 'function' || typeof container.getBoundingClientRect !== 'function') {
    return null;
  }
  const triggerRect = trigger.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  if (
    !triggerRect || !containerRect
    || !(triggerRect.width > 0 && triggerRect.height > 0)
    || !(containerRect.width > 0 && containerRect.height > 0)
  ) {
    return null;
  }
  const gap = Number.isFinite(options.gap) ? Number(options.gap) : 4;
  const edgePadding = Number.isFinite(options.edgePadding) ? Number(options.edgePadding) : 8;
  const preferredWidth = Number.isFinite(options.preferredWidth) ? Number(options.preferredWidth) : 332;
  const measuredWidth = typeof popover.getBoundingClientRect === 'function'
    ? Number(popover.getBoundingClientRect()?.width) || 0
    : 0;
  const width = Math.min(measuredWidth > 0 ? measuredWidth : preferredWidth, Math.max(220, containerRect.width - edgePadding * 2));
  const rawLeft = triggerRect.left - containerRect.left;
  const maxLeft = Math.max(edgePadding, containerRect.width - edgePadding - width);
  const left = Math.round(Math.min(Math.max(edgePadding, rawLeft), maxLeft));
  const top = Math.max(edgePadding, Math.round(triggerRect.bottom - containerRect.top + gap));
  const maxHeight = Math.max(140, Math.min(520, Math.floor(containerRect.height - top - 10)));

  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
  popover.style.right = 'auto';
  popover.style.maxHeight = `${maxHeight}px`;

  return {
    left: containerRect.left + left,
    top: containerRect.top + top,
    right: containerRect.left + left + width,
    bottom: containerRect.top + top + maxHeight,
    width,
    height: maxHeight,
  };
}

/**
 * 构建工作台查看模式与标注模式共享的顶栏导航区（面包屑、上下页、动态页签栏与全部页面可搜索弹层）。
 * @param {{
 *   container: HTMLElement,
 *   getState: () => {
 *     workspaceId?: string|null,
 *     index?: object|null,
 *     project?: object|null,
 *     pages: Array<object>,
 *     activePageId?: string|null,
 *     disabled?: boolean,
 *     emptyTabText?: string,
 *   },
 *   onBackProjects: () => void,
 *   onSelectPage: (page: object) => void,
 *   onBeforeOpenPopover?: () => void,
 *   onPopoverBoundsChange?: (rect: object|null) => void,
 *   tabAriaLabel?: string,
 * }} options
 */
export function createWorkbenchNav(options) {
  const {
    container,
    getState,
    onBackProjects,
    onSelectPage,
    onBeforeOpenPopover,
    onPopoverBoundsChange,
    tabAriaLabel = '项目页面',
  } = options;

  const breadcrumb = h('div', { class: 'c-wb-breadcrumb', role: 'navigation', 'aria-label': '项目导航' });
  const navHistory = h('div', { class: 'c-wb-nav-history', role: 'group', 'aria-label': '切换上一页或下一页' });
  const tabs = h('div', { class: 'c-tabstrip', role: 'tablist', 'aria-label': tabAriaLabel });
  const pagePickerHost = h('div', { class: 'c-wb-page-picker-host', hidden: true });
  const tabsBar = h('div', { class: 'c-wb-tabs-bar' }, [tabs, pagePickerHost]);

  let prevPageBtn = null;
  let nextPageBtn = null;
  let pageTriggerEl = null;
  let pagePopoverEl = null;
  let pagePopoverCleanup = null;
  let pageSearchQuery = '';
  let pageActiveIdx = 0;

  const readState = () => {
    const raw = getState() || {};
    return {
      workspaceId: raw.workspaceId || '',
      index: raw.index || null,
      project: raw.project || null,
      pages: Array.isArray(raw.pages) ? raw.pages : [],
      activePageId: raw.activePageId || '',
      disabled: Boolean(raw.disabled),
      emptyTabText: raw.emptyTabText || '暂无已登记页面',
    };
  };

  const isPagePopoverOpen = () => Boolean(pagePopoverEl);

  const closePagePopover = ({ restoreFocus = false } = {}) => {
    if (pagePopoverCleanup) {
      pagePopoverCleanup();
      pagePopoverCleanup = null;
    }
    if (pagePopoverEl) {
      pagePopoverEl.remove();
      pagePopoverEl = null;
    }
    container?.classList?.remove('c-page-open');
    onPopoverBoundsChange?.(null);
    if (pageTriggerEl) {
      pageTriggerEl.setAttribute('aria-expanded', 'false');
      pageTriggerEl.classList.remove('c-open');
      if (restoreFocus && pageTriggerEl.isConnected) pageTriggerEl.focus?.();
    }
  };

  const selectPage = (page) => {
    const st = readState();
    if (!page?.pageId || st.disabled) return;
    closePagePopover();
    if (page.pageId === st.activePageId) return;
    onSelectPage?.(page);
  };

  const stepAdjacentPage = (delta) => {
    const st = readState();
    if (st.disabled) return;
    const { prevPage, nextPage } = getAdjacentPages(st.pages, st.activePageId);
    const target = delta < 0 ? prevPage : nextPage;
    if (target?.pageId) selectPage(target);
  };

  const syncNavButtons = () => {
    const st = readState();
    const { prevPage, nextPage } = getAdjacentPages(st.pages, st.activePageId);
    if (prevPageBtn) {
      prevPageBtn.disabled = st.disabled || !prevPage;
      prevPageBtn.setAttribute('data-tooltip', prevPage ? `上一页：${pageLabel(prevPage, st.index)}` : '已是第一页');
    }
    if (nextPageBtn) {
      nextPageBtn.disabled = st.disabled || !nextPage;
      nextPageBtn.setAttribute('data-tooltip', nextPage ? `下一页：${pageLabel(nextPage, st.index)}` : '已是最后一页');
    }
  };

  const renderBreadcrumb = () => {
    const st = readState();
    const rawProjectName = st.index?.project?.name || st.project?.name || '';
    const displayProjectName = formatProjectDisplayName(rawProjectName) || '当前项目';
    breadcrumb.replaceChildren(
      button(iconEl('chevron-left'), {
        class: 'c-icon-tool c-icon-tool-sm c-wb-back-projects',
        'data-tooltip': '返回项目列表',
        'aria-label': '返回项目列表',
        dataset: { wbBackProjects: '' },
        onClick: () => {
          closePagePopover();
          onBackProjects?.();
        },
      }),
      h('span', {
        class: 'c-wb-project-crumb',
        'data-tooltip': displayProjectName,
        dataset: { wbProjectName: '' },
        text: displayProjectName,
      }),
      h('span', { class: 'c-wb-sep', 'aria-hidden': 'true' }),
    );
  };

  const renderNavHistory = () => {
    prevPageBtn = button(iconEl('arrow-left'), {
      class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined c-wb-nav-btn',
      'aria-label': '上一页',
      'data-tooltip': '已是第一页',
      disabled: true,
      dataset: { wbPagePrev: '' },
      onClick: () => stepAdjacentPage(-1),
    });
    nextPageBtn = button(iconEl('arrow-right'), {
      class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined c-wb-nav-btn',
      'aria-label': '下一页',
      'data-tooltip': '已是最后一页',
      disabled: true,
      dataset: { wbPageNext: '' },
      onClick: () => stepAdjacentPage(1),
    });
    navHistory.replaceChildren(prevPageBtn, nextPageBtn);
    syncNavButtons();
  };

  const closeOpenTab = (targetPageId) => {
    const st = readState();
    if (st.disabled) return;
    const wsKey = st.workspaceId || '__default__';
    const state = workspaceOpenTabsStore.get(wsKey);
    if (!state || state.tabIds.length <= 1) return;
    const idx = state.tabIds.indexOf(targetPageId);
    if (idx < 0) return;
    state.tabIds = state.tabIds.filter((id) => id !== targetPageId);
    state.lru = state.lru.filter((id) => id !== targetPageId);
    if (targetPageId === st.activePageId) {
      const fallbackId = state.tabIds[Math.min(idx, state.tabIds.length - 1)] || state.tabIds[0];
      const fallbackPage = st.pages.find((item) => item.pageId === fallbackId);
      if (fallbackPage) {
        selectPage(fallbackPage);
        return;
      }
    }
    renderTabs();
  };

  const openPagePopover = () => {
    if (pagePopoverEl) {
      closePagePopover();
      return;
    }
    const st = readState();
    if (st.disabled) return;
    closeAllDropdowns();
    onBeforeOpenPopover?.();
    const allPages = st.pages;
    if (!allPages.length) return;
    const modules = st.index?.project?.modules || [];
    const moduleMap = new Map(modules.map((mod) => [mod.id, moduleLabel(mod)]));
    const currentPageId = st.activePageId;
    const fileStem = (item) => String(item.path || '').split('/').filter(Boolean).pop() || '';

    const popover = h('div', {
      class: 'c-rev-popover c-page-popover c-popover-surface',
      role: 'dialog',
      'aria-label': '全部页面',
      dataset: { pagePopover: '' },
    });

    const headTitle = h('strong', { class: 'c-rev-popover-title', text: '全部页面' });
    const headBadge = h('span', { class: 'c-page-popover-badge', text: String(allPages.length) });
    const closeBtn = button(iconEl('close'), {
      class: 'c-icon-tool c-icon-tool-sm c-rev-head-btn',
      'aria-label': '关闭页面列表',
      'data-tooltip': '关闭页面列表',
      onClick: () => closePagePopover({ restoreFocus: true }),
    });
    const headTop = h('div', { class: 'c-rev-head-top' }, [
      h('span', { class: 'c-page-head-left' }, [headTitle, headBadge]),
      closeBtn,
    ]);

    const searchInput = h('input', {
      type: 'search',
      class: 'c-rev-search-input c-page-search-input',
      value: pageSearchQuery,
      placeholder: '搜索页面名称、模块或路径…',
      'aria-label': '搜索项目页面',
      dataset: { pageSearch: '' },
    });
    const searchClearBtn = button(iconEl('close'), {
      class: 'c-icon-tool c-icon-tool-sm c-rev-search-clear',
      'aria-label': '清空搜索',
      'data-tooltip': '清空搜索',
      hidden: !pageSearchQuery,
      dataset: { pageSearchClear: '' },
      onClick: () => {
        pageSearchQuery = '';
        pageActiveIdx = 0;
        searchInput.value = '';
        searchClearBtn.hidden = true;
        renderList();
        searchInput.focus?.();
      },
    });
    const searchWrap = h('div', { class: 'c-rev-search-wrap' }, [
      iconEl('search', 'c-rev-search-icon'),
      searchInput,
      searchClearBtn,
    ]);
    const popoverHead = h('div', { class: 'c-rev-popover-head' }, [headTop, searchWrap]);
    const listWrap = h('div', { class: 'c-rev-list c-page-list', role: 'listbox', 'aria-label': '项目页面列表', dataset: { pageList: '' } });
    const popoverFoot = h('div', { class: 'c-rev-popover-foot', dataset: { pageFooter: '' } });

    let flatFiltered = [];

    const renderList = () => {
      const latest = readState();
      const latestPages = latest.pages;
      const activeId = latest.activePageId;
      const rawQuery = String(pageSearchQuery || '').trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/u).filter(Boolean) : [];

      const matched = latestPages.filter((item) => {
        if (!tokens.length) return true;
        const name = pageLabel(item, latest.index);
        const modName = item.moduleId ? (moduleMap.get(item.moduleId) || '') : '';
        const haystack = [name, modName, item.path || '', item.pageId || ''].join(' ').toLowerCase();
        return tokens.every((tok) => haystack.includes(tok));
      });

      const groups = [];
      if (modules.length > 1) {
        const covered = new Set();
        for (const mod of modules) {
          const modPages = matched.filter((item) => item.moduleId === mod.id);
          if (!modPages.length) continue;
          modPages.forEach((item) => covered.add(item.pageId));
          groups.push({ label: moduleLabel(mod), items: modPages });
        }
        const rest = matched.filter((item) => !covered.has(item.pageId));
        if (rest.length) groups.push({ label: groups.length ? '其他页面' : '', items: rest });
      } else {
        groups.push({ label: '', items: matched });
      }

      flatFiltered = groups.flatMap((g) => g.items);
      if (pageActiveIdx >= flatFiltered.length) pageActiveIdx = Math.max(0, flatFiltered.length - 1);
      if (pageActiveIdx < 0) pageActiveIdx = 0;

      listWrap.replaceChildren();
      if (!flatFiltered.length) {
        const emptyNodes = [
          h('span', { class: 'c-rev-empty-text', text: '没有匹配的页面' }),
        ];
        if (rawQuery) {
          emptyNodes.push(button('清空筛选', {
            class: 'c-sm c-ghost c-rev-empty-clear',
            onClick: () => {
              pageSearchQuery = '';
              pageActiveIdx = 0;
              searchInput.value = '';
              searchClearBtn.hidden = true;
              renderList();
              searchInput.focus?.();
            },
          }));
        }
        listWrap.append(h('div', { class: 'c-rev-empty', dataset: { pageEmpty: '' } }, emptyNodes));
      } else {
        let flatIndex = 0;
        for (const group of groups) {
          if (group.label) {
            listWrap.append(h('div', { class: 'c-page-group-label', text: group.label }));
          }
          for (const item of group.items) {
            const idx = flatIndex++;
            const isCurrent = item.pageId === activeId;
            const isFocused = idx === pageActiveIdx;
            const name = pageLabel(item, latest.index);
            const pathText = String(item.path || fileStem(item) || '');
            const row = h('button', {
              type: 'button',
              class: `c-page-item${isCurrent ? ' c-is-current' : ''}${isFocused ? ' c-is-active' : ''}`,
              role: 'option',
              'aria-selected': String(isCurrent),
              dataset: { pageOption: item.pageId, pageIndex: String(idx) },
              onClick: () => selectPage(item),
              onMouseenter: () => {
                if (pageActiveIdx === idx) return;
                listWrap.querySelector('.c-page-item.c-is-active')?.classList.remove('c-is-active');
                row.classList.add('c-is-active');
                pageActiveIdx = idx;
              },
            }, [
              h('span', { class: 'c-page-item-main' }, [
                h('span', { class: 'c-page-item-top' }, [
                  h('span', { class: 'c-page-item-title', text: name }),
                  isCurrent ? h('span', { class: 'c-rev-badge c-rev-badge-current', text: '当前' }) : null,
                ]),
                pathText ? h('span', { class: 'c-page-item-path', text: pathText }) : null,
              ]),
              isCurrent ? iconEl('check', 'c-page-item-check') : null,
            ]);
            listWrap.append(row);
          }
        }
      }

      const footCount = rawQuery
        ? `匹配 ${flatFiltered.length} / ${latestPages.length} 个页面`
        : `共 ${latestPages.length} 个页面`;
      popoverFoot.replaceChildren(
        h('span', { class: 'c-rev-foot-count', text: footCount }),
        h('span', { class: 'c-page-foot-hint', text: '↑↓ 选择 · ↵ 切换' }),
      );
    };

    searchInput.addEventListener('input', (event) => {
      pageSearchQuery = String(event.target?.value ?? '');
      pageActiveIdx = 0;
      searchClearBtn.hidden = !pageSearchQuery;
      renderList();
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!flatFiltered.length) return;
        pageActiveIdx = (pageActiveIdx + 1) % flatFiltered.length;
        renderList();
        listWrap.querySelector(`[data-page-index="${pageActiveIdx}"]`)?.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (!flatFiltered.length) return;
        pageActiveIdx = (pageActiveIdx - 1 + flatFiltered.length) % flatFiltered.length;
        renderList();
        listWrap.querySelector(`[data-page-index="${pageActiveIdx}"]`)?.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const chosenPage = flatFiltered[pageActiveIdx];
        if (chosenPage?.pageId) selectPage(chosenPage);
      }
    });

    popover.append(popoverHead, listWrap, popoverFoot);
    const initialIdx = Math.max(0, allPages.findIndex((item) => item.pageId === currentPageId));
    pageActiveIdx = pageSearchQuery ? 0 : initialIdx;
    renderList();

    const onWheelStop = (event) => {
      event.stopPropagation();
    };
    const onDocPointerDown = (event) => {
      if (pagePickerHost.contains?.(event.target) || popover.contains?.(event.target)) return;
      closePagePopover();
    };
    const onDocKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePagePopover({ restoreFocus: true });
      }
    };
    const syncPopoverPosition = () => {
      if (!pagePopoverEl || !pageTriggerEl) return;
      const rect = positionPopoverToTrigger(pagePopoverEl, pageTriggerEl, container, { gap: 4, edgePadding: 8, preferredWidth: 332 });
      onPopoverBoundsChange?.(rect);
    };
    const onWinResize = () => syncPopoverPosition();
    popover.addEventListener('wheel', onWheelStop);
    document.addEventListener?.('pointerdown', onDocPointerDown, true);
    document.addEventListener?.('keydown', onDocKeyDown, true);
    window.addEventListener?.('resize', onWinResize);
    pagePopoverCleanup = () => {
      popover.removeEventListener('wheel', onWheelStop);
      document.removeEventListener?.('pointerdown', onDocPointerDown, true);
      document.removeEventListener?.('keydown', onDocKeyDown, true);
      window.removeEventListener?.('resize', onWinResize);
    };

    pagePopoverEl = popover;
    container?.classList?.add('c-page-open');
    if (pageTriggerEl) {
      pageTriggerEl.setAttribute('aria-expanded', 'true');
      pageTriggerEl.classList.add('c-open');
    }
    container?.append(popover);
    syncPopoverPosition();
    listWrap.querySelector('.c-page-item.c-is-current')?.scrollIntoView?.({ block: 'nearest' });
    searchInput.focus?.();
  };

  const renderTabs = () => {
    tabs.replaceChildren();
    pagePickerHost.replaceChildren();
    pageTriggerEl = null;
    syncNavButtons();
    const st = readState();
    const allPages = st.pages;
    const currentPageId = st.activePageId;
    const pageById = new Map(allPages.map((item) => [item.pageId, item]));
    const openState = syncWorkspaceOpenTabs(st.workspaceId, allPages, currentPageId);
    const listed = openState.tabIds.map((id) => pageById.get(id)).filter(Boolean);
    const showClose = listed.length > 1;

    for (const item of listed) {
      const isCurrent = item.pageId === currentPageId;
      const labelText = pageLabel(item, st.index);
      const tab = button([
        h('span', { class: 'c-wb-tab-label', text: labelText }),
      ], {
        class: `c-tab${isCurrent ? ' c-on' : ''}`,
        role: 'tab',
        'aria-selected': String(isCurrent),
        disabled: st.disabled,
        dataset: { pageTab: item.pageId },
        ...(labelText.length > 10 ? { 'data-tooltip': labelText } : {}),
        onClick: () => selectPage(item),
      });
      if (showClose) {
        const closeBtn = button(iconEl('close'), {
          class: 'c-wb-tab-close',
          'aria-label': `关闭页签：${labelText}`,
          'data-tooltip': '关闭页签',
          disabled: st.disabled,
          dataset: { wbTabClose: item.pageId },
          onClick: (event) => {
            event.stopPropagation();
            closeOpenTab(item.pageId);
          },
        });
        tabs.append(h('div', {
          class: `c-wb-tab-item${isCurrent ? ' c-on' : ''}`,
          dataset: { wbTabItem: item.pageId },
        }, [tab, closeBtn]));
      } else {
        tabs.append(h('div', {
          class: `c-wb-tab-item c-wb-tab-single${isCurrent ? ' c-on' : ''}`,
          dataset: { wbTabItem: item.pageId },
        }, [tab]));
      }
    }

    if (allPages.length > 1) {
      const trigger = button([
        iconEl('layers', 'c-wb-page-trigger-icon'),
        h('span', { class: 'c-wb-page-trigger-text', text: `全部页面 (${allPages.length})` }),
        iconEl('chevron-down', 'c-wb-page-trigger-caret'),
      ], {
        class: `c-sm c-wb-page-select${pagePopoverEl ? ' c-open' : ''}`,
        'aria-label': '切换全部页面',
        'aria-haspopup': 'dialog',
        'aria-expanded': String(Boolean(pagePopoverEl)),
        'data-tooltip': `共 ${allPages.length} 个已登记页面`,
        disabled: st.disabled,
        dataset: { wbPageTrigger: '', pageCount: String(allPages.length) },
        onClick: (event) => {
          event.stopPropagation();
          openPagePopover();
        },
      });
      pageTriggerEl = trigger;
      pagePickerHost.hidden = false;
      pagePickerHost.append(trigger);
    } else {
      pagePickerHost.hidden = true;
    }

    if (!allPages.length) {
      tabs.append(h('span', { class: 'c-tab c-on', text: st.emptyTabText }));
    }
    tabs.querySelector('.c-wb-tab-item.c-on')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  };

  const onTabsWheel = (event) => {
    if (tabs.scrollWidth <= tabs.clientWidth) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      event.preventDefault();
      tabs.scrollLeft += event.deltaY;
    }
  };
  tabs.addEventListener('wheel', onTabsWheel, { passive: false });

  renderBreadcrumb();
  renderNavHistory();

  return {
    breadcrumb,
    navHistory,
    tabsBar,
    tabs,
    renderBreadcrumb,
    renderNavHistory,
    renderTabs,
    syncNavButtons,
    openPagePopover,
    closePagePopover,
    isPagePopoverOpen,
    stepAdjacentPage,
    cleanup() {
      closePagePopover();
      tabs.removeEventListener('wheel', onTabsWheel);
    },
  };
}
