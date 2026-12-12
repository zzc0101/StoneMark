(() => {
  const api = window.stonemarkDesktop;
  const $ = (selector) => document.querySelector(selector);
  const dialog = $('#delivery-panel');
  const state = {
    owner: null,
    generation: 0,
    opening: false,
    pendingWorkspaceId: null,
    canvasOwner: null,
    busy: false,
    operation: null,
    prototypeRequest: 0,
    selectionVersion: 0,
    tab: 'prototype',
    revisionInfo: null,
    prototypeCheck: null,
    prototypeHasErrors: false,
    preview: null,
    previewValid: false,
    hasWorkspaceRevision: false,
    requestKey: null,
    requestId: null,
    focusReturn: null,
  };

  const hostSupported = () => Boolean(api.inspectPrototypeExport && api.exportPrototype && api.exportWorkspacePackage && api.inspectWorkspacePackage && api.importWorkspacePackage);
  const text = (selector, value) => { $(selector).textContent = value || ''; };
  const currentContext = () => window.stonemarkFlowContext?.() || null;
  const currentWorkspace = () => currentContext()?.workspaceId || null;
  const ownerMatches = (owner) => Boolean(owner && owner.generation === state.generation && owner.workspaceId === currentWorkspace() && owner.kind === currentContext()?.kind);
  const focusable = (node) => Boolean(node?.isConnected && !node.hidden && (!node.getClientRects || node.getClientRects().length > 0));

  function setBusy(value) {
    state.busy = value;
    for (const id of ['delivery-close', 'delivery-inspect-prototype', 'delivery-export-prototype', 'delivery-export-review', 'delivery-export-backup', 'delivery-inspect-package', 'delivery-import-mode', 'delivery-import-commit', 'delivery-revision', 'delivery-scenario', 'delivery-entry', 'delivery-platform', 'delivery-refresh-revisions', 'delivery-confirm-rebind']) {
      const node = $(`#${id}`);
      if (!node) continue;
      node.disabled = value || (id === 'delivery-export-prototype' && (!state.prototypeCheck || state.prototypeHasErrors)) || (['delivery-export-review', 'delivery-export-backup'].includes(id) && !state.hasWorkspaceRevision) || (id === 'delivery-import-commit' && (!state.preview || !state.previewValid));
      if (value) node.setAttribute('aria-busy', 'true'); else node.removeAttribute('aria-busy');
    }
    document.querySelectorAll('[data-delivery-tab]').forEach((button) => { button.disabled = value; });
    updateImportControls();
  }

  function say(message, error = false) {
    text('#delivery-message', message);
    $('#delivery-message').className = error ? 'flow-error' : 'flow-muted';
  }

  function tab(name) {
    if (state.busy) return;
    state.tab = name;
    for (const id of ['prototype', 'review', 'import']) $(`#delivery-${id}-view`).hidden = id !== name;
    document.querySelectorAll('[data-delivery-tab]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.deliveryTab === name)));
    if (name === 'prototype') void refreshPrototypeContext();
    if (name === 'review') void refreshWorkspaceSummary();
  }

  async function closeForOtherDialogs() {
    if (window.stonemarkReview?.isOpen() && !(await window.stonemarkReview.closeForOtherDialog())) return false;
    if (window.stonemarkFeedback?.isOpen() && !(await window.stonemarkFeedback.closeForOtherDialog())) return false;
    if (window.stonemarkHandoff?.isOpen() && !(await window.stonemarkHandoff.close())) return false;
    if (window.stonemarkFlow?.isOpen() && !(await window.stonemarkFlow.closeForOtherDialog())) return false;
    if (window.stonemarkVerification?.isOpen() && !(await window.stonemarkVerification.closeForOtherDialog())) return false;
    if ($('#project-panel').open || $('#restart-preview-dialog').open) return false;
    return true;
  }

  async function open(initialTab = 'prototype') {
    if (state.opening || dialog.open) return false;
    state.opening = true;
    const generation = ++state.generation;
    const context = currentContext();
    const workspaceId = context?.workspaceId || null;
    const token = Symbol('delivery-canvas');
    state.pendingWorkspaceId = workspaceId;
    state.canvasOwner = token;
    state.focusReturn = document.activeElement;
    try {
      if (!(await closeForOtherDialogs())) {
        if (generation === state.generation && state.canvasOwner === token) { state.canvasOwner = null; await window.stonemarkReviewCanvas?.restore(token); }
        return false;
      }
      if (generation !== state.generation) return false;
      if (workspaceId !== currentWorkspace() || context?.kind !== currentContext()?.kind) { await close(); return false; }
      if (document.querySelectorAll('dialog[open]').length) {
        await close();
        return false;
      }
      state.owner = { generation, workspaceId, kind: context?.kind || null };
      await window.stonemarkReviewCanvas?.suspend(token);
      if (generation !== state.generation) return false;
      if (workspaceId !== currentWorkspace() || context?.kind !== currentContext()?.kind) {
        await window.stonemarkReviewCanvas?.restore(token);
        if (state.canvasOwner === token) state.canvasOwner = null;
        await close();
        return false;
      }
      dialog.showModal();
      $('#delivery-close').focus();
      state.prototypeCheck = null;
      state.prototypeHasErrors = false;
      state.preview = null;
      state.previewValid = false;
      state.hasWorkspaceRevision = false;
      state.requestKey = null;
      state.requestId = null;
      $('#delivery-import-mode').value = 'independent';
      $('#delivery-platform').value = api.platform === 'darwin' ? 'macos' : 'windows';
      $('#delivery-confirm-rebind').checked = false;
      $('#delivery-export-review').disabled = true;
      $('#delivery-export-backup').disabled = true;
      text('#delivery-prototype-result', '');
      text('#delivery-prototype-diagnostics', '');
      text('#delivery-import-preview', '');
      text('#delivery-import-message', '');
      text('#delivery-package-message', '');
      $('#delivery-import-commit').disabled = true;
      state.revisionInfo = null;
      $('#delivery-revision').replaceChildren();
      $('#delivery-scenario').replaceChildren();
      $('#delivery-entry').replaceChildren();
      $('#delivery-revision').value = '';
      $('#delivery-scenario').value = '';
      $('#delivery-entry').value = '';
      tab(initialTab);
      return true;
    } catch (error) {
      if (generation === state.generation) say(`无法打开交付面板：${error.message}`, true);
      await window.stonemarkReviewCanvas?.restore(token);
      if (state.canvasOwner === token) state.canvasOwner = null;
      return false;
    } finally {
      if (generation === state.generation) { state.opening = false; state.pendingWorkspaceId = null; }
    }
  }

  async function close() {
    const wasOpen = dialog.open;
    state.generation++;
    state.opening = false;
    state.pendingWorkspaceId = null;
    state.owner = null;
    const token = state.canvasOwner;
    state.canvasOwner = null;
    state.prototypeCheck = null;
    state.prototypeHasErrors = false;
    state.busy = false;
    state.operation = null;
    if (wasOpen) dialog.close();
    if (token) await window.stonemarkReviewCanvas?.restore(token);
    if (wasOpen && focusable(state.focusReturn) && !document.querySelectorAll('dialog[open]').length) state.focusReturn.focus();
    state.focusReturn = null;
    setBusy(false);
    return true;
  }

  function selectionFingerprint() {
    return JSON.stringify({ workspaceId: state.owner?.workspaceId, revisionId: $('#delivery-revision').value, entryPageId: $('#delivery-entry').value, scenarioId: $('#delivery-scenario').value || null, platform: $('#delivery-platform').value });
  }

  function invalidatePrototype() {
    state.selectionVersion++;
    state.prototypeCheck = null;
    $('#delivery-export-prototype').disabled = true;
    $('#delivery-prototype-result').textContent = '';
    $('#delivery-prototype-diagnostics').replaceChildren();
  }

  async function loadRevisionInfo(revisionId, preferred = {}) {
    const owner = state.owner;
    if (!owner?.workspaceId || !revisionId) return;
    invalidatePrototype();
    const request = ++state.prototypeRequest;
    const selectionVersion = state.selectionVersion;
    text('#delivery-prototype-context', `工作区 ${owner.workspaceId} · 正在读取修订 ${revisionId}…`);
    const info = await api.revisionInfo(owner.workspaceId, revisionId);
    if (!ownerMatches(owner) || request !== state.prototypeRequest || selectionVersion !== state.selectionVersion || $('#delivery-revision').value !== revisionId) return;
    const project = info.project || info;
    state.revisionInfo = project;
    const scenarios = project.scenarios || [];
    const pages = (project.modules || []).flatMap((module) => (module.pages || []).map((page) => ({ id: page.id, name: page.name, path: `${module.directory === '.' ? '' : `${module.directory}/`}${page.path}` })));
    const scenarioSelect = $('#delivery-scenario');
    scenarioSelect.replaceChildren(new Option('默认场景', ''));
    for (const scenario of scenarios) scenarioSelect.append(new Option(scenario.name, scenario.id));
    const scenarioId = scenarios.some((item) => item.id === preferred.scenarioId) ? preferred.scenarioId : '';
    scenarioSelect.value = scenarioId;
    const defaultEntry = scenarios.find((item) => item.id === scenarioId)?.entryPageId || project.entryPageId || '';
    const entrySelect = $('#delivery-entry');
    entrySelect.replaceChildren(...pages.map((page) => new Option(`${page.name || page.id} · ${page.path}`, page.id)));
    entrySelect.value = pages.some((page) => page.id === preferred.entryPageId) ? preferred.entryPageId : defaultEntry;
    text('#delivery-prototype-context', `工作区 ${owner.workspaceId} · 修订 ${revisionId} · 项目 ${project.name || project.projectId || ''}`);
  }

  async function refreshPrototypeContext() {
    const owner = state.owner;
    if (!ownerMatches(owner) || !owner?.workspaceId) {
      state.revisionInfo = null;
      $('#delivery-revision').replaceChildren(); $('#delivery-scenario').replaceChildren(); $('#delivery-entry').replaceChildren();
      $('#delivery-revision').value = ''; $('#delivery-scenario').value = ''; $('#delivery-entry').value = '';
      text('#delivery-prototype-context', '请先打开已登记工作区，再导出原型。');
      $('#delivery-export-prototype').disabled = true;
      return;
    }
    if (!hostSupported()) {
      text('#delivery-prototype-context', '此桌面版本尚未提供完整交付接口。请更新桌面服务后重试。');
      return;
    }
    try {
      const snapshot = await window.stonemarkDeliverySnapshot();
      if (!ownerMatches(owner) || snapshot.workspaceId !== owner.workspaceId) return;
      const revisions = snapshot.revisions || [];
      const select = $('#delivery-revision');
      const baseline = snapshot.baseline;
      const canvasSelection = snapshot.currentCanvas;
      const preferred = baseline || canvasSelection || { scenarioId: snapshot.selectedScenario };
      const defaultRevision = baseline?.revisionId || canvasSelection?.revisionId || snapshot.selectedRevision || revisions[0]?.revisionId || '';
      const known = new Map(revisions.map((revision) => [revision.revisionId, revision]));
      if (defaultRevision && !known.has(defaultRevision)) {
        const info = await api.revisionInfo(owner.workspaceId, defaultRevision);
        if (!ownerMatches(owner)) return;
        known.set(defaultRevision, { revisionId: defaultRevision, createdAt: info.revision?.createdAt });
      }
      select.replaceChildren(...[...known.values()].map((revision) => new Option(revision.revisionId, revision.revisionId)));
      select.value = defaultRevision;
      if (!defaultRevision) {
        text('#delivery-prototype-context', '此工作区还没有可导出的修订。请返回工作台刷新修订，生成后再试。');
        return;
      }
      await loadRevisionInfo(defaultRevision, preferred);
    } catch (error) {
      if (ownerMatches(owner)) text('#delivery-prototype-context', `修订读取失败：${error.message}。请切换修订或重开面板重试。`);
    }
  }

  function renderDiagnostics(items = []) {
    const root = $('#delivery-prototype-diagnostics');
    root.replaceChildren();
    if (!items.length) { root.append(document.createTextNode('预检通过，未发现需要提示的问题。')); return; }
    for (const item of items) {
      const row = document.createElement('p');
      row.className = 'delivery-diagnostic';
      row.dataset.severity = item.severity || 'warning';
      row.textContent = `${item.severity === 'error' ? '错误' : '提示'} · ${item.path || item.code || '导出检查'} · ${item.message || item}`;
      root.append(row);
    }
  }

  async function inspectPrototype() {
    if (state.busy || !ownerMatches(state.owner)) return;
    const owner = state.owner, fingerprint = selectionFingerprint(), request = ++state.prototypeRequest;
    if (!$('#delivery-revision').value || !$('#delivery-entry').value) return text('#delivery-prototype-context', '请先选择修订和入口页。');
    invalidatePrototype(); state.operation = 'prototype-inspect'; setBusy(true); text('#delivery-prototype-context', '正在检查选定修订…');
    try {
      const input = { revisionId: $('#delivery-revision').value, entryPageId: $('#delivery-entry').value, scenarioId: $('#delivery-scenario').value || null, platform: $('#delivery-platform').value };
      const result = await api.inspectPrototypeExport(input);
      if (!ownerMatches(owner) || request !== state.prototypeRequest || fingerprint !== selectionFingerprint()) return;
      state.prototypeCheck = { fingerprint, input, result };
      renderDiagnostics(result.diagnostics || []);
      const errors = (result.diagnostics || []).filter((item) => item.severity === 'error').length;
      state.prototypeHasErrors = errors > 0;
      $('#delivery-export-prototype').disabled = state.prototypeHasErrors;
      text('#delivery-prototype-context', errors ? `预检发现 ${errors} 项错误，修正选择后重新检查。` : '预检完成，可导出原型。');
    } catch (error) { if (ownerMatches(owner) && request === state.prototypeRequest) { renderDiagnostics([{ severity: 'error', message: error.message }]); text('#delivery-prototype-context', '预检失败，请修正选择后重试。'); } }
    finally { if (ownerMatches(owner) && request === state.prototypeRequest) { state.operation = null; setBusy(false); } }
  }

  async function exportPrototype() {
    const checked = state.prototypeCheck;
    if (state.busy || !checked || checked.fingerprint !== selectionFingerprint() || !ownerMatches(state.owner)) return;
    const owner = state.owner; state.operation = 'prototype-export'; setBusy(true); text('#delivery-prototype-result', '正在准备 ZIP 导出…');
    try {
      const result = await api.exportPrototype(checked.input);
      if (!ownerMatches(owner)) return;
      if (result?.cancelled) { text('#delivery-prototype-result', '已取消导出。'); return; }
      text('#delivery-prototype-result', `导出完成：${result.fileName || '原型 ZIP'}\n保存位置：${result.archivePath}\n修订 ${result.revisionId} · 入口 ${result.entryPageId} · 场景 ${result.scenarioId || '默认场景'} · 平台 ${result.platform === 'both' ? 'Windows 与 macOS' : result.platform === 'windows' ? 'Windows' : 'macOS'}${result.platform !== 'windows' ? '\nmacOS 13.5及以上，含 Intel 与 Apple Silicon 启动器。' : ''}`);
      renderDiagnostics(result.diagnostics || []);
    } catch (error) { if (ownerMatches(owner)) text('#delivery-prototype-result', `导出失败：${error.message}。预检结果仍保留，可重试。`); }
    finally { if (ownerMatches(owner)) { state.operation = null; setBusy(false); } }
  }

  async function refreshWorkspaceSummary() {
    const owner = state.owner;
    if (!ownerMatches(owner) || !owner?.workspaceId) { state.hasWorkspaceRevision = false; $('#delivery-export-review').disabled = true; $('#delivery-export-backup').disabled = true; text('#delivery-workspace-summary', '请先打开已登记工作区，再导出评审包或备份。'); return; }
    if (!hostSupported()) { text('#delivery-workspace-summary', '此桌面版本尚未提供完整交付接口。'); return; }
    try {
      const snapshot = await window.stonemarkDeliverySnapshot();
      if (!ownerMatches(owner) || snapshot.workspaceId !== owner.workspaceId) return;
      const fixed = snapshot.revisions?.length || 0;
      state.hasWorkspaceRevision = fixed > 0;
      text('#delivery-workspace-summary', `工作区 ${owner.workspaceId} · 已保存修订 ${fixed} 项。`);
      const unavailable = fixed === 0;
      $('#delivery-export-review').disabled = unavailable || state.busy;
      $('#delivery-export-backup').disabled = unavailable || state.busy;
      if (unavailable) text('#delivery-workspace-summary', '此工作区还没有可用修订。请返回工作台刷新修订，等待首次修订生成后再导出。');
    } catch (error) { if (ownerMatches(owner)) text('#delivery-workspace-summary', `工作区修订读取失败：${error.message}。请刷新工作台后重试。`); }
  }

  async function refreshRevisions() {
    const owner = state.owner;
    if (!ownerMatches(owner) || state.busy) return;
    state.operation = 'revision-refresh'; setBusy(true); text('#delivery-workspace-summary', '正在刷新修订列表…');
    try {
      await window.stonemarkRefreshDeliveryRevisions();
      if (ownerMatches(owner)) { await refreshWorkspaceSummary(); if (state.tab === 'prototype') await refreshPrototypeContext(); }
    } catch (error) { if (ownerMatches(owner)) text('#delivery-workspace-summary', `修订刷新失败：${error.message}`); }
    finally { if (ownerMatches(owner)) { state.operation = null; setBusy(false); } }
  }

  async function exportWorkspace(kind) {
    const owner = state.owner;
    if (state.busy || !ownerMatches(owner)) return;
    state.operation = 'workspace-export'; setBusy(true); text('#delivery-package-message', kind === 'review' ? '正在生成评审包…' : '正在生成完整备份…');
    try {
      const result = await api.exportWorkspacePackage({ kind });
      if (!ownerMatches(owner)) return;
      if (result?.cancelled) { text('#delivery-package-message', '已取消导出。'); return; }
      text('#delivery-package-message', `导出完成：${result.archivePath}\n${kind === 'review' ? '评审包' : '完整备份'} · ${formatBytes(result.sizeBytes)} · SHA-256 ${result.sha256}`);
    } catch (error) { if (ownerMatches(owner)) text('#delivery-package-message', `导出失败：${error.message}。可重试。`); }
    finally { if (ownerMatches(owner)) { state.operation = null; setBusy(false); } }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '大小未知';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderPackagePreview(preview) {
    const root = $('#delivery-import-preview'); root.replaceChildren();
    const manifest = preview.manifest;
    const summary = document.createElement('div'); summary.className = 'delivery-preview';
    const lines = [
      `项目：${manifest.name} · ${manifest.projectId}`,
      `源工作区：${manifest.workspaceId}`,
      `类型：${manifest.kind === 'review' ? '评审包' : '完整备份'}`,
      `修订 ${preview.counts.revisions} · 问题 ${preview.counts.drafts} · 批次 ${preview.counts.batches} · 流程 ${preview.counts.flows}`,
      `对象 ${preview.counts.objects} · 总大小 ${formatBytes(preview.totalBytes)}`,
    ];
    for (const line of lines) { const p = document.createElement('p'); p.textContent = line; summary.append(p); }
    for (const diagnostic of preview.diagnostics || []) { const p = document.createElement('p'); p.className = 'delivery-diagnostic'; p.textContent = `检查提示：${diagnostic}`; summary.append(p); }
    for (const conflict of preview.merge?.conflicts || []) { const p = document.createElement('p'); p.className = 'delivery-diagnostic'; p.dataset.severity = 'error'; p.textContent = `合并冲突：${conflict}`; summary.append(p); }
    root.append(summary);
  }

  function updateImportControls() {
    const mode = $('#delivery-import-mode').value;
    const preview = state.preview;
    const usable = Boolean(preview && state.previewValid);
    const canMerge = usable && preview.merge?.allowed && !(preview.merge?.conflicts || []).length && Boolean(state.owner?.workspaceId) && currentWorkspace() === state.owner?.workspaceId;
    const canRestore = usable && preview.manifest?.kind === 'backup';
    const mergeOption = $('#delivery-import-mode').querySelector('option[value="merge"]');
    const restoreOption = $('#delivery-import-mode').querySelector('option[value="restore"]');
    mergeOption.disabled = state.busy || !canMerge; restoreOption.disabled = state.busy || !canRestore;
    $('#delivery-import-mode').disabled = state.busy || !usable;
    $('#delivery-confirm-rebind').disabled = state.busy || !usable;
    const requires = Boolean(preview?.restore?.requiresConfirmRebind && mode === 'restore');
    $('#delivery-confirm-rebind-wrap').hidden = !requires;
    const confirm = !requires || $('#delivery-confirm-rebind').checked;
    $('#delivery-import-commit').disabled = state.busy || !usable || (mode === 'merge' && !canMerge) || (mode === 'restore' && !canRestore) || !confirm;
  }

  async function inspectPackage() {
    if (state.busy || !hostSupported()) return;
    const owner = state.owner, generation = state.generation;
    state.operation = 'package-inspect'; setBusy(true); text('#delivery-import-message', '请选择 ZIP 包并等待安全检查…');
    try {
      const preview = await api.inspectWorkspacePackage();
      if (generation !== state.generation || owner?.workspaceId !== currentWorkspace()) return;
      if (!preview || preview.cancelled) { text('#delivery-import-message', '已取消选择文件。'); return; }
      state.preview = preview; state.previewValid = Boolean(preview.previewToken && preview.manifest && preview.counts); state.requestKey = null; state.requestId = null; $('#delivery-confirm-rebind').checked = false; $('#delivery-import-mode').value = 'independent';
      renderPackagePreview(preview);
      text('#delivery-import-message', !state.previewValid ? '检查结果不完整，当前不能导入。请重新选择文件。' : '检查完成，可以选择导入方式。');
      updateImportControls();
    } catch (error) { if (generation === state.generation) { state.preview = null; state.previewValid = false; text('#delivery-import-message', `检查失败：${error.message}。可重新选择文件重试。`); updateImportControls(); } }
    finally { if (generation === state.generation) { state.operation = null; setBusy(false); } }
  }

  async function importPackage() {
    const preview = state.preview, owner = state.owner, mode = $('#delivery-import-mode').value;
    if (state.busy || !preview || !state.previewValid || !owner || !ownerMatches(owner) || !hostSupported()) return;
    if (mode === 'merge' && (!preview.merge?.allowed || owner.workspaceId !== currentWorkspace())) return text('#delivery-import-message', '当前工作区不符合合并条件，请选择独立导入。');
    if (mode === 'restore' && preview.manifest?.kind !== 'backup') return text('#delivery-import-message', '只有完整备份可以恢复。');
    if (preview.restore?.requiresConfirmRebind && mode === 'restore' && !$('#delivery-confirm-rebind').checked) return text('#delivery-import-message', '请明确确认恢复时绑定原工作区 ID。');
    const key = `${preview.previewToken}:${mode}:${Boolean($('#delivery-confirm-rebind').checked)}`;
    if (key !== state.requestKey) { state.requestKey = key; state.requestId = crypto.randomUUID(); }
    const generation = state.generation, workspaceId = owner.workspaceId, requestId = state.requestId;
    state.operation = 'package-import'; setBusy(true); text('#delivery-import-message', '正在选择新目录并导入…');
    try {
      const result = await api.importWorkspacePackage({ previewToken: preview.previewToken, requestId, mode, ...(mode === 'restore' ? { confirmRebind: $('#delivery-confirm-rebind').checked } : {}) });
      if (generation !== state.generation || state.owner !== owner || owner.generation !== state.generation) return;
      if (result?.cancelled) { text('#delivery-import-message', '已取消导入。检查结果仍保留，可继续选择导入方式。'); return; }
      const importedWorkspaceId = result.workspace?.workspaceId;
      if (mode === 'merge' && currentWorkspace() !== workspaceId) return;
      if (mode !== 'merge' && workspaceId !== currentWorkspace() && currentWorkspace() !== importedWorkspaceId) return;
      text('#delivery-import-message', `导入完成：${result.workspace?.name || result.workspace?.workspaceId} · ${result.mode === 'merge' ? '已合并到当前工作区' : result.mode === 'restore' ? '备份已恢复' : '已创建独立工作区'}。正在刷新项目…`);
      await window.stonemarkApplyTransferredWorkspace(result);
      if (generation === state.generation && state.owner === owner) {
        text('#delivery-import-message', result.mode === 'merge' ? '当前工作区修订列表已刷新。重新打开问题或流程即可查看最新资料。' : '项目已刷新并打开。');
        await close();
      }
    } catch (error) {
      if (generation === state.generation && state.owner === owner && workspaceId === currentWorkspace()) text('#delivery-import-message', `导入失败：${error.message}。预览和选择仍保留，可用同一请求重试。`);
    } finally { if (generation === state.generation) { state.operation = null; setBusy(false); } }
  }

  $('#delivery-close').addEventListener('click', () => void close());
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (state.busy) { say('当前操作尚未结束，完成或取消系统文件选择后再关闭。'); return; } void close(); });
  document.querySelectorAll('[data-delivery-tab]').forEach((button) => button.addEventListener('click', () => tab(button.dataset.deliveryTab)));
  $('#delivery-home-open').addEventListener('click', () => void open('import'));
  $('#delivery-workbench-open').addEventListener('click', () => void open('prototype'));
  $('#delivery-revision').addEventListener('change', () => {
    invalidatePrototype();
    const owner = state.owner, revisionId = $('#delivery-revision').value;
    void loadRevisionInfo(revisionId, {}).catch((error) => { if (ownerMatches(owner) && revisionId === $('#delivery-revision').value) text('#delivery-prototype-context', `修订资料读取失败：${error.message}`); });
  });
  $('#delivery-scenario').addEventListener('change', () => {
    invalidatePrototype();
    const project = state.revisionInfo;
    const entry = project?.scenarios?.find((item) => item.id === $('#delivery-scenario').value)?.entryPageId || project?.entryPageId || '';
    if (entry) $('#delivery-entry').value = entry;
  });
  $('#delivery-entry').addEventListener('change', invalidatePrototype);
  $('#delivery-platform').addEventListener('change', invalidatePrototype);
  $('#delivery-inspect-prototype').addEventListener('click', () => void inspectPrototype());
  $('#delivery-export-prototype').addEventListener('click', () => void exportPrototype());
  $('#delivery-export-review').addEventListener('click', () => void exportWorkspace('review'));
  $('#delivery-export-backup').addEventListener('click', () => void exportWorkspace('backup'));
  $('#delivery-refresh-revisions').addEventListener('click', () => void refreshRevisions());
  $('#delivery-inspect-package').addEventListener('click', () => void inspectPackage());
  $('#delivery-import-mode').addEventListener('change', () => { state.requestKey = null; state.requestId = null; updateImportControls(); });
  $('#delivery-confirm-rebind').addEventListener('change', () => { state.requestKey = null; state.requestId = null; updateImportControls(); });
  $('#delivery-import-commit').addEventListener('click', () => void importPackage());

  function preview(_previewState, _kind) {
    if (!state.owner && !state.opening) return;
    const ownerWorkspace = state.owner?.workspaceId ?? state.pendingWorkspaceId;
    const ownerKind = state.owner?.kind ?? null;
    if (ownerWorkspace !== currentWorkspace() || (state.owner && ownerKind !== currentContext()?.kind)) void close();
  }

  window.stonemarkDelivery = { open, close, closeForOtherDialog: async () => state.busy ? false : close(), isOpen: () => dialog.open || state.opening, preview };
})();
