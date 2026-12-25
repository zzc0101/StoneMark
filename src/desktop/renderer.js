const desktop = window.stonemarkDesktop;
const query = (selector) => document.querySelector(selector);

window.stonemarkReviewMessage = showMessage;
function showMessage(message) {
  const node = query('#message');
  node.textContent = message;
  node.classList.add('show');
  setTimeout(() => node.classList.remove('show'), 3500);
}

async function runAction(action) {
  try {
    const result = await action();
    if (typeof result === 'string' && result.trim() && /[\u3400-\u9fff]/u.test(result)) showMessage(result.trim());
    return result;
  } catch (error) {
    const message = String(error?.message ?? error).replace(/^(?:Error:\s*)?Error invoking remote method '[^']+':\s*Error:\s*/u, '');
    showMessage(`操作失败：${message}`);
    return null;
  }
}

function selectedRevision() {
  return query('#revision').value;
}

function selectedScenario() {
  return query('#scenario').value || null;
}

let revisionHistory = null;
let revisionInfoCache = new Map();
let revisionRefreshBusy = false;
let workspaceGeneration = 0;
let historyPollTimer = null;
let scenarioRevisionId = null;
let scenarioLoadGeneration = 0;
const scenarioChoiceByRevision = new Map();
const explicitScenarioChoiceByRevision = new Set();
let initialOpenInFlightKey = null;
let initialOpenSuppressedKey = null;
let initialOpenRetryAfter = 0;
let previewSelectionGeneration = 0;
function renderRevisionOptions(history, preferredRevision) {
  revisionHistory = history;
  const select = query('#revision');
  const previous = preferredRevision || select.value;
  const existing = [...select.options].map((option) => `${option.value}:${option.textContent}`).join('|');
  const incoming = (history.revisions || []).map((revision) => `${revision.revisionId}:${revision.revisionId === history.latestRevisionId ? ' · 最新' : ''}${history.baseline?.revisionId === revision.revisionId ? ' · 基线' : ''}`).join('|');
  if (existing !== incoming) {
    select.replaceChildren();
    for (const revision of history.revisions || []) {
      const option = node('option', `${revision.revisionId}${revision.revisionId === history.latestRevisionId ? ' · 最新' : ''}${history.baseline?.revisionId === revision.revisionId ? ' · 基线' : ''}`, { value: revision.revisionId });
      select.append(option);
    }
  }
  select.value = (history.revisions || []).some((item) => item.revisionId === previous) ? previous : history.latestRevisionId || '';
  const available = select.options.length > 0;
  const scenariosReady = context?.kind !== 'workspace' || (scenarioRevisionId === select.value && !query('#scenario').disabled);
  query('#open-baseline').hidden = !(activeWorkspaceId && history.baseline);
  query('#revision').disabled = !available;
  query('#scenario').disabled = !available || !scenariosReady;
  query('#open').disabled = !available || !scenariosReady;
  query('#external').disabled = !available || !scenariosReady;
  query('#replay').disabled = context?.kind === 'workspace' ? !activeWorkspaceId : !available;
  query('#capture').disabled = true;
  if (activeWorkspaceId && context?.kind === 'workspace') {
    const scan = history.status?.state === 'error' ? `扫描失败：${history.status.error?.message || '原因未知'}；仍可打开历史修订` : history.status?.state === 'scanning' ? '正在扫描项目变更' : history.status?.state === 'pending' ? '等待扫描项目' : '修订已更新';
    query('#status').textContent = `项目工作区 · ${activeWorkspaceId} · ${history.latestRevisionId ? `最新 ${history.latestRevisionId}` : '尚无修订'}${history.baseline?.revisionId ? ` · 基线 ${history.baseline.revisionId}` : ''} · ${scan}`;
  }
  if (scenarioRevisionId !== select.value) void updateScenarioOptions();
  window.stonemarkFlow?.applyLocks();
}
async function updateScenarioOptions() {
  if (!activeWorkspaceId || context?.kind !== 'workspace' || !query('#revision').value) return;
  const revisionId = query('#revision').value;
  const workspaceId = activeWorkspaceId; const generation = workspaceGeneration;
  const loadGeneration = ++scenarioLoadGeneration;
  if (scenarioRevisionId === revisionId) return;
  const hasSavedChoice = explicitScenarioChoiceByRevision.has(revisionId);
  const priorScenario = hasSavedChoice ? scenarioChoiceByRevision.get(revisionId) : undefined;
  scenarioRevisionId = revisionId; const select = query('#scenario'); select.disabled = true; query('#open').disabled = true; query('#external').disabled = true; select.replaceChildren(node('option', '正在读取场景…', { value: '' }));
  let info = revisionInfoCache.get(`${workspaceId}:${revisionId}`);
  try { if (!info) { info = await desktop.revisionInfo(workspaceId, revisionId); if (generation !== workspaceGeneration || loadGeneration !== scenarioLoadGeneration || workspaceId !== activeWorkspaceId || revisionId !== query('#revision').value) return; revisionInfoCache.set(`${workspaceId}:${revisionId}`, info); } }
  catch (error) { if (generation === workspaceGeneration && loadGeneration === scenarioLoadGeneration && workspaceId === activeWorkspaceId && revisionId === query('#revision').value) { notice(`读取修订场景失败：${error?.message ?? error}`, true); select.disabled = false; query('#open').disabled = false; query('#external').disabled = false; scenarioRevisionId = null; } return; }
  if (generation !== workspaceGeneration || loadGeneration !== scenarioLoadGeneration || workspaceId !== activeWorkspaceId || revisionId !== query('#revision').value) return;
  select.replaceChildren(node('option', '默认演示', { value: '' }));
  for (const scenario of info.project.scenarios || []) select.append(node('option', scenario.name, { value: scenario.id }));
  const selected = priorScenario !== undefined ? priorScenario : info.project.defaultScenarioId || '';
  select.value = [...select.options].some((option) => option.value === selected) ? selected : '';
  select.disabled = false; query('#open').disabled = false; query('#external').disabled = false;
  await maybeOpenInitialPreview(revisionId, select.value || null);
  window.stonemarkFlow?.applyLocks();
}
async function loadRevisionHistory(preferredRevision, refresh = false) {
  if (!activeWorkspaceId || context?.kind !== 'workspace' || (revisionRefreshBusy && !refresh)) return;
  const workspaceId = activeWorkspaceId; const generation = workspaceGeneration;
  if (!refresh) revisionRefreshBusy = true;
  try {
    if (refresh) await desktop.refreshRevisions(workspaceId);
    let history = await desktop.revisionHistory(workspaceId);
    if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) return;
    if (!revisionHistory || history.latestRevisionId !== revisionHistory.latestRevisionId) {
      let offset = history.nextOffset; const all = [...history.revisions];
      while (offset !== null && offset !== undefined) { const page = await desktop.revisionHistory(workspaceId, offset); if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) return; all.push(...page.revisions); offset = page.nextOffset; }
      history = { ...history, revisions: all };
    } else {
      const known = new Map((revisionHistory.revisions || []).map((item) => [item.revisionId, item]));
      for (const item of history.revisions || []) known.set(item.revisionId, item);
      history = { ...history, revisions: [...known.values()] };
    }
    renderRevisionOptions(history, query('#revision').value);
    publishViewBridge();
    if (!history.revisions?.length && query('#open')) query('#open').disabled = true;
    if (history.status?.state === 'error') notice(`修订扫描失败：${history.status.error?.message || '未知原因'}。仍可打开最近可用的历史修订。`, true);
    else if (!history.revisions?.length) notice(history.status?.state === 'scanning' || history.status?.state === 'pending' ? '正在生成首次修订；完成后可在此选择并打开。' : '尚无已发布修订，真实预览暂不可用。');
    else if (refresh) notice(`修订列表已刷新，共 ${history.revisions.length} 个可用修订。`);
    const selected = query('#revision').value;
    const info = selected && revisionInfoCache.get(`${workspaceId}:${selected}`);
    if (info && scenarioRevisionId === selected && !query('#scenario').disabled) void maybeOpenInitialPreview(selected, selectedScenario());
  } catch (error) {
    if (generation === workspaceGeneration && workspaceId === activeWorkspaceId) notice(`修订列表暂不可用：${error?.message ?? error}。可重试刷新，或继续使用已显示的历史修订。`, true);
  } finally { if (!refresh && generation === workspaceGeneration) revisionRefreshBusy = false; }
}
function startRevisionPolling() { if (historyPollTimer) clearInterval(historyPollTimer); historyPollTimer = setInterval(() => { if (context?.kind === 'workspace' && activeWorkspaceId) void loadRevisionHistory(); }, 1800); }
async function maybeOpenInitialPreview(revisionId, scenarioId) {
  const key = activeWorkspaceKey;
  if (!key || initialOpenedKey === key || initialOpenSuppressedKey === key || initialOpenInFlightKey === key || !revisionId || context?.kind !== 'workspace') return;
  if (previewState?.workspaceId === key) { initialOpenedKey = key; return; }
  if (Date.now() < initialOpenRetryAfter) return;
  const generation = workspaceGeneration;
  const selectionGeneration = previewSelectionGeneration;
  const expectedScenario = scenarioId ?? null;
  initialOpenInFlightKey = key;
  query('#scenario').value = scenarioId || '';
  let retryCurrentSelection = false;
  try {
    if (generation !== workspaceGeneration || key !== activeWorkspaceKey) return;
    const defaults = await desktop.resolvePreviewDefaults({ revisionId, ...(explicitScenarioChoiceByRevision.has(revisionId) ? { scenarioId } : {}) });
    const choiceChanged = selectionGeneration !== previewSelectionGeneration || selectedRevision() !== revisionId || (explicitScenarioChoiceByRevision.has(revisionId) && selectedScenario() !== expectedScenario);
    if (generation !== workspaceGeneration || key !== activeWorkspaceKey || defaults.workspaceId !== activeWorkspaceId || defaults.revisionId !== revisionId || choiceChanged || initialOpenSuppressedKey === key) {
      retryCurrentSelection = generation === workspaceGeneration && key === activeWorkspaceKey && initialOpenSuppressedKey !== key && !initialOpenedKey;
      return;
    }
    const effectiveScenarioId = explicitScenarioChoiceByRevision.has(revisionId) ? scenarioId : defaults.scenarioId;
    query('#scenario').value = effectiveScenarioId || '';
    if (generation !== workspaceGeneration || key !== activeWorkspaceKey || selectionGeneration !== previewSelectionGeneration || selectedRevision() !== revisionId || initialOpenSuppressedKey === key) {
      retryCurrentSelection = generation === workspaceGeneration && key === activeWorkspaceKey && initialOpenSuppressedKey !== key && !initialOpenedKey;
      return;
    }
    await desktop.openRevision(activeWorkspaceId, revisionId, effectiveScenarioId, false, defaults.entryPageId || undefined);
    if (generation !== workspaceGeneration || key !== activeWorkspaceKey) return;
    initialOpenedKey = key;
    updateCanvasBounds(true);
  } catch (error) { if (generation === workspaceGeneration && key === activeWorkspaceKey) { initialOpenRetryAfter = Date.now() + 2500; notice(`最新修订暂时无法打开，稍后会重试：${error.message}`, true); } }
  finally {
    if (initialOpenInFlightKey === key) initialOpenInFlightKey = null;
    if (retryCurrentSelection && generation === workspaceGeneration && key === activeWorkspaceKey && !initialOpenedKey && !initialOpenSuppressedKey) queueMicrotask(() => { void maybeOpenInitialPreview(selectedRevision(), selectedScenario()); });
  }
}
query('#revision').addEventListener('change', () => { previewSelectionGeneration++; scenarioRevisionId = null; void updateScenarioOptions(); });
query('#scenario').addEventListener('change', () => { previewSelectionGeneration++; if (context?.kind === 'workspace') { const revisionId = query('#revision').value; scenarioChoiceByRevision.set(revisionId, query('#scenario').value); explicitScenarioChoiceByRevision.add(revisionId); } });

