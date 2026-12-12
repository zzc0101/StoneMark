(() => {
  const query = (selector) => document.querySelector(selector);
  const dialog = query('#settings-panel');
  const state = query('#settings-status');
  let generation = 0;
  let workspaceId = null;
  let version = null;
  let busy = false;
  let opening = false;
  let canvasOwner = null;
  let focusReturn = null;

  function currentWorkspace() {
    return window.stonemarkFlowContext?.()?.workspaceId || null;
  }

  function say(message, isError = false) {
    state.textContent = message;
    state.classList.toggle('bad', isError);
  }

  function stillCurrent(token, id) {
    return token === generation && id === workspaceId && id === currentWorkspace() && dialog.open;
  }

  async function closeOtherPanels() {
    const panels = [window.stonemarkDelivery, window.stonemarkFeedback, window.stonemarkFlow,
      window.stonemarkReview, window.stonemarkVerification, window.stonemarkHandoff];
    for (const panel of panels) {
      if (!panel?.isOpen?.()) continue;
      const closePanel = panel.closeForOtherDialog || panel.close;
      if (!closePanel) return false;
      if ((await closePanel.call(panel)) === false) return false;
    }
    return true;
  }

  async function suspendCanvas() {
    const owner = Symbol('settings-panel');
    canvasOwner = owner;
    try {
      await window.stonemarkReviewCanvas?.suspend(owner);
      return owner;
    } catch (error) {
      await restoreCanvas(owner);
      throw error;
    }
  }

  async function restoreCanvas(owner) {
    if (!owner) return;
    if (canvasOwner === owner) canvasOwner = null;
    await window.stonemarkReviewCanvas?.restore(owner);
  }

  async function open() {
    if (dialog.open || opening) return;
    opening = true;
    focusReturn = document.activeElement;
    const token = ++generation;
    const id = currentWorkspace();
    try {
      if (!(await closeOtherPanels()) || token !== generation) return;
      const owner = await suspendCanvas();
      if (token !== generation || id !== currentWorkspace()) {
        await restoreCanvas(owner);
        return;
      }
      try {
        dialog.showModal();
      } catch (error) {
        await restoreCanvas(owner);
        throw error;
      }
      dialog.dataset.workspaceId = id || '';
      opening = false;
      query('#settings-close').focus();
      await load();
    } catch (error) {
      if (token === generation) say(`无法打开设置：${error.message || error}`, true);
    } finally {
      if (token === generation) opening = false;
    }
  }

  async function close() {
    const closeGeneration = ++generation;
    const returnFocus = focusReturn;
    focusReturn = null;
    busy = false;
    opening = false;
    lockForm(false);
    if (dialog.open) dialog.close();
    const owner = canvasOwner;
    await restoreCanvas(owner);
    if (closeGeneration === generation && !dialog.open) {
      if (returnFocus?.isConnected && !returnFocus.hidden) returnFocus.focus();
      else query(currentWorkspace() ? '#settings-open' : '#settings-home-open')?.focus();
    }
    return true;
  }

  function workspaceChanged(nextWorkspaceId, force = false) {
    if (!dialog.open && !opening) return;
    if (force || nextWorkspaceId !== workspaceId) {
      generation++;
      busy = false;
      opening = false;
      lockForm(false);
      say('工作区已切换，旧工作区设置已关闭。', true);
      void close();
    }
  }

  async function readService(token) {
    try {
      const result = await window.stonemarkDesktop.getServiceStatus();
      if (token !== generation || !dialog.open) return;
      query('#settings-service').textContent = `服务：${result.ready ? '已就绪' : '未就绪'} · ${result.serviceVersion} · ${result.platform} · PID ${result.pid}`;
    } catch (error) {
      if (token === generation && dialog.open) query('#settings-service').textContent = `服务状态读取失败：${error.message || error}`;
    }
  }

  function renderDiagnostics(result) {
    query('#settings-storage').textContent = `数据目录：${result.dataDirectory}\n数据库 ${result.databaseBytes} 字节 · WAL ${result.walBytes} 字节 · 暂存 ${result.stagingBytes} 字节 · 总计 ${result.totalBytes} 字节 · 可用空间 ${result.freeBytes ?? '未知'} 字节`;
    const list = query('#settings-diagnostics');
    list.replaceChildren();
    for (const item of result.diagnostics || []) {
      const row = document.createElement('p');
      row.textContent = `${item.code} · ${item.stage} · ${item.path || '无路径'}：${item.message}`;
      list.append(row);
    }
  }

  async function readWorkspace(token, id) {
    if (!id) return;
    try {
      const result = await window.stonemarkDesktop.getWorkspaceSettings();
      if (!stillCurrent(token, id)) return;
      if (result.workspaceId !== id) throw new Error('返回的工作区与当前设置不一致。');
      version = result.version;
      await renderSettings(result.settings || {});
      if (!stillCurrent(token, id)) return;
      say(`设置已读取（版本 ${version ?? '初始'}）。`);
    } catch (error) {
      if (stillCurrent(token, id)) say(`工作区设置读取失败：${error.message || error}`, true);
    }
  }

  function addOption(select, label, value, selected = false) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    option.selected = selected;
    select.append(option);
  }

  async function renderSettings(settings) {
    const context = window.stonemarkFlowContext?.();
    const revisionId = context?.revisionId;
    const entry = query('#settings-entry');
    const scenario = query('#settings-scenario');
    const storedEntry = settings.defaultEntryPageId || '';
    const storedScenario = settings.defaultScenarioId;
    entry.replaceChildren();
    addOption(entry, '继承项目或场景默认入口', '__inherit__');
    scenario.replaceChildren();
    addOption(scenario, '继承项目默认', '__inherit__');
    addOption(scenario, '明确无场景', '__none__');

    const token = generation;
    const id = workspaceId;
    let info = null;
    try {
      if (revisionId) info = await window.stonemarkDesktop.revisionInfo(id, revisionId);
    } catch (error) {
      if (stillCurrent(token, id)) say(`读取修订默认值失败：${error.message || error}`, true);
    }
    if (!stillCurrent(token, id)) return;
    const pages = info?.index?.pages || info?.pages || (info?.project?.modules || []).flatMap((module) => module.pages || []);
    for (const page of pages) {
      const label = `${page.name || page.path || page.id} · ${page.id}`;
      addOption(entry, label, page.id, page.id === storedEntry);
    }
    if (storedEntry && !pages.some((page) => page.id === storedEntry)) {
      addOption(entry, `历史默认入口已失效：${storedEntry}`, storedEntry, true);
      query('#settings-entry-diagnostic').textContent = `保存的入口 ${storedEntry} 不在当前修订中，已保留原值。`;
    } else query('#settings-entry-diagnostic').textContent = '';
    for (const item of info?.project?.scenarios || []) {
      addOption(scenario, `${item.name} · ${item.id}`, item.id, item.id === storedScenario);
    }
    if (storedScenario && !info?.project?.scenarios?.some((item) => item.id === storedScenario)) {
      addOption(scenario, `历史默认场景已失效：${storedScenario}`, storedScenario, true);
      query('#settings-scenario-diagnostic').textContent = `保存的场景 ${storedScenario} 不在当前修订中，已保留原值。`;
    } else query('#settings-scenario-diagnostic').textContent = '';
    entry.value = storedEntry || '__inherit__';
    scenario.value = storedScenario === null ? '__none__' : storedScenario || '__inherit__';

    const viewport = settings.viewport || { mode: 'responsive', zoom: 'fit' };
    query('#settings-viewport').value = viewport.mode || 'responsive';
    query('#settings-width').value = viewport.width ?? '';
    query('#settings-height').value = viewport.height ?? '';
    query('#settings-zoom').value = String(viewport.zoom ?? 'fit');
    query('#settings-origins').value = (settings.network?.allowedOrigins || []).join('\n');
  }

  async function readDiagnostics(token, id) {
    if (!id) return;
    try {
      const result = await window.stonemarkDesktop.getWorkspaceDiagnostics();
      if (stillCurrent(token, id) && result.workspaceId === id) renderDiagnostics(result);
      else if (stillCurrent(token, id)) query('#settings-storage').textContent = '诊断返回了其他工作区的数据，已忽略。';
    } catch (error) {
      if (stillCurrent(token, id)) query('#settings-storage').textContent = `工作区诊断读取失败：${error.message || error}。可重试。`;
    }
  }

  async function load() {
    const id = currentWorkspace();
    const token = ++generation;
    workspaceId = id;
    busy = true;
    lockForm(true);
    query('#settings-form').hidden = !id;
    query('#settings-home-help').hidden = Boolean(id);
    say(id ? '正在读取工作区设置与诊断…' : '首页仅显示桌面服务状态。');
    try { await Promise.all([readService(token), readWorkspace(token, id), readDiagnostics(token, id)]); }
    finally {
      if (token === generation) { busy = false; lockForm(false); }
    }
  }

  async function retryConnection() {
    if (busy || !dialog.open) return;
    const id = currentWorkspace();
    const token = ++generation;
    workspaceId = id;
    busy = true;
    lockForm(true);
    say('正在重新连接工作区服务…');
    try {
      const result = await window.stonemarkDesktop.retry();
      if (!stillCurrent(token, id)) return;
      if (id && result.workspaceId !== id) throw new Error('重连返回了其他工作区，当前画布未更改。');
      await load();
    } catch (error) {
      if (stillCurrent(token, id)) say(`工作区服务重连失败：${error.message || error}。可重试。`, true);
    } finally {
      if (stillCurrent(token, id) && token === generation) {
        busy = false;
        lockForm(false);
      }
    }
  }

  function lockForm(locked) {
    for (const selector of ['#settings-entry', '#settings-scenario', '#settings-viewport', '#settings-width', '#settings-height', '#settings-zoom', '#settings-origins', '#settings-save', '#settings-reload', '#settings-retry', '#settings-ai-open', '#settings-backup-open']) query(selector).disabled = locked;
  }

  function buildSettings() {
    const mode = query('#settings-viewport').value;
    const width = Number(query('#settings-width').value);
    const height = Number(query('#settings-height').value);
    if (mode === 'custom' && (!Number.isInteger(width) || width < 240 || width > 2560 || !Number.isInteger(height) || height < 240 || height > 2560)) {
      throw new Error('自定义视口宽高必须是 240 至 2560 之间的整数。');
    }
    const zoomValue = query('#settings-zoom').value;
    const zoom = zoomValue === 'fit' ? 'fit' : Number(zoomValue);
    if (zoom !== 'fit' && ![25, 50, 75, 100].includes(zoom)) throw new Error('缩放比例无效。');
    const entryValue = query('#settings-entry').value;
    const scenarioValue = query('#settings-scenario').value;
    return {
      defaultEntryPageId: entryValue === '__inherit__' ? undefined : entryValue,
      defaultScenarioId: scenarioValue === '__inherit__' ? undefined : scenarioValue === '__none__' ? null : scenarioValue,
      viewport: { mode, zoom, ...(mode === 'custom' ? { width, height } : {}) },
      network: { allowedOrigins: query('#settings-origins').value.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean) },
    };
  }

  async function save() {
    if (busy || !workspaceId) return;
    if (workspaceId !== currentWorkspace() || workspaceId !== dialog.dataset.workspaceId) {
      say('工作区已切换，正在关闭旧工作区设置。', true);
      await close();
      return;
    }
    let settings;
    try { settings = buildSettings(); }
    catch (error) { say(error.message, true); return; }
    const token = generation;
    const id = workspaceId;
    if (id !== currentWorkspace() || id !== dialog.dataset.workspaceId) {
      say('工作区已切换，设置已失效。请关闭并重新打开设置。', true);
      return;
    }
    busy = true;
    lockForm(true);
    try {
      const result = await window.stonemarkDesktop.saveWorkspaceSettings({ settings, expectedVersion: version }, id);
      if (!stillCurrent(token, id)) return;
      if (result.workspaceId !== id) throw new Error('保存回包所属工作区不匹配，输入已保留。');
      version = result.version;
      await renderSettings(result.settings || settings);
      if (!stillCurrent(token, id)) return;
      say(`设置已保存（版本 ${version ?? '初始'}）。新会话将使用这些默认值。`);
    } catch (error) {
      if (stillCurrent(token, id)) say(`保存失败，输入已保留：${error.message || error}`, true);
    } finally {
      if (stillCurrent(token, id)) { busy = false; lockForm(false); }
    }
  }

  query('#settings-open').addEventListener('click', () => void open());
  query('#settings-home-open').addEventListener('click', () => void open());
  query('#settings-close').addEventListener('click', () => void close());
  query('#settings-reload').addEventListener('click', () => void load());
  query('#settings-retry').addEventListener('click', () => void retryConnection());
  query('#settings-save').addEventListener('click', () => void save());
  query('#settings-ai-open').addEventListener('click', async () => {
    await close();
    if (window.stonemarkHandoff?.open) await window.stonemarkHandoff.open();
    else say('当前版本未提供 AI 接入面板。', true);
  });
  query('#settings-backup-open').addEventListener('click', async () => {
    await close();
    if (window.stonemarkDelivery?.open) await window.stonemarkDelivery.open('review');
    else say('当前版本未提供备份与恢复面板。', true);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    void close();
  });
  if (typeof window.stonemarkDesktop.onPreviewState === 'function') window.stonemarkDesktop.onPreviewState(() => {
    if (dialog.open && dialog.dataset.workspaceId !== (currentWorkspace() || '')) void close();
  });

  window.stonemarkSettings = { open, close, closeForOtherDialog: close, isOpen: () => dialog.open || opening, reload: load, workspaceChanged };
})();
