(() => {
  const api = window.stonemarkDesktop;
  const $ = (selector) => document.querySelector(selector);
  const dialog = $('#handoff-panel');
  const state = {
    workspaceId: null,
    contextKind: null,
    batchId: null,
    batch: null,
    batchDetails: null,
    host: 'codex',
    view: 'instruction',
    generation: 0,
    focusReturn: null,
    loading: false,
    exportingPlugin: false,
    pluginExportSequence: 0,
    configurationReady: false,
  };

  const hosts = {
    codex: 'Codex',
    'claude-code': 'Claude Code',
    dsh: 'DSH',
    antigravity: 'Antigravity',
  };

  function currentWorkspace() {
    const context = window.stonemarkFlowContext?.();
    return context?.workspaceId || null;
  }

  function copyShortcutLabel() {
    return window.stonemarkDesktop?.platform === 'darwin' ? '⌘C' : 'Ctrl+C';
  }

  function message(text, error = false) {
    const node = $('#handoff-message');
    node.textContent = text || '';
    node.className = error ? 'handoff-error' : '';
  }

  function setView(view, { loadInstruction = true } = {}) {
    if (view !== 'configuration') cancelDshPluginExport();
    state.view = view;
    $('#handoff-instruction-view').hidden = view !== 'instruction';
    $('#handoff-configuration-view').hidden = view !== 'configuration';
    $('#handoff-diagnose-view').hidden = view !== 'diagnose';
    $('#handoff-ai-view').hidden = view !== 'ai';
    for (const [id, selected] of [
      ['handoff-tab-instruction', view === 'instruction'],
      ['handoff-tab-configuration', view === 'configuration'],
      ['handoff-tab-diagnose', view === 'diagnose'],
      ['handoff-tab-ai', view === 'ai'],
    ]) {
      $(`#${id}`).setAttribute('aria-pressed', String(selected));
    }
    $('#handoff-host').disabled = view !== 'configuration';
    if (view === 'ai') void window.stonemarkAIHost?.open({ workspaceId: state.workspaceId, batchId: state.batchId });
    else window.stonemarkAIHost?.close();
    if (view === 'configuration') void loadSetup();
    if (loadInstruction && view === 'instruction' && state.batchId && (!state.batch || !state.batchDetails) && dialog.open) void loadBatch(state.batchId, state.generation);
    if (view === 'diagnose') void loadDiagnosis();
  }

  async function prepareOpen(batchId = null) {
    const context = window.stonemarkFlowContext?.();
    if (context?.kind !== 'workspace' || !context.workspaceId) {
      message('请先打开已登记工作区，再使用 AI 接入。', true);
      return false;
    }
    if ($('#project-panel').open || $('#restart-preview-dialog').open) {
      message('请先关闭其他对话框，再打开 AI 接入。', true);
      return false;
    }
    if (window.stonemarkFlow?.isOpen() && !(await window.stonemarkFlow.closeForOtherDialog())) return false;
    if (window.stonemarkFeedback?.isOpen() && !(await window.stonemarkFeedback.closeForOtherDialog())) return false;
    if (window.stonemarkReview?.isOpen() && !(await window.stonemarkReview.closeForOtherDialog())) return false;
    if (window.stonemarkVerification?.isOpen() && !(await window.stonemarkVerification.closeForOtherDialog())) return false;
    if (dialog.open) await close();

    state.workspaceId = context.workspaceId;
    state.contextKind = context.kind;
    state.batchId = batchId;
    state.batch = null;
    state.batchDetails = null;
    state.generation += 1;
    state.focusReturn = document.activeElement;
    state.view = batchId ? 'instruction' : 'configuration';
    $('#handoff-title').textContent = batchId ? `批次 ${batchId} · AI 接入` : 'AI 接入';
    $('#handoff-context').textContent = `工作区 ${context.workspaceId} · 批次 ${batchId || '未选择'}`;
    $('#handoff-batch-meta').replaceChildren();
    $('#handoff-batch-meta').hidden = true;
    $('#handoff-host').disabled = true;
    $('#handoff-host').value = 'codex';
    $('#handoff-instruction').value = '';
    $('#handoff-instruction').placeholder = batchId ? '正在读取此批次的原对话交接指令…' : '请从问题与反馈批次打开具体批次，再生成原对话指令。';
    $('#handoff-configuration').value = '';
    $('#handoff-configuration').placeholder = '选择 MCP 配置页后生成。';
    $('#handoff-server-details').textContent = '';
    $('#handoff-export-dsh-plugin').hidden = true;
    $('#handoff-export-dsh-plugin').disabled = false;
    $('#handoff-dsh-plugin-result').textContent = '';
    state.configurationReady = false;
    $('#handoff-config-retry').hidden = true;
    $('#handoff-config-help').textContent = '';
    $('#handoff-diagnosis').replaceChildren();
    $('#handoff-copy-instruction').disabled = true;
    $('#handoff-batch-retry').hidden = !batchId;
    $('#handoff-copy-configuration').disabled = true;
    message('');

    try {
      await window.stonemarkReviewCanvas?.suspend();
      if (state.workspaceId !== currentWorkspace()) {
        await window.stonemarkReviewCanvas?.restore();
        invalidate();
        return false;
      }
      dialog.showModal();
      setView(state.view, { loadInstruction: !batchId });
      if (batchId) await loadBatch(batchId, state.generation);
      $('#handoff-close').focus();
      return true;
    } catch (error) {
      invalidate();
      await window.stonemarkReviewCanvas?.restore();
      message(`无法打开 AI 接入：${error.message}`, true);
      return false;
    }
  }

  function invalidate() {
    state.generation += 1;
    state.loading = false;
    cancelDshPluginExport();
  }

  function cancelDshPluginExport() {
    state.pluginExportSequence += 1;
    const button = $('#handoff-export-dsh-plugin');
    if (button) {
      button.hidden = true;
      button.disabled = true;
    }
    const result = $('#handoff-dsh-plugin-result');
    if (result) result.textContent = '';
  }

  function syncDshPluginButton() {
    const button = $('#handoff-export-dsh-plugin');
    if (!button) return;
    button.hidden = !dialog.open || state.view !== 'configuration' || state.host !== 'dsh';
    button.disabled = button.hidden || state.exportingPlugin || !state.configurationReady;
  }

  async function loadBatch(batchId, generation) {
    state.batchDetails = null;
    try {
      const result = await api.handoffBatch(batchId);
      if (!owns(generation, result.workspaceId, batchId)) return;
      state.batch = result;
      state.host = result.host;
      $('#handoff-host').value = result.host;
      $('#handoff-title').textContent = `批次 ${result.batchId} · AI 接入`;
      $('#handoff-context').textContent = `工作区 ${result.workspaceId} · 来源目录 ${result.directory} · 批次 ${result.batchId} · 宿主 ${hosts[result.host] || result.host}`;
      $('#handoff-instruction').value = result.instruction;
      $('#handoff-instruction').placeholder = '';
      $('#handoff-batch-retry').hidden = true;
      $('#handoff-copy-instruction').disabled = !result.instruction;
      message('已载入此批次的原对话交接指令。');
      try {
        const details = await api.getFeedbackBatch(batchId);
        if (!owns(generation, result.workspaceId, batchId)) return;
        if (details.workspaceId && details.workspaceId !== result.workspaceId) return;
        state.batchDetails = details;
        renderBatchSummary(details);
      } catch (error) {
        if (owns(generation, result.workspaceId, batchId)) {
          const root = $('#handoff-batch-meta');
          const text = document.createElement('p');
          text.textContent = `指令已载入。批次版本摘要暂不可用：${error.message}`;
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.textContent = '重试读取批次摘要';
          retry.addEventListener('click', () => void loadBatch(batchId, state.generation));
          root.replaceChildren(text, retry);
          root.hidden = false;
          message(`批次摘要读取失败：${error.message}`, true);
        }
      }
    } catch (error) {
      if (owns(generation, state.workspaceId, batchId)) {
        $('#handoff-instruction').placeholder = '原对话指令暂不可用，可重试读取。';
        $('#handoff-batch-retry').hidden = false;
        $('#handoff-copy-instruction').disabled = true;
        message(`批次交接指令读取失败：${error.message}`, true);
      }
    }
  }

  function renderBatchSummary(batch) {
    const root = $('#handoff-batch-meta');
    root.replaceChildren();
    if (!batch) { root.hidden = true; return; }
    root.hidden = false;
    const items = batch.items || [];
    const attempt = batch.attempt;
    const summary = document.createElement('p');
    summary.textContent = `已选问题 ${items.length} 条${attempt ? ` · 处理尝试 ${attempt.attemptId} · ${attempt.status === 'active' ? '进行中' : '已结束'} · 实际起始修订 ${attempt.baseRevisionId || '未知'}` : ' · 尚无处理尝试'}`;
    root.append(summary);
    for (const issue of items) {
      const line = document.createElement('p');
      line.textContent = `${issue.draft?.fields?.expected || issue.reviewId} · 原修订 ${issue.draft?.evidence?.revisionId || '未知'} · 目标修订 ${issue.targetRevisionId || '未知'} · 起始修订 ${issue.baseRevisionId || '未记录'}`;
      root.append(line);
    }
  }

  function owns(generation, workspaceId, batchId = state.batchId) {
    return dialog.open && handoffRequestMatches(
      { generation, workspaceId, batchId },
      { generation: state.generation, workspaceId: currentWorkspace(), batchId: state.batchId },
    ) && workspaceId === state.workspaceId;
  }

  function handoffRequestMatches(request, current) {
    return request.generation === current.generation
      && request.workspaceId === current.workspaceId
      && request.batchId === current.batchId
      && (request.host === undefined || request.host === current.host);
  }

  function copyConfirmed(result) {
    return result?.copied === true;
  }

  async function exportDshPlugin() {
    const workspaceId = state.workspaceId;
    const generation = state.generation;
    if (state.host !== 'dsh' || !state.configurationReady || state.exportingPlugin || !owns(generation, workspaceId, state.batchId)) return;
    const sequence = ++state.pluginExportSequence;
    state.exportingPlugin = true;
    $('#handoff-export-dsh-plugin').disabled = true;
    $('#handoff-dsh-plugin-result').textContent = '请选择保存位置…';
    try {
      const result = await api.exportDshPlugin(workspaceId);
      if (sequence !== state.pluginExportSequence || !owns(generation, workspaceId, state.batchId)) return;
      if (result?.cancelled) {
        $('#handoff-dsh-plugin-result').textContent = '已取消导出。';
        return;
      }
      if (result?.workspaceId !== workspaceId || result?.packageName !== 'stonemark-dsh-connector' || typeof result?.directory !== 'string') {
        throw new Error('DSH 插件导出结果与当前工作区不匹配');
      }
      $('#handoff-dsh-plugin-result').textContent = `已导出 ${result.packageName} ${result.version}。插件目录：\n${result.directory}\n在 DSH 侧栏选择「插件 → 添加插件」，粘贴此目录。一个 DSH profile 请只启用一种石标连接方式。`;
      message('DSH 本地插件已导出。');
    } catch (error) {
      if (sequence === state.pluginExportSequence && owns(generation, workspaceId, state.batchId)) {
        $('#handoff-dsh-plugin-result').textContent = '';
        message(`DSH 插件导出失败：${error.message}`, true);
      }
    } finally {
      state.exportingPlugin = false;
      syncDshPluginButton();
    }
  }

  async function loadSetup() {
    const generation = ++state.generation;
    const workspaceId = state.workspaceId;
    const host = $('#handoff-host').value;
    state.host = host;
    state.loading = true;
    state.configurationReady = false;
    syncDshPluginButton();
    $('#handoff-dsh-plugin-result').textContent = '';
    $('#handoff-copy-configuration').disabled = true;
    $('#handoff-configuration').value = '';
    $('#handoff-configuration').placeholder = `正在读取 ${hosts[host]} 配置…`;
    try {
      const result = await api.handoffSetup(host);
      if (!owns(generation, result.workspaceId, state.batchId)
        || !handoffRequestMatches({ generation, workspaceId, batchId: state.batchId, host }, { generation: state.generation, workspaceId: state.workspaceId, batchId: state.batchId, host: state.host })) return;
      $('#handoff-configuration').value = result.configuration;
      $('#handoff-configuration').placeholder = '';
      $('#handoff-server-details').textContent = JSON.stringify({ command: result.server?.command, args: result.server?.args, env: result.server?.env }, null, 2);
      $('#handoff-config-retry').hidden = true;
      $('#handoff-context').textContent = `工作区 ${result.workspaceId} · 来源目录 ${result.directory}${state.batchId ? ` · 批次 ${state.batchId}` : ''} · 宿主 ${hosts[result.host] || result.host}`;
      $('#handoff-config-help').textContent = `将 ${result.configurationFormat.toUpperCase()} 内容粘贴到 ${hosts[host] || host} 的本地 stdio MCP 设置。配置绑定此工作区来源目录。其中命令、参数和环境路径由石标按当前安装位置生成。`;
      $('#handoff-copy-configuration').disabled = !result.configuration;
      state.configurationReady = Boolean(result.configuration);
      syncDshPluginButton();
      message('MCP 配置已生成。');
    } catch (error) {
      if (owns(generation, workspaceId, state.batchId) && host === state.host) {
        state.configurationReady = false;
        syncDshPluginButton();
        $('#handoff-configuration').placeholder = '配置读取失败。请重试生成配置。仍失败时可选择文本手动复制。';
        $('#handoff-config-retry').hidden = false;
        message(`MCP 配置读取失败：${error.message}`, true);
      }
    } finally {
      if (generation === state.generation) state.loading = false;
    }
  }

  async function loadDiagnosis() {
    const generation = ++state.generation;
    const workspaceId = state.workspaceId;
    const root = $('#handoff-diagnosis');
    root.replaceChildren(document.createTextNode('正在检查石标本机工作区服务与契约…'));
    try {
      const result = await api.diagnoseHandoff();
      if (!owns(generation, result.workspaceId, state.batchId)) return;
      const labels = { connected: '石标本机服务可用', error: '无法连接 石标本机服务', incompatible: '石标契约不兼容' };
      root.replaceChildren(
        document.createElement('h3'),
        document.createElement('p'),
        document.createElement('p'),
        document.createElement('ul'),
      );
      root.children[0].textContent = labels[result.status] || '诊断结果';
      root.children[1].textContent = result.message;
      root.children[2].textContent = `工作区 ${result.workspaceId} · 契约版本 ${result.contractVersion ?? '未知'}${result.serviceVersion ? ` · 服务版本 ${result.serviceVersion}` : ''}`;
      const list = root.children[3];
      for (const tool of result.tools || []) {
        const item = document.createElement('li');
        item.textContent = tool;
        list.append(item);
      }
      message(result.status === 'connected' ? '石标 本机工作区服务和 MCP 契约检查通过。' : '检查未通过，请重试诊断。当前编辑和选择已保留。', result.status !== 'connected');
    } catch (error) {
      if (owns(generation, workspaceId, state.batchId)) {
        root.replaceChildren(document.createTextNode(`连接诊断失败：${error.message}`));
        message(`连接诊断失败：${error.message}`, true);
      }
    }
  }

  async function copy(kind) {
    const workspaceId = state.workspaceId;
    const generation = state.generation;
    const batchId = state.batchId;
    const host = kind === 'instruction' ? state.batch?.host : $('#handoff-host').value;
    const textarea = kind === 'instruction' ? $('#handoff-instruction') : $('#handoff-configuration');
    const content = textarea.value;
    if (!content) {
      message(kind === 'instruction' ? '请先打开已创建的具体批次。' : '请先生成 MCP 配置。', true);
      return;
    }
    try {
      const result = await api.copyHandoff({ kind, ...(host ? { host } : {}), ...(batchId && kind === 'instruction' ? { batchId } : {}) });
      if (!owns(generation, workspaceId, batchId)) return;
      if (copyConfirmed(result)) {
        message(kind === 'instruction' ? '交接指令已复制。' : 'MCP 配置已复制。');
        return;
      }
      throw new Error('系统剪贴板未确认复制。');
    } catch (error) {
      if (owns(generation, workspaceId, batchId)) {
        textarea.focus();
        textarea.select();
        message(`复制失败：${error.message}。文本已选中，可按 ${copyShortcutLabel()} 手动复制。`, true);
      }
    }
  }

  async function close() {
    window.stonemarkAIHost?.close();
    if (!dialog.open) return true;
    invalidate();
    dialog.close();
    await window.stonemarkReviewCanvas?.restore();
    if (state.focusReturn?.isConnected) state.focusReturn.focus();
    state.focusReturn = null;
    return true;
  }

  $('#handoff-close').addEventListener('click', () => void close());
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); void close(); });
  $('#handoff-tab-instruction').addEventListener('click', () => setView('instruction'));
  $('#handoff-tab-configuration').addEventListener('click', () => setView('configuration'));
  $('#handoff-tab-diagnose').addEventListener('click', () => setView('diagnose'));
  $('#handoff-tab-ai').addEventListener('click', () => setView('ai'));
  $('#handoff-host').addEventListener('change', () => {
    cancelDshPluginExport();
    state.host = $('#handoff-host').value;
    if (state.view === 'configuration') void loadSetup();
  });
  $('#handoff-copy-instruction').addEventListener('click', () => void copy('instruction'));
  $('#handoff-copy-configuration').addEventListener('click', () => void copy('configuration'));
  $('#handoff-export-dsh-plugin').addEventListener('click', () => void exportDshPlugin());
  $('#handoff-copy-selection').addEventListener('click', () => { $('#handoff-instruction').focus(); $('#handoff-instruction').select(); message(`已选中指令文本，请按 ${copyShortcutLabel()} 复制。`); });
  $('#handoff-select-configuration').addEventListener('click', () => { $('#handoff-configuration').focus(); $('#handoff-configuration').select(); message(`已选中配置文本，请按 ${copyShortcutLabel()} 复制。`); });
  $('#handoff-diagnose-retry').addEventListener('click', () => void loadDiagnosis());
  $('#handoff-batch-retry').addEventListener('click', () => { if (state.batchId) void loadBatch(state.batchId, state.generation); });
  $('#handoff-config-retry').addEventListener('click', () => void loadSetup());

  async function open(options = {}) {
    const batchId = typeof options === 'string' ? options : options.batchId || null;
    return prepareOpen(batchId);
  }

  async function openAI(batchId = null) {
    const opened = await prepareOpen(batchId);
    if (opened) setView('ai');
    return opened;
  }

  function preview(previewState, kind) {
    const workspaceId = kind === 'workspace' ? previewState?.workspaceId || null : null;
    if (workspaceId === state.workspaceId) return;
    state.workspaceId = workspaceId;
    state.contextKind = kind;
    window.stonemarkAIHost?.close();
    invalidate();
    if (dialog.open) void close();
  }

  window.stonemarkHandoff = { open, openBatch: (batchId) => open({ batchId }), openAI, close, isOpen: () => dialog.open, preview };
})();