let viewportState = { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1 };
let viewportDraftMode = null;
let viewportRequest = Promise.resolve();
let viewportRequestGeneration = 0;
function renderViewport(state) {
  if (!state) return;
  viewportState = state;
  if (!viewportDraftMode) query('#viewport-mode').value = state.mode;
  query('#preview-zoom').value = String(state.zoom);
  if (!viewportDraftMode) query('#custom-viewport').hidden = state.mode !== 'custom';
  if (state.mode === 'custom' && !viewportDraftMode) { query('#viewport-width').value = state.width; query('#viewport-height').value = state.height; }
  const displayedMode = viewportDraftMode || state.mode;
  query('#preview-zoom').disabled = displayedMode === 'responsive' || viewportDraftMode === 'custom';
  query('#viewport-status').textContent = state.mode === 'responsive' ? (state.isCustomZoom ? `随画布 · 显示 ${Math.round(state.displayScale * 100)}%` : '随画布 · 自动适配') : `实际视口 ${state.width} × ${state.height} CSS px · 显示 ${Math.round(state.displayScale * 100)}%`;
}
async function setViewport(options) {
  if (typeof desktop.setPreviewViewport !== 'function' || typeof desktop.onPreviewViewport !== 'function' || typeof desktop.previewViewport !== 'function') { showMessage('此桌面版本尚未提供完整视口控制，请重启应用后重试。'); return; }
  const generation = ++viewportRequestGeneration;
  const workspaceGenerationAtRequest = workspaceGeneration;
  const workspaceKeyAtRequest = activeWorkspaceKey;
  const expectedWorkspaceId = context?.kind === 'workspace' ? activeWorkspaceId : undefined;
  const requestIsCurrent = () => generation === viewportRequestGeneration && workspaceGenerationAtRequest === workspaceGeneration && workspaceKeyAtRequest === activeWorkspaceKey;
  viewportRequest = viewportRequest.then(async () => {
    if (!requestIsCurrent()) return;
    const result = await desktop.setPreviewViewport(options, expectedWorkspaceId);
    if (requestIsCurrent()) renderViewport(result);
  }).then(() => { if (requestIsCurrent()) { viewportDraftMode = null; renderViewport(viewportState); } }).catch((error) => { if (requestIsCurrent()) { viewportDraftMode = null; renderViewport(viewportState); showViewportError(error?.message ?? error); } });
  return viewportRequest;
}
query('#viewport-mode').addEventListener('change', (event) => {
  const mode = event.currentTarget.value;
  viewportDraftMode = mode;
  if (mode === 'custom') { query('#custom-viewport').hidden = false; query('#preview-zoom').disabled = true; query('#viewport-width').focus(); return; }
  void setViewport({ mode, zoom: query('#preview-zoom').value === 'fit' ? 'fit' : Number(query('#preview-zoom').value) });
});
query('#viewport-apply').addEventListener('click', () => {
  const width = Number(query('#viewport-width').value); const height = Number(query('#viewport-height').value);
  const bad = !Number.isInteger(width) || width < 240 || width > 2560 || !Number.isInteger(height) || height < 240 || height > 2560;
  if (bad) { showMessage('自定义宽度和高度必须是 240–2560 之间的整数。'); ( !Number.isInteger(width) || width < 240 || width > 2560 ? query('#viewport-width') : query('#viewport-height')).focus(); return; }
  viewportDraftMode = 'custom';
  void setViewport({ mode: 'custom', width, height, zoom: query('#preview-zoom').value === 'fit' ? 'fit' : Number(query('#preview-zoom').value) });
});
query('#preview-zoom').addEventListener('change', (event) => { const mode = viewportDraftMode || viewportState.mode; if (viewportDraftMode) viewportDraftMode = mode; void setViewport({ mode, ...(mode === 'custom' ? { width: viewportState.width, height: viewportState.height } : {}), zoom: event.currentTarget.value === 'fit' ? 'fit' : Number(event.currentTarget.value) }); });
if (typeof desktop.onPreviewViewport === 'function') desktop.onPreviewViewport(renderViewport);
if (typeof desktop.previewViewport === 'function') desktop.previewViewport().then(renderViewport).catch((error) => showViewportError(`无法读取视口设置：${error?.message ?? error}`));
let lastViewportError = '';
let lastViewportErrorAt = 0;
function showViewportError(message) {
  const text = `视口设置失败：${message}。请检查当前选项或重试。`;
  const now = Date.now();
  if (text === lastViewportError && now - lastViewportErrorAt < 1500) return;
  lastViewportError = text; lastViewportErrorAt = now; showMessage(text);
}
if (typeof desktop.onPreviewViewportError === 'function') desktop.onPreviewViewportError(showViewportError);

