import { iconEl } from '../ui/icons.js';

const AUTO_COLLAPSE_DELAY_MS = 2000;
const SVG_NS = 'http://www.w3.org/2000/svg';

const COPY = Object.freeze({
  'zh-CN': {
    prevPage: '上一页 (←)',
    nextPage: '下一页 (→ / 空格)',
    openDirectory: '页面目录',
    expandControls: '展开演示控制栏',
    wakeControls: '唤出演示控制栏 (H)',
    pagesTitle: '页面目录',
    searchPlaceholder: '搜索页面名称、模块或路径…',
    searchAria: '搜索演示页面',
    clearSearch: '清空搜索',
    noMatchingPages: '没有匹配的页面',
    noPages: '暂无可演示页面',
    otherPages: '其他页面',
    directoryHint: '↑↓ 选择 · ↵ 跳转 · Esc 关闭',
    scenarioTitle: '切换演示场景',
    switchScenario: '切换演示场景',
    defaultScenario: '默认场景',
    switchToFill: '铺满视口展示',
    switchToDevice: '按设备尺寸展示',
    annotatePage: '标注当前页',
    hideBar: '隐藏悬浮条 (H)',
    exitPresent: '退出演示',
    exitPresentTip: '退出演示 (Esc)',
    close: '关闭',
  },
  'en-US': {
    prevPage: 'Previous Page (←)',
    nextPage: 'Next Page (→ / Space)',
    openDirectory: 'Page Directory',
    expandControls: 'Expand presentation controls',
    wakeControls: 'Show presentation controls (H)',
    pagesTitle: 'Pages',
    searchPlaceholder: 'Search page, module, or path…',
    searchAria: 'Search presentation pages',
    clearSearch: 'Clear search',
    noMatchingPages: 'No matching pages',
    noPages: 'No pages available',
    otherPages: 'Other Pages',
    directoryHint: '↑↓ Select · ↵ Jump · Esc Close',
    scenarioTitle: 'Switch Scenario',
    switchScenario: 'Switch Scenario',
    defaultScenario: 'Default Scenario',
    switchToFill: 'Fill Viewport',
    switchToDevice: 'Device Size',
    annotatePage: 'Annotate Page',
    hideBar: 'Hide Bar (H)',
    exitPresent: 'Exit',
    exitPresentTip: 'Exit Presentation (Esc)',
    close: 'Close',
  },
});

