import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { h, button, timeline, toast, confirmDeleteDrafts, formatDeleteDraftsToast, getDefaultAIHost, hostDisplayName, hostSelectControl } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { moduleLabel, pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

export function mountWorkbench(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-workbench-view' });
  const header = h('header', { class: 'c-page-head c-workbench-head' });
  const tabs = h('div', { class: 'c-tabstrip', role: 'tablist', 'aria-label': '项目页面' });
  const artboardFrame = h('div', { class: 'c-artboard-frame', 'aria-hidden': 'true' });
  const canvasSlot = h('div', { class: 'c-artboard c-product-canvas', id: 'c-product-canvas' }, [artboardFrame]);
  const loadingBar = h('div', { class: 'c-canvas-loading-bar', 'aria-hidden': 'true' });
  const canvasWrap = h('div', { class: 'c-canvas' }, [loadingBar, canvasSlot]);
  const canvasBar = h('div', { class: 'c-canvas-bar', role: 'status', 'aria-live': 'polite' });
  const stage = h('section', { class: 'c-stage' }, [canvasWrap, canvasBar]);
  const lower = h('div', { class: 'c-workbench c-product-workbench' });
  const left = h('section', { class: 'c-wb-left' });
  const right = h('section', { class: 'c-wb-right' });
  const body = h('div', { class: 'c-workbench-body' });
  lower.append(left, right);
  body.append(stage, lower);
  page.append(header, body);
  root.replaceChildren(page);
  const chosen = new Set();
  let current = window.stonemarkViewBridge?.snapshot?.() || {};
  let viewportState = { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false };
  let viewportMode = 'responsive';
  let selectedHost = getDefaultAIHost();
  let renderSerial = 0;
  let sendButton = null;
  let zoomControls = null;
  let internalIssuesUpdate = false;
  let stagePanning = false;
  let stagePanPointerId = null;
  let previewLoading = false;
  let previewLoadingTimer = null;
  const setPreviewLoading = (next) => {
    const active = Boolean(next);
    if (previewLoadingTimer !== null) {
      clearTimeout(previewLoadingTimer);
      previewLoadingTimer = null;
    }
    if (active) {
      previewLoadingTimer = setTimeout(() => {
        previewLoadingTimer = null;
        if (previewLoading) setPreviewLoading(false);
      }, 6000);
      previewLoadingTimer?.unref?.();
    }
    if (previewLoading === active) return;
    previewLoading = active;
    canvasWrap.classList.toggle('c-is-loading', active);
    canvasWrap.dataset.previewLoading = active ? 'true' : 'false';
    updateCanvasBar();
  };
  const isMacPlatform = window.stonemarkDesktop?.platform === 'darwin';
  const zoomModLabel = isMacPlatform ? '⌘' : 'Ctrl';
  const zoomPercentText = () => `${Math.max(10, Math.round((Number(viewportState.displayScale) || 1) * 100))}%`;
  const viewportCaption = () => {
    const w = viewportState.width || 1440;
    const hVal = viewportState.height || 900;
    if (viewportState.mode === 'mobile') return `手机 ${w} × ${hVal}`;
    if (viewportState.mode === 'custom') return `自定义 ${w} × ${hVal}`;
    return `桌面 ${w} × ${hVal}`;
  };
  const syncArtboardFrame = () => {
    const rect = viewportState.artboardRect;
    if (!rect || !(rect.width > 0 && rect.height > 0)) {
      artboardFrame.hidden = true;
      return;
    }
    artboardFrame.hidden = false;
    artboardFrame.style.left = `${rect.x}px`;
    artboardFrame.style.top = `${rect.y}px`;
    artboardFrame.style.width = `${rect.width}px`;
    artboardFrame.style.height = `${rect.height}px`;
  };
  const updateCanvasBar = () => {
    const isAdjusted = Boolean(viewportState.isCustomZoom || viewportState.isPanned);
    const handActive = Boolean(viewportState.handMode);
    canvasWrap.classList.toggle('c-hand-mode', handActive);
    const scaleTag = isAdjusted
      ? `${zoomPercentText()}${viewportState.isPanned ? ' · 已平移' : ''}`
      : `${zoomPercentText()} · 适应窗口`;
    const hintText = handActive
      ? '抓手模式：滚轮直接缩放 · 左键拖动画布 · 按 Esc 退出'
      : isMacPlatform
        ? '⌘+滚轮或双指捏合缩放 · 空格+拖动画布 · 双击空白处复位'
        : `${zoomModLabel}+滚轮或空白处滚轮缩放 · 空格/中键拖动画布 · 双击空白处复位`;
    const barChildren = [
      h('span', { class: 'c-canvas-bar-meta', text: `${viewportCaption()} · ${scaleTag}` }),
      ...(previewLoading ? [h('span', { class: 'c-canvas-loading-pill' }, [h('i', { class: 'c-canvas-loading-dot', 'aria-hidden': 'true' }), '正在加载页面…'])] : []),
      h('span', { class: 'c-canvas-bar-hint', text: hintText }),
    ];
    if (isAdjusted) {
      barChildren.push(button('重置视图', { class: 'c-sm c-canvas-bar-reset', dataset: { canvasResetBar: '' }, onClick: () => void stepZoom('reset') }));
    }
    canvasBar.replaceChildren(...barChildren);
  };
  const updateZoomControls = () => {
    syncArtboardFrame();
    updateCanvasBar();
    if (!zoomControls) return;
    const scale = Number(viewportState.displayScale) || 1;
    const isAdjusted = Boolean(viewportState.isCustomZoom || viewportState.isPanned);
    const handActive = Boolean(viewportState.handMode);
    zoomControls.value.textContent = zoomPercentText();
    zoomControls.value.classList.toggle('c-is-custom', isAdjusted);
    zoomControls.out.disabled = scale <= 0.251 && Boolean(viewportState.isCustomZoom);
    zoomControls.in.disabled = scale >= 2.999;
    if (zoomControls.hand) {
      zoomControls.hand.classList.toggle('c-on', handActive);
      zoomControls.hand.setAttribute('aria-pressed', String(handActive));
    }
  };
  const stepZoom = async (action) => {
    try {
      const applied = await window.stonemarkDesktop?.stepCanvasZoom?.(action);
      if (applied?.mode) syncViewportState(applied);
    } catch { /* 忽略短暂不可用的画布缩放请求 */ }
  };
  const toggleHandMode = async () => {
    try {
      const applied = await window.stonemarkDesktop?.setCanvasHandMode?.(!viewportState.handMode);
      if (applied?.mode) syncViewportState(applied);
    } catch { /* 忽略短暂不可用的抓手模式切换 */ }
  };
  const emitIssuesUpdated = () => {
    internalIssuesUpdate = true;
    try { window.dispatchEvent(new Event('stonemark:issues-updated')); }
    finally { internalIssuesUpdate = false; }
  };
  const updateSelection = () => {
    if (sendButton) { sendButton.textContent = `交给 ${hostDisplayName(selectedHost)}（${chosen.size}）`; sendButton.disabled = chosen.size === 0; }
    const note = left.querySelector('.c-wb-selection-note');
    if (note) note.textContent = chosen.size ? `已选择 ${chosen.size} 条问题` : '尚未选择问题';
  };
  const pages = () => current.index?.pages?.filter((item) => item.status === 'present') || [];
  const renderHeader = () => {
    header.replaceChildren(h('div', { class: 'c-workbench-heading c-sr-only' }, [h('h1', { text: '工作台' })]));
    const actions = h('div', { class: 'c-wb-toolbar-actions' });
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);
    const navBack = button('←', { class: 'c-sm c-wb-nav-btn', 'aria-label': '后退', title: '后退', disabled: !preview?.canGoBack, onClick: () => void window.stonemarkDesktop?.navigatePreview?.('back') });
    const navForward = button('→', { class: 'c-sm c-wb-nav-btn', 'aria-label': '前进', title: '前进', disabled: !preview?.canGoForward, onClick: () => void window.stonemarkDesktop?.navigatePreview?.('forward') });
    actions.append(navBack, navForward);
    const scenarios = current.index?.project?.scenarios || current.index?.scenarios || [];
    if (isWorkspace && scenarios.length) {
      const currentScene = scenarioValue(preview) || '';
      const sceneSelect = h('select', { class: 'c-wb-select', 'aria-label': '演示场景', title: '切换演示场景', onChange: (event) => {
        if (preview?.revisionId) void window.stonemarkDesktop?.openRevision?.(current.workspaceId, preview.revisionId, event.target.value || null, false, preview.pageId ?? undefined);
      } }, [h('option', { value: '', text: '默认场景', selected: !currentScene }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios), selected: scenarioValue(item) === currentScene }))]);
      actions.append(sceneSelect);
    }
    const revisions = current.history?.revisions || [];
    if (isWorkspace && revisions.length) {
      const currentRev = preview?.revisionId || current.history?.latestRevisionId || '';
      const revSelect = h('select', { class: 'c-wb-select', 'aria-label': '修订版本', title: '切换固定修订', onChange: (event) => {
        if (event.target.value) void window.stonemarkDesktop?.openRevision?.(current.workspaceId, event.target.value, scenarioValue(preview), false, preview?.pageId ?? undefined);
      } }, revisions.map((rev) => h('option', { value: rev.revisionId, text: rev.revisionId === current.history?.baseline?.revisionId ? `${rev.revisionId}（基线）` : rev.revisionId, selected: rev.revisionId === currentRev })));
      actions.append(revSelect);
    }
    if (isWorkspace) {
      const vpOptions = [['desktop', '桌面 1440'], ['mobile', '手机 390'], ['responsive', '自适应']];
      if (viewportMode === 'custom') vpOptions.push(['custom', `自定义 ${viewportState.width || 1280}×${viewportState.height || 800}`]);
      const vpSelect = h('select', { class: 'c-wb-select', 'aria-label': '预览视口', title: '切换预览视口', onChange: async (event) => {
        const nextMode = event.target.value;
        if (nextMode === 'custom') return;
        viewportMode = nextMode;
        const input = nextMode === 'mobile' ? { mode: 'mobile', width: 390, height: 844, zoom: 'fit' } : nextMode === 'responsive' ? { mode: 'responsive', zoom: 'fit' } : { mode: 'desktop', width: 1440, height: 900, zoom: 'fit' };
        try {
          const applied = await window.stonemarkDesktop?.setPreviewViewport?.(input, current.workspaceId);
          if (applied?.mode) { viewportState = applied; viewportMode = applied.mode; }
        } catch { window.stonemarkReviewMessage?.('视口切换失败，请重试。'); }
      } }, vpOptions.map(([value, label]) => h('option', { value, text: label, selected: value === viewportMode })));
      actions.append(vpSelect);
    }
    const zoomMod = zoomModLabel;
    const zoomOutBtn = button('−', { class: 'c-sm c-wb-zoom-btn', 'aria-label': '缩小画布', title: `缩小画布（${zoomMod}+滚轮向下 或 ${zoomMod}+-）`, dataset: { canvasZoom: 'out' }, onClick: () => void stepZoom('out') });
    const zoomResetBtn = button(zoomPercentText(), { class: 'c-sm c-wb-zoom-value', 'aria-label': '重置画布缩放', title: `当前画布比例，点击恢复适应窗口（${zoomMod}+滚轮缩放，${zoomMod}+0 复位）`, dataset: { canvasZoom: 'reset' }, onClick: () => void stepZoom('reset') });
    const zoomInBtn = button('+', { class: 'c-sm c-wb-zoom-btn', 'aria-label': '放大画布', title: `放大画布（${zoomMod}+滚轮向上 或 ${zoomMod}++）`, dataset: { canvasZoom: 'in' }, onClick: () => void stepZoom('in') });
    const handBtn = button('抓手', { class: 'c-sm c-wb-hand-btn', 'aria-label': '画布抓手模式', 'aria-pressed': String(Boolean(viewportState.handMode)), title: '切换画布抓手模式：滚轮直接缩放、左键拖动画布（按 Esc 返回交互）', dataset: { canvasHand: '' }, onClick: () => void toggleHandMode() });
    zoomControls = { out: zoomOutBtn, value: zoomResetBtn, in: zoomInBtn, hand: handBtn };
    updateZoomControls();
    actions.append(h('div', { class: 'c-wb-zoom', role: 'group', 'aria-label': '画布缩放' }, [zoomOutBtn, zoomResetBtn, zoomInBtn, handBtn]));
    actions.append(
      h('span', { class: 'c-wb-sep', 'aria-hidden': 'true' }),
      h('div', { class: 'c-wb-modes', role: 'group', 'aria-label': '工作台模式' }, [
        button('浏览', { class: 'c-on', 'aria-pressed': 'true', onClick: () => navigate('/workbench') }),
        button('标注', { onClick: () => navigate('/workbench/annotate') }),
        button('录制', { onClick: () => navigate('/workbench/record') }),
        button('演示', { onClick: () => navigate('/present') }),
      ]),
    );
    const more = h('details', { class: 'c-wb-more' }, [h('summary', { text: '更多' }), h('div', { class: 'c-wb-more-menu' }, [
      button('刷新', { onClick: () => void window.stonemarkRequestPreviewAction?.(() => window.stonemarkDesktop.retry()) }),
      button('在浏览器打开', { onClick: () => { if (isWorkspace && preview?.revisionId) void window.stonemarkDesktop?.openRevision?.(current.workspaceId, preview.revisionId, scenarioValue(preview), true, preview.pageId ?? undefined); else void window.stonemarkDesktop?.external?.(preview?.revisionId, scenarioValue(preview)); } }),
      button('刷新修订', { onClick: () => window.stonemarkDesktop?.refreshRevisions?.(current.workspaceId) }),
      isWorkspace ? button('设为演示基线', { onClick: async () => {
        if (!preview?.revisionId) return;
        try {
          const entryPageId = preview.pageId || preview.entryPageId || current.index?.project?.entryPageId;
          if (!entryPageId) throw new Error('缺少入口页面');
          await window.stonemarkDesktop?.setRevisionBaseline?.({
            workspaceId: current.workspaceId,
            revisionId: preview.revisionId,
            entryPageId,
            scenarioId: scenarioValue(preview) ?? null,
          });
          toast(`已将 ${preview.revisionId} 设为演示基线。`);
        } catch { window.stonemarkReviewMessage?.('设置演示基线失败，请稍后重试。'); }
      } }) : null,
    ])]);
    actions.append(more);
    const navRow = h('div', { class: 'c-wb-nav-row' }, [tabs, actions]);
    header.append(navRow);
  };
  const renderTabs = () => {
    tabs.replaceChildren();
    const allPages = pages();
    const listed = allPages.slice(0, 4);
    for (const item of listed) {
      const tab = button(pageLabel(item, current.index), { class: 'c-tab', 'role': 'tab', 'aria-selected': String(item.pageId === current.preview?.pageId), onClick: () => {
        const preview = current.preview;
        if (preview?.workspaceId && preview?.revisionId) {
          if (item.pageId === preview.pageId) return;
          setPreviewLoading(true);
          void Promise.resolve(window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), item.pageId))
            .catch(() => undefined)
            .finally(() => { if (ctx.isCurrent?.()) setPreviewLoading(false); });
        }
      }});
      if (item.pageId === current.preview?.pageId) tab.classList.add('c-on');
      tabs.append(tab);
    }
    const modules = current.index?.project?.modules || [];
    if (allPages.length > 4 || modules.length > 1) {
      const fileStem = (item) => String(item.path || '').split('/').filter(Boolean).pop() || '';
      const optionFor = (item) => {
        const name = pageLabel(item, current.index);
        const file = fileStem(item);
        const text = file && !name.toLowerCase().includes(file.toLowerCase()) ? `${name} (${file})` : name;
        return h('option', { value: item.pageId, text, selected: item.pageId === current.preview?.pageId });
      };
      const groupedNodes = [];
      if (modules.length > 1) {
        const covered = new Set();
        for (const mod of modules) {
          const modPages = allPages.filter((item) => item.moduleId === mod.id);
          if (!modPages.length) continue;
          modPages.forEach((item) => covered.add(item.pageId));
          groupedNodes.push(h('optgroup', { label: moduleLabel(mod) }, modPages.map(optionFor)));
        }
        const rest = allPages.filter((item) => !covered.has(item.pageId));
        if (rest.length) groupedNodes.push(...rest.map(optionFor));
      } else {
        groupedNodes.push(...allPages.map(optionFor));
      }
      const moreSelect = h('select', { class: 'c-wb-select c-wb-page-select', 'aria-label': '切换全部页面', title: `共 ${allPages.length} 个已登记页面`, onChange: (event) => {
        const preview = current.preview;
        if (event.target.value && preview?.workspaceId && preview?.revisionId) {
          if (event.target.value === preview.pageId) return;
          setPreviewLoading(true);
          void Promise.resolve(window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), event.target.value))
            .catch(() => undefined)
            .finally(() => { if (ctx.isCurrent?.()) setPreviewLoading(false); });
        }
      } }, [h('option', { value: '', text: `全部页面 (${allPages.length})` }), ...groupedNodes]);
      tabs.append(moreSelect);
    }
    if (!allPages.length) tabs.append(h('span', { class: 'c-tab c-on', text: '暂无已登记页面' }));
  };
  const renderRecent = () => {
    right.replaceChildren(h('div', { class: 'c-qhead' }, h('strong', { text: '最近动态' })));
    const preview = current.preview;
    right.append(h('p', { text: preview ? `${pageLabel(preview.pageName || preview.pagePath, current.index)}正在预览` : '打开项目后，已登记页面会显示在画布中。' }));
    const history = current.history?.events || current.history?.items || current.history || [];
    const events = Array.isArray(history) && history.length ? history.slice(0, 5) : [{ at: '', message: preview ? '已打开当前页面' : '等待打开页面' }];
    const eventRows = events.map((event) => { const date = event.at ? new Date(event.at) : null; const time = date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}` : '最近'; return { time, text: event.message || event.note || event.kind || '项目状态已更新' }; });
    right.append(timeline(eventRows));
    if (current.workspaceId && current.index?.pages) right.append(h('p', { class: 'c-muted', text: `${pages().length} 个可预览页面` }));
  };
  const handleDeleteDraft = async (item, trigger) => {
    const confirmed = await confirmDeleteDrafts({ count: 1, trigger });
    if (!confirmed || !ctx.isCurrent?.()) return;
    if (trigger) trigger.disabled = true;
    try {
      const res = await window.stonemarkDesktop.deleteReviewDrafts({ reviewIds: [item.reviewId] });
      const deletedIds = res?.deletedIds || [];
      const skippedIds = res?.skippedIds || [];
      for (const id of deletedIds) chosen.delete(id);
      if (!ctx.isCurrent?.()) return;
      await renderItems();
      emitIssuesUpdated();
      await window.stonemarkReview?.refresh?.();
      toast(formatDeleteDraftsToast(deletedIds.length, skippedIds.length));
    } catch {
      if (trigger && trigger.isConnected) trigger.disabled = false;
      toast('删除草稿失败，请稍后重试。', { tone: 'error' });
    }
  };
  const renderItems = async () => {
    const serial = ++renderSerial;
    left.replaceChildren(h('div', { class: 'c-head' }, [h('strong', { class: 'c-t', text: '本次问题' }), h('span', { class: 'c-muted', text: '勾选已保存的问题后交给 AI' })]));
    renderRecent();
    if (!current.workspaceId || current.context?.kind !== 'workspace') {
      left.append(h('div', { class: 'c-empty' }, [h('b', { text: '还没有打开工作区' }), h('span', { text: '打开一个已登记的工作区后即可开始评审。' }), button('打开项目', { tone: 'primary', onClick: () => window.stonemarkViewBridge?.openProject() })]));
      return;
    }
    const found = new Map();
    let offset = 0;
    try {
      do {
        const result = await window.stonemarkDesktop.listFeedbackIssues(null, offset);
        if (serial !== renderSerial || !ctx.isCurrent?.()) return;
        for (const item of result.items || []) if (['draft', 'returned'].includes(item.status)) found.set(item.reviewId, item);
        if (result.nextOffset == null) break;
        offset = result.nextOffset;
      } while (true);
      const items = [...found.values()];
      for (const id of [...chosen]) if (!found.has(id)) chosen.delete(id);
      updateSelection();
      if (!items.length) left.append(h('div', { class: 'c-empty' }, [h('b', { text: '还没有待提交的问题' }), h('span', { text: '切换到标注模式记录一条问题。' }), button('开始标注', { tone: 'primary', onClick: () => navigate('/workbench/annotate') })]));
      const list = h('div', { class: 'c-wb-issue-list' });
      for (const item of items) {
        const title = item.draft.fields.expected || '未命名问题';
        const main = h('label', { class: 'c-issue-row-main' }, [
          h('input', { type: 'checkbox', checked: chosen.has(item.reviewId), onChange: (event) => { if (event.target.checked) chosen.add(item.reviewId); else chosen.delete(item.reviewId); updateSelection(); } }),
          h('span', { text: title }),
          h('small', { text: statusText[item.status] || '待处理' }),
        ]);
        const delBtn = item.status === 'draft'
          ? button(icon('close', '删除草稿').glyph, {
            class: 'c-ghost c-row-delete-btn',
            size: 'sm',
            title: '删除草稿',
            'aria-label': '删除草稿',
            dataset: { deleteDraft: item.reviewId },
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              void handleDeleteDraft(item, event.currentTarget);
            },
          })
          : null;
        list.append(h('div', { class: 'c-issue-row', dataset: { reviewId: item.reviewId } }, [main, delBtn]));
      }
      left.append(list);
      const note = h('p', { class: 'c-muted c-wb-selection-note', text: chosen.size ? `已选择 ${chosen.size} 条问题` : '尚未选择问题' });
      left.append(note);
      const hostSelect = hostSelectControl({ value: selectedHost, onChange: (next) => { selectedHost = next; updateSelection(); } });
      sendButton = button(`交给 ${hostDisplayName(selectedHost)}（${chosen.size}）`, { tone: 'primary', disabled: chosen.size === 0, onClick: async (event) => {
        const selected = [...chosen].map((id) => found.get(id)).filter(Boolean);
        if (!selected.length) return;
        event.currentTarget.disabled = true;
        try {
          const batch = await window.stonemarkDesktop.createFeedbackBatch({ requestId: crypto.randomUUID(), host: selectedHost, items: selected.map((item) => ({ reviewId: item.reviewId, version: item.draft.version })) });
          navigate(`/handoff?batch=${encodeURIComponent(batch.batchId)}`);
        } catch { window.stonemarkReviewMessage?.('创建交接批次失败，请稍后重试。'); event.currentTarget.disabled = false; }
      } });
      sendButton.classList.add('c-wb-ai-button');
      left.append(h('div', { class: 'c-wb-handoff-bar' }, [hostSelect, sendButton]));
    } catch { if (serial === renderSerial) left.append(h('p', { class: 'c-error', text: '暂时无法读取问题清单，请稍后重试。' })); }
  };
  const render = () => { renderHeader(); renderTabs(); void renderItems(); };
  render();
  const identity = (value) => `${value.workspaceId || ''}|${value.preview?.pageId || value.preview?.pagePath || ''}|${value.preview?.revisionId || ''}|${value.preview?.scenarioId || ''}|${value.preview?.canGoBack ? 1 : 0}|${value.preview?.canGoForward ? 1 : 0}|${value.history?.revisions?.length || 0}|${value.history?.baseline?.revisionId || ''}|${value.index?.updatedAt || ''}|${value.index?.pages?.length || 0}`;
  let lastIdentity = identity(current), lastWorkspace = current.workspaceId;
  const unsubscribe = window.stonemarkViewBridge?.subscribe?.((value) => {
    const nextIdentity = identity(value), workspaceChanged = value.workspaceId !== lastWorkspace;
    current = value;
    if (workspaceChanged || nextIdentity !== lastIdentity) { lastWorkspace = value.workspaceId; lastIdentity = nextIdentity; renderHeader(); renderTabs(); renderRecent(); }
    if (workspaceChanged) void renderItems();
  });
  const syncViewportState = (vp) => {
    if (!vp?.mode) return;
    const changed = vp.mode !== viewportMode || (vp.mode === 'custom' && (vp.width !== viewportState.width || vp.height !== viewportState.height));
    viewportState = vp;
    viewportMode = vp.mode;
    if (changed && ctx.isCurrent?.()) renderHeader();
    else updateZoomControls();
  };
  const onStageWheel = (event) => {
    if (event.target instanceof Element && event.target.closest?.('.c-canvas-bar')) return;
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    const ctrlOrMeta = (event.ctrlKey || event.metaKey) && !event.altKey;
    const altOnly = event.altKey && !event.ctrlKey && !event.metaKey;
    const onCanvasBackdrop = Boolean(event.target === canvasWrap || event.target === canvasSlot || event.target === stage);
    if (!ctrlOrMeta && !altOnly && !onCanvasBackdrop && !viewportState.handMode) return;
    const deltaMode = typeof event.deltaMode === 'number' ? event.deltaMode : 0;
    if (!ctrlOrMeta && !altOnly && deltaMode === 0) {
      const absX = Number.isFinite(event.deltaX) ? Math.abs(event.deltaX) : 0;
      const absY = Math.abs(event.deltaY);
      if (absX > absY) return;
      if (isMacPlatform && !viewportState.handMode && absY < 4) return;
    }
    event.preventDefault();
    const payload = {
      deltaY: event.deltaY,
      deltaMode,
    };
    if (typeof canvasSlot.getBoundingClientRect === 'function' && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      const rect = canvasSlot.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        payload.anchorX = event.clientX - rect.left;
        payload.anchorY = event.clientY - rect.top;
      }
    }
    void window.stonemarkDesktop?.zoomCanvasByWheel?.(payload)?.then?.((applied) => {
      if (applied?.mode && ctx.isCurrent?.()) syncViewportState(applied);
    })?.catch?.(() => undefined);
  };
  const stopStagePan = () => {
    if (!stagePanning) return;
    stagePanning = false;
    stagePanPointerId = null;
    canvasWrap.classList.remove('c-panning');
    void window.stonemarkDesktop?.panCanvas?.({ phase: 'end' })?.catch?.(() => undefined);
  };
  const onCanvasPointerDown = (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    stagePanning = true;
    stagePanPointerId = event.pointerId ?? null;
    canvasWrap.classList.add('c-panning');
    if (stagePanPointerId !== null && typeof canvasWrap.setPointerCapture === 'function') {
      try { canvasWrap.setPointerCapture(stagePanPointerId); } catch { /* ignore */ }
    }
    void window.stonemarkDesktop?.panCanvas?.({ phase: 'start' })?.catch?.(() => undefined);
  };
  const onCanvasPointerMove = (event) => {
    if (!stagePanning) return;
    if (stagePanPointerId !== null && event.pointerId !== undefined && event.pointerId !== stagePanPointerId) return;
    event.preventDefault();
    void window.stonemarkDesktop?.panCanvas?.({ phase: 'move' })?.then?.((applied) => {
      if (applied?.mode && ctx.isCurrent?.()) syncViewportState(applied);
    })?.catch?.(() => undefined);
  };
  const onCanvasPointerUp = () => stopStagePan();
  const onCanvasDblClick = (event) => {
    if (event.target instanceof Element && event.target.closest?.('.c-canvas-bar')) return;
    void stepZoom('reset');
  };
  stage.addEventListener('wheel', onStageWheel, { passive: false });
  canvasWrap.addEventListener('pointerdown', onCanvasPointerDown);
  canvasWrap.addEventListener('pointermove', onCanvasPointerMove);
  canvasWrap.addEventListener('pointerup', onCanvasPointerUp);
  canvasWrap.addEventListener('pointercancel', onCanvasPointerUp);
  canvasWrap.addEventListener('dblclick', onCanvasDblClick);
  void window.stonemarkDesktop?.previewViewport?.().then(syncViewportState).catch(() => undefined);
  const unsubscribeViewport = window.stonemarkDesktop?.onPreviewViewport?.(syncViewportState);
  const unsubscribePreviewSignal = window.stonemarkDesktop?.onProductPreviewSignal?.((signal) => {
    if (signal?.type === 'preview-loading' && ctx.isCurrent?.()) setPreviewLoading(Boolean(signal.loading));
  });
  const refreshIssues = () => { if (!internalIssuesUpdate) void renderItems(); };
  window.addEventListener('stonemark:issues-updated', refreshIssues);
  void window.stonemarkViewBridge?.bindCanvas?.(canvasSlot);
  ctx.cleanup?.(() => {
    renderSerial++;
    if (previewLoadingTimer !== null) {
      clearTimeout(previewLoadingTimer);
      previewLoadingTimer = null;
    }
    stopStagePan();
    stage.removeEventListener('wheel', onStageWheel);
    canvasWrap.removeEventListener('pointerdown', onCanvasPointerDown);
    canvasWrap.removeEventListener('pointermove', onCanvasPointerMove);
    canvasWrap.removeEventListener('pointerup', onCanvasPointerUp);
    canvasWrap.removeEventListener('pointercancel', onCanvasPointerUp);
    canvasWrap.removeEventListener('dblclick', onCanvasDblClick);
    unsubscribe?.();
    unsubscribeViewport?.();
    unsubscribePreviewSignal?.();
    window.removeEventListener('stonemark:issues-updated', refreshIssues);
    void window.stonemarkViewBridge?.bindCanvas?.(null);
  });
}