async function openSelectedPreview(selection = null) {
  previewSelectionGeneration++;
  const generation = workspaceGeneration; const key = activeWorkspaceKey; const workspaceId = context?.workspaceId;
  const revisionId = selection && Object.hasOwn(selection, 'revisionId') ? selection.revisionId : selectedRevision();
  const scenarioId = selection && Object.hasOwn(selection, 'scenarioId') ? selection.scenarioId : selectedScenario();
  if (!revisionId) throw new Error('尚无可打开的修订；首次快照生成后可重新尝试。');
  if (context?.kind === 'workspace') initialOpenSuppressedKey = key;
  const entryPageId = selectedEntryPageId(workspaceId, revisionId, scenarioId, selection?.entryPageId);
  const result = context?.kind === 'workspace' ? await desktop.openRevision(workspaceId, revisionId, scenarioId, false, entryPageId) : await desktop.open(revisionId, scenarioId);
  if (generation === workspaceGeneration && key === activeWorkspaceKey) updateCanvasBounds(true); return result;
}
function selectedEntryPageId(workspaceId, revisionId, scenarioId, explicitEntryPageId) {
  if (explicitEntryPageId !== undefined && explicitEntryPageId !== null) return explicitEntryPageId;
  if (previewState?.workspaceId === workspaceId && previewState.revisionId === revisionId && (previewState.scenarioId ?? null) === scenarioId) return previewState.entryPageId;
  return undefined;
}
const restartDialog = query('#restart-preview-dialog'); let focusBeforeRestart = null; let restartPending = false;
function requestPreviewAction(action) {
  if (restartPending) return Promise.resolve(null);
  if (window.stonemarkDelivery?.isOpen()) return window.stonemarkDelivery.closeForOtherDialog().then((closed) => closed ? requestPreviewAction(action) : null);
  if (window.stonemarkFeedback?.isOpen()) return window.stonemarkFeedback.closeForOtherDialog().then((closed) => closed ? requestPreviewAction(action) : null);
  if (window.stonemarkFlow?.isOpen()) return window.stonemarkFlow.closeForOtherDialog().then((closed) => closed ? requestPreviewAction(action) : null);
  if (window.stonemarkReview?.isOpen()) return window.stonemarkReview.closeForOtherDialog().then((closed) => closed ? requestPreviewAction(action) : null);
  if (window.stonemarkVerification?.isOpen()) return window.stonemarkVerification.closeForOtherDialog().then((closed) => closed ? requestPreviewAction(action) : null);
  if (previewState?.hasUnsavedInput) {
    focusBeforeRestart = document.activeElement; restartPending = true; restartAction = action;
    return new Promise((resolve) => {
      restartResolve = resolve;
      suspendCanvas();
      void flushCanvasBounds().then(() => {
        if (panel.open) { restartPending = false; restartAction = null; restartResolve = null; canvasSuspended = !isWorkbenchVisible(); updateCanvasBounds(true); focusBeforeRestart = null; resolve(null); return; }
        if (restartDialog.open || !restartPending) return;
        restartDialog.showModal(); query('#cancel-preview-restart').focus();
      }).catch((error) => { restartPending = false; restartAction = null; restartResolve = null; canvasSuspended = false; updateCanvasBounds(true); showMessage(`无法暂停画布：${error?.message ?? error}`); if (visible(focusBeforeRestart)) focusBeforeRestart.focus(); resolve(null); });
    });
  }
  return runAction(action);
}
window.stonemarkOpenFeedbackRevision = (revisionId, pageId, scenarioId) => requestPreviewAction(() => desktop.openRevision(activeWorkspaceId, revisionId, scenarioId ?? null, false, pageId ?? undefined));
let recoveryGeneration = 0;
let recoveryWorkspaceId = null;
let recoveryRevisionId = null;
if (typeof desktop.onPreviewRecovery === 'function') desktop.onPreviewRecovery((payload) => {
  if (payload.workspaceId !== activeWorkspaceId) return;
  recoveryGeneration++;
  recoveryWorkspaceId = payload.workspaceId;
  recoveryRevisionId = payload.revisionId || null;
  if (!payload.available) {
    query('#recovery-notice').hidden = true;
    query('#recovery-reason').textContent = '';
    recoveryWorkspaceId = null;
    recoveryRevisionId = null;
    return;
  }
  query('#recovery-title').textContent = payload.available ? '预览连接已中断' : '预览恢复状态';
  query('#recovery-reason').textContent = payload.reason || '桌面预览未能继续显示。可重试连接，或重开页面。';
  query('#recovery-page').disabled = !payload.pagePath;
  query('#recovery-entry').disabled = !payload.available;
  query('#recovery-notice').hidden = false;
});
for (const mode of ['page', 'entry']) query(mode === 'page' ? '#recovery-page' : '#recovery-entry').addEventListener('click', () => {
  const token = recoveryGeneration, workspaceId = recoveryWorkspaceId, revisionId = recoveryRevisionId;
  void requestPreviewAction(async () => {
    if (token !== recoveryGeneration || workspaceId !== activeWorkspaceId) throw new Error('工作区已变化，请重试恢复。');
    const result = await desktop.recoverPreview(mode);
    if (token !== recoveryGeneration || workspaceId !== activeWorkspaceId || result.workspaceId !== workspaceId || result.revisionId !== revisionId) return;
    query('#recovery-reason').textContent = result.message || '已提交恢复请求。';
    query('#recovery-notice').hidden = true;
  });
});
query('#recovery-retry').addEventListener('click', async () => {
  const token = recoveryGeneration, workspaceId = recoveryWorkspaceId;
  query('#recovery-retry').disabled = true;
  try {
    const result = await desktop.retry();
    if (token !== recoveryGeneration || workspaceId !== activeWorkspaceId) return;
    if (result.workspaceId && result.workspaceId !== workspaceId) throw new Error('重试回包属于其他工作区。');
    const service = await desktop.getServiceStatus();
    if (token !== recoveryGeneration || workspaceId !== activeWorkspaceId) return;
    query('#recovery-reason').textContent = `服务重试完成：${service.ready ? '已就绪' : '仍未就绪'} · 工作区 ${result.workspaceId || workspaceId}。`;
  } catch (error) { if (token === recoveryGeneration) query('#recovery-reason').textContent = `服务重试失败：${error.message || error}`; }
  finally { query('#recovery-retry').disabled = false; }
});
query('#recovery-dismiss').addEventListener('click', () => { recoveryGeneration++; query('#recovery-notice').hidden = true; });
window.stonemarkRequestPreviewAction = requestPreviewAction;
window.stonemarkFlowContext = () => ({ kind: context?.kind || null, workspaceId: context?.kind === 'workspace' ? activeWorkspaceId : null, pageId: previewState?.pageId || null, revisionId: previewState?.revisionId || selectedRevision(), scenarioId: previewState ? previewState.scenarioId : selectedScenario(), pages: activeIndex?.pages || [] });
window.stonemarkCurrentBaselineSelection = async () => {
  if (context?.kind !== 'workspace' || !activeWorkspaceId) throw new Error('请先打开已登记工作区。');
  const revisionId = selectedRevision(), scenarioId = selectedScenario();
  if (!revisionId) throw new Error('请先选择修订。');
  const generation = workspaceGeneration, workspaceId = activeWorkspaceId;
  const info = await desktop.revisionInfo(workspaceId, revisionId);
  if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) throw new Error('工作区已切换，请重新选择修订。');
  const project = info.project;
  const scenario = scenarioId ? (project.scenarios || []).find((item) => item.id === scenarioId) : null;
  const entryPageId = scenario?.entryPageId || project.entryPageId;
  if (!entryPageId) throw new Error('该修订没有可用入口页。');
  return { workspaceId, revisionId, scenarioId: scenarioId || null, entryPageId };
};
window.stonemarkDeliverySnapshot = async () => {
  if (context?.kind !== 'workspace' || !activeWorkspaceId) return { kind: context?.kind || null, workspaceId: null, generation: workspaceGeneration, revisions: [], baseline: null, selectedRevision: '', selectedScenario: '' };
  const workspaceId = activeWorkspaceId, generation = workspaceGeneration;
  let history = await desktop.revisionHistory(workspaceId);
  if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) throw new Error('工作区已切换，请重新打开交付面板。');
  const revisions = [...(history.revisions || [])];
  let offset = history.nextOffset;
  while (offset !== null && offset !== undefined) {
    const page = await desktop.revisionHistory(workspaceId, offset);
    if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) throw new Error('工作区已切换，请重新打开交付面板。');
    revisions.push(...(page.revisions || [])); offset = page.nextOffset;
  }
  const currentCanvas = previewState?.workspaceId === workspaceId ? {
    revisionId: previewState.revisionId,
    scenarioId: previewState.scenarioId,
    entryPageId: previewState.entryPageId,
  } : null;
  return { kind: 'workspace', workspaceId, generation, revisions, baseline: history.baseline || null, currentCanvas, selectedRevision: selectedRevision(), selectedScenario: selectedScenario() };
};
window.stonemarkRefreshDeliveryRevisions = async () => {
  if (context?.kind !== 'workspace' || !activeWorkspaceId) throw new Error('请先打开已登记工作区。');
  const workspaceId = activeWorkspaceId, generation = workspaceGeneration;
  await loadRevisionHistory(selectedRevision(), true);
  if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) throw new Error('工作区已切换，请重试。');
  return window.stonemarkDeliverySnapshot();
};
window.stonemarkApplyTransferredWorkspace = async (result) => {
  const expectedWorkspaceId = result?.workspace?.workspaceId;
  if (!expectedWorkspaceId) throw new Error('导入结果缺少工作区身份。');
  const generation = workspaceGeneration;
  const startingWorkspaceId = activeWorkspaceId;
  const startingContext = context;
  const fresh = await desktop.context();
  if (generation !== workspaceGeneration || activeWorkspaceId !== startingWorkspaceId || context !== startingContext) throw new Error('读取导入工作区时，当前项目已切换。请确认后再打开导入结果。');
  if (fresh?.kind !== 'workspace' || fresh.workspaceId !== expectedWorkspaceId) throw new Error('导入工作区尚未成为当前工作区，请从已登记工作区重新打开。');
  if (result.mode === 'merge') {
    if (expectedWorkspaceId !== startingWorkspaceId || fresh.workspaceId !== startingWorkspaceId) throw new Error('合并目标已变化，请重新检查当前工作区。');
    let history = await desktop.revisionHistory(startingWorkspaceId);
    if (generation !== workspaceGeneration || activeWorkspaceId !== startingWorkspaceId || context !== startingContext) throw new Error('刷新合并结果时，当前项目已切换。');
    const revisions = [...(history.revisions || [])];
    let offset = history.nextOffset;
    while (offset !== null && offset !== undefined) {
      const page = await desktop.revisionHistory(startingWorkspaceId, offset);
      if (generation !== workspaceGeneration || activeWorkspaceId !== startingWorkspaceId || context !== startingContext) throw new Error('刷新合并结果时，当前项目已切换。');
      revisions.push(...(page.revisions || []));
      offset = page.nextOffset;
    }
    history = { ...history, revisions };
    renderRevisionOptions(history, selectedRevision());
    return true;
  }
  let index = null;
  try { index = await desktop.projectIndex(expectedWorkspaceId); } catch { /* 使用导入上下文里的固定项目快照。 */ }
  if (generation !== workspaceGeneration || activeWorkspaceId !== startingWorkspaceId || context !== startingContext || fresh.workspaceId !== expectedWorkspaceId) throw new Error('当前工作区已变化，未切换到旧导入结果。');
  context = fresh;
  await enterWorkspace({ context: fresh, index, directory: fresh.directory }, { forceSessionReset: true });
  return true;
};
window.stonemarkCommitBaseline = async (selection) => {
  const result = await desktop.setRevisionBaseline(selection);
  if (selection.workspaceId !== activeWorkspaceId) return null;
  await loadRevisionHistory(selectedRevision());
  return result;
};
window.stonemarkOpenSavedBaselineExternal = async () => {
  if (context?.kind !== 'workspace' || !activeWorkspaceId || !revisionHistory?.baseline) {
    showMessage('当前工作区尚未设置演示基线。');
    return null;
  }
  const workspaceId = activeWorkspaceId, generation = workspaceGeneration, baseline = revisionHistory.baseline;
  const result = await desktop.openRevision(workspaceId, baseline.revisionId, baseline.scenarioId ?? null, true, baseline.entryPageId);
  if (workspaceId !== activeWorkspaceId || generation !== workspaceGeneration) return null;
  return result;
};
query('#open').addEventListener('click', () => {
  const generation = workspaceGeneration;
  const selection = { workspaceId: context?.workspaceId, revisionId: selectedRevision(), scenarioId: selectedScenario() };
  requestPreviewAction(() => {
    if (selection.workspaceId !== context?.workspaceId || generation !== workspaceGeneration) throw new Error('当前工作区已变化，请重新选择修订和场景后再试。');
    return openSelectedPreview(selection);
  });
});
let restartAction = null, restartResolve = null;
query('#cancel-preview-restart').addEventListener('click', () => restartDialog.close());
query('#confirm-preview-restart').addEventListener('click', () => { const action = restartAction, resolve = restartResolve; restartResolve = null; restartDialog.close(); if (action) void runAction(action).then(result => resolve?.(result)); });
restartDialog.addEventListener('cancel', (event) => { event.preventDefault(); restartDialog.close(); });
restartDialog.addEventListener('close', () => { restartPending = false; restartAction = null; const resolve = restartResolve; restartResolve = null; canvasSuspended = !isWorkbenchVisible(); updateCanvasBounds(true); if (visible(focusBeforeRestart)) focusBeforeRestart.focus(); else focusWorkbench(); focusBeforeRestart = null; resolve?.(null); });
query('#replay').addEventListener('click', () => {
  if (context?.kind === 'workspace') {
    if (!activeWorkspaceId || !window.stonemarkFlow?.openForReplay) {
      notice('当前工作区的流程回放入口暂不可用，请稍后重试。', true);
      return;
    }
    void window.stonemarkFlow.openForReplay();
    return;
  }
  runAction(() => desktop.replay(selectedRevision(), selectedScenario()));
});
query('#handoff-open').addEventListener('click', () => void window.stonemarkHandoff?.open());
query('#capture').addEventListener('click', () => runAction(async () => {
  const result = await desktop.capture();
  if (typeof result === 'string') return `截图已保存：${result}`;
  const state = result.storage;
  query('#status').textContent = `已连接 · 工作区 ${context.workspaceId} · 对象 ${state?.objectCount ?? 0} · 证据 ${state?.evidenceCount ?? 0}`;
  return `截图已保存至工作区，证据 ID：${result.evidenceId}`;
}));
query('#external').addEventListener('click', () => runAction(async () => {
  const generation = workspaceGeneration; const workspaceId = context?.workspaceId; const revisionId = selectedRevision(); const scenarioId = selectedScenario();
  if (!revisionId) throw new Error('请先选择一个可用修订。');
  const entryPageId = selectedEntryPageId(workspaceId, revisionId, scenarioId);
  if (context?.kind === 'workspace') {
    if (generation !== workspaceGeneration || workspaceId !== context?.workspaceId) throw new Error('当前工作区已变化，请重试。');
    return desktop.openRevision(workspaceId, revisionId, scenarioId, true, entryPageId);
  }
  return desktop.external(revisionId, scenarioId);
}));
query('#open-baseline').addEventListener('click', () => runAction(async () => {
  previewSelectionGeneration++;
  initialOpenSuppressedKey = activeWorkspaceKey;
  const baseline = revisionHistory?.baseline;
  if (!baseline || context?.kind !== 'workspace') throw new Error('此工作区尚未设置演示基线。');
  const generation = workspaceGeneration; const workspaceId = activeWorkspaceId;
  const selection = { workspaceId, revisionId: baseline.revisionId, scenarioId: baseline.scenarioId ?? null, entryPageId: baseline.entryPageId };
  requestPreviewAction(async () => {
    if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) throw new Error('当前工作区已变化，请重新打开演示基线。');
    let info = revisionInfoCache.get(`${workspaceId}:${baseline.revisionId}`);
    if (!info) {
      info = await desktop.revisionInfo(workspaceId, baseline.revisionId);
      if (generation !== workspaceGeneration || workspaceId !== activeWorkspaceId) throw new Error('工作区已变化，已取消打开基线。');
      revisionInfoCache.set(`${workspaceId}:${baseline.revisionId}`, info);
    }
    query('#revision').value = baseline.revisionId;
    const scenarioSelect = query('#scenario'); scenarioSelect.replaceChildren(node('option', '默认演示', { value: '' }));
    for (const scenario of info.project.scenarios || []) scenarioSelect.append(node('option', scenario.name, { value: scenario.id }));
    scenarioSelect.value = baseline.scenarioId ?? ''; scenarioRevisionId = baseline.revisionId;
    scenarioChoiceByRevision.set(baseline.revisionId, baseline.scenarioId ?? '');
    return openSelectedPreview(selection);
  });
}));

