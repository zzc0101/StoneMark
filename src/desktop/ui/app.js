import { navigate, registerRoute, startRouter } from './router.js';
import { openPalette, setSources } from './palette.js';
import { closeKeyboardHelp, installShortcuts, openKeyboardHelp } from './shortcuts.js';
import { createSidebarController } from './sidebar.js';
import { applyDocumentLocale, getLocale, installDomAutoTranslator, isEnglish, onLocaleChange, readInitialLocale, setLocale } from './i18n.js';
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
import { createLocalShareSession } from '../views/viewer.js';
import { findIssueSources } from '../views/issue-data.js';
import { h } from './dom.js';
import { brandLogo, button, modal, status, toast } from './components.js';
import { createBootSplashController } from './boot-splash.js';
import { moduleLabel, pageLabel, scenarioLabel, scenarioValue } from './labels.js';

const sections = new Map();
const pageRoutes = [
  { title: '首页', path: '/', key: 'home', nav: '' },
  { title: '导入项目', path: '/import', key: 'import', nav: '' },
  { title: '状态与异常', path: '/states', key: 'states', nav: '' },
  { title: '我的项目', path: '/projects', key: 'projects', nav: 'projects' },
  { title: '项目管理', path: '/projects/manage', key: 'manage', nav: 'projects' },
  { title: '回收站', path: '/projects/trash', key: 'trash', nav: 'projects' },
  { title: '项目模板', path: '/projects/templates', key: 'templates', nav: 'projects' },
  { title: '只读评审', path: '/share/viewer', key: 'share', nav: '' },
  { title: '工作台', path: '/workbench', key: 'workbench', nav: 'workbench' },
  { title: '标注', path: '/workbench/annotate', key: 'annotate', nav: 'workbench' },
  { title: '录制流程', path: '/workbench/record', key: 'record', nav: 'workbench' },
  { title: '演示模式', path: '/present', key: 'present', nav: '' },
  { title: '问题看板', path: '/board', key: 'board', nav: 'board' },
  { title: '问题详情', path: '/issues/:id', key: 'issue', nav: 'board' },
  { title: '验收对比', path: '/compare', key: 'compare', nav: 'board' },
  { title: '流程与回放', path: '/flows', key: 'flows', nav: 'flows' },
  { title: '交给 AI', path: '/handoff', key: 'handoff', nav: 'workbench' },
  { title: '导出与评审包', path: '/delivery', key: 'delivery', nav: 'delivery' },
  { title: '设置与诊断', path: '/settings', key: 'settings', nav: 'settings' },
];

function initializeTheme(host, onThemeChange) {
  let mode = 'system';
  let userChanged = false;
  try { const stored = localStorage.getItem('stonemark-theme'); if (['system', 'light', 'dark'].includes(stored)) mode = stored; } catch { /* 本机存储不可用时使用系统主题。 */ }
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const apply = () => {
    const actual = mode === 'system' && media?.matches ? 'dark' : mode === 'system' ? 'light' : mode;
    host.dataset.theme = actual;
    host.dataset.themePreference = mode;
    host.style.colorScheme = actual;
    document.documentElement.dataset.theme = actual;
    document.documentElement.style.colorScheme = actual;
    onThemeChange?.(actual);
  };
  media?.addEventListener?.('change', apply); if (media?.addListener) media.addListener(apply); apply();
  const themeRequest = window.stonemarkDesktop?.getThemePreference?.();
  void (themeRequest || Promise.resolve(null)).then((stored) => {
    if (!['system', 'light', 'dark'].includes(stored) || userChanged) return;
    mode = stored; try { localStorage.setItem('stonemark-theme', mode); } catch { /* IPC 偏好仍是持久来源。 */ } apply();
  }).catch(() => undefined);
  window.stonemarkTheme = { set(value) { if (!['system', 'light', 'dark'].includes(value)) return; userChanged = true; mode = value; try { localStorage.setItem('stonemark-theme', value); } catch { /* IPC 偏好仍是持久来源。 */ } apply(); try { const params = new URLSearchParams(location.search || ''); if (params.has('theme')) { params.set('theme', host.dataset.theme); const nextSearch = params.toString(); history.replaceState(history.state, '', `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}${location.hash}`); } } catch { /* ignore */ } const pending = window.stonemarkDesktop?.setThemePreference?.(value); pending?.catch?.(() => undefined); } };
}

function installNarrowWorkbench(routeCtx) {
  const view = document.querySelector('.c-workbench-view');
  if (!view || view.dataset.qualityReady === 'true') return;
  view.dataset.qualityReady = 'true';
  const right = view.querySelector('.c-wb-right');
  if (!right) return;
  const tab = document.createElement('button');
  tab.type = 'button'; tab.className = 'c-problem-tab'; tab.textContent = '问题';
  tab.setAttribute('aria-expanded', 'false'); tab.setAttribute('aria-controls', right.id || 'c-workbench-problems');
  if (!right.id) right.id = 'c-workbench-problems';
  const update = () => {
    const narrow = window.innerWidth <= 1280;
    view.classList.toggle('narrow-problems', narrow);
    tab.hidden = !narrow;
    if (!narrow) { right.dataset.open = 'false'; tab.setAttribute('aria-expanded', 'false'); }
  };
  tab.addEventListener('click', () => { const open = right.dataset.open !== 'true'; right.dataset.open = String(open); tab.setAttribute('aria-expanded', String(open)); });
  view.append(tab); const observer = new ResizeObserver(update); observer.observe(document.documentElement); update();
  routeCtx?.cleanup?.(() => { observer.disconnect(); tab.remove(); });
}

