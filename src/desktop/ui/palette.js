import { navigate } from './router.js';
import { onLocaleChange, translateText } from './i18n.js';
import { toast } from './components.js';
import { iconEl } from './icons.js';
import { formatProjectDisplayName, moduleLabel, pageLabel, scenarioValue } from './labels.js';

const viewItems = [
  ['首页', '/', '全局项目与评审进度概览', 'home'],
  ['我的项目', '/projects', '管理本地原型项目与归档', 'projects'],
  ['工作台', '/workbench', '在画布中浏览与评审原型', 'workbench'],
  ['问题看板', '/board', '跨项目追踪标注问题与验收状态', 'board'],
  ['验收对比', '/compare', '查看修改前后卷帘与像素差异对比', 'compare'],
  ['流程与回放', '/flows', '查看已录制的交互流程与回放记录', 'flows'],
  ['交给 AI', '/handoff', '将评审批次与上下文交接给编码助手', 'sparkles'],
  ['导出与评审包', '/delivery', '导出离线可运行原型或评审备份包', 'delivery'],
  ['项目管理', '/projects/manage', '管理页面目录、默认入口与外部域名白名单', 'settings'],
  ['导入项目', '/import', '选择本地 HTML 原型文件夹并导入工作区', 'folder'],
  ['回收站', '/projects/trash', '查看或恢复已移除的本地项目', 'trash'],
  ['设置', '/settings', '管理外观主题、语言、AI 接入与本机服务状态', 'settings'],
];

const FILTER_TABS = [
  { id: 'all', prefix: '', label: '全部' },
  { id: 'projects', prefix: '@', label: '项目' },
  { id: 'issues', prefix: '#', label: '问题' },
  { id: 'commands', prefix: '>', label: '快捷操作' },
];

const ISSUE_STATUS_LABELS = Object.freeze({
  draft: '待提交',
  returned: '已退回',
  needsRelocation: '待定位',
  continuable: '待继续',
  unclaimed: '待领取',
  processing: 'AI 处理中',
  waitingRevision: '待更新',
  readyForReview: '待验收',
  passed: '已通过',
});

let projectItems = [];
let issueItems = [];
let projectSelectHandler = null;
let onOpenRefreshHook = null;
let overlay;
let input;
let clearBtn;
let list;
let tabBar;
let activeCategory = 'all';
let activeIndex = 0;
let flatRenderedItems = [];
let trigger;
const paletteCanvasOwner = Symbol('command-palette');
let opening = false;

function isMacPlatform() {
  if (window.stonemarkDesktop?.platform) return window.stonemarkDesktop.platform === 'darwin';
  return /Mac|iPhone|iPad|iPod/i.test(navigator?.platform || navigator?.userAgent || '');
}

export function setProjectSelectHandler(handler) {
  projectSelectHandler = typeof handler === 'function' ? handler : null;
}

export function setPaletteOpenRefresh(handler) {
  onOpenRefreshHook = typeof handler === 'function' ? handler : null;
}

async function openProjectFromPalette(project) {
  const workspaceId = project?.workspaceId || project?.id || null;
  if (project?.active) {
    navigate('/workbench');
    return;
  }
  if (typeof project?.onSelect === 'function') {
    await project.onSelect(project);
    return;
  }
  if (projectSelectHandler && workspaceId) {
    await projectSelectHandler(project);
    return;
  }
  if (workspaceId && typeof window.stonemarkDesktop?.openRegistered === 'function') {
    try {
      const opened = await window.stonemarkDesktop.openRegistered(workspaceId);
      await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
      const name = formatProjectDisplayName(opened?.index?.project?.name || project?.name || '') || '项目';
      toast(`已切换到「${name}」`, { tone: 'success' });
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      navigate('/workbench');
      return;
    } catch {
      toast('切换项目失败，请检查项目目录是否可用。', { tone: 'error' });
      return;
    }
  }
  navigate('/projects');
}

function issuePillTone(status) {
  if (status === 'readyForReview') return 'review';
  if (status === 'passed') return 'done';
  if (['unclaimed', 'processing', 'waitingRevision'].includes(status)) return 'ai';
  return 'issue';
}

