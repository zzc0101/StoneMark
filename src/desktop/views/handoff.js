import { h, button, card, empty, quietEmpty, status, timeline, toast, enhanceSelect } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatRevisionLabel } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

const AI_PRECONFIG_PREFIX = 'stonemark.aiHostPreconfig.';
const hostNames = { dsh: 'DSH', 'claude-code': 'Claude Code', codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' };
const HOST_FILTER_ORDER = ['antigravity', 'codex', 'claude-code', 'dsh'];
const stateNames = {
  queued: ['待领取', 'draft'], pending: ['待领取', 'draft'], starting: ['启动中', 'ai'], running: ['处理中', 'ai'],
  stopping: ['停止中', 'ai'], waitingApproval: ['等待授权', 'review'], 'waiting-approval': ['等待授权', 'review'],
  readyForReview: ['待验收', 'review'], review: ['待验收', 'review'], done: ['已完成', 'done'], finished: ['已完成', 'done'],
  interrupted: ['已中断', 'draft'], unknown: ['等待确认', 'review'], failed: ['启动失败', 'draft'], stopped: ['已停止', 'draft'],
};
const runStatusLabels = {
  starting: '正在启动 Agent',
  running: 'Agent 运行中',
  waitingApproval: '等待权限确认',
  stopping: '正在停止 Agent 任务',
  succeeded: 'Agent 进程已结束',
  failed: 'Agent 启动或运行失败',
  stopped: 'Agent 任务已停止',
  unknown: 'Agent 状态未知（等待确认）',
};
const labelState = (value) => stateNames[value] || ['待处理', 'draft'];
const apiMethod = (names) => names.find((name) => typeof window.stonemarkDesktop?.[name] === 'function');
const cleanIpcError = (error) => String(error?.message ?? error ?? '')
  .replace(/^(?:Error:\s*)?Error invoking remote method '[^']+':\s*Error:\s*/u, '')
  .trim();

function currentWorkspace() { return window.stonemarkFlowContext?.()?.workspaceId || window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null; }

function safeStorage() { try { return window.localStorage; } catch { return null; } }

function readPreconfiguredHost(targetHost) {
  try {
    const raw = safeStorage()?.getItem(`${AI_PRECONFIG_PREFIX}${targetHost}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const hideProvider = ['claude-code', 'antigravity'].includes(targetHost);
    const command = typeof parsed.command === 'string' && parsed.command.trim() ? parsed.command.trim() : null;
    const args = Array.isArray(parsed.args)
      ? parsed.args.map((line) => String(line).trim()).filter(Boolean)
      : [];
    const provider = hideProvider
      ? null
      : (typeof parsed.provider === 'string' && parsed.provider.trim() ? parsed.provider.trim() : null);
    const model = typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
    if (!command && !args.length && !provider && !model) return null;
    return { host: targetHost, command, args, provider, model };
  } catch {
    return null;
  }
}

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
  if (batch?.completedAt || (items.length && items.every((item) => ['passed', 'done', 'returned'].includes(item.status)))) return 'done';
  if (batch?.interrupted || items.some((item) => ['blocked', 'interrupted', 'continuable', 'needsRelocation', 'waitingRevision'].includes(item.status))) return 'interrupted';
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

function isBlockedClarificationItem(item) {
  const raw = rawItemStatus(item);
  return raw === 'blocked' || (raw === 'continuable' && item?.report?.result === 'blocked');
}

function isClarifiableItem(item) {
  const raw = rawItemStatus(item);
  return isBlockedClarificationItem(item) || raw === 'continuable';
}

function isNeedsRelocationItem(item) {
  return rawItemStatus(item) === 'needsRelocation';
}

function isWaitingRevisionItem(item) {
  return rawItemStatus(item) === 'waitingRevision';
}

function computeProgress(items, summary, state) {
  const total = items.length || Number(summary?.count) || 0;
  let passedCount = 0;
  let reviewCount = 0;
  let processingCount = 0;
  let blockedCount = 0;
  let relocationCount = 0;
  let waitingRevCount = 0;
  let continuableCount = 0;
  let returnedCount = 0;
  if (items.length) {
    for (const item of items) {
      const raw = rawItemStatus(item);
      if (PASSED_STATUSES.has(raw)) passedCount += 1;
      else if (READY_FOR_REVIEW_STATUSES.has(raw)) reviewCount += 1;
      else if (PROCESSING_STATUSES.has(raw)) processingCount += 1;
      else if (isBlockedClarificationItem(item)) blockedCount += 1;
      else if (raw === 'needsRelocation') relocationCount += 1;
      else if (raw === 'waitingRevision') waitingRevCount += 1;
      else if (raw === 'continuable') continuableCount += 1;
      else if (raw === 'returned') returnedCount += 1;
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
      if (blockedCount > 0) parts.push(`需补充 ${blockedCount}`);
      if (relocationCount > 0) parts.push(`需重定位 ${relocationCount}`);
      if (waitingRevCount > 0) parts.push(`待关联修订 ${waitingRevCount}`);
      if (continuableCount > 0) parts.push(`待继续 ${continuableCount}`);
      if (returnedCount > 0) parts.push(`已退回 ${returnedCount}`);
      label = parts.length
        ? `已回报 ${deliveredCount} / ${total} 条 · ${parts.join(' · ')}`
        : `已回报 ${deliveredCount} / ${total} 条`;
    }
  }
  return { total, passedCount, reviewCount, processingCount, blockedCount, relocationCount, waitingRevCount, continuableCount, returnedCount, deliveredCount, percent, label };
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
  const backToBoardBtn = button([iconEl('chevron-left'), h('span', { text: '返回问题看板' })], {
    dataset: { handoffBackBoard: '' },
    onClick: () => navigate(selectedProjectFilter ? `/board?workspace=${encodeURIComponent(selectedProjectFilter)}` : '/board'),
  });
  const head = h('header', { class: 'c-page-head' }, [
    h('h1', { text: 'AI 协同交接' }),
    h('div', { class: 'c-actions' }, [backToBoardBtn]),
  ]);
  const projectSelect = h('select', {
    class: 'c-input c-handoff-project-select',
    'aria-label': '按项目筛选交接记录',
    dataset: { handoffProjectFilter: '' },
  });
  const projectSelectDropdown = enhanceSelect(projectSelect, {
    size: 'md',
    className: 'c-project-filter-dropdown c-handoff-project-dropdown',
    tooltip: '按项目筛选交接记录',
  });
  const hostTabsEl = h('div', {
    class: 'c-handoff-host-tabs',
    role: 'group',
    'aria-label': '按 AI 工具筛选',
    dataset: { handoffHostTabs: '' },
  });
  const projectFilterGroup = h('div', { class: 'c-handoff-filter-group' }, [
    h('span', { class: 'c-handoff-filter-label', text: '项目' }),
    projectSelectDropdown,
  ]);
  const hostFilterGroup = h('div', { class: 'c-handoff-filter-group' }, [
    h('span', { class: 'c-handoff-filter-label', text: 'Agent' }),
    hostTabsEl,
  ]);
  const toolbar = h('div', { class: 'c-handoff-toolbar', dataset: { handoffToolbar: '' }, hidden: true }, [
    projectFilterGroup,
    hostFilterGroup,
  ]);
  page.append(head, toolbar, content); root.replaceChildren(page);
  let batches = []; let selected = null; let details = null; let batchInstruction = ''; let runs = []; let hostDiscovery = null; let host = 'codex'; let busy = false;
  let agentAlert = null;
  let refreshSerial = 0;
  let pollTimer = null;
  let viewState = null;
  const expandedClarifyIds = new Set();
  const clarifyDrafts = new Map();
  const clarifiedNotes = new Map();
  const clarifyingSubmitting = new Set();
  const setMessage = (text, error = false) => { message.textContent = text; message.className = `c-handoff-message${error ? ' c-error' : ''}`; };
  const message = h('p', { class: 'c-handoff-message', role: 'status' });
  let workspaceId = currentWorkspace();
  let availableProjects = [];
  const isGlobalCapable = typeof window.stonemarkDesktop?.listGlobalHandoffs === 'function';
  let selectedProjectFilter = typeof params?.workspaceId === 'string' ? params.workspaceId.trim() : '';
  let selectedHostFilter = typeof params?.host === 'string' ? params.host.trim() : '';

  const normalizeHostId = (value) => (value === 'claude' ? 'claude-code' : String(value || ''));

  function filteredBatches() {
    return batches.filter((item) => {
      if (selectedProjectFilter && item.workspaceId && item.workspaceId !== selectedProjectFilter) return false;
      if (selectedHostFilter && normalizeHostId(item.host) !== normalizeHostId(selectedHostFilter)) return false;
      return true;
    });
  }

  function batchesInCurrentProjectScope() {
    if (!selectedProjectFilter) return batches;
    return batches.filter((item) => !item.workspaceId || item.workspaceId === selectedProjectFilter);
  }

  function syncToolbar() {
    const hasGlobalProjects = isGlobalCapable && availableProjects.length > 0;
    toolbar.hidden = !hasGlobalProjects && batches.length === 0;
    if (toolbar.hidden) {
      projectSelectDropdown.close?.({ restoreFocus: false });
      return;
    }
    projectFilterGroup.hidden = !hasGlobalProjects;
    if (hasGlobalProjects) {
      const validIds = new Set(availableProjects.map((p) => p.workspaceId));
      if (selectedProjectFilter && !validIds.has(selectedProjectFilter)) selectedProjectFilter = '';
      projectSelect.replaceChildren(
        h('option', { value: '', text: `全部项目（${availableProjects.length}）`, selected: !selectedProjectFilter }),
        ...availableProjects.map((proj) => h('option', {
          value: proj.workspaceId,
          text: proj.projectName || proj.name || proj.workspaceId,
          selected: proj.workspaceId === selectedProjectFilter,
        })),
      );
      projectSelect.value = selectedProjectFilter;
      projectSelectDropdown.sync();
    } else {
      projectSelectDropdown.close?.({ restoreFocus: false });
    }
    const scoped = batchesInCurrentProjectScope();
    const hostCounts = new Map();
    for (const item of scoped) {
      const key = normalizeHostId(item.host);
      if (!key) continue;
      hostCounts.set(key, (hostCounts.get(key) || 0) + 1);
    }
    const orderedHosts = [...new Set([...HOST_FILTER_ORDER, ...hostCounts.keys()])];
    const makeHostTab = (hostId, label, totalCount) => h('button', {
      type: 'button',
      class: 'c-handoff-host-tab',
      'aria-pressed': String(selectedHostFilter === hostId),
      dataset: { handoffHostTab: hostId || 'all' },
      onclick: () => {
        if (selectedHostFilter === hostId) return;
        selectedHostFilter = hostId;
        void syncSelectionToFilter();
      },
    }, [
      h('span', { text: label }),
      h('span', { class: 'c-tab-count', text: String(totalCount) }),
    ]);
    hostTabsEl.replaceChildren(
      makeHostTab('', '全部工具', scoped.length),
      ...orderedHosts.map((hostId) => makeHostTab(hostId, hostNames[hostId] || hostId, hostCounts.get(hostId) || 0)),
    );
  }

  async function ensureWorkspaceActive(targetWorkspaceId) {
    if (!targetWorkspaceId) return;
    const active = currentWorkspace();
    if (active === targetWorkspaceId) {
      workspaceId = active;
      return;
    }
    if (typeof window.stonemarkDesktop?.openRegistered === 'function') {
      await window.stonemarkDesktop.openRegistered(targetWorkspaceId);
      workspaceId = currentWorkspace() || targetWorkspaceId;
    } else {
      workspaceId = targetWorkspaceId;
    }
  }

  async function syncSelectionToFilter() {
    syncToolbar();
    const visible = filteredBatches();
    if (!visible.length) {
      selected = null;
      details = null;
      runs = [];
      batchInstruction = '';
      render();
      return;
    }
    const stillVisible = selected && visible.some((item) => item.batchId === selected.batchId);
    const nextTarget = stillVisible ? selected : visible[0];
    if (nextTarget) await selectBatch(nextTarget.batchId);
    else render();
  }

  projectSelect.addEventListener('change', () => {
    selectedProjectFilter = projectSelect.value || '';
    void syncSelectionToFilter();
  });

  async function ensureWorkspaceForHandoff() {
    if (workspaceId) return true;
    const listFn = window.stonemarkDesktop?.listProjects;
    if (typeof listFn !== 'function') return false;
    try {
      const result = await listFn();
      if (!ctx.isCurrent?.()) return false;
      const items = Array.isArray(result) ? result : (Array.isArray(result?.items) ? result.items : []);
      availableProjects = items.filter((proj) => proj?.workspaceId && proj.lifecycle !== 'deleted' && proj.lifecycle !== 'archived');
      if (availableProjects.length === 1 && typeof window.stonemarkDesktop?.openRegistered === 'function') {
        const only = availableProjects[0];
        await window.stonemarkDesktop.openRegistered(only.workspaceId);
        if (!ctx.isCurrent?.()) return false;
        workspaceId = currentWorkspace() || only.workspaceId;
        return Boolean(workspaceId);
      }
    } catch { /* 回退到空态引导 */ }
    return false;
  }

  async function fetchBatchesList() {
    if (isGlobalCapable) {
      const result = await window.stonemarkDesktop.listGlobalHandoffs();
      if (Array.isArray(result?.projects)) availableProjects = result.projects;
      return Array.isArray(result?.items) ? result.items : [];
    }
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
    if (!isGlobalCapable && !workspaceId) await ensureWorkspaceForHandoff();
    if (!isGlobalCapable && (!workspaceId || !window.stonemarkDesktop?.listFeedbackBatches)) { syncToolbar(); render(); return; }
    try {
      batches = await fetchBatchesList();
      if (!ctx.isCurrent?.()) return;
      if (params?.batchId) {
        const matched = batches.find((item) => item.batchId === params.batchId) || null;
        if (matched) {
          selected = matched;
          if (!selectedProjectFilter && matched.workspaceId && params?.workspaceId) {
            selectedProjectFilter = matched.workspaceId;
          }
        }
      }
      syncToolbar();
      const visible = filteredBatches();
      if (selected && !visible.some((item) => item.batchId === selected.batchId)) selected = null;
      selected = selected || visible[0] || null;
      if (selected) await selectBatch(selected.batchId);
      else render();
    } catch { syncToolbar(); setMessage('交接记录暂时无法读取，请确认项目服务可用后重试。', true); render(); }
  }

  async function selectBatch(batchId, { silent = false } = {}) {
    const serial = ++refreshSerial;
    const batchChanged = selected?.batchId !== batchId;
    selected = batches.find((item) => item.batchId === batchId) || { batchId };
    if (batchChanged) { expandedClarifyIds.clear(); }
    if (!silent || batchChanged) { batchInstruction = ''; hostDiscovery = null; }
    if (selected?.workspaceId) {
      try {
        await ensureWorkspaceActive(selected.workspaceId);
        if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
      } catch {
        if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
        if (!silent) setMessage('切换到批次所属项目失败，请检查项目目录是否可用。', true);
      }
    }
    try {
      const nextDetails = await window.stonemarkDesktop.getFeedbackBatch(batchId);
      if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
      details = nextDetails;
      // 同步在问题详情页发布过的最新人工补充评论，确保两个页面状态双向一致
      if (typeof window.stonemarkDesktop?.getFeedbackIssue === 'function' && Array.isArray(nextDetails?.items)) {
        const clarifiableItems = nextDetails.items.filter((item) => isClarifiableItem(item) && (item.reviewId || item.id));
        if (clarifiableItems.length > 0) {
          await Promise.all(clarifiableItems.map(async (item) => {
            const issueId = item.reviewId || item.id;
            try {
              const detail = await window.stonemarkDesktop.getFeedbackIssue(issueId);
              const history = Array.isArray(detail?.history) ? detail.history : [];
              let lastBlockedSeq = -1;
              for (const ev of history) {
                if (['blocked', 'report-blocked', 'attempt-finished'].includes(ev?.kind) && typeof ev.sequence === 'number') {
                  lastBlockedSeq = Math.max(lastBlockedSeq, ev.sequence);
                }
              }
              const latestComment = [...history].reverse().find((ev) => (
                ev?.kind === 'comment'
                && typeof ev.message === 'string'
                && ev.message.trim()
                && (lastBlockedSeq < 0 || typeof ev.sequence !== 'number' || ev.sequence > lastBlockedSeq)
              ));
              if (latestComment) clarifiedNotes.set(issueId, latestComment.message.trim());
            } catch { /* 单条探测失败不阻塞批次加载 */ }
          }));
          if (serial !== refreshSerial || !ctx.isCurrent?.()) return;
        }
      }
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
    const issueId = item?.reviewId || item?.id || '';
    if (raw === 'unclaimed') return ['待领取', 'draft'];
    if (raw === 'fixed' || raw === 'noChange') return ['待验收', 'review'];
    if (raw === 'passed' || raw === 'done') return ['已通过', 'done'];
    if (raw === 'returned') return ['已退回待提交', 'draft'];
    if (raw === 'needsRelocation') return ['需重新定位', 'review'];
    if (raw === 'waitingRevision') return ['待关联修订', 'review'];
    if (isBlockedClarificationItem(item)) {
      return clarifiedNotes.has(issueId) ? ['已补充 · 待续接', 'ai'] : ['需补充说明', 'review'];
    }
    if (raw === 'continuable') {
      return clarifiedNotes.has(issueId) ? ['已补充 · 待续接', 'ai'] : ['待继续', 'review'];
    }
    return labelState(raw);
  }
  function openAI() {
    if (!selected?.batchId) return;
    if (window.stonemarkHandoff?.openBatch) void window.stonemarkHandoff.openBatch(selected.batchId);
    else if (window.stonemarkHandoff?.open) void window.stonemarkHandoff.open();
    else toast('当前版本暂未连接 AI 对话。');
  }
  function findLatestResumableRun(batchId, targetHost) {
    if (!batchId || !targetHost) return null;
    const candidates = runs.filter((run) => (
      run
      && run.runId
      && run.batchId === batchId
      && run.host === targetHost
      && ['succeeded', 'failed', 'stopped'].includes(run.status)
      && typeof run.sessionId === 'string'
      && run.sessionId.trim().length > 0
    ));
    if (!candidates.length) return null;
    const stampOf = (run) => {
      const raw = run.finishedAt || run.completedAt || run.updatedAt || run.startedAt || run.createdAt;
      const ts = raw ? new Date(raw).getTime() : NaN;
      return Number.isFinite(ts) ? ts : null;
    };
    let best = candidates[0];
    let bestTs = stampOf(best);
    for (let i = 1; i < candidates.length; i += 1) {
      const cur = candidates[i];
      const curTs = stampOf(cur);
      if (curTs !== null && (bestTs === null || curTs > bestTs)) {
        best = cur;
        bestTs = curTs;
      }
    }
    return best;
  }

  async function syncPreconfiguredHostBeforeStart(targetHost) {
    if (!targetHost) return;
    if (
      typeof window.stonemarkDesktop?.getAIHostConfiguration !== 'function'
      || typeof window.stonemarkDesktop?.saveAIHostConfiguration !== 'function'
    ) {
      return;
    }
    const normalizedPreconfig = readPreconfiguredHost(targetHost);
    if (!normalizedPreconfig) return;
    try {
      const info = await window.stonemarkDesktop.getAIHostConfiguration(targetHost);
      const cfg = info?.configuration || {};
      const isEmptyWorkspaceCfg = !cfg.command
        && !(Array.isArray(cfg.args) && cfg.args.length)
        && !cfg.provider
        && !cfg.model;
      if (!isEmptyWorkspaceCfg) return;
      await window.stonemarkDesktop.saveAIHostConfiguration({
        configuration: normalizedPreconfig,
        expectedVersion: cfg.version ?? null,
      });
    } catch {
      // 预配兜底同步失败不阻塞原本启动流程
    }
  }

  async function startHost(previousRunId = null, options = {}) {
    if (!selected?.batchId || busy) return;
    const fn = apiMethod(['startAIHostRun', 'startAIHost']); if (!fn) return openAI();
    const normalizedPreviousRunId = typeof previousRunId === 'string' && previousRunId.trim()
      ? previousRunId.trim()
      : null;
    const targetHost = details?.host || selected?.host || host;
    const skipReadinessCheck = Boolean(options?.skipReadinessCheck);
    busy = true; render();
    try {
      if (!skipReadinessCheck && typeof window.stonemarkDesktop?.checkAgentLaunchReadiness === 'function') {
        const readiness = await window.stonemarkDesktop.checkAgentLaunchReadiness(targetHost).catch(() => null);
        if (readiness && readiness.needsReminder && readiness.needsReminder !== 'none') {
          agentAlert = {
            ...readiness,
            targetHost,
            previousRunId: normalizedPreviousRunId,
          };
          setMessage(readiness.reminderMessage || '请先前往「设置 → Agent 接入」检查并手动同步 Agent。', true);
          toast(readiness.reminderTitle || '请先同步本机 Agent', { tone: 'warn' });
          return;
        }
      }
      agentAlert = null;
      await syncPreconfiguredHostBeforeStart(targetHost);
      const requestId = globalThis.crypto?.randomUUID?.() || `handoff-${Date.now()}`;
      await window.stonemarkDesktop[fn]({
        batchId: selected.batchId,
        requestId,
        previousRunId: normalizedPreviousRunId,
      });
      setMessage(normalizedPreviousRunId
        ? '已发起续接上次 Agent 会话，正在连接并领取批次…'
        : '已发起 Agent 启动，正在连接并领取批次…');
      await selectBatch(selected.batchId, { silent: true });
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `Agent 未能启动：${detail}` : 'Agent 未能启动。请前往「设置 → Agent 接入」检查配置或手动同步后重试。', true);
    } finally {
      busy = false;
      if (ctx.isCurrent?.()) render();
    }
  }
  async function confirmUnknownExit(run) {
    if (!run?.runId || busy) return;
    const fn = apiMethod(['confirmUnknownAIHostRunExit']);
    if (!fn) return;
    busy = true; render();
    try {
      await window.stonemarkDesktop[fn](run.runId);
      setMessage('已确认外部 Agent 已结束，现在可重新启动或续接会话。');
      batches = await fetchBatchesList().catch(() => batches);
      await selectBatch(selected.batchId, { silent: true });
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `确认外部 Agent 结束失败：${detail}` : '确认外部 Agent 结束失败，请重试。', true);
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
    busy = true; render();
    try {
      await window.stonemarkDesktop[fn](selected.batchId);
      batches = await fetchBatchesList().catch(() => batches);
      await selectBatch(selected.batchId, { silent: true });
      const hasActiveRun = runs.some((run) => ['starting', 'running', 'waitingApproval', 'stopping'].includes(run?.status));
      if (!hasActiveRun) {
        const resumable = findLatestResumableRun(selected.batchId, details?.host || selected?.host || host);
        setMessage(resumable
          ? '已准备继续剩余问题，可点击「启动 Agent」或「续接上次会话」继续处理。'
          : '已准备继续剩余问题，可点击「启动 Agent」继续处理。');
      } else {
        setMessage('已准备继续剩余问题。');
      }
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `剩余问题暂时无法继续：${detail}` : '剩余问题暂时无法继续，请稍后重试。', true);
    } finally {
      busy = false;
      if (ctx.isCurrent?.()) render();
    }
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
  function openIssueDetail(item) {
    const issueId = item?.reviewId || item?.id;
    if (!issueId) return;
    navigate(`/issues/${encodeURIComponent(issueId)}`);
  }
  async function openRelocateForItem(item) {
    const issueId = item?.reviewId || item?.id;
    if (!issueId) return;
    try {
      if (typeof window.stonemarkDesktop?.openVerificationRevision === 'function' && item?.targetRevisionId) {
        await window.stonemarkDesktop.openVerificationRevision({
          reviewId: issueId,
          batchId: selected?.batchId || details?.batchId || undefined,
          revisionId: item.targetRevisionId,
        });
      }
      if (ctx.isCurrent?.()) navigate(`/workbench/annotate?relocate=${encodeURIComponent(issueId)}`);
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `无法打开重新定位工作台：${detail}` : '无法打开重新定位工作台，请稍后重试。', true);
    }
  }
  async function submitClarification(item, { resumeAfter = false } = {}) {
    const issueId = item?.reviewId || item?.id;
    if (!issueId || clarifyingSubmitting.has(issueId)) return;
    const text = String(clarifyDrafts.get(issueId) || '').trim();
    if (!text) {
      setMessage('请先填写具体修改要求或补充说明。', true);
      const entry = viewState?.itemRows?.get(issueId);
      entry?.clarifyInput?.focus?.();
      return;
    }
    if (typeof window.stonemarkDesktop?.commentFeedbackIssue !== 'function') {
      setMessage('当前环境暂不支持写入补充说明。', true);
      return;
    }
    clarifyingSubmitting.add(issueId);
    render();
    try {
      await window.stonemarkDesktop.commentFeedbackIssue(issueId, text);
      if (!ctx.isCurrent?.()) return;
      clarifiedNotes.set(issueId, text);
      clarifyDrafts.delete(issueId);
      expandedClarifyIds.delete(issueId);
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      if (resumeAfter) {
        const currentBatchId = selected?.batchId || details?.batchId || null;
        const currentHost = details?.host || selected?.host || host;
        const activeRun = runs.find((run) => ['starting', 'running', 'waitingApproval', 'stopping'].includes(run.status));
        const resumableRun = !activeRun ? findLatestResumableRun(currentBatchId, currentHost) : null;
        const startFn = apiMethod(['startAIHostRun', 'startAIHost']);
        if (!activeRun && startFn && currentBatchId) {
          toast('补充说明已保存，正在续接 AI 处理剩余问题…');
          clarifyingSubmitting.delete(issueId);
          await startHost(resumableRun ? resumableRun.runId : null);
          return;
        }
        toast('补充说明已保存，请刷新或使用上方交接指令让 AI 续接处理。');
      } else {
        toast('补充说明已保存，可继续补充其他条目或点击上方「续接上次会话 / 启动 Agent」。');
        setMessage('补充说明已保存。AI 下次领取当前批次时，将仅处理剩余待处理问题并读取最新补充说明。');
      }
      await selectBatch(selected.batchId, { silent: true });
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `保存补充说明失败：${detail}` : '保存补充说明失败，请重试。', true);
    } finally {
      clarifyingSubmitting.delete(issueId);
      if (ctx.isCurrent?.()) render();
    }
  }
  async function returnBlockedItemToDraft(item) {
    const issueId = item?.reviewId || item?.id;
    if (!issueId || clarifyingSubmitting.has(issueId)) return;
    if (typeof window.stonemarkDesktop?.returnUnfinishedIssue !== 'function') {
      openIssueDetail(item);
      return;
    }
    const batchId = selected?.batchId || details?.batchId || undefined;
    const draftNote = String(clarifyDrafts.get(issueId) || '').trim();
    const reason = draftNote || '人工将待补充/未完成问题退回待提交池，以便重新编辑或取消。';
    clarifyingSubmitting.add(issueId);
    render();
    try {
      await window.stonemarkDesktop.returnUnfinishedIssue(issueId, reason, batchId);
      if (!ctx.isCurrent?.()) return;
      expandedClarifyIds.delete(issueId);
      clarifyDrafts.delete(issueId);
      clarifiedNotes.delete(issueId);
      window.dispatchEvent(new Event('stonemark:issues-updated'));
      toast('已退回待提交，可在工作台「本次问题」或问题看板中重新编辑或删除。');
      batches = await fetchBatchesList().catch(() => batches);
      await selectBatch(selected.batchId, { silent: true });
    } catch (error) {
      const detail = cleanIpcError(error);
      setMessage(detail ? `退回待提交失败：${detail}` : '退回待提交失败，请稍后重试。', true);
    } finally {
      clarifyingSubmitting.delete(issueId);
      if (ctx.isCurrent?.()) render();
    }
  }

  function buildRunBannerInfo(state, activeRun, latestRun) {
    const hostLabel = hostNames[host] || host || 'Agent';
    if (activeRun) {
      const title = `${runStatusLabels[activeRun.status] || 'Agent 运行中'}（${hostLabel}）`;
      const text = activeRun.message || 'Agent 已启动，等待通过 MCP 领取批次并汇报处理进度。';
      return {
        key: `active|${title}|${text}`,
        node: h('div', { class: 'c-handoff-run-banner c-run-active', role: 'status' }, [
          h('strong', { text: title }),
          h('p', { text }),
        ]),
      };
    }
    if (latestRun && ['failed', 'stopped', 'unknown'].includes(latestRun.status)) {
      const title = `${runStatusLabels[latestRun.status] || 'Agent 任务异常'}（${hostLabel}）`;
      const defaultHint = latestRun.status === 'unknown' && !latestRun.owned
        ? '检测到未由当前窗口托管的 Agent 运行记录。如确认外部 Agent 进程已结束，请点击「确认外部 Agent 已结束」解除当前状态。'
        : 'Agent 未能完成本次批次处理。请检查「配置 Agent 接入」中的可执行文件路径或手动同步绑定，或点击「复制交接指令」在当前对话中继续。';
      const text = latestRun.message || defaultHint;
      return {
        key: `error|${title}|${text}`,
        node: h('div', { class: 'c-handoff-run-banner c-run-error', role: 'alert' }, [
          h('strong', { text: title }),
          h('p', { text }),
        ]),
      };
    }
    if (state === 'queued') {
      const title = '批次已创建，等待 Agent 领取';
      const cliNote = hostDiscovery?.available
        ? `已检测到本机 ${hostLabel} 命令：点击「启动 Agent」可自动开始处理；也可以点击「复制交接指令」直接发给正在使用的 Agent 对话。`
        : `${hostDiscovery?.message || `尚未检测到本机 ${hostLabel} CLI 命令。`}推荐直接点击「复制交接指令」发给当前对话处理，或先前往「配置 Agent 接入」手动同步与指定命令路径。`;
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
      addEvent(run.createdAt || run.startedAt, `${hostNames[run.host] || 'Agent'}：已发起 Agent 启动`);
      if (run.approval?.createdAt || run.approval?.requestedAt || run.approvalAt) {
        addEvent(run.approval?.createdAt || run.approval?.requestedAt || run.approvalAt, '授权：Agent 权限已请求');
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
    const visibleBatches = filteredBatches();
    const nextListKey = visibleBatches.map((b) => `${b.workspaceId || ''}:${b.batchId}`).join('|');
    if (vs.listKey !== nextListKey) {
      vs.listEl.replaceChildren();
      vs.listRows.clear();
      vs.listKey = nextListKey;
      visibleBatches.forEach((batch) => {
        const isSelected = selected?.batchId === batch.batchId;
        const [label, tone] = labelState(batchState(isSelected ? summary : batch, isSelected ? runs : []));
        const count = batch.count || batch.items?.length;
        const projEl = batch.projectName
          ? h('span', { class: 'c-project-tag c-handoff-item-project', title: batch.projectName }, [
            h('span', { class: 'c-project-tag-dot', 'aria-hidden': 'true' }),
            h('span', { text: batch.projectName }),
          ])
          : null;
        const titleEl = h('strong', { text: `${hostNames[batch.host] || batch.host || 'AI'} · ${count || '若干'}条问题` });
        const timeEl = h('span', { class: 'c-muted', text: batch.createdAt ? new Date(batch.createdAt).toLocaleString('zh-CN') : '最近一次交接' });
        const statusSlot = h('span', { class: 'c-handoff-item-status' }, status(label, tone));
        const row = h('button', {
          type: 'button',
          class: `c-handoff-item${isSelected ? ' c-on' : ''}`,
          dataset: { batchItem: batch.batchId, ...(batch.workspaceId ? { batchWorkspace: batch.workspaceId } : {}) },
          onClick: () => void selectBatch(batch.batchId),
        }, [projEl, titleEl, timeEl, statusSlot].filter(Boolean));
        vs.listRows.set(batch.batchId, { row, titleEl, statusSlot, statusKey: `${label}|${tone}` });
        vs.listEl.append(row);
      });
      return;
    }
    visibleBatches.forEach((batch) => {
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
    const startLabel = latestRun?.status === 'failed' ? '重新启动 Agent' : '启动 Agent';
    const currentBatchId = selected?.batchId || details?.batchId || null;
    const currentHost = details?.host || selected?.host || host;
    const resumableRun = canStart ? findLatestResumableRun(currentBatchId, currentHost) : null;
    const unknownRun = runs.find((run) => run?.status === 'unknown' && !run.owned) || null;
    const canConfirmUnknownExit = Boolean(unknownRun && typeof window.stonemarkDesktop?.confirmUnknownAIHostRunExit === 'function');
    const canStop = Boolean(activeRun?.owned && window.stonemarkDesktop?.stopAIHostRun);
    const canContinue = state === 'interrupted';
    const nextKey = [
      canStart ? startLabel : '',
      resumableRun ? resumableRun.runId : '',
      canConfirmUnknownExit ? unknownRun.runId : '',
      busy ? 1 : 0,
      canStop ? activeRun.runId : '',
      canContinue ? 1 : 0,
    ].join('|');
    if (vs.actionsKey === nextKey) return;
    vs.actionsKey = nextKey;
    const buttons = [
      button([iconEl('copy'), h('span', { text: '复制交接指令' })], { tone: 'primary', title: '复制交接指令到剪贴板', onClick: copyInstruction }),
      button([iconEl('settings'), h('span', { text: '配置 Agent 接入' })], { title: '配置本机 Agent 绑定与 MCP 接入', onClick: () => navigate('/settings?tab=ai') }),
    ];
    if (canStart) {
      buttons.push(button([iconEl('play'), h('span', { text: startLabel })], {
        title: startLabel,
        dataset: { handoffStartHost: '' },
        onClick: () => void startHost(null),
        disabled: busy,
      }));
    }
    if (resumableRun) {
      buttons.push(button([iconEl('history'), h('span', { text: '续接上次会话' })], {
        title: '基于上次会话上下文续接处理当前批次',
        dataset: { handoffResumeSession: resumableRun.runId },
        onClick: () => void startHost(resumableRun.runId),
        disabled: busy,
      }));
    }
    if (canConfirmUnknownExit) {
      buttons.push(button([iconEl('check'), h('span', { text: '确认外部 Agent 已结束' })], {
        title: '确认外部 Agent 进程已退出并解除等待确认状态',
        dataset: { handoffConfirmExit: unknownRun.runId },
        onClick: () => void confirmUnknownExit(unknownRun),
        disabled: busy,
      }));
    }
    if (canStop) {
      buttons.push(button([iconEl('stop'), h('span', { text: '停止任务' })], { title: '停止当前 Agent 任务', onClick: async () => {
        try { await window.stonemarkDesktop.stopAIHostRun(activeRun.runId); setMessage('已请求停止 Agent 任务。'); }
        catch (error) { const detail = cleanIpcError(error); setMessage(detail ? `停止任务失败：${detail}` : '停止任务失败，请重试。', true); }
      } }));
    }
    if (canContinue) buttons.push(button([iconEl('play'), h('span', { text: '继续剩余问题' })], { title: '继续处理剩余未完成问题', dataset: { handoffContinueBatch: '' }, onClick: continueBatch, disabled: busy }));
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
    if (vs.bannerKey !== banner.key) {
      vs.bannerKey = banner.key;
      if (banner.node) {
        vs.bannerSlot.hidden = false;
        vs.bannerSlot.replaceChildren(banner.node);
      } else {
        vs.bannerSlot.hidden = true;
        vs.bannerSlot.replaceChildren();
      }
    }
    const alertKey = agentAlert
      ? `${agentAlert.needsReminder}|${agentAlert.targetHost || ''}|${agentAlert.reminderTitle || ''}|${agentAlert.reminderMessage || ''}`
      : 'none';
    if (vs.agentAlertKey !== alertKey) {
      vs.agentAlertKey = alertKey;
      if (!agentAlert) {
        vs.agentAlertSlot.hidden = true;
        vs.agentAlertSlot.replaceChildren();
      } else {
        const currentAlert = agentAlert;
        const alertActions = [];
        if (
          ['target_not_bound', 'target_outdated'].includes(currentAlert.needsReminder)
          && typeof window.stonemarkDesktop?.bindAgent === 'function'
        ) {
          alertActions.push(button('同步并继续启动', {
            size: 'sm',
            tone: 'primary',
            dataset: { handoffSyncAndStart: '' },
            onClick: async () => {
              const res = await window.stonemarkDesktop.bindAgent(currentAlert.targetHost).catch(() => null);
              if (res?.ok) {
                agentAlert = null;
                toast('Agent 绑定已同步', { tone: 'success' });
                await startHost(currentAlert.previousRunId, { skipReadinessCheck: true });
              } else {
                setMessage(res?.error || '同步失败，请前往「设置 → Agent 接入」手动检查。', true);
              }
            },
          }));
        }
        alertActions.push(button('前往设置手动同步', {
          size: 'sm',
          tone: ['no_agent_found', 'target_not_installed'].includes(currentAlert.needsReminder) ? 'primary' : undefined,
          dataset: { handoffOpenAgentSettings: '' },
          onClick: () => navigate('/settings?tab=ai'),
        }));
        alertActions.push(button('知道了', {
          size: 'sm',
          class: 'c-ghost',
          dataset: { handoffDismissAgentAlert: '' },
          onClick: () => {
            agentAlert = null;
            render();
          },
        }));
        vs.agentAlertSlot.hidden = false;
        vs.agentAlertSlot.replaceChildren(h('div', {
          class: 'c-handoff-agent-alert',
          role: 'alert',
          dataset: { handoffAgentAlert: currentAlert.needsReminder },
        }, [
          h('strong', { text: currentAlert.reminderTitle || '未检测到可用的本机 Agent' }),
          h('p', { text: currentAlert.reminderMessage || '请前往「设置 → Agent 接入」手动同步本机 Agent。' }),
          h('div', { class: 'c-handoff-agent-alert-actions' }, alertActions),
        ]));
      }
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

  function buildRowActionButtons(item, issueId, activeRun) {
    const nodes = [];
    if (!issueId) return nodes;
    if (isReadyForReviewItem(item)) {
      nodes.push(button([iconEl('compare'), h('span', { text: '去对比验收' })], {
        size: 'sm',
        class: 'c-handoff-compare-btn',
        title: '打开卷帘对比验收',
        dataset: { compareIssue: issueId },
        onClick: () => openCompareForItem(item),
      }));
      return nodes;
    }
    if (isClarifiableItem(item)) {
      const expanded = expandedClarifyIds.has(issueId);
      const hasClarified = clarifiedNotes.has(issueId);
      const btnText = expanded ? '收起' : (hasClarified ? '继续补充' : '补充说明');
      nodes.push(button([iconEl('edit'), h('span', { text: btnText })], {
        size: 'sm',
        class: 'c-handoff-clarify-btn',
        disabled: Boolean(activeRun),
        title: activeRun ? 'Agent 正在运行，请等待结束后再补充' : '原地补充具体修改要求并续接 Agent 处理',
        dataset: { clarifyIssue: issueId },
        onClick: () => {
          if (expandedClarifyIds.has(issueId)) expandedClarifyIds.delete(issueId);
          else expandedClarifyIds.add(issueId);
          render();
          if (expandedClarifyIds.has(issueId)) {
            viewState?.itemRows?.get(issueId)?.clarifyInput?.focus?.();
          }
        },
      }));
      nodes.push(button(h('span', { text: '查看详情' }), {
        size: 'sm',
        class: 'c-ghost c-handoff-detail-btn',
        dataset: { detailIssue: issueId },
        onClick: () => openIssueDetail(item),
      }));
      return nodes;
    }
    if (isNeedsRelocationItem(item)) {
      nodes.push(button([iconEl('locate'), h('span', { text: '去重新定位' })], {
        size: 'sm',
        class: 'c-handoff-clarify-btn',
        title: '在画布中重新确认目标元素位置',
        dataset: { relocateIssue: issueId },
        onClick: () => void openRelocateForItem(item),
      }));
      nodes.push(button(h('span', { text: '查看详情' }), {
        size: 'sm',
        class: 'c-ghost c-handoff-detail-btn',
        dataset: { detailIssue: issueId },
        onClick: () => openIssueDetail(item),
      }));
      return nodes;
    }
    if (isWaitingRevisionItem(item)) {
      nodes.push(button([iconEl('clock'), h('span', { text: '去关联修订' })], {
        size: 'sm',
        class: 'c-handoff-clarify-btn',
        title: '前往问题详情人工关联修订版本',
        dataset: { linkRevisionIssue: issueId },
        onClick: () => openIssueDetail(item),
      }));
      return nodes;
    }
    nodes.push(button(h('span', { text: '查看详情' }), {
      size: 'sm',
      class: 'c-ghost c-handoff-detail-btn',
      dataset: { detailIssue: issueId },
      onClick: () => openIssueDetail(item),
    }));
    return nodes;
  }

  function syncClarifyPanelInto(entry, item, issueId, activeRun) {
    const canClarify = Boolean(issueId && isClarifiableItem(item));
    const expanded = canClarify && expandedClarifyIds.has(issueId);
    const clarifiedText = issueId ? (clarifiedNotes.get(issueId) || '') : '';
    const isSubmitting = issueId ? clarifyingSubmitting.has(issueId) : false;

    if (clarifiedText && !expanded) {
      entry.clarifiedBannerEl.hidden = false;
      entry.clarifiedBannerEl.textContent = `已补充说明：${clarifiedText}`;
    } else {
      entry.clarifiedBannerEl.hidden = true;
      entry.clarifiedBannerEl.textContent = '';
    }

    if (!expanded) {
      entry.clarifySlot.hidden = true;
      entry.clarifyPanelOpen = false;
      return;
    }

    entry.clarifySlot.hidden = false;
    if (!entry.clarifyPanelOpen) {
      entry.clarifyPanelOpen = true;
      const input = h('textarea', {
        class: 'c-input c-handoff-clarify-input',
        rows: 3,
        placeholder: '请补充具体修改要求（例如需要增删的字段、目标样式或交互预期），AI 续接时将按此说明处理…',
        'aria-label': '补充修改说明',
        dataset: { clarifyInput: issueId },
        value: clarifyDrafts.get(issueId) || '',
        oninput: (event) => {
          clarifyDrafts.set(issueId, event.target.value);
        },
        onkeydown: (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void submitClarification(item, { resumeAfter: true });
          }
        },
      });
      const saveResumeBtn = button([iconEl('play'), h('span', { text: '保存并续接 AI' })], {
        tone: 'primary',
        size: 'sm',
        dataset: { clarifySaveResume: issueId },
        onClick: () => void submitClarification(item, { resumeAfter: true }),
      });
      const saveOnlyBtn = button(h('span', { text: '仅保存说明' }), {
        size: 'sm',
        dataset: { clarifySaveOnly: issueId },
        onClick: () => void submitClarification(item, { resumeAfter: false }),
      });
      const returnBtn = button(h('span', { text: '退回待提交（重编/删除）' }), {
        size: 'sm',
        class: 'c-ghost c-handoff-return-btn',
        title: '不再在当前批次续跑，将该问题退回工作台待提交清单，可重新编辑描述或删除',
        dataset: { returnUnfinished: issueId },
        onClick: () => void returnBlockedItemToDraft(item),
      });
      const panel = h('div', { class: 'c-handoff-clarify-panel', dataset: { clarifyPanel: issueId } }, [
        clarifiedText
          ? h('p', { class: 'c-handoff-clarified-note', text: `上次已补充：${clarifiedText}` })
          : null,
        input,
        h('div', { class: 'c-handoff-clarify-actions' }, [
          saveResumeBtn,
          saveOnlyBtn,
          returnBtn,
        ]),
      ].filter(Boolean));
      entry.clarifyInput = input;
      entry.clarifyButtons = [saveResumeBtn, saveOnlyBtn, returnBtn];
      entry.clarifySlot.replaceChildren(panel);
    }

    const disabled = Boolean(isSubmitting || busy || activeRun);
    if (entry.clarifyInput) entry.clarifyInput.disabled = disabled;
    for (const btn of entry.clarifyButtons || []) btn.disabled = disabled;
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
        const issueId = item.reviewId || item.id || '';
        const [label, tone] = itemStatus(item);
        const noteText = item.report?.note || (activeRun ? 'Agent 已启动，等待领取并处理' : '等待 Agent 领取并回报');
        const titleEl = h('strong', { text: item.title || item.draft?.fields?.expected || '问题' });
        const noteEl = h('p', { class: 'c-muted', text: noteText });
        const clarifiedBannerEl = h('p', { class: 'c-handoff-clarified-note', hidden: true });
        const statusSlot = h('span', { class: 'c-handoff-row-status' }, status(label, tone));
        const revId = item.reviewRevisionId || item.targetRevisionId || item.report?.revisionId || '';
        const revSlot = h('span', { class: 'c-handoff-rev-chip', hidden: !revId }, revId ? [iconEl('clock', { size: 12 }), h('span', { text: formatRevisionLabel(revId) })] : []);
        const compareSlot = h('span', { class: 'c-handoff-row-action' }, buildRowActionButtons(item, issueId, activeRun));
        const rowEnd = h('div', { class: 'c-handoff-row-end' }, [revSlot, statusSlot, compareSlot]);
        const rowMain = h('div', { class: 'c-handoff-row-main' }, [
          h('span', { class: 'c-step-no', text: String(index + 1) }),
          h('div', { class: 'c-grow' }, [titleEl, noteEl, clarifiedBannerEl]),
          rowEnd,
        ]);
        const clarifySlot = h('div', { class: 'c-handoff-clarify-slot', hidden: true });
        const rowEl = h('article', {
          class: `c-handoff-row${isBlockedClarificationItem(item) && !clarifiedNotes.has(issueId) ? ' c-is-blocked' : ''}`,
          dataset: { handoffItem: key },
        }, [rowMain, clarifySlot]);
        const actionKey = `${rawItemStatus(item)}|${item?.report?.result || ''}|${issueId}|${revId}|${expandedClarifyIds.has(issueId) ? 1 : 0}|${clarifiedNotes.has(issueId) ? 1 : 0}|${activeRun ? 1 : 0}`;
        const entry = {
          rowEl,
          titleEl,
          noteEl,
          clarifiedBannerEl,
          revSlot,
          revKey: revId,
          statusSlot,
          statusKey: `${label}|${tone}`,
          compareSlot,
          compareKey: actionKey,
          clarifySlot,
          clarifyPanelOpen: false,
          clarifyInput: null,
          clarifyButtons: [],
        };
        syncClarifyPanelInto(entry, item, issueId, activeRun);
        vs.itemRows.set(key, entry);
        vs.itemsListEl.append(rowEl);
      });
      return;
    }
    items.forEach((item, index) => {
      const key = nextKeys[index];
      const entry = vs.itemRows.get(key);
      if (!entry) return;
      const issueId = item.reviewId || item.id || '';
      entry.rowEl.classList.toggle('c-is-blocked', Boolean(isBlockedClarificationItem(item) && !clarifiedNotes.has(issueId)));
      const nextTitle = item.title || item.draft?.fields?.expected || '问题';
      if (entry.titleEl.textContent !== nextTitle) entry.titleEl.textContent = nextTitle;
      const nextNote = item.report?.note || (activeRun ? 'Agent 已启动，等待领取并处理' : '等待 Agent 领取并回报');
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
      const nextActionKey = `${rawItemStatus(item)}|${item?.report?.result || ''}|${issueId}|${revId}|${expandedClarifyIds.has(issueId) ? 1 : 0}|${clarifiedNotes.has(issueId) ? 1 : 0}|${activeRun ? 1 : 0}`;
      if (entry.compareKey !== nextActionKey) {
        entry.compareKey = nextActionKey;
        entry.compareSlot.replaceChildren(...buildRowActionButtons(item, issueId, activeRun));
      }
      syncClarifyPanelInto(entry, item, issueId, activeRun);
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
    const projectLabel = selected?.projectName || availableProjects.find((p) => p.workspaceId === (selected?.workspaceId || workspaceId))?.projectName || '';
    const nextSubtitle = projectLabel ? `${projectLabel} · 本机交接会话` : '本机交接会话';
    if (vs.detailSubtitleEl && vs.detailSubtitleEl.textContent !== nextSubtitle) vs.detailSubtitleEl.textContent = nextSubtitle;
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

  function render() {
    syncToolbar();
    if (!isGlobalCapable && !workspaceId) {
      viewState = null;
      const projectButtons = availableProjects.slice(0, 4).map((proj) => button(proj.projectName || proj.name || proj.workspaceId, {
        onClick: async () => {
          if (typeof window.stonemarkDesktop?.openRegistered !== 'function') {
            navigate('/projects');
            return;
          }
          try {
            await window.stonemarkDesktop.openRegistered(proj.workspaceId);
            if (!ctx.isCurrent?.()) return;
            workspaceId = currentWorkspace() || proj.workspaceId;
            await load();
          } catch {
            setMessage('打开项目失败，请前往项目列表重试。', true);
          }
        },
      }));
      const guide = h('div', { class: 'c-quiet-empty-stage', dataset: { quietEmptyStage: 'handoff' } }, [
        quietEmpty({
          icon: 'sparkles',
          title: '尚未选择要打开的原型项目',
          description: availableProjects.length
            ? '选择一个原型项目即可查看或启动 AI 协同交接任务。'
            : '从项目列表中选择一个原型项目后，即可打包问题交给 AI 并追踪修复进度。',
          actions: [
            ...projectButtons,
            button('返回项目列表', {
              tone: 'primary',
              dataset: { emptyGoProjects: '' },
              onClick: () => navigate('/projects'),
            }),
          ],
          dataset: { quietEmpty: 'handoff' },
        }),
      ]);
      content.replaceChildren(guide, message);
      return;
    }
    if (!batches.length) {
      viewState = null;
      content.replaceChildren(empty('还没有交给 AI 的问题。请在问题看板或工作台选择问题后再开始交接。', button('返回问题看板', { tone: 'primary', onClick: () => navigate('/board') })), message);
      return;
    }
    const visibleBatches = filteredBatches();
    if (!visibleBatches.length) {
      viewState = null;
      content.replaceChildren(empty('当前项目或 AI 工具筛选条件下暂无交接记录。', button('重置筛选', {
        tone: 'primary',
        dataset: { handoffResetFilter: '' },
        onClick: () => {
          selectedProjectFilter = '';
          selectedHostFilter = '';
          void syncSelectionToFilter();
        },
      })), message);
      return;
    }
    const currentBatchId = selected?.batchId || visibleBatches[0]?.batchId || null;
    if (viewState && viewState.batchId === currentBatchId && viewState.layoutEl.isConnected) {
      patchCurrentBatch(viewState);
      return;
    }
    const summary = details || selected;
    const listEl = h('aside', { class: 'c-handoff-list', 'aria-label': '交接记录' });
    const mainEl = h('main', { class: 'c-handoff-detail' });
    const detailTitleEl = h('h2', { text: `${hostNames[summary?.host] || summary?.host || 'AI'} 交接` });
    const detailSubtitleEl = h('p', { class: 'c-muted', text: '本机交接会话' });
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
    const agentAlertSlot = h('div', { class: 'c-handoff-agent-alert-slot', hidden: true });
    const bannerSlot = h('div', { class: 'c-handoff-banner-slot', hidden: true });
    const instructionWrap = h('div', { class: 'c-handoff-instruction-wrap', hidden: true });
    const overviewCard = card([
      h('div', { class: 'c-handoff-detail-head' }, [
        h('div', {}, [detailTitleEl, detailSubtitleEl]),
        h('span', { class: 'c-grow' }),
        detailStatusSlot,
      ]),
      progressEl,
      actionsEl,
      agentAlertSlot,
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
      detailSubtitleEl,
      detailStatusSlot,
      detailStatusKey: '',
      progressEl,
      progressLabelEl,
      progressPctEl,
      progressFillEl,
      actionsEl,
      actionsKey: '',
      agentAlertSlot,
      agentAlertKey: '',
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
  ctx.cleanup?.(() => { unsubscribe?.(); if (pollTimer) clearInterval(pollTimer); projectSelectDropdown.destroy?.(); });
  await load();
}