function createEyeOffIcon(doc) {
  const create = (tag) => (typeof doc?.createElementNS === 'function' ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag));
  const svg = create('svg');
  svg.setAttribute('class', 'c-svg-icon');
  svg.setAttribute('data-icon', 'eye-off');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of [
    'M2.2 2.2 13.8 13.8',
    'M6.6 6.7a1.9 1.9 0 0 0 2.7 2.7',
    'M5.2 4.3A6.8 6.8 0 0 1 8 3.8c3.9 0 6.2 4.2 6.2 4.2a10.4 10.4 0 0 1-1.9 2.4',
    'M9.9 11.9A6.6 6.6 0 0 1 8 12.2C4.1 12.2 1.8 8 1.8 8a10.7 10.7 0 0 1 2.2-2.6',
  ]) {
    const path = create('path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'class') {
      node.className = String(value);
    } else if (key === 'dataset' && typeof value === 'object') {
      for (const [dk, dv] of Object.entries(value)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string') node.append(doc.createTextNode(child));
    else node.append(child);
  }
  return node;
}

function normalizeState(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const pages = Array.isArray(input.pages) ? input.pages : [];
  const scenarios = Array.isArray(input.scenarios) ? input.scenarios : [];
  return {
    theme: input.theme === 'dark' ? 'dark' : 'light',
    locale: input.locale === 'en-US' ? 'en-US' : 'zh-CN',
    pages,
    currentPageId: typeof input.currentPageId === 'string' ? input.currentPageId : '',
    scenarios,
    currentScenarioId: typeof input.currentScenarioId === 'string' ? input.currentScenarioId : '',
    currentScenarioName: typeof input.currentScenarioName === 'string' ? input.currentScenarioName : '',
    displayMode: input.displayMode === 'device' ? 'device' : 'fill',
    canToggleDisplayMode: Boolean(input.canToggleDisplayMode),
  };
}

/**
 * 过滤并按模块分组页面目录。
 */
export function filterAndGroupPresentPages(pages, rawQuery, otherGroupLabel) {
  const query = String(rawQuery || '').trim().toLowerCase();
  const tokens = query ? query.split(/\s+/u).filter(Boolean) : [];
  const indexed = pages.map((page, index) => ({
    ...page,
    order: index + 1,
  }));
  const matched = indexed.filter((item) => {
    if (!tokens.length) return true;
    const haystack = [
      String(item.order),
      item.name || '',
      item.moduleName || '',
      item.path || '',
      item.pageId || '',
    ].join(' ').toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });

  const moduleNames = [];
  for (const item of pages) {
    const label = String(item.moduleName || '').trim();
    if (label && !moduleNames.includes(label)) moduleNames.push(label);
  }
  if (moduleNames.length <= 1) {
    return [{ label: '', items: matched }];
  }

  const groups = [];
  const seen = new Set();
  for (const modName of moduleNames) {
    const modItems = matched.filter((item) => String(item.moduleName || '').trim() === modName);
    if (!modItems.length) continue;
    modItems.forEach((item) => seen.add(item.pageId));
    groups.push({ label: modName, items: modItems });
  }
  const rest = matched.filter((item) => !seen.has(item.pageId));
  if (rest.length) {
    groups.push({ label: groups.length ? otherGroupLabel : '', items: rest });
  }
  return groups;
}

export function createPresentOverlayController(root, bridge, options = {}) {
  const doc = options.doc || globalThis.document;
  const win = options.win || globalThis.window;
  const collapseDelayMs = Number(options.collapseDelayMs) > 0 ? Number(options.collapseDelayMs) : AUTO_COLLAPSE_DELAY_MS;

  let state = normalizeState(options.initialState);
  let mode = 'collapsed'; // 'hidden' | 'collapsed' | 'expanded' | 'directory' | 'scenarios'
  let hovering = false;
  let searchQuery = '';
  let activeResultIndex = 0;
  let collapseTimer = null;
  let lastLayoutKey = '';
  let flatFilteredPages = [];
  let disposed = false;

  const t = (key) => (COPY[state.locale] || COPY['zh-CN'])[key] || COPY['zh-CN'][key] || key;

  const clearCollapseTimer = () => {
    if (collapseTimer !== null) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
  };

  const scheduleAutoCollapse = (delay = collapseDelayMs) => {
    clearCollapseTimer();
    if (mode !== 'expanded' || hovering) return;
    collapseTimer = setTimeout(() => {
      collapseTimer = null;
      if (!disposed && mode === 'expanded' && !hovering) {
        setMode('collapsed');
      }
    }, delay);
    collapseTimer?.unref?.();
  };

  const applyDocumentThemeAndLocale = () => {
    const html = doc?.documentElement;
    if (!html) return;
    html.dataset.theme = state.theme;
    if (html.style) html.style.colorScheme = state.theme;
    html.dataset.locale = state.locale;
    html.lang = state.locale === 'en-US' ? 'en' : 'zh-CN';
  };

  const pageRatioText = () => {
    const total = state.pages.length;
    if (!total) return '0 / 0';
    const idx = state.pages.findIndex((item) => item.pageId === state.currentPageId);
    const currentNum = idx >= 0 ? idx + 1 : 1;
    return `${currentNum} / ${total}`;
  };

  const hasMultiScenarios = () => state.scenarios.length > 1;

  const estimateOverlaySize = () => {
    const ratioLen = pageRatioText().length;
    if (mode === 'hidden') {
      return { width: 168, height: 10 };
    }
    if (mode === 'collapsed') {
      const pillEl = root.querySelector('.po-pill');
      const rectW = pillEl && typeof pillEl.getBoundingClientRect === 'function' ? pillEl.getBoundingClientRect().width : 0;
      const estimatedW = rectW > 10 ? Math.ceil(rectW) + 28 : Math.max(108, 66 + ratioLen * 8);
      return { width: estimatedW, height: 56 };
    }
    const dockEl = root.querySelector('.po-dock');
    const dockRectW = dockEl && typeof dockEl.getBoundingClientRect === 'function' ? dockEl.getBoundingClientRect().width : 0;
    const baseDockW = dockRectW > 40
      ? Math.ceil(dockRectW) + 36
      : 280
        + ratioLen * 7
        + (hasMultiScenarios() ? 124 : 0)
        + (state.canToggleDisplayMode ? 36 : 0)
        + (state.locale === 'en-US' ? 8 : 16);

    if (mode === 'expanded') {
      return { width: Math.max(260, baseDockW), height: 102 };
    }
    if (mode === 'scenarios') {
      const itemCount = Math.max(1, state.scenarios.length);
      const listH = Math.min(220, itemCount * 38 + 16);
      return { width: Math.max(320, baseDockW), height: Math.min(360, 128 + listH) };
    }
    // directory
    const visibleCount = Math.max(1, flatFilteredPages.length);
    const groupBonus = state.pages.some((p) => p.moduleName) ? 44 : 0;
    const listH = Math.min(288, visibleCount * 42 + groupBonus + 16);
    return { width: Math.max(400, baseDockW), height: Math.min(480, 178 + listH) };
  };

  const reportLayout = (force = false) => {
    if (disposed) return;
    const { width, height } = estimateOverlaySize();
    const key = `${mode}:${width}:${height}`;
    if (!force && key === lastLayoutKey) return;
    lastLayoutKey = key;
    bridge?.setLayout?.({ mode, width, height });
  };

  const dispatchAction = (action) => {
    void bridge?.sendAction?.(action);
  };

  const setMode = (nextMode, opts = {}) => {
    const changed = mode !== nextMode;
    mode = nextMode;
    if (mode !== 'expanded') clearCollapseTimer();
    if (mode !== 'directory') {
      searchQuery = '';
      activeResultIndex = 0;
    }
    if (changed || opts.forceRender) {
      render();
      reportLayout(true);
    }
    if (mode === 'directory' && opts.focusSearch !== false) {
      const input = root.querySelector('.po-search-input');
      if (input && typeof input.focus === 'function') {
        setTimeout(() => { if (!disposed && mode === 'directory') input.focus(); }, 0);
      }
    }
    if (mode === 'expanded' && !hovering && opts.autoCollapse !== false) {
      scheduleAutoCollapse(opts.collapseDelay ?? collapseDelayMs);
    }
  };

  const selectPage = (pageId) => {
    if (!pageId) return;
    dispatchAction({ type: 'open-page', pageId });
    setMode('expanded', { autoCollapse: true });
  };

  const selectScenario = (scenarioId) => {
    dispatchAction({ type: 'select-scenario', scenarioId: scenarioId || '' });
    setMode('expanded', { autoCollapse: true });
  };

  const renderDirectoryList = (listWrap, countBadge) => {
    const groups = filterAndGroupPresentPages(state.pages, searchQuery, t('otherPages'));
    flatFilteredPages = groups.flatMap((group) => group.items);
    if (activeResultIndex >= flatFilteredPages.length) {
      activeResultIndex = Math.max(0, flatFilteredPages.length - 1);
    }
    if (countBadge) {
      countBadge.textContent = searchQuery.trim()
        ? `${flatFilteredPages.length} / ${state.pages.length}`
        : String(state.pages.length);
    }
    listWrap.replaceChildren();
    if (!flatFilteredPages.length) {
      listWrap.append(el(doc, 'div', {
        class: 'po-empty',
        text: state.pages.length ? t('noMatchingPages') : t('noPages'),
      }));
      return;
    }

    let flatIdx = 0;
    for (const group of groups) {
      if (group.label) {
        listWrap.append(el(doc, 'div', { class: 'po-group-label', text: group.label }));
      }
      for (const page of group.items) {
        const currentIndex = flatIdx;
        flatIdx += 1;
        const isCurrent = page.pageId === state.currentPageId;
        const isFocused = currentIndex === activeResultIndex;
        const itemBtn = el(doc, 'button', {
          type: 'button',
          class: `po-item${isCurrent ? ' po-current' : ''}${isFocused ? ' po-kbd-focus' : ''}`,
          role: 'option',
          'aria-selected': String(isCurrent),
          dataset: { pageId: page.pageId, idx: String(currentIndex) },
          onClick: () => selectPage(page.pageId),
          onMouseenter: () => {
            if (activeResultIndex !== currentIndex) {
              activeResultIndex = currentIndex;
              for (const node of listWrap.querySelectorAll('.po-item.po-kbd-focus')) {
                node.classList.remove('po-kbd-focus');
              }
              itemBtn.classList.add('po-kbd-focus');
            }
          },
        }, [
          el(doc, 'span', { class: 'po-item-idx', text: String(page.order) }),
          el(doc, 'span', { class: 'po-item-main' }, [
            el(doc, 'span', { class: 'po-item-name', text: page.name || page.path || page.pageId }),
            page.path ? el(doc, 'span', { class: 'po-item-path', text: page.path }) : null,
          ]),
          isCurrent ? iconEl('check', { className: 'po-item-check', size: 14, doc }) : null,
        ]);
        listWrap.append(itemBtn);
      }
    }
  };

  const buildDirectoryPopover = () => {
    const countBadge = el(doc, 'span', { class: 'po-pop-badge', text: String(state.pages.length) });
    const closeBtn = el(doc, 'button', {
      type: 'button',
      class: 'po-btn po-pop-close',
      'aria-label': t('close'),
      onClick: () => setMode('expanded'),
    }, [iconEl('close', { size: 13, doc })]);

    const listWrap = el(doc, 'div', {
      class: 'po-list',
      role: 'listbox',
      'aria-label': t('pagesTitle'),
      dataset: { presentPageList: '' },
    });

    const clearBtn = el(doc, 'button', {
      type: 'button',
      class: 'po-btn po-search-clear',
      'aria-label': t('clearSearch'),
      hidden: !searchQuery,
      onClick: () => {
        searchQuery = '';
        activeResultIndex = 0;
        searchInput.value = '';
        clearBtn.hidden = true;
        renderDirectoryList(listWrap, countBadge);
        searchInput.focus?.();
      },
    }, [iconEl('close', { size: 12, doc })]);

    const searchInput = el(doc, 'input', {
      type: 'search',
      class: 'po-search-input',
      value: searchQuery,
      placeholder: t('searchPlaceholder'),
      'aria-label': t('searchAria'),
      dataset: { presentPageSearch: '' },
      onInput: (event) => {
        searchQuery = event.target?.value ?? '';
        activeResultIndex = 0;
        clearBtn.hidden = !searchQuery;
        renderDirectoryList(listWrap, countBadge);
      },
    });

    renderDirectoryList(listWrap, countBadge);

    return el(doc, 'section', {
      class: 'po-popover po-popover-directory',
      role: 'dialog',
      'aria-label': t('pagesTitle'),
      dataset: { presentDirectory: '' },
    }, [
      el(doc, 'div', { class: 'po-pop-head' }, [
        el(doc, 'div', { class: 'po-pop-head-row' }, [
          el(doc, 'div', { class: 'po-pop-title-group' }, [
            el(doc, 'span', { class: 'po-pop-title', text: t('pagesTitle') }),
            countBadge,
          ]),
          closeBtn,
        ]),
        el(doc, 'div', { class: 'po-search-wrap' }, [
          iconEl('search', { className: 'po-search-icon', size: 13, doc }),
          searchInput,
          clearBtn,
        ]),
      ]),
      listWrap,
      el(doc, 'div', { class: 'po-pop-foot' }, [
        el(doc, 'span', { text: t('directoryHint') }),
      ]),
    ]);
  };

  const buildScenarioPopover = () => {
    const closeBtn = el(doc, 'button', {
      type: 'button',
      class: 'po-btn po-pop-close',
      'aria-label': t('close'),
      onClick: () => setMode('expanded'),
    }, [iconEl('close', { size: 13, doc })]);

    const items = state.scenarios.map((scenario) => {
      const id = String(scenario.id ?? '');
      const isCurrent = id === state.currentScenarioId;
      return el(doc, 'button', {
        type: 'button',
        class: `po-item${isCurrent ? ' po-current' : ''}`,
        role: 'option',
        'aria-selected': String(isCurrent),
        dataset: { scenarioId: id },
        onClick: () => selectScenario(id),
      }, [
        el(doc, 'span', { class: 'po-item-main' }, [
          el(doc, 'span', { class: 'po-item-name', text: scenario.name || t('defaultScenario') }),
        ]),
        isCurrent ? iconEl('check', { className: 'po-item-check', size: 14, doc }) : null,
      ]);
    });

    return el(doc, 'section', {
      class: 'po-popover po-popover-scenarios',
      role: 'dialog',
      'aria-label': t('scenarioTitle'),
      dataset: { presentScenarioMenu: '' },
    }, [
      el(doc, 'div', { class: 'po-pop-head' }, [
        el(doc, 'div', { class: 'po-pop-head-row' }, [
          el(doc, 'span', { class: 'po-pop-title', text: t('scenarioTitle') }),
          closeBtn,
        ]),
      ]),
      el(doc, 'div', { class: 'po-list', role: 'listbox', 'aria-label': t('scenarioTitle') }, items),
    ]);
  };

  const buildDock = () => {
    const total = state.pages.length;
    const currentIndex = state.pages.findIndex((item) => item.pageId === state.currentPageId);
    const prevDisabled = total <= 1 || currentIndex <= 0;
    const nextDisabled = total <= 1 || (currentIndex >= 0 && currentIndex >= total - 1);

    const prevBtn = el(doc, 'button', {
      type: 'button',
      class: 'po-btn po-btn-icon',
      disabled: prevDisabled,
      'aria-label': t('prevPage'),
      'data-tip': t('prevPage'),
      dataset: { action: 'prev' },
      onClick: () => dispatchAction({ type: 'prev' }),
    }, [iconEl('chevron-left', { size: 15, doc })]);

    const pagesBtn = el(doc, 'button', {
      type: 'button',
      class: `po-btn po-btn-pages${mode === 'directory' ? ' po-active' : ''}`,
      'aria-label': t('openDirectory'),
      'aria-expanded': String(mode === 'directory'),
      'data-tip': t('openDirectory'),
      dataset: { action: 'directory' },
      onClick: () => setMode(mode === 'directory' ? 'expanded' : 'directory'),
    }, [
      el(doc, 'span', { class: 'po-page-ratio', text: pageRatioText() }),
      iconEl('chevron-down', { className: 'po-caret', size: 12, doc }),
    ]);

    const nextBtn = el(doc, 'button', {
      type: 'button',
      class: 'po-btn po-btn-icon',
      disabled: nextDisabled,
      'aria-label': t('nextPage'),
      'data-tip': t('nextPage'),
      dataset: { action: 'next' },
      onClick: () => dispatchAction({ type: 'next' }),
    }, [iconEl('chevron-right', { size: 15, doc })]);

    const controls = [prevBtn, pagesBtn, nextBtn];

    if (hasMultiScenarios()) {
      const scenarioLabelText = state.currentScenarioName || t('defaultScenario');
      controls.push(
        el(doc, 'span', { class: 'po-sep', 'aria-hidden': 'true' }),
        el(doc, 'button', {
          type: 'button',
          class: `po-btn po-btn-scenario${mode === 'scenarios' ? ' po-active' : ''}`,
          'aria-label': t('switchScenario'),
          'aria-expanded': String(mode === 'scenarios'),
          'data-tip': t('switchScenario'),
          dataset: { action: 'scenarios' },
          onClick: () => setMode(mode === 'scenarios' ? 'expanded' : 'scenarios'),
        }, [
          iconEl('layers', { size: 14, doc }),
          el(doc, 'span', { class: 'po-scenario-label', text: scenarioLabelText }),
          iconEl('chevron-down', { className: 'po-caret', size: 11, doc }),
        ]),
      );
    }

    controls.push(el(doc, 'span', { class: 'po-sep', 'aria-hidden': 'true' }));

    if (state.canToggleDisplayMode) {
      const isDevice = state.displayMode === 'device';
      const tip = isDevice ? t('switchToFill') : t('switchToDevice');
      controls.push(el(doc, 'button', {
        type: 'button',
        class: `po-btn po-btn-icon${isDevice ? ' po-active' : ''}`,
        'aria-label': tip,
        'aria-pressed': String(isDevice),
        'data-tip': tip,
        dataset: { action: 'toggle-display-mode' },
        onClick: () => dispatchAction({ type: 'toggle-display-mode' }),
      }, [iconEl(isDevice ? 'maximize' : 'smartphone', { size: 15, doc })]));
    }

    controls.push(
      el(doc, 'button', {
        type: 'button',
        class: 'po-btn po-btn-icon',
        'aria-label': t('annotatePage'),
        'data-tip': t('annotatePage'),
        dataset: { action: 'annotate' },
        onClick: () => dispatchAction({ type: 'annotate' }),
      }, [iconEl('annotate', { size: 15, doc })]),
      el(doc, 'button', {
        type: 'button',
        class: 'po-btn po-btn-icon',
        'aria-label': t('hideBar'),
        'data-tip': t('hideBar'),
        dataset: { action: 'hide' },
        onClick: () => {
          hovering = false;
          setMode('hidden');
        },
      }, [createEyeOffIcon(doc)]),
      el(doc, 'button', {
        type: 'button',
        class: 'po-btn po-btn-exit',
        'aria-label': t('exitPresentTip'),
        'data-tip': t('exitPresentTip'),
        dataset: { action: 'exit' },
        onClick: () => dispatchAction({ type: 'exit' }),
      }, [el(doc, 'span', { text: t('exitPresent') })]),
    );

    return el(doc, 'nav', {
      class: 'po-dock',
      role: 'toolbar',
      'aria-label': t('expandControls'),
      dataset: { presentDock: '' },
      onPointerenter: onSurfaceEnter,
      onMouseenter: onSurfaceEnter,
      onPointerleave: onSurfaceLeave,
      onMouseleave: onSurfaceLeave,
    }, controls);
  };

  const onSurfaceEnter = () => {
    hovering = true;
    clearCollapseTimer();
    if (mode === 'collapsed' || mode === 'hidden') {
      setMode('expanded', { autoCollapse: false });
    }
  };

  const onSurfaceLeave = () => {
    hovering = false;
    if (mode === 'expanded') {
      scheduleAutoCollapse(collapseDelayMs);
    }
  };

  const render = () => {
    if (disposed) return;
    applyDocumentThemeAndLocale();
    root.dataset.mode = mode;

    if (mode === 'hidden') {
      const wakeBtn = el(doc, 'button', {
        type: 'button',
        class: 'po-wake-strip',
        'aria-label': t('wakeControls'),
        dataset: { presentWake: '' },
        onPointerenter: onSurfaceEnter,
        onMouseenter: onSurfaceEnter,
        onClick: () => {
          hovering = true;
          setMode('expanded', { autoCollapse: false });
        },
      }, [el(doc, 'span', { class: 'po-wake-indicator', 'aria-hidden': 'true' })]);
      root.replaceChildren(wakeBtn);
      return;
    }

    if (mode === 'collapsed') {
      const pillBtn = el(doc, 'button', {
        type: 'button',
        class: 'po-pill',
        'aria-label': t('expandControls'),
        dataset: { presentPill: '' },
        onPointerenter: onSurfaceEnter,
        onMouseenter: onSurfaceEnter,
        onClick: () => {
          hovering = true;
          setMode('expanded', { autoCollapse: false });
        },
      }, [
        el(doc, 'span', { class: 'po-pill-count', text: pageRatioText() }),
        iconEl('chevron-down', { className: 'po-pill-caret', size: 12, doc }),
      ]);
      root.replaceChildren(pillBtn);
      return;
    }

    const nodes = [];
    if (mode === 'directory') nodes.push(buildDirectoryPopover());
    else if (mode === 'scenarios') nodes.push(buildScenarioPopover());
    nodes.push(buildDock());
    root.replaceChildren(...nodes);
  };

  const onRootMouseDown = (event) => {
    if (event.target === root && (mode === 'directory' || mode === 'scenarios')) {
      setMode('expanded');
    }
  };

  const onWindowBlur = () => {
    hovering = false;
    if (mode === 'directory' || mode === 'scenarios' || mode === 'expanded') {
      setMode('collapsed');
    }
  };

  const onKeyDown = (event) => {
    const target = event.target;
    const isInput = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));

    if (event.key === 'Escape') {
      event.preventDefault();
      if (mode === 'directory' || mode === 'scenarios') {
        setMode('expanded');
      } else {
        dispatchAction({ type: 'exit' });
      }
      return;
    }

    if (mode === 'directory') {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (flatFilteredPages.length) {
          activeResultIndex = (activeResultIndex + 1) % flatFilteredPages.length;
          const listWrap = root.querySelector('.po-list');
          const badge = root.querySelector('.po-pop-badge');
          if (listWrap) renderDirectoryList(listWrap, badge);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (flatFilteredPages.length) {
          activeResultIndex = (activeResultIndex - 1 + flatFilteredPages.length) % flatFilteredPages.length;
          const listWrap = root.querySelector('.po-list');
          const badge = root.querySelector('.po-pop-badge');
          if (listWrap) renderDirectoryList(listWrap, badge);
        }
        return;
      }
      if (event.key === 'Enter') {
        const picked = flatFilteredPages[activeResultIndex];
        if (picked) {
          event.preventDefault();
          selectPage(picked.pageId);
        }
        return;
      }
    }

    if (isInput || event.metaKey || event.ctrlKey || event.altKey) return;

    const lower = String(event.key || '').toLowerCase();
    if (lower === 'h') {
      event.preventDefault();
      if (mode === 'hidden') {
        hovering = false;
        setMode('expanded', { autoCollapse: true });
      } else {
        hovering = false;
        setMode('hidden');
      }
      return;
    }

    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      dispatchAction({ type: 'prev' });
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      dispatchAction({ type: 'next' });
    } else if (event.code === 'Space' || event.key === ' ') {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return;
      event.preventDefault();
      dispatchAction({ type: event.shiftKey ? 'prev' : 'next' });
    }
  };

  const applyState = (nextRaw) => {
    state = normalizeState(nextRaw);
    if (mode === 'scenarios' && !hasMultiScenarios()) {
      mode = 'expanded';
    }
    render();
    reportLayout(false);
  };

  const handleCommand = (command) => {
    if (!command || typeof command !== 'object') return;
    if (command.type === 'toggle-hidden') {
      hovering = false;
      if (mode === 'hidden') {
        setMode('expanded', { autoCollapse: true });
      } else {
        setMode('hidden');
      }
    } else if (command.type === 'close-popover') {
      if (mode === 'directory' || mode === 'scenarios') {
        setMode('expanded', { autoCollapse: !hovering });
      }
    } else if (command.type === 'reset-mode') {
      hovering = false;
      setMode('collapsed');
    }
  };

  root.addEventListener('mousedown', onRootMouseDown);
  win?.addEventListener?.('blur', onWindowBlur);
  doc?.addEventListener?.('keydown', onKeyDown);

  const unsubState = bridge?.onState?.((next) => applyState(next));
  const unsubCommand = bridge?.onCommand?.((cmd) => handleCommand(cmd));

  render();
  reportLayout(true);

  if (typeof bridge?.ready === 'function') {
    void Promise.resolve(bridge.ready()).then((initial) => {
      if (!disposed && initial) applyState(initial);
    }).catch(() => undefined);
  }

  return {
    getMode: () => mode,
    getState: () => state,
    setMode,
    applyState,
    handleCommand,
    destroy: () => {
      disposed = true;
      clearCollapseTimer();
      root.removeEventListener('mousedown', onRootMouseDown);
      win?.removeEventListener?.('blur', onWindowBlur);
      doc?.removeEventListener?.('keydown', onKeyDown);
      unsubState?.();
      unsubCommand?.();
    },
  };
}

// 浏览器真实浮层环境自动挂载
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const autoRoot = document.getElementById('present-overlay-root');
  if (autoRoot && window.stonemarkPresentOverlay) {
    createPresentOverlayController(autoRoot, window.stonemarkPresentOverlay);
  }
}