export function setSources(sources = {}) {
  if (Array.isArray(sources.projects)) {
    projectItems = sources.projects.map((project) => {
      const workspaceId = project.workspaceId || project.id || '';
      const rawName = project.name || project.projectName || '最近项目';
      const displayName = formatProjectDisplayName(rawName) || rawName;
      const dir = project.path || project.directory || '';
      return {
        id: `project:${workspaceId || dir || displayName}`,
        kind: 'project',
        icon: 'folder',
        workspaceId,
        title: displayName,
        sub: dir || '本地原型工作区',
        badge: project.active ? '当前项目' : '切换项目',
        badgeTone: project.active ? 'active' : 'neutral',
        path: workspaceId ? `/workbench?workspace=${encodeURIComponent(workspaceId)}` : '/projects',
        keywords: `项目 project ${rawName} ${displayName} ${dir} ${workspaceId}`,
        run: () => void openProjectFromPalette(project),
      };
    });
  }
  if (Array.isArray(sources.issues)) {
    issueItems = sources.issues.map((issue) => {
      const path = `/issues/${encodeURIComponent(issue.id)}${issue.batchId ? `?batch=${encodeURIComponent(issue.batchId)}` : ''}`;
      const projectLabel = issue.projectName ? formatProjectDisplayName(issue.projectName) : '';
      const statusLabel = ISSUE_STATUS_LABELS[issue.status] || issue.status || '';
      const subParts = [projectLabel, issue.pageName || '', statusLabel].filter(Boolean);
      return {
        id: `issue:${issue.workspaceId || ''}:${issue.id}`,
        kind: 'issue',
        icon: 'annotate',
        title: issue.title || '未命名问题',
        sub: subParts.join(' · ') || '评审问题记录',
        badge: statusLabel || '问题',
        badgeTone: issuePillTone(issue.status),
        path,
        keywords: `问题 issue # ${issue.id || ''} ${issue.status || ''} ${statusLabel} ${projectLabel}`,
        run: async () => {
          const activeWs = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
          if (issue.workspaceId && issue.workspaceId !== activeWs && typeof window.stonemarkDesktop?.openRegistered === 'function') {
            try {
              const opened = await window.stonemarkDesktop.openRegistered(issue.workspaceId);
              await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
            } catch {
              toast('切换问题所属项目失败，请检查项目目录是否可用。', { tone: 'error' });
              return;
            }
          }
          navigate(path);
        },
      };
    });
  }
  if (overlay && !overlay.hidden) {
    renderItems();
  }
}

function currentSnapshot() {
  return window.stonemarkViewBridge?.snapshot?.() || {};
}

async function applyViewportFromPalette(inputViewport, label) {
  const snapshot = currentSnapshot();
  const workspaceId = snapshot.context?.kind === 'workspace' ? snapshot.workspaceId : undefined;
  try {
    await window.stonemarkDesktop?.setPreviewViewport?.(inputViewport, workspaceId);
    toast(`已切换视口：${label}`);
  } catch {
    toast('切换视口失败，请确认已打开工作区。', { tone: 'error' });
  }
}

