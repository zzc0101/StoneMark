import { navigate, registerRoute, startRouter } from './router.js';
import { openPalette, setPaletteOpenRefresh, setProjectSelectHandler, setSources } from './palette.js';
import { closeKeyboardHelp, installShortcuts } from './shortcuts.js';
import { createSidebarController, getLocaleToggleMeta, getThemeToggleMeta, nextThemePreference, normalizeThemePreference } from './sidebar.js';
import { installTooltips } from './tooltip.js';
import { applyDocumentLocale, getLocale, installDomAutoTranslator, isEnglish, onLocaleChange, readInitialLocale, setLocale } from './i18n.js';
import { mountHome } from '../views/home.js';
import { mountWorkbench } from '../views/workbench.js';
import { mountAnnotate } from '../views/annotate.js';
import { mountPresent } from '../views/present.js';
import { mountStates } from '../views/states.js';
import { mountBoard } from '../views/board.js';
import { mountIssue } from '../views/issue.js';
import { mountCompare } from '../views/compare.js';
import { mountProjectsList } from '../views/projects-list.js';
import { mountProjectsManage } from '../views/projects-manage.js';
import { mountProjectsTrash } from '../views/projects-trash.js';
import { mountProjectsTemplates } from '../views/projects-templates.js';
import { mountFlows } from '../views/flows.js';
import { mountRecording } from '../views/recording.js';
import { mountHandoff } from '../views/handoff.js';
import { mountExport } from '../views/export.js';
import { mountViewer } from '../views/viewer.js';
import { mountSettings } from '../views/settings.js';
import { findIssueSources } from '../views/issue-data.js';
import { h } from './dom.js';
import { iconEl, svgIcon } from './icons.js';
import { brandLogo, closeAllDropdowns, enhanceSelect, toast } from './components.js';
import { createBootSplashController } from './boot-splash.js';
import { createOnboardingController } from './onboarding.js';
import { mountUpdateBanner } from './update-banner.js';
import { formatProjectDisplayName, moduleLabel, pageLabel, scenarioLabel, scenarioValue } from './labels.js';

const sections = new Map();
let currentRouteKey = 'home';
let onRouteChangedHook = null;

const pageRoutes = [
  { title: '首页', path: '/', key: 'home', nav: 'home' },
  { title: '导入项目', path: '/import', key: 'import', nav: '' },
  { title: '状态与异常', path: '/states', key: 'states', nav: '' },
  { title: '我的项目', path: '/projects', key: 'projects', nav: 'projects' },
  { title: '项目管理', path: '/projects/manage', key: 'manage', nav: 'projects' },
  { title: '回收站', path: '/projects/trash', key: 'trash', nav: 'projects' },
  { title: '项目模板', path: '/projects/templates', key: 'templates', nav: 'projects' },
  { title: '只读评审', path: '/share/viewer', key: 'share', nav: '' },
  { title: '工作台', path: '/workbench', key: 'workbench', nav: 'projects' },
  { title: '标注', path: '/workbench/annotate', key: 'annotate', nav: 'projects' },
  { title: '录制流程', path: '/workbench/record', key: 'record', nav: 'projects' },
  { title: '演示模式', path: '/present', key: 'present', nav: '' },
  { title: '问题看板', path: '/board', key: 'board', nav: 'board' },
  { title: '验收对比', path: '/issues/:id/compare', key: 'compare', nav: 'board' },
  { title: '问题详情', path: '/issues/:id', key: 'issue', nav: 'board' },
  { title: '验收对比', path: '/compare', key: 'compare', nav: 'board' },
  { title: '流程与回放', path: '/flows', key: 'flows', nav: 'flows' },
  { title: '交给 AI', path: '/handoff', key: 'handoff', nav: 'board' },
  { title: '导出与评审包', path: '/delivery', key: 'delivery', nav: 'delivery' },
  { title: '设置与诊断', path: '/settings', key: 'settings', nav: 'settings' },
];