function addRetryButton() {
  query('#retry-projects').hidden = false;
}
query('#retry-projects').addEventListener('click', async (event) => {
  await refreshRecentProjects(event.currentTarget);
});

function signalBootReady(detail) {
  if (window.__stonemarkBootReady) return;
  window.__stonemarkBootReady = detail;
  window.dispatchEvent(new CustomEvent('stonemark:boot-ready', { detail }));
}
let context;
if (location.hash.startsWith('#/share/viewer')) {
  signalBootReady({ ok: true, kind: 'viewer' });
} else desktop.context().then(async (value) => {
  context = value;
  if (context.kind === 'workspace') {
    activeWorkspaceId = context.workspaceId; activeWorkspaceKey = context.workspaceId;
    query('#status').textContent = `已连接 · 工作区 ${context.workspaceId} · ${context.storage?.saving ? '正在保存' : '已保存'}`;
    try {
      const [list, liveIndex] = await Promise.all([desktop.listProjects(), desktop.projectIndex(context.workspaceId).catch(() => null)]);
      const entry = list.find((item) => item.workspaceId === context.workspaceId);
      const index = liveIndex || makeFrozenIndex(context.project);
      renderIndex({ context, index, directory: entry?.directory || context.directory });
      if (!liveIndex) notice('实时索引暂不可用；当前页面树来自已保存项目快照。');
    } catch (error) {
      renderIndex({ context, index: makeFrozenIndex(context.project), directory: context.directory });
      notice(`实时索引暂不可用，已显示冻结项目：${error.message}`, true);
    }
    void loadRevisionHistory(); startRevisionPolling();
    signalBootReady({ ok: true, kind: 'workspace' });
    return;
  }
  query('#legacy-home').hidden = false; query('#legacy-preview').hidden = true;
  query('#status').textContent = context.startupConnectionError ? `工作区服务未连接 · ${context.startupConnectionError}` : '内置演示可离线使用';
  if (context.startupConnectionError && !recentProjectsLoaded && !query('#home-notice').textContent) { query('#home-notice').textContent = `${context.startupConnectionError}。可打开已登记工作区重新定位，或使用内置演示。`; query('#home-notice').dataset.error = 'true'; }
  signalBootReady({ ok: !context.startupConnectionError, kind: context.kind || 'demo' });
}).catch((error) => {
  query('#legacy-home').hidden = false; query('#legacy-preview').hidden = true;
  query('#status').textContent = `工作区连接失败：${error?.message ?? error}`;
  if (!recentProjectsLoaded) { query('#home-notice').textContent = `工作区连接失败：${error?.message ?? error}。可打开项目、查看已登记工作区或使用内置演示。`; query('#home-notice').dataset.error = 'true'; addRetryButton(); }
  signalBootReady({ ok: false, kind: 'error' });
});
const panel = query('#project-panel');
let activeWorkspaceId = null;
let activeIndex = null;
let currentProject = null;
let currentInspection = null;
let inFlight = false;
let previousPanelState = null;
let recentProjectsLoaded = false;
const node = (tag, text, attrs = {}) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value); return el; };
function notice(text, isError = false) { const target = query('#project-notice'); target.textContent = text; target.className = isError ? 'bad' : 'status-text'; }
async function busy(button, action) { if (inFlight) return; inFlight = true; const priorDisabled = button?.disabled; if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); } try { await action(); } catch (error) { if (!query('#legacy-home').hidden) { query('#home-notice').textContent = error?.message ?? String(error); } else notice(error?.message ?? String(error), true); } finally { inFlight = false; if (button?.isConnected) { button.disabled = priorDisabled; button.removeAttribute('aria-busy'); } } }
function makeButton(label, fn, parent = query('#project-actions')) { const b = node('button', label); b.addEventListener('click', () => busy(b, fn)); parent.append(b); return b; }
function labelInput(caption, value, id, parent, type = 'text') { const wrap = node('div'); const label = node('label', caption, { for: id }); const input = node('input', undefined, { id, type, value: value ?? '' }); wrap.append(label, node('br'), input); parent.append(wrap); return input; }
async function showPanel() {
  if (window.stonemarkDelivery?.isOpen() && !(await window.stonemarkDelivery.closeForOtherDialog())) return;
  if (window.stonemarkFlow?.isOpen() && !(await window.stonemarkFlow.closeForOtherDialog())) return;
  if (window.stonemarkFeedback?.isOpen() && !(await window.stonemarkFeedback.closeForOtherDialog())) return;
  if (window.stonemarkReview && !(await window.stonemarkReview.closeForOtherDialog())) return;
  if (!previousPanelState) previousPanelState = capturePanelState();
  suspendCanvas();
  await flushCanvasBounds();
  query('#legacy-home').hidden = true;
  if (!panel.open) { focusBeforeDialog = document.activeElement; panel.showModal(); query('#close-project-panel').focus(); updateCanvasBounds(); }
}
function capturePanelState() {
  return {
    hidden: !panel.open,
    focus: document.activeElement,
    homeHidden: query('#legacy-home').hidden,
    workbenchHidden: query('#legacy-preview').hidden,
    title: query('#project-title-dialog').textContent,
    location: query('#project-location-dialog').textContent,
    tree: [...query('#tree-dialog').childNodes],
    details: [...query('#project-details').childNodes],
    actions: [...query('#project-actions').childNodes],
    search: query('#page-search-dialog').value,
    notice: query('#project-notice').textContent,
  };
}
async function restorePanelState() {
  await desktop.cancelProjectSelection();
  if (previousPanelState) {
    const saved = previousPanelState;
    query('#project-title-dialog').textContent = saved.title;
    query('#project-location-dialog').textContent = saved.location;
    query('#tree-dialog').replaceChildren(...saved.tree);
    query('#project-details').replaceChildren(...saved.details);
    query('#project-actions').replaceChildren(...saved.actions);
    query('#page-search-dialog').value = saved.search;
    query('#project-notice').textContent = saved.notice;
    if (saved.hidden && panel.open) panel.close();
    else if (!saved.hidden && !panel.open) panel.showModal();
    query('#legacy-home').hidden = saved.homeHidden;
    query('#legacy-preview').hidden = saved.workbenchHidden;
    updateCanvasBounds();
  }
  if (panel.open) panel.close();
  currentInspection = null;
  previousPanelState = null;
}
function renderTree(index) {
  const term = query('#page-search').value.trim().toLowerCase();
  const dialogTerm = query('#page-search-dialog').value.trim().toLowerCase();
  const draw = (tree, filter) => {
    tree.replaceChildren(); let count = 0;
    for (const module of index.project.modules || []) {
      const section = node('section'); section.append(node('h3', `模块 ${module.directory}`, { class: 'group' }));
      const pages = node('ul');
      for (const page of index.pages.filter((item) => item.moduleId === module.id)) {
        if (filter && !`${page.name} ${page.path} ${page.pageId}`.toLowerCase().includes(filter)) continue;
        count++; const item = node('li'); const status = page.status === 'present' ? '正常' : page.status === 'snapshot' ? '历史快照页面' : page.status === 'missing' ? '文件缺失' : page.status === 'unsafe' ? '路径不安全' : '格式无效';
        const button = node('button', `${page.name}${page.pageId === index.project.entryPageId ? ' · 默认入口' : ''}`, { class: 'tree-item', type: 'button', 'data-page-id': page.pageId, 'data-path': page.path });
        button.append(node('small', `${page.path} · ${status}`, { class: page.status === 'present' ? '' : 'bad' })); item.append(button); pages.append(item);
      }
      section.append(pages); tree.append(section);
    }
    if (!count) tree.append(node('p', '没有匹配的页面。可清除搜索词，或从待登记页面添加。'));
  };
  draw(query('#tree'), term); draw(query('#tree-dialog'), dialogTerm); syncTreeCurrentPage();
}
function renderIndex(result, options = {}) {
  previousPanelState = null; query('#legacy-home').hidden = true; query('#legacy-preview').hidden = false;
  const { context: projectContext, index } = result; context = projectContext; const contextValue = projectContext;
  const nextKey = contextValue.workspaceId || contextValue.kind;
  window.stonemarkSettings?.workspaceChanged(nextKey, options.forceSessionReset === true);
  if (activeWorkspaceKey !== nextKey || options.forceSessionReset === true) {
    if (restartPending) { restartPending = false; restartAction = null; focusBeforeRestart = null; if (restartDialog.open) restartDialog.close(); }
    workspaceGeneration += 1; previewSelectionGeneration += 1; revisionRefreshBusy = false; revisionInfoCache = new Map(); revisionHistory = null; scenarioRevisionId = null; scenarioLoadGeneration += 1; scenarioChoiceByRevision.clear(); explicitScenarioChoiceByRevision.clear(); initialOpenedKey = null; initialOpenInFlightKey = null; initialOpenSuppressedKey = null; initialOpenRetryAfter = 0; activeWorkspaceKey = nextKey; previewState = null; syncPreview(null); query('#revision').replaceChildren(node('option', '等待修订', { value: '' })); query('#revision').value = ''; query('#scenario').replaceChildren(node('option', '默认演示', { value: '' })); query('#scenario').value = '';
  }
  activeWorkspaceId = contextValue.workspaceId; activeIndex = index; currentProject = { context: contextValue, index, directory: result.directory || contextValue.directory };
  if (!panel.open) { canvasSuspended = false; updateCanvasBounds(true); }
  for (const id of ['revision','scenario','open','external']) query(`#${id}`).disabled = true;
  query('#replay').disabled = contextValue.kind === 'workspace' ? !contextValue.workspaceId : true; query('#capture').disabled = false;
  query('#status').textContent = `项目工作区 · ${contextValue.workspaceId}`;
  query('#project-title').textContent = index.project.name; query('#project-location').textContent = `工作区 ${contextValue.workspaceId} · 项目 ${index.project.projectId} · ${currentProject.directory || ''}`; query('#project-location').title = query('#project-location').textContent;
  query('#project-title-dialog').textContent = index.project.name; query('#project-location-dialog').textContent = currentProject.directory || '';
  query('#project-details').replaceChildren(); query('#project-actions').replaceChildren(); renderTree(index);
  const details = query('#project-details');
  for (const page of index.pages.filter((p) => p.status !== 'present' && p.status !== 'snapshot')) details.append(node('p', `页面状态：${page.path}（${statusText(page.status)}）`, { class: 'bad pathrow' }));
  for (const resource of index.resources) details.append(node('p', `资源：${resource.path}（${statusText(resource.status)}）`, { class: 'pathrow' }));
  for (const scenario of index.scenarios) details.append(node('p', `场景：${scenario.name} · 入口 ${scenario.entryPageId} · ${scenario.fixturePath}（${statusText(scenario.status)}）`, { class: 'pathrow' }));
  if (index.candidates.length) { details.append(node('h3', '待登记页面')); for (const candidate of index.candidates) { const row = node('div', `${candidate.name} · ${candidate.path} · 建议模块 ${candidate.suggestedModuleDirectory}`, { class: 'pathrow', 'data-path': candidate.path }); details.append(row); const register = makeButton(`登记 ${candidate.name}`, () => registrationForm(candidate), details); register.dataset.action = 'registration'; register.dataset.path = candidate.path; } }
  if (contextValue.kind === 'workspace') {
    makeButton('刷新项目索引', async () => { const workspaceId = activeWorkspaceId; await desktop.refreshRevisions(workspaceId); activeIndex = await desktop.projectIndex(workspaceId); renderIndex({ context: currentProject.context, index: activeIndex, directory: currentProject.directory }, { skipRevisionLoad: true }); await loadRevisionHistory(selectedRevision()); notice('项目索引与修订列表已刷新'); }).dataset.action = 'refresh';
    makeButton('查看修订变更', async () => {
      const revisionId = selectedRevision(); if (!revisionId) throw new Error('请先选择修订');
      const result = await desktop.revisionChanges(activeWorkspaceId, revisionId, undefined);
      const list = query('#project-details'); list.replaceChildren(node('h3', `${result.fromRevisionId || '起始'} → ${result.toRevisionId} 的变更`));
      if (!result.changes.length) list.append(node('p', '此修订没有文件变更。'));
      for (const change of result.changes) list.append(node('p', `${change.kind === 'added' ? '新增' : change.kind === 'deleted' ? '删除' : '修改'} · ${change.path}`, { class: 'pathrow' }));
    }).dataset.action = 'revision-changes';
    if (!options.skipRevisionLoad) void loadRevisionHistory(contextValue.revisionId || undefined); startRevisionPolling();
  }
  publishViewBridge();
}
function statusText(status) { return ({ present: '正常', snapshot: '历史快照页面', missing: '文件缺失', unsafe: '路径不安全', invalid: '格式无效', available: '可用', changed: '目录已变化', unavailable: '无法访问' })[status] || status; }
function makeFrozenIndex(project) {
  const modules = (project.modules || []).map((module) => ({ ...module, pages: module.pages || [] }));
  return { project, pages: modules.flatMap((module) => module.pages.map((page) => ({ pageId: page.id, moduleId: module.id, name: page.name, path: `${module.directory === '.' ? '' : `${module.directory}/`}${page.path}`, status: 'snapshot' }))), resources: [], scenarios: project.scenarios || [], candidates: [], manifestVersion: 1 };
}
async function enterWorkspace(result, options = {}) {
  if (!result?.context) throw new Error('工作区响应缺少项目上下文');
  const index = result.index || makeFrozenIndex(result.context.project);
  renderIndex({ ...result, index }, options);
  if (panel.open) panel.close();
  query('#legacy-home').hidden = true; query('#legacy-preview').hidden = false;
  canvasSuspended = false; updateCanvasBounds(true);
  if (result.index === null) notice('实时索引暂不可用；当前页面树来自已保存项目快照，历史修订仍可选择。');
  updateCanvasBounds();
  if (options.fromLegacyDialog && document.body.classList.contains('c-product-mode')) {
    window.dispatchEvent(new CustomEvent('stonemark:workspace-opened', {
      detail: { workspaceId: result.context.workspaceId || null },
    }));
  }
}
function registrationForm(candidate) {
  const parent = query('#project-details'); const form = node('form', undefined, { 'data-action': 'registration' });
  const name = labelInput('页面名称', candidate.name, `reg-name-${Date.now()}`, form);
  const module = node('select', undefined, { id: `reg-module-${Date.now()}` });
  for (const directory of moduleAncestors(candidate.path)) module.append(node('option', directory, { value: directory }));
  const existingModules = new Set(activeIndex.project.modules.map((item) => item.directory));
  for (const option of [...module.options]) {
    if (!existingModules.has(option.value) && option.value !== 'modules' && !option.value.startsWith('modules/')) option.remove();
  }
  module.value = candidate.suggestedModuleDirectory && [...module.options].some((option) => option.value === candidate.suggestedModuleDirectory)
    ? candidate.suggestedModuleDirectory
    : module.options[0]?.value;
  form.append(node('label', '所属模块目录', { for: module.id }), node('br'), module);
  const submit = node('button', '确认登记', { type: 'submit', 'data-action': 'register', 'data-path': candidate.path });
  submit.disabled = module.options.length === 0;
  const cancel = node('button', '取消', { type: 'button', 'data-action': 'cancel' });
  cancel.addEventListener('click', () => form.remove()); form.append(submit, cancel);
  form.addEventListener('submit', async (event) => { event.preventDefault(); const input = { manifestVersion: activeIndex.manifestVersion, path: candidate.path, moduleDirectory: module.value, name: name.value.trim() }; if (!input.name) { notice('请填写页面名称', true); name.focus(); return; } await busy(submit, async () => { activeIndex = await desktop.registerPage(activeWorkspaceId, input); renderIndex({ context: currentProject.context, index: activeIndex, directory: currentProject.directory }); notice('页面已登记'); }); });
  parent.append(form);
}
function moduleAncestors(relativePath) { const parts = relativePath.split('/'); const values = ['.']; for (let i = 1; i < parts.length; i++) values.push(parts.slice(0, i).join('/')); return values; }
query('#choose-project').addEventListener('click', () => busy(query('#choose-project'), async () => {
  previousPanelState = capturePanelState();
  await showPanel();
  try {
    const inspected = await desktop.chooseInspect();
    if (!inspected) { await restorePanelState(); return; }
    currentInspection = inspected; query('#project-title-dialog').textContent = inspected.kind === 'project' ? inspected.index.project.name : inspected.name; query('#project-location-dialog').textContent = inspected.directory;
    const details = query('#project-details'); details.replaceChildren(); query('#project-actions').replaceChildren();
    details.append(node('p', inspected.kind === 'project' ? `已识别项目清单：${inspected.index.project.name}，页面 ${inspected.index.pages.length} 个。` : `发现 ${inspected.pages.length} 个 HTML 页面，请选择入口并确认模块归属。`));
    if (inspected.kind === 'project') makeButton('打开此项目', async () => enterWorkspace(await desktop.openProject(inspected.selectionToken), { fromLegacyDialog: true })).dataset.action = 'open';
    else {
      const entry = node('select', undefined, { id: 'import-entry' }); for (const p of inspected.pages) entry.append(node('option', p.path, { value: p.path })); if (inspected.suggestedEntryPath) entry.value = inspected.suggestedEntryPath;
      details.append(node('label', '默认入口', { for: entry.id }), entry);
      const form = node('form', undefined, { 'data-action': 'initialize-form' }); const name = labelInput('项目名称', inspected.name, 'import-name', form);
      form.append(node('p', '逐页选择模块目录。只有确认初始化时才会写入项目清单。'));
      const moduleSelects = new Map();
      const candidates = node('ul');
      for (const page of inspected.pages) { const li = node('li'); li.append(node('span', page.path)); const select = node('select', undefined, { 'aria-label': `模块归属：${page.path}`, 'data-path': page.path }); for (const d of moduleAncestors(page.path)) select.append(node('option', d, { value: d })); select.value = page.suggestedModuleDirectory || '.'; moduleSelects.set(page.path, select); li.append(select); candidates.append(li); }
      form.append(candidates);
      const submit = node('button', '确认初始化', { type: 'submit', 'data-action': 'init' }); const cancel = node('button', '取消', { type: 'button', 'data-action': 'cancel' });
      cancel.addEventListener('click', () => { void restorePanelState(); }); submit.disabled = inspected.pages.length === 0; form.append(submit, cancel);
      form.addEventListener('submit', (event) => { event.preventDefault(); busy(submit, async () => { const pages = inspected.pages.map((p) => ({ path: p.path, moduleDirectory: moduleSelects.get(p.path).value })); await enterWorkspace(await desktop.initializeProject(inspected.selectionToken, { name: name.value.trim(), entryPath: entry.value, pages }), { fromLegacyDialog: true }); }); }); details.append(form);
    }
  } catch (error) {
    notice(`目录检查失败：${error?.message ?? error}`, true);
    showMessage(`目录检查失败：${error?.message ?? error}`);
  }
}));
query('#show-workspaces').addEventListener('click', () => busy(query('#show-workspaces'), async () => { previousPanelState = capturePanelState(); await showPanel(); query('#project-title-dialog').textContent = '已登记工作区'; const list = await desktop.listProjects(); const details = query('#project-details'); details.replaceChildren(); query('#project-actions').replaceChildren(); for (const item of list) { const row = node('div', `${item.name || item.projectId} · ${item.workspaceId} · ${item.directory} · ${statusText(item.state)}${item.lastOpenedAt ? ` · ${new Date(item.lastOpenedAt).toLocaleString('zh-CN')}` : ''}`, { class: 'pathrow', 'data-workspace-id': item.workspaceId }); details.append(row); if (item.state === 'available' || item.state === 'unavailable') { const action = makeButton(item.state === 'available' ? '打开工作区' : '打开历史修订', async () => enterWorkspace(await desktop.openRegistered(item.workspaceId), { fromLegacyDialog: true }), details); action.dataset.action = 'open-workspace'; action.dataset.workspaceId = item.workspaceId; } if (item.state !== 'available') { const relocate = makeButton('重新定位', async () => { const moved = await desktop.relocate(item.workspaceId); if (moved) await enterWorkspace(moved, { fromLegacyDialog: true }); }, details); relocate.dataset.action = 'relocate'; relocate.dataset.workspaceId = item.workspaceId; } } if (!list.length) details.append(node('p', '尚无已登记工作区，请使用“打开项目”。')); }));
query('#show-demo').addEventListener('click', () => busy(query('#show-demo'), async () => {
  const result = await desktop.demo('R18', 'review-failure'); context = await desktop.context(); query('#legacy-home').hidden = true; query('#legacy-preview').hidden = false; if (panel.open) panel.close();
  activeWorkspaceId = result.workspaceId; activeWorkspaceKey = result.workspaceId; workspaceGeneration += 1; previewState = null; syncPreview(null); initialOpenedKey = null; initialOpenInFlightKey = null; initialOpenSuppressedKey = null; initialOpenRetryAfter = 0; revisionHistory = null; revisionInfoCache = new Map(); if (historyPollTimer) clearInterval(historyPollTimer);
  query('#revision').replaceChildren(node('option', 'R18', { value: 'R18' }), node('option', 'R17', { value: 'R17' })); query('#revision').value = 'R18';
  query('#scenario').replaceChildren(node('option', '默认演示', { value: '' }), node('option', '审核失败', { value: 'review-failure' }), node('option', '审核成功', { value: 'review-success' })); query('#scenario').value = 'review-failure';
  for (const id of ['revision','scenario','open','replay','capture','external']) query(`#${id}`).disabled = false;
  const demoIndex = makeFrozenIndex(context.project); renderIndex({ context, index: demoIndex, directory: '内置演示' }, { skipRevisionLoad: true });
  query('#status').textContent = `内置演示 · ${result.workspaceId} · ${result.revisionId}`;
  for (const id of ['revision','scenario','open','replay','capture','external']) query(`#${id}`).disabled = false;
  previewState = await desktop.previewState().catch(() => null); syncPreview(previewState); updateCanvasBounds();
}));