function buildCommandItems() {
  const isDark = document.querySelector('.c-ui')?.dataset?.theme === 'dark';
  const sidebarCollapsed = Boolean(document.querySelector('.c-app')?.classList?.contains('c-sidebar-collapsed'));
  const mod = isMacPlatform() ? '⌘' : 'Ctrl+';
  return [
    {
      id: 'cmd:open-local',
      kind: 'command',
      icon: 'folder',
      title: '打开本地原型目录',
      sub: '选择本地 HTML 原型文件夹并导入工作区',
      badge: '导入',
      badgeTone: 'neutral',
      path: '/import',
      keywords: '打开本地原型目录 打开目录 导入本地项目 open local folder import prototype',
      run: () => navigate('/import'),
    },
    {
      id: 'cmd:toggle-theme',
      kind: 'command',
      icon: isDark ? 'sun' : 'moon',
      title: '切换浅色 / 深色外观',
      sub: '立即切换当前窗口的浅色或深色外观',
      badge: isDark ? '切浅色' : '切深色',
      badgeTone: 'neutral',
      path: '#action:toggle-theme',
      keywords: '切换浅色 深色外观 切换深浅主题 暗黑 主题 外观 theme dark light appearance',
      run: () => {
        if (typeof window.stonemarkTheme?.toggle === 'function') {
          window.stonemarkTheme.toggle();
        } else {
          const ui = document.querySelector('.c-ui');
          const next = ui?.dataset?.theme === 'dark' ? 'light' : 'dark';
          if (ui?.dataset) ui.dataset.theme = next;
        }
        const nextDark = document.querySelector('.c-ui')?.dataset?.theme === 'dark';
        toast(nextDark ? '已切换为深色外观' : '已切换为浅色外观');
      },
    },
    {
      id: 'cmd:settings',
      kind: 'command',
      icon: 'settings',
      title: '前往系统设置',
      sub: '管理外观主题、界面语言、AI 接入与本机服务状态',
      badge: `${mod},`,
      badgeTone: 'kbd',
      path: '/settings',
      keywords: '前往系统设置 打开设置 设置与诊断 偏好 settings preferences',
      run: () => navigate('/settings'),
    },
    {
      id: 'cmd:annotate',
      kind: 'command',
      icon: 'annotate',
      title: '开始标注',
      sub: '进入标注模式并拾取页面元素',
      badge: 'A',
      badgeTone: 'kbd',
      path: '/workbench/annotate',
      keywords: '开始标注 标注 新建标注 annotate capture',
      run: () => navigate('/workbench/annotate'),
    },
    {
      id: 'cmd:export',
      kind: 'command',
      icon: 'delivery',
      title: '导出原型与评审包',
      sub: '前往交付页生成离线可运行原型或评审备份包',
      badge: '交付',
      badgeTone: 'neutral',
      path: '/delivery?tab=prototype',
      keywords: '导出原型 导出 评审包 export delivery prototype zip',
      run: () => navigate('/delivery?tab=prototype'),
    },
    {
      id: 'cmd:toggle-sidebar',
      kind: 'command',
      icon: 'sidebar-toggle',
      title: sidebarCollapsed ? '展开侧边栏' : '收起侧边栏',
      sub: '切换左侧主导航栏展开或收起状态',
      badge: `${mod}B`,
      badgeTone: 'kbd',
      path: '#action:toggle-sidebar',
      keywords: '折叠侧栏 收起侧边栏 展开侧边栏 sidebar collapse toggle',
      run: () => {
        document.querySelector('[data-sidebar-toggle]')?.click();
      },
    },
    {
      id: 'cmd:record',
      kind: 'command',
      icon: 'record',
      title: '开始录制流程',
      sub: '在工作台录制关键交互步骤',
      badge: 'R',
      badgeTone: 'kbd',
      path: '/workbench/record',
      keywords: '录制流程 录制 record flow',
      run: () => navigate('/workbench/record'),
    },
    {
      id: 'cmd:present',
      kind: 'command',
      icon: 'present',
      title: '进入演示模式',
      sub: '全屏沉浸式演示当前项目页面',
      badge: 'P',
      badgeTone: 'kbd',
      path: '/present',
      keywords: '演示模式 全屏演示 present',
      run: () => navigate('/present'),
    },
    {
      id: 'cmd:delay-capture',
      kind: 'command',
      icon: 'clock',
      title: '延迟捕获（3 秒）',
      sub: '倒计时 3 秒后自动截屏取证，适合悬停菜单与弹窗',
      badge: '3s',
      badgeTone: 'kbd',
      path: '/workbench/annotate?delay=3',
      keywords: '延迟捕获 延迟 倒计时 delay capture timer',
      run: () => {
        if ((location.hash || '').startsWith('#/workbench/annotate')) {
          window.dispatchEvent(new CustomEvent('stonemark:delayed-capture', { detail: { seconds: 3 } }));
        } else {
          navigate('/workbench/annotate?delay=3');
        }
      },
    },
    {
      id: 'cmd:vp-desktop',
      kind: 'command',
      icon: 'monitor',
      title: '切换桌面视口（1440×900）',
      sub: '在工作台应用标准桌面端断点',
      badge: '1440',
      badgeTone: 'kbd',
      path: '#action:vp-desktop',
      keywords: '切桌面 桌面视口 desktop 1440 viewport',
      run: () => void applyViewportFromPalette({ mode: 'desktop', width: 1440, height: 900, zoom: 'fit' }, '桌面 1440×900'),
    },
    {
      id: 'cmd:vp-mobile',
      kind: 'command',
      icon: 'smartphone',
      title: '切换手机视口（390×844）',
      sub: '在工作台应用移动端断点',
      badge: '390',
      badgeTone: 'kbd',
      path: '#action:vp-mobile',
      keywords: '切手机 手机视口 mobile 390 viewport',
      run: () => void applyViewportFromPalette({ mode: 'mobile', width: 390, height: 844, zoom: 'fit' }, '手机 390×844'),
    },
    {
      id: 'cmd:vp-responsive',
      kind: 'command',
      icon: 'laptop',
      title: '切换自适应视口',
      sub: '画布随工作台窗口宽度自适应排布',
      badge: '自适应',
      badgeTone: 'neutral',
      path: '#action:vp-responsive',
      keywords: '自适应视口 responsive viewport',
      run: () => void applyViewportFromPalette({ mode: 'responsive', zoom: 'fit' }, '自适应'),
    },
    {
      id: 'cmd:reset-zoom',
      kind: 'command',
      icon: 'locate',
      title: '画布适应窗口（重置缩放）',
      sub: '恢复画布默认比例与居中位置',
      badge: '0',
      badgeTone: 'kbd',
      path: '#action:reset-zoom',
      keywords: '重置缩放 适应窗口 zoom reset fit',
      run: () => void window.stonemarkDesktop?.stepCanvasZoom?.('reset'),
    },
  ];
}