function formatRecClock(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function initializeTheme(host, onThemeChange) {
  let mode = 'system';
  let userChanged = false;
  try {
    const stored = localStorage.getItem('stonemark-theme');
    if (['system', 'light', 'dark'].includes(stored)) mode = stored;
  } catch { /* 本机存储不可用时使用系统主题。 */ }
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const apply = () => {
    const actual = mode === 'system' && media?.matches ? 'dark' : mode === 'system' ? 'light' : mode;
    host.dataset.theme = actual;
    host.dataset.themePreference = mode;
    host.style.colorScheme = actual;
    document.documentElement.dataset.theme = actual;
    document.documentElement.dataset.themePreference = mode;
    document.documentElement.style.colorScheme = actual;
    const overlayHost = document.querySelector('.c-ui[data-c-ui-overlays]');
    if (overlayHost?.dataset) overlayHost.dataset.theme = actual;
    onThemeChange?.(actual, mode);
    try {
      window.dispatchEvent(new CustomEvent('stonemark:theme-changed', { detail: { theme: actual, preference: mode } }));
    } catch { /* ignore */ }
  };
  media?.addEventListener?.('change', apply);
  if (media?.addListener) media.addListener(apply);
  apply();
  const themeRequest = window.stonemarkDesktop?.getThemePreference?.();
  void (themeRequest || Promise.resolve(null)).then((stored) => {
    if (!['system', 'light', 'dark'].includes(stored) || userChanged) return;
    mode = stored;
    try { localStorage.setItem('stonemark-theme', mode); } catch { /* IPC 偏好仍是持久来源。 */ }
    apply();
  }).catch(() => undefined);
  window.stonemarkTheme = {
    get: () => host.dataset.theme || 'light',
    getPreference: () => mode,
    cycle() {
      const next = nextThemePreference(mode);
      this.set(next);
      return next;
    },
    toggle() {
      this.set(host.dataset.theme === 'dark' ? 'light' : 'dark');
    },
    set(value) {
      if (!['system', 'light', 'dark'].includes(value)) return;
      userChanged = true;
      mode = value;
      try { localStorage.setItem('stonemark-theme', value); } catch { /* IPC 偏好仍是持久来源。 */ }
      apply();
      try {
        const params = new URLSearchParams(location.search || '');
        if (params.has('theme')) {
          params.set('theme', host.dataset.theme);
          const nextSearch = params.toString();
          history.replaceState(history.state, '', `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash}`);
        }
      } catch { /* ignore */ }
      const pending = window.stonemarkDesktop?.setThemePreference?.(value);
      pending?.catch?.(() => undefined);
    },
  };
}

function installNarrowWorkbench(routeCtx) {
  const view = document.querySelector('.c-workbench-view');
  if (!view || view.dataset.qualityReady === 'true') return;
  view.dataset.qualityReady = 'true';
  const body = view.querySelector('.c-workbench-body');
  const right = view.querySelector('.c-wb-right');
  if (!right) return;
  const drawerOwner = Symbol('narrow-workbench-drawer');
  let canvasSuspended = false;

  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'c-problem-tab';
  tab.setAttribute('aria-expanded', 'false');
  if (!right.id) right.id = 'c-workbench-activity';
  tab.setAttribute('aria-controls', right.id);
  tab.dataset.tooltipPos = 'left';

  const isNoProject = () => Boolean(
    body?.classList.contains('c-is-no-project')
    || view.classList.contains('c-is-no-project'),
  );

  const syncTabLabel = () => {
    const en = isEnglish();
    const isOpen = right.dataset.open === 'true';
    const label = en ? 'Activity' : '动态';
    const tip = isOpen
      ? (en ? 'Hide Recent Activity & Guide' : '收起最近动态与评审指南')
      : (en ? 'Show Recent Activity & Guide' : '展开最近动态与评审指南');
    tab.textContent = label;
    tab.setAttribute('aria-label', tip);
    tab.dataset.tooltip = tip;
  };

  const setDrawerOpen = (open) => {
    const next = Boolean(open) && !isNoProject();
    const wasOpen = right.dataset.open === 'true';
    right.dataset.open = String(next);
    tab.setAttribute('aria-expanded', String(next));
    tab.classList.toggle('c-open', next);
    syncTabLabel();
    if (next && !wasOpen) {
      if (window.stonemarkReviewCanvas?.suspend) {
        canvasSuspended = true;
        void Promise.resolve(window.stonemarkReviewCanvas.suspend(drawerOwner)).catch(() => { canvasSuspended = false; });
      }
    } else if (!next && wasOpen && canvasSuspended) {
      canvasSuspended = false;
      void window.stonemarkReviewCanvas?.restore?.(drawerOwner);
    }
  };

  const update = () => {
    const noProject = isNoProject();
    const narrow = window.innerWidth <= 1280;
    view.classList.toggle('narrow-problems', narrow);
    view.classList.toggle('c-is-no-project', noProject);
    tab.hidden = !narrow || noProject;
    if (!narrow || noProject) setDrawerOpen(false);
    syncTabLabel();
  };

  const onOutsidePointerDown = (event) => {
    if (right.dataset.open !== 'true') return;
    if (document.querySelector('dialog[open], .c-modal-mask.c-show, .c-cmdk.c-show')) return;
    const target = event.target;
    if (right.contains(target) || tab.contains(target)) return;
    setDrawerOpen(false);
  };

  const onKeyDown = (event) => {
    if (event.key !== 'Escape' || right.dataset.open !== 'true') return;
    if (document.querySelector('dialog[open], .c-modal-mask.c-show, .c-cmdk.c-show')) return;
    event.preventDefault();
    event.stopPropagation();
    setDrawerOpen(false);
    tab.focus?.();
  };

  tab.addEventListener('click', (event) => {
    event.stopPropagation();
    setDrawerOpen(right.dataset.open !== 'true');
  });

  view.append(tab);
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
  resizeObserver?.observe(document.documentElement);
  const mutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null;
  if (mutationObserver) {
    if (body) mutationObserver.observe(body, { attributes: true, attributeFilter: ['class'] });
    mutationObserver.observe(right, { childList: true, subtree: true });
  }
  const unsubLocale = onLocaleChange(syncTabLabel);
  window.addEventListener('stonemark:issues-updated', update);
  document.addEventListener('pointerdown', onOutsidePointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  update();

  routeCtx?.cleanup?.(() => {
    setDrawerOpen(false);
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    unsubLocale?.();
    window.removeEventListener('stonemark:issues-updated', update);
    document.removeEventListener('pointerdown', onOutsidePointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    tab.remove();
  });
}

function mountShell() {
  if (location.hash === '#legacy') {
    document.getElementById('stonemark-boot-splash')?.remove();
    return;
  }
  const isMac = window.stonemarkDesktop?.platform === 'darwin';
  const modKey = isMac ? '⌘' : 'Ctrl+';
  const wheelModKey = isMac ? '⌘+滚轮' : 'Ctrl+滚轮';
  const quickCaptureKey = isMac ? '⌘+Shift+K' : 'Ctrl+Shift+K';
  const host = document.createElement('div');
  host.className = 'c-ui';
  host.innerHTML = `<div class="c-app">
    <aside class="c-sidebar" aria-label="主侧栏">
      <div class="c-sidebar-head">
        <span data-brand-slot></span>
        <button class="c-sidebar-toggle" data-sidebar-toggle type="button" aria-expanded="true" aria-label="收起侧边栏" data-tooltip="收起侧边栏" data-tooltip-kbd="${modKey}\\" data-tooltip-pos="right">${svgIcon('sidebar-toggle', 'c-sidebar-toggle-icon')}</button>
      </div>
      <div class="c-sidebar-search">
        <button class="c-cmdk-btn c-sidebar-search-btn" data-search type="button" aria-label="全局搜索" data-tooltip="全局搜索页面与问题" data-tooltip-kbd="${modKey}K" data-tooltip-pos="right">${svgIcon('search', 'c-cmdk-icon')}<span class="c-sidebar-search-label">搜索</span><kbd>${modKey}K</kbd></button>
      </div>
      <nav class="c-mainnav c-sidebar-nav c-sidebar-nav-global" aria-label="主导航" data-nav-group="global"></nav>
      <div class="c-sidebar-foot">
        <nav class="c-mainnav c-sidebar-nav c-sidebar-nav-secondary" aria-label="辅助导航"></nav>
        <div class="c-sidebar-foot-tools" role="group" aria-label="外观与语言"><button class="c-sidebar-tool-btn" data-locale-toggle type="button" aria-label="切换语言：English" data-tooltip="切换语言：English" data-tooltip-pos="top" data-locale-current="zh-CN">${svgIcon('globe', 'c-sidebar-tool-icon')}</button><button class="c-sidebar-tool-btn c-theme-toggle-btn" data-theme-toggle type="button" aria-label="外观：跟随系统（点击切换浅色）" data-tooltip="外观：跟随系统（点击切换浅色）" data-tooltip-pos="top" data-theme-pref="system">${svgIcon('monitor', 'c-sidebar-tool-icon')}</button></div>
      </div>
    </aside>
    <main class="c-content">
      <div class="c-global-rec-bar" data-global-rec-bar role="region" aria-label="录制状态控制条" hidden>
        <span class="c-global-rec-indicator"><span class="c-global-rec-dot" aria-hidden="true"></span><strong data-global-rec-label>REC 正在录制</strong></span>
        <span class="c-global-rec-meta" data-global-rec-meta>00:00 · 0 步</span>
        <span class="c-grow"></span>
        <div class="c-global-rec-actions">
          <button class="c-btn c-sm c-ghost" type="button" data-global-rec-return>返回录制</button>
          <button class="c-btn c-sm" type="button" data-global-rec-toggle>暂停</button>
          <button class="c-btn c-sm c-danger-subtle" type="button" data-global-rec-stop>结束</button>
        </div>
      </div>
      <div id="c-view-host"></div>
    </main>
    <dialog class="c-keys c-dialog-unified" id="stonemark-keys"><h2>键盘快捷键</h2><p><kbd>${modKey}K</kbd><span>搜索页面与问题</span></p><p><kbd>${modKey},</kbd><span>打开设置</span></p><p><kbd>${modKey}\\</kbd><span data-shortcut-toggle-sidebar>收起或展开侧边栏</span></p><p><kbd>${modKey}B</kbd><span>快速收起或展开侧边栏</span></p><p><kbd>${modKey}1~5</kbd><span>切换主导航视图</span></p><p><kbd>g h / p / w / b / f / s</kbd><span>切换页面</span></p><p><kbd>${wheelModKey} / + / - / 0</kbd><span>缩放或复位画布</span></p><p><kbd>${modKey}S</kbd><span>保存当前标注</span></p><p><kbd>${quickCaptureKey}</kbd><span>快捷取证</span></p><p><kbd>Esc</kbd><span>关闭浮层或返回</span></p><button class="c-btn" data-close-keys>关闭</button></dialog>
  </div>`;
  host.querySelector('[data-brand-slot]')?.replaceWith(brandLogo());
  document.body.append(host);
  document.body.classList.add('c-product-mode');
  installTooltips();
  const hasWindowShownHook = typeof window.stonemarkDesktop?.onWindowShown === 'function';
  const isShareViewerBoot = location.hash.startsWith('#/share/viewer');
  const bootSplash = createBootSplashController({
    host,
    waitForWindowShow: hasWindowShownHook,
    requiredGates: isShareViewerBoot ? ['content'] : ['service', 'content'],
  });
  if (hasWindowShownHook) {
    const unsubShown = window.stonemarkDesktop.onWindowShown(() => {
      bootSplash.markVisible();
      unsubShown?.();
    });
  }
  window.stonemarkReviewMessage = (message) => {
    if (!message) return;
    const text = String(message).trim();
    if (!text) return;
    const isError = /失败|错误|无效|拦截|无法|不可用|冲突|超时|缺失/u.test(text);
    toast(text, { tone: isError ? 'error' : 'info', duration: isError ? 4200 : 2800 });
  };
  const localeToggleBtn = host.querySelector('[data-locale-toggle]');
  const themeToggleBtn = host.querySelector('[data-theme-toggle]');
  const shortcutSidebarLabel = host.querySelector('[data-shortcut-toggle-sidebar]');
  const THEME_ICONS = Object.freeze({
    monitor: svgIcon('monitor', 'c-sidebar-tool-icon'),
    sun: svgIcon('sun', 'c-sidebar-tool-icon'),
    moon: svgIcon('moon', 'c-sidebar-tool-icon'),
  });
  const syncThemeToggleBtn = (preference = window.stonemarkTheme?.getPreference?.() || host.dataset.themePreference || 'system') => {
    if (!themeToggleBtn) return;
    const meta = getThemeToggleMeta(normalizeThemePreference(preference), isEnglish());
    themeToggleBtn.setAttribute('aria-label', meta.label);
    themeToggleBtn.removeAttribute('title');
    themeToggleBtn.dataset.tooltip = meta.label;
    themeToggleBtn.dataset.themePref = meta.preference;
    themeToggleBtn.innerHTML = THEME_ICONS[meta.icon] || THEME_ICONS.monitor;
  };
  const syncLocaleToggleBtn = (locale = getLocale()) => {
    if (!localeToggleBtn) return;
    const meta = getLocaleToggleMeta(locale);
    localeToggleBtn.setAttribute('aria-label', meta.label);
    localeToggleBtn.removeAttribute('title');
    localeToggleBtn.dataset.tooltip = meta.label;
    localeToggleBtn.dataset.localeCurrent = meta.locale;
  };
  const syncShellDynamicLabels = () => {
    syncThemeToggleBtn(window.stonemarkTheme?.getPreference?.() || host.dataset.themePreference || 'system');
    syncLocaleToggleBtn(getLocale());
    if (shortcutSidebarLabel) {
      shortcutSidebarLabel.textContent = isEnglish() ? 'Collapse or expand sidebar' : '收起或展开侧边栏';
    }
    setBoardBadge(lastBoardBadgeCount);
    syncGlobalRecBar();
    syncApprovalDot();
  };
  initializeTheme(host, (actual, preference) => {
    bootSplash.syncTheme(actual);
    syncThemeToggleBtn(preference);
  });
  const appRoot = host.querySelector('.c-app');
  const sidebar = host.querySelector('.c-sidebar');
  const globalNav = host.querySelector('.c-sidebar-nav-global');
  const secondaryNav = host.querySelector('.c-sidebar-nav-secondary');
  const viewHost = host.querySelector('#c-view-host');
  const primaryNavKeys = ['home', 'projects', 'board', 'flows', 'delivery'];
  const navLabels = { home: '首页', projects: '项目', board: '问题看板', flows: '流程', delivery: '交付', settings: '设置' };
  const navIcons = {
    home: svgIcon('home', 'c-nav-icon'),
    projects: svgIcon('projects', 'c-nav-icon'),
    board: svgIcon('board', 'c-nav-icon'),
    flows: svgIcon('flows', 'c-nav-icon'),
    delivery: svgIcon('delivery', 'c-nav-icon'),
    settings: svgIcon('settings', 'c-nav-icon'),
  };
  let boardBadgeEl = null;
  let approvalDotEl = null;
  const pendingApprovalRuns = new Map();

  const mountedNavKeys = new Set();
  for (const page of pageRoutes) {
    if (!sections.has(page.key)) {
      const section = document.createElement('section');
      section.className = 'c-view';
      section.id = `view-${page.key}`;
      section.hidden = true;
      viewHost.append(section);
      sections.set(page.key, section);
    }
    if ((primaryNavKeys.includes(page.key) || page.key === 'settings') && !mountedNavKeys.has(page.key)) {
      mountedNavKeys.add(page.key);
      const link = document.createElement('a');
      link.href = `#${page.path}`;
      link.dataset.route = page.nav;
      link.dataset.nav = page.nav;
      link.dataset.baseTitle = navLabels[page.nav];
      link.dataset.tooltip = navLabels[page.nav];
      link.dataset.tooltipPos = 'right';
      link.innerHTML = `${navIcons[page.nav] || ''}<span class="c-nav-label">${navLabels[page.nav]}</span>`;
      if (page.key === 'board') {
        boardBadgeEl = h('span', { class: 'c-nav-badge', dataset: { navBadge: 'board' }, hidden: true });
        link.append(boardBadgeEl);
        approvalDotEl = h('span', {
          class: 'c-nav-approval-dot',
          dataset: { approvalDot: '' },
          role: 'button',
          tabindex: '0',
          hidden: true,
          'data-tooltip': '有 AI 任务等待权限确认，点击前往处理',
          'data-tooltip-pos': 'right',
          'aria-label': 'AI 待授权，点击前往处理',
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            const firstBatchId = [...pendingApprovalRuns.values()].find(Boolean) || '';
            navigate(firstBatchId ? `/handoff?batchId=${encodeURIComponent(firstBatchId)}` : '/handoff');
          },
          onKeydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              const firstBatchId = [...pendingApprovalRuns.values()].find(Boolean) || '';
              navigate(firstBatchId ? `/handoff?batchId=${encodeURIComponent(firstBatchId)}` : '/handoff');
            }
          },
        });
        link.append(approvalDotEl);
      }
      if (page.key === 'settings') secondaryNav?.append(link);
      else globalNav?.append(link);
    }
  }

  // 全局顶部录制微条状态管理
  const globalRecBar = host.querySelector('[data-global-rec-bar]');
  const globalRecLabel = host.querySelector('[data-global-rec-label]');
  const globalRecMeta = host.querySelector('[data-global-rec-meta]');
  const globalRecReturnBtn = host.querySelector('[data-global-rec-return]');
  const globalRecToggleBtn = host.querySelector('[data-global-rec-toggle]');
  const globalRecStopBtn = host.querySelector('[data-global-rec-stop]');
  let liveRecState = null;
  let liveRecBaseMs = 0;
  let liveRecSyncedAt = Date.now();
  let liveRecTickTimer = null;

  const stopRecTicker = () => {
    if (liveRecTickTimer !== null) {
      clearInterval(liveRecTickTimer);
      liveRecTickTimer = null;
    }
  };

  const renderGlobalRecMeta = () => {
    if (!globalRecMeta || !liveRecState) return;
    const statusVal = liveRecState.status || 'idle';
    const elapsed = statusVal === 'recording'
      ? liveRecBaseMs + Math.max(0, Date.now() - liveRecSyncedAt)
      : liveRecBaseMs;
    const steps = liveRecState.flow?.steps?.length || Number(liveRecState.stepCount) || 0;
    const clock = formatRecClock(elapsed);
    globalRecMeta.textContent = isEnglish() ? `${clock} · ${steps} steps` : `${clock} · ${steps} 步`;
  };

  const syncGlobalRecBar = () => {
    if (!globalRecBar) return;
    const statusVal = liveRecState?.status || 'idle';
    const isActive = statusVal === 'recording' || statusVal === 'paused' || statusVal === 'stopping';
    const shouldShow = isActive && currentRouteKey !== 'record';
    const wasVisible = !globalRecBar.hidden;
    globalRecBar.hidden = !shouldShow;
    globalRecBar.classList.toggle('c-rec-paused', statusVal === 'paused');
    host.classList.toggle('c-has-global-rec-bar', shouldShow);
    if (!shouldShow) {
      stopRecTicker();
      if (wasVisible) void window.stonemarkViewBridge?.syncCanvasBounds?.(true);
      return;
    }
    const en = isEnglish();
    if (globalRecLabel) {
      globalRecLabel.textContent = statusVal === 'paused'
        ? (en ? 'REC Paused' : 'REC 已暂停')
        : statusVal === 'stopping'
          ? (en ? 'REC Stopping…' : 'REC 正在结束…')
          : (en ? 'REC Recording' : 'REC 正在录制');
    }
    if (globalRecReturnBtn) {
      globalRecReturnBtn.replaceChildren(iconEl('arrow-right'), h('span', { text: en ? 'Return to Recording' : '返回录制' }));
    }
    if (globalRecToggleBtn) {
      const paused = statusVal === 'paused';
      globalRecToggleBtn.disabled = statusVal === 'stopping';
      globalRecToggleBtn.replaceChildren(
        iconEl(paused ? 'play' : 'pause'),
        h('span', { text: paused ? (en ? 'Resume' : '继续') : (en ? 'Pause' : '暂停') }),
      );
    }
    if (globalRecStopBtn) {
      globalRecStopBtn.disabled = statusVal === 'stopping';
      globalRecStopBtn.replaceChildren(iconEl('stop'), h('span', { text: en ? 'Stop' : '结束' }));
    }
    renderGlobalRecMeta();
    if (statusVal === 'recording' && liveRecTickTimer === null) {
      liveRecTickTimer = setInterval(renderGlobalRecMeta, 500);
      liveRecTickTimer?.unref?.();
    } else if (statusVal !== 'recording') {
      stopRecTicker();
    }
    if (!wasVisible) void window.stonemarkViewBridge?.syncCanvasBounds?.(true);
  };

  const applyRecordingState = (state) => {
    liveRecState = state || null;
    liveRecBaseMs = Math.max(0, Number(state?.elapsedMs) || 0);
    liveRecSyncedAt = Date.now();
    syncGlobalRecBar();
  };

  globalRecReturnBtn?.addEventListener('click', () => navigate('/workbench/record'));
  globalRecToggleBtn?.addEventListener('click', async () => {
    const statusVal = liveRecState?.status;
    try {
      const next = statusVal === 'paused'
        ? await window.stonemarkDesktop?.resumeRecording?.()
        : await window.stonemarkDesktop?.pauseRecording?.();
      if (next) applyRecordingState(next);
    } catch {
      toast('录制状态切换失败，请重试。', { tone: 'error' });
    }
  });
  globalRecStopBtn?.addEventListener('click', async () => {
    try {
      const next = await window.stonemarkDesktop?.stopRecording?.();
      if (next) applyRecordingState(next);
      navigate('/workbench/record');
    } catch {
      toast('结束录制失败，请重试。', { tone: 'error' });
    }
  });

  if (typeof window.stonemarkDesktop?.recordingState === 'function') {
    void Promise.resolve(window.stonemarkDesktop.recordingState()).then(applyRecordingState).catch(() => undefined);
  }
  window.stonemarkDesktop?.onRecordingState?.(applyRecordingState);
  window.addEventListener('stonemark:recording-state', (event) => {
    if (event?.detail !== undefined) applyRecordingState(event.detail);
  });

  // 侧栏待验收角标 & AI 待授权脉动点
  const syncApprovalDot = () => {
    if (!approvalDotEl) return;
    const count = pendingApprovalRuns.size;
    approvalDotEl.hidden = count <= 0;
    sidebar?.classList.toggle('c-has-pending-approval', count > 0);
    if (count > 0) {
      const en = isEnglish();
      const label = en
        ? `${count} AI task${count === 1 ? '' : 's'} awaiting approval — click to review`
        : `${count} 个 AI 任务等待权限确认，点击前往处理`;
      approvalDotEl.removeAttribute('title');
      approvalDotEl.dataset.tooltip = label;
      approvalDotEl.setAttribute('aria-label', label);
    }
  };

  let lastBoardBadgeCount = 0;
  const setBoardBadge = (count) => {
    lastBoardBadgeCount = Math.max(0, Number(count) || 0);
    if (!boardBadgeEl) return;
    const n = lastBoardBadgeCount;
    boardBadgeEl.hidden = n <= 0;
    if (n > 0) {
      boardBadgeEl.textContent = n > 99 ? '99+' : String(n);
      const tip = isEnglish() ? `${n} awaiting verification` : `${n} 条待验收`;
      boardBadgeEl.removeAttribute('title');
      boardBadgeEl.dataset.tooltip = tip;
      boardBadgeEl.setAttribute('aria-label', tip);
    } else {
      boardBadgeEl.textContent = '';
    }
  };

  let issueSourceWorkspace = null;
  let issueSourceRequest = 0;
  let badgeRefreshSerial = 0;
  const refreshShellBadges = () => {
    const workspaceId = issueSourceWorkspace;
    const serial = ++badgeRefreshSerial;
    const api = window.stonemarkDesktop;
    // 待验收角标：优先从全局统计获取全软件待验收总数，不依赖单项目上下文
    if (typeof api?.listGlobalIssues === 'function') {
      void Promise.resolve(api.listGlobalIssues({ status: 'readyForReview' })).then((res) => {
        if (serial !== badgeRefreshSerial) return;
        if (res && !res.serviceError && Array.isArray(res.items)) {
          setBoardBadge(res.items.length);
        }
      }).catch(() => undefined);
    } else if (typeof api?.getGlobalOverview === 'function') {
      void Promise.resolve(api.getGlobalOverview()).then((overview) => {
        if (serial !== badgeRefreshSerial) return;
        if (overview && !overview.serviceError && overview.summary) {
          setBoardBadge(overview.summary.readyForReview ?? 0);
        }
      }).catch(() => undefined);
    } else if (workspaceId && typeof api?.listFeedbackIssues === 'function') {
      void (async () => {
        try {
          let total = 0;
          let offset = 0;
          let guard = 0;
          while (offset !== null && offset !== undefined && guard < 20) {
            guard += 1;
            const page = await api.listFeedbackIssues('readyForReview', offset);
            if (serial !== badgeRefreshSerial || issueSourceWorkspace !== workspaceId) return;
            const items = Array.isArray(page?.items) ? page.items : [];
            total += items.length;
            const next = page?.nextOffset;
            if (next === null || next === undefined || next <= offset) break;
            offset = next;
          }
          if (serial === badgeRefreshSerial && issueSourceWorkspace === workspaceId) setBoardBadge(total);
        } catch { /* ignore */ }
      })();
    } else {
      setBoardBadge(0);
    }

    if (!workspaceId) {
      pendingApprovalRuns.clear();
      syncApprovalDot();
      return;
    }
    if (typeof api?.listAIHostRuns === 'function') {
      void Promise.resolve(api.listAIHostRuns({ offset: 0 })).then((res) => {
        if (serial !== badgeRefreshSerial || issueSourceWorkspace !== workspaceId) return;
        pendingApprovalRuns.clear();
        for (const item of res?.items || []) {
          const isWaiting = item?.status === 'waitingApproval' || item?.status === 'waiting-approval' || Boolean(item?.approval);
          if (isWaiting && item?.runId) {
            pendingApprovalRuns.set(item.runId, item.batchId || '');
          }
        }
        syncApprovalDot();
      }).catch(() => undefined);
    }
  };

  window.stonemarkDesktop?.onAIHostState?.((state) => {
    const run = state?.run ? { ...state.run, approval: state.approval ?? state.run.approval ?? null } : state;
    if (!run?.runId) return;
    const isWaiting = run.status === 'waitingApproval' || run.status === 'waiting-approval' || Boolean(run.approval);
    if (isWaiting) {
      pendingApprovalRuns.set(run.runId, run.batchId || '');
    } else {
      pendingApprovalRuns.delete(run.runId);
    }
    syncApprovalDot();
  });

  const sidebarCtrl = createSidebarController({
    appRoot,
    sidebar,
    toggleBtn: host.querySelector('[data-sidebar-toggle]'),
  });

  setProjectSelectHandler(async (project) => {
    const wid = project?.workspaceId || project?.id;
    if (!wid || typeof window.stonemarkDesktop?.openRegistered !== 'function') {
      navigate('/projects');
      return;
    }
    try {
      const opened = await window.stonemarkDesktop.openRegistered(wid);
      await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
      const rawName = opened?.index?.project?.name || project?.name || '';
      const name = formatProjectDisplayName(rawName) || (isEnglish() ? 'Project' : '项目');
      toast(isEnglish() ? `Switched to "${name}"` : `已切换到「${name}」`, { tone: 'success' });
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      if (currentRouteKey === 'workbench') window.dispatchEvent(new Event('hashchange'));
      else navigate('/workbench');
    } catch {
      toast('切换项目失败，请检查项目目录是否可用。', { tone: 'error' });
    }
  });

  let paletteProjectsSerial = 0;
  const refreshPaletteProjects = async () => {
    const serial = ++paletteProjectsSerial;
    const snap = window.stonemarkViewBridge?.snapshot?.() || {};
    const activeWorkspaceId = snap.context?.kind === 'workspace' ? (snap.workspaceId || null) : null;
    try {
      const raw = await window.stonemarkDesktop?.listProjects?.();
      if (serial !== paletteProjectsSerial) return;
      const list = Array.isArray(raw) ? raw : [];
      const projects = list
        .filter((item) => item && item.workspaceId)
        .map((item) => ({
          workspaceId: item.workspaceId,
          name: formatProjectDisplayName(item.name || item.projectName || '') || item.name || '未命名项目',
          path: item.directory || '',
          active: Boolean(activeWorkspaceId && item.workspaceId === activeWorkspaceId),
        }));
      if (projects.length) {
        setSources({ projects });
        return;
      }
    } catch {
      /* 列表不可用时回退展示当前激活项目 */
    }
    const rawProjectName = snap.index?.project?.name || snap.project?.name || '';
    const displayName = activeWorkspaceId ? formatProjectDisplayName(rawProjectName) : '';
    setSources({
      projects: activeWorkspaceId && displayName
        ? [{ workspaceId: activeWorkspaceId, name: displayName, path: snap.directory || '', active: true }]
        : [],
    });
  };
  setPaletteOpenRefresh(refreshPaletteProjects);

  window.addEventListener('stonemark:workspace-opened', () => {
    window.dispatchEvent(new Event('stonemark:issues-updated'));
    if (currentRouteKey === 'workbench') window.dispatchEvent(new Event('hashchange'));
    else navigate('/workbench');
  });

  onRouteChangedHook = () => {
    syncGlobalRecBar();
    refreshShellBadges();
  };

  let userChangedLocale = false;
  const initialLocale = readInitialLocale();
  setLocale(initialLocale, { persist: false, syncIpc: false });
  applyDocumentLocale(initialLocale);
  const autoTranslator = installDomAutoTranslator(host);
  syncShellDynamicLabels();
  const SELF_LOCALE_SYNC_ROUTES = new Set(['home', 'workbench', 'flows', 'delivery', 'manage', 'settings']);
  onLocaleChange(() => {
    sidebarCtrl.refreshLabels?.();
    syncShellDynamicLabels();
    void refreshPaletteProjects();
    if (typeof refreshPaletteIssuesRef === 'function') refreshPaletteIssuesRef();
    if (currentRouteKey === 'settings') {
      const activeSettingsTab = sections.get('settings')?.querySelector?.('.c-settings-tab[aria-selected="true"]')?.dataset?.tab;
      if (activeSettingsTab && ['general', 'ai', 'shortcuts', 'diagnostics'].includes(activeSettingsTab)) {
        try {
          const parsed = new URL(location.hash.slice(1) || '/settings', 'https://stonemark.local');
          if (parsed.pathname === '/settings' && parsed.searchParams.get('tab') !== activeSettingsTab) {
            parsed.searchParams.set('tab', activeSettingsTab);
            history.replaceState(history.state, '', `${location.pathname}${location.search}#${parsed.pathname}${parsed.search}`);
          }
        } catch { /* ignore */ }
      }
    } else if (!SELF_LOCALE_SYNC_ROUTES.has(currentRouteKey)) {
      window.dispatchEvent(new Event('hashchange'));
    }
    autoTranslator.refresh();
    queueMicrotask(() => autoTranslator.refresh());
  });
  let refreshPaletteIssuesRef = null;
  window.stonemarkLocale = {
    get: () => getLocale(),
    set(value) {
      userChangedLocale = true;
      return setLocale(value, { persist: true, syncIpc: true });
    },
    toggle() {
      userChangedLocale = true;
      return setLocale(isEnglish() ? 'zh-CN' : 'en-US', { persist: true, syncIpc: true });
    },
  };
  void (window.stonemarkDesktop?.getLocalePreference?.() || Promise.resolve(null)).then((stored) => {
    if (!stored || userChangedLocale) return;
    setLocale(stored, { persist: true, syncIpc: false });
  }).catch(() => undefined);
  window.stonemarkDesktop?.onLocaleChanged?.((nextLocale) => {
    if (!nextLocale) return;
    userChangedLocale = true;
    setLocale(nextLocale, { persist: true, syncIpc: false });
  });
  void autoTranslator;
  for (const [selector, action] of [
    ['[data-search]', openPalette],
    ['[data-locale-toggle]', () => {
      window.stonemarkLocale?.toggle?.();
    }],
    ['[data-theme-toggle]', () => {
      if (typeof window.stonemarkTheme?.cycle === 'function') {
        window.stonemarkTheme.cycle();
      } else {
        const currentPref = window.stonemarkTheme?.getPreference?.() || host.dataset.themePreference || 'system';
        window.stonemarkTheme?.set?.(nextThemePreference(currentPref));
      }
    }],
    ['[data-close-keys]', closeKeyboardHelp],
  ]) host.querySelector(selector)?.addEventListener('click', action);
  installShortcuts({ onToggleSidebar: () => sidebarCtrl.toggle() });
  mountUpdateBanner(host, {
    onOpenSettings: () => navigate('/settings?tab=general&focus=update'),
  });
  window.stonemarkDesktop?.onWorkbenchShortcut?.((action) => {
    if (action === 'palette') openPalette();
    if (action === 'exit-present' && location.hash.startsWith('#/present')) navigate('/workbench');
    if (action === 'check-updates') navigate('/settings?tab=general&focus=update');
  });
  window.stonemarkDesktop?.onProductPreviewSignal?.((signal) => {
    if (signal?.type === 'network-blocked') window.stonemarkReviewMessage?.(`原型请求被拦截：${signal.origin}。可在「项目 → 项目管理」中配置外部访问域名白名单。`);
    if (signal?.type === 'service-ready') {
      bootSplash.completeGate('service', { ok: true, pendingStatus: '正在加载工作区内容…' });
      window.dispatchEvent(new Event('stonemark:issues-updated'));
    }
  });
  window.stonemarkDesktop?.onReviewCapture?.((payload) => {
    if (!payload) return;
    if (window.__stonemarkAnnotateActive) {
      if (payload.editorId) void window.stonemarkDesktop.endReview?.(payload.editorId).catch(() => undefined);
      window.stonemarkReviewMessage?.('请先保存或取消当前标注，再进行快捷取证。');
      return;
    }
    const stale = window.__stonemarkPendingQuickCapture;
    if (stale?.editorId && stale.editorId !== payload.editorId) {
      void window.stonemarkDesktop.endReview?.(stale.editorId).catch(() => undefined);
    }
    window.__stonemarkPendingQuickCapture = payload;
    if (location.hash.startsWith('#/workbench/annotate')) {
      window.dispatchEvent(new CustomEvent('stonemark:quick-capture'));
    } else {
      navigate('/workbench/annotate');
    }
  });
  window.stonemarkDesktop?.onReviewCaptureError?.((message) => {
    window.stonemarkReviewMessage?.(`快捷取证失败：${message}`);
  });
  registerRoutes();
  const hasExplicitHash = Boolean(location.hash && !['#', '#/', '#product'].includes(location.hash));
  let cachedStartup = 'home';
  if (!hasExplicitHash) {
    try {
      if (localStorage.getItem('stonemark.startupPage') === 'projects') cachedStartup = 'projects';
    } catch { /* ignore */ }
  }
  const applyStartupHash = (target) => {
    const nextHash = target === 'projects' ? '#/projects' : '#/';
    if (location.hash !== nextHash) {
      history.replaceState({}, '', `${location.pathname}${location.search}${nextHash}`);
    }
  };
  const onboarding = createOnboardingController({
    overlayHost: host,
    onOpenImport: () => navigate('/import'),
  });
  window.stonemarkOnboarding = onboarding;
  let onboardingChecked = false;
  const triggerFirstRunOnboarding = (prefs) => {
    if (onboardingChecked) return;
    onboardingChecked = true;
    onboarding.maybeAutoOpen(prefs);
  };
  const launchInitialRoute = (prefs = null) => Promise.resolve(startRouter())
    .catch(() => undefined)
    .finally(() => {
      bootSplash.completeGate('content');
      if (prefs !== null || typeof window.stonemarkDesktop?.getAppPreferences !== 'function') {
        triggerFirstRunOnboarding(prefs);
      }
    });

  if (!hasExplicitHash && typeof window.stonemarkDesktop?.getAppPreferences === 'function') {
    const prefsPromise = Promise.resolve(window.stonemarkDesktop.getAppPreferences()).catch(() => null);
    const PREFS_RACE_TIMEOUT = Symbol('startup-prefs-timeout');
    let prefsTimeoutId = null;
    const prefsTimeout = new Promise((resolve) => {
      prefsTimeoutId = setTimeout(() => resolve(PREFS_RACE_TIMEOUT), 350);
      prefsTimeoutId?.unref?.();
    });
    void Promise.race([prefsPromise, prefsTimeout]).then((result) => {
      if (prefsTimeoutId !== null) {
        clearTimeout(prefsTimeoutId);
        prefsTimeoutId = null;
      }
      if (result && result !== PREFS_RACE_TIMEOUT) {
        const target = result.startupPage === 'projects' ? 'projects' : 'home';
        try { localStorage.setItem('stonemark.startupPage', target); } catch { /* ignore */ }
        if (target === 'projects') applyStartupHash('projects');
        return launchInitialRoute(result);
      }
      if (result !== PREFS_RACE_TIMEOUT) {
        // 偏好读取失败时回退本地缓存，不覆盖已缓存偏好
        if (cachedStartup === 'projects') applyStartupHash('projects');
        return launchInitialRoute(null);
      }
      // 偏好读取超时时先按本地缓存启动，避免阻塞首屏加载
      if (cachedStartup === 'projects') applyStartupHash('projects');
      const initialHashSnapshot = location.hash;
      const routePromise = launchInitialRoute(null);
      void prefsPromise.then((prefs) => {
        if (!prefs) return;
        const target = prefs?.startupPage === 'projects' ? 'projects' : 'home';
        try { localStorage.setItem('stonemark.startupPage', target); } catch { /* ignore */ }
        if (target === 'projects' && location.hash === initialHashSnapshot && (!location.hash || ['#', '#/', '#product'].includes(location.hash))) {
          navigate('/projects', { replace: true });
        }
        triggerFirstRunOnboarding(prefs);
      });
      return routePromise;
    });
  } else {
    if (!hasExplicitHash && cachedStartup === 'projects') applyStartupHash('projects');
    void launchInitialRoute(null);
    if (typeof window.stonemarkDesktop?.getAppPreferences === 'function') {
      void Promise.resolve(window.stonemarkDesktop.getAppPreferences())
        .then((prefs) => triggerFirstRunOnboarding(prefs))
        .catch(() => undefined);
    }
  }
  if (typeof window.stonemarkDesktop?.context !== 'function') {
    bootSplash.completeGate('service', { ok: true });
  }
  void refreshPaletteProjects();
  const bridge = window.stonemarkViewBridge;
  const refreshPaletteIssues = () => {
    const workspaceId = issueSourceWorkspace;
    const request = ++issueSourceRequest;
    refreshShellBadges();
    void findIssueSources(workspaceId).then((issues) => {
      if (request === issueSourceRequest) setSources({ issues });
    }).catch(() => {});
  };
  refreshPaletteIssuesRef = refreshPaletteIssues;
  window.addEventListener('stonemark:issues-updated', refreshPaletteIssues);
  refreshPaletteIssues();
  bridge?.subscribe((snapshot) => {
    const hasProject = snapshot.context?.kind === 'workspace' && Boolean(snapshot.workspaceId);
    const rawProjectName = snapshot.index?.project?.name || snapshot.project?.name || '';
    const displayName = hasProject ? formatProjectDisplayName(rawProjectName) : '';
    const projects = hasProject && displayName
      ? [{ workspaceId: snapshot.workspaceId, name: displayName, path: snapshot.directory, active: true }]
      : [];
    setSources({ projects });
    if (hasProject) void refreshPaletteProjects();
    const workspaceId = hasProject ? snapshot.workspaceId : null;
    if (workspaceId !== issueSourceWorkspace) {
      issueSourceWorkspace = workspaceId;
      refreshShellBadges();
      const request = ++issueSourceRequest;
      void findIssueSources(workspaceId).then((issues) => {
        if (request === issueSourceRequest) setSources({ issues });
      }).catch(() => { if (request === issueSourceRequest) setSources({ issues: [] }); });
    }
  });
}

