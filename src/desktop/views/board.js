import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { formatRevisionLabel, pageLabel } from '../ui/labels.js';
import { brandMarkSvg, priority, confirmDeleteDrafts, formatDeleteDraftsToast, toast, getDefaultAIHost, hostSelectControl } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';

function renderEmptyStoneSvg() {
  return brandMarkSvg({ className: 'c-stone-sketch-svg c-brand-mark-hero' });
}

const columns = [
  { label: '待处理', statuses: ['draft', 'returned', 'needsRelocation', 'continuable'] },
  { label: 'AI 处理中', statuses: ['unclaimed', 'processing', 'waitingRevision'] },
  { label: '待验收', statuses: ['readyForReview'] },
  { label: '已通过', statuses: ['passed'] },
];

export async function mountBoard(root, params, ctx) {
  const api = window.stonemarkDesktop;
  const items = [];
  const selected = new Set();
  let loading = true;
  let hasWorkspace = false;
  let launchingDemo = false;
  let query = '';
  let filter = '全部状态';
  let owner = '所有负责人';
  let sortBy = '更新时间';
  let page = 0;
  let view = ctx.search.get('view') === 'list' ? 'list' : 'board';
  const highlightedIssue = ctx.search.get('passed');
  let currentDialog = null;
  let currentDialogReviewId = null;
  let closeCurrentDialog = null;
  const catalog = window.stonemarkViewBridge?.snapshot?.().index || {};
  const itemPageLabel = (item) => pageLabel(item.draft.relocation?.path || item.draft.evidence?.path, catalog);
  const itemPriority = (item) => ({ blocking: ['高', 'high'], high: ['高', 'high'], low: ['低', 'low'], normal: ['中', 'medium'] }[item.draft.fields?.severity] || ['中', 'medium']);
  const itemEvidenceCount = (item) => {
    const base = item.draft.evidence?.screenshot || item.draft.evidence?.evidenceId ? 1 : 0;
    const extras = item.draft.attachments?.length || 0;
    return base + extras;
  };
  let selectedHost = getDefaultAIHost();

  const host = h('div', { class: 'c-issues' });
  root.replaceChildren(host);
  const head = h('header', { class: 'c-page-head' }, [
    h('h1', { text: '问题看板' }),
    h('p', { class: 'c-lead', text: '按处理阶段追踪标注问题、冻结证据与人工验收状态。' }),
  ]);
  host.append(head);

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

  const buildNoWorkspaceGuide = () => h('section', { class: 'c-card c-empty-guide-card c-atelier-empty-card c-workspace-empty-card', dataset: { workspaceEmpty: 'board' } }, [
    h('div', { class: 'c-empty-guide-art c-atelier-empty-art' }, [renderEmptyStoneSvg()]),
    h('h2', { class: 'c-empty-guide-title', text: '打开项目后查看问题看板' }),
    h('p', { class: 'c-empty-guide-desc c-muted', text: '选择本地 HTML 原型目录即可按阶段追踪标注、交接 AI 与验收状态，或先体验示例项目。' }),
    h('div', { class: 'c-empty-guide-actions c-atelier-empty-actions' }, [
      h('button', { class: 'c-btn c-primary', type: 'button', dataset: { emptyOpenLocal: '' }, onclick: openLocalFolder }, [iconEl('folder'), h('span', { text: '打开本地目录' })]),
      h('button', { class: 'c-btn', type: 'button', dataset: { emptyLaunchDemo: '' }, disabled: launchingDemo, onclick: (event) => void launchDemoProject(event.currentTarget) }, [iconEl('sparkles'), h('span', { text: '体验示例项目' })]),
    ]),
  ]);

  const noWorkspaceHost = h('div', { class: 'c-empty-guide-stage c-atelier-empty-stage c-workspace-empty-stage', hidden: true });

  const tools = h('div', { class: 'c-board-tools' });
  const search = h('input', { class: 'c-input', type: 'search', placeholder: '搜索问题或页面', 'aria-label': '搜索问题或页面', oninput: event => { query = event.target.value; page = 0; render(); } });
  const statusFilter = makeSelect('问题状态', ['全部状态', ...new Set(columns.flatMap(column => [column.label, ...column.statuses.map(status => statusText[status])]))], value => { filter = value; page = 0; render(); });
  const ownerFilter = makeSelect('负责人', ['所有负责人', '本机', 'AI'], value => { owner = value; page = 0; render(); });
  const sortFilter = makeSelect('排序方式', ['更新时间', '创建时间'], value => { sortBy = value; render(); });
  const viewToggle = h('div', { class: 'c-viewseg', role: 'group', 'aria-label': '显示方式' });
  const boardButton = h('button', { type: 'button', text: '看板', title: '按阶段分栏查看', 'aria-pressed': 'true', onclick: () => setView('board') });
  const listButton = h('button', { type: 'button', text: '列表', title: '以表格列表查看', 'aria-pressed': 'false', onclick: () => setView('list') });
  viewToggle.append(boardButton, listButton);
  const refreshButton = h('button', { class: 'c-iconbtn c-board-refresh-btn', type: 'button', title: '刷新问题状态', 'aria-label': '刷新问题状态', onclick: () => void readAll() }, [iconEl('refresh')]);
  const batchButtonLabel = h('span', { text: '批量选择' });
  const batchButton = h('button', { class: 'c-btn', type: 'button', title: '开启或结束批量操作', onclick: () => { host.classList.toggle('c-batch', !host.classList.contains('c-batch')); render(); } }, [iconEl('check'), batchButtonLabel]);
  const createButton = h('button', { class: 'c-btn c-primary c-board-create', type: 'button', title: '在画布中新建问题标注', onclick: () => navigate('/workbench/annotate') }, [iconEl('plus'), h('span', { text: '新建标注' })]);
  tools.append(search, statusFilter, ownerFilter, sortFilter, viewToggle, refreshButton, batchButton, createButton);
  host.append(noWorkspaceHost, tools);

  const boardHost = h('div', { class: 'c-board' });
  const listHost = h('div', { class: 'c-lista' });
  const pager = h('div', { class: 'c-pager' });
  const batchbar = h('div', { class: 'c-batchbar', hidden: true });
  const count = h('b', { text: '0' });
  const passButton = h('button', { class: 'c-btn', type: 'button', title: '批量通过选中的待验收问题', onclick: () => void passSelected() }, [iconEl('check'), h('span', { text: '批量通过' })]);
  const hostSelect = hostSelectControl({ value: selectedHost, onChange: (next) => { selectedHost = next; } });
  const handoffButton = h('button', { class: 'c-btn', type: 'button', title: '打包选中问题交给 AI 处理', onclick: () => void handoffSelected() }, [iconEl('sparkles'), h('span', { text: '一起交给 AI' })]);
  const deleteDraftsButton = h('button', { class: 'c-btn c-danger-subtle', type: 'button', dataset: { batchDeleteDrafts: '' }, onclick: (event) => void deleteSelectedDrafts(event.currentTarget) }, [iconEl('trash'), h('span', { text: '删除草稿' })]);
  const clearButton = h('button', { class: 'c-btn c-ghost', type: 'button', title: '取消批量选择', onclick: () => { selected.clear(); host.classList.remove('c-batch'); render(); } }, [iconEl('close'), h('span', { text: '取消' })]);
  batchbar.append(h('span', {}, ['已选 ', count, ' 条']), passButton, hostSelect, handoffButton, deleteDraftsButton, clearButton);
  host.append(boardHost, listHost, pager, batchbar);
  const statusMessage = h('p', { class: 'c-error', role: 'status', hidden: true });
  host.append(statusMessage);

  function makeSelect(label, options, change) {
    const select = h('select', { class: 'c-input', 'aria-label': label, onchange: event => change(event.target.value) });
    for (const option of options) select.append(h('option', { value: option, text: option }));
    return select;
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
      const status = item.status;
      const column = columns.find(group => group.statuses.includes(status))?.label;
      const statusMatches = filter === '全部状态' || filter === column || filter === statusText[status];
      const ownerMatches = owner === '所有负责人' || (owner === 'AI' ? ['unclaimed', 'processing', 'waitingRevision'].includes(status) : !['unclaimed', 'processing', 'waitingRevision'].includes(status));
      const text = `${item.draft.fields.expected} ${itemPageLabel(item)}`.toLocaleLowerCase('zh-CN');
      return statusMatches && ownerMatches && text.includes(normalized);
    }).sort((a, b) => sortBy === '更新时间' ? b.updatedAt.localeCompare(a.updatedAt) : b.draft.createdAt.localeCompare(a.draft.createdAt));
  }

  function toggleSelected(item) {
    if (selected.has(item.reviewId)) selected.delete(item.reviewId);
    else selected.add(item.reviewId);
    render();
  }

  function card(item) {
    const article = h('article', { class: `c-icard${selected.has(item.reviewId) ? ' c-selected' : ''}${highlightedIssue === item.reviewId ? ' c-on' : ''}`, dataset: { reviewId: item.reviewId } });
    const checkbox = h('input', { class: 'c-pick', type: 'checkbox', checked: selected.has(item.reviewId), 'aria-label': `选择问题：${item.draft.fields.expected}`, onchange: () => toggleSelected(item) });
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
          navigate(`/issues/${encodeURIComponent(item.reviewId)}/compare${item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : ''}`);
        },
      }, [iconEl('compare'), h('span', { text: '对比验收' })])
      : null;
    const details = h('div', { class: 'c-card-details' }, [
      priority(priorityText, priorityLevel),
      h('span', { class: 'c-evidence-count', text: evidenceCount > 0 ? `截图 ${evidenceCount}` : '暂无截图' }),
      quickCompare,
      h('span', { class: 'c-owner-avatar', title: `负责人：${ownerLabel}`, text: ownerLabel === 'AI' ? 'AI' : '本' }),
    ]);
    article.append(checkbox, title, meta, details);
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
      if (!content.length) cards.append(h('div', { class: 'c-empty c-column-empty' }, [h('b', { text: '当前暂无问题' }), h('span', { text: group.label === '待处理' ? '新建一条标注后会先保存在这里。' : '问题流转到此阶段后会显示在这里。' }), group.label === '待处理' ? h('button', { class: 'c-btn c-sm', type: 'button', text: '新建标注', onclick: () => navigate('/workbench/annotate') }) : null]));
      col.append(cards);
      boardHost.append(col);
    }
  }

  function renderList(filtered) {
    listHost.replaceChildren();
    const table = h('table', { class: 'c-table' });
    table.append(h('thead', {}, h('tr', {}, ['选择', '问题', '页面', '优先级', '截图', '状态', '负责人', '更新时间'].map(label => h('th', { scope: 'col', text: label })))));
    const body = h('tbody');
    const pageItems = filtered.slice(page * 20, page * 20 + 20);
    if (!pageItems.length) {
      const emptyRow = h('tr', { class: 'c-list-empty-row' }, h('td', { colSpan: '8', class: 'c-list-empty-cell' }, h('div', { class: 'c-empty c-list-empty' }, [
        h('b', { text: items.length ? '没有匹配筛选条件的问题' : '当前还没有问题记录' }),
        h('span', { text: items.length ? '尝试清空搜索词或切换状态筛选。' : '切换到标注模式新建一条问题后，会显示在这里。' }),
        h('button', { class: 'c-btn c-sm c-primary', type: 'button', text: '新建标注', onclick: () => navigate('/workbench/annotate') }),
      ])));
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
      row.append(selectCell, titleCell, pageCell, priorityCell, h('td', { text: evidenceCount > 0 ? `截图 ${evidenceCount}` : '暂无截图' }), h('td', { text: statusText[item.status] || '待处理' }), h('td', { text: ownerLabel }), h('td', { text: new Date(item.updatedAt).toLocaleString('zh-CN') }));
      body.append(row);
    }
    table.append(body);
    listHost.append(table);
  }

  function render() {
    if (!loading && !hasWorkspace) {
      noWorkspaceHost.hidden = false;
      noWorkspaceHost.replaceChildren(buildNoWorkspaceGuide());
      tools.hidden = true;
      boardHost.hidden = true;
      listHost.hidden = true;
      pager.hidden = true;
      batchbar.hidden = true;
      return;
    }
    noWorkspaceHost.hidden = true;
    noWorkspaceHost.replaceChildren();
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
    deleteDraftsButton.title = selectedDrafts.length === 0 ? '仅待提交草稿可删除' : `删除选中的 ${selectedDrafts.length} 条草稿`;
    batchButtonLabel.textContent = host.classList.contains('c-batch') ? '结束批量选择' : '批量选择';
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
    for (let index = 0; index < 5; index += 1) body.append(h('tr', {}, h('td', { colSpan: '8' }, h('div', { class: 'c-sk', style: { height: '18px' }, 'aria-hidden': 'true' }))));
    table.append(body);
    listHost.append(table);
  }

  async function readAll() {
    loading = true;
    const snapshot = window.stonemarkViewBridge?.snapshot?.();
    if (snapshot?.context?.kind !== 'workspace' || !snapshot.workspaceId) {
      hasWorkspace = false;
      items.length = 0;
      loading = false;
      render();
      return;
    }
    hasWorkspace = true;
    const nextItems = [];
    let nextOffset = 0;
    try {
      while (nextOffset !== null) {
        if (!ctx.isCurrent() || ctx.signal.aborted) return;
        const result = await api.listFeedbackIssues(null, nextOffset);
        if (!ctx.isCurrent() || ctx.signal.aborted) return;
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
      for (const item of targets) await api.decideFeedbackIssue(item.reviewId, item.reviewRevisionId, 'pass', '人工验收通过', item.batchId);
      selected.clear();
      navigate(`/board?passed=${encodeURIComponent(targets.at(-1)?.reviewId || '')}`);
    } catch {
      showMessage('批量验收未能全部完成，请刷新状态后重试。');
      passButton.disabled = false;
    }
  }

  async function handoffSelected() {
    const targets = items.filter(item => selected.has(item.reviewId) && ['draft', 'returned'].includes(item.status));
    if (!targets.length) return;
    handoffButton.disabled = true;
    try {
      const result = await api.createFeedbackBatch({ requestId: crypto.randomUUID(), host: selectedHost, items: targets.map(item => ({ reviewId: item.reviewId, version: item.draft.version })) });
      if (ctx.isCurrent()) navigate(`/handoff?batch=${encodeURIComponent(result.batchId)}`);
    } catch {
      showMessage('交给 AI 失败，请检查所选问题状态后重试。');
      handoffButton.disabled = false;
    }
  }

  async function deleteSelectedDrafts(trigger) {
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    const draftIds = selectedItems.filter(item => item.status === 'draft').map(item => item.reviewId);
    if (!draftIds.length) return;
    const preSkippedCount = selectedItems.length - draftIds.length;
    const confirmed = await confirmDeleteDrafts({
      count: draftIds.length,
      skippedCount: preSkippedCount,
      batch: true,
      trigger,
    });
    if (!confirmed || !ctx.isCurrent()) return;
    deleteDraftsButton.disabled = true;
    try {
      const res = await api.deleteReviewDrafts({ reviewIds: draftIds });
      const deletedIds = res?.deletedIds || [];
      const backendSkipped = res?.skippedIds?.length || 0;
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
    const drawerStatusLine = item.reviewRevisionId
      ? `${statusText[item.status] || '问题'} · ${formatRevisionLabel(item.reviewRevisionId)}`
      : (statusText[item.status] || '问题');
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
        navigate(detailUrl);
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
          navigate(compareUrl);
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
      const evidence = await api.getFeedbackEvidence(item.reviewId, item.batchId || undefined);
      if (!ctx.isCurrent() || !dialog.isConnected || !evidence) return;
      body.append(h('img', { class: 'c-th-image', src: evidence, alt: '问题原始现场截图' }));
    } catch {
      if (ctx.isCurrent() && dialog.isConnected) body.append(h('p', { class: 'c-muted', text: '现场截图暂不可用。' }));
    }
  }

  ctx.cleanup(() => { if (currentDialog?.open) currentDialog.close(); currentDialog?.remove(); });
  render();
  void readAll();
}