function buildPrototypePageItems() {
  const snapshot = currentSnapshot();
  const index = snapshot.index;
  const pages = index?.pages?.filter((item) => item.status === 'present') || [];
  const modules = index?.project?.modules || [];
  const preview = snapshot.preview;
  const workspaceId = preview?.workspaceId || snapshot.workspaceId;
  const revisionId = preview?.revisionId || snapshot.history?.latestRevisionId;
  return pages.map((page) => {
    const title = pageLabel(page, index);
    const mod = modules.find((m) => m.id === page.moduleId);
    const modName = mod ? moduleLabel(mod) : '';
    const relPath = page.path || '';
    const sub = modName && relPath ? `${modName} · ${relPath}` : (relPath || modName || '原型页面');
    const isCurrent = page.pageId === preview?.pageId;
    return {
      id: `proto:${page.pageId}`,
      kind: 'page',
      icon: 'layers',
      title,
      sub,
      badge: isCurrent ? '当前页' : '原型页',
      badgeTone: isCurrent ? 'active' : 'neutral',
      path: `/workbench#page=${encodeURIComponent(page.pageId)}`,
      keywords: `${title} ${relPath} ${modName} ${page.pageId} 原型页面 page`,
      run: () => {
        if (!location.hash.startsWith('#/workbench') || location.hash.startsWith('#/workbench/')) {
          navigate('/workbench');
        }
        if (workspaceId && revisionId && typeof window.stonemarkDesktop?.openPage === 'function') {
          void window.stonemarkDesktop.openPage(workspaceId, revisionId, scenarioValue(preview), page.pageId);
        }
      },
    };
  });
}

function buildViewNavItems() {
  return viewItems.map(([name, path, desc, icon]) => ({
    id: `view:${path}`,
    kind: 'nav',
    icon,
    title: name,
    sub: desc,
    badge: '页面',
    badgeTone: 'neutral',
    path,
    keywords: `${name} ${translateText(name)} ${desc} ${path} 页面 视图 导航`,
    run: () => navigate(path),
  }));
}

function parseQuery(rawValue) {
  const trimmed = String(rawValue || '').trimStart();
  if (trimmed.startsWith('>')) return { mode: 'commands', tabId: 'commands', explicitPrefix: '>', query: trimmed.slice(1).trim() };
  if (trimmed.startsWith('@')) return { mode: 'pages', tabId: 'projects', explicitPrefix: '@', query: trimmed.slice(1).trim() };
  if (trimmed.startsWith('#')) return { mode: 'issues', tabId: 'issues', explicitPrefix: '#', query: trimmed.slice(1).trim() };
  return { mode: activeCategory, tabId: activeCategory, explicitPrefix: '', query: trimmed.trim() };
}

function matchesItem(item, needleLower) {
  if (!needleLower) return true;
  const haystack = `${item.title} ${translateText(item.title)} ${item.sub || ''} ${translateText(item.sub || '')} ${item.badge || ''} ${translateText(item.badge || '')} ${item.keywords || ''}`.toLocaleLowerCase();
  return haystack.includes(needleLower);
}