function routePage(page, ctx) {
  closeAllDropdowns();
  currentRouteKey = page.key;
  document.body.classList.toggle('c-standalone-viewer', page.key === 'share');
  const isCanvasRoute = ['workbench', 'annotate', 'record', 'present'].includes(page.key);
  document.body.classList.toggle('c-on-canvas-route', isCanvasRoute);
  const uiRoot = document.querySelector('.c-ui');
  uiRoot?.classList.toggle('c-canvas-route', isCanvasRoute);
  uiRoot?.querySelector('.c-content')?.scrollTo?.(0, 0);
  onRouteChangedHook?.(page);
  const section = sections.get(page.key);
  section.replaceChildren();
  if (page.key !== 'annotate') void window.stonemarkDesktop?.setAnnotateAdjustMode?.({ active: false, dragScroll: false })?.catch?.(() => undefined);
  if (!['workbench', 'record', 'present'].includes(page.key)) void window.stonemarkViewBridge?.bindCanvas(null);
  if (page.key === 'workbench') { void window.stonemarkDesktop?.setProductSurface?.('workbench'); const result = mountWorkbench(section, page.params, ctx); installNarrowWorkbench(ctx); return result; }
  if (page.key === 'annotate') return mountAnnotate(section, page.query, ctx);
  if (page.key === 'present') return mountPresent(section, page.params, ctx);
  if (page.key === 'record') return mountRecording(section, page.params, ctx);
  void window.stonemarkDesktop?.setProductSurface?.('other');
  if (page.key === 'home') return mountHome(section, page.params, ctx);
  if (page.key === 'states') return mountStates(section);
  if (page.key === 'board') return mountBoard(section, {}, ctx);
  if (page.key === 'issue') return mountIssue(section, { id: page.params?.id }, ctx);
  if (page.key === 'compare') return mountCompare(section, page.params || {}, ctx);
  if (page.key === 'projects') return mountProjectsList(section, page.params, ctx);
  if (page.key === 'manage') return mountProjectsManage(section, page.params, ctx);
  if (page.key === 'trash') return mountProjectsTrash(section, page.params, ctx);
  if (page.key === 'templates') return mountProjectsTemplates(section, page.params, ctx);
  if (page.key === 'flows') return mountFlows(section, page.params, ctx);
  if (page.key === 'handoff') return mountHandoff(section, { ...page.params, batchId: ctx.search?.get('batchId') || ctx.search?.get('batch'), workspaceId: ctx.search?.get('workspace') || ctx.search?.get('workspaceId') || '', host: ctx.search?.get('host') || '' }, ctx);
  if (page.key === 'delivery') return mountExport(section, { ...page.params, tab: ctx.search?.get('tab') || ctx.search?.get('view') }, ctx);
  if (page.key === 'share') return mountViewer(section, { ...page.params, token: ctx.search?.get('token') }, ctx);
  if (page.key === 'settings') return mountSettings(section, { ...page.params, tab: ctx.search?.get('tab') || '' }, ctx);
  const title = document.createElement('h1');
  title.textContent = page.title;
  section.append(title);
  if (page.key === 'import') return renderImport(section, ctx);
  if (page.key === 'share') return paragraph(section, '分享将在后续阶段提供。');
  const legacyActions = {
    annotate: ['标注', () => document.querySelector('#capture')?.click()],
    board: ['问题看板', () => window.stonemarkFeedback?.open()],
    compare: ['验收对比', () => document.querySelector('#verification-open')?.click()],
    handoff: ['交给 AI', () => document.querySelector('#handoff-open')?.click()],
    delivery: ['导出与评审包', () => window.stonemarkDelivery?.open()],
    settings: ['设置与诊断', () => window.stonemarkSettings?.open()],
    states: ['查看当前状态', () => document.querySelector('#status')?.scrollIntoView({ block: 'center' })],
  };
  const [label, action] = legacyActions[page.key] || ['打开工作台', () => navigate('/workbench')];
  actionButton(section, label, action);
  paragraph(section, '此入口暂时复用现有工作区功能。');
}

