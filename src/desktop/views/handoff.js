import { h, button, card, empty, status, timeline, toast } from '../ui/components.js';
import { navigate } from '../ui/router.js';

const hostNames = { dsh: 'DSH', 'claude-code': 'Claude Code', codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' };
const stateNames = {
  queued: ['待领取', 'draft'], pending: ['待领取', 'draft'], starting: ['启动中', 'ai'], running: ['处理中', 'ai'],
  stopping: ['停止中', 'ai'], waitingApproval: ['等待授权', 'review'], 'waiting-approval': ['等待授权', 'review'],
  readyForReview: ['待验收', 'review'], review: ['待验收', 'review'], done: ['已完成', 'done'], finished: ['已完成', 'done'],
  interrupted: ['已中断', 'draft'], unknown: ['等待确认', 'review'], failed: ['启动失败', 'draft'], stopped: ['已停止', 'draft'],
};
const runStatusLabels = {
  starting: '正在启动 AI 宿主',
  running: 'AI 宿主运行中',
  waitingApproval: '等待权限确认',
  stopping: '正在停止宿主任务',
  succeeded: '宿主进程已结束',
  failed: '宿主启动或运行失败',
  stopped: '宿主任务已停止',
  unknown: '宿主状态未知（等待确认）',
};
const labelState = (value) => stateNames[value] || ['待处理', 'draft'];
const apiMethod = (names) => names.find((name) => typeof window.stonemarkDesktop?.[name] === 'function');
const cleanIpcError = (error) => String(error?.message ?? error ?? '')
  .replace(/^(?:Error:\s*)?Error invoking remote method '[^']+':\s*Error:\s*/u, '')
  .trim();

function currentWorkspace() { return window.stonemarkFlowContext?.()?.workspaceId || window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null; }

function batchState(batch, batchRuns = []) {
  const items = batch?.items || [];
  if (batch?.state) return batch.state;
  const activeRun = batchRuns.find((run) => ['starting', 'running', 'waitingApproval', 'stopping'].includes(run?.status));
  if (activeRun) {
    if (activeRun.status === 'waitingApproval' || activeRun.approval) return 'waiting-approval';
    if (activeRun.status === 'starting') return 'starting';
    if (activeRun.status === 'stopping') return 'stopping';
    return 'running';
  }
  if (batch?.attempt?.status === 'active') return batch.attempt?.approval ? 'waiting-approval' : 'running';
  if (items.some((item) => ['processing', 'running', 'inProgress'].includes(item.status))) return 'running';
  if (items.some((item) => ['readyForReview', 'review', 'waitingApproval'].includes(item.status))) return 'review';
  if (batch?.completedAt || (items.length && items.every((item) => ['passed', 'done'].includes(item.status)))) return 'done';
  if (batch?.interrupted || items.some((item) => ['blocked', 'interrupted', 'continuable'].includes(item.status))) return 'interrupted';
  // 左侧批次列表摘要（listFeedbackBatches 不包含 items / attempt 对象）
  if (!items.length && typeof batch?.count === 'number') {
    if (batch.attemptId) return 'running';
    if (Number(batch.readyForReviewCount) > 0) return 'review';
    if (batch.count > 0 && Number(batch.remaining) === 0) return 'done';
  }
  const latestRun = batchRuns[0];
  if (latestRun?.status === 'failed') return 'failed';
  if (latestRun?.status === 'stopped') return 'stopped';
  if (latestRun?.status === 'unknown') return 'unknown';
  return 'queued';
}

export async function mountHandoff(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-handoff-page' });
  const content = h('section', { class: 'c-handoff-content' });
  const head = h('header', { class: 'c-page-head' }, [
    h('div', { class: 'c-kicker', text: 'HANDOFF / 交接' }),
    h('h1', { text: '把问题交给 AI 处理' }),
    h('p', { class: 'c-lead', text: '每条问题都有清楚的进度。权限需要确认时会停在这里，改完后回到问题看板验收。' }),
  ]);
  page.append(head, content); root.replaceChildren(page);
  let batches = []; let selected = null; let details = null; let batchInstruction = ''; let runs = []; let hostDiscovery = null; let host = 'codex'; let busy = false;
  let refreshSerial = 0;
  let pollTimer = null;
  const setMessage = (text, error = false) => { message.textContent = text; message.className = `c-handoff-message${error ? ' c-error' : ''}`; };
  const message = h('p', { class: 'c-handoff-message', role: 'status' });
  const workspaceId = currentWorkspace();

  async function fetchBatchesList() {
    if (!workspaceId || !window.stonemarkDesktop?.listFeedbackBatches) return [];
    let offset = 0; const all = [];
    do {
      const result = await window.stonemarkDesktop.listFeedbackBatches(offset);
      all.push(...(result?.items || []));
      offset = result?.nextOffset;
    } while (offset != null);
    return all;
  }

  async function load() {
    if (!workspaceId || !window.stonemarkDesktop?.listFeedbackBatches) { render(); return; }
    try {
      batches = await fetchBatchesList();
      if (!ctx.isCurrent?.()) return;
      if (params?.batchId) selected = batches.find((item) => item.batchId === params.batchId) || null;
      selected = selected || batches[0] || null;
      if (selected) await selectBatch(selected.batchId);
      else render();
    } catch { setMessage('交接记录暂时无法读取，请确认项目服务可用后重试。', true); render(); }
  }

  async function selectBatch(batchId, { silent = false } = {}) {
    const serial = ++refreshSerial;
    selected = batches.find((item) => item.batchId === batchId) || { batchId };
    if (!silent) { batchInstruction = ''; hostDiscovery = null; }
    try {
      const nextDetails = await window.stonemarkDesktop.getFeedbackBatch(batchId);
      if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
      details = nextDetails;
    } catch {
      if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
      details = selected;
      if (!silent) setMessage('批次详情读取失败，可以稍后重试。', true);
    }
    host = details?.host || selected?.host || host;
    if (!silent && window.stonemarkDesktop?.handoffBatch) {
      try {
        const info = await window.stonemarkDesktop.handoffBatch(batchId);
        if (serial === refreshSerial && ctx.isCurrent?.()) batchInstruction = info?.instruction || '';
      } catch { if (serial === refreshSerial) batchInstruction = ''; }
    }
    if (!silent && window.stonemarkDesktop?.getAIHostConfiguration) {
      try {
        const cfg = await window.stonemarkDesktop.getAIHostConfiguration(host);
        if (serial === refreshSerial && ctx.isCurrent?.()) hostDiscovery = cfg?.discovery || null;
      } catch { if (serial === refreshSerial) hostDiscovery = null; }
    }
    const list = apiMethod(['listAIHostRuns']);
    if (list) {
      try {
        const result = await window.stonemarkDesktop[list]({ batchId, offset: 0 });
        if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
        const rawRuns = result?.items || [];
        const hydrated = await Promise.all(rawRuns.map(async (item) => {
          if (['starting', 'running', 'waitingApproval', 'stopping', 'unknown'].includes(item.status) && window.stonemarkDesktop?.getAIHostRun) {
            try {
              const live = await window.stonemarkDesktop.getAIHostRun(item.runId);
              if (live?.run) return { ...live.run, owned: live.owned, approval: live.approval ?? null };
            } catch { /* 保留列表项 */ }
          }
          return item;
        }));
        if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
        runs = hydrated;
      } catch { if (serial === refreshSerial && !silent) runs = []; }
    }
    if (serial === refreshSerial && ctx.isCurrent?.()) render();
  }

  function itemStatus(item) {
    const raw = item?.status || item?.report?.result || (item?.result === 'fixed' ? 'readyForReview' : 'queued');
    if (raw === 'unclaimed') return ['待领取', 'draft'];
    if (raw === 'fixed' || raw === 'noChange') return ['待验收', 'review'];
    if (raw === 'blocked') return ['待继续', 'draft'];
    return labelState(raw);
  }
  function openAI() {
    if (!selected?.batchId) return;
    if (window.stonemarkHandoff?.openBatch) void window.stonemarkHandoff.openBatch(selected.batchId);
    else if (window.stonemarkHandoff?.open) void window.stonemarkHandoff.open();
    else toast('当前版本暂未连接 AI 对话。');
  }
  async function startHost() {
    if (!selected?.batchId || busy) return;
    const fn = apiMethod(['startAIHostRun', 'startAIHost']); if (!fn) return openAI();
    busy = true; render();
    try {
      const requestId = globalThis.crypto?.randomUUID?.() || `handoff-${Date.now()}`;
      await window.stonemarkDesktop[fn]({ batchId: selected.batchId, requestId, previousRunId: null });
      setMessage('已发起 AI 宿主启动，正在连接并领取批次…');
      await selectBatch(selected.batchId, { silent: true });
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `AI 宿主未能启动：${detail}` : 'AI 宿主未能启动。请检查宿主配置后重试。', true);
    } finally {
      busy = false;
      if (ctx.isCurrent?.()) render();
    }
  }
  async function approval(run, decision) {
    const fn = apiMethod(['respondAIHostApproval', 'respondAIHost']); if (!fn || !run?.runId) return;
    try { await window.stonemarkDesktop[fn]({ runId: run.runId, approvalId: run.approval?.approvalId || run.approvalId, decision }); await selectBatch(selected.batchId, { silent: true }); }
    catch (error) { const detail = cleanIpcError(error); setMessage(detail ? `权限决定未提交：${detail}` : '权限决定未提交，请重试。', true); }
  }
  async function continueBatch() {
    if (!selected?.batchId || busy) return;
    const fn = apiMethod(['resumeFeedbackBatch']); if (!fn) return;
    try { await window.stonemarkDesktop[fn](selected.batchId); setMessage('已准备继续剩余问题。'); await selectBatch(selected.batchId, { silent: true }); }
    catch (error) { const detail = cleanIpcError(error); setMessage(detail ? `剩余问题暂时无法继续：${detail}` : '剩余问题暂时无法继续，请稍后重试。', true); }
  }
  async function copyInstruction() {
    if (!selected?.batchId || !window.stonemarkDesktop?.copyHandoff) return;
    try { const result = await window.stonemarkDesktop.copyHandoff({ kind: 'instruction', batchId: selected.batchId, host }); if (result?.copied) toast('交接指令已复制，可直接粘贴到 AI 对话中。'); else throw new Error(); }
    catch { setMessage('复制失败，可从下方文本框手动选中复制。', true); }
  }

  function buildRunBanner(state, activeRun, latestRun) {
    const hostLabel = hostNames[host] || host || 'AI';
    if (activeRun) {
      return h('div', { class: 'c-handoff-run-banner c-run-active', role: 'status' }, [
        h('strong', { text: `${runStatusLabels[activeRun.status] || '宿主运行中'}（${hostLabel}）` }),
        h('p', { text: activeRun.message || '宿主已启动，等待通过 MCP 领取批次并汇报处理进度。' }),
      ]);
    }
    if (latestRun && ['failed', 'stopped', 'unknown'].includes(latestRun.status)) {
      return h('div', { class: 'c-handoff-run-banner c-run-error', role: 'alert' }, [
        h('strong', { text: `${runStatusLabels[latestRun.status] || '宿主任务异常'}（${hostLabel}）` }),
        h('p', { text: latestRun.message || '宿主未能完成本次批次处理。请检查「配置 AI 接入」中的可执行文件路径，或点击「复制交接指令」在当前 AI 对话中继续。' }),
      ]);
    }
    if (state === 'queued') {
      const cliNote = hostDiscovery?.available
        ? `已检测到本机 ${hostLabel} 命令：点击「启动 AI 宿主」可自动开始处理；也可以点击「复制交接指令」直接发给正在使用的 AI 对话。`
        : `${hostDiscovery?.message || `尚未检测到本机 ${hostLabel} CLI 命令。`}推荐直接点击「复制交接指令」发给当前 AI 对话处理，或先前往「配置 AI 接入」指定命令路径。`;
      return h('div', { class: 'c-handoff-run-banner', role: 'status' }, [
        h('strong', { text: '批次已创建，等待 AI 领取' }),
        h('p', { text: cliNote }),
      ]);
    }
    return null;
  }

  function render() {
    content.replaceChildren();
    const summary = details || selected;
    if (!workspaceId) { content.append(empty('请先打开一个已登记项目，再查看交接记录。', button('去工作台', { tone: 'primary', onClick: () => navigate('/workbench') })), message); return; }
    if (!batches.length) { content.append(empty('还没有交给 AI 的问题。请在工作台选择问题后再开始交接。', button('去工作台', { tone: 'primary', onClick: () => navigate('/workbench') })), message); return; }
    const list = h('aside', { class: 'c-handoff-list', 'aria-label': '交接记录' });
    batches.forEach((batch) => {
      const isSelected = selected?.batchId === batch.batchId;
      const [label, tone] = labelState(batchState(isSelected ? summary : batch, isSelected ? runs : []));
      const row = h('button', { class: `c-handoff-item${isSelected ? ' c-on' : ''}`, onClick: () => void selectBatch(batch.batchId) });
      const count = batch.count || batch.items?.length;
      row.append(h('strong', { text: `${hostNames[batch.host] || batch.host || 'AI'} · ${count || '若干'}条问题` }), h('span', { class: 'c-muted', text: batch.createdAt ? new Date(batch.createdAt).toLocaleString('zh-CN') : '最近一次交接' }), status(label, tone));
      list.append(row);
    });
    const main = h('main', { class: 'c-handoff-detail' });
    const activeRun = runs.find((run) => ['starting', 'running', 'waitingApproval', 'stopping'].includes(run.status));
    const latestRun = runs[0] || null;
    const state = batchState(summary, runs);
    const [stateText, stateTone] = labelState(state);
    const actions = h('div', { class: 'c-actions' });
    actions.append(button('复制交接指令', { tone: 'primary', onClick: copyInstruction }), button('配置 AI 接入', { onClick: () => navigate('/settings?tab=ai') }));
    if (!activeRun && !['running', 'processing', 'inProgress', 'done', 'finished'].includes(state)) actions.append(button(latestRun?.status === 'failed' ? '重新启动 AI 宿主' : '启动 AI 宿主', { onClick: startHost, disabled: busy }));
    if (activeRun?.owned && window.stonemarkDesktop?.stopAIHostRun) {
      actions.append(button('停止任务', { onClick: async () => {
        try { await window.stonemarkDesktop.stopAIHostRun(activeRun.runId); setMessage('已请求停止 AI 宿主任务。'); }
        catch (error) { const detail = cleanIpcError(error); setMessage(detail ? `停止任务失败：${detail}` : '停止任务失败，请重试。', true); }
      } }));
    }
    if (state === 'interrupted') actions.append(button('继续剩余问题', { onClick: continueBatch }));
    actions.append(button('刷新状态', { onClick: async () => { batches = await fetchBatchesList().catch(() => batches); await selectBatch(selected.batchId, { silent: true }); } }));
    const runBanner = buildRunBanner(state, activeRun, latestRun);
    main.append(card([
      h('div', { class: 'c-handoff-detail-head' }, [h('div', {}, [h('h2', { text: `${hostNames[summary?.host] || summary?.host || 'AI'} 交接` }), h('p', { class: 'c-muted', text: '本机交接会话' })]), h('span', { class: 'c-grow' }), status(stateText, stateTone)]),
      actions,
      runBanner,
      batchInstruction ? h('textarea', { class: 'c-input', rows: 4, readOnly: true, 'aria-label': '批次交接指令预览', style: { marginTop: '10px', fontFamily: 'var(--mono)', fontSize: '11px' }, value: batchInstruction }) : null,
    ], { class: 'c-handoff-card' }));
    const items = summary?.items || [];
    const rows = h('div', { class: 'c-handoff-items' });
    if (!items.length) rows.append(h('p', { class: 'c-muted', text: '本批次暂时没有可显示的问题。' }));
    items.forEach((item, index) => {
      const [label, tone] = itemStatus(item);
      const noteText = item.report?.note || (activeRun ? 'AI 宿主已启动，等待领取并处理' : '等待 AI 领取并回报');
      rows.append(h('article', { class: 'c-handoff-row' }, [h('span', { class: 'c-step-no', text: String(index + 1) }), h('div', { class: 'c-grow' }, [h('strong', { text: item.title || item.draft?.fields?.expected || '问题' }), h('p', { class: 'c-muted', text: noteText })]), status(label, tone)]));
    });
    main.append(card([h('div', { class: 'c-section-title' }, [h('h2', { text: '逐条进度' }), h('span', { class: 'c-muted', text: `${items.length} 条问题` })]), rows], { class: 'c-handoff-card' }));
    const waiting = runs.find((run) => ['waitingApproval', 'waiting-approval'].includes(run.status) && run.approval);
    if (waiting) {
      const approvalBox = h('div', { class: 'c-approval-box' }, [
        h('strong', { text: waiting.approval?.title || 'AI 需要你确认操作权限' }),
        h('p', { class: 'c-muted', text: waiting.approval?.detail || waiting.approval?.message || '确认后 AI 才会继续处理。' }),
        button('允许本次操作', { tone: 'primary', disabled: waiting.approval?.canAllow === false, onClick: () => void approval(waiting, 'allow') }),
        button('拒绝', { onClick: () => void approval(waiting, 'deny') }),
        button('取消', { onClick: () => void approval(waiting, 'cancel') }),
      ]);
      main.append(card(approvalBox, { class: 'c-handoff-card' }));
    }
    const stamp = (value) => { if (!value) return null; const date = new Date(value); if (Number.isNaN(date.getTime())) return null; const pad = (number) => String(number).padStart(2, '0'); return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };
    const events = [];
    const addEvent = (time, text) => { const formatted = stamp(time); if (formatted) events.push({ time: formatted, text }); };
    const batchCreated = summary?.createdAt || selected?.createdAt;
    addEvent(batchCreated, '待领取：问题已加入交接批次');
    const orderedRuns = [...runs].sort((a, b) => new Date(a.createdAt || a.startedAt || a.updatedAt || 0).getTime() - new Date(b.createdAt || b.startedAt || b.updatedAt || 0).getTime());
    for (const run of orderedRuns) {
      addEvent(run.createdAt || run.startedAt, `${hostNames[run.host] || 'AI'}：已发起宿主启动`);
      if (run.approval?.createdAt || run.approval?.requestedAt || run.approvalAt) {
        addEvent(run.approval?.createdAt || run.approval?.requestedAt || run.approvalAt, '授权：宿主权限已请求');
      }
      if (['failed', 'stopped', 'unknown'].includes(run.status)) {
        addEvent(run.updatedAt || run.completedAt || run.finishedAt, `${hostNames[run.host] || 'AI'}：${run.message || runStatusLabels[run.status]}`);
      } else if (['succeeded', 'readyForReview', 'done'].includes(run.status)) {
        addEvent(run.completedAt || run.finishedAt || run.updatedAt, `${hostNames[run.host] || 'AI'}：已回报处理结果`);
      }
    }
    if (['review', 'readyForReview', 'done', 'finished'].includes(state)) addEvent(summary?.completedAt || summary?.reviewedAt || summary?.updatedAt, '待验收：等待人工确认');
    if (events.length > 1) events.splice(1, events.length - 1, ...events.slice(1).filter((event, index, array) => index === 0 || event.time !== array[index - 1].time || event.text !== array[index - 1].text));
    main.append(card([h('h2', { text: '这次交接的记录' }), timeline(events)], { class: 'c-handoff-card' }));
    content.append(h('div', { class: 'c-handoff-layout' }, [list, main]), message);
  }

  const unsubscribe = window.stonemarkDesktop?.onAIHostState?.((state) => {
    const incoming = state?.run ? { ...state.run, owned: state.owned, approval: state.approval ?? null } : state;
    if (incoming?.batchId === selected?.batchId) {
      runs = [incoming, ...runs.filter((item) => item.runId !== incoming.runId)];
      if (ctx.isCurrent?.()) {
        render();
        if (['running', 'succeeded', 'failed', 'stopped'].includes(incoming.status)) {
          void fetchBatchesList().then((all) => { if (ctx.isCurrent?.()) batches = all; }).catch(() => undefined);
          void selectBatch(selected.batchId, { silent: true });
        }
      }
    }
  });
  pollTimer = setInterval(() => {
    if (!ctx.isCurrent?.() || !selected?.batchId || busy) return;
    void fetchBatchesList().then((all) => { if (ctx.isCurrent?.()) batches = all; }).catch(() => undefined);
    void selectBatch(selected.batchId, { silent: true });
  }, 3000);
  ctx.cleanup?.(() => { unsubscribe?.(); if (pollTimer) clearInterval(pollTimer); });
  await load();
}