function mountShell() {
  if (location.hash === '#legacy') {
    document.getElementById('stonemark-boot-splash')?.remove();
    return;
  }
  const isMac = window.stonemarkDesktop?.platform === 'darwin';
  const modKey = isMac ? '⌘' : 'Ctrl+';
  const host = document.createElement('div');
  host.className = 'c-ui';
  host.innerHTML = `<div class="c-app">
    <aside class="c-sidebar" aria-label="主侧栏">
      <div class="c-sidebar-head">
        <span data-brand-slot></span>
        <button class="c-sidebar-toggle" data-sidebar-toggle type="button" aria-expanded="true" aria-label="收起侧边栏" title="收起侧边栏"><svg class="c-sidebar-toggle-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.8"/><path d="M6 2.5v11"/></svg></button>
      </div>
      <div class="c-sidebar-search">
        <button class="c-cmdk-btn c-sidebar-search-btn" data-search type="button" aria-label="全局搜索" title="快捷键 ${modKey}K 可全局搜索页面与问题"><svg class="c-cmdk-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.7"/><path d="m10.8 10.8 2.8 2.8"/></svg><span class="c-sidebar-search-label">搜索</span><kbd>${modKey}K</kbd></button>
      </div>
      <nav class="c-mainnav c-sidebar-nav" aria-label="主导航"></nav>
      <div class="c-sidebar-foot">
        <nav class="c-mainnav c-sidebar-nav c-sidebar-nav-secondary" aria-label="辅助导航"></nav>
        <div class="c-sidebar-utils"><button class="c-topbar-icon-btn" data-share type="button" aria-label="分享" title="分享"><svg class="c-topbar-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.3v7.2"/><path d="M5.3 5 8 2.3 10.7 5"/><path d="M3 9v3.2A1.8 1.8 0 0 0 4.8 14h6.4a1.8 1.8 0 0 0 1.8-1.8V9"/></svg></button><button class="c-topbar-account-slot" data-user type="button" aria-label="账户设置（当前版本预留，暂未开放用户管理）" aria-disabled="true" title="账号入口（当前版本暂未开放用户管理，预留）"><svg class="c-topbar-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="5.5" r="2.6"/><path d="M3.2 13.4c.55-2.3 2.4-3.7 4.8-3.7s4.25 1.4 4.8 3.7"/></svg></button><button class="c-iconbtn c-sidebar-more-btn" data-more type="button" aria-label="更多" aria-haspopup="menu" aria-expanded="false" title="更多操作">⋯</button></div>
      </div>
    </aside>
    <main class="c-content"><div id="c-view-host"></div></main>
    <dialog class="c-keys" id="stonemark-keys"><h2>键盘快捷键</h2><p>${modKey}K　搜索页面与问题</p><p>g w / b / f / p / s　切换页面</p><p>${modKey}滚轮 / + / - / 0　缩放或复位画布</p><p>${modKey}S　保存当前标注</p><p>${modKey}Shift+K　快捷取证</p><p>Esc　关闭浮层或返回</p><button class="c-btn" data-close-keys>关闭</button></dialog>
  </div>`;
  host.querySelector('[data-brand-slot]')?.replaceWith(brandLogo());
  document.body.append(host);
  document.body.classList.add('c-product-mode');
  const hasWindowShownHook = typeof window.stonemarkDesktop?.onWindowShown === 'function';
  const bootSplash = createBootSplashController({
    host,
    minHoldMs: location.hash.startsWith('#/share/viewer') ? 650 : undefined,
    waitForWindowShow: hasWindowShownHook,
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
  initializeTheme(host, (actual) => bootSplash.syncTheme(actual));
  const appRoot = host.querySelector('.c-app');
  const sidebar = host.querySelector('.c-sidebar');
  const primaryNav = host.querySelector('.c-sidebar-nav:not(.c-sidebar-nav-secondary)');
  const secondaryNav = host.querySelector('.c-sidebar-nav-secondary');
  const viewHost = host.querySelector('#c-view-host');
  const primaryNavKeys = ['projects', 'workbench', 'board', 'flows', 'delivery'];
  const navLabels = { projects: '项目', workbench: '工作台', board: '问题看板', flows: '流程', delivery: '交付', settings: '设置' };
  const navIcons = {
    projects: '<svg class="c-nav-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.5a1.3 1.3 0 0 1 1.3-1.3h2.9l1.3 1.4h4.8a1.3 1.3 0 0 1 1.3 1.3v5.6a1.3 1.3 0 0 1-1.3 1.3H3.5a1.3 1.3 0 0 1-1.3-1.3V4.5Z"/></svg>',
    workbench: '<svg class="c-nav-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6h12M6.2 6v7.5"/></svg>',
    board: '<svg class="c-nav-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="3.2" height="10.5" rx="0.9"/><rect x="6.4" y="2.5" width="3.2" height="7.2" rx="0.9"/><rect x="10.8" y="2.5" width="3.2" height="9" rx="0.9"/></svg>',
    flows: '<svg class="c-nav-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4" cy="4" r="1.7"/><circle cx="12" cy="8" r="1.7"/><circle cx="4" cy="12" r="1.7"/><path d="M5.7 4.6 10.3 7.2M5.7 11.4 10.3 8.8"/></svg>',
    delivery: '<svg class="c-nav-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 13.4 5v6L8 13.8 2.6 11V5L8 2.2Z"/><path d="M2.6 5 8 7.8 13.4 5M8 7.8v6"/></svg>',
    settings: '<svg class="c-nav-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="5.5" cy="4.5" r="1.4" fill="var(--surface)"/><circle cx="10.5" cy="8" r="1.4" fill="var(--surface)"/><circle cx="6.8" cy="11.5" r="1.4" fill="var(--surface)"/></svg>',
  };
  for (const page of pageRoutes) {
    if (!sections.has(page.key)) {
      const section = document.createElement('section');
      section.className = 'c-view';
      section.id = `view-${page.key}`;
      section.hidden = true;
      viewHost.append(section);
      sections.set(page.key, section);
    }
    if (primaryNavKeys.includes(page.key) || page.key === 'settings') {
      const link = document.createElement('a');
      link.href = `#${page.path}`;
      link.dataset.route = page.nav;
      link.dataset.nav = page.nav;
      link.title = navLabels[page.nav];
      link.innerHTML = `${navIcons[page.nav] || ''}<span class="c-nav-label">${navLabels[page.nav]}</span>`;
      if (page.key === 'settings') secondaryNav?.append(link);
      else primaryNav?.append(link);
    }
  }
  const sidebarCtrl = createSidebarController({
    host,
    appRoot,
    sidebar,
    toggleBtn: host.querySelector('[data-sidebar-toggle]'),
    moreBtn: host.querySelector('[data-more]'),
    onNavigate: navigate,
    onOpenKeyboardHelp: openKeyboardHelp,
  });
  let userChangedLocale = false;
  const initialLocale = readInitialLocale();
  setLocale(initialLocale, { persist: false, syncIpc: false });
  applyDocumentLocale(initialLocale);
  const autoTranslator = installDomAutoTranslator(host);
  onLocaleChange(() => {
    sidebarCtrl.refreshLabels?.();
  });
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
    ['[data-share]', async () => {
      const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
      const workspaceId = snapshot.workspaceId || window.stonemarkFlowContext?.()?.workspaceId || null;
      const owner = Symbol('share-modal');
      let mask = null;
      const close = () => {
        mask?.remove();
        mask = null;
        void window.stonemarkReviewCanvas?.restore?.(owner);
      };
      let previewDataUrl = null;
      try { previewDataUrl = await window.stonemarkDesktop?.capturePreviewDataUrl?.(); } catch { previewDataUrl = null; }
      await window.stonemarkReviewCanvas?.suspend?.(owner);
      const ttlSelect = h('select', { class: 'c-input', 'aria-label': '有效期' }, [
        h('option', { value: '1', text: '1 天' }),
        h('option', { value: '7', text: '7 天（默认）', selected: true }),
        h('option', { value: '30', text: '30 天' }),
      ]);
      const listHost = h('div', { class: 'c-share-session-list' });
      const loadSessions = async () => {
        listHost.replaceChildren(h('p', { class: 'c-muted', text: '正在加载本机分享会话…' }));
        let items = [];
        try { items = await window.stonemarkDesktop?.listShareSessions?.(workspaceId) || []; } catch { items = []; }
        listHost.replaceChildren();
        if (!items.length) {
          listHost.append(h('p', { class: 'c-muted', text: '还没有已创建的本机只读会话。' }));
          return;
        }
        for (const item of items.slice(0, 6)) {
          const expired = Number(item.expiresAt) <= Date.now();
          const stateLabel = item.revoked ? '已撤销' : expired ? '已过期' : '有效';
          const stateTone = item.revoked || expired ? 'draft' : 'done';
          listHost.append(h('div', { class: 'c-share-session-row' }, [
            h('div', { class: 'c-grow' }, [
              h('strong', { text: item.title || '项目只读摘要' }),
              h('small', { class: 'c-muted', text: `${item.issueCount || 0} 条问题 · 有效期至 ${new Date(item.expiresAt).toLocaleDateString('zh-CN')}` }),
            ]),
            status(stateLabel, stateTone),
            !item.revoked && !expired ? button('打开', { size: 'sm', onClick: () => {
              if (window.stonemarkDesktop?.openShareWindow) void window.stonemarkDesktop.openShareWindow(item.token);
              else navigate(`/share/viewer?token=${encodeURIComponent(item.token)}`);
              close();
            } }) : null,
            !item.revoked && !expired ? button('撤销', { size: 'sm', onClick: async () => {
              try {
                await window.stonemarkDesktop?.revokeShareSession?.(item.token);
                toast('已撤销该只读会话。');
                await loadSessions();
              } catch { toast('撤销失败，请重试。', { tone: 'error' }); }
            } }) : null,
          ]));
        }
      };
      const createBtn = button('创建并在独立窗口打开', { tone: 'primary', onClick: async () => {
        createBtn.disabled = true;
        try {
          let issues = [];
          if (workspaceId && typeof window.stonemarkDesktop?.listPublishedReviews === 'function') {
            try { issues = (await window.stonemarkDesktop.listPublishedReviews(workspaceId, { offset: 0 }))?.items || []; } catch { issues = []; }
          }
          const title = snapshot.project?.name || snapshot.index?.project?.name || '项目只读摘要';
          const ttlDays = Number(ttlSelect.value) || 7;
          let token = null;
          if (window.stonemarkDesktop?.createShareSession) {
            const created = await window.stonemarkDesktop.createShareSession({ workspaceId, title, issues, previewDataUrl, ttlDays });
            token = created?.token;
          } else {
            token = createLocalShareSession({ title, issues, previewDataUrl }, ttlDays);
          }
          if (!token) throw new Error('未能生成会话令牌');
          if (window.stonemarkDesktop?.openShareWindow) {
            await window.stonemarkDesktop.openShareWindow(token);
            toast('已在独立窗口打开只读评审。');
            close();
          } else {
            close();
            navigate(`/share/viewer?token=${encodeURIComponent(token)}`);
          }
        } catch {
          createBtn.disabled = false;
          toast('创建只读评审会话失败，请稍后重试。', { tone: 'error' });
        }
      } });
      mask = modal('本机只读评审分享', [
        h('p', { class: 'c-muted', text: '在独立只读窗口中展示当前页面摘要与已发布问题，不会影响当前工作台。仅本机有效，可随时撤销。' }),
        h('div', { class: 'c-share-form-row' }, [
          h('label', { text: '会话有效期' }),
          ttlSelect,
        ]),
        h('div', { class: 'c-actions', style: { justifyContent: 'flex-end' } }, [button('关闭', { onClick: close }), createBtn]),
        h('h3', { text: '已创建的本机只读会话', style: { marginTop: '14px', fontSize: '12px' } }),
        listHost,
      ], { onClose: close });
      host.append(mask);
      void loadSessions();
    }],
    ['[data-user]', () => toast('当前版本暂未开放用户管理，此处为账号入口预留')],
    ['[data-close-keys]', closeKeyboardHelp],
  ]) host.querySelector(selector)?.addEventListener('click', action);
  installShortcuts();
  window.stonemarkDesktop?.onWorkbenchShortcut?.((action) => {
    if (action === 'palette') openPalette();
    if (action === 'exit-present' && location.hash.startsWith('#/present')) navigate('/workbench');
  });
  window.stonemarkDesktop?.onProductPreviewSignal?.((signal) => {
    if (signal?.type === 'network-blocked') window.stonemarkReviewMessage?.(`原型请求被拦截：${signal.origin}。可在设置中检查允许的网络来源。`);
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
  startRouter();
  if (typeof window.stonemarkDesktop?.context !== 'function') {
    bootSplash.markReady('准备就绪');
  }
  const bridge = window.stonemarkViewBridge;
  let issueSourceWorkspace = null;
  let issueSourceRequest = 0;
  const refreshPaletteIssues = () => {
    const workspaceId = issueSourceWorkspace;
    const request = ++issueSourceRequest;
    if (!workspaceId) return setSources({ issues: [] });
    void findIssueSources(workspaceId).then((issues) => {
      if (request === issueSourceRequest && issueSourceWorkspace === workspaceId) setSources({ issues });
    }).catch(() => {});
  };
  window.addEventListener('stonemark:issues-updated', refreshPaletteIssues);
  bridge?.subscribe((snapshot) => {
    const projects = snapshot.index?.project ? [{ name: snapshot.index.project.name, path: snapshot.directory, active: true }] : [];
    setSources({ projects });
    const projectButton = host.querySelector('[data-project]');
    if (projectButton) projectButton.textContent = snapshot.index?.project?.name || '选择项目';
    const workspaceId = snapshot.context?.kind === 'workspace' ? snapshot.workspaceId || null : null;
    if (workspaceId !== issueSourceWorkspace) {
      issueSourceWorkspace = workspaceId;
      const request = ++issueSourceRequest;
      if (!workspaceId) setSources({ issues: [] });
      else void findIssueSources(workspaceId).then((issues) => {
        if (request === issueSourceRequest && issueSourceWorkspace === workspaceId) setSources({ issues });
      }).catch(() => { if (request === issueSourceRequest) setSources({ issues: [] }); });
    }
  });
}

function routePage(page, ctx) {
  document.body.classList.toggle('c-standalone-viewer', page.key === 'share');
  const uiRoot = document.querySelector('.c-ui');
  uiRoot?.classList.toggle('c-canvas-route', ['workbench', 'annotate', 'record', 'present'].includes(page.key));
  uiRoot?.querySelector('.c-content')?.scrollTo?.(0, 0);
  const section = sections.get(page.key);
  section.replaceChildren();
  if (!['workbench', 'record', 'present'].includes(page.key)) void window.stonemarkViewBridge?.bindCanvas(null);
  if (page.key === 'workbench') { void window.stonemarkDesktop?.setProductSurface?.('workbench'); const result = mountWorkbench(section, page.params, ctx); installNarrowWorkbench(ctx); return result; }
  if (page.key === 'annotate') return mountAnnotate(section, page.query, ctx);
  if (page.key === 'present') return mountPresent(section, page.params, ctx);
  if (page.key === 'record') return mountRecording(section, page.params, ctx);
  void window.stonemarkDesktop?.setProductSurface?.('other');
  if (page.key === 'states') return mountStates(section);
  if (page.key === 'board') return mountBoard(section, {}, ctx);
  if (page.key === 'issue') return mountIssue(section, { id: page.params?.id }, ctx);
  if (page.key === 'compare') return mountCompare(section, ctx.search, ctx);
  if (page.key === 'projects') return mountProjectsList(section, page.params, ctx);
  if (page.key === 'manage') return mountProjectsManage(section, page.params, ctx);
  if (page.key === 'trash') return mountProjectsTrash(section, page.params, ctx);
  if (page.key === 'templates') return mountProjectsTemplates(section, page.params, ctx);
  if (page.key === 'flows') return mountFlows(section, page.params, ctx);
  if (page.key === 'handoff') return mountHandoff(section, { ...page.params, batchId: ctx.search?.get('batchId') || ctx.search?.get('batch') }, ctx);
  if (page.key === 'delivery') return mountExport(section, { ...page.params, tab: ctx.search?.get('tab') || ctx.search?.get('view') }, ctx);
  if (page.key === 'share') return mountViewer(section, { ...page.params, token: ctx.search?.get('token') }, ctx);
  if (page.key === 'settings') return mountSettings(section, page.params, ctx);
  const title = document.createElement('h1');
  title.textContent = page.title;
  section.append(title);
  if (page.key === 'home') return renderHome(section);
  if (page.key === 'import') return renderImport(section);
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

function renderHome(section) {
  section.replaceChildren();
  const host = h('div', { class: 'c-home-page' });
  const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
  const projectName = snapshot.index?.project?.name || '还没有打开项目';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  host.append(pageHead('WORKSPACE / 首页', `${greeting}，继续你的评审`, projectName === '还没有打开项目' ? '打开一个本地 HTML 原型目录，开始你的第一次评审。' : `${projectName} · 继续最近一次评审，或查看待验收问题。`, [h('button', { class: 'c-btn c-primary', text: '打开项目', onclick: () => navigate('/import') }), h('button', { class: 'c-btn', text: '分享链接', onclick: () => document.querySelector('[data-share]')?.click() })]));
  const body = h('div', { class: 'c-content c-home-content' });
  const resumePage = snapshot.preview ? pageLabel(snapshot.preview.pageName || snapshot.preview.pagePath, snapshot.index) : '';
  const resume = h('section', { class: 'c-card c-resume-card' }, [h('div', { class: 'c-kicker', text: '继续上次的评审' }), h('div', { class: 'c-resume-row' }, [h('div', { class: 'c-project-mark', text: projectName.slice(0, 1) }), h('div', { class: 'c-grow' }, [h('h2', { text: projectName }), h('p', { class: 'c-muted', text: resumePage ? `当前页面：${resumePage}` : '打开项目后会在这里保留页面和问题进度。' }), h('div', { class: 'c-status-row' }, [h('span', { class: 'c-status c-draft', text: '待提交' }), h('span', { class: 'c-status c-ai', text: 'AI 处理中' }), h('span', { class: 'c-status c-review', text: '待验收' })])]), h('button', { class: 'c-btn c-primary', text: '继续评审', disabled: !snapshot.workspaceId, onclick: () => navigate('/workbench') })])]);
  const actions = !snapshot.workspaceId ? h('div', { class: 'c-home-action-grid' }, [h('section', { class: 'c-card c-home-action-card' }, [h('h2', { text: '打开项目' }), h('p', { class: 'c-muted', text: '选择本机 HTML 原型目录，扫描页面并登记入口。' }), h('button', { class: 'c-btn c-sm', text: '选择文件夹…', onclick: () => navigate('/import') })]), h('section', { class: 'c-card c-home-action-card' }, [h('h2', { text: '从分享链接打开' }), h('p', { class: 'c-muted', text: '粘贴同事发来的评审链接，直接进入问题看板。' }), h('button', { class: 'c-btn c-sm', text: '粘贴链接…', onclick: () => document.querySelector('[data-share]')?.click() })])]) : null;
  const columns = h('div', { class: 'c-home-columns' });
  const left = h('div', { class: 'c-home-main-column' });
  const right = h('div', { class: 'c-home-side-column' });
  const recent = h('section', { class: 'c-home-section' }, [h('div', { class: 'c-section-title' }, [h('h2', { text: '最近项目' }), h('button', { class: 'c-btn c-ghost c-sm', text: '查看全部', onclick: () => navigate('/projects') })])]);
  const recentList = h('div', { class: 'c-card c-home-table-wrap' }); recent.append(recentList);
  const overview = h('section', { class: 'c-home-section' }, [h('div', { class: 'c-section-title' }, h('h2', { text: '当前项目概览' })), h('div', { class: 'c-stat-grid c-stat-grid-three' }, [['0', '待处理', '草稿与退回问题'], ['0', '已通过', '已完成人工验收'], ['—', '平均处理', '从提出到验收通过']].map(([value, label, note]) => h('section', { class: 'c-card c-stat-card' }, [h('span', { class: 'c-kicker', text: label }), h('b', { text: value }), h('small', { text: note })]))) ]);
  const services = h('section', { class: 'c-home-section' }, [h('div', { class: 'c-section-title' }, h('h2', { text: '本机服务' })), h('section', { class: 'c-card c-home-card' }, [h('div', { class: 'c-service-state' }, [h('span', { class: 'c-status c-draft', text: '检查中' }), h('span', { class: 'c-muted', text: '本机服务' })]), h('p', { class: 'c-muted c-service-description', text: '正在检查本机预览与工作区能力。' }), h('button', { class: 'c-btn c-sm', text: '查看诊断', onclick: () => navigate('/settings?tab=diagnostics') })])]);
  const activityHost = h('div', {}, emptyCard('最近还没有动态', '打开项目后会记录页面、问题与验收进度。', '打开工作台', () => navigate('/workbench')));
  const activity = h('section', { class: 'c-home-section' }, [h('div', { class: 'c-section-title' }, h('h2', { text: '最近动态' })), activityHost]);
  const todo = h('section', { class: 'c-home-section' }, [h('div', { class: 'c-section-title' }, [h('h2', { text: '等你验收' }), h('span', { class: 'c-count', text: '0' })]), h('section', { class: 'c-card c-home-card' }, [h('p', { class: 'c-muted c-todo-description', text: '暂无待验收问题。' }), h('button', { class: 'c-btn c-primary c-sm', text: '打开问题看板', onclick: () => navigate('/board') })])]);
  left.append(recent, overview); right.append(services, todo, activity); columns.append(left, right); body.append(resume, ...(actions ? [actions] : []), columns); host.append(body); section.append(host);
  void (async () => {
    let projects = [];
    try { projects = await window.stonemarkDesktop?.listProjects?.() || []; } catch { projects = []; }
    if (!projects.length) { recentList.append(emptyCard('还没有最近项目', '打开一个本地目录后，它会出现在这里。', '打开项目', () => navigate('/import'))); return; }
    for (const project of projects.slice(0, 5)) {
      const row = h('div', { class: 'c-home-project-row', dataset: { workspaceId: project.workspaceId } }, [h('span', { class: 'c-project-dot' }), h('div', { class: 'c-grow' }, [h('strong', { text: project.name || '未命名项目' }), h('small', { text: project.lastOpenedAt ? `${new Date(project.lastOpenedAt).toLocaleDateString('zh-CN')} 打开` : '尚未打开' })]), h('span', { class: 'c-muted c-project-pending', text: '待处理 —' }), h('button', { class: 'c-btn c-sm', type: 'button', text: '打开', onclick: async () => { try { const opened = await window.stonemarkDesktop.openRegistered(project.workspaceId); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); navigate('/workbench'); } catch { recentList.replaceChildren(emptyCard('项目暂时无法打开', '检查目录是否仍可访问，然后重试。', '重新打开', () => navigate('/projects'))); } } })]);
      recentList.append(row);
    }
  })();
  void (async () => {
    try {
      const service = await window.stonemarkDesktop?.getServiceStatus?.();
      const state = services.querySelector('.c-service-state .c-status');
      const ready = Boolean(service?.ready);
      state.textContent = ready ? '已就绪' : '未就绪'; state.className = `c-status ${ready ? 'c-done' : 'c-draft'}`;
      services.querySelector('.c-service-description').textContent = ready ? `预览与工作区能力可用 · ${service.platform || '本机平台'}` : '预览诊断暂不可用，可到设置中重试。';
    } catch { const state = services.querySelector('.c-service-state .c-status'); state.textContent = '不可用'; state.className = 'c-status c-draft'; services.querySelector('.c-service-description').textContent = '预览诊断暂不可用，可到设置中重试。'; }
    try {
      const current = window.stonemarkViewBridge?.snapshot?.() || {};
      if (current.context?.kind !== 'workspace' || !current.workspaceId || !window.stonemarkDesktop?.listFeedbackIssues) return;
      const result = await window.stonemarkDesktop.listFeedbackIssues(null, 0);
      const items = result?.items || [];
      const stats = overview.querySelectorAll('.c-stat-grid b');
      const notes = overview.querySelectorAll('.c-stat-grid small');
      const openCount = items.filter((item) => ['draft', 'returned', 'needsRelocation', 'continuable'].includes(item.status)).length;
      const passedItems = items.filter((item) => item.status === 'passed');
      const ready = items.filter((item) => item.status === 'readyForReview');
      if (stats[0]) stats[0].textContent = String(openCount);
      if (notes[0]) notes[0].textContent = `共 ${items.length} 条记录`;
      if (stats[1]) stats[1].textContent = String(passedItems.length);
      if (notes[1]) notes[1].textContent = `待验收 ${ready.length} 条`;
      if (stats[2]) {
        const durations = passedItems.map((item) => (new Date(item.updatedAt).getTime() - new Date(item.draft?.createdAt || item.updatedAt).getTime()) / 60000).filter((ms) => Number.isFinite(ms) && ms >= 0);
        if (!durations.length) stats[2].textContent = '—';
        else {
          const avg = durations.reduce((sum, v) => sum + v, 0) / durations.length;
          stats[2].textContent = avg < 1 ? '< 1 分钟' : `${Math.round(avg)} 分钟`;
        }
      }
      const firstReadyTitle = String(ready[0]?.title || ready[0]?.draft?.fields?.expected || '待验收问题').replace(/^待验收[：: ]*/u, '');
      todo.querySelector('.c-todo-description').textContent = ready.length ? `待验收：${firstReadyTitle}` : '暂无待验收问题。';
      todo.querySelector('.c-count').textContent = String(ready.length);
      const pending = items.filter((item) => ['draft', 'returned', 'needsRelocation', 'continuable', 'unclaimed', 'processing', 'waitingRevision'].includes(item.status)).length;
      recentList.querySelectorAll('[data-workspace-id]').forEach((row) => { if (row.dataset.workspaceId === current.workspaceId) row.querySelector('.c-project-pending').textContent = `待处理 ${pending}`; });
      if (items.length) {
        const recentIssues = [...items].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 4);
        const listCard = h('section', { class: 'c-card c-home-table-wrap' });
        for (const issue of recentIssues) {
          listCard.append(h('div', { class: 'c-home-project-row' }, [
            h('span', { class: 'c-project-dot' }),
            h('div', { class: 'c-grow' }, [
              h('strong', { text: issue.draft?.fields?.expected || '未命名问题' }),
              h('small', { text: issue.updatedAt ? new Date(issue.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '最近更新' }),
            ]),
            h('button', { class: 'c-btn c-sm', type: 'button', text: '查看', onclick: () => navigate(`/issues/${encodeURIComponent(issue.reviewId)}${issue.batchId ? `?batch=${encodeURIComponent(issue.batchId)}` : ''}`) }),
          ]));
        }
        activityHost.replaceChildren(listCard);
      }
    } catch { /* 首页保留空态。 */ }
  })();
}

function renderImport(section) {
  section.replaceChildren();
  const host = h('div', { class: 'c-import-page' });
  host.append(pageHead('START / 导入项目', '把这里登记成一个可评审的项目', '扫描本地目录，确认页面归属、默认入口和测试场景后开始评审。'));
  const body = h('div', { class: 'c-content c-import-content' });
  const status = h('p', { class: 'c-muted c-import-status', text: '选择目录后开始扫描。' });
  const pathBar = h('div', { class: 'c-import-path' }, [h('span', { text: '目录' }), h('code', { text: '尚未选择目录' }), h('button', { class: 'c-btn c-ghost c-sm', text: '更换…', onclick: () => void inspect() })]);
  const scan = h('section', { class: 'c-card c-import-scan' }, [h('div', { class: 'c-section-title' }, [h('h2', { text: '扫描结果' }), h('span', { class: 'c-count', text: '未扫描' })]), status, h('div', { class: 'c-import-results' }, emptyCard('尚未扫描项目', '选择一个包含 HTML 页面或石标项目清单的目录。', '选择目录', () => void inspect()))]);
  const settings = h('aside', { class: 'c-card c-import-settings' }, [h('h2', { text: '导入设置' }), h('p', { class: 'c-muted', text: '选择目录后可调整项目名称、入口、视口和场景。' })]);
  const template = h('section', { class: 'c-card c-import-template' }, [h('h2', { text: '从模板开始' }), h('p', { class: 'c-muted', text: '没有现成目录？生成一份带约定和示例页的骨架。' }), h('div', { class: 'c-actions' }, ['空白项目', '商品运营示例', '后台管理示例'].map((label) => h('button', { class: 'c-btn c-sm', text: label, onclick: () => navigate('/projects/templates') })))]);
  const footer = h('div', { class: 'c-actions c-import-footer' }, [h('button', { class: 'c-btn', text: '取消', onclick: () => navigate('/') }), h('button', { class: 'c-btn c-primary', text: '开始导入', disabled: true })]);
  body.append(pathBar, h('div', { class: 'c-import-grid' }, [scan, settings]), template, footer); host.append(body); section.append(host);
  async function inspect() {
    const scanCount = scan.querySelector('.c-count');
    status.textContent = '正在扫描目录…';
    if (scanCount) scanCount.textContent = '扫描中';
    try {
      const inspected = await window.stonemarkDesktop?.chooseInspect?.();
      if (!inspected) { status.textContent = '已取消选择。'; if (scanCount) scanCount.textContent = '未扫描'; return; }
      pathBar.querySelector('code').textContent = inspected.directory || inspected.name || '已选择目录';
      status.textContent = '目录扫描完成，请确认页面归属与默认设置。';
      const result = scan.querySelector('.c-import-results'); result.replaceChildren();
      const start = footer.querySelector('.c-primary'); start.disabled = false;
      const index = inspected.index || {};
      const pages = index.pages || inspected.pages || [];
      if (scanCount) scanCount.textContent = `${pages.length} 页`;
      const modules = index.project?.modules || [];
      const scenarios = index.scenarios || index.project?.scenarios || inspected.scenarios || [];
      const pageSelect = pages.map((page) => h('option', { value: page.pageId || page.path, text: pageLabel(page, index) }));
      const entry = h('select', { class: 'c-input', 'aria-label': '默认入口' }, pageSelect); entry.value = index.project?.entryPageId || inspected.suggestedEntryPath || pages[0]?.pageId || pages[0]?.path || '';
      const name = h('input', { class: 'c-input', value: index.project?.name || inspected.name || '新项目', 'aria-label': '项目名称' });
      const viewport = h('select', { class: 'c-input', 'aria-label': '默认视口' }, [['responsive', '自适应 · 随画布'], ['desktop', '桌面 · 1440 × 900'], ['mobile', '手机 · 390 × 844']].map(([value, label]) => h('option', { value, text: label })));
      const scenario = h('select', { class: 'c-input', 'aria-label': '默认场景' }, [h('option', { value: '', text: '继承项目默认' }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios) }))]);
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
      settings.replaceChildren(h('h2', { text: '导入设置' }), h('label', { text: '项目名称' }), name, h('label', { text: '默认入口' }), entry, h('label', { text: '默认视口' }), viewport, h('label', { text: '默认场景' }), scenario, h('p', { class: 'c-muted', text: '共享资源由项目清单 resourceRoots 管理；外部网络请求默认拦截，可在「设置 → 常规」按来源放行。' }));
      if (inspected.kind === 'project') {
        result.append(h('div', { class: 'c-import-summary' }, [h('strong', { text: `已识别项目清单：${index.project?.name || inspected.name || '未命名项目'}` }), h('span', { text: `${modules.length} 模块 · ${pages.length} 页` })]));
        const moduleList = h('div', { class: 'c-import-module-list' }); for (const module of modules) { const listed = pages.filter((page) => page.moduleId === module.id); moduleList.append(h('div', { class: 'c-import-module-row' }, [h('b', { text: moduleLabel(module) }), h('span', { text: `${listed.length} 个页面` }), h('span', { class: 'c-status c-done', text: '已识别' })])); } result.append(moduleList);
        const pending = pages.filter((page) => !['present', 'registered'].includes(page.status)); result.append(h('h3', { text: '待登记' }), h('div', { class: 'c-chip-row' }, pending.length ? pending.map((page) => h('span', { class: 'c-chip c-clay', text: pageLabel(page, index) })) : [h('span', { class: 'c-muted', text: '没有待登记页面。' })]), h('h3', { text: '测试场景' }), h('div', { class: 'c-chip-row' }, scenarios.length ? scenarios.map((item) => h('span', { class: 'c-chip', text: scenarioLabel(item, scenarios) })) : [h('span', { class: 'c-muted', text: '暂无测试场景。' })]));
        start.textContent = '打开项目'; start.onclick = async () => { try { const opened = await window.stonemarkDesktop.openProject(inspected.selectionToken); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); await applyImportDefaults(opened); navigate('/workbench'); } catch { status.textContent = '项目打开失败，请重试。'; } }; return;
      }
      const moduleList = h('div', { class: 'c-import-page-list' }); for (const page of pages) moduleList.append(h('div', { class: 'c-import-page-row' }, [h('span', { text: pageLabel(page, index) }), h('select', { class: 'c-input c-module-select', 'aria-label': `模块归属：${pageLabel(page, index)}` }, [h('option', { value: page.suggestedModuleDirectory || '.', text: moduleLabel(page.suggestedModuleDirectory || '.') })]), h('span', { class: 'c-status c-clay', text: '待登记' })]));
      result.append(h('div', { class: 'c-import-summary' }, [h('strong', { text: `发现 ${pages.length} 个页面` }), h('span', { text: `${new Set(pages.map((page) => page.suggestedModuleDirectory || '.')).size} 个模块` })]), h('h3', { text: '模块状态' }), moduleList, h('h3', { text: '待登记' }), h('div', { class: 'c-chip-row' }, pages.map((page) => h('span', { class: 'c-chip c-clay', text: pageLabel(page, index) }))));
      start.onclick = async () => { start.disabled = true; try { const pageInputs = [...moduleList.querySelectorAll('.c-module-select')]; const initializedPages = pages.map((page, index) => ({ path: page.path, moduleDirectory: pageInputs[index]?.value || page.suggestedModuleDirectory || '.' })); const opened = await window.stonemarkDesktop.initializeProject(inspected.selectionToken, { name: name.value.trim() || inspected.name || '新项目', entryPath: entry.value, pages: initializedPages }); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); await applyImportDefaults(opened); navigate('/workbench'); } catch { status.textContent = '导入失败，请检查目录后重试。'; start.disabled = false; } };
    } catch { status.textContent = '目录扫描失败，请重试。'; if (scanCount) scanCount.textContent = '扫描失败'; }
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

