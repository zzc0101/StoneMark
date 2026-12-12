import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { pageLabel } from '../ui/labels.js';
import { priority, confirmDeleteDrafts, formatDeleteDraftsToast, toast, getDefaultAIHost, hostSelectControl } from '../ui/components.js';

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
    h('div', { class: 'c-kicker', text: 'ISSUES / 问题看板' }),
    h('h1', { text: '谁在改、改到哪、要我做什么' }),
    h('p', { class: 'c-lead', text: '查看问题进度、证据和验收结果。' }),
  ]);
  host.append(head);

  const tools = h('div', { class: 'c-board-tools' });
  const search = h('input', { class: 'c-input', type: 'search', placeholder: '搜索问题或页面', 'aria-label': '搜索问题或页面', oninput: event => { query = event.target.value; page = 0; render(); } });
  const statusFilter = makeSelect('问题状态', ['全部状态', ...new Set(columns.flatMap(column => [column.label, ...column.statuses.map(status => statusText[status])]))], value => { filter = value; page = 0; render(); });
  const ownerFilter = makeSelect('负责人', ['所有负责人', '本机', 'AI'], value => { owner = value; page = 0; render(); });
  const sortFilter = makeSelect('排序方式', ['更新时间', '创建时间'], value => { sortBy = value; render(); });
  const viewToggle = h('div', { class: 'c-viewseg', role: 'group', 'aria-label': '显示方式' });
  const boardButton = h('button', { type: 'button', text: '看板', 'aria-pressed': 'true', onclick: () => setView('board') });
  const listButton = h('button', { type: 'button', text: '列表', 'aria-pressed': 'false', onclick: () => setView('list') });
  viewToggle.append(boardButton, listButton);
  const batchButton = h('button', { class: 'c-btn', type: 'button', text: '批量选择', onclick: () => { host.classList.toggle('c-batch', !host.classList.contains('c-batch')); render(); } });
  const createButton = h('button', { class: 'c-btn c-primary c-board-create', type: 'button', text: '＋ 新建标注', onclick: () => navigate('/workbench/annotate') });
  tools.append(search, statusFilter, ownerFilter, sortFilter, viewToggle, batchButton, createButton);
  host.append(tools);

  const boardHost = h('div', { class: 'c-board' });
  const listHost = h('div', { class: 'c-lista' });
  const pager = h('div', { class: 'c-pager' });
  const batchbar = h('div', { class: 'c-batchbar', hidden: true });
  const count = h('b', { text: '0' });
  const passButton = h('button', { class: 'c-btn', type: 'button', text: '批量通过', onclick: () => void passSelected() });
  const hostSelect = hostSelectControl({ value: selectedHost, onChange: (next) => { selectedHost = next; } });
  const handoffButton = h('button', { class: 'c-btn', type: 'button', text: '一起交给 AI', onclick: () => void handoffSelected() });
  const deleteDraftsButton = h('button', { class: 'c-btn c-danger-subtle', type: 'button', text: '删除草稿', dataset: { batchDeleteDrafts: '' }, onclick: (event) => void deleteSelectedDrafts(event.currentTarget) });
  const clearButton = h('button', { class: 'c-btn c-ghost', type: 'button', text: '取消', onclick: () => { selected.clear(); host.classList.remove('c-batch'); render(); } });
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
    const details = h('div', { class: 'c-card-details' }, [priority(priorityText, priorityLevel), h('span', { class: 'c-evidence-count', text: evidenceCount > 0 ? `截图 ${evidenceCount}` : '暂无截图' }), h('span', { class: 'c-owner-avatar', title: `负责人：${ownerLabel}`, text: ownerLabel === 'AI' ? 'AI' : '本' })]);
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
    const previous = h('button', { class: 'c-btn c-sm', type: 'button', text: '上一页', disabled: page === 0, onclick: () => { page -= 1; render(); } });
    const next = h('button', { class: 'c-btn c-sm', type: 'button', text: '下一页', disabled: page + 1 >= totalPages, onclick: () => { page += 1; render(); } });
    pager.append(previous, next);
    batchbar.hidden = !host.classList.contains('c-batch');
    count.textContent = String(selected.size);
    const selectedItems = items.filter(item => selected.has(item.reviewId));
    const selectedDrafts = selectedItems.filter(item => item.status === 'draft');
    passButton.disabled = !selectedItems.some(item => item.status === 'readyForReview');
    handoffButton.disabled = !selectedItems.some(item => ['draft', 'returned'].includes(item.status));
    deleteDraftsButton.disabled = selectedDrafts.length === 0;
    deleteDraftsButton.title = selectedDrafts.length === 0 ? '仅待提交草稿可删除' : `删除选中的 ${selectedDrafts.length} 条草稿`;
    batchButton.textContent = host.classList.contains('c-batch') ? '结束批量选择' : '批量选择';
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
      items.length = 0;
      loading = false;
      render();
      return;
    }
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
    const dialog = h('dialog', { class: 'c-qd', 'aria-label': '问题快捷查看' });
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
    dialog.append(h('header', { class: 'c-qd-h' }, [h('span', { text: statusText[item.status] || '问题' }), h('h2', { text: item.draft.fields.expected })]));
    const body = h('div', { class: 'c-qd-b' });
    body.append(h('h3', { text: '期望' }), h('p', { text: item.draft.fields.expected }), h('h3', { text: '原来' }), h('p', { text: item.draft.fields.actual || '未提供' }), h('h3', { text: '截图' }));
    const footer = h('footer', { class: 'c-qd-f' });
    if (item.status === 'draft') {
      const deleteBtn = h('button', {
        class: 'c-btn c-ghost c-danger-text c-qd-delete',
        type: 'button',
        text: '删除草稿',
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
      });
      footer.append(deleteBtn);
    }
    const detail = h('button', { class: 'c-btn', type: 'button', text: '打开详情', onclick: () => navigate(`/issues/${encodeURIComponent(item.reviewId)}${item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : ''}`) });
    footer.append(h('button', { class: 'c-btn c-ghost', type: 'button', text: '关闭', onclick: close }), detail);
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