function computeSections() {
  const { mode, tabId, explicitPrefix, query } = parseQuery(input?.value || '');
  const needle = query.toLocaleLowerCase();
  const projects = projectItems.filter((item) => matchesItem(item, needle));
  const protoPages = buildPrototypePageItems().filter((item) => matchesItem(item, needle));
  const issues = issueItems.filter((item) => matchesItem(item, needle));
  const commands = buildCommandItems().filter((item) => matchesItem(item, needle));
  const views = buildViewNavItems().filter((item) => matchesItem(item, needle));

  if (mode === 'commands') {
    const sections = [];
    if (commands.length) sections.push({ title: '快捷操作', items: commands });
    if (needle && views.length) sections.push({ title: '视图导航', items: views });
    return { mode, tabId, explicitPrefix, query, sections };
  }
  if (mode === 'pages') {
    const sections = [];
    if (protoPages.length) sections.push({ title: '原型页面', items: protoPages });
    else if (projects.length) sections.push({ title: '项目', items: projects });
    return { mode, tabId, explicitPrefix, query, sections };
  }
  if (mode === 'projects') {
    const sections = [];
    if (projects.length) sections.push({ title: '项目', items: projects });
    if (protoPages.length) sections.push({ title: '当前项目页面', items: protoPages });
    return { mode, tabId, explicitPrefix, query, sections };
  }
  if (mode === 'issues') {
    return { mode, tabId, explicitPrefix, query, sections: issues.length ? [{ title: '评审问题', items: issues }] : [] };
  }

  const sections = [];
  if (projects.length) {
    sections.push({ title: '项目', items: needle ? projects : projects.slice(0, 6) });
  }
  if (protoPages.length) {
    sections.push({ title: '当前项目页面', items: needle ? protoPages : protoPages.slice(0, 4) });
  }
  if (issues.length) {
    sections.push({ title: '评审问题', items: needle ? issues : issues.slice(0, 4) });
  }
  if (commands.length) {
    sections.push({ title: '快捷操作', items: needle ? commands : commands.slice(0, 5) });
  }
  if (needle && views.length) {
    sections.push({ title: '视图导航', items: views });
  }
  return { mode, tabId, explicitPrefix, query, sections };
}

/** 安全 DOM 高亮拼装，杜绝 innerHTML 注入风险。 */
function appendHighlightedText(container, rawText, query) {
  const text = String(rawText ?? '');
  const needle = String(query || '').trim();
  if (!needle) {
    container.append(document.createTextNode(text));
    return;
  }
  const lowerText = text.toLocaleLowerCase();
  const lowerNeedle = needle.toLocaleLowerCase();
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerNeedle, cursor);
    if (idx === -1) {
      container.append(document.createTextNode(text.slice(cursor)));
      break;
    }
    if (idx > cursor) {
      container.append(document.createTextNode(text.slice(cursor, idx)));
    }
    const mark = document.createElement('mark');
    mark.className = 'c-cmdk-mark';
    mark.textContent = text.slice(idx, idx + needle.length);
    container.append(mark);
    cursor = idx + needle.length;
  }
}

function syncClearButton() {
  if (!clearBtn || !input) return;
  clearBtn.hidden = !input.value;
}

export async function openPalette(initialPrefix = '') {
  if (opening || (overlay && overlay.isConnected && !overlay.hidden)) return;
  opening = true;
  trigger = document.activeElement;
  try {
    await window.stonemarkReviewCanvas?.suspend(paletteCanvasOwner);
    if (!overlay || !overlay.isConnected) createOverlay();
    overlay.hidden = false;
    overlay.classList.add('c-show');
    activeCategory = 'all';
    input.value = typeof initialPrefix === 'string' ? initialPrefix : '';
    syncClearButton();
    activeIndex = 0;
    renderItems();
    input.focus();
    if (onOpenRefreshHook) {
      void Promise.resolve(onOpenRefreshHook()).catch(() => undefined);
    }
  } finally {
    opening = false;
  }
}

export function closePalette({ restoreFocus = true } = {}) {
  if (!overlay || overlay.hidden) return false;
  overlay.classList.remove('c-show');
  overlay.hidden = true;
  void window.stonemarkReviewCanvas?.restore(paletteCanvasOwner).then(() => {
    if (!restoreFocus) return;
    if (trigger && trigger !== document.body && trigger.isConnected) trigger.focus?.();
    else void window.stonemarkDesktop?.focusCanvas?.();
  });
  return true;
}