function pageHead(kicker, title, lead, actions = []) {
  const head = h('header', { class: 'c-page-head' }, [h('div', { class: 'c-kicker', text: kicker }), h('h1', { text: title }), h('p', { class: 'c-lead', text: lead })]);
  if (actions.length) head.append(h('div', { class: 'c-actions' }, actions));
  return head;
}

function emptyCard(title, description, label, action) {
  return h('section', { class: 'c-card c-empty c-empty-card' }, [h('b', { text: title }), h('span', { text: description }), action ? h('button', { class: 'c-btn c-primary', type: 'button', text: label, onclick: action }) : null]);
}

function renderImport(section, ctx = {}) {
  section.replaceChildren();
  let activeDropdowns = [];
  const disposeDropdowns = () => {
    for (const dd of activeDropdowns) dd.destroy?.();
    activeDropdowns = [];
  };
  const registerDropdown = (dd) => {
    activeDropdowns.push(dd);
    return dd;
  };
  ctx?.cleanup?.(disposeDropdowns);
  const host = h('div', { class: 'c-import-page' });
  host.append(pageHead('START / 导入项目', '把这里登记成一个可评审的项目', '扫描本地目录，确认页面归属、默认入口和测试场景后开始评审。'));
  const body = h('div', { class: 'c-import-content' });
  const status = h('p', { class: 'c-muted c-import-status', text: '选择目录后开始扫描。' });
  const pathBar = h('div', { class: 'c-import-path' }, [h('span', { text: '目录' }), h('code', { text: '尚未选择目录' }), h('button', { class: 'c-btn c-ghost c-sm', text: '更换…', onclick: () => void inspect() })]);
  const scan = h('section', { class: 'c-card c-import-scan' }, [h('div', { class: 'c-section-title' }, [h('h2', { text: '扫描结果' }), h('span', { class: 'c-count', text: '未扫描' })]), status, h('div', { class: 'c-import-results' }, emptyCard('尚未扫描项目', '选择一个包含 HTML 页面或石标项目清单的目录。', '选择目录', () => void inspect()))]);
  const settings = h('aside', { class: 'c-card c-import-settings' }, [h('h2', { text: '导入设置' }), h('p', { class: 'c-muted', text: '选择目录后可调整项目名称、入口、视口和场景。' })]);
  const footer = h('div', { class: 'c-actions c-import-footer' }, [h('button', { class: 'c-btn', text: '取消', onclick: () => navigate('/') }), h('button', { class: 'c-btn c-primary', text: '开始导入', disabled: true })]);
  body.append(pathBar, h('div', { class: 'c-import-grid' }, [scan, settings]), footer); host.append(body); section.append(host);
  async function inspect() {
    const scanCount = scan.querySelector('.c-count');
    status.textContent = '正在扫描目录…';
    if (scanCount) scanCount.textContent = '扫描中';
    try {
      const inspected = await window.stonemarkDesktop?.chooseInspect?.();
      if (!inspected) { status.textContent = '已取消选择。'; if (scanCount) scanCount.textContent = '未扫描'; return; }
      renderInspected(inspected);
    } catch { status.textContent = '目录扫描失败，请重试。'; if (scanCount) scanCount.textContent = '扫描失败'; }
  }

  function renderInspected(inspected, { switchedFromChild = false } = {}) {
    disposeDropdowns();
    const scanCount = scan.querySelector('.c-count');
    pathBar.querySelector('code').textContent = inspected.directory || inspected.name || '已选择目录';
    status.textContent = switchedFromChild
      ? '已切换至上级完整项目目录，请确认设置后点击「打开项目」。'
      : '目录扫描完成，请确认页面归属与默认设置。';
    const result = scan.querySelector('.c-import-results'); result.replaceChildren();
    const start = footer.querySelector('.c-primary'); start.disabled = false;
    const index = inspected.index || {};
    const pages = index.pages || inspected.pages || [];
    if (scanCount) scanCount.textContent = `${pages.length} 页`;
    const modules = index.project?.modules || [];
    const scenarios = index.scenarios || index.project?.scenarios || inspected.scenarios || [];
    const pageSelect = pages.map((page) => h('option', { value: page.pageId || page.path, text: pageLabel(page, index) }));
    const entry = h('select', { class: 'c-input', 'aria-label': '默认入口' }, pageSelect); entry.value = index.project?.entryPageId || inspected.suggestedEntryPath || pages[0]?.pageId || pages[0]?.path || '';
    const entryDropdown = registerDropdown(enhanceSelect(entry, { size: 'md', className: 'c-dropdown-block' }));
    const name = h('input', { class: 'c-input', value: index.project?.name || inspected.name || '新项目', 'aria-label': '项目名称' });
    const viewport = h('select', { class: 'c-input', 'aria-label': '默认视口' }, [['responsive', '自适应 · 随画布'], ['desktop', '桌面 · 1440 × 900'], ['mobile', '手机 · 390 × 844']].map(([value, label]) => h('option', { value, text: label })));
    const viewportDropdown = registerDropdown(enhanceSelect(viewport, { size: 'md', className: 'c-dropdown-block' }));
    const scenario = h('select', { class: 'c-input', 'aria-label': '默认场景' }, [h('option', { value: '', text: '继承项目默认' }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios) }))]);
    const scenarioDropdown = registerDropdown(enhanceSelect(scenario, { size: 'md', className: 'c-dropdown-block' }));
    const applyImportDefaults = async (opened) => {
      const wid = opened?.context?.workspaceId || opened?.workspaceId;
      if (!wid || !window.stonemarkDesktop?.getWorkspaceSettings || !window.stonemarkDesktop?.saveWorkspaceSettings) return;
      const chosenViewport = viewport.value;
      const chosenScenario = scenario.value;
      if (chosenViewport === 'responsive' && !chosenScenario) return;
      try {
        const current = await window.stonemarkDesktop.getWorkspaceSettings();
        const vp = chosenViewport === 'mobile'
          ? { mode: 'mobile', width: 390, height: 844, zoom: 'fit' }
          : chosenViewport === 'desktop'
            ? { mode: 'desktop', width: 1440, height: 900, zoom: 'fit' }
            : { mode: 'responsive', zoom: 'fit' };
        const next = {
          network: current?.settings?.network || { allowedOrigins: [] },
          ...(current?.settings?.defaultEntryPageId ? { defaultEntryPageId: current.settings.defaultEntryPageId } : {}),
          ...(chosenScenario ? { defaultScenarioId: chosenScenario } : (current?.settings?.defaultScenarioId !== undefined ? { defaultScenarioId: current.settings.defaultScenarioId } : {})),
          viewport: vp,
        };
        await window.stonemarkDesktop.saveWorkspaceSettings({ settings: next, expectedVersion: current?.version ?? null }, wid);
        await window.stonemarkDesktop.setPreviewViewport?.(vp, wid);
      } catch { /* 默认设置应用失败不阻断打开项目 */ }
    };
    settings.replaceChildren(h('h2', { text: '导入设置' }), h('label', { text: '项目名称' }), name, h('label', { text: '默认入口' }), entryDropdown, h('label', { text: '默认视口' }), viewportDropdown, h('label', { text: '默认场景' }), scenarioDropdown, h('p', { class: 'c-muted', text: '共享资源由项目清单统一管理；外部网络请求默认拦截，可在「项目 → 项目管理」配置外部访问域名白名单。' }));
    if (inspected.kind === 'project') {
      result.append(h('div', { class: 'c-import-summary' }, [h('strong', { text: `已识别项目清单：${index.project?.name || inspected.name || '未命名项目'}` }), h('span', { text: `${modules.length} 模块 · ${pages.length} 页` })]));
      const moduleList = h('div', { class: 'c-import-module-list' }); for (const module of modules) { const listed = pages.filter((page) => page.moduleId === module.id); moduleList.append(h('div', { class: 'c-import-module-row' }, [h('b', { text: moduleLabel(module) }), h('span', { text: `${listed.length} 个页面` }), h('span', { class: 'c-status c-done', text: '已识别' })])); } result.append(moduleList);
      const pending = pages.filter((page) => !['present', 'registered'].includes(page.status)); result.append(h('h3', { text: '待登记' }), h('div', { class: 'c-chip-row' }, pending.length ? pending.map((page) => h('span', { class: 'c-chip c-clay', text: pageLabel(page, index) })) : [h('span', { class: 'c-muted', text: '没有待登记页面。' })]), h('h3', { text: '测试场景' }), h('div', { class: 'c-chip-row' }, scenarios.length ? scenarios.map((item) => h('span', { class: 'c-chip', text: scenarioLabel(item, scenarios) })) : [h('span', { class: 'c-muted', text: '暂无测试场景。' })]));
      start.textContent = '打开项目'; start.onclick = async () => { try { const opened = await window.stonemarkDesktop.openProject(inspected.selectionToken); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); await applyImportDefaults(opened); window.dispatchEvent(new Event('stonemark:issues-updated')); navigate('/workbench'); } catch { status.textContent = '项目打开失败，请重试。'; } }; return;
    }
    const parent = inspected.suggestedParentProject;
    if (parent && parent.directory) {
      const parentName = formatProjectDisplayName(parent.name || '') || parent.name || '上级项目';
      const switchBtn = h('button', {
        class: 'c-btn c-sm c-import-parent-guard-btn',
        type: 'button',
        text: '改导入上级完整项目',
        dataset: { useParentProject: '' },
        onclick: async () => {
          if (parent.inspection) {
            renderInspected(parent.inspection, { switchedFromChild: true });
            toast(`已切换至上级完整项目「${parentName}」`, { tone: 'success' });
            return;
          }
          if (parent.selectionToken && typeof window.stonemarkDesktop?.openProject === 'function') {
            switchBtn.disabled = true;
            try {
              const opened = await window.stonemarkDesktop.openProject(parent.selectionToken);
              await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
              await applyImportDefaults(opened);
              window.dispatchEvent(new Event('stonemark:issues-updated'));
              navigate('/workbench');
            } catch {
              switchBtn.disabled = false;
              status.textContent = '切换打开上级项目失败，请重新选择目录。';
            }
            return;
          }
          void inspect();
        },
      });
      result.append(h('div', {
        class: 'c-import-parent-guard',
        role: 'alert',
        dataset: { parentProjectGuard: '' },
      }, [
        h('div', { class: 'c-import-parent-guard-main' }, [
          h('span', { class: 'c-import-parent-guard-icon', 'aria-hidden': 'true' }, [iconEl('folder')]),
          h('div', { class: 'c-import-parent-guard-copy' }, [
            h('strong', { text: `检测到上级目录已有完整项目「${parentName}」` }),
            h('p', { text: '导入子目录可能导致共享样式与脚本加载失败，建议改导入上级完整项目目录。' }),
            h('code', { class: 'c-import-parent-guard-path', text: parent.directory }),
          ]),
        ]),
        h('div', { class: 'c-import-parent-guard-actions' }, [switchBtn]),
      ]));
    }
    start.textContent = '开始导入';
    const moduleList = h('div', { class: 'c-import-page-list' });
    for (const page of pages) {
      const moduleSelect = h('select', { class: 'c-input c-module-select', 'aria-label': `模块归属：${pageLabel(page, index)}` }, [h('option', { value: page.suggestedModuleDirectory || '.', text: moduleLabel(page.suggestedModuleDirectory || '.') })]);
      const moduleDropdown = registerDropdown(enhanceSelect(moduleSelect, { size: 'md', className: 'c-dropdown-block' }));
      moduleList.append(h('div', { class: 'c-import-page-row' }, [h('span', { text: pageLabel(page, index) }), moduleDropdown, h('span', { class: 'c-status c-clay', text: '待登记' })]));
    }
    result.append(h('div', { class: 'c-import-summary' }, [h('strong', { text: `发现 ${pages.length} 个页面` }), h('span', { text: `${new Set(pages.map((page) => page.suggestedModuleDirectory || '.')).size} 个模块` })]), h('h3', { text: '模块状态' }), moduleList, h('h3', { text: '待登记' }), h('div', { class: 'c-chip-row' }, pages.map((page) => h('span', { class: 'c-chip c-clay', text: pageLabel(page, index) }))));
    start.onclick = async () => { start.disabled = true; try { const pageInputs = [...moduleList.querySelectorAll('.c-module-select')]; const initializedPages = pages.map((page, index) => ({ path: page.path, moduleDirectory: pageInputs[index]?.value || page.suggestedModuleDirectory || '.' })); const opened = await window.stonemarkDesktop.initializeProject(inspected.selectionToken, { name: name.value.trim() || inspected.name || '新项目', entryPath: entry.value, pages: initializedPages }); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); await applyImportDefaults(opened); window.dispatchEvent(new Event('stonemark:issues-updated')); navigate('/workbench'); } catch { status.textContent = '导入失败，请检查目录后重试。'; start.disabled = false; } };
  }
}
function actionButton(parent, label, action) {
  const button = document.createElement('button');
  button.className = 'c-btn c-primary';
  button.textContent = label;
  button.addEventListener('click', action);
  parent.append(button);
}

function paragraph(parent, text) {
  const node = document.createElement('p');
  node.textContent = text;
  parent.append(node);
}

function registerRoutes() {
  for (const page of pageRoutes) {
    registerRoute({ ...page, render: (params, ctx) => routePage({ ...page, params, query: ctx.search }, ctx) });
  }
}

mountShell();
