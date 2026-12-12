(() => {
  const api = window.stonemarkDesktop;
  const $ = (selector) => document.querySelector(selector);
  const panel = $('#replay-panel');
  const state = {
    flow: null,
    flowGeneration: 0,
    selectionGeneration: 0,
    workspaceId: null,
    liveRun: null,
    viewRun: null,
    viewMode: 'none',
    runGeneration: 0,
    viewGeneration: 0,
    commandGeneration: 0,
    historyOffset: 0,
    historyGeneration: 0,
    revisionsGeneration: 0,
    revisions: [],
    variables: new Map(),
    busy: false,
    actionBusy: false,
    stopBusy: false,
    stopRequestedRunId: null,
    startingFlowId: null,
    sourceBatchId: null,
    targetRevisionId: null,
  };

  const labels = {
    navigate: '页面导航', click: '点击', fill: '填写示例值', select: '选择示例值',
    scroll: '滚动', wait: '等待', check: '检查点',
  };
  const statusLabels = {
    running: '运行中', paused: '已暂停', passed: '已通过', failed: '失败', stopped: '已停止',
    passedStep: '通过', failedStep: '失败', stoppedStep: '已停止',
  };
  const element = (tag, text, attrs = {}) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    return node;
  };

  function currentWorkspace() {
    return window.stonemarkFlowContext?.()?.workspaceId || null;
  }

  function status(message, error = false) {
    $('#replay-live').textContent = message || '';
    $('#replay-live').className = error ? 'flow-error' : 'flow-muted';
  }

  function safeOutput(value) {
    let text = String(value ?? '');
    for (const sample of state.variables.values()) {
      if (sample) text = text.split(sample).join('〈示例值〉');
    }
    return text;
  }

  function unwrapRun(reply) {
    return reply?.run || reply?.item || reply || null;
  }

  function setFlow(flow, options = {}) {
    state.flow = flow ? structuredClone(flow) : null;
    state.selectionGeneration += 1;
    state.commandGeneration += 1;
    state.busy = false;
    state.sourceBatchId = flow ? options.sourceBatchId || null : null;
    state.targetRevisionId = flow ? options.targetRevisionId || null : null;
    state.flowGeneration += 1;
    state.workspaceId = currentWorkspace();
    state.revisions = [];
    state.variables.clear();
    state.viewRun = state.liveRun?.flow?.flowId === flow?.flowId ? state.liveRun : null;
    state.viewMode = state.viewRun ? 'live' : 'none';
    state.viewGeneration += 1;
    $('#replay-panel').hidden = true;
    $('#replay-results').replaceChildren();
    $('#replay-history').replaceChildren();
    $('#replay-vars').replaceChildren();
    $('#replay-flow-note').textContent = flow
      ? `流程：${flow.name} · 录制修订 ${flow.revisionId} · ${flow.steps.length} 步${state.sourceBatchId ? ` · 批次冻结 v${flow.version}` : ''}`
      : '';
    renderControls();
    if (!flow) return;
    renderVariables(flow);
    void loadRevisions(flow);
    void loadHistory(true);
  }

  function renderVariables(flow) {
    const names = variableNames(flow);
    const root = $('#replay-vars');
    root.replaceChildren();
    state.variables.clear();
    if (!names.length) {
      root.append(element('p', '此流程没有模板变量。', { class: 'flow-muted' }));
      return;
    }
    root.append(element('h3', '本次示例输入'));
    for (const name of [...names].sort()) {
      const wrapper = element('div', undefined, { class: 'replay-var' });
      const id = variableInputId(name);
      wrapper.append(element('label', name, { for: id }));
      const input = element('input', undefined, { id, type: 'text', autocomplete: 'off' });
      input.value = '';
      input.placeholder = '输入本次回放示例值';
      input.addEventListener('input', () => state.variables.set(name, input.value));
      state.variables.set(name, '');
      wrapper.append(input);
      root.append(wrapper);
    }
  }

  function variableNames(flow) {
    const names = new Set();
    const pattern = /\{\{\s*(\p{L}[\p{L}\p{N}_.-]{0,63})\s*\}\}/gu;
    for (const step of flow.steps || []) {
      for (const value of [step.value, step.expected?.text, step.expected?.value]) {
        if (typeof value !== 'string') continue;
        for (const match of value.matchAll(pattern)) names.add(match[1]);
      }
    }
    return [...names].sort();
  }

  function variableInputId(name) {
    return `replay-var-${encodeURIComponent(name)}`;
  }

  function syncFlow(flow) {
    if (!flow || flow.flowId !== state.flow?.flowId) return setFlow(flow);
    const before = variableNames(state.flow).join('\0');
    const after = variableNames(flow).join('\0');
    state.flow = structuredClone(flow);
    state.flowGeneration += 1;
    state.workspaceId = currentWorkspace();
    $('#replay-flow-note').textContent = `流程：${flow.name} · 录制修订 ${flow.revisionId} · ${flow.steps.length} 步${flow.status === 'saved' ? '' : ' · 尚未保存'}`;
    if (before !== after) renderVariables(flow);
    renderControls();
  }

  async function loadRevisions(flow) {
    const generation = ++state.revisionsGeneration;
    const workspaceId = currentWorkspace();
    const select = $('#replay-revision');
    select.replaceChildren(element('option', '读取可用修订…', { value: '' }));
    $('#replay-revision-note').textContent = '';
    if (!workspaceId || workspaceId !== flow.workspaceId) {
      select.replaceChildren(element('option', '当前没有活动工作区', { value: '' }));
      $('#replay-revision-note').textContent = '请先打开该流程所属的工作区。';
      return;
    }
    try {
      let page = await api.revisionHistory(workspaceId);
      const revisions = [...(page.revisions || [])];
      let offset = page.nextOffset;
      while (offset !== null && offset !== undefined) {
        page = await api.revisionHistory(workspaceId, offset);
        revisions.push(...(page.revisions || []));
        offset = page.nextOffset;
      }
      if (generation !== state.revisionsGeneration || workspaceId !== currentWorkspace() || state.flow?.flowId !== flow.flowId) return;
      state.revisions = revisions;
      select.replaceChildren();
      for (const revision of revisions) {
        const label = [revision.revisionId, revision.createdAt ? new Date(revision.createdAt).toLocaleString('zh-CN') : ''].filter(Boolean).join(' · ');
        select.append(element('option', label, { value: revision.revisionId }));
      }
      const current = window.stonemarkFlowContext?.()?.revisionId;
      if (state.targetRevisionId && revisions.some((revision) => revision.revisionId === state.targetRevisionId)) select.value = state.targetRevisionId;
      else if (revisions.some((revision) => revision.revisionId === current)) select.value = current;
      else if (revisions.some((revision) => revision.revisionId === flow.revisionId)) select.value = flow.revisionId;
      if (!revisions.length) {
        select.append(element('option', '没有可用修订', { value: '' }));
        $('#replay-revision-note').textContent = '工作区暂无可运行的修订。';
      } else {
        $('#replay-revision-note').textContent = `共 ${revisions.length} 个可用修订。录制修订：${flow.revisionId}；目标修订：${select.value || '请选择'}。`;
      }
    } catch (error) {
      if (generation !== state.revisionsGeneration || workspaceId !== currentWorkspace()) return;
      select.replaceChildren(element('option', '修订读取失败', { value: '' }));
      $('#replay-revision-note').textContent = `修订列表读取失败：${error.message}`;
    }
  }

  $('#replay-revision').addEventListener('change', () => {
    const revisionId = $('#replay-revision').value;
    $('#replay-revision-note').textContent = revisionId
      ? `录制修订：${state.flow?.revisionId || '未知'}；本次目标修订：${revisionId}。`
      : '请选择一个可用目标修订。';
  });

  function missingVariables() {
    return [...state.variables.entries()].filter(([, value]) => !value.trim()).map(([name]) => name);
  }

  function setBusy(value) {
    state.busy = value;
    renderControls();
  }

  function showPanel() {
    if (!state.flow) return;
    panel.hidden = false;
    panel.scrollIntoView({ block: 'nearest' });
    $('#replay-revision').focus();
    void loadHistory(true);
    void refreshRunState();
  }

  function showLiveRun() {
    if (!state.liveRun || state.liveRun.flow?.flowId !== state.flow?.flowId) return;
    state.viewRun = state.liveRun;
    state.viewMode = 'live';
    state.viewGeneration += 1;
    renderRun(state.viewRun);
  }

  $('#flow-replay-open').addEventListener('click', showPanel);
  $('#replay-start-all').addEventListener('click', () => void start('all'));
  $('#replay-start-step').addEventListener('click', () => void start('step'));
  $('#replay-next').addEventListener('click', () => void invokeAction('step'));
  $('#replay-continue').addEventListener('click', () => void invokeAction('run'));
  $('#replay-stop').addEventListener('click', () => void invokeAction('stop'));
  $('#replay-retry').addEventListener('click', () => {
    if (state.sourceBatchId) { status('按批次冻结流程从起点重新回放。'); void start('all'); return; }
    $('#flow-editor-body').scrollIntoView({ block: 'start' });
    const failed = state.viewRun?.results?.find((result) => result.status === 'failed');
    const failedStep = failed ? state.viewRun?.flow?.steps?.[failed.index] : null;
    const currentIndex = failedStep ? state.flow?.steps?.findIndex((step) => step.stepId === failedStep.stepId) ?? -1 : -1;
    const target = currentIndex >= 0 ? $(`#flow-steps .flow-step:nth-child(${currentIndex + 1})`) : null;
    target?.scrollIntoView({ block: 'center' });
    (target?.querySelector('input,select,textarea,button') || $('#flow-name')).focus();
    status(target ? '已定位到失败步骤；编辑并保存流程后，可从起点重新回放。' : '可编辑流程并保存，然后从起点重新回放；原失败步骤已不在当前版本中。');
  });
  $('#replay-history-more').addEventListener('click', () => void loadHistory(false));
  $('#replay-toolbar-open').addEventListener('click', () => {
    const run = state.liveRun;
    if (run?.flow?.flowId) {
      void Promise.resolve(window.stonemarkFlow?.openFlow(run.flow.flowId)).then((opened) => {
        if (opened === false || state.liveRun?.runId !== run.runId) return;
        showPanel();
        showLiveRun();
      });
    }
    else void window.stonemarkFlow?.open();
  });
  $('#replay-toolbar-stop').addEventListener('click', () => void invokeAction('stop'));

  async function start(mode) {
    if (state.busy || !state.flow) return;
    if (!state.flow.reconstructible) {
      status('此流程从当前现场补录，无法重建原始起点，不能独立回放。', true);
      return;
    }
    const revisionId = $('#replay-revision').value;
    if (!revisionId) {
      status('请选择目标修订。', true);
      $('#replay-revision').focus();
      return;
    }
    const workspaceId = currentWorkspace();
    const flowId = state.flow.flowId;
    const requestFlowGeneration = state.flowGeneration;
    const selectionGeneration = state.selectionGeneration;
    const sourceBatchId = state.sourceBatchId;
    const sourceFlowVersion = state.flow.version;
    const targetRevisionId = revisionId;
    let startGeneration = requestFlowGeneration;
    const startCommandGeneration = state.commandGeneration;
    state.startingFlowId = flowId;
    setBusy(true);
    try {
      const savedFlow = state.sourceBatchId ? state.flow : await window.stonemarkFlow?.flushForReplay();
      if (!savedFlow) {
        status('流程未能保存为已保存状态，回放没有启动；请检查编辑区的保存提示后重试。', true);
        return;
      }
      if (workspaceId !== currentWorkspace() || selectionGeneration !== state.selectionGeneration || flowId !== state.flow?.flowId || sourceBatchId !== state.sourceBatchId || targetRevisionId !== $('#replay-revision').value) return;
      if (!sourceBatchId) {
        if (savedFlow.flowId !== flowId || savedFlow.workspaceId !== workspaceId || (savedFlow.version ?? 0) < (sourceFlowVersion ?? 0)) return;
        state.flow = structuredClone(savedFlow);
        startGeneration = state.flowGeneration;
      } else if (sourceFlowVersion !== state.flow?.version) {
        return;
      }
      const missing = missingVariables();
      if (missing.length) {
        status(`请填写变量：${missing.join('、')}`, true);
        document.getElementById(variableInputId(missing[0]))?.focus();
        return;
      }
      const reply = await api.startReplay({
        flowId,
        revisionId: targetRevisionId,
        mode,
        variables: Object.fromEntries(state.variables),
        ...(sourceBatchId ? { sourceBatchId } : {}),
      });
      const run = unwrapRun(reply);
      if (startGeneration !== state.flowGeneration || startCommandGeneration !== state.commandGeneration || workspaceId !== currentWorkspace() || flowId !== state.flow?.flowId) return;
      if (run) acceptLiveRun(run, 'start-response');
      if (run && state.liveRun?.runId === run.runId) showLiveRun();
      status(run?.error || (mode === 'step' ? '回放已开始，完成当前步骤后可继续。' : '回放已开始。'));
      await loadHistory(true);
    } catch (error) {
      if (startGeneration === state.flowGeneration && startCommandGeneration === state.commandGeneration && workspaceId === currentWorkspace()) status(`回放启动失败：${error.message}`, true);
    } finally {
      if (state.startingFlowId === flowId) state.startingFlowId = null;
      if (startCommandGeneration === state.commandGeneration && workspaceId === currentWorkspace()) { setBusy(false); renderControls(); }
    }
  }

  async function invokeAction(action) {
    const isStop = action === 'stop';
    const run = state.liveRun;
    if (!canInvokeReplayAction(action, state.actionBusy || state.busy, state.stopBusy, run)) return;
    const runId = replayActionTarget(action, run);
    const workspaceId = currentWorkspace();
    const runGeneration = state.runGeneration;
    if (isStop) {
      state.stopBusy = true;
      state.stopRequestedRunId = runId;
      state.commandGeneration += 1;
      state.actionBusy = false;
    } else {
      state.actionBusy = true;
    }
    const commandGeneration = state.commandGeneration;
    renderControls();
    try {
      const reply = isStop ? await api.stopReplay()
        : action === 'step' ? await api.stepReplay()
          : await api.runReplay();
      const returnedRun = unwrapRun(reply);
      if (workspaceId !== currentWorkspace() || runId !== state.liveRun?.runId || runGeneration !== state.runGeneration) return;
      if (isStop && commandGeneration !== state.commandGeneration) return;
      if (!isStop && commandGeneration !== state.commandGeneration) return;
      if (returnedRun) acceptLiveRun(returnedRun, `${action}-response`);
      else await refreshRunState();
      if (isStop) status('已请求停止回放。');
      else status(action === 'step' ? '已执行下一步。' : '已继续完整回放。');
      if (returnedRun && ['passed', 'failed', 'stopped'].includes(returnedRun.status)) await loadHistory(true);
    } catch (error) {
      if (workspaceId === currentWorkspace() && runId === state.liveRun?.runId && runGeneration === state.runGeneration) {
        status(`${isStop ? '停止' : '回放操作'}失败：${error.message}`, true);
      }
    } finally {
      if (commandGeneration === state.commandGeneration) {
        if (isStop) {
          state.stopBusy = false;
          state.stopRequestedRunId = null;
        } else {
          state.actionBusy = false;
        }
      }
      renderControls();
    }
  }

  function canInvokeReplayAction(action, actionBusy, stopBusy, liveRun) {
    const active = liveRun && ['running', 'paused'].includes(liveRun.status);
    if (!active) return false;
    if (action === 'stop') return !stopBusy;
    return !actionBusy && !stopBusy;
  }

  function replayActionTarget(action, liveRun) {
    return liveRun && ['stop', 'step', 'run'].includes(action) ? liveRun.runId : null;
  }

  function selectRunForDisplay(viewMode, viewRun, liveRun) {
    if (viewMode === 'history') return viewRun;
    if (viewMode === 'live') return liveRun || viewRun;
    return viewRun || liveRun;
  }

  function formatActual(actual) {
    if (!actual) return '无实际状态回报';
    const parts = [];
    if (actual.pageId) parts.push(`页面 ${actual.pageId}`);
    if (actual.visible !== undefined) parts.push(actual.visible ? '可见' : '不可见');
    if (actual.text) parts.push(`文本：${safeOutput(actual.text)}`);
    if (actual.value !== undefined && actual.value !== null) parts.push(`表单值：${safeOutput(actual.value)}`);
    return parts.join(' · ') || '无实际状态回报';
  }

  function acceptLiveRun(run, source) {
    if (!run || run.workspaceId !== currentWorkspace()) return;
    if (state.stopRequestedRunId === run.runId && source.endsWith('-response') && source !== 'stop-response' && ['running', 'paused'].includes(run.status)) return;
    const currentId = state.liveRun?.runId;
    const same = currentId === run.runId;
    if (!same && state.liveRun) {
      const currentStarted = Date.parse(state.liveRun.startedAt || '') || 0;
      const incomingStarted = Date.parse(run.startedAt || '') || 0;
      if (currentStarted > incomingStarted) return;
    }
    if (same) {
      const currentVersion = Number(state.liveRun.version) || 0;
      const incomingVersion = Number(run.version) || 0;
      const currentUpdated = Date.parse(state.liveRun.updatedAt || '') || 0;
      const incomingUpdated = Date.parse(run.updatedAt || '') || 0;
      if (incomingVersion < currentVersion || incomingUpdated < currentUpdated) return;
      if (incomingVersion === currentVersion && incomingUpdated === currentUpdated && (run.results?.length || 0) < (state.liveRun.results?.length || 0)) return;
      const currentTerminal = ['passed', 'failed', 'stopped'].includes(state.liveRun.status);
      if (currentTerminal && ['running', 'paused'].includes(run.status)) return;
    }
    if (!same) {
      state.runGeneration += 1;
      state.commandGeneration += 1;
      state.actionBusy = false;
      state.stopBusy = false;
      state.stopRequestedRunId = null;
    }
    state.liveRun = run;
    const followLive = state.viewMode === 'live' || source === 'start-response' || (state.busy && state.startingFlowId === run.flow?.flowId);
    if (followLive && state.flow?.flowId === run.flow?.flowId) {
      state.viewMode = 'live';
      state.viewRun = run;
      state.viewGeneration += 1;
    }
    renderToolbar();
    if (panel.hidden || state.viewMode !== 'live' || state.flow?.flowId !== run.flow?.flowId) {
      renderControls();
      return;
    }
    if (same && source === 'push' && document.activeElement?.matches('input,textarea,select')) {
      updateRunStatusOnly(run);
      status(`回放状态已更新为「${statusLabels[run.status] || run.status}」。当前输入不会被刷新；完成输入后可切换查看历史结果。`);
      return;
    }
    renderRun(run);
  }

  function renderToolbar() {
    const run = state.liveRun;
    const active = run && ['running', 'paused'].includes(run.status);
    $('#replay-toolbar-status').hidden = !active;
    $('#replay-toolbar-open').hidden = !run;
    $('#replay-toolbar-stop').hidden = !active;
    $('#replay-toolbar-stop').disabled = state.stopBusy;
    $('#replay-toolbar-status').textContent = active
      ? `回放${statusLabels[run.status]} · ${run.flow?.name || '流程'} · ${run.results?.length || 0}/${run.flow?.steps?.length || 0} 步`
      : '';
  }

  function renderControls() {
    const run = state.liveRun;
    const active = run && ['running', 'paused'].includes(run.status);
    const canStart = Boolean(state.flow?.reconstructible);
    $('#replay-start-all').disabled = state.busy || Boolean(active) || !canStart;
    $('#replay-start-step').disabled = state.busy || Boolean(active) || !canStart;
    $('#replay-next').hidden = !active || run.status !== 'paused';
    $('#replay-continue').hidden = !active || run.status !== 'paused';
    $('#replay-stop').hidden = !active;
    $('#replay-next').disabled = state.busy || state.actionBusy || state.stopBusy;
    $('#replay-continue').disabled = state.busy || state.actionBusy || state.stopBusy;
    $('#replay-stop').disabled = state.stopBusy;
    $('#replay-retry').hidden = state.viewRun?.status !== 'failed';
    const showingLiveRun = state.viewMode === 'live' && state.viewRun?.runId === run?.runId;
    $('#replay-control-note').hidden = !active || showingLiveRun;
    $('#replay-control-note').textContent = !active || showingLiveRun
      ? ''
      : `${state.viewMode.startsWith('history') ? '正在查看历史记录；' : '当前编辑流程与活动回放不同；'}下一步、继续和停止操作针对活动回放「${run.flow?.name || '流程'}」。`;
  }

  function updateRunStatusOnly(run) {
    const badge = $('#replay-current-status');
    if (badge) {
      badge.textContent = statusLabels[run.status] || run.status;
      badge.dataset.status = run.status;
    }
    renderControls();
    renderToolbar();
  }

  function renderRun(run) {
    const root = $('#replay-results');
    root.replaceChildren();
    const heading = element('p', undefined, { class: 'replay-status', id: 'replay-current-status', 'data-status': run.status });
    heading.textContent = `${statusLabels[run.status] || run.status} · 目标修订 ${run.revisionId} · 录制修订 ${run.flow?.revisionId || '未知'} · ${run.results?.length || 0}/${run.flow?.steps?.length || 0} 步`;
    root.append(heading);
    if (run.error) root.append(element('p', `原因：${safeOutput(run.error)}`, { class: 'flow-error' }));
    for (const result of run.results || []) {
      const step = run.flow?.steps?.[result.index] || {};
      const card = element('article', undefined, { class: 'replay-result' });
      card.append(element('h3', `步骤 ${result.index + 1} · ${labels[step.kind] || step.kind || '操作'} · ${statusLabels[`${result.status}Step`] || result.status}`));
      card.append(element('p', `页面：${step.pageId || result.actual?.pageId || '未记录'} · 目标：${step.target || step.locator?.name || '未指定'}`));
      card.append(element('p', `期望：${step.expected ? JSON.stringify(step.expected) : step.value !== undefined ? '按示例执行' : '按录制动作执行'}`));
      card.append(element('p', `实际：${formatActual(result.actual)}`));
      card.append(element('p', `结果说明：${safeOutput(result.message || '无额外说明')} · 耗时 ${Math.max(0, Number(result.durationMs) || 0)} 毫秒`));
      if (result.evidenceId) {
        const image = element('img', undefined, { class: 'replay-evidence', alt: `步骤 ${result.index + 1} 失败现场截图`, hidden: true });
        const load = element('button', '查看失败截图');
        load.addEventListener('click', () => void loadEvidence(run, result.evidenceId, image, load));
        card.append(load, image);
      }
      root.append(card);
    }
    if (!run.results?.length) root.append(element('p', '本次回放尚无步骤结果。', { class: 'flow-muted' }));
    renderControls();
  }

  async function loadEvidence(run, evidenceId, image, button) {
    const generation = state.viewGeneration;
    const runId = run.runId;
    const workspaceId = run.workspaceId;
    button.disabled = true;
    try {
      const dataUrl = await api.getReplayEvidence(runId, evidenceId);
      if (generation !== state.viewGeneration || state.viewRun?.runId !== runId || workspaceId !== currentWorkspace()) return;
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('截图格式无效');
      image.src = dataUrl;
      image.hidden = false;
      button.hidden = true;
    } catch (error) {
      if (generation === state.viewGeneration && state.viewRun?.runId === runId) {
        button.disabled = false;
        button.textContent = `截图读取失败：${error.message}`;
      }
    }
  }

  async function loadHistory(reset) {
    if (!state.flow || !state.flow.flowId) return;
    const generation = ++state.historyGeneration;
    const workspaceId = currentWorkspace();
    const flowId = state.flow.flowId;
    if (reset) {
      state.historyOffset = 0;
      $('#replay-history').replaceChildren();
    }
    try {
      const page = await api.listReplayRuns(flowId, state.historyOffset);
      if (generation !== state.historyGeneration || workspaceId !== currentWorkspace() || flowId !== state.flow?.flowId) return;
      for (const summary of page.items || []) {
        const runId = summary.runId;
        const button = element('button', `${summary.startedAt ? new Date(summary.startedAt).toLocaleString('zh-CN') : '回放'} · ${statusLabels[summary.status] || summary.status} · 录制 ${summary.flow?.revisionId || '未知'} → 目标 ${summary.revisionId} · ${summary.results?.length || 0} 步`, { class: 'replay-run-row', type: 'button' });
        button.addEventListener('click', () => void openHistoryRun(runId, generation, workspaceId, flowId));
        $('#replay-history').append(button);
      }
      state.historyOffset = page.nextOffset || 0;
      $('#replay-history-more').hidden = !page.nextOffset;
      if (!page.items?.length && reset) $('#replay-history').append(element('p', '还没有回放记录。', { class: 'flow-muted' }));
    } catch (error) {
      if (generation === state.historyGeneration && workspaceId === currentWorkspace()) {
        $('#replay-history').replaceChildren(element('p', `回放历史读取失败：${error.message}`, { class: 'flow-error' }));
      }
    }
  }

  async function openHistoryRun(runId, listGeneration, workspaceId, flowId) {
    const generation = ++state.viewGeneration;
    const previousMode = state.viewMode;
    const previousView = state.viewRun;
    state.viewMode = 'history-loading';
    renderControls();
    try {
      const run = unwrapRun(await api.getReplayRun(runId));
      if (generation !== state.viewGeneration || listGeneration !== state.historyGeneration || workspaceId !== currentWorkspace() || flowId !== state.flow?.flowId) return;
      if (!run || run.workspaceId !== workspaceId || run.flow?.flowId !== flowId) throw new Error('历史回放与当前工作区或流程不匹配');
      state.viewRun = run;
      state.viewMode = 'history';
      renderRun(run);
      renderToolbar();
      renderControls();
      status(`已打开历史回放：目标修订 ${run.revisionId}；录制修订 ${run.flow?.revisionId || '未知'}。`);
    } catch (error) {
      if (generation === state.viewGeneration && workspaceId === currentWorkspace()) {
        state.viewMode = previousMode;
        state.viewRun = previousMode === 'live' ? state.liveRun : previousView;
        const displayed = selectRunForDisplay(state.viewMode, state.viewRun, state.liveRun);
        if (displayed && state.flow?.flowId === displayed.flow?.flowId) renderRun(displayed);
        renderControls();
        status(`回放详情读取失败：${error.message}`, true);
      }
    }
  }

  async function refreshRunState() {
    const workspaceId = currentWorkspace();
    const generation = state.flowGeneration;
    try {
      const run = unwrapRun(await api.replayState());
      if (generation !== state.flowGeneration || workspaceId !== currentWorkspace()) return;
      if (run) acceptLiveRun(run, 'state-response');
      else if (state.liveRun && ['running', 'paused'].includes(state.liveRun.status)) {
        state.liveRun = null;
        state.runGeneration += 1;
        state.commandGeneration += 1;
        state.actionBusy = false;
        state.stopBusy = false;
        state.stopRequestedRunId = null;
        if (state.viewMode === 'live') { state.viewRun = null; state.viewMode = 'none'; state.viewGeneration += 1; }
        renderToolbar();
        renderControls();
      }
    } catch (error) {
      status(`读取回放状态失败：${error.message}`, true);
    }
  }

  function onReplayState(payload) {
    const run = unwrapRun(payload);
    if (!run) return;
    acceptLiveRun(run, 'push');
    if (['passed', 'failed', 'stopped'].includes(run.status) && state.flow?.flowId === run.flow?.flowId) void loadHistory(true);
  }

  function onReplayError(error) {
    if (!error || typeof error !== 'object') return;
    if (error.workspaceId !== currentWorkspace() || error.runId !== state.liveRun?.runId) return;
    state.actionBusy = false;
    state.stopBusy = false;
    state.stopRequestedRunId = null;
    state.commandGeneration += 1;
    renderControls();
    status(`回放执行错误：${safeOutput(error.message || '运行层未提供错误说明')}。当前结果和输入已保留。`, true);
  }

  function preview(previewState, kind) {
    const workspaceId = kind === 'workspace' ? previewState?.workspaceId || null : null;
    if (workspaceId === state.workspaceId) return;
    state.workspaceId = workspaceId;
    state.selectionGeneration += 1;
    state.commandGeneration += 1;
    state.busy = false;
    state.flowGeneration += 1;
    state.revisionsGeneration += 1;
    state.historyGeneration += 1;
    state.viewGeneration += 1;
    state.startingFlowId = null;
    state.flow = null;
    if (state.liveRun?.workspaceId !== workspaceId) {
      state.liveRun = null;
      state.runGeneration += 1;
      state.commandGeneration += 1;
      state.actionBusy = false;
      state.stopBusy = false;
      state.stopRequestedRunId = null;
    }
    if (state.viewRun?.workspaceId !== workspaceId) { state.viewRun = null; state.viewMode = 'none'; }
    $('#replay-panel').hidden = true;
    $('#replay-history').replaceChildren();
    $('#replay-results').replaceChildren();
    renderToolbar();
    renderControls();
    if (workspaceId) void refreshRunState();
  }

  panel.addEventListener('focusout', () => {
    window.setTimeout(() => {
      if (panel.hidden || document.activeElement?.matches('input,textarea,select')) return;
      const displayed = selectRunForDisplay(state.viewMode, state.viewRun, state.liveRun);
      if (displayed && state.flow?.flowId === displayed.flow?.flowId) renderRun(displayed);
    }, 0);
  });

  api.onReplayState?.(onReplayState);
  api.onReplayError?.(onReplayError);
  $('#flow-panel').addEventListener('close', () => {
    if (state.liveRun && ['running', 'paused'].includes(state.liveRun.status)) renderToolbar();
  });
  window.stonemarkReplay = { setFlow, syncFlow, show: showPanel, refresh: refreshRunState, preview };
  void refreshRunState();
})();