function selectCategoryTab(tabId) {
  if (!input) return;
  activeCategory = FILTER_TABS.some((tab) => tab.id === tabId) ? tabId : 'all';
  const current = input.value.trimStart();
  if (/^[>@#]/.test(current)) {
    input.value = current.slice(1).trimStart();
  }
  syncClearButton();
  activeIndex = 0;
  renderItems();
  input.focus();
}

function cycleCategoryTab(step = 1) {
  const { tabId } = parseQuery(input?.value || '');
  const idx = Math.max(0, FILTER_TABS.findIndex((tab) => tab.id === tabId));
  const next = FILTER_TABS[(idx + step + FILTER_TABS.length) % FILTER_TABS.length];
  selectCategoryTab(next.id);
}

function createOverlay() {
  overlay = document.createElement('div');
  overlay.className = 'c-cmdk';
  overlay.hidden = true;

  const box = document.createElement('div');
  box.className = 'c-cmdk-box';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '全局搜索');

  const head = document.createElement('div');
  head.className = 'c-cmdk-head';

  const inputRow = document.createElement('div');
  inputRow.className = 'c-cmdk-input-row';

  const searchIconWrap = document.createElement('span');
  searchIconWrap.className = 'c-cmdk-search-icon';
  searchIconWrap.setAttribute('aria-hidden', 'true');
  searchIconWrap.append(iconEl('search', { size: 17 }));

  input = document.createElement('input');
  input.className = 'c-cmdk-input';
  input.type = 'text';
  input.setAttribute('aria-label', '搜索项目、评审问题或快捷操作');
  input.setAttribute('placeholder', '搜索项目、评审问题或输入快捷操作…');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('spellcheck', 'false');

  clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'c-cmdk-clear';
  clearBtn.dataset.cmdkClear = '';
  clearBtn.setAttribute('aria-label', '清空搜索');
  clearBtn.setAttribute('title', '清空搜索');
  clearBtn.hidden = true;
  clearBtn.append(iconEl('close', { size: 12 }));
  clearBtn.addEventListener('click', (event) => {
    event.preventDefault();
    input.value = '';
    syncClearButton();
    activeIndex = 0;
    renderItems();
    input.focus();
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'c-cmdk-close';
  closeBtn.dataset.cmdkClose = '';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.setAttribute('data-tooltip', '关闭');
  closeBtn.append(iconEl('close', { size: 14 }));
  closeBtn.addEventListener('click', (event) => {
    event.preventDefault();
    closePalette();
  });

  inputRow.append(searchIconWrap, input, clearBtn, closeBtn);

  tabBar = document.createElement('div');
  tabBar.className = 'c-cmdk-tabs';
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', '搜索分类筛选');
  for (const tab of FILTER_TABS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `c-cmdk-tab${tab.id === activeCategory ? ' c-on' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(tab.id === activeCategory));
    btn.setAttribute('aria-pressed', String(tab.id === activeCategory));
    btn.dataset.cmdkTab = tab.id;
    btn.dataset.cmdkMode = tab.id;
    btn.dataset.cmdkPrefix = tab.prefix;
    btn.textContent = tab.label;
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      selectCategoryTab(tab.id);
    });
    tabBar.append(btn);
  }
  head.append(inputRow, tabBar);

  list = document.createElement('div');
  list.className = 'c-cmdk-list';
  list.setAttribute('role', 'listbox');

  const foot = document.createElement('div');
  foot.className = 'c-cmdk-foot';
  const makeFootHint = (keys, label) => {
    const group = document.createElement('span');
    group.className = 'c-cmdk-foot-hint';
    for (const key of keys) {
      const kbd = document.createElement('kbd');
      kbd.textContent = key;
      group.append(kbd);
    }
    const text = document.createElement('span');
    text.textContent = label;
    group.append(text);
    return group;
  };
  foot.append(
    makeFootHint(['↑', '↓'], '选择'),
    makeFootHint(['↵'], '打开'),
    makeFootHint(['Tab'], '切分类'),
  );

  box.append(head, list, foot);
  overlay.append(box);
  (document.querySelector('.c-app') || document.body).append(overlay);

  input.addEventListener('input', () => {
    syncClearButton();
    activeIndex = 0;
    renderItems();
  });
  overlay.addEventListener('keydown', handleKeydown);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closePalette();
  });
}

function updateCategoryTabs(activeTabId) {
  if (!tabBar) return;
  for (const btn of tabBar.querySelectorAll('.c-cmdk-tab')) {
    const active = btn.dataset.cmdkTab === activeTabId;
    btn.classList.toggle('c-on', active);
    btn.setAttribute('aria-selected', String(active));
    btn.setAttribute('aria-pressed', String(active));
  }
}

function executeItem(entry) {
  if (!entry) return;
  closePalette({ restoreFocus: false });
  if (typeof entry.run === 'function') entry.run();
  else if (entry.path) navigate(entry.path);
}

function syncActiveItemDom(scrollActive = false) {
  const nodes = [...list.querySelectorAll('.c-cmdk-item')];
  nodes.forEach((node, idx) => {
    const active = idx === activeIndex;
    node.classList.toggle('c-on', active);
    node.setAttribute('aria-selected', String(active));
    if (active && scrollActive) {
      node.scrollIntoView?.({ block: 'nearest' });
    }
  });
}

function renderItems({ scrollActive = false } = {}) {
  const { mode, tabId, query, sections } = computeSections();
  updateCategoryTabs(tabId);

  flatRenderedItems = sections.flatMap((section) => section.items);
  activeIndex = Math.min(activeIndex, Math.max(flatRenderedItems.length - 1, 0));
  list.replaceChildren();

  if (!flatRenderedItems.length) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'c-cmdk-empty';
    emptyEl.textContent = mode === 'pages'
      ? '当前项目没有匹配的原型页面'
      : mode === 'projects'
        ? '没有匹配的项目'
        : mode === 'issues'
          ? '没有匹配的评审问题'
          : mode === 'commands'
            ? '没有匹配的快捷操作'
            : '没有找到匹配的结果';
    list.append(emptyEl);
    return;
  }

  let runningIndex = 0;
  let activeNode = null;

  for (const section of sections) {
    const heading = document.createElement('div');
    heading.className = 'c-cmdk-section';
    heading.setAttribute('role', 'presentation');
    heading.textContent = section.title;
    list.append(heading);

    for (const entry of section.items) {
      const idx = runningIndex++;
      const isSelected = idx === activeIndex;
      const kind = entry.kind || 'command';
      const item = document.createElement('div');
      item.className = `c-cmdk-item${isSelected ? ' c-on' : ''}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(isSelected));
      item.dataset.path = entry.path || '';
      item.dataset.cmdkIndex = String(idx);
      item.dataset.cmdkKind = kind;

      const iconBox = document.createElement('span');
      iconBox.className = `c-cmdk-icon-box c-cmdk-icon-${kind}`;
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.append(iconEl(entry.icon || 'sparkles', { size: 15 }));
      item.append(iconBox);

      const main = document.createElement('div');
      main.className = 'c-cmdk-item-main';

      const titleEl = document.createElement('span');
      titleEl.className = 'c-cmdk-item-title';
      appendHighlightedText(titleEl, entry.title, query);
      main.append(titleEl);

      if (entry.sub) {
        const subEl = document.createElement('span');
        subEl.className = 'c-cmdk-item-sub';
        appendHighlightedText(subEl, entry.sub, query);
        main.append(subEl);
      }

      item.append(main);

      const tail = document.createElement('div');
      tail.className = 'c-cmdk-item-tail';

      if (entry.badge) {
        const badge = document.createElement('span');
        const tone = entry.badgeTone || 'neutral';
        badge.className = `c-g c-cmdk-pill c-cmdk-pill-${tone}`;
        badge.textContent = entry.badge;
        tail.append(badge);
      }

      const enterHint = document.createElement('span');
      enterHint.className = 'c-cmdk-enter-hint';
      enterHint.setAttribute('aria-hidden', 'true');
      enterHint.textContent = '↵';
      tail.append(enterHint);

      item.append(tail);

      item.addEventListener('mouseenter', () => {
        if (activeIndex !== idx) {
          activeIndex = idx;
          syncActiveItemDom(false);
        }
      });
      item.addEventListener('click', () => executeItem(entry));
      list.append(item);
      if (isSelected) activeNode = item;
    }
  }

  if (scrollActive && activeNode) {
    activeNode.scrollIntoView?.({ block: 'nearest' });
  }
}

function handleKeydown(event) {
  if (overlay.hidden) return;
  if (event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    cycleCategoryTab(event.shiftKey ? -1 : 1);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const total = flatRenderedItems.length;
    if (!total) return;
    activeIndex = (activeIndex + (event.key === 'ArrowDown' ? 1 : total - 1)) % total;
    syncActiveItemDom(true);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    executeItem(flatRenderedItems[activeIndex]);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closePalette();
  }
}

onLocaleChange(() => {
  if (overlay && overlay.isConnected && !overlay.hidden) {
    renderItems();
  }
});
