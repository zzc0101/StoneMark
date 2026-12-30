import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { formatProjectDisplayName, formatRevisionLabel, pageLabel } from '../ui/labels.js';
import { priority, quietEmpty, searchInput, confirmDeleteDrafts, formatDeleteDraftsToast, confirmArchivePassedIssues, formatArchivePassedToast, toast, getDefaultAIHost, hostSelectControl, enhanceSelect, closeAllDropdowns } from '../ui/components.js';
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
    dataset: { boardProjectFilter: '' },
    hidden: !isGlobalCapable,
    onchange: (event) => {
      selectedWorkspaceId = event.target.value || '';
      page = 0;
      render();
    },
  });
  const projectFilterDropdown = enhanceSelect(projectFilter, {
    size: 'md',
    className: 'c-project-filter-dropdown',
    tooltip: '按所属项目筛选问题',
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

  const handleCreateAnnotate = async () => {
    if (isGlobalCapable) {
      const targetWid = selectedWorkspaceId
        || window.stonemarkViewBridge?.snapshot?.()?.workspaceId
        || (projects.length === 1 ? projects[0].workspaceId : '');
      if (!targetWid) {
        if (!projects.length) {
          toast('当前尚未关联项目，请先在「项目」页打开本地目录。');
          navigate('/projects');
          return;
        }
        toast('请先在上方筛选目标项目，或在「项目」页打开具体项目后再新建标注。');
        projectFilterDropdown.focus?.();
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

  const handoffEntryButton = h('button', {
    class: 'c-btn c-board-handoff-btn',
    type: 'button',
    'data-tooltip': '查看各项目与各 AI 工具的交接进度',
    dataset: { boardHandoff: '' },
    onclick: () => {
      const targetUrl = selectedWorkspaceId
        ? `/handoff?workspace=${encodeURIComponent(selectedWorkspaceId)}`
        : '/handoff';
      navigate(targetUrl);
    },
  }, [iconEl('sparkles'), h('span', { text: 'AI 交接' })]);
  const createButton = h('button', { class: 'c-btn c-primary c-board-create', type: 'button', 'data-tooltip': '在画布中新建问题标注', onclick: () => void handleCreateAnnotate() }, [iconEl('plus'), h('span', { text: '新建标注' })]);
  const headActions = h('div', { class: 'c-actions' }, [refreshButton, handoffEntryButton, createButton]);
  head.append(headActions);
  tools.append(projectFilterDropdown, searchBox, statusFilter, ownerFilter, sortFilter, viewToggle);
  host.append(errorHost, tools);

  const boardHost = h('div', { class: 'c-board' });
  const listHost = h('div', { class: 'c-lista' });
  const pager = h('div', { class: 'c-pager' });
  const batchbar = h('div', { class: 'c-batchbar', hidden: true });
  const count = h('b', { text: '0' });
  const passButton = h('button', { class: 'c-btn', type: 'button', hidden: true, 'data-tooltip': '批量通过选中的待验收问题', onclick: () => void passSelected() }, [iconEl('check'), h('span', { text: '批量通过' })]);
  const batchCompareButton = h('button', {
    class: 'c-btn',
    type: 'button',
    hidden: true,
    'data-tooltip': '打开所选待验收问题的卷帘对比',
    dataset: { batchCompare: '' },
    onclick: () => openSelectedCompare(),
  }, [iconEl('compare'), h('span', { text: '对比验收' })]);

  const batchReturnPhrases = ['样式未生效', '间距偏差', '交互异常', '文案不符'];
  const batchReturnInput = h('textarea', {
    class: 'c-input c-return-input',
    rows: 2,
    placeholder: '请填写退回原因，或点选上方快捷短语…',
    'aria-label': '批量退回原因',
    dataset: { batchReturnInput: '' },
  });
  const batchReturnPopover = h('div', {
    class: 'c-return-popover c-batch-return-popover c-popover-surface',
    role: 'dialog',
    'aria-label': '批量退回修改原因',
    hidden: true,
  });
  const closeBatchReturnPopover = () => {
    if (batchReturnPopover.hidden) return;
    batchReturnPopover.hidden = true;
    batchReturnButton.setAttribute('aria-expanded', 'false');
  };
  const openBatchReturnPopover = () => {
    closeAllDropdowns();
    batchReturnPopover.hidden = false;
    batchReturnButton.setAttribute('aria-expanded', 'true');
    batchReturnInput.focus?.();
  };
  const batchReturnChips = h('div', { class: 'c-return-chips' }, batchReturnPhrases.map((phrase) => h('button', {
    class: 'c-return-chip',
    type: 'button',
    text: phrase,
    dataset: { batchReturnPhrase: phrase },
    onclick: () => {
      const current = batchReturnInput.value.trim();
      if (!current) batchReturnInput.value = phrase;
      else if (!current.includes(phrase)) batchReturnInput.value = `${current}；${phrase}`;
      batchReturnInput.focus?.();
    },
  })));
  const batchReturnConfirmBtn = h('button', {
    class: 'c-btn c-sm c-danger',
    type: 'button',
    text: '确认退回',
    dataset: { batchReturnConfirm: '' },
    onclick: () => void returnSelected(),
  });
  batchReturnPopover.append(
    h('div', { class: 'c-muted', text: '快捷退回原因' }),
    batchReturnChips,
    batchReturnInput,
    h('div', { class: 'c-return-actions' }, [
      h('button', { class: 'c-btn c-sm c-ghost', type: 'button', text: '取消', onclick: closeBatchReturnPopover }),
      batchReturnConfirmBtn,
    ]),
  );
  const batchReturnButton = h('button', {
    class: 'c-btn',
    type: 'button',
    'aria-expanded': 'false',
    'aria-haspopup': 'dialog',
    'data-tooltip': '批量退回选中的待验收问题',
    dataset: { batchReturn: '' },
    onclick: () => {
      if (batchReturnPopover.hidden) openBatchReturnPopover();
      else closeBatchReturnPopover();
    },
  }, [iconEl('undo'), h('span', { text: '批量退回' })]);
  const batchReturnAnchor = h('div', { class: 'c-return-anchor', hidden: true, dataset: { batchReturnAnchor: '' } }, [batchReturnButton, batchReturnPopover]);

  const batchHandoffViewButton = h('button', {
    class: 'c-btn',
    type: 'button',
    hidden: true,
    'data-tooltip': '打开所选问题关联的 AI 交接进度',
    dataset: { batchViewHandoff: '' },
    onclick: () => openSelectedHandoff(),
  }, [iconEl('sparkles'), h('span', { text: '查看 AI 交接' })]);
  const batchFinishAttemptButton = h('button', {
    class: 'c-btn',
    type: 'button',
    hidden: true,
    'data-tooltip': '结束当前进行中的 AI 处理尝试以便重新继续',
    dataset: { batchFinishAttempt: '' },
    onclick: () => void finishSelectedAttempts(),
  }, [iconEl('stop'), h('span', { text: '结束尝试' })]);
  const batchDeliveryButton = h('button', {
    class: 'c-btn',
    type: 'button',
    hidden: true,
    'data-tooltip': '前往交付与导出页生成原型或评审包',
    dataset: { batchDelivery: '' },
    onclick: () => openSelectedDelivery(),
  }, [iconEl('delivery'), h('span', { text: '前往交付' })]);
  const archivePassedButton = h('button', {
    class: 'c-btn c-danger-subtle',
    type: 'button',
    hidden: true,
    'data-tooltip': '将已通过问题从列表移除（保留历史统计与留痕）',
    dataset: { batchArchivePassed: '' },
    onclick: (event) => void archiveSelectedPassed(event.currentTarget),
  }, [iconEl('trash'), h('span', { text: '移出列表' })]);
  const batchCopySummaryButton = h('button', {
    class: 'c-btn',
    type: 'button',
    hidden: true,
    'data-tooltip': '复制所选问题的清单摘要到剪贴板',
    dataset: { batchCopySummary: '' },
    onclick: () => void copySelectedSummary(),
  }, [iconEl('copy'), h('span', { text: '复制摘要' })]);

  const hostSelect = hostSelectControl({ value: selectedHost, placement: 'top-start', onChange: (next) => { selectedHost = next; } });
  if (hostSelect.select) hostSelect.select.hidden = true;
  hostSelect.hidden = true;
  hostSelect.sync?.();
  const handoffButton = h('button', { class: 'c-btn', type: 'button', hidden: true, 'data-tooltip': '打包选中问题交给 AI 处理', onclick: () => void handoffSelected() }, [iconEl('sparkles'), h('span', { text: '一起交给 AI' })]);
  const deleteDraftsButton = h('button', { class: 'c-btn c-danger-subtle', type: 'button', hidden: true, dataset: { batchDeleteDrafts: '' }, onclick: (event) => void deleteSelectedDrafts(event.currentTarget) }, [iconEl('trash'), h('span', { text: '删除草稿' })]);
  const clearButton = h('button', {
    class: 'c-icon-tool c-icon-tool-sm',
    type: 'button',
    'data-tooltip': '清空选择',
    'aria-label': '清空选择',
    dataset: { batchCancel: '' },
    onclick: () => {
      selected.clear();
      closeBatchReturnPopover();
      syncSelectionUI();
    },
  }, [iconEl('close')]);
  batchbar.append(
    h('span', {}, ['已选 ', count, ' 条']),
    hostSelect,
    handoffButton,
    deleteDraftsButton,
    batchHandoffViewButton,
    batchFinishAttemptButton,
    passButton,
    batchCompareButton,
    batchReturnAnchor,
    batchDeliveryButton,
    archivePassedButton,
    batchCopySummaryButton,
    clearButton,
  );
  host.append(boardHost, listHost, pager, batchbar);
  const statusMessage = h('p', { class: 'c-error', role: 'status', hidden: true });
  host.append(statusMessage);

  const onBatchDocPointerDown = (event) => {
    if (batchReturnPopover.hidden) return;
    if (batchReturnAnchor.contains?.(event.target) || event.target === batchReturnAnchor || event.target === batchReturnButton) return;
    closeBatchReturnPopover();
  };
  const onBatchDocKeyDown = (event) => {
    if (event.key === 'Escape' && !batchReturnPopover.hidden) {
      event.preventDefault();
      closeBatchReturnPopover();
      batchReturnButton.focus?.();
    }
  };
  document.addEventListener('pointerdown', onBatchDocPointerDown);
  document.addEventListener('keydown', onBatchDocKeyDown);
  ctx.cleanup?.(() => {
    document.removeEventListener('pointerdown', onBatchDocPointerDown);
    document.removeEventListener('keydown', onBatchDocKeyDown);
    projectFilterDropdown.destroy?.();
    statusFilter.destroy?.();
    ownerFilter.destroy?.();
    sortFilter.destroy?.();
    hostSelect.destroy?.();
  });

  function makeSelect(label, options, change) {
    const select = h('select', { class: 'c-input', 'aria-label': label, onchange: event => change(event.target.value) });
    for (const option of options) select.append(h('option', { value: option, text: option }));
    if (options.length) select.value = options[0];
    return enhanceSelect(select, { size: 'md', className: 'c-board-filter-dropdown' });
  }

  function syncProjectFilterOptions() {
    if (!isGlobalCapable) {
      projectFilter.hidden = true;
      projectFilterDropdown.sync();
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
    projectFilterDropdown.sync();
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

  let lastRenderedPageIds = [];
  let lastRenderedColumnIds = new Map();

  function syncSelectionUI() {
    for (const cardEl of boardHost.querySelectorAll('.c-icard[data-review-id]')) {
      const id = cardEl.getAttribute('data-review-id');
      const isSelected = Boolean(id && selected.has(id));
      cardEl.classList.toggle('c-selected', isSelected);
      const box = cardEl.querySelector('.c-pick');
      if (box && box.checked !== isSelected) box.checked = isSelected;
    }
    for (const colCheck of boardHost.querySelectorAll('[data-board-col-select]')) {
      const colLabel = colCheck.getAttribute('data-board-col-select');
      const colIds = lastRenderedColumnIds.get(colLabel) || [];
      const colSelectedCount = colIds.filter((id) => selected.has(id)).length;
      const allColSelected = colIds.length > 0 && colSelectedCount === colIds.length;
      colCheck.checked = allColSelected;
      colCheck.disabled = colIds.length === 0;
      colCheck.indeterminate = colSelectedCount > 0 && !allColSelected;
    }
    for (const rowEl of listHost.querySelectorAll('tbody tr[data-review-id]')) {
      const id = rowEl.getAttribute('data-review-id');
      const isSelected = Boolean(id && selected.has(id));
      rowEl.classList.toggle('c-selected', isSelected);
      const box = rowEl.querySelector('.c-list-check');
      if (box && box.checked !== isSelected) box.checked = isSelected;
    }
    const selectAllInput = listHost.querySelector('[data-board-select-all]');
    if (selectAllInput) {
      const pageCount = lastRenderedPageIds.length;
      const pageSelectedCount = lastRenderedPageIds.filter((id) => selected.has(id)).length;
      const allPageSelected = pageCount > 0 && pageSelectedCount === pageCount;
      selectAllInput.checked = allPageSelected;
      selectAllInput.disabled = pageCount === 0;
      selectAllInput.indeterminate = pageSelectedCount > 0 && !allPageSelected;
    }

    batchbar.hidden = selected.size === 0;
    count.textContent = String(selected.size);
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    const selectedHandoffable = selectedItems.filter(item => ['draft', 'returned'].includes(item.status));
    const selectedDrafts = selectedItems.filter(item => item.status === 'draft');
    const selectedReady = selectedItems.filter(item => item.status === 'readyForReview');
    const selectedAi = selectedItems.filter(item => ['unclaimed', 'processing', 'waitingRevision'].includes(item.status));
    const selectedAiWithBatch = selectedAi.filter(item => Boolean(item.batchId));
    const selectedActiveAttempts = selectedAi.filter(item => ['processing', 'waitingRevision'].includes(item.status) && item.batchId && item.attemptId);
    const selectedPassed = selectedItems.filter(item => item.status === 'passed');

    // 待提交列：含待处理/已退回时展示 AI 宿主选择器与「一起交给 AI」；含草稿时展示「删除草稿」
    const canHandoff = selectedHandoffable.length > 0;
    if (hostSelect.select) hostSelect.select.hidden = !canHandoff;
    hostSelect.hidden = !canHandoff;
    hostSelect.sync?.();
    handoffButton.hidden = !canHandoff;
    handoffButton.disabled = !canHandoff;

    const hasDrafts = selectedDrafts.length > 0;
    deleteDraftsButton.hidden = !hasDrafts;
    deleteDraftsButton.disabled = !hasDrafts;
    const deleteTip = hasDrafts ? `删除选中的 ${selectedDrafts.length} 条草稿` : '仅待提交草稿可删除';
    deleteDraftsButton.setAttribute('data-tooltip', deleteTip);
    deleteDraftsButton.removeAttribute?.('title');

    // AI 处理中列：含 batchId 展示「查看 AI 交接」；含活跃尝试且 API 可用展示「结束尝试」
    batchHandoffViewButton.hidden = selectedAiWithBatch.length === 0;
    batchFinishAttemptButton.hidden = selectedActiveAttempts.length === 0 || typeof api?.finishFeedbackAttempt !== 'function';

    // 待验收列：展示「批量通过」「对比验收」「批量退回」
    const hasReady = selectedReady.length > 0;
    passButton.hidden = !hasReady;
    passButton.disabled = !hasReady;
    batchCompareButton.hidden = !hasReady;
    batchReturnAnchor.hidden = !hasReady;
    if (!hasReady) closeBatchReturnPopover();

    // 已通过列：展示「前往交付」与「移出列表」
    const hasPassed = selectedPassed.length > 0;
    batchDeliveryButton.hidden = !hasPassed;
    archivePassedButton.hidden = !hasPassed;
    archivePassedButton.disabled = !hasPassed;

    // 仅当选中项包含非「已通过」状态问题时展示「复制摘要」（清空选择按钮随 batchbar 展示）
    const selectedNonPassed = selectedItems.filter(item => item.status !== 'passed');
    batchCopySummaryButton.hidden = selectedNonPassed.length === 0;
  }

  function toggleSelected(item) {
    if (selected.has(item.reviewId)) selected.delete(item.reviewId);
    else selected.add(item.reviewId);
    syncSelectionUI();
  }

  function toggleColumnSelected(columnLabel) {
    const colIds = lastRenderedColumnIds.get(columnLabel) || [];
    if (!colIds.length) return;
    const currentlyAllSelected = colIds.every((id) => selected.has(id));
    if (currentlyAllSelected) {
      for (const id of colIds) selected.delete(id);
    } else {
      for (const id of colIds) selected.add(id);
    }
    syncSelectionUI();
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
    const checkbox = h('input', {
      class: 'c-pick',
      type: 'checkbox',
      checked: selected.has(item.reviewId),
      'aria-label': `选择问题：${item.draft.fields.expected}`,
      onclick: (event) => event.stopPropagation(),
      onchange: () => toggleSelected(item),
    });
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
    const title = h('button', { class: 'c-t', type: 'button', text: item.draft.fields.expected, onclick: () => void openDrawer(item) });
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
    const stageSubstate = item.status === 'unclaimed'
      ? h('span', { class: 'c-card-substate', dataset: { cardSubstate: 'unclaimed' }, text: '排队中 · 待启动' })
      : item.status === 'processing'
        ? h('span', { class: 'c-card-substate c-is-running', dataset: { cardSubstate: 'processing' }, text: 'AI 处理中' })
        : item.status === 'waitingRevision'
          ? h('span', { class: 'c-card-substate', dataset: { cardSubstate: 'waitingRevision' }, text: '等待更新' })
          : null;
    const details = h('div', { class: 'c-card-details' }, [
      priority(priorityText, priorityLevel),
      h('span', { class: 'c-evidence-count', text: evidenceCount > 0 ? `截图 ${evidenceCount}` : '暂无截图' }),
      stageSubstate,
      quickCompare,
      h('span', { class: 'c-owner-avatar', title: `负责人：${ownerLabel}`, text: ownerLabel === 'AI' ? 'AI' : '本' }),
    ]);
    article.append(checkbox, projectBadge, title, meta, details);
    return article;
  }

  function renderBoard(filtered) {
    boardHost.replaceChildren();
    lastRenderedColumnIds = new Map();
    for (const group of columns) {
      const col = h('section', { class: `c-col${group.label === '已通过' ? ' c-done' : ''}` });
      const content = filtered.filter(item => group.statuses.includes(item.status));
      const colIds = content.map((item) => item.reviewId);
      lastRenderedColumnIds.set(group.label, colIds);
      const colSelectedCount = colIds.filter((id) => selected.has(id)).length;
      const allColSelected = colIds.length > 0 && colSelectedCount === colIds.length;
      const colSelectLabel = `全选「${group.label}」列问题`;
      const colSelectInput = h('input', {
        class: 'c-col-check',
        type: 'checkbox',
        checked: allColSelected,
        disabled: colIds.length === 0,
        'aria-label': colSelectLabel,
        'data-tooltip': colSelectLabel,
        dataset: { boardColSelect: group.label },
        onclick: (event) => event.stopPropagation(),
        onchange: () => toggleColumnSelected(group.label),
      });
      colSelectInput.indeterminate = colSelectedCount > 0 && !allColSelected;
      col.append(h('header', { class: 'c-col-h' }, [
        h('span', { class: 'c-d', 'aria-hidden': 'true' }),
        h('strong', { class: 'c-n', text: group.label }),
        h('span', { class: 'c-c', text: String(content.length) }),
        colSelectInput,
      ]));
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
    const pageItems = filtered.slice(page * 20, page * 20 + 20);
    lastRenderedPageIds = pageItems.map((item) => item.reviewId);
    const pageSelectedCount = pageItems.filter((item) => selected.has(item.reviewId)).length;
    const allPageSelected = pageItems.length > 0 && pageSelectedCount === pageItems.length;
    const selectAllInput = h('input', {
      type: 'checkbox',
      class: 'c-list-check-all',
      checked: allPageSelected,
      disabled: pageItems.length === 0,
      'aria-label': '全选当前页问题',
      dataset: { boardSelectAll: '' },
      onchange: () => {
        const currentlyAllSelected = pageItems.length > 0 && pageItems.every((item) => selected.has(item.reviewId));
        if (currentlyAllSelected) {
          for (const item of pageItems) selected.delete(item.reviewId);
        } else {
          for (const item of pageItems) selected.add(item.reviewId);
        }
        syncSelectionUI();
      },
    });
    selectAllInput.indeterminate = pageSelectedCount > 0 && !allPageSelected;
    const headerCells = cols.map((label, index) => {
      if (index === 0) return h('th', { scope: 'col', class: 'c-col-select' }, selectAllInput);
      const colClass = showProjectCol && index === 2 ? 'c-col-project' : undefined;
      return h('th', { scope: 'col', ...(colClass ? { class: colClass } : {}), text: label });
    });
    table.append(h('thead', {}, h('tr', {}, headerCells)));
    const body = h('tbody');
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
      const row = h('tr', {
        class: selected.has(item.reviewId) ? 'c-selected' : '',
        dataset: { reviewId: item.reviewId },
      });
      const selectCell = h('td', { class: 'c-col-select' });
      selectCell.append(h('input', {
        type: 'checkbox',
        class: 'c-list-check',
        checked: selected.has(item.reviewId),
        'aria-label': `选择问题：${item.draft.fields.expected}`,
        onclick: (event) => event.stopPropagation(),
        onchange: () => toggleSelected(item),
      }));
      const titleCell = h('td');
      titleCell.append(h('button', { class: 'c-link', type: 'button', text: item.draft.fields.expected, onclick: () => void openDrawer(item) }));
      const [priorityText, priorityLevel] = itemPriority(item);
      const pageCell = h('td', { text: itemPageLabel(item) });
      const ownerLabel = ['unclaimed', 'processing', 'waitingRevision'].includes(item.status) ? 'AI' : '本机';
      const priorityCell = h('td'); priorityCell.append(priority(priorityText, priorityLevel));
      const evidenceCount = itemEvidenceCount(item);
      const cells = [selectCell, titleCell];
      if (showProjectCol) {
        const projCell = h('td', { class: 'c-col-project' });
        const pName = itemProjectName(item) || '—';
        projCell.append(h('span', { class: 'c-project-tag c-list-project-tag', title: pName }, [
          h('span', { class: 'c-project-tag-label', text: pName }),
        ]));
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
    const scrollHost = root.closest?.('.c-view') || root.parentElement || null;
    const prevScrollTop = typeof scrollHost?.scrollTop === 'number' ? scrollHost.scrollTop : null;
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
      lastRenderedPageIds = [];
      lastRenderedColumnIds.clear();
      if (view === 'board') renderSkeleton();
      else renderListSkeleton();
    }
    else if (view === 'board') {
      lastRenderedPageIds = [];
      renderBoard(filtered);
    }
    else {
      lastRenderedColumnIds.clear();
      renderList(filtered);
    }
    pager.hidden = view !== 'list';
    pager.replaceChildren(h('span', { text: `第 ${page + 1} / ${totalPages} 页 · 共 ${filtered.length} 条` }));
    const previous = h('button', { class: 'c-btn c-sm', type: 'button', disabled: page === 0, onclick: () => { page -= 1; render(); } }, [iconEl('chevron-left'), h('span', { text: '上一页' })]);
    const next = h('button', { class: 'c-btn c-sm', type: 'button', disabled: page + 1 >= totalPages, onclick: () => { page += 1; render(); } }, [h('span', { text: '下一页' }), iconEl('chevron-right')]);
    pager.append(previous, next);
    syncSelectionUI();
    if (scrollHost && prevScrollTop !== null && prevScrollTop > 0) {
      scrollHost.scrollTop = prevScrollTop;
    }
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

  function openSelectedCompare() {
    const target = items.find(item => selected.has(item.reviewId) && item.status === 'readyForReview');
    if (!target) return;
    const compareUrl = `/issues/${encodeURIComponent(target.reviewId)}/compare${target.batchId ? `?batch=${encodeURIComponent(target.batchId)}` : ''}`;
    navigateWithItemWorkspace(target, compareUrl);
  }

  async function returnSelected() {
    const targets = items.filter(item => selected.has(item.reviewId) && item.status === 'readyForReview' && item.reviewRevisionId);
    if (!targets.length) return;
    const reason = batchReturnInput.value.trim();
    if (!reason) {
      toast('请先填写或点选退回原因。', { tone: 'error' });
      batchReturnInput.focus?.();
      return;
    }
    batchReturnConfirmBtn.disabled = true;
    try {
      for (const item of targets) {
        await ensureWorkspaceActive(item.workspaceId);
        await api.decideFeedbackIssue(item.reviewId, item.reviewRevisionId, 'return', reason, item.batchId);
      }
      for (const item of targets) selected.delete(item.reviewId);
      batchReturnInput.value = '';
      closeBatchReturnPopover();
      await readAll();
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      await window.stonemarkReview?.refresh?.();
      toast(`已退回 ${targets.length} 条待验收问题`);
    } catch {
      showMessage('批量退回未能全部完成，请刷新状态后重试。');
      toast('批量退回失败，请重试。', { tone: 'error' });
    } finally {
      batchReturnConfirmBtn.disabled = false;
    }
  }

  function openSelectedHandoff() {
    const target = items.find(item => selected.has(item.reviewId) && ['unclaimed', 'processing', 'waitingRevision'].includes(item.status) && item.batchId);
    if (!target) return;
    const queryParams = new URLSearchParams({ batchId: target.batchId });
    if (target.workspaceId) queryParams.set('workspace', target.workspaceId);
    navigateWithItemWorkspace(target, `/handoff?${queryParams.toString()}`);
  }

  async function finishSelectedAttempts() {
    const targets = items.filter(item => selected.has(item.reviewId) && ['processing', 'waitingRevision'].includes(item.status) && item.batchId && item.attemptId);
    if (!targets.length || typeof api?.finishFeedbackAttempt !== 'function') return;
    const uniqueAttempts = new Map();
    for (const item of targets) {
      const key = `${item.workspaceId || ''}|${item.batchId}|${item.attemptId}`;
      if (!uniqueAttempts.has(key)) uniqueAttempts.set(key, item);
    }
    batchFinishAttemptButton.disabled = true;
    try {
      for (const item of uniqueAttempts.values()) {
        await ensureWorkspaceActive(item.workspaceId);
        await api.finishFeedbackAttempt(item.batchId, item.attemptId);
      }
      await readAll();
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      toast(`已结束 ${uniqueAttempts.size} 个进行中的处理尝试`);
    } catch {
      showMessage('结束处理尝试失败，请刷新状态后重试。');
      toast('结束处理尝试失败，请重试。', { tone: 'error' });
    } finally {
      batchFinishAttemptButton.disabled = false;
    }
  }

  function openSelectedDelivery() {
    const targets = items.filter(item => selected.has(item.reviewId) && item.status === 'passed');
    const distinctWorkspaces = [...new Set(targets.map((item) => item.workspaceId).filter(Boolean))];
    if (distinctWorkspaces.length === 1) {
      navigate(`/delivery?workspace=${encodeURIComponent(distinctWorkspaces[0])}`);
    } else {
      navigate('/delivery');
    }
  }

  async function copySelectedSummary() {
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    if (!selectedItems.length) return;
    const lines = selectedItems.map((item, index) => {
      const proj = itemProjectName(item);
      const pageName = itemPageLabel(item);
      const stage = statusText[item.status] || item.status;
      const rev = item.reviewRevisionId ? ` · ${formatRevisionLabel(item.reviewRevisionId)}` : '';
      const prefix = proj ? `[${proj} / ${pageName}]` : `[${pageName}]`;
      return `${index + 1}. ${prefix}（${stage}${rev}）${item.draft?.fields?.expected || '未命名问题'}`;
    });
    const text = lines.join('\n');
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (typeof document.execCommand === 'function') {
        const area = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
        document.body.append(area);
        area.select?.();
        document.execCommand('copy');
        area.remove();
      }
      toast(`已复制 ${selectedItems.length} 条问题摘要`);
    } catch {
      toast('复制摘要失败，请检查剪贴板权限。', { tone: 'error' });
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

  async function archiveSelectedPassed(trigger) {
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    const passedItems = selectedItems.filter(item => item.status === 'passed');
    if (!passedItems.length) return;
    const preSkippedCount = selectedItems.length - passedItems.length;
    const confirmed = await confirmArchivePassedIssues({
      count: passedItems.length,
      skippedCount: preSkippedCount,
      trigger,
    });
    if (!confirmed || !ctx.isCurrent()) return;
    if (typeof api?.archivePassedIssues !== 'function') {
      toast('当前环境暂不支持移出列表操作。', { tone: 'error' });
      return;
    }
    archivePassedButton.disabled = true;
    try {
      const grouped = new Map();
      for (const item of passedItems) {
        const key = item.workspaceId || '__current__';
        const list = grouped.get(key) || [];
        list.push(item.reviewId);
        grouped.set(key, list);
      }
      const archivedIds = [];
      const hiddenBatchIds = new Set();
      let backendSkipped = 0;
      for (const [wid, reviewIds] of grouped.entries()) {
        for (let offset = 0; offset < reviewIds.length; offset += 500) {
          const chunk = reviewIds.slice(offset, offset + 500);
          const res = wid !== '__current__'
            ? await api.archivePassedIssues({ reviewIds: chunk }, wid)
            : await api.archivePassedIssues({ reviewIds: chunk });
          archivedIds.push(...(res?.archivedIds || []));
          for (const bid of (res?.hiddenBatchIds || [])) hiddenBatchIds.add(`${wid}:${bid}`);
          backendSkipped += res?.skippedIds?.length || 0;
        }
      }
      const totalSkipped = preSkippedCount + backendSkipped;
      for (const id of archivedIds) selected.delete(id);
      if (currentDialog && currentDialogReviewId && archivedIds.includes(currentDialogReviewId)) {
        closeCurrentDialog?.();
      }
      await readAll();
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      await window.stonemarkReview?.refresh?.();
      toast(formatArchivePassedToast(archivedIds.length, hiddenBatchIds.size, totalSkipped));
    } catch {
      showMessage('移出列表失败，请稍后重试。');
      toast('移出列表失败，请稍后重试。', { tone: 'error' });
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
    } else if (item.batchId) {
      const handoffQuery = new URLSearchParams({ batchId: item.batchId });
      if (item.workspaceId) handoffQuery.set('workspace', item.workspaceId);
      const handoffUrl = `/handoff?${handoffQuery.toString()}`;
      const handoffBtn = h('button', {
        class: 'c-btn c-primary c-qd-handoff',
        type: 'button',
        title: '前往 AI 协同交接查看或启动任务',
        dataset: { drawerHandoff: item.batchId },
        onclick: () => {
          close();
          navigateWithItemWorkspace(item, handoffUrl);
        },
      }, [iconEl('sparkles'), h('span', { text: '查看 AI 交接' })]);
      actionsGroup.append(detail, handoffBtn);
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
