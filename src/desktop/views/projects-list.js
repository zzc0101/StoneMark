import { h, button, card, empty, quietEmpty, searchInput, status, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatProjectDisplayName } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

const fmtDate = (value) => value ? new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '尚未打开';
const projectName = (item) => formatProjectDisplayName(item.name || item.projectName || '未命名项目');

async function readProjectStats(item, activeWorkspaceId, globalOverviewMap = null) {
  let index = null;
  try { index = await window.stonemarkDesktop?.projectIndex?.(item.workspaceId); } catch { index = null; }
  let pending = null;
  let ready = null;
  const overviewItem = globalOverviewMap?.get(item.workspaceId);
  if (overviewItem) {
    pending = (Number(overviewItem.draft) || 0) + (Number(overviewItem.ai) || 0);
    ready = Number(overviewItem.review) || 0;
  } else if (item.workspaceId === activeWorkspaceId) {
    try {
      const result = await window.stonemarkDesktop?.listFeedbackIssues?.(null, 0);
      const issues = result?.items || [];
      pending = issues.filter((issue) => ['draft', 'returned', 'needsRelocation', 'continuable', 'unclaimed', 'processing', 'waitingRevision'].includes(issue.status)).length;
      ready = issues.filter((issue) => issue.status === 'readyForReview').length;
    } catch { pending = null; ready = null; }
  }
  return { ...item, modules: index?.project?.modules?.length ?? index?.modules?.length ?? null, pages: index?.pages?.length ?? null, pending, ready };
}

