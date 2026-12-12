(() => {
  const api = window.stonemarkDesktop;
  const $ = (selector) => document.querySelector(selector);
  const dialog = $('#verification-panel');
  const state = { workspaceId: null, reviewId: null, batchId: null, context: null, currentIssue: null, identity: null, revisions: [], changesOffset: null, generation: 0, changeGeneration: 0, busy: false, loading: false, focusReturn: null, canvasOwner: null };
  const statusLabels = { draft: '草稿', unclaimed: '待领取', processing: '处理中', needsRelocation: '待重新定位', waitingRevision: '等待修订', continuable: '待继续', readyForReview: '待复验', passed: '已通过', returned: '已退回' };
  const severityLabels = { low: '低', normal: '普通', high: '高', blocking: '阻塞' };
  const targetLabels = { element: '页面元素', text: '文字', region: '页面区域', screenshot: '整张截图', page: '整页' };

  function say(text, error = false) {
    const node = $('#verification-message');
    node.textContent = text || '';
    node.className = error ? 'flow-error' : 'flow-muted';
  }

  function appendText(root, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text ?? '';
    root.append(node);
    return node;
  }

  function clear() {
    $('#verification-summary').replaceChildren();
    $('#verification-changes').replaceChildren();
    $('#verification-evidence').removeAttribute('src');
    $('#verification-evidence').hidden = true;
    $('#verification-flow').hidden = true;
    $('#verification-flow-select').replaceChildren();
    $('#verification-revision').replaceChildren();
    $('#verification-changes-more').hidden = true;
  }

  async function close() {
    state.generation++;
    if (dialog.open) dialog.close();
    state.context = null;
    state.currentIssue = null;
    state.busy = false;
    state.loading = false;
    $('#verification-refresh').disabled = true;
    for (const id of ['verification-link', 'verification-return-continuable', 'verification-pass', 'verification-return']) $(`#${id}`).disabled = true;
    const owner = state.canvasOwner;
    state.canvasOwner = null;
    if (owner) await window.stonemarkReviewCanvas?.restore(owner);
    if (state.focusReturn?.isConnected) state.focusReturn.focus();
    state.focusReturn = null;
    return true;
  }

  async function load(reviewId, batchId, generation) {
    state.loading = true;
    refreshDecisionControls();
    try {
      await loadContent(reviewId, batchId, generation);
    } finally {
      if (generation === state.generation) {
        state.loading = false;
        refreshDecisionControls();
      }
    }
  }

  async function loadContent(reviewId, batchId, generation) {
    clear();
    say('正在读取该批次冻结的复验资料…');
    const context = await api.getReviewVerification(reviewId, batchId ?? undefined);
    if (generation !== state.generation || context.workspaceId !== state.workspaceId || context.reviewId !== reviewId || (batchId && context.batchId !== batchId)) return;
    const current = await api.getFeedbackIssue(reviewId);
    if (generation !== state.generation || current?.item?.reviewId !== reviewId) return;
    if (!batchId && !context.batchId) context.batchId = current.item?.batchId ?? null;
    if (batchId && context.batchId !== batchId) return;
    state.batchId = context.batchId ?? null;
    state.context = context;
    state.currentIssue = current.item;
    const currentBatch = Boolean(context.batchId && current.item?.batchId === context.batchId);
    refreshDecisionControls();
    const draft = context.sourceDraft;
    const summary = $('#verification-summary');
    appendText(summary, 'h2', draft.fields.expected);
    appendText(summary, 'p', `${statusLabels[context.item?.status] || '历史快照'} · 批次 ${context.batchId || '无'} · 原证据修订 ${context.evidenceRevisionId} · 目标修订 ${context.targetRevisionId}`);
    appendText(summary, 'p', `实际起始修订：${context.baseRevisionId || '未记录'} · 匹配复验修订：${context.reviewRevisionId || '未记录'}`);
    appendText(summary, 'p', `实际表现：${draft.fields.actual || '未填写'} · 严重程度：${severityLabels[draft.fields.severity] || '普通'}`);
    appendText(summary, 'p', `复现步骤：${draft.fields.reproduction || '未填写'}`);
    if (context.currentTarget) appendText(summary, 'p', `当前目标：${context.currentTarget.path} · ${context.currentTarget.revisionId} · ${targetLabels[context.currentTarget.target.kind] || '页面目标'}`);
    if (context.item?.report) {
      appendText(summary, 'h3', 'AI 回报');
      const report = context.item.report;
      appendText(summary, 'p', `处理结果：${({ fixed: '已修改', noChange: '检查后无需修改', blocked: '处理受阻', needsRelocation: '需要重新定位' })[report.result] || '未提供结果'}`);
      if (report.note) appendText(summary, 'p', `处理说明：${report.note}`);
      if (report.result === 'blocked' && report.reason) appendText(summary, 'p', `受阻原因：${report.reason}`);
      if (report.retestMethod) appendText(summary, 'p', `复验方法：${report.retestMethod}`);
      if (report.targetCheck) {
        const check = report.targetCheck;
        appendText(summary, 'p', `目标检查：${[check.outcome, check.checkedRevisionId && `检查修订 ${check.checkedRevisionId}`, check.evidenceRevisionId && `证据修订 ${check.evidenceRevisionId}`, check.targetRevisionId && `目标修订 ${check.targetRevisionId}`, check.rationale].filter(Boolean).join(' · ')}`);
      }
      for (const file of report.checkedFiles || []) appendText(summary, 'p', `已检查：${file.path || file} · SHA-256 ${file.sha256 || ''}`);
      for (const change of report.changes || []) appendText(summary, 'p', change.state === 'deleted' ? `已删除：${change.path} · 文件当前不存在` : `已修改：${change.path} · SHA-256 ${change.sha256 || '未提供'}`);
    }
    const historyLabels = { created: '已创建', claimed: '已领取', report: '已回报', relocated: '已重新定位', revisionLinked: '已关联修订', passed: '已通过', returned: '已退回', comment: '评论' };
    for (const history of context.history || []) appendText(summary, 'p', `${historyLabels[history.kind] || '处理记录'} · ${history.message}${history.revisionId ? ` · ${history.revisionId}` : ''}`);

    let evidenceError = false;
    try {
      const evidence = await api.getFeedbackEvidence(reviewId, context.batchId ?? undefined);
      if (generation !== state.generation || state.context !== context) return;
      const dataUrl = typeof evidence === 'string' ? evidence : evidence?.dataUrl;
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) { $('#verification-evidence').src = dataUrl; $('#verification-evidence').hidden = false; }
    } catch (error) { evidenceError = true; if (generation === state.generation && state.context === context) say(`原证据读取失败：${error.message}。复验资料仍可查看，可点刷新重试。`, true); }
    if (!(await loadRevisions(generation, context))) return;
    if (!(await loadChanges(generation, context, 0, false))) return;
    if (generation !== state.generation || state.context !== context) return;
    renderFlows(context);
    if (!evidenceError) say(!currentBatch ? '这是历史批次快照，只能查看。' : '复验资料已读取。');
  }

  async function loadRevisions(generation, context) {
    const all = [];
    let offset = 0;
    while (true) {
      const page = await api.revisionHistory(context.workspaceId, offset);
      if (generation !== state.generation || state.context !== context) return false;
      all.push(...(page.revisions || []));
      if (page.nextOffset === null || page.nextOffset === undefined) break;
      offset = page.nextOffset;
    }
    state.revisions = all;
    const select = $('#verification-revision');
    select.replaceChildren();
    for (const revision of all) {
      const option = document.createElement('option');
      option.value = revision.revisionId;
      option.textContent = revision.revisionId;
      select.append(option);
    }
    select.value = context.reviewRevisionId || context.targetRevisionId || '';
    return true;
  }

  async function loadChanges(generation, context, offset, append) {
    const changeGeneration = ++state.changeGeneration;
    const page = await api.revisionChanges(context.workspaceId, $('#verification-revision').value || context.targetRevisionId, context.baseRevisionId || context.evidenceRevisionId, offset);
    if (generation !== state.generation || changeGeneration !== state.changeGeneration || state.context !== context) return false;
    const root = $('#verification-changes');
    if (!append) root.replaceChildren();
    for (const change of page.changes || page.items || []) appendText(root, 'p', `${change.kind === 'deleted' ? '删除' : change.kind === 'added' ? '新增' : '修改'} · ${change.path || '文件'} · 修改前 SHA-256 ${change.beforeSha256 || '无'} · 修改后 SHA-256 ${change.afterSha256 || '无'}`);
    state.changesOffset = page.nextOffset ?? null;
    $('#verification-changes-more').hidden = state.changesOffset === null;
    return true;
  }

  function renderFlows(context) {
    if (!context.flowSummaries?.length) return;
    const section = $('#verification-flow');
    section.hidden = false;
    const select = $('#verification-flow-select');
    for (const flow of context.flowSummaries) {
      const option = document.createElement('option');
      option.value = flow.flowId;
      option.textContent = `${flow.name} · v${flow.version} · ${flow.stepCount} 步`;
      select.append(option);
    }
  }

  function isMutable() {
    const item = state.currentIssue;
    return Boolean(item && item.batchId === state.batchId && ['readyForReview', 'waitingRevision', 'continuable', 'returned'].includes(item.status));
  }

  function refreshDecisionControls() {
    const context = state.context, item = state.currentIssue;
    const currentBatch = Boolean(context?.batchId && item?.batchId === context.batchId);
    const canLink = currentBatch && ['waitingRevision', 'continuable', 'readyForReview', 'returned'].includes(item?.status);
    const selected = $('#verification-revision').value;
    const needsLink = Boolean(context?.reviewRevisionId && selected && selected !== context.reviewRevisionId);
    const locked = state.loading || state.busy || !context;
    $('#verification-refresh').disabled = state.loading || state.busy || !dialog.open || !state.reviewId || !state.workspaceId;
    $('#verification-link').disabled = locked || !canLink;
    $('#verification-return-continuable').disabled = locked || !currentBatch || !['waitingRevision', 'continuable'].includes(item?.status);
    $('#verification-pass').disabled = locked || !currentBatch || item?.status !== 'readyForReview' || !context.reviewRevisionId || needsLink;
    $('#verification-return').disabled = locked || !currentBatch || item?.status !== 'readyForReview' || !context.reviewRevisionId || needsLink;
    if (!locked && needsLink) say(`所选修订 ${selected} 尚未关联。请先填写关联说明并点击“关联到所选修订”。`);
  }

  async function submit(action) {
    if (state.busy || state.loading || !state.context || !isMutable()) return say('资料仍在加载，或当前批次状态不允许修改。', true);
    const generation = state.generation;
    const context = state.context;
    state.busy = true;
    refreshDecisionControls();
    try {
      await action(context);
      if (generation !== state.generation || state.context !== context) return;
      say('处理结果已保存。');
      await load(context.reviewId, context.batchId, generation);
    } catch (error) {
      if (generation === state.generation) say(`保存失败：${error.message}。输入仍保留，可重试。`, true);
    } finally {
      if (generation === state.generation) { state.busy = false; refreshDecisionControls(); }
    }
  }

  async function open(options) {
    if (baselineDialog.open || baselineOpening || baselineCanvasOwner || baselineDialogOwner) await closeBaselineDialog();
    else baselineGeneration++;
    if (window.stonemarkDelivery?.isOpen() && !(await window.stonemarkDelivery.closeForOtherDialog())) return false;
    const owner = window.stonemarkFlowContext?.();
    if (owner?.kind !== 'workspace' || !owner.workspaceId) return say('请先打开已登记工作区。', true);
    if ($('#project-panel').open || $('#restart-preview-dialog').open) return say('请先关闭其他对话框。', true);
    if (baselineDialog.open && !(await closeForOtherDialog())) return false;
    if (window.stonemarkFeedback?.isOpen() && !(await window.stonemarkFeedback.closeForOtherDialog())) return false;
    if (window.stonemarkFlow?.isOpen() && !(await window.stonemarkFlow.closeForOtherDialog())) return false;
    if (window.stonemarkReview?.isOpen() && !(await window.stonemarkReview.closeForOtherDialog())) return false;
    if (dialog.open) await close();
    state.workspaceId = owner.workspaceId;
    state.reviewId = options.reviewId;
    state.batchId = options.batchId ?? null;
    state.busy = false;
    state.loading = true;
    const generation = ++state.generation;
    const nextIdentity = `${owner.workspaceId}:${state.reviewId}:${state.batchId || 'current'}`;
    if (nextIdentity !== state.identity) {
      $('#verification-link-reason').value = '';
      $('#verification-decision-reason').value = '';
      state.identity = nextIdentity;
    }
    state.focusReturn = document.activeElement;
    const canvasOwner = Symbol('verification-panel');
    state.canvasOwner = canvasOwner;
    let shown = false;
    try {
      await window.stonemarkReviewCanvas?.suspend(canvasOwner);
      if (generation !== state.generation || state.workspaceId !== window.stonemarkFlowContext?.()?.workspaceId) return false;
      dialog.showModal();
      shown = true;
      $('#verification-close').focus();
      try { await load(state.reviewId, state.batchId, generation); }
      catch (error) { if (generation === state.generation) say(`读取复验资料失败：${error.message}。可点“刷新复验资料”重试。`, true); }
      return true;
    } catch (error) {
      if (generation === state.generation) say(`无法打开复验面板：${error.message}。可重试打开。`, true);
      return false;
    } finally {
      if (!shown) {
        if (state.canvasOwner === canvasOwner) state.canvasOwner = null;
        await window.stonemarkReviewCanvas?.restore(canvasOwner);
      }
    }
  }

  $('#verification-close').addEventListener('click', () => void close());
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); void close(); });
  $('#verification-refresh').addEventListener('click', () => { if (state.busy || state.loading) return; const generation = ++state.generation; state.busy = false; void load(state.reviewId, state.batchId, generation).catch(error => { if (generation === state.generation) say(`刷新失败：${error.message}`, true); }); });
  $('#verification-revision').addEventListener('change', () => { const context = state.context, generation = state.generation; refreshDecisionControls(); if (context) void loadChanges(generation, context, 0, false).catch(error => { if (generation === state.generation && state.context === context) say(`变更读取失败：${error.message}`, true); }); });
  $('#verification-changes-more').addEventListener('click', () => { const context = state.context, generation = state.generation; if (context && state.changesOffset !== null) void loadChanges(generation, context, state.changesOffset, true).catch(error => { if (generation === state.generation && state.context === context) say(`变更读取失败：${error.message}`, true); }); });
  $('#verification-compare').addEventListener('click', async () => {
    const context = state.context; if (!context) return;
    try { await api.openReviewComparison({ reviewId: context.reviewId, batchId: context.batchId ?? undefined, revisionId: $('#verification-revision').value }); }
    catch (error) { if (state.context === context) say(`打开修订对比失败：${error.message}`, true); }
  });
  $('#verification-open').addEventListener('click', async () => {
    const context = state.context; if (!context) return;
    const revisionId = $('#verification-revision').value || context.reviewRevisionId;
    const openAction = () => api.openVerificationRevision({ reviewId: context.reviewId, batchId: context.batchId ?? undefined, revisionId });
    await close();
    const result = await window.stonemarkRequestPreviewAction?.(openAction);
    if (!result) say('预览未打开。若当前页面有未保存输入，请确认后重试。', true);
  });
  $('#verification-link').addEventListener('click', () => void submit(async (context) => {
    const revisionId = $('#verification-revision').value;
    const reason = $('#verification-link-reason').value.trim();
    if (!revisionId || !reason) throw new Error('请选择修订并填写关联说明');
    await api.resolveFeedbackIssue(context.reviewId, revisionId, reason, context.batchId);
  }));
  $('#verification-return-continuable').addEventListener('click', () => void submit(async (context) => {
    const reason = $('#verification-link-reason').value.trim();
    if (!reason) throw new Error('请填写退回待继续的说明');
    await api.resolveFeedbackIssue(context.reviewId, null, reason, context.batchId);
  }));
  $('#verification-pass').addEventListener('click', () => void submit(async (context) => { if (!context.reviewRevisionId) throw new Error('请先关联实际复验修订'); if ($('#verification-revision').value !== context.reviewRevisionId) throw new Error('所选修订尚未关联为实际复验修订，请先填写说明并关联。'); await api.decideFeedbackIssue(context.reviewId, context.reviewRevisionId, 'pass', $('#verification-decision-reason').value.trim() || '人工复验通过', context.batchId); }));
  $('#verification-return').addEventListener('click', () => void submit(async (context) => {
    const reason = $('#verification-decision-reason').value.trim();
    if (!reason) throw new Error('退回前请填写原因');
    if (!context.reviewRevisionId) throw new Error('请先关联实际复验修订');
    if ($('#verification-revision').value !== context.reviewRevisionId) throw new Error('所选修订尚未关联为实际复验修订，请先填写说明并关联。');
    await api.decideFeedbackIssue(context.reviewId, context.reviewRevisionId, 'return', reason, context.batchId);
  }));
  $('#verification-flow-replay').addEventListener('click', async () => {
    const context = state.context; if (!context || !context.batchId) return;
    try {
      const flow = await api.getPublishedFlow(context.batchId, $('#verification-flow-select').value);
      if (state.context !== context) return;
      const targetRevisionId = $('#verification-revision').value || context.reviewRevisionId || context.targetRevisionId;
      await close();
      await window.stonemarkFlow?.openPublishedForReplay({ batchId: context.batchId, flow, targetRevisionId });
    } catch (error) { if (state.context === context) say(`打开批次冻结流程失败：${error.message}`, true); }
  });

  const baselineDialog = $('#set-baseline-dialog');
  let baselineRestorePromise = Promise.resolve();
  let baselineGeneration = 0, baselineFocus = null, baselinePendingWorkspace = null, baselineOpening = false, baselineCanvasOwner = null, baselineDialogOwner = null;
  async function closeBaselineDialog() {
    baselineGeneration++;
    baselineOpening = false;
    baselinePendingWorkspace = null;
    const pendingOwner = baselineCanvasOwner; baselineCanvasOwner = null;
    if (baselineDialog.open) baselineDialog.close();
    const dialogOwner = baselineDialogOwner; baselineDialogOwner = null;
    const releases = [];
    if (pendingOwner) releases.push(window.stonemarkReviewCanvas?.restore(pendingOwner));
    if (dialogOwner && dialogOwner !== pendingOwner) releases.push(window.stonemarkReviewCanvas?.restore(dialogOwner));
    baselineRestorePromise = Promise.all(releases.filter(Boolean));
    await baselineRestorePromise;
    if (baselineFocus?.isConnected && (!baselineFocus.getClientRects || baselineFocus.getClientRects().length > 0) && !baselineFocus.hidden && !document.querySelectorAll('dialog[open]').length) baselineFocus.focus();
    baselineFocus = null;
  }
  $('#set-baseline').addEventListener('click', async () => {
    if (baselineDialog.open || baselineOpening) return;
    const generation = ++baselineGeneration;
    const startingWorkspace = window.stonemarkFlowContext?.()?.workspaceId;
    const canvasOwner = Symbol('baseline-canvas');
    baselineCanvasOwner = canvasOwner;
    baselineOpening = true;
    baselinePendingWorkspace = startingWorkspace;
    let shown = false;
    $('#set-baseline-message').textContent = '';
    try {
      if (window.stonemarkDelivery?.isOpen() && !(await window.stonemarkDelivery.closeForOtherDialog())) return;
      if (generation !== baselineGeneration || startingWorkspace !== window.stonemarkFlowContext?.()?.workspaceId) return;
      if (window.stonemarkFeedback?.isOpen() && !(await window.stonemarkFeedback.closeForOtherDialog())) return;
      if (generation !== baselineGeneration || startingWorkspace !== window.stonemarkFlowContext?.()?.workspaceId) return;
      if (window.stonemarkHandoff?.isOpen() && !(await window.stonemarkHandoff.close())) return;
      if (generation !== baselineGeneration || startingWorkspace !== window.stonemarkFlowContext?.()?.workspaceId) return;
      if (window.stonemarkFlow?.isOpen() && !(await window.stonemarkFlow.closeForOtherDialog())) return;
      if (generation !== baselineGeneration || startingWorkspace !== window.stonemarkFlowContext?.()?.workspaceId) return;
      if (window.stonemarkReview?.isOpen() && !(await window.stonemarkReview.closeForOtherDialog())) return;
      if (generation !== baselineGeneration || startingWorkspace !== window.stonemarkFlowContext?.()?.workspaceId) return;
      const selection = await window.stonemarkCurrentBaselineSelection();
      if (generation !== baselineGeneration || startingWorkspace !== window.stonemarkFlowContext?.()?.workspaceId) return;
      baselineDialog.dataset.workspaceId = selection.workspaceId;
      baselineDialog.dataset.generation = String(generation);
      baselineFocus = document.activeElement;
      baselineDialog.dataset.workspaceId = selection.workspaceId;
      baselineDialog.dataset.revisionId = selection.revisionId;
      baselineDialog.dataset.scenarioId = selection.scenarioId || '';
      baselineDialog.dataset.entryPageId = selection.entryPageId || '';
      $('#set-baseline-summary').textContent = `修订 ${selection.revisionId} · 场景 ${selection.scenarioId || '默认场景'} · 入口 ${selection.entryPageId || '未解析'}`;
      if (!selection.entryPageId) { $('#set-baseline-message').textContent = '无法解析该修订所选场景的入口页。'; window.stonemarkReviewMessage?.('无法解析该修订所选场景的入口页。'); return; }
      await window.stonemarkReviewCanvas?.suspend(canvasOwner);
      if (generation !== baselineGeneration || selection.workspaceId !== window.stonemarkFlowContext?.()?.workspaceId) return;
      baselineDialog.showModal();
      baselineDialogOwner = canvasOwner;
      if (baselineCanvasOwner === canvasOwner) baselineCanvasOwner = null;
      shown = true;
      $('#set-baseline-confirm').focus();
    } catch (error) { if (generation === baselineGeneration) { $('#set-baseline-message').textContent = `无法准备演示基线：${error.message}`; window.stonemarkReviewMessage?.(`无法准备演示基线：${error.message}`); } }
    finally {
      if (baselineCanvasOwner === canvasOwner && !shown) { baselineCanvasOwner = null; await window.stonemarkReviewCanvas?.restore(canvasOwner); }
      else if (baselineDialogOwner === canvasOwner && !shown) { baselineDialogOwner = null; await window.stonemarkReviewCanvas?.restore(canvasOwner); }
      if (generation === baselineGeneration) { baselineOpening = false; baselinePendingWorkspace = null; }
    }
  });
  baselineDialog.addEventListener('cancel', (event) => { event.preventDefault(); void closeBaselineDialog(); });
  baselineDialog.addEventListener('close', () => {
    const token = baselineDialogOwner; baselineDialogOwner = null;
    if (token) baselineRestorePromise = window.stonemarkReviewCanvas?.restore(token) || Promise.resolve();
    if (baselineFocus?.isConnected && (!baselineFocus.getClientRects || baselineFocus.getClientRects().length > 0) && !baselineFocus.hidden) baselineFocus.focus();
    baselineFocus = null;
  });
  $('#set-baseline-cancel').addEventListener('click', () => { void closeBaselineDialog(); });
  $('#set-baseline-confirm').addEventListener('click', async () => {
    const selection = { workspaceId: baselineDialog.dataset.workspaceId, revisionId: baselineDialog.dataset.revisionId, scenarioId: baselineDialog.dataset.scenarioId || null, entryPageId: baselineDialog.dataset.entryPageId };
    const generation = Number(baselineDialog.dataset.generation);
    $('#set-baseline-confirm').disabled = true;
    try {
      const result = await window.stonemarkCommitBaseline(selection);
      if (generation === baselineGeneration && selection.workspaceId === window.stonemarkFlowContext?.()?.workspaceId && result) { baselineDialog.close(); window.stonemarkReviewMessage?.(`已将 ${selection.revisionId} 设为演示基线。`); }
    } catch (error) { if (generation === baselineGeneration) $('#set-baseline-message').textContent = `设置演示基线失败：${error.message}`; }
    finally { if (generation === baselineGeneration) $('#set-baseline-confirm').disabled = false; }
  });
  $('#open-baseline-external').addEventListener('click', async () => {
    try { await window.stonemarkOpenSavedBaselineExternal?.(); }
    catch (error) { $('#set-baseline-message').textContent = `系统浏览器打开失败：${error.message}`; }
  });

  function preview(_previewState, kind) {
    const workspaceId = kind === 'workspace' ? window.stonemarkFlowContext?.()?.workspaceId || null : null;
    if (state.workspaceId && workspaceId !== state.workspaceId) state.generation++;
    if (baselineOpening && workspaceId !== baselinePendingWorkspace) {
      baselineGeneration++; baselineOpening = false; baselinePendingWorkspace = null;
      const token = baselineCanvasOwner; baselineCanvasOwner = null;
      if (token) baselineRestorePromise = window.stonemarkReviewCanvas?.restore(token) || Promise.resolve();
    }
    if (dialog.open && state.workspaceId && workspaceId !== state.workspaceId) void close();
    if (baselineDialog.open && baselineDialog.dataset.workspaceId && workspaceId !== baselineDialog.dataset.workspaceId) void closeBaselineDialog();
  }

  async function closeForOtherDialog() {
    if (dialog.open && !(await close())) return false;
    if (baselineDialog.open || baselineOpening || baselineCanvasOwner || baselineDialogOwner) await closeBaselineDialog();
    else baselineGeneration++;
    await baselineRestorePromise;
    return true;
  }

  window.stonemarkVerification = { open, close, closeForOtherDialog, isOpen: () => dialog.open || baselineDialog.open || baselineOpening, preview };
})();
