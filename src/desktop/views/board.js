import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { formatProjectDisplayName, formatRevisionLabel, pageLabel } from '../ui/labels.js';
import { priority, quietEmpty, searchInput, confirmDeleteDrafts, formatDeleteDraftsToast, toast, getDefaultAIHost, hostSelectControl } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';

const columns = [
  { label: '待提交', statuses: ['draft', 'returned', 'needsRelocation', 'continuable'] },
  { label: 'AI 处理中', statuses: ['unclaimed', 'processing', 'waitingRevision'] },
  { label: '待验收', statuses: ['readyForReview'] },
  { label: '已通过', statuses: ['passed'] },
];

export async function mountBoard(root, params, ctx) {
  const api = window.stonemarkDesktop;
  const isGlobalCapable = typeof api?.listGlobalIssues === 'function';
  const items = [];
  let projects = [];
  const selected = new Set();
  let loading = true;
  let loadError = '';
  let query = '';
  let selectedWorkspaceId = ctx.search?.get?.('workspace') || params?.workspaceId || '';
  let filter = '全部状态';
  let owner = '所有负责人';
  let sortBy = '更新时间';
  let page = 0;
  let view = ctx.search?.get?.('view') === 'list' ? 'list' : 'board';
  const highlightedIssue = ctx.search?.get?.('passed');
  let currentDialog = null;
  let currentDialogReviewId = null;
  let closeCurrentDialog = null;
  const activeCatalog = () => window.stonemarkViewBridge?.snapshot?.()?.index || {};
  const itemProjectName = (item) => {
    const raw = item.projectName
      || projects.find((p) => p.workspaceId === item.workspaceId)?.projectName
      || projects.find((p) => p.workspaceId === item.workspaceId)?.name
      || '';
    return raw ? formatProjectDisplayName(raw) : '';
  };
  const itemPageLabel = (item) => {
    const activeWid = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    const cat = (!item.workspaceId || item.workspaceId === activeWid) ? activeCatalog() : {};
    return pageLabel(item.draft?.relocation?.path || item.draft?.evidence?.path, cat);
  };
  const itemPriority = (item) => ({ blocking: ['高', 'high'], high: ['高', 'high'], low: ['低', 'low'], normal: ['中', 'medium'] }[item.draft?.fields?.severity] || ['中', 'medium']);
  const itemEvidenceCount = (item) => {
    const base = item.draft?.evidence?.screenshot || item.draft?.evidence?.evidenceId ? 1 : 0;
    const extras = item.draft?.attachments?.length || 0;
    return base + extras;
  };
  let selectedHost = getDefaultAIHost();

  const ensureWorkspaceActive = async (workspaceId) => {
    if (!workspaceId) return true;
    const currentWid = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    if (currentWid === workspaceId) return true;
    if (typeof api?.openRegistered !== 'function') return true;
    const opened = await api.openRegistered(workspaceId);
    if (opened) {
      await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
    }
    return true;
  };

  const host = h('div', { class: 'c-issues' });
  root.replaceChildren(host);
  const head = h('header', { class: 'c-page-head c-action-head c-board-head' }, [
    h('h1', { text: '问题看板' }),
  ]);
  host.append(head);

  const buildLoadErrorCard = () => h('div', { class: 'c-empty c-error-card', role: 'alert', dataset: { boardLoadError: '' } }, [
    h('h2', { text: '问题看板读取失败' }),
    h('p', { text: loadError || '工作区服务暂不可用，请重新加载或查看服务诊断。' }),
    h('div', { class: 'c-actions' }, [
      h('button', {
        class: 'c-btn c-primary',
        type: 'button',
        dataset: { boardRetry: '' },
        onclick: async () => {
          const retryFn = api?.retryConnection || api?.retry;
          if (typeof retryFn === 'function') {
            try { await retryFn(); } catch { /* 继续重新拉取 */ }
          }
          await readAll();
        },
      }, [iconEl('refresh'), h('span', { text: '重新加载' })]),
      h('button', {
        class: 'c-btn',
        type: 'button',
        dataset: { boardDiagnostics: '' },
        onclick: () => navigate('/settings?tab=diagnostics'),
      }, [iconEl('settings'), h('span', { text: '查看服务诊断' })]),
    ]),
  ]);

  const errorHost = h('div', { class: 'c-quiet-empty-stage', hidden: true });

  const tools = h('div', { class: 'c-board-tools' });
  const projectFilter = h('select', {
    class: 'c-input c-project-filter-select',
    'aria-label': '按项目筛选',
    title: '按所属项目筛选问题',
    dataset: { boardProjectFilter: '' },
    hidden: !isGlobalCapable,
    onchange: (event) => {
      selectedWorkspaceId = event.target.value || '';
      page = 0;
      render();
    },
  });
  const searchBox = searchInput({
    placeholder: '搜索问题、项目或页面…',
    ariaLabel: '搜索问题或页面',
    className: 'c-board-search',
    onInput: (val) => { query = val; page = 0; render(); },
  });
  const statusFilter = makeSelect('问题状态', ['全部状态', ...new Set(columns.flatMap(column => [column.label, ...column.statuses.map(status => statusText[status])]))], value => { filter = value; page = 0; render(); });
  const ownerFilter = makeSelect('负责人', ['所有负责人', '本机', 'AI'], value => { owner = value; page = 0; render(); });
  const sortFilter = makeSelect('排序方式', ['更新时间', '创建时间'], value => { sortBy = value; render(); });
  const viewToggle = h('div', { class: 'c-viewseg', role: 'group', 'aria-label': '显示方式' });
  const boardButton = h('button', {
    type: 'button',
    'aria-label': '看板视图',
    'data-tooltip': '看板视图',
    'aria-pressed': 'true',
    dataset: { boardView: 'board' },
    onclick: () => setView('board'),
  }, [iconEl('board')]);
  const listButton = h('button', {
    type: 'button',
    'aria-label': '列表视图',
    'data-tooltip': '列表视图',
    'aria-pressed': 'false',
    dataset: { boardView: 'list' },
    onclick: () => setView('list'),
  }, [iconEl('list')]);
  viewToggle.append(boardButton, listButton);
  const refreshButton = h('button', {
    class: 'c-iconbtn c-icon-tool c-icon-tool-outlined c-board-refresh-btn',
    type: 'button',
    'data-tooltip': '刷新问题状态',
    'aria-label': '刷新问题状态',
    dataset: { boardRefresh: '' },
    onclick: () => void readAll(),
  }, [iconEl('refresh')]);
  const batchButton = h('button', {
    class: 'c-icon-tool c-icon-tool-outlined c-board-batch-btn',
    type: 'button',
    'data-tooltip': '批量选择',
    'aria-label': '批量选择',
    'aria-pressed': 'false',
    dataset: { boardBatchToggle: '' },
    onclick: () => { host.classList.toggle('c-batch', !host.classList.contains('c-batch')); render(); },
  }, [iconEl('list-checks')]);

  const handleCreateAnnotate = async () => {
    if (isGlobalCapable) {
      const targetWid = selectedWorkspaceId
        || window.stonemarkViewBridge?.snapshot?.()?.workspaceId
        || (projects.length === 1 ? projects[0].workspaceId : '');
      if (!targetWid) {
        if (!projects.length) {
          toast('当前尚未关联项目，请先在「项目」页打开本地目录或体验示例项目。');
          navigate('/projects');
          return;
        }
        toast('请先在上方筛选目标项目，或在「项目」页打开具体项目后再新建标注。');
        projectFilter.focus?.();
        return;
      }
      try {
        await ensureWorkspaceActive(targetWid);
      } catch {
        toast('切换到目标项目失败，请检查项目目录是否可用。', { tone: 'error' });
        return;
      }
    } else if (!window.stonemarkViewBridge?.snapshot?.()?.workspaceId) {
      toast('当前尚未打开项目，请先前往「项目」页选择项目。');
      navigate('/projects');
      return;
    }
    navigate('/workbench/annotate');
  };

  const createButton = h('button', { class: 'c-btn c-primary c-board-create', type: 'button', 'data-tooltip': '在画布中新建问题标注', onclick: () => void handleCreateAnnotate() }, [iconEl('plus'), h('span', { text: '新建标注' })]);
  const headActions = h('div', { class: 'c-actions' }, [refreshButton, batchButton, createButton]);
  head.append(headActions);
  tools.append(projectFilter, searchBox, statusFilter, ownerFilter, sortFilter, viewToggle);
  host.append(errorHost, tools);

  const boardHost = h('div', { class: 'c-board' });
  const listHost = h('div', { class: 'c-lista' });
  const pager = h('div', { class: 'c-pager' });
  const batchbar = h('div', { class: 'c-batchbar', hidden: true });
  const count = h('b', { text: '0' });
  const passButton = h('button', { class: 'c-btn', type: 'button', 'data-tooltip': '批量通过选中的待验收问题', onclick: () => void passSelected() }, [iconEl('check'), h('span', { text: '批量通过' })]);
  const hostSelect = hostSelectControl({ value: selectedHost, onChange: (next) => { selectedHost = next; } });
  const handoffButton = h('button', { class: 'c-btn', type: 'button', 'data-tooltip': '打包选中问题交给 AI 处理', onclick: () => void handoffSelected() }, [iconEl('sparkles'), h('span', { text: '一起交给 AI' })]);
  const deleteDraftsButton = h('button', { class: 'c-btn c-danger-subtle', type: 'button', dataset: { batchDeleteDrafts: '' }, onclick: (event) => void deleteSelectedDrafts(event.currentTarget) }, [iconEl('trash'), h('span', { text: '删除草稿' })]);
  const clearButton = h('button', {
    class: 'c-icon-tool c-icon-tool-sm',
    type: 'button',
    'data-tooltip': '退出批量选择',
    'aria-label': '退出批量选择',
    dataset: { batchCancel: '' },
    onclick: () => { selected.clear(); host.classList.remove('c-batch'); render(); },
  }, [iconEl('close')]);
  batchbar.append(h('span', {}, ['已选 ', count, ' 条']), passButton, hostSelect, handoffButton, deleteDraftsButton, clearButton);
  host.append(boardHost, listHost, pager, batchbar);
  const statusMessage = h('p', { class: 'c-error', role: 'status', hidden: true });
  host.append(statusMessage);

  function makeSelect(label, options, change) {
    const select = h('select', { class: 'c-input', 'aria-label': label, onchange: event => change(event.target.value) });
    for (const option of options) select.append(h('option', { value: option, text: option }));
    return select;
  }

  function syncProjectFilterOptions() {
    if (!isGlobalCapable) {
      projectFilter.hidden = true;
      return;
    }
    projectFilter.hidden = false;
    const validIds = new Set(projects.map((p) => p.workspaceId));
    if (selectedWorkspaceId && validIds.size > 0 && !validIds.has(selectedWorkspaceId)) {
      selectedWorkspaceId = '';
    }
    const opts = [
      h('option', { value: '', text: `全部项目（${projects.length}）`, selected: !selectedWorkspaceId }),
      ...projects.map((proj) => {
        const display = formatProjectDisplayName(proj.projectName || proj.name || '未命名项目');
        return h('option', { value: proj.workspaceId, text: display, selected: proj.workspaceId === selectedWorkspaceId });
      }),
    ];
    projectFilter.replaceChildren(...opts);
    projectFilter.value = selectedWorkspaceId;
  }

  function setView(next) {
    view = next;
    boardButton.setAttribute('aria-pressed', String(view === 'board'));
    listButton.setAttribute('aria-pressed', String(view === 'list'));
    render();
  }

  function filteredItems() {
    const normalized = query.trim().toLocaleLowerCase('zh-CN');
    return items.filter(item => {
      if (selectedWorkspaceId && item.workspaceId && item.workspaceId !== selectedWorkspaceId) return false;
      const status = item.status;
      const column = columns.find(group => group.statuses.includes(status))?.label;
      const statusMatches = filter === '全部状态' || filter === column || filter === statusText[status];
      const ownerMatches = owner === '所有负责人' || (owner === 'AI' ? ['unclaimed', 'processing', 'waitingRevision'].includes(status) : !['unclaimed', 'processing', 'waitingRevision'].includes(status));
      const text = `${item.draft?.fields?.expected || ''} ${itemPageLabel(item)} ${itemProjectName(item)}`.toLocaleLowerCase('zh-CN');
      return statusMatches && ownerMatches && text.includes(normalized);
    }).sort((a, b) => sortBy === '更新时间'
      ? String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      : String(b.draft?.createdAt || '').localeCompare(String(a.draft?.createdAt || '')));
  }

  function toggleSelected(item) {
    if (selected.has(item.reviewId)) selected.delete(item.reviewId);
    else selected.add(item.reviewId);
    render();
  }

  function navigateWithItemWorkspace(item, targetPath) {
    const currentWid = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    if (!item?.workspaceId || item.workspaceId === currentWid || typeof api?.openRegistered !== 'function') {
      navigate(targetPath);
      return;
    }
    void ensureWorkspaceActive(item.workspaceId)
      .then(() => navigate(targetPath))
      .catch(() => {
        toast('切换到问题所属项目失败，请检查项目目录是否可用。', { tone: 'error' });
      });
  }

  function card(item) {
    const article = h('article', {
      class: `c-icard${selected.has(item.reviewId) ? ' c-selected' : ''}${highlightedIssue === item.reviewId ? ' c-on' : ''}`,
      dataset: { reviewId: item.reviewId, ...(item.workspaceId ? { workspaceId: item.workspaceId } : {}) },
    });
    const checkbox = h('input', { class: 'c-pick', type: 'checkbox', checked: selected.has(item.reviewId), 'aria-label': `选择问题：${item.draft.fields.expected}`, onchange: () => toggleSelected(item) });
    const projName = itemProjectName(item);
    const projectBadge = projName
      ? h('div', { class: 'c-icard-project-row' }, [
        h('button', {
          type: 'button',
          class: 'c-project-tag',
          title: `仅看「${projName}」的问题`,
          dataset: { issueProjectTag: item.workspaceId || '' },
          onclick: (event) => {
            event.stopPropagation();
            if (isGlobalCapable && item.workspaceId) {
              selectedWorkspaceId = selectedWorkspaceId === item.workspaceId ? '' : item.workspaceId;
              syncProjectFilterOptions();
              page = 0;
              render();
            }
          },
        }, [h('span', { class: 'c-project-tag-dot', 'aria-hidden': 'true' }), h('span', { text: projName })]),
      ])
      : null;
    const title = h('button', { class: 'c-t', type: 'button', text: item.draft.fields.expected, onclick: () => host.classList.contains('c-batch') ? toggleSelected(item) : void openDrawer(item) });
    const [priorityText, priorityLevel] = itemPriority(item);
    const ownerLabel = ['unclaimed', 'processing', 'waitingRevision'].includes(item.status) ? 'AI' : '本机';
    const meta = h('div', { class: 'c-m' }, [h('span', { text: itemPageLabel(item) }), h('span', { text: new Date(item.updatedAt).toLocaleDateString('zh-CN') })]);
    const evidenceCount = itemEvidenceCount(item);
    const quickCompare = item.status === 'readyForReview'
      ? h('button', {
        class: 'c-btn c-sm c-icard-compare',
        type: 'button',
        dataset: { cardCompare: item.reviewId },
        onclick: (event) => {
          event.stopPropagation();
          navigateWithItemWorkspace(item, `/issues/${encodeURIComponent(item.reviewId)}/compare${item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : ''}`);
        },
      }, [iconEl('compare'), h('span', { text: '对比验收' })])
      : null;
    const details = h('div', { class: 'c-card-details' }, [
      priority(priorityText, priorityLevel),
      h('span', { class: 'c-evidence-count', text: evidenceCount > 0 ? `截图 ${evidenceCount}` : '暂无截图' }),
      quickCompare,
      h('span', { class: 'c-owner-avatar', title: `负责人：${ownerLabel}`, text: ownerLabel === 'AI' ? 'AI' : '本' }),
    ]);
    article.append(checkbox, projectBadge, title, meta, details);
    return article;
  }

  function renderBoard(filtered) {
    boardHost.replaceChildren();
    for (const group of columns) {
      const col = h('section', { class: `c-col${group.label === '已通过' ? ' c-done' : ''}` });
      const content = filtered.filter(item => group.statuses.includes(item.status));
      col.append(h('header', { class: 'c-col-h' }, [h('span', { class: 'c-d', 'aria-hidden': 'true' }), h('strong', { class: 'c-n', text: group.label }), h('span', { class: 'c-c', text: String(content.length) })]));
      const cards = h('div', { class: 'c-cards' });
      for (const item of content) cards.append(card(item));
      if (!content.length) cards.append(h('div', { class: 'c-board-slot-empty', dataset: { boardColumnEmpty: group.label } }, [h('span', { text: '暂无记录' })]));
      col.append(cards);
      boardHost.append(col);
    }
  }

  function renderList(filtered) {
    listHost.replaceChildren();
    const showProjectCol = isGlobalCapable || items.some((item) => Boolean(item.projectName));
    const cols = showProjectCol
      ? ['选择', '问题', '所属项目', '页面', '优先级', '截图', '状态', '负责人', '更新时间']
      : ['选择', '问题', '页面', '优先级', '截图', '状态', '负责人', '更新时间'];
    const table = h('table', { class: 'c-table' });
    table.append(h('thead', {}, h('tr', {}, cols.map(label => h('th', { scope: 'col', text: label })))));
    const body = h('tbody');
    const pageItems = filtered.slice(page * 20, page * 20 + 20);
    if (!pageItems.length) {
      const emptyRow = h('tr', { class: 'c-list-empty-row' }, h('td', { colSpan: String(cols.length), class: 'c-list-empty-cell' }, quietEmpty({
        icon: 'board',
        title: items.length ? '没有匹配筛选条件的记录' : '暂无记录',
        description: items.length ? '尝试清空搜索词或切换项目、状态筛选条件。' : '进入项目工作台标注问题后，会汇总显示在这里。',
        compact: true,
        className: 'c-list-empty',
        dataset: { boardListEmpty: '' },
      })));
      body.append(emptyRow);
    }
    for (const item of pageItems) {
      const row = h('tr', { class: selected.has(item.reviewId) ? 'c-selected' : '' });
      const selectCell = h('td');
      selectCell.append(h('input', { type: 'checkbox', checked: selected.has(item.reviewId), 'aria-label': `选择问题：${item.draft.fields.expected}`, onchange: () => toggleSelected(item) }));
      const titleCell = h('td');
      titleCell.append(h('button', { class: 'c-link', type: 'button', text: item.draft.fields.expected, onclick: () => host.classList.contains('c-batch') ? toggleSelected(item) : void openDrawer(item) }));
      const [priorityText, priorityLevel] = itemPriority(item);
      const pageCell = h('td', { text: itemPageLabel(item) });
      const ownerLabel = ['unclaimed', 'processing', 'waitingRevision'].includes(item.status) ? 'AI' : '本机';
      const priorityCell = h('td'); priorityCell.append(priority(priorityText, priorityLevel));
      const evidenceCount = itemEvidenceCount(item);
      const cells = [selectCell, titleCell];
      if (showProjectCol) {
        const projCell = h('td');
        const pName = itemProjectName(item) || '—';
        projCell.append(h('span', { class: 'c-project-tag', text: pName }));
        cells.push(projCell);
      }
      cells.push(
        pageCell,
        priorityCell,
        h('td', { text: evidenceCount > 0 ? `截图 ${evidenceCount}` : '暂无截图' }),
        h('td', { text: statusText[item.status] || '待处理' }),
        h('td', { text: ownerLabel }),
        h('td', { text: new Date(item.updatedAt).toLocaleString('zh-CN') }),
      );
      row.append(...cells);
      body.append(row);
    }
    table.append(body);
    listHost.append(table);
  }

  function render() {
    syncProjectFilterOptions();
    if (!loading && loadError && !items.length && !projects.length) {
      errorHost.hidden = false;
      errorHost.replaceChildren(buildLoadErrorCard());
      headActions.hidden = true;
      tools.hidden = true;
      boardHost.hidden = true;
      listHost.hidden = true;
      pager.hidden = true;
      batchbar.hidden = true;
      return;
    }
    errorHost.hidden = true;
    errorHost.replaceChildren();
    headActions.hidden = false;
    tools.hidden = false;
    const filtered = filteredItems();
    const totalPages = Math.max(1, Math.ceil(filtered.length / 20));
    if (page >= totalPages) page = totalPages - 1;
    boardHost.hidden = view !== 'board';
    listHost.hidden = view !== 'list';
    if (loading && !items.length) {
      if (view === 'board') renderSkeleton();
      else renderListSkeleton();
    }
    else if (view === 'board') renderBoard(filtered);
    else renderList(filtered);
    pager.hidden = view !== 'list';
    pager.replaceChildren(h('span', { text: `第 ${page + 1} / ${totalPages} 页 · 共 ${filtered.length} 条` }));
    const previous = h('button', { class: 'c-btn c-sm', type: 'button', disabled: page === 0, onclick: () => { page -= 1; render(); } }, [iconEl('chevron-left'), h('span', { text: '上一页' })]);
    const next = h('button', { class: 'c-btn c-sm', type: 'button', disabled: page + 1 >= totalPages, onclick: () => { page += 1; render(); } }, [h('span', { text: '下一页' }), iconEl('chevron-right')]);
    pager.append(previous, next);
    batchbar.hidden = !host.classList.contains('c-batch');
    count.textContent = String(selected.size);
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    const selectedDrafts = selectedItems.filter(item => item.status === 'draft');
    passButton.disabled = !selectedItems.some(item => item.status === 'readyForReview');
    handoffButton.disabled = !selectedItems.some(item => ['draft', 'returned'].includes(item.status));
    deleteDraftsButton.disabled = selectedDrafts.length === 0;
    const deleteTip = selectedDrafts.length === 0 ? '仅待提交草稿可删除' : `删除选中的 ${selectedDrafts.length} 条草稿`;
    deleteDraftsButton.setAttribute('data-tooltip', deleteTip);
    deleteDraftsButton.removeAttribute?.('title');
    const inBatch = host.classList.contains('c-batch');
    const batchTip = inBatch ? '结束批量选择' : '批量选择';
    batchButton.classList.toggle('c-on', inBatch);
    batchButton.setAttribute('aria-pressed', String(inBatch));
    batchButton.setAttribute('aria-label', batchTip);
    batchButton.setAttribute('data-tooltip', batchTip);
  }

  function renderSkeleton() {
    boardHost.replaceChildren();
    for (const group of columns) {
      const col = h('section', { class: 'c-col' });
      col.append(h('header', { class: 'c-col-h' }, h('strong', { class: 'c-n', text: group.label })));
      const cards = h('div', { class: 'c-cards' });
      for (let index = 0; index < 3; index += 1) cards.append(h('div', { class: 'c-sk', style: { height: '66px' }, 'aria-hidden': 'true' }));
      col.append(cards);
      boardHost.append(col);
    }
  }

  function renderListSkeleton() {
    listHost.replaceChildren();
    const table = h('table', { class: 'c-table' });
    const body = h('tbody');
    for (let index = 0; index < 5; index += 1) body.append(h('tr', {}, h('td', { colSpan: isGlobalCapable ? '9' : '8' }, h('div', { class: 'c-sk', style: { height: '18px' }, 'aria-hidden': 'true' }))));
    table.append(body);
    listHost.append(table);
  }

  async function readAll() {
    loading = true;
    loadError = '';
    statusMessage.hidden = true;
    if (isGlobalCapable) {
      try {
        const res = await api.listGlobalIssues();
        if (!ctx.isCurrent() || ctx.signal?.aborted) return;
        if (res?.serviceError) {
          loadError = String(res.serviceError);
          projects = Array.isArray(res.projects) ? res.projects : [];
          items.length = 0;
          if (projects.length > 0) showMessage(loadError);
        } else {
          projects = Array.isArray(res?.projects) ? res.projects : [];
          const nextItems = Array.isArray(res?.items) ? res.items : [];
          items.length = 0;
          items.push(...nextItems);
          const validIds = new Set(items.map(item => item.reviewId));
          for (const id of [...selected]) if (!validIds.has(id)) selected.delete(id);
        }
      } catch (err) {
        loadError = String(err?.message || '问题清单读取失败，请重试。');
        if (items.length || projects.length) showMessage('问题清单读取失败，请重试。');
      } finally {
        loading = false;
        if (ctx.isCurrent()) render();
      }
      return;
    }

    const snapshot = window.stonemarkViewBridge?.snapshot?.();
    if (snapshot?.context?.kind !== 'workspace' || !snapshot.workspaceId) {
      items.length = 0;
      loading = false;
      render();
      return;
    }
    const nextItems = [];
    let nextOffset = 0;
    try {
      while (nextOffset !== null) {
        if (!ctx.isCurrent() || ctx.signal?.aborted) return;
        const result = await api.listFeedbackIssues(null, nextOffset);
        if (!ctx.isCurrent() || ctx.signal?.aborted) return;
        nextItems.push(...(result.items || []));
        const candidate = result.nextOffset;
        if (candidate === null || candidate === undefined || candidate <= nextOffset) break;
        nextOffset = candidate;
      }
      items.length = 0;
      items.push(...nextItems);
      const validIds = new Set(items.map(item => item.reviewId));
      for (const id of [...selected]) if (!validIds.has(id)) selected.delete(id);
    } catch {
      showMessage('问题清单读取失败，请重试。');
    } finally {
      loading = false;
      if (ctx.isCurrent()) render();
    }
  }

  function showMessage(message) {
    statusMessage.textContent = message;
    statusMessage.hidden = false;
  }

  async function passSelected() {
    const targets = items.filter(item => selected.has(item.reviewId) && item.status === 'readyForReview');
    if (!targets.length) return;
    passButton.disabled = true;
    try {
      for (const item of targets) {
        await ensureWorkspaceActive(item.workspaceId);
        await api.decideFeedbackIssue(item.reviewId, item.reviewRevisionId, 'pass', '人工验收通过', item.batchId);
      }
      selected.clear();
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      navigate(`/board?passed=${encodeURIComponent(targets.at(-1)?.reviewId || '')}${selectedWorkspaceId ? `&workspace=${encodeURIComponent(selectedWorkspaceId)}` : ''}`);
    } catch {
      showMessage('批量验收未能全部完成，请刷新状态后重试。');
      passButton.disabled = false;
    }
  }

  async function handoffSelected() {
    const targets = items.filter(item => selected.has(item.reviewId) && ['draft', 'returned'].includes(item.status));
    if (!targets.length) return;
    const distinctWorkspaces = new Set(targets.map((item) => item.workspaceId).filter(Boolean));
    if (distinctWorkspaces.size > 1) {
      toast('交接批次仅支持同一项目的问题，请先按项目筛选后再提交。', { tone: 'error' });
      return;
    }
    handoffButton.disabled = true;
    try {
      const targetWid = [...distinctWorkspaces][0];
      if (targetWid) await ensureWorkspaceActive(targetWid);
      const result = await api.createFeedbackBatch({ requestId: crypto.randomUUID(), host: selectedHost, items: targets.map(item => ({ reviewId: item.reviewId, version: item.draft.version })) });
      if (ctx.isCurrent()) navigate(`/handoff?batch=${encodeURIComponent(result.batchId)}`);
    } catch {
      showMessage('交给 AI 失败，请检查所选问题状态后重试。');
      handoffButton.disabled = false;
    }
  }

  async function deleteSelectedDrafts(trigger) {
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    const draftItems = selectedItems.filter(item => item.status === 'draft');
    if (!draftItems.length) return;
    const preSkippedCount = selectedItems.length - draftItems.length;
    const confirmed = await confirmDeleteDrafts({
      count: draftItems.length,
      skippedCount: preSkippedCount,
      batch: true,
      trigger,
    });
    if (!confirmed || !ctx.isCurrent()) return;
    deleteDraftsButton.disabled = true;
    try {
      const grouped = new Map();
      for (const item of draftItems) {
        const key = item.workspaceId || '__current__';
        const list = grouped.get(key) || [];
        list.push(item.reviewId);
        grouped.set(key, list);
      }
      const deletedIds = [];
      let backendSkipped = 0;
      for (const [wid, reviewIds] of grouped.entries()) {
        if (wid !== '__current__') await ensureWorkspaceActive(wid);
        const res = await api.deleteReviewDrafts({ reviewIds });
        deletedIds.push(...(res?.deletedIds || []));
        backendSkipped += res?.skippedIds?.length || 0;
      }
      const totalSkipped = preSkippedCount + backendSkipped;
      for (const id of deletedIds) selected.delete(id);
      if (currentDialog && currentDialogReviewId && deletedIds.includes(currentDialogReviewId)) {
        closeCurrentDialog?.();
      }
      await readAll();
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      await window.stonemarkReview?.refresh?.();
      toast(formatDeleteDraftsToast(deletedIds.length, totalSkipped));
    } catch {
      showMessage('删除草稿失败，请稍后重试。');
      toast('删除草稿失败，请稍后重试。', { tone: 'error' });
      render();
    }
  }

  async function openDrawer(item) {
    const previousFocus = document.activeElement;
    const dialog = h('dialog', { class: 'c-qd c-dialog-unified', 'aria-label': '问题快捷查看' });
    let removeCleanup = () => {};
    const close = () => {
      removeCleanup();
      if (dialog.open) dialog.close();
      dialog.remove();
      if (currentDialog === dialog) {
        currentDialog = null;
        currentDialogReviewId = null;
        closeCurrentDialog = null;
      }
      createButton.classList.add('c-primary');
      if (previousFocus?.isConnected) previousFocus?.focus?.();
    };
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('close', close, { once: true });
    const projName = itemProjectName(item);
    const statusLabel = item.reviewRevisionId
      ? `${statusText[item.status] || '问题'} · ${formatRevisionLabel(item.reviewRevisionId)}`
      : (statusText[item.status] || '问题');
    const drawerStatusLine = projName ? `${projName} · ${statusLabel}` : statusLabel;
    dialog.append(h('header', { class: 'c-qd-h' }, [h('span', { text: drawerStatusLine }), h('h2', { text: item.draft.fields.expected })]));
    const body = h('div', { class: 'c-qd-b' });
    body.append(h('h3', { text: '期望' }), h('p', { text: item.draft.fields.expected }), h('h3', { text: '原来' }), h('p', { text: item.draft.fields.actual || '未提供' }), h('h3', { text: '截图' }));
    const footer = h('footer', { class: 'c-qd-f' });
    const actionsGroup = h('div', { class: 'c-qd-actions' });
    const detailUrl = `/issues/${encodeURIComponent(item.reviewId)}${item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : ''}`;
    const compareUrl = `/issues/${encodeURIComponent(item.reviewId)}/compare${item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : ''}`;

    if (item.status === 'draft') {
      const deleteBtn = h('button', {
        class: 'c-btn c-ghost c-danger-text c-qd-delete',
        type: 'button',
        title: '删除草稿',
        dataset: { drawerDeleteDraft: item.reviewId },
        onclick: async (event) => {
          const trigger = event.currentTarget;
          const confirmed = await confirmDeleteDrafts({ count: 1, trigger });
          if (!confirmed || !ctx.isCurrent()) return;
          deleteBtn.disabled = true;
          try {
            await ensureWorkspaceActive(item.workspaceId);
            const res = await api.deleteReviewDrafts({ reviewIds: [item.reviewId] });
            const deletedIds = res?.deletedIds || [];
            const skippedIds = res?.skippedIds || [];
            for (const id of deletedIds) selected.delete(id);
            close();
            await readAll();
            window.dispatchEvent(new Event('stonemark:issues-updated'));
            await window.stonemarkReview?.refresh?.();
            toast(formatDeleteDraftsToast(deletedIds.length, skippedIds.length));
          } catch {
            if (deleteBtn.isConnected) deleteBtn.disabled = false;
            showMessage('删除草稿失败，请稍后重试。');
            toast('删除草稿失败，请稍后重试。', { tone: 'error' });
          }
        },
      }, [iconEl('trash'), h('span', { text: '删除草稿' })]);
      footer.append(deleteBtn);
    }

    const closeBtn = h('button', { class: 'c-btn c-ghost', type: 'button', text: '关闭', onclick: close });
    const detail = h('button', {
      class: 'c-btn',
      type: 'button',
      title: '查看完整问题详情',
      dataset: { drawerDetail: item.reviewId },
      onclick: () => {
        close();
        navigateWithItemWorkspace(item, detailUrl);
      },
    }, [iconEl('external'), h('span', { text: '查看详情' })]);
    actionsGroup.append(closeBtn);

    if (item.status === 'draft' || item.status === 'returned') {
      const locateBtn = h('button', {
        class: `c-btn c-qd-locate${item.status === 'draft' ? ' c-primary' : ''}`,
        type: 'button',
        title: '返回画布定位该问题',
        dataset: { drawerLocate: item.reviewId },
        onclick: async () => {
          locateBtn.disabled = true;
          try {
            await ensureWorkspaceActive(item.workspaceId);
            if (typeof api.locateReviewDraft === 'function') {
              await api.locateReviewDraft(item.reviewId);
            }
            close();
            navigate('/workbench');
          } catch {
            if (locateBtn.isConnected) locateBtn.disabled = false;
            toast('无法定位到原始画布，可前往详情查看现场。', { tone: 'error' });
          }
        },
      }, [iconEl('locate'), h('span', { text: '去画布定位' })]);
      actionsGroup.append(detail, locateBtn);
    } else if (item.status === 'readyForReview') {
      const compareBtn = h('button', {
        class: 'c-btn c-qd-compare',
        type: 'button',
        title: '进入卷帘对比验收',
        dataset: { drawerCompare: item.reviewId },
        onclick: () => {
          close();
          navigateWithItemWorkspace(item, compareUrl);
        },
      }, [iconEl('compare'), h('span', { text: '对比验收' })]);
      const quickPassBtn = h('button', {
        class: 'c-btn c-primary c-qd-pass',
        type: 'button',
        title: '直接通过验收',
        dataset: { drawerPass: item.reviewId },
        disabled: !item.reviewRevisionId,
        onclick: async () => {
          if (!item.reviewRevisionId) return;
          quickPassBtn.disabled = true;
          compareBtn.disabled = true;
          try {
            await ensureWorkspaceActive(item.workspaceId);
            await api.decideFeedbackIssue(item.reviewId, item.reviewRevisionId, 'pass', '人工验收通过', item.batchId);
            close();
            await readAll();
            window.dispatchEvent(new Event('stonemark:issues-updated'));
            await window.stonemarkReview?.refresh?.();
            toast('已验收通过');
          } catch {
            if (quickPassBtn.isConnected) {
              quickPassBtn.disabled = false;
              compareBtn.disabled = false;
            }
            showMessage('一键验收未能保存，请刷新状态后重试。');
            toast('验收未能保存，请稍后重试。', { tone: 'error' });
          }
        },
      }, [iconEl('check'), h('span', { text: '一键验收通过' })]);
      actionsGroup.append(detail, compareBtn, quickPassBtn);
    } else {
      actionsGroup.append(detail);
    }

    footer.append(actionsGroup);
    dialog.append(body, footer);
    host.append(dialog);
    currentDialog = dialog;
    currentDialogReviewId = item.reviewId;
    closeCurrentDialog = close;
    createButton.classList.remove('c-primary');
    dialog.showModal();
    detail.focus();
    removeCleanup = ctx.cleanup(() => {
      if (dialog.open) dialog.close();
      dialog.remove();
      if (currentDialog === dialog) {
        currentDialog = null;
        currentDialogReviewId = null;
        closeCurrentDialog = null;
      }
    });
    try {
      await ensureWorkspaceActive(item.workspaceId);
      const evidence = await api.getFeedbackEvidence(item.reviewId, item.batchId || undefined);
      if (!ctx.isCurrent() || !dialog.isConnected || !evidence) return;
      body.append(h('img', { class: 'c-th-image', src: evidence, alt: '问题原始现场截图' }));
    } catch {
      if (ctx.isCurrent() && dialog.isConnected) body.append(h('p', { class: 'c-muted', text: '现场截图暂不可用。' }));
    }
  }

  ctx.cleanup?.(() => { if (currentDialog?.open) currentDialog.close(); currentDialog?.remove(); });
  render();
  void readAll();
}
