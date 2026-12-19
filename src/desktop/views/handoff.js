import { h, brandMarkSvg, button, card, empty, status, timeline, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatRevisionLabel } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

function renderEmptyStoneSvg() {
  return brandMarkSvg({ className: 'c-stone-sketch-svg c-brand-mark-hero' });
}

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

const ACTIVE_STATES = new Set(['starting', 'running', 'stopping', 'waiting-approval', 'waitingApproval']);
const READY_FOR_REVIEW_STATUSES = new Set(['readyForReview', 'review', 'fixed', 'noChange']);
const PASSED_STATUSES = new Set(['passed', 'done']);
const PROCESSING_STATUSES = new Set(['processing', 'running', 'inProgress']);

function rawItemStatus(item) {
  return item?.status || item?.report?.result || (item?.result === 'fixed' ? 'readyForReview' : 'queued');
}

function isReadyForReviewItem(item) {
  return READY_FOR_REVIEW_STATUSES.has(rawItemStatus(item));
}

function computeProgress(items, summary, state) {
  const total = items.length || Number(summary?.count) || 0;
  let passedCount = 0;
  let reviewCount = 0;
  let processingCount = 0;
  if (items.length) {
    for (const item of items) {
      const raw = rawItemStatus(item);
      if (PASSED_STATUSES.has(raw)) passedCount += 1;
      else if (READY_FOR_REVIEW_STATUSES.has(raw)) reviewCount += 1;
      else if (PROCESSING_STATUSES.has(raw)) processingCount += 1;
    }
  } else if (total > 0) {
    reviewCount = Math.max(0, Number(summary?.readyForReviewCount) || 0);
    const remaining = typeof summary?.remaining === 'number' ? Math.max(0, summary.remaining) : Math.max(0, total - reviewCount);
    passedCount = Math.max(0, total - remaining - reviewCount);
  }
  const deliveredCount = Math.min(total, passedCount + reviewCount);
  const percent = total > 0
    ? Math.min(100, Math.round((deliveredCount / total) * 100))
    : (['done', 'finished'].includes(state) ? 100 : 0);
  let label = '暂无问题';
  if (total > 0) {
    if (passedCount === total) {
      label = `全部 ${total} 条已验收通过`;
    } else {
      const parts = [];
      if (reviewCount > 0) parts.push(`待验收 ${reviewCount}`);
      if (passedCount > 0) parts.push(`已通过 ${passedCount}`);
      if (processingCount > 0) parts.push(`处理中 ${processingCount}`);
      label = parts.length
        ? `已回报 ${deliveredCount} / ${total} 条 · ${parts.join(' · ')}`
        : `已回报 ${deliveredCount} / ${total} 条`;
    }
  }
  return { total, passedCount, reviewCount, processingCount, deliveredCount, percent, label };
}

function makeTimelineEventNode(event) {
  return h('div', { class: 'c-ev' }, [
    h('time', { class: 'c-tm', text: event.time || '' }),
    h('i', { class: 'c-dd', 'aria-hidden': 'true' }),
    h('span', { class: 'c-txt', text: event.text || '' }),
  ]);
}

