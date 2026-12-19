import { navigate } from './router.js';
import { translateText } from './i18n.js';
import { toast } from './components.js';
import { moduleLabel, pageLabel, scenarioValue } from './labels.js';

const viewItems = [
  ['首页', '/'],
  ['工作台', '/workbench'],
  ['标注', '/workbench/annotate'],
  ['录制流程', '/workbench/record'],
  ['演示模式', '/present'],
  ['问题看板', '/board'],
  ['验收对比', '/compare'],
  ['流程与回放', '/flows'],
  ['交给 AI', '/handoff'],
  ['导出与评审包', '/delivery'],
  ['我的项目', '/projects'],
  ['项目管理', '/projects/manage'],
  ['导入项目', '/import'],
  ['回收站', '/projects/trash'],
  ['只读评审', '/share/viewer'],
  ['设置与诊断', '/settings'],
  ['状态与异常', '/states'],
];

let projectItems = [];
let issueItems = [];
let overlay;
let input;
let list;
let prefixBar;
let activeIndex = 0;
let flatRenderedItems = [];
let trigger;
const paletteCanvasOwner = Symbol('command-palette');
let opening = false;

export function setSources(sources = {}) {
  if (Array.isArray(sources.projects)) {
    projectItems = sources.projects.map((project) => ({
      id: `project:${project.workspaceId || project.path || project.name || ''}`,
      title: project.name || '最近项目',
      sub: project.path || '',
      badge: '项目',
      path: '/projects',
      keywords: `项目 project ${project.path || ''}`,
      run: () => navigate('/projects'),
    }));
  }
  if (Array.isArray(sources.issues)) {
    issueItems = sources.issues.map((issue) => {
      const path = `/issues/${encodeURIComponent(issue.id)}`;
      return {
        id: `issue:${issue.id}`,
        title: issue.title || '未命名问题',
        sub: issue.status || issue.pageName || '',
        badge: '问题',
        path,
        keywords: `问题 issue # ${issue.id || ''} ${issue.status || ''}`,
        run: () => navigate(path),
      };
    });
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
  return [
    {
      id: 'cmd:annotate',
      title: '开始标注',
      sub: '进入标注模式并拾取页面元素',
      badge: 'C',
      path: '/workbench/annotate',
      keywords: '开始标注 标注 annotate capture',
      run: () => navigate('/workbench/annotate'),
    },
    {
      id: 'cmd:delay-capture',
      title: '延迟捕获（3秒）',
      sub: '倒计时 3 秒后自动截屏取证，适合悬停菜单与弹窗',
      badge: '3s',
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
      id: 'cmd:toggle-theme',
      title: isDark ? '切换为浅色主题' : '切换为深色主题',
      sub: '切换深浅主题外观（宣纸浅色 / 深松墨）',
      badge: '主题',
      path: '#action:toggle-theme',
      keywords: '切换深浅主题 深色 浅色 暗黑 主题 theme dark light',
      run: () => {
        window.stonemarkTheme?.toggle?.();
        const nextDark = document.querySelector('.c-ui')?.dataset?.theme === 'dark';
        toast(nextDark ? '已应用主题：深色' : '已应用主题：浅色');
      },
    },
    {
      id: 'cmd:toggle-sidebar',
      title: sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏',
      sub: '切换主侧栏展开或收起状态',
      badge: '⌘\\',
      path: '#action:toggle-sidebar',
      keywords: '折叠侧栏 收起侧边栏 展开侧边栏 sidebar collapse toggle',
      run: () => {
        document.querySelector('[data-sidebar-toggle]')?.click();
      },
    },
    {
      id: 'cmd:vp-desktop',
      title: '切换桌面视口（1440×900）',
      sub: '在工作台应用标准桌面端断点',
      badge: '1440',
      path: '#action:vp-desktop',
      keywords: '切桌面 桌面视口 desktop 1440 viewport',
      run: () => void applyViewportFromPalette({ mode: 'desktop', width: 1440, height: 900, zoom: 'fit' }, '桌面 1440×900'),
    },
    {
      id: 'cmd:vp-mobile',
      title: '切换手机视口（390×844）',
      sub: '在工作台应用移动端断点',
      badge: '390',
      path: '#action:vp-mobile',
      keywords: '切手机 手机视口 mobile 390 viewport',
      run: () => void applyViewportFromPalette({ mode: 'mobile', width: 390, height: 844, zoom: 'fit' }, '手机 390×844'),
    },
    {
      id: 'cmd:vp-responsive',
      title: '切换自适应视口',
      sub: '画布随工作台窗口宽度自适应排布',
      badge: '自适应',
      path: '#action:vp-responsive',
      keywords: '自适应视口 responsive viewport',
      run: () => void applyViewportFromPalette({ mode: 'responsive', zoom: 'fit' }, '自适应'),
    },
    {
      id: 'cmd:reset-zoom',
      title: '画布适应窗口（重置缩放）',
      sub: '恢复画布默认比例与居中位置',
      badge: '0',
      path: '#action:reset-zoom',
      keywords: '重置缩放 适应窗口 zoom reset fit',
      run: () => void window.stonemarkDesktop?.stepCanvasZoom?.('reset'),
    },
    {
      id: 'cmd:record',
      title: '开始录制流程',
      sub: '在工作台录制关键交互步骤',
      badge: 'R',
      path: '/workbench/record',
      keywords: '录制流程 录制 record flow',
      run: () => navigate('/workbench/record'),
    },
    {
      id: 'cmd:present',
      title: '进入演示模式',
      sub: '全屏沉浸式演示当前项目页面',
      badge: 'P',
      path: '/present',
      keywords: '演示模式 全屏演示 present',
      run: () => navigate('/present'),
    },
    {
      id: 'cmd:export',
      title: '导出原型',
      sub: '前往导出与评审包生成可分享的原型产物',
      badge: '交付',
      path: '/delivery?tab=prototype',
      keywords: '导出原型 导出 评审包 export delivery prototype zip',
      run: () => navigate('/delivery?tab=prototype'),
    },
    {
      id: 'cmd:settings',
      title: '打开设置',
      sub: '配置主题、语言、默认视口与网络放行',
      badge: 'g s',
      path: '/settings',
      keywords: '打开设置 设置与诊断 settings preferences',
      run: () => navigate('/settings'),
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
    const sub = modName && relPath ? `${modName} · ${relPath}` : (relPath || modName);
    const isCurrent = page.pageId === preview?.pageId;
    return {
      id: `proto:${page.pageId}`,
      title,
      sub,
      badge: isCurrent ? '当前页' : '原型页',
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
  return viewItems.map(([name, path]) => ({
    id: `view:${path}`,
    title: name,
    sub: path,
    badge: '视图',
    path,
    keywords: `${name} ${translateText(name)} ${path} 页面 视图 导航`,
    run: () => navigate(path),
  }));
}

function parseQuery(rawValue) {
  const trimmed = String(rawValue || '').trimStart();
  if (trimmed.startsWith('>')) return { mode: 'commands', query: trimmed.slice(1).trim() };
  if (trimmed.startsWith('@')) return { mode: 'pages', query: trimmed.slice(1).trim() };
  if (trimmed.startsWith('#')) return { mode: 'issues', query: trimmed.slice(1).trim() };
  return { mode: 'all', query: trimmed.trim() };
}

function matchesItem(item, needleLower) {
  if (!needleLower) return true;
  const haystack = `${item.title} ${translateText(item.title)} ${item.sub || ''} ${item.badge || ''} ${translateText(item.badge || '')} ${item.keywords || ''}`.toLocaleLowerCase();
  return haystack.includes(needleLower);
}

function computeSections() {
  const { mode, query } = parseQuery(input?.value || '');
  const needle = query.toLocaleLowerCase();
  const commands = buildCommandItems().filter((item) => matchesItem(item, needle));
  const protoPages = buildPrototypePageItems().filter((item) => matchesItem(item, needle));
  const views = buildViewNavItems().filter((item) => matchesItem(item, needle));
  const issues = issueItems.filter((item) => matchesItem(item, needle));
  const projects = projectItems.filter((item) => matchesItem(item, needle));

  if (mode === 'commands') {
    return { mode, query, sections: commands.length ? [{ title: '命令', prefix: '>', items: commands }] : [] };
  }
  if (mode === 'pages') {
    return { mode, query, sections: protoPages.length ? [{ title: '原型页面', prefix: '@', items: protoPages }] : [] };
  }
  if (mode === 'issues') {
    return { mode, query, sections: issues.length ? [{ title: '问题', prefix: '#', items: issues }] : [] };
  }

  const sections = [];
  if (commands.length) {
    sections.push({ title: '命令', prefix: '>', items: needle ? commands : commands.slice(0, 5) });
  }
  if (protoPages.length) {
    sections.push({ title: '原型页面', prefix: '@', items: needle ? protoPages : protoPages.slice(0, 6) });
  }
  if (views.length) {
    sections.push({ title: '视图导航', prefix: '', items: needle ? views : views.slice(0, 8) });
  }
  if (issues.length) {
    sections.push({ title: '问题', prefix: '#', items: needle ? issues : issues.slice(0, 5) });
  }
  if (projects.length) {
    sections.push({ title: '项目', prefix: '', items: projects });
  }
  return { mode, query, sections };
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

export async function openPalette(initialPrefix = '') {
  if (opening || (overlay && !overlay.hidden)) return;
  opening = true;
  trigger = document.activeElement;
  try {
    await window.stonemarkReviewCanvas?.suspend(paletteCanvasOwner);
    if (!overlay) createOverlay();
    overlay.hidden = false;
    overlay.classList.add('c-show');
    input.value = typeof initialPrefix === 'string' ? initialPrefix : '';
    activeIndex = 0;
    renderItems();
    input.focus();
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

function applyPrefixChip(prefix) {
  if (!input) return;
  const current = input.value.trimStart();
  const stripped = /^[>@#]/.test(current) ? current.slice(1).trimStart() : current;
  const same = prefix && current.startsWith(prefix);
  input.value = same ? stripped : `${prefix}${stripped}`;
  activeIndex = 0;
  renderItems();
  input.focus();
}

function createOverlay() {
  overlay = document.createElement('div');
  overlay.className = 'c-cmdk';
  overlay.hidden = true;

  const box = document.createElement('div');
  box.className = 'c-cmdk-box';

  const head = document.createElement('div');
  head.className = 'c-cmdk-head';

  input = document.createElement('input');
  input.setAttribute('aria-label', '搜索页面、项目或问题');
  input.setAttribute('placeholder', '搜索页面、项目、问题，或输入 > 命令 / @ 原型页 / # 问题…');
  input.setAttribute('autocomplete', 'off');

  prefixBar = document.createElement('div');
  prefixBar.className = 'c-cmdk-prefixes';
  prefixBar.setAttribute('aria-label', '快捷前缀筛选');
  for (const [prefix, mode, label] of [
    ['>', 'commands', '> 命令'],
    ['@', 'pages', '@ 原型页'],
    ['#', 'issues', '# 问题'],
  ]) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'c-cmdk-prefix-chip';
    chip.dataset.cmdkPrefix = prefix;
    chip.dataset.cmdkMode = mode;
    chip.textContent = label;
    chip.addEventListener('click', (event) => {
      event.preventDefault();
      applyPrefixChip(prefix);
    });
    prefixBar.append(chip);
  }
  head.append(input, prefixBar);

  list = document.createElement('div');
  list.className = 'c-cmdk-list';
  list.setAttribute('role', 'listbox');

  const foot = document.createElement('div');
  foot.className = 'c-cmdk-foot';
  for (const hint of ['> 命令', '@ 原型页', '# 问题', '↑↓ 选择', '回车打开', 'Esc 关闭']) {
    const span = document.createElement('span');
    span.textContent = hint;
    foot.append(span);
  }

  box.append(head, list, foot);
  overlay.append(box);
  (document.querySelector('.c-app') || document.body).append(overlay);

  input.addEventListener('input', () => {
    activeIndex = 0;
    renderItems();
  });
  overlay.addEventListener('keydown', handleKeydown);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closePalette();
  });
}

function updatePrefixChips(mode) {
  if (!prefixBar) return;
  for (const chip of prefixBar.querySelectorAll('.c-cmdk-prefix-chip')) {
    const active = chip.dataset.cmdkMode === mode;
    chip.classList.toggle('c-on', active);
    chip.setAttribute('aria-pressed', String(active));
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
  const { mode, query, sections } = computeSections();
  updatePrefixChips(mode);

  flatRenderedItems = sections.flatMap((section) => section.items);
  activeIndex = Math.min(activeIndex, Math.max(flatRenderedItems.length - 1, 0));
  list.replaceChildren();

  if (!flatRenderedItems.length) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'c-cmdk-empty';
    emptyEl.textContent = mode === 'pages'
      ? '当前项目没有匹配的原型页面'
      : mode === 'issues'
        ? '没有匹配的问题'
        : mode === 'commands'
          ? '没有匹配的命令'
          : '没有匹配的页面或问题';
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
      const item = document.createElement('div');
      item.className = `c-cmdk-item${isSelected ? ' c-on' : ''}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(isSelected));
      item.dataset.path = entry.path || '';
      item.dataset.cmdkIndex = String(idx);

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

      if (entry.badge) {
        const badge = document.createElement('span');
        badge.className = 'c-g';
        badge.textContent = entry.badge;
        item.append(badge);
      }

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
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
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