export async function mountProjectsList(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-projects-page' });
  const head = h('header', { class: 'c-page-head c-projects-head' }, [h('h1', { text: '项目' })]);
  const openLocalFolder = () => {
    navigate('/import');
  };
  let launchingDemo = false;
  const launchDemoProject = async (btn) => {
    if (launchingDemo) return;
    launchingDemo = true;
    if (btn) btn.disabled = true;
    try {
      const api = window.stonemarkDesktop;
      if (typeof api?.openDemoProject === 'function') {
        const opened = await api.openDemoProject();
        if (opened) {
          await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
          window.dispatchEvent(new Event('stonemark:issues-updated'));
          toast('已打开示例项目');
          navigate('/workbench');
          return;
        }
      }
      if (typeof api?.demo === 'function') {
        const opened = await api.demo('R17');
        if (opened) await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
        toast('已打开示例项目');
        navigate('/workbench');
        return;
      }
      navigate('/projects/templates');
    } catch {
      toast('示例项目启动失败，请重试或直接打开本地目录。', { tone: 'error' });
    } finally {
      launchingDemo = false;
      if (btn && btn.isConnected) btn.disabled = false;
    }
  };
  const actions = h('div', { class: 'c-actions' }, [
    button(iconEl('settings'), {
      class: 'c-icon-tool',
      'aria-label': '项目管理',
      'data-tooltip': '项目管理',
      dataset: { projectsManage: '' },
      onClick: () => navigate('/projects/manage'),
    }),
    button(iconEl('layers'), {
      class: 'c-icon-tool',
      'aria-label': '项目模板',
      'data-tooltip': '项目模板',
      dataset: { projectsTemplates: '' },
      onClick: () => navigate('/projects/templates'),
    }),
    button(iconEl('trash'), {
      class: 'c-icon-tool',
      'aria-label': '回收站',
      'data-tooltip': '回收站',
      dataset: { projectsTrash: '' },
      onClick: () => navigate('/projects/trash'),
    }),
    h('span', { class: 'c-head-sep', 'aria-hidden': 'true' }),
    button([iconEl('sparkles'), h('span', { text: '体验示例项目' })], { 'data-tooltip': '打开内置示例项目快速体验', dataset: { projectsLaunchDemo: '' }, onClick: (event) => void launchDemoProject(event.currentTarget) }),
    button([iconEl('folder'), h('span', { text: '打开本地目录' })], { tone: 'primary', 'data-tooltip': '选择本地原型目录', dataset: { projectsOpenLocal: '' }, onClick: openLocalFolder }),
  ]);
  head.append(actions); page.append(head);
  const content = h('section', { class: 'c-content-block' }); page.append(content); root.replaceChildren(page);
  const searchBox = searchInput({
    placeholder: '搜索项目名称…',
    ariaLabel: '搜索项目',
    className: 'c-projects-search',
    onInput: () => render(),
  });
  const search = searchBox.input;
  const sort = h('select', { class: 'c-input', 'aria-label': '项目排序' }, [h('option', { value: 'recent', text: '最近打开' }), h('option', { value: 'name', text: '名称' })]);
  let scope = ctx.search?.get('tab') === 'archived' ? 'archived' : 'active';
  const activeTab = button('活跃项目', { size: 'sm', class: scope === 'active' ? 'c-on' : '', onClick: () => setScope('active') });
  const archivedTab = button('已归档', { size: 'sm', class: scope === 'archived' ? 'c-on' : '', onClick: () => setScope('archived') });
  const scopeToggle = h('div', { class: 'c-viewseg', role: 'tablist', 'aria-label': '项目范围' }, [activeTab, archivedTab]);
  content.append(h('div', { class: 'c-project-list-tools' }, [scopeToggle, searchBox, sort]));
  const grid = h('div', { class: 'c-project-grid', 'aria-live': 'polite' }); content.append(grid);
  let projects = [];
  let archivedProjects = [];
  const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
  function setScope(next) {
    scope = next;
    activeTab.classList.toggle('c-on', scope === 'active');
    archivedTab.classList.toggle('c-on', scope === 'archived');
    activeTab.setAttribute('aria-selected', String(scope === 'active'));
    archivedTab.setAttribute('aria-selected', String(scope === 'archived'));
    render();
  }
  const render = () => {
    activeTab.textContent = `活跃项目 (${projects.length})`;
    archivedTab.textContent = `已归档 (${archivedProjects.length})`;
    const source = scope === 'archived' ? archivedProjects : projects;
    const query = search.value.trim().toLocaleLowerCase('zh-CN');
    const filtered = source.filter((item) => projectName(item).toLocaleLowerCase('zh-CN').includes(query)).sort((a, b) => sort.value === 'name' ? projectName(a).localeCompare(projectName(b), 'zh-CN') : String(b.lastOpenedAt || b.archivedAt || '').localeCompare(String(a.lastOpenedAt || a.archivedAt || '')));
    grid.replaceChildren();
    if (!filtered.length) {
      if (scope === 'archived') {
        grid.append(empty(archivedProjects.length ? '没有匹配的已归档项目。调整搜索词后再试。' : '当前没有已归档项目。归档后的项目会保留数据并显示在这里。', button('查看活跃项目', { onClick: () => setScope('active') })));
      } else if (projects.length) {
        grid.append(empty('没有匹配的项目。调整搜索词后再试。', button('清空搜索', { onClick: () => { searchBox.setValue(''); render(); search.focus?.(); } })));
      } else {
        grid.append(quietEmpty({
          icon: 'folder',
          title: '暂无已关联的项目',
          description: '点击右上角「打开本地目录」关联第一个 HTML 原型，或先「体验示例项目」。',
          dataset: { quietEmpty: 'projects' },
        }));
      }
      return;
    }
    for (const item of filtered) {
      const name = projectName(item);
      if (scope === 'archived') {
        const body = [h('div', { class: 'c-project-title' }, [h('span', { class: 'c-project-dot', 'aria-hidden': 'true' }), h('span', { text: name })]), h('div', { class: 'c-project-meta', text: item.archivedAt ? `归档于 ${fmtDate(item.archivedAt)}` : '已归档' }), h('div', { class: 'c-project-stats', text: '源目录和石标评审数据均保留' })];
        const restore = button('取消归档', { size: 'sm', onClick: async (event) => {
          event.currentTarget.disabled = true;
          try {
            await window.stonemarkDesktop.unarchiveProject(item.workspaceId);
            window.stonemarkReviewMessage?.('项目已恢复到活跃项目列表。');
            await reload();
          } catch {
            event.currentTarget.disabled = false;
            window.stonemarkReviewMessage?.('取消归档失败。请检查工作区服务后重试。');
          }
        } });
        grid.append(card([h('div', { class: 'c-project-summary' }, body), h('div', { class: 'c-project-actions' }, [restore]), status('已归档', 'draft')], { class: 'c-project-card' }));
        continue;
      }
      const enterProjectWorkbench = async () => {
        try {
          const opened = await window.stonemarkDesktop.openRegistered(item.workspaceId);
          await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
          window.dispatchEvent(new Event('stonemark:issues-updated'));
          navigate('/workbench');
        } catch {
          window.stonemarkReviewMessage?.('项目暂时无法打开。影响：当前画布不会切换。下一步：重新定位后再试。');
        }
      };
      const titleBtn = h('button', {
        type: 'button',
        class: 'c-project-title c-project-title-btn',
        title: `进入「${name}」工作台`,
        dataset: { projectEnterWorkbench: item.workspaceId },
        onClick: () => void enterProjectWorkbench(),
      }, [h('span', { class: 'c-project-dot', 'aria-hidden': 'true' }), h('span', { text: name })]);
      const body = [
        titleBtn,
        h('div', { class: 'c-project-meta', text: fmtDate(item.lastOpenedAt) }),
        h('div', { class: 'c-project-stats', text: `${item.modules == null ? '—' : item.modules} 个模块 · ${item.pages == null ? '—' : item.pages} 个页面` }),
        h('div', { class: 'c-project-stats', text: `待处理 ${item.pending == null ? '—' : item.pending} · 待验收 ${item.ready == null ? '—' : item.ready}` }),
      ];
      const widParam = encodeURIComponent(item.workspaceId);
      const drillRow = h('div', { class: 'c-project-drill', role: 'group', 'aria-label': `${name} 快捷下钻` }, [
        button(iconEl('board'), {
          class: 'c-icon-tool c-icon-tool-sm c-project-drill-btn',
          'aria-label': '问题看板',
          'data-tooltip': '问题看板',
          dataset: { projectDrillBoard: item.workspaceId },
          onClick: () => navigate(`/board?workspace=${widParam}`),
        }),
        button(iconEl('flows'), {
          class: 'c-icon-tool c-icon-tool-sm c-project-drill-btn',
          'aria-label': '交互流程',
          'data-tooltip': '交互流程',
          dataset: { projectDrillFlows: item.workspaceId },
          onClick: () => navigate(`/flows?workspace=${widParam}`),
        }),
        button(iconEl('delivery'), {
          class: 'c-icon-tool c-icon-tool-sm c-project-drill-btn',
          'aria-label': '交付与导出',
          'data-tooltip': '交付与导出',
          dataset: { projectDrillDelivery: item.workspaceId },
          onClick: () => navigate(`/delivery?workspace=${widParam}`),
        }),
      ]);
      const open = button([h('span', { text: '进入工作台' }), iconEl('arrow-right')], { size: 'sm', tone: 'primary', 'data-tooltip': '在工作台打开项目', dataset: { projectOpenCanvas: item.workspaceId }, onClick: () => void enterProjectWorkbench() });
      const openDir = item.directory && typeof window.stonemarkDesktop?.openExportFolder === 'function'
        ? h('button', {
          type: 'button',
          class: 'c-icon-tool c-icon-tool-sm',
          'data-tooltip': '打开源目录',
          'aria-label': '打开源目录',
          dataset: { projectOpenDir: item.workspaceId },
          onclick: () => void Promise.resolve(window.stonemarkDesktop.openExportFolder(item.directory)).catch(() => toast('无法打开源目录，请检查目录是否仍可访问。', { tone: 'error' })),
        }, [iconEl('folder')])
        : null;
      const manage = button(iconEl('settings'), {
        class: 'c-icon-tool c-icon-tool-sm',
        'aria-label': '管理项目',
        'data-tooltip': '管理项目',
        dataset: { projectManage: item.workspaceId },
        onClick: () => navigate(`/projects/manage?workspace=${widParam}`),
      });
      const iconActions = h('div', { class: 'c-project-actions-icons' }, [drillRow, openDir, manage].filter(Boolean));
      const relocation = item.state !== 'available' ? status('需要重新定位', 'draft') : null;
      grid.append(card([h('div', { class: 'c-project-summary' }, body), h('div', { class: 'c-project-actions' }, [open, iconActions]), relocation], { class: 'c-project-card', dataset: { projectCard: item.workspaceId } }));
    }
  };
  async function reload() {
    const [list, archived, overview] = await Promise.all([
      window.stonemarkDesktop?.listProjects?.() || [],
      window.stonemarkDesktop?.listArchivedProjects?.().catch(() => []) || [],
      window.stonemarkDesktop?.getGlobalOverview?.().catch(() => null) || null,
    ]);
    if (!ctx.isCurrent?.()) return;
    const overviewMap = new Map();
    if (overview && !overview.serviceError && Array.isArray(overview.projects)) {
      for (const p of overview.projects) {
        if (p?.workspaceId) overviewMap.set(p.workspaceId, p);
      }
    }
    projects = await Promise.all(list.map((item) => readProjectStats(item, activeWorkspaceId, overviewMap)));
    archivedProjects = Array.isArray(archived) ? archived : [];
    render();
  }
  let loadSeq = 0;
  async function loadWithState({ retryService = false } = {}) {
    const seq = ++loadSeq;
    grid.replaceChildren(h('div', { class: 'c-loading', role: 'status', text: retryService ? '正在重新连接工作区服务并加载项目列表…' : '正在加载项目列表…' }));
    if (retryService) {
      const retryFn = window.stonemarkDesktop?.retryConnection || window.stonemarkDesktop?.retry;
      if (typeof retryFn === 'function') {
        try { await retryFn(); } catch { /* 继续尝试 reload 以展示最新错误 */ }
      }
    }
    if (seq !== loadSeq || !ctx.isCurrent?.()) return;
    try {
      await reload();
    } catch {
      if (seq !== loadSeq || !ctx.isCurrent?.()) return;
      grid.replaceChildren(h('div', { class: 'c-empty c-error-card', role: 'alert', dataset: { projectsLoadError: '' } }, [
        h('h2', { text: '项目列表读取失败' }),
        h('p', { text: '影响：项目统计暂时不可见。下一步：检查工作区服务后重试。' }),
        h('div', { class: 'c-actions' }, [
          button([iconEl('refresh'), h('span', { text: '重新加载' })], {
            tone: 'primary',
            dataset: { projectsRetry: '' },
            onClick: () => void loadWithState({ retryService: true }),
          }),
          button([iconEl('settings'), h('span', { text: '查看服务诊断' })], {
            dataset: { projectsDiagnostics: '' },
            onClick: () => navigate('/settings?tab=diagnostics'),
          }),
        ]),
      ]));
    }
  }
  sort.addEventListener('change', render);
  await loadWithState();
}