export async function mountHandoff(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-handoff-page' });
  const content = h('section', { class: 'c-handoff-content' });
  const head = h('header', { class: 'c-page-head' }, [
    h('h1', { text: 'AI 协同交接' }),
    h('p', { class: 'c-lead', text: '打包问题与冻结证据交给编码助手，追踪修复进度并就地对比验收。' }),
  ]);
  page.append(head, content); root.replaceChildren(page);
  let batches = []; let selected = null; let details = null; let batchInstruction = ''; let runs = []; let hostDiscovery = null; let host = 'codex'; let busy = false;
  let launchingDemo = false;
  let refreshSerial = 0;
  let pollTimer = null;
  let viewState = null;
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
    const batchChanged = selected?.batchId !== batchId;
    selected = batches.find((item) => item.batchId === batchId) || { batchId };
    if (!silent || batchChanged) { batchInstruction = ''; hostDiscovery = null; }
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
    if ((!silent || !batchInstruction) && window.stonemarkDesktop?.handoffBatch) {
      try {
        const info = await window.stonemarkDesktop.handoffBatch(batchId);
        if (serial === refreshSerial && ctx.isCurrent?.()) batchInstruction = info?.instruction || '';
      } catch { if (serial === refreshSerial && !silent) batchInstruction = ''; }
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
    const raw = rawItemStatus(item);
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
  function openCompareForItem(item) {
    const issueId = item?.reviewId || item?.id;
    if (!issueId) return;
    const query = new URLSearchParams({ review: issueId });
    if (selected?.batchId) query.set('batch', selected.batchId);
    const rev = item.reviewRevisionId || item.targetRevisionId || item.report?.revisionId || '';
    if (rev) query.set('revision', rev);
    navigate(`/compare?${query.toString()}`);
  }

  function buildRunBannerInfo(state, activeRun, latestRun) {
    const hostLabel = hostNames[host] || host || 'AI';
    if (activeRun) {
      const title = `${runStatusLabels[activeRun.status] || '宿主运行中'}（${hostLabel}）`;
      const text = activeRun.message || '宿主已启动，等待通过 MCP 领取批次并汇报处理进度。';
      return {
        key: `active|${title}|${text}`,
        node: h('div', { class: 'c-handoff-run-banner c-run-active', role: 'status' }, [
          h('strong', { text: title }),
          h('p', { text }),
        ]),
      };
    }
    if (latestRun && ['failed', 'stopped', 'unknown'].includes(latestRun.status)) {
      const title = `${runStatusLabels[latestRun.status] || '宿主任务异常'}（${hostLabel}）`;
      const text = latestRun.message || '宿主未能完成本次批次处理。请检查「配置 AI 接入」中的可执行文件路径，或点击「复制交接指令」在当前 AI 对话中继续。';
      return {
        key: `error|${title}|${text}`,
        node: h('div', { class: 'c-handoff-run-banner c-run-error', role: 'alert' }, [
          h('strong', { text: title }),
          h('p', { text }),
        ]),
      };
    }
    if (state === 'queued') {
      const title = '批次已创建，等待 AI 领取';
      const cliNote = hostDiscovery?.available
        ? `已检测到本机 ${hostLabel} 命令：点击「启动 AI 宿主」可自动开始处理；也可以点击「复制交接指令」直接发给正在使用的 AI 对话。`
        : `${hostDiscovery?.message || `尚未检测到本机 ${hostLabel} CLI 命令。`}推荐直接点击「复制交接指令」发给当前 AI 对话处理，或先前往「配置 AI 接入」指定命令路径。`;
      return {
        key: `queued|${title}|${cliNote}`,
        node: h('div', { class: 'c-handoff-run-banner', role: 'status' }, [
          h('strong', { text: title }),
          h('p', { text: cliNote }),
        ]),
      };
    }
    return { key: 'none', node: null };
  }

  function buildTimelineEvents(summary, state) {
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
    return events;
  }

  function renderBatchListInto(vs, summary) {
    const nextListKey = batches.map((b) => b.batchId).join('|');
    if (vs.listKey !== nextListKey) {
      vs.listEl.replaceChildren();
      vs.listRows.clear();
      vs.listKey = nextListKey;
      batches.forEach((batch) => {
        const isSelected = selected?.batchId === batch.batchId;
        const [label, tone] = labelState(batchState(isSelected ? summary : batch, isSelected ? runs : []));
        const count = batch.count || batch.items?.length;
        const titleEl = h('strong', { text: `${hostNames[batch.host] || batch.host || 'AI'} · ${count || '若干'}条问题` });
        const timeEl = h('span', { class: 'c-muted', text: batch.createdAt ? new Date(batch.createdAt).toLocaleString('zh-CN') : '最近一次交接' });
        const statusSlot = h('span', { class: 'c-handoff-item-status' }, status(label, tone));
        const row = h('button', {
          type: 'button',
          class: `c-handoff-item${isSelected ? ' c-on' : ''}`,
          dataset: { batchItem: batch.batchId },
          onClick: () => void selectBatch(batch.batchId),
        }, [titleEl, timeEl, statusSlot]);
        vs.listRows.set(batch.batchId, { row, titleEl, statusSlot, statusKey: `${label}|${tone}` });
        vs.listEl.append(row);
      });
      return;
    }
    batches.forEach((batch) => {
      const entry = vs.listRows.get(batch.batchId);
      if (!entry) return;
      const isSelected = selected?.batchId === batch.batchId;
      entry.row.classList.toggle('c-on', isSelected);
      const count = batch.count || batch.items?.length;
      const nextTitle = `${hostNames[batch.host] || batch.host || 'AI'} · ${count || '若干'}条问题`;
      if (entry.titleEl.textContent !== nextTitle) entry.titleEl.textContent = nextTitle;
      const [label, tone] = labelState(batchState(isSelected ? summary : batch, isSelected ? runs : []));
      const nextStatusKey = `${label}|${tone}`;
      if (entry.statusKey !== nextStatusKey) {
        entry.statusKey = nextStatusKey;
        entry.statusSlot.replaceChildren(status(label, tone));
      }
    });
  }

  function renderDetailStatusInto(vs, state, stateText, stateTone) {
    const live = ACTIVE_STATES.has(state);
    const nextKey = `${stateText}|${stateTone}|${live ? 1 : 0}`;
    if (vs.detailStatusKey === nextKey) return;
    vs.detailStatusKey = nextKey;
    vs.detailStatusSlot.classList.toggle('c-is-active', live);
    const badge = status(stateText, stateTone);
    vs.detailStatusSlot.replaceChildren(
      ...(live ? [h('span', { class: 'c-handoff-live-dot', 'aria-hidden': 'true' })] : []),
      badge,
    );
  }

  function renderProgressInto(vs, items, summary, state) {
    const info = computeProgress(items, summary, state);
    const live = ACTIVE_STATES.has(state);
    vs.progressEl.classList.toggle('c-is-active', live);
    vs.progressEl.setAttribute('aria-valuenow', String(info.percent));
    if (vs.progressLabelEl.textContent !== info.label) vs.progressLabelEl.textContent = info.label;
    const pctText = `${info.percent}%`;
    if (vs.progressPctEl.textContent !== pctText) vs.progressPctEl.textContent = pctText;
    const widthVal = `${info.percent}%`;
    if (vs.progressFillEl.style.width !== widthVal) vs.progressFillEl.style.width = widthVal;
    vs.progressFillEl.classList.toggle('c-is-active', live);
  }

  function renderActionsInto(vs, state, activeRun, latestRun) {
    const canStart = !activeRun && !['running', 'processing', 'inProgress', 'done', 'finished'].includes(state);
    const startLabel = latestRun?.status === 'failed' ? '重新启动 AI 宿主' : '启动 AI 宿主';
    const canStop = Boolean(activeRun?.owned && window.stonemarkDesktop?.stopAIHostRun);
    const canContinue = state === 'interrupted';
    const nextKey = `${canStart ? startLabel : ''}|${busy ? 1 : 0}|${canStop ? activeRun.runId : ''}|${canContinue ? 1 : 0}`;
    if (vs.actionsKey === nextKey) return;
    vs.actionsKey = nextKey;
    const buttons = [
      button([iconEl('copy'), h('span', { text: '复制交接指令' })], { tone: 'primary', title: '复制交接指令到剪贴板', onClick: copyInstruction }),
      button([iconEl('settings'), h('span', { text: '配置 AI 接入' })], { title: '配置 AI 宿主与 MCP 接入', onClick: () => navigate('/settings?tab=ai') }),
    ];
    if (canStart) buttons.push(button([iconEl('play'), h('span', { text: startLabel })], { title: startLabel, onClick: startHost, disabled: busy }));
    if (canStop) {
      buttons.push(button([iconEl('stop'), h('span', { text: '停止任务' })], { title: '停止当前 AI 宿主任务', onClick: async () => {
        try { await window.stonemarkDesktop.stopAIHostRun(activeRun.runId); setMessage('已请求停止 AI 宿主任务。'); }
        catch (error) { const detail = cleanIpcError(error); setMessage(detail ? `停止任务失败：${detail}` : '停止任务失败，请重试。', true); }
      } }));
    }
    if (canContinue) buttons.push(button([iconEl('play'), h('span', { text: '继续剩余问题' })], { title: '继续处理剩余未完成问题', onClick: continueBatch }));
    buttons.push(h('button', {
      type: 'button',
      class: 'c-iconbtn c-handoff-refresh-btn',
      title: '刷新状态',
      'aria-label': '刷新状态',
      dataset: { handoffRefresh: '' },
      onclick: async () => { batches = await fetchBatchesList().catch(() => batches); await selectBatch(selected.batchId, { silent: true }); },
    }, [iconEl('refresh')]));
    vs.actionsEl.replaceChildren(...buttons);
  }

  function renderBannerInto(vs, state, activeRun, latestRun) {
    const banner = buildRunBannerInfo(state, activeRun, latestRun);
    if (vs.bannerKey === banner.key) return;
    vs.bannerKey = banner.key;
    if (banner.node) {
      vs.bannerSlot.hidden = false;
      vs.bannerSlot.replaceChildren(banner.node);
    } else {
      vs.bannerSlot.hidden = true;
      vs.bannerSlot.replaceChildren();
    }
  }

  function renderInstructionInto(vs) {
    if (!batchInstruction) {
      if (vs.instructionWrap) vs.instructionWrap.hidden = true;
      return;
    }
    if (!vs.instructionEl) {
      vs.instructionEl = h('textarea', {
        class: 'c-input c-handoff-instruction',
        rows: 6,
        readOnly: true,
        'aria-label': '批次交接指令预览',
        style: { marginTop: '10px', fontFamily: 'var(--mono)', fontSize: '11px', minHeight: '112px' },
        value: batchInstruction,
      });
      vs.instructionValue = batchInstruction;
      vs.instructionWrap.replaceChildren(vs.instructionEl);
      vs.instructionWrap.hidden = false;
      return;
    }
    vs.instructionWrap.hidden = false;
    if (vs.instructionValue !== batchInstruction) {
      vs.instructionValue = batchInstruction;
      if (document.activeElement !== vs.instructionEl) {
        vs.instructionEl.value = batchInstruction;
      }
    }
  }

  function renderApprovalInto(vs) {
    const waiting = runs.find((run) => ['waitingApproval', 'waiting-approval'].includes(run.status) && run.approval);
    const nextKey = waiting
      ? `${waiting.runId}|${waiting.approval?.approvalId || waiting.approvalId || ''}|${waiting.approval?.title || ''}|${waiting.approval?.detail || waiting.approval?.message || ''}|${waiting.approval?.canAllow === false ? 0 : 1}`
      : 'none';
    if (vs.approvalKey === nextKey) return;
    vs.approvalKey = nextKey;
    if (!waiting) {
      vs.approvalSlot.hidden = true;
      vs.approvalSlot.replaceChildren();
      return;
    }
    const approvalBox = h('div', { class: 'c-approval-box' }, [
      h('strong', { text: waiting.approval?.title || 'AI 需要你确认操作权限' }),
      h('p', { class: 'c-muted', text: waiting.approval?.detail || waiting.approval?.message || '确认后 AI 才会继续处理。' }),
      button('允许本次操作', { tone: 'primary', disabled: waiting.approval?.canAllow === false, onClick: () => void approval(waiting, 'allow') }),
      button('拒绝', { onClick: () => void approval(waiting, 'deny') }),
      button('取消', { onClick: () => void approval(waiting, 'cancel') }),
    ]);
    vs.approvalSlot.hidden = false;
    vs.approvalSlot.replaceChildren(card(approvalBox, { class: 'c-handoff-card c-handoff-approval-card' }));
  }

  function renderItemsInto(vs, items, activeRun) {
    const countText = `${items.length} 条问题`;
    if (vs.itemsCountEl.textContent !== countText) vs.itemsCountEl.textContent = countText;
    if (!items.length) {
      if (vs.itemsKey !== 'empty') {
        vs.itemsKey = 'empty';
        vs.itemRows.clear();
        vs.itemsListEl.replaceChildren(h('p', { class: 'c-muted', text: '本批次暂时没有可显示的问题。' }));
      }
      return;
    }
    const nextKeys = items.map((item, index) => item.reviewId || item.id || `idx-${index}`);
    const nextItemsKey = nextKeys.join('|');
    if (vs.itemsKey !== nextItemsKey) {
      vs.itemsKey = nextItemsKey;
      vs.itemRows.clear();
      vs.itemsListEl.replaceChildren();
      items.forEach((item, index) => {
        const key = nextKeys[index];
        const [label, tone] = itemStatus(item);
        const noteText = item.report?.note || (activeRun ? 'AI 宿主已启动，等待领取并处理' : '等待 AI 领取并回报');
        const titleEl = h('strong', { text: item.title || item.draft?.fields?.expected || '问题' });
        const noteEl = h('p', { class: 'c-muted', text: noteText });
        const statusSlot = h('span', { class: 'c-handoff-row-status' }, status(label, tone));
        const revId = item.reviewRevisionId || item.targetRevisionId || item.report?.revisionId || '';
        const revSlot = h('span', { class: 'c-handoff-rev-chip', hidden: !revId }, revId ? [iconEl('clock', { size: 12 }), h('span', { text: formatRevisionLabel(revId) })] : []);
        const compareSlot = h('span', { class: 'c-handoff-row-action' });
        const issueId = item.reviewId || item.id || '';
        const showCompare = Boolean(issueId && isReadyForReviewItem(item));
        if (showCompare) {
          compareSlot.append(button([iconEl('compare'), h('span', { text: '去对比验收' })], {
            size: 'sm',
            class: 'c-handoff-compare-btn',
            title: '打开卷帘对比验收',
            dataset: { compareIssue: issueId },
            onClick: () => openCompareForItem(item),
          }));
        }
        const rowEnd = h('div', { class: 'c-handoff-row-end' }, [revSlot, statusSlot, compareSlot]);
        const rowEl = h('article', { class: 'c-handoff-row', dataset: { handoffItem: key } }, [
          h('span', { class: 'c-step-no', text: String(index + 1) }),
          h('div', { class: 'c-grow' }, [titleEl, noteEl]),
          rowEnd,
        ]);
        vs.itemRows.set(key, {
          rowEl,
          titleEl,
          noteEl,
          revSlot,
          revKey: revId,
          statusSlot,
          statusKey: `${label}|${tone}`,
          compareSlot,
          compareKey: showCompare ? `${issueId}|${revId}` : '',
        });
        vs.itemsListEl.append(rowEl);
      });
      return;
    }
    items.forEach((item, index) => {
      const key = nextKeys[index];
      const entry = vs.itemRows.get(key);
      if (!entry) return;
      const nextTitle = item.title || item.draft?.fields?.expected || '问题';
      if (entry.titleEl.textContent !== nextTitle) entry.titleEl.textContent = nextTitle;
      const nextNote = item.report?.note || (activeRun ? 'AI 宿主已启动，等待领取并处理' : '等待 AI 领取并回报');
      if (entry.noteEl.textContent !== nextNote) entry.noteEl.textContent = nextNote;
      const [label, tone] = itemStatus(item);
      const nextStatusKey = `${label}|${tone}`;
      if (entry.statusKey !== nextStatusKey) {
        entry.statusKey = nextStatusKey;
        entry.statusSlot.replaceChildren(status(label, tone));
      }
      const revId = item.reviewRevisionId || item.targetRevisionId || item.report?.revisionId || '';
      if (entry.revSlot && entry.revKey !== revId) {
        entry.revKey = revId;
        entry.revSlot.hidden = !revId;
        entry.revSlot.replaceChildren(...(revId ? [iconEl('clock', { size: 12 }), h('span', { text: formatRevisionLabel(revId) })] : []));
      }
      const issueId = item.reviewId || item.id || '';
      const showCompare = Boolean(issueId && isReadyForReviewItem(item));
      const nextCompareKey = showCompare ? `${issueId}|${revId}` : '';
      if (entry.compareKey !== nextCompareKey) {
        entry.compareKey = nextCompareKey;
        if (showCompare) {
          entry.compareSlot.replaceChildren(button([iconEl('compare'), h('span', { text: '去对比验收' })], {
            size: 'sm',
            class: 'c-handoff-compare-btn',
            dataset: { compareIssue: issueId },
            onClick: () => openCompareForItem(item),
          }));
        } else {
          entry.compareSlot.replaceChildren();
        }
      }
    });
  }

  function renderTimelineInto(vs, events) {
    const nextKeys = events.map((event) => `${event.time}|${event.text}`);
    const prevKeys = vs.timelineKeys;
    const isAppendOnly = nextKeys.length >= prevKeys.length
      && prevKeys.every((key, index) => nextKeys[index] === key);
    if (isAppendOnly) {
      if (nextKeys.length === prevKeys.length) return;
      for (let i = prevKeys.length; i < events.length; i += 1) {
        vs.timelineListEl.append(makeTimelineEventNode(events[i]));
      }
      vs.timelineKeys = nextKeys;
      return;
    }
    vs.timelineListEl.replaceChildren(...events.map(makeTimelineEventNode));
    vs.timelineKeys = nextKeys;
  }

  function patchCurrentBatch(vs) {
    const summary = details || selected;
    const activeRun = runs.find((run) => ['starting', 'running', 'waitingApproval', 'stopping'].includes(run.status));
    const latestRun = runs[0] || null;
    const state = batchState(summary, runs);
    const [stateText, stateTone] = labelState(state);
    const items = summary?.items || [];
    const nextHeading = `${hostNames[summary?.host] || summary?.host || 'AI'} 交接`;
    if (vs.detailTitleEl.textContent !== nextHeading) vs.detailTitleEl.textContent = nextHeading;
    renderBatchListInto(vs, summary);
    renderDetailStatusInto(vs, state, stateText, stateTone);
    renderProgressInto(vs, items, summary, state);
    renderActionsInto(vs, state, activeRun, latestRun);
    renderBannerInto(vs, state, activeRun, latestRun);
    renderInstructionInto(vs);
    renderApprovalInto(vs);
    renderItemsInto(vs, items, activeRun);
    renderTimelineInto(vs, buildTimelineEvents(summary, state));
  }

  const openLocalFolder = () => {
    if (typeof window.stonemarkViewBridge?.openProject === 'function') {
      window.stonemarkViewBridge.openProject();
      return;
    }
    navigate('/import');
  };

  const launchDemoProject = async (btn) => {
    if (launchingDemo) return;
    launchingDemo = true;
    if (btn) btn.disabled = true;
    try {
      const api = window.stonemarkDesktop;
      if (typeof api?.openDemoProject === 'function') {
        const opened = await api.openDemoProject();
        if (opened) {
          await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
          window.dispatchEvent(new Event('stonemark:issues-updated'));
          toast('已打开示例项目');
          navigate('/workbench');
          return;
        }
      }
      if (typeof api?.demo === 'function') {
        const opened = await api.demo('R17');
        if (opened) await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
        toast('已打开示例项目');
        navigate('/workbench');
        return;
      }
      navigate('/projects/templates');
    } catch {
      toast('示例项目启动失败，请重试或直接打开本地目录。', { tone: 'error' });
    } finally {
      launchingDemo = false;
      if (btn && btn.isConnected) btn.disabled = false;
    }
  };

  function render() {
    if (!workspaceId) {
      viewState = null;
      const guide = h('div', { class: 'c-empty-guide-stage c-atelier-empty-stage c-workspace-empty-stage' }, [
        h('section', { class: 'c-card c-empty-guide-card c-atelier-empty-card c-workspace-empty-card', dataset: { workspaceEmpty: 'handoff' } }, [
          h('div', { class: 'c-empty-guide-art c-atelier-empty-art' }, [renderEmptyStoneSvg()]),
          h('h2', { class: 'c-empty-guide-title', text: '打开项目后管理 AI 交接' }),
          h('p', { class: 'c-empty-guide-desc c-muted', text: '选择本地 HTML 原型目录即可打包标注问题交给编码助手并追踪修复进度，或先体验示例项目。' }),
          h('div', { class: 'c-empty-guide-actions c-atelier-empty-actions' }, [
            button([iconEl('folder'), h('span', { text: '打开本地目录' })], { tone: 'primary', dataset: { emptyOpenLocal: '' }, onClick: openLocalFolder }),
            button([iconEl('sparkles'), h('span', { text: '体验示例项目' })], { dataset: { emptyLaunchDemo: '' }, onClick: (event) => void launchDemoProject(event.currentTarget) }),
          ]),
        ]),
      ]);
      content.replaceChildren(guide, message);
      return;
    }
    if (!batches.length) {
      viewState = null;
      content.replaceChildren(empty('还没有交给 AI 的问题。请在工作台选择问题后再开始交接。', button('去工作台', { tone: 'primary', onClick: () => navigate('/workbench') })), message);
      return;
    }
    const currentBatchId = selected?.batchId || batches[0]?.batchId || null;
    if (viewState && viewState.batchId === currentBatchId && viewState.layoutEl.isConnected) {
      patchCurrentBatch(viewState);
      return;
    }
    const summary = details || selected;
    const listEl = h('aside', { class: 'c-handoff-list', 'aria-label': '交接记录' });
    const mainEl = h('main', { class: 'c-handoff-detail' });
    const detailTitleEl = h('h2', { text: `${hostNames[summary?.host] || summary?.host || 'AI'} 交接` });
    const detailStatusSlot = h('div', { class: 'c-handoff-status-wrap' });
    const progressLabelEl = h('span', { class: 'c-handoff-progress-label' });
    const progressPctEl = h('span', { class: 'c-handoff-progress-pct' });
    const progressFillEl = h('div', { class: 'c-handoff-progress-fill' });
    const progressEl = h('div', {
      class: 'c-handoff-progress',
      role: 'progressbar',
      'aria-label': '批次处理进度',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
    }, [
      h('div', { class: 'c-handoff-progress-head' }, [progressLabelEl, progressPctEl]),
      h('div', { class: 'c-handoff-progress-track' }, [progressFillEl]),
    ]);
    const actionsEl = h('div', { class: 'c-actions' });
    const bannerSlot = h('div', { class: 'c-handoff-banner-slot', hidden: true });
    const instructionWrap = h('div', { class: 'c-handoff-instruction-wrap', hidden: true });
    const overviewCard = card([
      h('div', { class: 'c-handoff-detail-head' }, [
        h('div', {}, [detailTitleEl, h('p', { class: 'c-muted', text: '本机交接会话' })]),
        h('span', { class: 'c-grow' }),
        detailStatusSlot,
      ]),
      progressEl,
      actionsEl,
      bannerSlot,
      instructionWrap,
    ], { class: 'c-handoff-card' });

    const approvalSlot = h('div', { class: 'c-handoff-approval-slot', hidden: true });
    const itemsCountEl = h('span', { class: 'c-muted', text: '0 条问题' });
    const itemsListEl = h('div', { class: 'c-handoff-items' });
    const itemsCard = card([
      h('div', { class: 'c-section-title' }, [h('h2', { text: '逐条进度' }), itemsCountEl]),
      itemsListEl,
    ], { class: 'c-handoff-card' });

    const timelineListEl = timeline([]);
    const timelineCard = card([h('h2', { text: '这次交接的记录' }), timelineListEl], { class: 'c-handoff-card' });

    mainEl.append(overviewCard, approvalSlot, itemsCard, timelineCard);
    const layoutEl = h('div', { class: 'c-handoff-layout' }, [listEl, mainEl]);
    content.replaceChildren(layoutEl, message);

    viewState = {
      batchId: currentBatchId,
      layoutEl,
      listEl,
      listKey: '',
      listRows: new Map(),
      detailTitleEl,
      detailStatusSlot,
      detailStatusKey: '',
      progressEl,
      progressLabelEl,
      progressPctEl,
      progressFillEl,
      actionsEl,
      actionsKey: '',
      bannerSlot,
      bannerKey: '',
      instructionWrap,
      instructionEl: null,
      instructionValue: '',
      approvalSlot,
      approvalKey: '',
      itemsCountEl,
      itemsListEl,
      itemsKey: '',
      itemRows: new Map(),
      timelineListEl,
      timelineKeys: [],
    };
    patchCurrentBatch(viewState);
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