let previewState = null;
let productCanvasSlot = null;
let productCanvasObserver = null;
const viewBridgeListeners = new Set();
function viewBridgeSnapshot() {
  return Object.freeze({ context, index: activeIndex, directory: currentProject?.directory ?? context?.directory ?? null, preview: previewState, history: revisionHistory, project: currentProject, workspaceId: activeWorkspaceId });
}
function publishViewBridge() {
  const snapshot = viewBridgeSnapshot();
  for (const listener of viewBridgeListeners) listener(snapshot);
}
window.stonemarkViewBridge = Object.freeze({
  snapshot: viewBridgeSnapshot,
  subscribe(listener) { viewBridgeListeners.add(listener); listener(viewBridgeSnapshot()); return () => viewBridgeListeners.delete(listener); },
  adoptWorkspace(result, options) { return enterWorkspace(result, options); },
  bindCanvas(slot) {
    productCanvasObserver?.disconnect();
    productCanvasSlot = slot instanceof Element ? slot : null;
    if (productCanvasSlot) {
      const productSlotVisible = productCanvasSlot.isConnected && !productCanvasSlot.closest('[hidden]');
      if (productSlotVisible) canvasSuspended = false;
      productCanvasObserver = new ResizeObserver(() => updateCanvasBounds());
      productCanvasObserver.observe(productCanvasSlot);
    } else {
      canvasSuspended = true;
    }
    updateCanvasBounds(true);
    return flushCanvasBounds();
  },
  syncCanvasBounds(force = false) {
    updateCanvasBounds(force);
    return flushCanvasBounds();
  },
  flushCanvasBounds,
  setAnnotateAdjustMode(opts) { return desktop.setAnnotateAdjustMode?.(opts); },
  onAnnotateAdjustKey(handler) { return desktop.onAnnotateAdjustKey?.(handler) || (() => {}); },
  openProject() { query('#choose-project').click(); },
  saveCurrent() {
    if (typeof window.stonemarkSaveCurrent === 'function') return window.stonemarkSaveCurrent();
    return query('#review-save')?.click();
  },
});
let lastBoundsKey = '';
let canvasSuspended = true;
const reviewCanvasOwners = new Set();
const defaultReviewCanvasOwner = Symbol('legacy-review-dialog');
let desiredBounds = null;
let boundsQueueRunning = false;
let boundsForceNext = false;
let boundsSendFailed = false;
let boundsQueuePromise = Promise.resolve();
let activeWorkspaceKey = null;
let initialOpenedKey = null;
let focusBeforeDialog = null;
function reportRendererError(error) { query('#project-notice').textContent = `画布状态更新失败：${error?.message ?? error}`; query('#project-notice').className = 'bad'; }
function boundsKey(rect) { return rect ? `${rect.x},${rect.y},${rect.width},${rect.height}` : 'null'; }
function requestCanvasBounds(rect, force = false) {
  desiredBounds = rect;
  if (force) boundsForceNext = true;
  boundsSendFailed = false;
  pumpCanvasBounds();
}
function pumpCanvasBounds() {
  if (boundsQueueRunning || boundsSendFailed || typeof desktop.setCanvasBounds !== 'function') return boundsQueuePromise;
  const key = boundsKey(desiredBounds);
  if (key === lastBoundsKey && !boundsForceNext) return boundsQueuePromise;
  const rect = desiredBounds;
  boundsForceNext = false;
  boundsQueueRunning = true;
  boundsQueuePromise = Promise.resolve().then(() => desktop.setCanvasBounds(rect)).then(() => {
    lastBoundsKey = key;
  }).catch((error) => {
    boundsSendFailed = true;
    reportRendererError(error);
  }).finally(() => {
    boundsQueueRunning = false;
    if (!boundsSendFailed && (boundsKey(desiredBounds) !== lastBoundsKey || boundsForceNext)) pumpCanvasBounds();
  });
  return boundsQueuePromise;
}
async function flushCanvasBounds() {
  while (!boundsSendFailed && (boundsQueueRunning || boundsKey(desiredBounds) !== lastBoundsKey || boundsForceNext)) {
    const pending = pumpCanvasBounds();
    await pending;
    if (boundsQueueRunning) await boundsQueuePromise;
  }
}
function suspendCanvas() {
  canvasSuspended = true;
  requestCanvasBounds(null, true);
}
function isWorkbenchVisible() {
  if (document.body.classList.contains('c-product-mode')) return Boolean(productCanvasSlot?.isConnected && productCanvasSlot.getClientRects().length && !productCanvasSlot.closest('[hidden]'));
  return !query('#legacy-preview').hidden && query('#legacy-home').hidden;
}
function updateCanvasBounds(force = false) {
  const slot = productCanvasSlot || query('#canvas-slot'); const rect = slot.getBoundingClientRect();
  const visible = !canvasSuspended && reviewCanvasOwners.size === 0 && isWorkbenchVisible() && !query('#project-panel').open && rect.width > 0 && rect.height > 0;
  requestCanvasBounds(visible ? { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } : null, force);
}
new ResizeObserver(() => updateCanvasBounds()).observe(query('#canvas-slot'));
query('#canvas-slot').addEventListener('wheel', (event) => {
  const ctrlOrMeta = (event.ctrlKey || event.metaKey) && !event.altKey;
  const altOnly = event.altKey && !event.ctrlKey && !event.metaKey;
  if (!ctrlOrMeta && !altOnly) return;
  if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
  event.preventDefault();
  if (typeof desktop.zoomCanvasByWheel === 'function') {
    void desktop.zoomCanvasByWheel({ deltaY: event.deltaY, deltaMode: typeof event.deltaMode === 'number' ? event.deltaMode : 0 }).catch(() => undefined);
  }
}, { passive: false });
window.addEventListener('resize', () => updateCanvasBounds(true));
window.addEventListener('focus', () => { if (!query('#project-panel').open && isWorkbenchVisible()) updateCanvasBounds(true); });
function syncTreeCurrentPage() {
  for (const button of document.querySelectorAll('#tree [data-page-id], #tree-dialog [data-page-id]')) {
    if (button.dataset.pageId === previewState?.pageId) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}
function syncPreview(state) {
  if (state && activeWorkspaceKey && state.workspaceId !== activeWorkspaceKey) return;
  const previousIdentity = previewState ? `${previewState.workspaceId}:${previewState.revisionId}:${previewState.scenarioId ?? ''}` : null;
  previewState = state;
  const legacyMode = location.hash === '#legacy' || (!document.body.classList.contains('c-product-mode') && query('#legacy-home') && !query('#legacy-home').hidden);
  if (legacyMode) {
    if (window.stonemarkReview) window.stonemarkReview.preview(state, context?.kind);
    if (window.stonemarkFeedback) void window.stonemarkFeedback.preview(state, context?.kind);
    if (window.stonemarkHandoff) window.stonemarkHandoff.preview(state, context?.kind);
    if (window.stonemarkFlow) window.stonemarkFlow.preview(state, context?.kind);
    if (window.stonemarkReplay) window.stonemarkReplay.preview(state, context?.kind);
    if (window.stonemarkVerification) window.stonemarkVerification.preview(state, context?.kind);
    if (window.stonemarkDelivery) window.stonemarkDelivery.preview(state, context?.kind);
  }
  query('#nav-back').disabled = !state?.canGoBack; query('#nav-forward').disabled = !state?.canGoForward;
  query('#current-page').textContent = state ? `${state.pageName || state.pagePath || '当前页面'} · ${state.revisionId}` : '尚未打开页面';
  syncTreeCurrentPage();
  const identity = state ? `${state.workspaceId}:${state.revisionId}:${state.scenarioId ?? ''}` : null;
  if (identity && identity !== previousIdentity) updateCanvasBounds(true);
  publishViewBridge();
}
window.stonemarkReviewCanvas = {
  suspend: async (owner = defaultReviewCanvasOwner) => { reviewCanvasOwners.add(owner); updateCanvasBounds(true); await flushCanvasBounds(); },
  restore: async (owner = defaultReviewCanvasOwner) => { reviewCanvasOwners.delete(owner); updateCanvasBounds(true); await flushCanvasBounds(); },
};
window.stonemarkReviewOpenPage = async (pageId) => { const t=previewState; if(t?.workspaceId&&t?.revisionId) await desktop.openPage(t.workspaceId,t.revisionId,t.scenarioId??null,pageId); };
if (typeof desktop.onPreviewState === 'function') desktop.onPreviewState(syncPreview);
if (typeof desktop.previewState === 'function') desktop.previewState().then(syncPreview).catch(reportRendererError);
query('#nav-back').addEventListener('click', () => void desktop.navigatePreview('back'));
query('#nav-forward').addEventListener('click', () => void desktop.navigatePreview('forward'));
query('#toggle-tree').addEventListener('click', (event) => {
  const side = query('.side.left'); const hidden = side.hidden = !side.hidden; query('#layout').classList.toggle('tree-hidden', hidden); event.currentTarget.setAttribute('aria-expanded', String(!hidden)); event.currentTarget.textContent = hidden ? '展开页面树' : '收起页面树';
  if (hidden && query('.side.left').contains(document.activeElement)) event.currentTarget.focus(); updateCanvasBounds();
});
query('#toggle-issues').addEventListener('click', (event) => {
  const side = query('#issues'); const hidden = side.hidden = !side.hidden; query('#layout').classList.toggle('issues-hidden', hidden);
  event.currentTarget.setAttribute('aria-expanded', String(!hidden)); event.currentTarget.textContent = hidden ? '展开问题栏' : '收起问题栏'; if (hidden) event.currentTarget.focus(); updateCanvasBounds();
});
query('#home-button').addEventListener('click', async () => {
  suspendCanvas();
  query('#legacy-preview').hidden = true; query('#legacy-home').hidden = false; query('#resume-workbench').hidden = !(previewState || currentProject?.context?.kind === 'workspace');
  await flushCanvasBounds(); if (!query('#legacy-home').hidden) query('#choose-project').focus();
});
function visible(element) { return Boolean(element && !element.hidden && element.getClientRects().length); }
function focusWorkbench() {
  if (panel.open) { query('#close-project-panel').focus(); return; }
  if (!query('#legacy-preview').hidden) {
    const search = query('#page-search');
    if (visible(search)) search.focus(); else query('#toggle-tree').focus();
    return;
  }
  if (previewState || currentProject?.context?.kind === 'workspace') { query('#legacy-home').hidden = true; query('#legacy-preview').hidden = false; canvasSuspended = false; updateCanvasBounds(true); focusWorkbench(); return; }
  query('#choose-project').focus();
}
query('#resume-workbench').addEventListener('click', () => { query('#legacy-home').hidden = true; query('#legacy-preview').hidden = false; canvasSuspended = false; updateCanvasBounds(true); focusWorkbench(); });
query('#show-project-details').addEventListener('click', async () => {
  previousPanelState = capturePanelState(); await showPanel();
  if (activeIndex) renderTree(activeIndex);
  query('#close-project-panel').focus();
});
query('#handoff-project-open').addEventListener('click', async () => {
  if (panel.open) await restorePanelState();
  void window.stonemarkHandoff?.open();
});
query('#close-project-panel').addEventListener('click', () => { void restorePanelState(); });
panel.addEventListener('cancel', (event) => { event.preventDefault(); void restorePanelState(); });
panel.addEventListener('close', () => {
  const workbenchVisible = isWorkbenchVisible();
  canvasSuspended = !workbenchVisible;
  updateCanvasBounds(true);
  if (visible(focusBeforeDialog)) focusBeforeDialog.focus();
  else focusWorkbench();
});
function navigateTreeClick(event) {
  const button = event.target.closest('[data-page-id]'); if (!button) return;
  const target = previewState || { workspaceId: activeWorkspaceId, revisionId: selectedRevision(), scenarioId: selectedScenario() };
  if (!target.workspaceId || !target.revisionId) { showMessage('请先选择可用修订，再从页面树打开页面。'); return; }
  void runAction(() => desktop.openPage(target.workspaceId, target.revisionId, target.scenarioId ?? null, button.dataset.pageId));
}
query('#tree').addEventListener('click', navigateTreeClick);
query('#tree-dialog').addEventListener('click', navigateTreeClick);
query('#page-search').addEventListener('input', () => { if (activeIndex) renderTree(activeIndex); });
query('#page-search-dialog').addEventListener('input', () => { if (activeIndex) renderTree(activeIndex); });
query('#home-button').addEventListener('click', () => { void refreshRecentProjects(); });
async function refreshRecentProjects(button = null) {
  const retryButton = button || query('#retry-projects');
  const wasDisabled = retryButton.disabled; retryButton.disabled = true;
  try {
    renderRecentProjects(await desktop.listProjects());
    recentProjectsLoaded = true;
    query('#home-notice').textContent = ''; query('#home-notice').dataset.error = 'false';
    query('#retry-projects').hidden = true;
  } catch (error) {
    query('#home-notice').textContent = `项目清单暂不可用：${error?.message ?? error}。内置演示仍可使用。`;
    query('#home-notice').dataset.error = 'true'; addRetryButton();
  } finally { retryButton.disabled = wasDisabled; }
}
function renderRecentProjects(items) {
  const list = query('#recent-projects'); list.replaceChildren();
  const recent = items.filter((item) => item.lastOpenedAt).sort((a,b) => String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt)));
  for (const item of recent) {
    const button = node('button', undefined, { 'data-workspace-id': item.workspaceId });
    const time = new Date(item.lastOpenedAt); const timeText = Number.isNaN(time.valueOf()) ? item.lastOpenedAt : time.toLocaleString('zh-CN');
    button.append(node('span', item.name || item.projectId, { class: 'home-row-title' }), node('span', item.directory || '', { class: 'home-row-meta' }), node('span', `最近打开：${timeText} · ${statusText(item.state)}`, { class: 'home-row-meta' }));
    button.addEventListener('click', () => busy(button, async () => {
      previousPanelState = capturePanelState();
      if (item.state === 'available' || item.state === 'unavailable') {
        if (item.state === 'unavailable') { await showPanel(); await openRegisteredInDialog(item); }
        else await enterWorkspace(await desktop.openRegistered(item.workspaceId));
      } else { await showPanel(); await relocateInDialog(item); }
    })); list.append(button);
  }
  if (!recent.length) list.append(node('p', '暂无最近项目。可打开目录，或查看已登记工作区。'));
}
async function openRegisteredInDialog(item) { try { await enterWorkspace(await desktop.openRegistered(item.workspaceId), { fromLegacyDialog: true }); } catch (error) { notice(`无法打开历史修订：${error.message}`, true); } }
async function relocateInDialog(item) { const result = await desktop.relocate(item.workspaceId); if (result) await enterWorkspace(result, { fromLegacyDialog: true }); else await restorePanelState(); }
if (location.hash === '#legacy') void refreshRecentProjects();
if (typeof desktop.onWorkbenchShortcut === 'function') desktop.onWorkbenchShortcut((action) => {
  if (action === 'open-project') query('#choose-project').click();
  if (action === 'focus-workbench') focusWorkbench();
  if (action === 'focus-canvas') void desktop.focusCanvas().then((focused) => { if (!focused) focusWorkbench(); }).catch(() => focusWorkbench());
});
document.addEventListener('keydown', (event) => {
  if (!event.isTrusted || event.repeat || event.key !== 'F6' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  if (panel.open) { query('#close-project-panel').focus(); return; }
  if (query('#legacy-home').hidden) {
    void desktop.focusCanvas().then((focused) => { if (!focused) focusWorkbench(); }).catch(() => focusWorkbench());
    return;
  }
  focusWorkbench();
});

