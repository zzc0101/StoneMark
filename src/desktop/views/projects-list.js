import { h, button, card, empty, status } from '../ui/components.js';
import { navigate } from '../ui/router.js';

const fmtDate = (value) => value ? new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '尚未打开';
const projectName = (item) => item.name || item.projectName || '未命名项目';

async function readProjectStats(item, activeWorkspaceId) {
  let index = null;
  try { index = await window.stonemarkDesktop?.projectIndex?.(item.workspaceId); } catch { index = null; }
  let pending = null;
  let ready = null;
  if (item.workspaceId === activeWorkspaceId) {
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
  const head = h('header', { class: 'c-page-head' }, [h('div', { class: 'c-kicker', text: 'PROJECTS / 项目' }), h('h1', { text: '我的项目' }), h('p', { class: 'c-lead', text: '每个项目对应一个本地目录。评审记录、截图和流程由石标单独保存。' })]);
  const actions = h('div', { class: 'c-actions' }, [button('导入项目', { tone: 'primary', onClick: () => window.stonemarkViewBridge?.openProject?.() }), button('项目管理', { onClick: () => navigate('/projects/manage') }), button('项目模板', { onClick: () => navigate('/projects/templates') }), button('回收站', { onClick: () => navigate('/projects/trash') })]);
  head.append(actions); page.append(head);
  const content = h('section', { class: 'c-content-block' }); page.append(content); root.replaceChildren(page);
  const search = h('input', { class: 'c-input', type: 'search', placeholder: '搜索项目', 'aria-label': '搜索项目' });
  const sort = h('select', { class: 'c-input', 'aria-label': '项目排序' }, [h('option', { value: 'recent', text: '最近打开' }), h('option', { value: 'name', text: '名称' })]);
  let scope = ctx.search?.get('tab') === 'archived' ? 'archived' : 'active';
  const activeTab = button('活跃项目', { size: 'sm', class: scope === 'active' ? 'c-on' : '', onClick: () => setScope('active') });
  const archivedTab = button('已归档', { size: 'sm', class: scope === 'archived' ? 'c-on' : '', onClick: () => setScope('archived') });
  const scopeToggle = h('div', { class: 'c-viewseg', role: 'tablist', 'aria-label': '项目范围' }, [activeTab, archivedTab]);
  content.append(h('div', { class: 'c-project-list-tools' }, [scopeToggle, search, sort]));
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
      grid.append(scope === 'archived'
        ? empty(archivedProjects.length ? '没有匹配的已归档项目。调整搜索词后再试。' : '当前没有已归档项目。归档后的项目会保留数据并显示在这里。', button('查看活跃项目', { onClick: () => setScope('active') }))
        : empty(projects.length ? '没有匹配的项目。调整搜索词后再试。' : '还没有已登记项目。打开一个本地目录后，它会出现在这里。', button('打开项目', { tone: 'primary', onClick: () => window.stonemarkViewBridge?.openProject?.() })));
      return;
    }
    for (const item of filtered) {
      const name = projectName(item);
      if (scope === 'archived') {
        const body = [h('div', { class: 'c-project-title' }, [h('span', { class: 'c-project-dot', 'aria-hidden': 'true' }), h('span', { text: name })]), h('div', { class: 'c-project-meta', text: item.archivedAt ? `归档于 ${fmtDate(item.archivedAt)}` : '已归档' }), h('div', { class: 'c-project-stats', text: '源目录和石标评审数据均保留' })];
        const restore = button('取消归档', { tone: 'primary', size: 'sm', onClick: async (event) => {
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
      const body = [h('div', { class: 'c-project-title' }, [h('span', { class: 'c-project-dot', 'aria-hidden': 'true' }), h('span', { text: name }) ]), h('div', { class: 'c-project-meta', text: fmtDate(item.lastOpenedAt) }), h('div', { class: 'c-project-stats', text: `${item.modules == null ? '—' : item.modules} 个模块 · ${item.pages == null ? '—' : item.pages} 个页面` }), h('div', { class: 'c-project-stats', text: `待处理 ${item.pending == null ? '—' : item.pending} · 待验收 ${item.ready == null ? '—' : item.ready}` })];
      const open = button('打开画布', { tone: 'primary', size: 'sm', onClick: async () => { try { const opened = await window.stonemarkDesktop.openRegistered(item.workspaceId); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); navigate('/workbench'); } catch { window.stonemarkReviewMessage?.('项目暂时无法打开。影响：当前画布不会切换。下一步：重新定位后再试。'); } } });
      const manage = button('项目管理', { size: 'sm', onClick: () => navigate(`/projects/manage?workspace=${encodeURIComponent(item.workspaceId)}`) });
      const relocation = item.state !== 'available' ? status('需要重新定位', 'draft') : null;
      grid.append(card([h('div', { class: 'c-project-summary' }, body), h('div', { class: 'c-project-actions' }, [open, manage]), relocation], { class: 'c-project-card' }));
    }
  };
  async function reload() {
    const [list, archived] = await Promise.all([
      window.stonemarkDesktop?.listProjects?.() || [],
      window.stonemarkDesktop?.listArchivedProjects?.().catch(() => []) || [],
    ]);
    if (!ctx.isCurrent?.()) return;
    projects = await Promise.all(list.map((item) => readProjectStats(item, activeWorkspaceId)));
    archivedProjects = Array.isArray(archived) ? archived : [];
    render();
  }
  search.addEventListener('input', render); sort.addEventListener('change', render);
  try {
    await reload();
  } catch { grid.append(h('div', { class: 'c-empty', role: 'alert' }, [h('h2', { text: '项目列表读取失败' }), h('p', { text: '影响：项目统计暂时不可见。下一步：检查工作区服务后重试。' }), button('重新加载', { tone: 'primary', onClick: () => navigate('/projects') })])); }
}
