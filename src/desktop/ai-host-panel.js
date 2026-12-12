function aiRequestIdentity(workspaceId, batchId, host, previousRunId) {
  return `${workspaceId}|${batchId}|${host}|${previousRunId || ''}`;
}

function aiStateIsCurrent(event, current) {
  return Boolean(event && event.workspaceId === current.workspaceId
    && event.run?.workspaceId === current.workspaceId
    && (!current.runId || event.run.runId === current.runId)
    && (!current.version || event.run.version >= current.version));
}

function aiMayConfirmExit(run, owned) {
  return Boolean(run && !owned && !['succeeded', 'failed', 'stopped'].includes(run.status));
}

function aiStopTarget(active, owned) {
  return owned && active && ['starting', 'running', 'waitingApproval', 'stopping', 'unknown'].includes(active.status)
    ? active.runId : null;
}

function aiMayReplaceConfiguration(dirty) {
  return !dirty;
}

function aiConfigurationRequestMatches(request, current) {
  return request.generation === current.generation
    && request.workspaceId === current.workspaceId
    && request.host === current.host;
}

function aiBatchHostIdentity(workspaceId, batchId, host) {
  return `${workspaceId}|${batchId}|${host}`;
}

function aiStatusLabel(status) {
  return ({ starting: '正在启动', running: '运行中', waitingApproval: '等待授权', stopping: '正在停止', unknown: '状态未知', succeeded: '已完成', failed: '失败', stopped: '已停止' })[status] || '状态未知';
}

