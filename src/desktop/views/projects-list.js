import { h, brandMarkSvg, button, card, empty, status, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatProjectDisplayName } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

function renderEmptyStoneSvg() {
  return brandMarkSvg({ className: 'c-stone-sketch-svg c-brand-mark-hero' });
}

const fmtDate = (value) => value ? new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '尚未打开';
const projectName = (item) => formatProjectDisplayName(item.name || item.projectName || '未命名项目');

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
  const head = h('header', { class: 'c-page-head' }, [h('h1', { text: '项目' }), h('p', { class: 'c-lead', text: '关联本地原型目录，评审记录与流程数据独立保存，不修改源文件。' })]);
  const actions = h('div', { class: 'c-actions' }, [
    button([iconEl('folder'), h('span', { text: '打开本地目录' })], { tone: 'primary', title: '选择本地原型目录', onClick: () => window.stonemarkViewBridge?.openProject?.() }),
    button([iconEl('settings'), h('span', { text: '项目管理' })], { title: '管理项目页面与默认设置', onClick: () => navigate('/projects/manage') }),
    button([iconEl('layers'), h('span', { text: '项目模板' })], { title: '查看项目模板', onClick: () => navigate('/projects/templates') }),
    button([iconEl('trash'), h('span', { text: '回收站' })], { title: '查看项目回收站', onClick: () => navigate('/projects/trash') }),
  ]);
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
  let launchingDemo = false;
  const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
  const openLocalFolder = () => {
    if (typeof window.stonemarkViewBridge?.openProject === 'function') {
      window.stonemarkViewBridge.openProject();
      return;
    }
    navigate('/import');
  };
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
        grid.append(empty('没有匹配的项目。调整搜索词后再试。', button('清空搜索', { onClick: () => { search.value = ''; render(); } })));
      } else {
        grid.append(h('div', { class: 'c-empty-guide-stage c-atelier-empty-stage c-workspace-empty-stage' }, [
          h('section', { class: 'c-card c-empty-guide-card c-atelier-empty-card c-workspace-empty-card', dataset: { workspaceEmpty: 'projects' } }, [
            h('div', { class: 'c-empty-guide-art c-atelier-empty-art' }, [renderEmptyStoneSvg()]),
            h('h2', { class: 'c-empty-guide-title', text: '还没有已关联的原型项目' }),
            h('p', { class: 'c-empty-guide-desc c-muted', text: '选择任意本地 HTML 原型目录开始评审，或打开内置示例项目快速体验。' }),
            h('div', { class: 'c-empty-guide-actions c-atelier-empty-actions' }, [
              button([iconEl('folder'), h('span', { text: '打开本地目录' })], { tone: 'primary', dataset: { emptyOpenLocal: '' }, onClick: openLocalFolder }),
              button([iconEl('sparkles'), h('span', { text: '体验示例项目' })], { dataset: { emptyLaunchDemo: '' }, onClick: (event) => void launchDemoProject(event.currentTarget) }),
            ]),
          ]),
        ]));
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
      const body = [h('div', { class: 'c-project-title' }, [h('span', { class: 'c-project-dot', 'aria-hidden': 'true' }), h('span', { text: name }) ]), h('div', { class: 'c-project-meta', text: fmtDate(item.lastOpenedAt) }), h('div', { class: 'c-project-stats', text: `${item.modules == null ? '—' : item.modules} 个模块 · ${item.pages == null ? '—' : item.pages} 个页面` }), h('div', { class: 'c-project-stats', text: `待处理 ${item.pending == null ? '—' : item.pending} · 待验收 ${item.ready == null ? '—' : item.ready}` })];
      const open = button([h('span', { text: '打开画布' }), iconEl('arrow-right')], { size: 'sm', title: '在工作台打开项目', onClick: async () => { try { const opened = await window.stonemarkDesktop.openRegistered(item.workspaceId); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); navigate('/workbench'); } catch { window.stonemarkReviewMessage?.('项目暂时无法打开。影响：当前画布不会切换。下一步：重新定位后再试。'); } } });
      const openDir = item.directory && typeof window.stonemarkDesktop?.openExportFolder === 'function'
        ? h('button', {
          type: 'button',
          class: 'c-iconbtn',
          title: '打开源目录',
          'aria-label': '打开源目录',
          onclick: () => void Promise.resolve(window.stonemarkDesktop.openExportFolder(item.directory)).catch(() => toast('无法打开源目录，请检查目录是否仍可访问。', { tone: 'error' })),
        }, [iconEl('folder')])
        : null;
      const manage = button([iconEl('settings'), h('span', { text: '管理' })], { size: 'sm', class: 'c-ghost', title: '管理项目页面与默认设置', onClick: () => navigate(`/projects/manage?workspace=${encodeURIComponent(item.workspaceId)}`) });
      const relocation = item.state !== 'available' ? status('需要重新定位', 'draft') : null;
      grid.append(card([h('div', { class: 'c-project-summary' }, body), h('div', { class: 'c-project-actions' }, [open, openDir, manage].filter(Boolean)), relocation], { class: 'c-project-card' }));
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
  } catch { grid.append(h('div', { class: 'c-empty', role: 'alert' }, [h('h2', { text: '项目列表读取失败' }), h('p', { text: '影响：项目统计暂时不可见。下一步：检查工作区服务后重试。' }), button('重新加载', { onClick: () => navigate('/projects') })])); }
}