(() => {
  const api = window.stonemarkDesktop;
  const $ = (id) => document.getElementById(id);
  const state = {
    workspaceId: null, batchId: null, batchHost: null, host: 'codex', generation: 0,
    configGeneration: 0, operationGeneration: 0,
    configVersion: null, dirty: false, configSaving: false, requestId: null, requestKey: null, pendingRequests: new Map(),
    editGeneration: 0,
    active: null, viewed: null, owned: false, approval: null, seenRuns: new Map(), approvalToken: 0,
    history: [], offset: 0, historyLoading: false, historyRequest: 0, busy: false,
    stopBusy: false, drafts: new Map(),
    pendingStart: false,
    unsubscribe: null, pollTimer: null, visible: false, batchHosts: new Map(), batchOffset: 0, viewGeneration: 0, historySignature: '', approvalSignature: '',
  };
  const terminal = new Set(['succeeded', 'failed', 'stopped']);
  const running = new Set(['starting', 'running', 'waitingApproval', 'stopping', 'unknown']);

  function say(id, text, error = false) {
    const node = $(id);
    node.textContent = text || '';
    node.className = error ? 'handoff-error' : '';
  }
  function owns(generation, workspaceId = state.workspaceId, host = state.host) {
    return generation === state.generation
      && workspaceId === state.workspaceId
      && host === state.host
      && window.stonemarkFlowContext?.()?.workspaceId === workspaceId;
  }
  function dirtyInput() {
    state.editGeneration += 1;
    state.dirty = true;
    say('ai-config-message', '配置有未保存修改。');
  }
  function draftKey(workspaceId, host) { return `${workspaceId}|${host}`; }
  function readConfigFields() {
    return { host: state.host, command: $('ai-command').value, argsText: $('ai-args').value, provider: $('ai-provider').value, model: $('ai-model').value };
  }
  function restoreDraftOrClear(workspaceId, host) {
    const draft = state.drafts.get(draftKey(workspaceId, host));
    if (draft) {
      $('ai-command').value = draft.fields.command;
      $('ai-args').value = draft.fields.argsText;
      $('ai-provider').value = draft.fields.provider;
      $('ai-model').value = draft.fields.model;
      state.configVersion = draft.version;
      state.dirty = true;
    } else {
      $('ai-command').value = ''; $('ai-args').value = ''; $('ai-provider').value = ''; $('ai-model').value = '';
      state.configVersion = null;
      state.dirty = false;
    }
  }
  function switchConfigHost(nextHost, { load = true } = {}) {
    if (!nextHost || nextHost === state.host) return;
    if (state.dirty) state.drafts.set(draftKey(state.workspaceId, state.host), { fields: readConfigFields(), version: state.configVersion });
    state.editGeneration++;
    state.host = nextHost;
    $('ai-host').value = nextHost;
    restoreDraftOrClear(state.workspaceId, nextHost);
    renderHostFields();
    if (load) void loadConfiguration();
  }
  function configValue() {
    let args;
    try { args = JSON.parse($('ai-args').value || '[]'); }
    catch { throw new Error('启动参数必须是 JSON 字符串数组。'); }
    if (!Array.isArray(args) || args.some((value) => typeof value !== 'string')) throw new Error('启动参数必须是 JSON 字符串数组。');
    const provider = ['claude-code', 'antigravity'].includes(state.host) ? null : $('ai-provider').value.trim() || null;
    const model = $('ai-model').value.trim() || null;
    if (state.host === 'dsh' && (!provider || !model)) throw new Error('DSH 需要填写 Provider 和 Model。');
    return { host: state.host, command: $('ai-command').value.trim() || null, args, provider, model };
  }
  function fillConfig(config) {
    $('ai-command').value = config?.command || '';
    $('ai-args').value = JSON.stringify(config?.args || [], null, 2);
    $('ai-provider').value = config?.provider || '';
    $('ai-model').value = config?.model || '';
    state.configVersion = config?.version ?? null;
    state.dirty = false;
  }
  function renderHostFields() {
    const hideProvider = ['claude-code', 'antigravity'].includes(state.host);
    $('ai-provider-label').hidden = hideProvider;
    $('ai-provider').hidden = hideProvider;
    $('ai-provider-note').textContent = state.host === 'claude-code'
      ? '服务提供方沿用 Claude Code 设置。模型仍可在此指定。'
      : state.host === 'antigravity'
        ? '服务提供方沿用 Antigravity 本机账户设置。模型仍可在此指定。'
        : '';
    $('ai-provider-label').textContent = state.host === 'codex' ? 'Model Provider（提供方，可留空）' : 'Provider（提供方，DSH 必填）';
    $('ai-model-label').textContent = hideProvider ? 'Model（模型，可留空；作为 --model 传入）' : 'Model（模型，可留空）';
  }
  async function loadConfiguration() {
    const generation = ++state.configGeneration;
    const workspaceId = state.workspaceId;
    const host = state.host;
    renderHostFields();
    say('ai-config-message', '正在读取宿主配置…');
    try {
      const result = await api.getAIHostConfiguration(host);
      if (generation !== state.configGeneration || workspaceId !== state.workspaceId || result.workspaceId !== workspaceId
        || !aiConfigurationRequestMatches({ generation, workspaceId, host }, { generation: state.configGeneration, workspaceId: state.workspaceId, host: state.host })) return;
      const draft = state.drafts.get(draftKey(workspaceId, host));
      if (draft) {
        $('ai-command').value = draft.fields.command;
        $('ai-args').value = draft.fields.argsText;
        $('ai-provider').value = draft.fields.provider;
        $('ai-model').value = draft.fields.model;
        state.configVersion = draft.version;
        state.dirty = true;
      } else if (aiMayReplaceConfiguration(state.dirty)) fillConfig(result.configuration);
      const discovery = result.discovery || {};
      $('ai-host-discovery').textContent = discovery.available
        ? `已发现启动器：${(discovery.command || '')} ${(discovery.args || []).join(' ')}`
        : `尚未发现启动器。${discovery.message || '可手动填写命令路径。'}`;
      say('ai-config-message', state.dirty ? '配置读取完成，保留了当前未保存修改。' : '宿主配置已读取。');
    } catch (error) {
      if (generation === state.configGeneration && workspaceId === state.workspaceId && host === state.host) say('ai-config-message', `配置读取失败：${error.message}。当前输入已保留，可重试。`, true);
    }
  }
  async function saveConfiguration() {
    if (state.configSaving) return;
    const workspaceId = state.workspaceId;
    const host = state.host;
    const editGeneration = state.editGeneration;
    state.configSaving = true;
    $('ai-config-save').disabled = true;
    try {
      const configuration = configValue();
      const saved = await api.saveAIHostConfiguration({ configuration, expectedVersion: state.configVersion });
      if (workspaceId !== state.workspaceId) return;
      if (host !== state.host) {
        const draft = state.drafts.get(draftKey(workspaceId, host));
        if (draft) draft.version = saved.version;
        return;
      }
      const unchanged = state.editGeneration === editGeneration;
      state.configVersion = saved.version;
      if (unchanged) { state.dirty = false; state.drafts.delete(draftKey(workspaceId, host)); }
      else state.drafts.set(draftKey(workspaceId, host), { fields: readConfigFields(), version: saved.version });
      say('ai-config-message', unchanged ? '宿主配置已保存。' : '提交的配置已保存，后续修改仍未保存。');
    } catch (error) {
      if (workspaceId === state.workspaceId && host === state.host) say('ai-config-message', `保存失败：${error.message}。输入仍保留，可刷新后重试。`, true);
    } finally { state.configSaving = false; $('ai-config-save').disabled = false; }
  }
  function renderRun(target, run, viewed = false) {
    target.replaceChildren();
    if (!run) { target.textContent = '暂无任务。'; return; }
    const title = document.createElement('p');
    title.textContent = `${run.host} · ${aiStatusLabel(run.status)} · 批次 ${run.batchId} · ${run.message || ''}`;
    target.append(title);
    const info = document.createElement('p');
    info.textContent = `任务 ${run.runId} · 会话 ${run.sessionId || '尚未建立'} · 启动于 ${run.startedAt || '未知'}`;
    target.append(info);
    const status = document.createElement('p');
    status.textContent = !viewed && !state.owned ? '该任务不受当前窗口控制。可回到原对话处理，或确认原任务已结束。' : '';
    target.append(status);
    if (viewed && run.previousRunId) {
      const prev = document.createElement('p');
      prev.textContent = `此任务续接自 ${run.previousRunId}`;
      target.append(prev);
    }
  }
  function renderApproval() {
    const root = $('ai-approval');
    const approval = state.approval;
    if (!approval || !state.active || approval.runId && approval.runId !== state.active.runId) {
      if (state.approvalSignature) root.replaceChildren();
      state.approvalSignature = '';
      state.approvalToken++;
      root.hidden = true;
      return;
    }
    const signature = `${state.active.runId}|${approval.approvalId}|${approval.title}|${approval.detail}|${approval.canAllow}`;
    if (signature === state.approvalSignature) {
      root.hidden = false;
      for (const button of root.querySelectorAll('button')) button.disabled = state.busy || (button.dataset.decision === 'allow' && approval.canAllow === false);
      return;
    }
    state.approvalToken++;
    state.approvalSignature = signature;
    root.replaceChildren();
    root.hidden = false;
    const h = document.createElement('h3'); h.textContent = approval.title || '宿主请求一次性权限'; root.append(h);
    const p = document.createElement('p'); p.textContent = approval.detail || ''; root.append(p);
    const buttons = document.createElement('div'); buttons.className = 'handoff-actions';
    for (const [decision, label] of [['allow', '仅本次允许'], ['deny', '拒绝'], ['cancel', '取消请求']]) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.dataset.decision = decision;
      button.disabled = state.busy || (decision === 'allow' && approval.canAllow === false);
      const identity = { workspaceId: state.workspaceId, runId: state.active.runId, approvalId: approval.approvalId, token: state.approvalToken };
      button.addEventListener('click', () => void respondApproval(decision, identity)); buttons.append(button);
    }
    root.append(buttons);
  }
  function renderControls() {
    const active = state.active;
    const stoppable = active && state.owned && running.has(active.status);
    $('ai-stop').hidden = !stoppable;
    $('ai-stop').disabled = !stoppable || state.stopBusy;
    $('ai-start').disabled = state.busy || Boolean(active && running.has(active.status));
    $('ai-confirm-exit').hidden = !aiMayConfirmExit(active, state.owned);
    $('ai-resume-session').hidden = !(state.viewed && (!active || terminal.has(active.status)) && state.viewed.runId !== active?.runId && terminal.has(state.viewed.status) && state.viewed.sessionId && state.viewed.batchId === state.batchId && state.viewed.host === state.batchHost);
    $('ai-open-handoff').hidden = !state.batchId;
    renderRun($('ai-current-run'), active, false);
    renderRun($('ai-run-view'), state.viewed, true);
    renderApproval();
  }
  function acceptState(result, generation = state.generation) {
    if (!result || result.workspaceId !== state.workspaceId || generation !== state.generation) return false;
    const run = result.run;
    if (run && run.workspaceId !== state.workspaceId) return false;
    const seen = run ? state.seenRuns.get(run.runId) : null;
    if (run && seen && run.version < seen.version) return false;
    if (run && seen?.terminal && !terminal.has(run.status)) return false;
    if (run && state.active && state.active.runId !== run.runId) return false;
    if (run && state.active?.runId === run.runId && run.version < state.active.version) return false;
    if (run) state.seenRuns.set(run.runId, { version: run.version, terminal: terminal.has(run.status) });
    if (run && terminal.has(run.status)) {
      if (state.active?.runId === run.runId) { state.active = null; state.owned = false; state.approval = null; }
      if (!state.viewed || state.viewed.runId === run.runId) state.viewed = run;
    } else if (run && !state.active) {
      state.active = run; state.owned = Boolean(result.owned);
      state.approval = result.approval || null;
    } else if (run && state.active?.runId === run.runId) {
      state.active = run; state.owned = Boolean(result.owned); state.approval = result.approval || null;
    }
    if (!state.viewed || state.viewed.runId === run?.runId) state.viewed = run;
    renderControls();
    return true;
  }
  function appendBatchOptions(items) {
    const select = $('ai-batch');
    for (const batch of items || []) {
      state.batchHosts.set(batch.batchId, batch.host);
      if ([...select.options].some(option => option.value === batch.batchId)) continue;
      select.append(new Option(`${batch.batchId} · ${batch.host} · ${batch.count} 条`, batch.batchId));
    }
  }
  async function loadBatchOptions(selectedBatch = null, offset = 0) {
    const generation = state.generation, workspaceId = state.workspaceId;
    const page = await api.listFeedbackBatches(offset);
    if (generation !== state.generation || workspaceId !== state.workspaceId || page.workspaceId && page.workspaceId !== workspaceId) return;
    const select = $('ai-batch');
    if (offset === 0) {
      select.replaceChildren(new Option('选择批次', ''));
      state.batchHosts.clear();
    }
    appendBatchOptions(page.items);
    state.batchOffset = page.nextOffset ?? null;
    $('ai-batch-more').hidden = state.batchOffset === null;
    if (selectedBatch && !state.batchHosts.has(selectedBatch)) {
      const detail = await api.getFeedbackBatch(selectedBatch);
      if (generation !== state.generation || workspaceId !== state.workspaceId || detail.workspaceId && detail.workspaceId !== workspaceId) return;
      state.batchHosts.set(selectedBatch, detail.host);
      select.append(new Option(`${selectedBatch} · ${detail.host} · 已发布批次`, selectedBatch));
    }
    if (selectedBatch) select.value = selectedBatch;
    state.batchId = select.value || null;
    state.batchHost = state.batchId ? state.batchHosts.get(state.batchId) || null : null;
    if (state.batchHost && state.host !== state.batchHost) {
      switchConfigHost(state.batchHost, { load: false });
    }
    $('ai-batch-host').textContent = state.batchHost ? `该批次将交给 ${state.batchHost} 处理。配置编辑器当前选择 ${state.host}。` : '请选择已发布批次。';
  }
  async function refreshRuns({ append = false } = {}) {
    if (state.historyLoading) return;
    state.historyLoading = true;
    const generation = state.generation, request = ++state.historyRequest, workspaceId = state.workspaceId, batchId = $('ai-batch').value || undefined;
    const preserveCount = append ? 0 : state.history.length;
    const offset = append ? state.offset : 0;
    try {
      const activePage = await api.listAIHostRuns({ offset: 0 });
      if (generation !== state.generation || request !== state.historyRequest || workspaceId !== state.workspaceId || activePage.workspaceId !== workspaceId) return;
      const page = batchId || offset ? await api.listAIHostRuns({ ...(batchId ? { batchId } : {}), offset }) : activePage;
      if (generation !== state.generation || request !== state.historyRequest || workspaceId !== state.workspaceId || page.workspaceId !== workspaceId) return;
      let items = page.items || [];
      let nextOffset = page.nextOffset ?? null;
      if (append) items = [...state.history, ...items];
      while (!append && items.length < preserveCount && nextOffset !== null) {
        const nextPage = await api.listAIHostRuns({ batchId, offset: nextOffset });
        if (generation !== state.generation || request !== state.historyRequest || nextPage.workspaceId !== workspaceId) return;
        items = [...items, ...(nextPage.items || [])];
        nextOffset = nextPage.nextOffset ?? null;
      }
      state.history = items;
      state.offset = nextOffset;
      const signature = state.history.map(run => `${run.runId}:${run.version}:${run.status}:${run.message}`).join('|');
      if (signature !== state.historySignature) {
        const root = $('ai-run-history');
        const focusedRunId = document.activeElement?.dataset?.runId;
        root.replaceChildren();
        for (const run of state.history) {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'replay-run-row'; b.dataset.runId = run.runId;
          b.textContent = `${run.host} · ${aiStatusLabel(run.status)} · ${run.batchId} · ${run.startedAt}`;
          b.addEventListener('click', () => void viewRun(run.runId, generation)); root.append(b);
        }
        state.historySignature = signature;
        if (focusedRunId) Array.from(root.children).find(button => button.dataset.runId === focusedRunId)?.focus();
      }
      $('ai-run-more').hidden = nextOffset === null;
      let current = state.active && !terminal.has(state.active.status) ? state.active : activePage.items?.find(run => !terminal.has(run.status));
      const checked = new Set();
      while (current && !checked.has(current.runId)) {
        checked.add(current.runId);
        const detail = await api.getAIHostRun(current.runId);
        if (generation !== state.generation || request !== state.historyRequest) return;
        if (detail.owned === false && !terminal.has(detail.run.status)) detail.run = { ...detail.run, status: 'unknown' };
        acceptState(detail, generation);
        if (!terminal.has(detail.run.status)) break;
        current = state.history.find(run => !checked.has(run.runId) && !terminal.has(run.status));
      }
      if (!current && state.active) { state.active = null; state.owned = false; state.approval = null; }
      if (!state.viewed && state.history[0]) void viewRun(state.history[0].runId, generation);
      renderControls();
    } catch (error) { say('ai-run-message', `任务列表读取失败：${error.message}`, true); }
    finally { if (request === state.historyRequest) state.historyLoading = false; }
  }
  async function refreshActive() {
    const run = state.active;
    if (!state.visible || !run || state.historyLoading) {
      if (state.visible && !run) await refreshRuns();
      return;
    }
    const generation = state.generation, runId = run.runId;
    try {
      const result = await api.getAIHostRun(runId);
      if (generation !== state.generation || result.workspaceId !== state.workspaceId || result.run?.runId !== runId) return;
      if (result.owned === false && !terminal.has(result.run.status)) result.run = { ...result.run, status: 'unknown' };
      acceptState(result, generation);
    } catch (error) { if (generation === state.generation && state.active?.runId === runId) say('ai-run-message', `任务状态核对失败：${error.message}`, true); }
  }
  async function viewRun(runId, generation = state.generation) {
    const viewGeneration = ++state.viewGeneration;
    try {
      const result = await api.getAIHostRun(runId);
      if (generation !== state.generation || viewGeneration !== state.viewGeneration || result.workspaceId !== state.workspaceId || result.run?.runId !== runId) return;
      state.viewed = result.run;
      renderControls();
    } catch (error) { if (generation === state.generation) say('ai-run-message', `读取任务失败：${error.message}`, true); }
  }
  function requestKey(batchId, host, previousRunId) { return aiRequestIdentity(state.workspaceId, batchId, host, previousRunId); }
  async function startRun(previousRunId = undefined) {
    const batchId = $('ai-batch').value;
    if (!batchId) { say('ai-run-message', '请先选择已发布的反馈批次。', true); return; }
    if (state.busy) return;
    const host = state.batchHost || state.batchHosts.get(batchId);
    if (!host) { say('ai-run-message', '无法确认所选批次的目标宿主，请重新载入批次。', true); return; }
    if (state.active && running.has(state.active.status)) { say('ai-run-message', '当前仍有活动任务。请先等待完成或停止后再启动下一批次。', true); return; }
    const key = requestKey(batchId, host, previousRunId);
    if (!state.pendingRequests.has(key)) state.pendingRequests.set(key, crypto.randomUUID());
    state.requestKey = key; state.requestId = state.pendingRequests.get(key);
    const operation = ++state.operationGeneration;
    state.busy = true; state.pendingStart = true; renderControls(); $('ai-start').disabled = true;
    say('ai-run-message', previousRunId ? '正在请求续接同一会话…' : '正在启动任务…');
    const generation = state.generation;
    const resultWorkspace = state.workspaceId;
    try {
      const result = await api.startAIHostRun({ batchId, requestId: state.requestId, ...(previousRunId ? { previousRunId } : {}) });
      if (result.workspaceId !== state.workspaceId || result.run?.batchId !== batchId || result.run?.host !== host) return;
      const runtimeState = result.created
        ? { ...result, owned: true }
        : await api.getAIHostRun(result.run.runId);
      if (runtimeState.owned === false && !terminal.has(runtimeState.run.status)) runtimeState.run = { ...runtimeState.run, status: 'unknown' };
      state.pendingRequests.delete(key);
      if (state.requestKey === key) { state.requestId = null; state.requestKey = null; }
      if (operation === state.operationGeneration) {
        const accepted = acceptState(runtimeState, generation);
        if (accepted && state.batchId === batchId) { state.viewed = runtimeState.run; renderControls(); }
        if (accepted) say('ai-run-message', result.created ? '任务已提交，等待宿主启动。' : '已找到本次请求对应的任务。');
        await refreshRuns();
      }
    } catch (error) {
      if (state.workspaceId === resultWorkspace && state.requestKey === key) say('ai-run-message', `启动失败：${error.message}。重试会复用本次请求编号。`, true);
    } finally { if (operation === state.operationGeneration) { state.busy = false; state.pendingStart = false; $('ai-start').disabled = false; renderControls(); } }
  }
  async function stopRun() {
    const active = state.active;
    const targetRunId = aiStopTarget(active, state.owned);
    if (!targetRunId || state.stopBusy) return;
    state.stopBusy = true; renderControls();
    const generation = state.generation;
    try { acceptState(await api.stopAIHostRun(targetRunId), generation); }
    catch (error) { if (generation === state.generation) say('ai-run-message', `停止失败：${error.message}`, true); }
    finally { if (generation === state.generation) { state.stopBusy = false; renderControls(); } }
  }
  async function respondApproval(decision, identity) {
    const approval = state.approval, run = state.active;
    if (!approval || !run || state.busy || identity.workspaceId !== state.workspaceId || identity.runId !== run.runId || identity.approvalId !== approval.approvalId || identity.token !== state.approvalToken || (decision === 'allow' && approval.canAllow === false)) return;
    const generation = state.generation;
    const operation = ++state.operationGeneration;
    state.busy = true; renderControls();
    try {
      const result = await api.respondAIHostApproval({ runId: run.runId, approvalId: approval.approvalId, decision });
      if (identity.workspaceId !== state.workspaceId || identity.runId !== state.active?.runId || identity.approvalId !== state.approval?.approvalId || identity.token !== state.approvalToken) return;
      acceptState(result, generation);
    }
    catch (error) { if (generation === state.generation) say('ai-run-message', `权限决定提交失败：${error.message}`, true); }
    finally { if (operation === state.operationGeneration) { state.busy = false; renderControls(); } }
  }
  async function confirmExit() {
    const run = state.active;
    if (!aiMayConfirmExit(run, state.owned) || !confirm(`确认任务 ${run.runId} 已在原宿主结束？`)) return;
    const generation = state.generation;
    try { acceptState(await api.confirmUnknownAIHostRunExit(run.runId), generation); }
    catch (error) { if (generation === state.generation) say('ai-run-message', `确认失败：${error.message}`, true); }
  }
  async function open(context) {
    const workspaceId = context?.workspaceId;
    if (!workspaceId) return;
    const nextBatch = context.batchId || null;
    const workspaceChanged = workspaceId !== state.workspaceId;
    if (workspaceChanged) {
      state.generation++; state.historyRequest++; state.historyLoading = false; state.operationGeneration++;
      state.workspaceId = workspaceId; state.batchId = nextBatch; state.batchHost = null; state.active = null; state.viewed = null; state.history = []; state.owned = false; state.approval = null; state.seenRuns.clear(); state.requestId = null; state.requestKey = null; state.pendingRequests.clear(); state.busy = false; state.pendingStart = false; state.stopBusy = false;
      state.historySignature = ''; state.offset = null;
    } else if (nextBatch !== state.batchId) {
      state.generation++; state.historyRequest++; state.historyLoading = false; state.operationGeneration++;
      state.batchId = nextBatch; state.batchHost = null; state.viewed = null; state.history = []; state.requestId = null; state.requestKey = null; state.busy = false; state.pendingStart = false; state.stopBusy = false;
      state.historySignature = ''; state.offset = null;
    }
    if (workspaceChanged) {
      state.dirty = false; state.configVersion = null;
      state.editGeneration++;
      $('ai-command').value = ''; $('ai-args').value = ''; $('ai-provider').value = ''; $('ai-model').value = '';
    }
    state.visible = true;
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => { if (state.visible) void refreshActive(); }, 5000);
    $('ai-host').value = state.host;
    try {
      await loadBatchOptions(state.batchId);
      await Promise.all([loadConfiguration(), refreshRuns()]);
    } catch (error) {
      say('ai-run-message', `读取批次列表失败：${error.message}。可重试打开本页。`, true);
    }
  }
  function close() {
    state.visible = false;
    state.configGeneration++; state.generation++; state.historyRequest++; state.historyLoading = false; state.operationGeneration++;
    state.busy = false; state.pendingStart = false; state.stopBusy = false;
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }
  $('ai-host').addEventListener('change', () => {
    switchConfigHost($('ai-host').value);
  });
  for (const id of ['ai-command', 'ai-args', 'ai-provider', 'ai-model']) $(id).addEventListener('input', () => {
    dirtyInput();
    state.drafts.set(draftKey(state.workspaceId, state.host), { fields: readConfigFields(), version: state.configVersion });
  });
  $('ai-config-save').addEventListener('click', () => void saveConfiguration());
  $('ai-config-reload').addEventListener('click', () => { if(state.configSaving){say('ai-config-message','配置保存完成后再刷新。');return} if (state.dirty && !confirm('刷新会采用服务端配置并舍弃未保存输入，是否继续？')) return; state.drafts.delete(draftKey(state.workspaceId, state.host)); state.dirty = false; void loadConfiguration(); });
  $('ai-batch').addEventListener('change', () => { state.batchId = $('ai-batch').value || null; state.batchHost = state.batchId ? state.batchHosts.get(state.batchId) || null : null; if(state.batchHost&&state.batchHost!==state.host)switchConfigHost(state.batchHost); $('ai-batch-host').textContent = state.batchHost ? `该批次将交给 ${state.batchHost} 处理。配置编辑器当前选择 ${state.host}。` : '请选择已发布批次。'; state.viewed = null; state.requestId = null; state.requestKey = null; state.generation++; state.historyRequest++; state.historyLoading=false; state.operationGeneration++; state.busy = false; state.pendingStart = false; state.stopBusy = false; void refreshRuns(); renderControls(); });
  $('ai-start').addEventListener('click', () => void startRun());
  $('ai-stop').addEventListener('click', () => void stopRun());
  $('ai-confirm-exit').addEventListener('click', () => void confirmExit());
  $('ai-resume-session').addEventListener('click', () => void startRun(state.viewed.runId));
  $('ai-open-handoff').addEventListener('click', () => void window.stonemarkHandoff?.openBatch(state.batchId));
  $('ai-run-more').addEventListener('click', () => void refreshRuns({ append: true }));
  $('ai-batch-more').addEventListener('click', () => { if (state.batchOffset !== null) void loadBatchOptions(state.batchId, state.batchOffset); });
  state.unsubscribe = api.onAIHostState((event) => {
    if (!aiStateIsCurrent(event, { workspaceId: state.workspaceId })) return;
    const activeMatch = state.active?.runId === event.run.runId;
    const startMatch = state.pendingStart && event.run.batchId === state.batchId && event.run.host === state.batchHost;
    if (!activeMatch && state.active && !startMatch) return;
    if (!activeMatch && !state.active && !startMatch) return;
    if (activeMatch && !aiStateIsCurrent(event, { workspaceId: state.workspaceId, runId: state.active.runId, version: state.active.version })) return;
    acceptState(event);
  });
  window.addEventListener('beforeunload', () => { close(); state.unsubscribe?.(); state.unsubscribe = null; });
  window.stonemarkAIHost = { open, close };
})();
