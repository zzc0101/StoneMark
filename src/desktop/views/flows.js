import { h, button, card, quietEmpty, status, promptDialog, confirmDialog, toast, enhanceSelect } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { formatRevisionLabel, formatProjectDisplayName } from '../ui/labels.js';
import { isEnglish, onLocaleChange } from '../ui/i18n.js';
import { describeStep } from './recording.js';

export { describeStep };

const labels = { saved: '已保存', draft: '草稿' };
const replayLabels = { passed: '通过', failed: '失败', stopped: '已停止', running: '回放中', paused: '已暂停' };
const VARIABLE_PATTERN = /\{\{([^{}]*)\}\}/g;
const VARIABLE_KEY = /^\p{L}[\p{L}\p{N}_.-]{0,63}$/u;

export function extractFlowVariables(flow) {
  const names = [];
  const seen = new Set();
  for (const step of flow?.steps || []) {
    const fields = [step?.value, step?.expected?.text, step?.expected?.value].filter((item) => typeof item === 'string');
    for (const raw of fields) {
      for (const match of raw.matchAll(VARIABLE_PATTERN)) {
        const name = String(match[1] || '').trim();
        if (!name || !VARIABLE_KEY.test(name) || seen.has(name)) continue;
        seen.add(name);
        names.push(name);
      }
    }
  }
  return names;
}

function readRememberedVariables(flowId) {
  try {
    const raw = localStorage.getItem(`stonemark.flowVars.${flowId}`);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeRememberedVariables(flowId, values) {
  try {
    localStorage.setItem(`stonemark.flowVars.${flowId}`, JSON.stringify(values));
  } catch { /* ignore */ }
}

function readHiddenFlowIds(workspaceId) {
  if (!workspaceId) return new Set();
  try {
    const raw = localStorage.getItem(`stonemark.deletedFlows.${workspaceId}`);
    const list = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

function addHiddenFlowId(workspaceId, flowId) {
  if (!workspaceId || !flowId) return;
  const ids = readHiddenFlowIds(workspaceId);
  ids.add(flowId);
  try {
    localStorage.setItem(`stonemark.deletedFlows.${workspaceId}`, JSON.stringify([...ids]));
  } catch { /* ignore */ }
}

function openVariablesDialog(flow, varNames, modeLabel) {
  return new Promise((resolve) => {
    const host = document.querySelector('.c-ui') || document.body;
    const remembered = readRememberedVariables(flow.flowId);
    const dialog = h('dialog', { class: 'c-prompt-dialog c-var-dialog c-dialog-unified', 'aria-label': '填写流程运行变量' });
    const inputs = new Map();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(result);
    };

    const fields = varNames.map((name) => {
      const input = h('input', {
        class: 'c-input',
        type: 'text',
        value: typeof remembered[name] === 'string' ? remembered[name] : '',
        placeholder: `输入 {{${name}}} 的值`,
        autocomplete: 'off',
        dataset: { flowVarInput: name },
      });
      inputs.set(name, input);
      return h('label', { class: 'c-prompt-label c-var-field' }, [
        h('span', { text: `{{${name}}}` }),
        input,
      ]);
    });

    const cancelBtn = button('取消', { onClick: () => finish(null) });
    const submitBtn = button(`开始${modeLabel}`, { tone: 'primary', type: 'submit', dataset: { flowVarSubmit: '' } });
    const form = h('form', {
      class: 'c-prompt-form c-var-form',
      onSubmit: (event) => {
        event.preventDefault();
        const values = {};
        for (const name of varNames) {
          values[name] = inputs.get(name)?.value ?? '';
        }
        writeRememberedVariables(flow.flowId, values);
        finish(values);
      },
    }, [
      h('h2', { text: '填写模板变量后运行' }),
      h('p', { class: 'c-muted', text: `流程「${flow.name}」包含 ${varNames.length} 个模板变量，已自动预填上次运行值。` }),
      ...fields,
      h('div', { class: 'c-prompt-actions' }, [cancelBtn, submitBtn]),
    ]);

    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(null);
    });
    dialog.append(form);
    host.append(dialog);
    dialog.showModal();
    const firstInput = inputs.get(varNames[0]);
    firstInput?.focus?.();
    firstInput?.select?.();
  });
}

function sanitizeStepsForSave(flow) {
  const durationMs = Math.max(0, Number(flow.durationMs) || 0);
  return (flow.steps || []).map((step) => {
    const clean = {
      kind: step.kind,
      pageId: step.pageId || flow.entryPageId,
      stepId: step.stepId || `step-${globalThis.crypto?.randomUUID?.().slice(0, 8) || Date.now()}`,
      offsetMs: Math.min(durationMs, Math.max(0, Number(step.offsetMs) || 0)),
    };
    if (step.target !== undefined) clean.target = step.target;
    if (step.value !== undefined) clean.value = step.kind === 'wait' ? String(step.value).trim() : String(step.value);
    if (step.expected !== undefined) clean.expected = step.expected;
    if (step.locator !== undefined) clean.locator = step.locator;
    if (step.evidenceIds !== undefined) clean.evidenceIds = step.evidenceIds;
    if (step.note !== undefined && String(step.note).trim()) clean.note = String(step.note).trim();
    return clean;
  });
}

export async function mountFlows(root, params = {}, ctx = {}) {
  const desktop = window.stonemarkDesktop;
  const isGlobalCapable = typeof desktop?.listGlobalFlows === 'function';
  const snapInit = window.stonemarkViewBridge?.snapshot?.() || {};
  const initWorkspaceId = snapInit.workspaceId || '';
  const hasSingleWorkspace = Boolean(snapInit.context?.kind === 'workspace' && initWorkspaceId);

  let projects = [];
  let selectedWorkspaceId = ctx.search?.get?.('workspace') || params?.workspaceId || '';
  let flows = [];
  let runs = [];
  let loadError = '';
  let hasAnyProject = isGlobalCapable ? false : hasSingleWorkspace;
  const revisionCache = new Map();
  let revisions = [];
  let latestRevisionId = '';
  let baselineRevisionId = snapInit.history?.baseline?.revisionId || '';
  let selectedRevision = '';
  let selected = null;
  let currentRun = null;
  let viewedRunId = null;
  let editingFlow = null;
  let savingEdit = false;
  let pace = 'observe';
  const evidenceCache = new Map();

  const ensureWorkspaceActive = async (targetWorkspaceId) => {
    if (!targetWorkspaceId) return true;
    const currentWid = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    if (currentWid === targetWorkspaceId) return true;
    if (typeof desktop?.openRegistered !== 'function') return true;
    const opened = await desktop.openRegistered(targetWorkspaceId);
    if (opened) {
      await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
    }
    return true;
  };

  const flowProjectName = (flow) => {
    const raw = flow?.projectName
      || projects.find((p) => p.workspaceId === flow?.workspaceId)?.projectName
      || projects.find((p) => p.workspaceId === flow?.workspaceId)?.name
      || '';
    return raw ? formatProjectDisplayName(raw) : '';
  };

  const page = h('div', { class: 'c-flows-page' });
  let activeRevDropdown = null;
  const projectFilter = h('select', {
    class: 'c-input c-project-filter-select',
    'aria-label': '按项目筛选流程',
    dataset: { flowsProjectFilter: '' },
    hidden: !isGlobalCapable,
    onchange: (event) => {
      selectedWorkspaceId = event.target.value || '';
      editingFlow = null;
      viewedRunId = null;
      render();
    },
  });
  const projectFilterDropdown = enhanceSelect(projectFilter, {
    size: 'md',
    className: 'c-project-filter-dropdown',
    tooltip: '按所属项目筛选交互流程',
  });

  const handleRecordNew = async () => {
    if (isGlobalCapable) {
      const targetWid = selectedWorkspaceId || (projects.length === 1 ? projects[0].workspaceId : '');
      if (!targetWid) {
        if (!projects.length) {
          navigate('/projects');
          return;
        }
        toast('当前为全部项目视角，请先在上方筛选目标项目后再新建录制。');
        projectFilterDropdown.focus?.();
        return;
      }
      try {
        await ensureWorkspaceActive(targetWid);
      } catch {
        toast('切换到目标项目失败，请检查项目目录是否可用。', { tone: 'error' });
        return;
      }
    }
    navigate('/workbench/record');
  };

  const recordNewBtn = button([iconEl('plus'), h('span', { text: '录制新流程' })], {
    tone: 'primary',
    title: '打开画布录制一条新的可回放交互流程',
    dataset: { flowsRecordNew: '' },
    onClick: () => void handleRecordNew(),
  });
  const headActions = h('div', { class: 'c-actions' }, [
    projectFilterDropdown,
    recordNewBtn,
  ]);
  const head = h('header', { class: 'c-page-head c-action-head c-flows-head' }, [
    h('h1', { text: '交互流程' }),
    headActions,
  ]);
  page.append(head);
  const content = h('section', { class: 'c-flows-content' });
  page.append(content);
  root.replaceChildren(page);

  function syncProjectFilter() {
    if (!isGlobalCapable) {
      projectFilter.hidden = true;
      projectFilterDropdown.sync();
      return;
    }
    projectFilter.hidden = false;
    const validIds = new Set(projects.map((p) => p.workspaceId));
    if (selectedWorkspaceId && validIds.size > 0 && !validIds.has(selectedWorkspaceId)) {
      selectedWorkspaceId = '';
    }
    const opts = [
      h('option', { value: '', text: `全部项目（${projects.length}）`, selected: !selectedWorkspaceId }),
      ...projects.map((proj) => {
        const display = formatProjectDisplayName(proj.projectName || proj.name || '未命名项目');
        return h('option', { value: proj.workspaceId, text: display, selected: proj.workspaceId === selectedWorkspaceId });
      }),
    ];
    projectFilter.replaceChildren(...opts);
    projectFilter.value = selectedWorkspaceId;
    projectFilterDropdown.sync();
  }

  async function ensureRevisionsLoaded(targetWid) {
    if (!targetWid || typeof desktop?.revisionHistory !== 'function') {
      revisions = [];
      latestRevisionId = '';
      baselineRevisionId = '';
      selectedRevision = '';
      return;
    }
    if (revisionCache.has(targetWid)) {
      const cached = revisionCache.get(targetWid);
      revisions = cached.revisions;
      latestRevisionId = cached.latestRevisionId;
      baselineRevisionId = cached.baselineRevisionId;
      if (!revisions.some((r) => r.revisionId === selectedRevision)) {
        selectedRevision = latestRevisionId || revisions[0]?.revisionId || '';
      }
      return;
    }
    try {
      const hist = await desktop.revisionHistory(targetWid, 0).catch(() => null);
      if (!ctx.isCurrent?.()) return;
      const revList = hist?.revisions || [];
      const latest = hist?.latestRevisionId || revList[0]?.revisionId || '';
      const baseline = hist?.baseline?.revisionId || '';
      revisionCache.set(targetWid, { revisions: revList, latestRevisionId: latest, baselineRevisionId: baseline });
      if (selected && (selected.workspaceId || initWorkspaceId) === targetWid) {
        revisions = revList;
        latestRevisionId = latest;
        baselineRevisionId = baseline;
        selectedRevision = (window.stonemarkViewBridge?.snapshot?.()?.workspaceId === targetWid
          ? window.stonemarkViewBridge?.snapshot?.()?.preview?.revisionId
          : '') || latest || '';
        render();
      }
    } catch { /* ignore */ }
  }

  function buildEmptyFlowsFrame() {
    const emptyActions = selectedWorkspaceId
      ? [
        button('查看全部项目', {
          size: 'sm',
          onClick: () => {
            selectedWorkspaceId = '';
            render();
          },
        }),
      ]
      : null;
    return h('div', { class: 'c-flows-empty-frame', dataset: { flowsEmptyFrame: '' } }, [
      h('div', { class: 'c-flows-empty-head', role: 'row' }, [
        h('span', { text: '流程名称' }),
        h('span', { text: '所属项目' }),
        h('span', { text: '步骤数' }),
        h('span', { text: '最近回放' }),
        h('span', { text: '状态' }),
      ]),
      h('div', { class: 'c-flows-empty-body' }, [
        quietEmpty({
          icon: 'flows',
          title: '暂无录制流程',
          description: '进入任意项目的工作台，点击底部「录制」即可创建可回放的交互流程。',
          actions: emptyActions,
          link: {
            label: '前往项目列表 →',
            dataset: { quietEmptyLink: 'projects' },
            onClick: () => navigate('/projects'),
          },
          dataset: { quietEmpty: 'flows' },
        }),
      ]),
    ]);
  }

  function renderLoadError() {
    headActions.hidden = true;
    content.replaceChildren(h('div', { class: 'c-empty c-error-card', role: 'alert', dataset: { flowsLoadError: '' } }, [
      h('h2', { text: '交互流程读取失败' }),
      h('p', { text: loadError || '工作区服务暂不可用，请重新加载或查看服务诊断。' }),
      h('div', { class: 'c-actions' }, [
        button([iconEl('refresh'), h('span', { text: '重新加载' })], {
          tone: 'primary',
          dataset: { flowsRetry: '' },
          onClick: async () => {
            const retryFn = desktop?.retryConnection || desktop?.retry;
            if (typeof retryFn === 'function') {
              try { await retryFn(); } catch { /* ignore */ }
            }
            await loadAll();
          },
        }),
        button([iconEl('settings'), h('span', { text: '查看服务诊断' })], {
          dataset: { flowsDiagnostics: '' },
          onClick: () => navigate('/settings?tab=diagnostics'),
        }),
      ]),
    ]));
  }

  if (!isGlobalCapable && !hasSingleWorkspace) {
    syncProjectFilter();
    content.replaceChildren(buildEmptyFlowsFrame());
    return;
  }

  const catalog = () => {
    const snap = window.stonemarkViewBridge?.snapshot?.();
    if (!selected?.workspaceId || snap?.workspaceId === selected.workspaceId) {
      return snap?.index || snapInit.index || {};
    }
    return {};
  };

  async function loadAll() {
    loadError = '';
    content.replaceChildren(h('div', { class: 'c-loading', role: 'status', text: '正在加载交互流程…' }));
    try {
      if (isGlobalCapable) {
        const res = await desktop.listGlobalFlows();
        if (!ctx.isCurrent?.()) return;
        if (res?.serviceError) {
          loadError = String(res.serviceError);
          projects = Array.isArray(res.projects) ? res.projects : [];
          flows = [];
          runs = [];
          hasAnyProject = projects.length > 0;
          if (!hasAnyProject) {
            renderLoadError();
            return;
          }
        } else {
          projects = Array.isArray(res?.projects) ? res.projects : [];
          const rawFlows = Array.isArray(res?.flows) ? res.flows : [];
          flows = rawFlows.filter((item) => !readHiddenFlowIds(item.workspaceId).has(item.flowId));
          runs = Array.isArray(res?.runs) ? res.runs : [];
          hasAnyProject = projects.length > 0 || flows.length > 0;
        }
        syncProjectFilter();
        headActions.hidden = false;
        const visible = visibleFlows();
        selected = visible[0] || null;
        if (selected?.workspaceId) void ensureRevisionsLoaded(selected.workspaceId);
        render();
        return;
      }

      if (initWorkspaceId && desktop?.revisionHistory) {
        const hist = await desktop.revisionHistory(initWorkspaceId, 0).catch(() => null);
        revisions = hist?.revisions || [];
        latestRevisionId = hist?.latestRevisionId || revisions[0]?.revisionId || '';
        baselineRevisionId = hist?.baseline?.revisionId || baselineRevisionId;
        selectedRevision = snapInit.preview?.revisionId || latestRevisionId || '';
        revisionCache.set(initWorkspaceId, { revisions, latestRevisionId, baselineRevisionId });
      }
      const hiddenIds = readHiddenFlowIds(initWorkspaceId);
      const nextFlows = [];
      let offset = 0;
      do {
        const result = await desktop.listRecordedFlows(offset);
        for (const item of result.items || []) {
          if (!hiddenIds.has(item.flowId)) nextFlows.push(item);
        }
        offset = result.nextOffset;
      } while (offset != null);
      const allRuns = [];
      for (const flow of nextFlows) {
        let runOffset = 0;
        do {
          const result = await desktop.listReplayRuns(flow.flowId, runOffset);
          allRuns.push(...(result.items || []));
          runOffset = result.nextOffset;
        } while (runOffset != null);
      }
      if (!ctx.isCurrent?.()) return;
      flows = nextFlows;
      runs = allRuns;
      selected = flows[0] || null;
      render();
    } catch (err) {
      if (!ctx.isCurrent?.()) return;
      if (isGlobalCapable) {
        loadError = String(err?.message || '流程读取失败，请确认工作区服务可用后重试。');
        renderLoadError();
      } else {
        content.replaceChildren(h('p', { class: 'c-error', role: 'alert', text: '流程读取失败。请确认工作区服务可用后重试。' }));
      }
    }
  }

  function visibleFlows() {
    if (!selectedWorkspaceId) return flows;
    return flows.filter((item) => item.workspaceId === selectedWorkspaceId);
  }

  function makeInsertedStep(kind, flow, insertIndex, extra = {}) {
    const refStep = flow.steps[Math.max(0, insertIndex - 1)] || flow.steps[insertIndex];
    const pageId = refStep?.pageId || flow.entryPageId;
    const offsetMs = Math.min(flow.durationMs ?? 0, Math.max(0, Number(refStep?.offsetMs) || 0));
    const stepId = `step-${globalThis.crypto?.randomUUID?.().slice(0, 8) || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`}`;
    if (kind === 'wait') {
      return { kind: 'wait', pageId, stepId, offsetMs, value: String(extra.ms ?? 1000), note: `等待 ${extra.ms ?? 1000} ms` };
    }
    return {
      kind: 'check',
      pageId,
      stepId,
      offsetMs,
      expected: { visible: true, text: extra.text || '' },
      note: extra.text ? `检查文本：${extra.text}` : undefined,
    };
  }

  function buildInsertGap(flow, insertIndex) {
    return h('li', { class: 'c-step-insert-gap' }, [
      button([iconEl('plus'), h('span', { text: '等待' })], {
        size: 'sm',
        title: '在此处插入固定等待时长步骤',
        dataset: { insertWaitAt: String(insertIndex) },
        onClick: () => {
          flow.steps.splice(insertIndex, 0, makeInsertedStep('wait', flow, insertIndex, { ms: 1000 }));
          render();
        },
      }),
      button([iconEl('plus'), h('span', { text: '检查点' })], {
        size: 'sm',
        title: '在此处插入页面文本检查点',
        dataset: { insertCheckAt: String(insertIndex) },
        onClick: async () => {
          const text = await promptDialog({
            title: '插入页面检查点',
            description: '回放至此步骤时，校验页面中是否包含期望文字（支持 {{变量名}}）。',
            label: '期望出现的文字',
            placeholder: '例如：保存成功 / {{statusText}}',
            confirmText: '插入检查点',
          });
          if (!text?.trim()) return;
          flow.steps.splice(insertIndex, 0, makeInsertedStep('check', flow, insertIndex, { text: text.trim() }));
          render();
        },
      }),
    ]);
  }

  function renderProgress(activeRun, totalSteps) {
    if (!activeRun || totalSteps <= 0) return null;
    const done = Math.min(totalSteps, activeRun.results?.length || 0);
    const pct = Math.round((done / totalSteps) * 100);
    const stateLabel = replayLabels[activeRun.status] || '已运行';
    const isRunning = activeRun.status === 'running' || activeRun.status === 'paused';
    const currentText = isRunning
      ? `正在执行第 ${Math.min(totalSteps, (activeRun.nextStepIndex ?? done) + 1)} / ${totalSteps} 步 · ${stateLabel}`
      : `已完成 ${done} / ${totalSteps} 步 · ${stateLabel}`;
    return h('div', { class: 'c-replay-progress', dataset: { replayStatus: activeRun.status } }, [
      h('div', { class: 'c-replay-progress-text' }, [
        h('span', { text: currentText }),
        h('span', { class: 'c-muted', text: `${pct}%` }),
      ]),
      h('div', { class: 'c-replay-progress-track' }, [
        h('div', {
          class: `c-replay-progress-bar${activeRun.status === 'failed' ? ' c-bar-fail' : ''}`,
          style: { width: `${pct}%` },
        }),
      ]),
    ]);
  }

  function render() {
    activeRevDropdown?.destroy?.();
    activeRevDropdown = null;
    syncProjectFilter();
    content.replaceChildren();
    const listItems = visibleFlows();
    if (!listItems.length) {
      content.append(buildEmptyFlowsFrame());
      return;
    }
    if (!selected || !listItems.some((f) => f.flowId === selected.flowId)) {
      selected = listItems[0];
      editingFlow = null;
      viewedRunId = null;
      if (selected?.workspaceId) void ensureRevisionsLoaded(selected.workspaceId);
    }

    const list = h('aside', { class: 'c-flow-list', 'aria-label': '流程列表' });
    for (const flow of listItems) {
      const lastRun = runs.find((item) => item.flow?.flowId === flow.flowId);
      const projName = flowProjectName(flow);
      const item = h('button', {
        class: `c-flow-item${selected?.flowId === flow.flowId ? ' c-on' : ''}`,
        type: 'button',
        'aria-pressed': String(selected?.flowId === flow.flowId),
        dataset: { flowId: flow.flowId, ...(flow.workspaceId ? { workspaceId: flow.workspaceId } : {}) },
        onClick: () => {
          selected = flow;
          editingFlow = null;
          viewedRunId = null;
          if (flow.workspaceId) void ensureRevisionsLoaded(flow.workspaceId);
          render();
        },
      });
      if (projName) {
        item.append(h('span', { class: 'c-project-tag c-flow-project-tag' }, [
          h('span', { class: 'c-project-tag-dot', 'aria-hidden': 'true' }),
          h('span', { text: projName }),
        ]));
      }
      item.append(
        h('strong', { text: flow.name }),
        h('span', { class: 'c-muted', text: `${flow.steps.length} 步 · ${labels[flow.status] || '流程'}` }),
      );
      const lastStatus = lastRun?.status || flow.lastRunStatus || null;
      item.append(lastStatus
        ? status(replayLabels[lastStatus] || '已运行', lastStatus === 'failed' ? 'draft' : lastStatus === 'passed' ? 'done' : 'ai')
        : h('span', { class: 'c-muted', text: '尚未回放' }));
      list.append(item);
    }

    const isEditing = Boolean(editingFlow && editingFlow.flowId === selected.flowId);
    const main = h('main', { class: `c-flow-detail${isEditing ? ' c-flow-editing' : ''}` });
    const flowRuns = runs.filter((item) => item.flow?.flowId === selected.flowId);
    const liveRunForSelected = currentRun && currentRun.flow?.flowId === selected.flowId ? currentRun : null;
    const isLiveActive = Boolean(liveRunForSelected && ['running', 'paused'].includes(liveRunForSelected.status));
    const viewedRun = viewedRunId ? flowRuns.find((item) => item.runId === viewedRunId) || null : null;
    const activeRun = viewedRun || liveRunForSelected || flowRuns[0] || null;
    const isViewingHistory = Boolean(viewedRun && (!liveRunForSelected || viewedRun.runId !== liveRunForSelected.runId) && viewedRun.runId !== flowRuns[0]?.runId);

    const revSelect = (!isEditing && !isLiveActive && revisions.length)
      ? (() => {
        const rawRevSelect = h('select', {
          class: 'c-wb-select',
          'aria-label': '回放目标版本',
          onChange: (event) => { selectedRevision = event.target.value; },
        }, revisions.map((r) => h('option', {
          value: r.revisionId,
          text: formatRevisionLabel(r.revisionId, {
            isBaseline: r.revisionId === baselineRevisionId,
            isLatest: r.revisionId === latestRevisionId && revisions.length > 1,
          }),
          selected: r.revisionId === selectedRevision,
        })));
        rawRevSelect.value = selectedRevision || revisions[0]?.revisionId || '';
        activeRevDropdown = enhanceSelect(rawRevSelect, {
          size: 'md',
          icon: 'clock',
          className: 'c-flow-rev-dropdown',
          tooltip: '选择要回放验证的原型版本',
        });
        return activeRevDropdown;
      })()
      : null;

    const paceSeg = h('div', { class: 'c-pace-seg', role: 'group', 'aria-label': '回放节奏' }, [
      h('button', {
        type: 'button',
        text: '快速',
        'data-tooltip': '无额外间隔快速连续执行全部步骤',
        'aria-pressed': String(pace === 'fast'),
        dataset: { replayPace: 'fast' },
        onclick: () => { pace = 'fast'; render(); },
      }),
      h('button', {
        type: 'button',
        text: '观察 600ms',
        'data-tooltip': '每步间隔 600ms，便于观察页面交互变化',
        'aria-pressed': String(pace === 'observe'),
        dataset: { replayPace: 'observe' },
        onclick: () => { pace = 'observe'; render(); },
      }),
    ]);

    const canReplay = Boolean(selected.reconstructible);
    const vars = extractFlowVariables(selected);
    const selectedProjName = flowProjectName(selected);
    const detailActions = [];
    if (isEditing) {
      detailActions.push(
        button([iconEl('check'), h('span', { text: savingEdit ? '保存中…' : '保存修改' })], { tone: 'primary', disabled: savingEdit || !editingFlow.steps.length, title: '保存流程名称与步骤修改', dataset: { flowSaveEdit: '' }, onClick: () => void saveEdit() }),
        button('取消编辑', { disabled: savingEdit, title: '放弃未保存的步骤修改', onClick: () => { editingFlow = null; render(); } }),
      );
    } else if (isLiveActive) {
      if (liveRunForSelected.status === 'paused') {
        detailActions.push(button([iconEl('play'), h('span', { text: '继续运行' })], { tone: 'primary', title: '继续自动执行剩余步骤', dataset: { replayControl: 'run' }, onClick: () => void controlReplay('run') }));
        if (liveRunForSelected.mode === 'step') {
          detailActions.push(button([iconEl('chevron-right'), h('span', { text: '下一步' })], { title: '单步执行下一操作', dataset: { replayControl: 'step' }, onClick: () => void controlReplay('step') }));
        }
      }
      detailActions.push(button([iconEl('stop'), h('span', { text: '停止回放' })], { tone: 'danger', title: '立即停止当前回放', dataset: { replayControl: 'stop' }, onClick: () => void controlReplay('stop') }));
    } else {
      if (revSelect) detailActions.push(revSelect);
      detailActions.push(paceSeg);
      detailActions.push(
        button([iconEl('chevron-right'), h('span', { text: '单步回放' })], {
          disabled: !canReplay,
          dataset: { replayStart: 'step' },
          'data-tooltip': canReplay ? '逐步执行并逐帧检查该流程' : '从当前现场补录的流程不支持自动回放',
          onClick: () => void requestStartReplay(selected, 'step'),
        }),
        button([iconEl('play'), h('span', { text: vars.length ? `回放（${vars.length} 变量）` : '重新回放' })], {
          tone: 'primary',
          disabled: !canReplay,
          dataset: { replayStart: 'all' },
          'data-tooltip': canReplay ? '在独立会话中重新回放该流程' : '从当前现场补录的流程缺少可重建入口，需从入口开始录制才可自动回放',
          onClick: () => void requestStartReplay(selected, 'all'),
        }),
        h('span', { class: 'c-flow-actions-sep', 'aria-hidden': 'true' }),
        selected.workspaceId
          ? button(iconEl('external'), {
            class: 'c-icon-tool',
            'aria-label': '打开工作台',
            'data-tooltip': '打开工作台',
            dataset: { flowOpenWorkbench: selected.workspaceId },
            onClick: async () => {
              try {
                await ensureWorkspaceActive(selected.workspaceId);
                navigate('/workbench');
              } catch {
                toast('切换到所属项目失败，请检查项目目录是否可用。', { tone: 'error' });
              }
            },
          })
          : null,
        button(iconEl('edit'), {
          class: 'c-icon-tool',
          'aria-label': '编辑流程',
          'data-tooltip': '编辑流程',
          dataset: { flowEditToggle: '' },
          onClick: () => {
            editingFlow = JSON.parse(JSON.stringify(selected));
            render();
          },
        }),
        button(iconEl('trash'), {
          class: 'c-icon-tool c-danger-text',
          'aria-label': '删除流程',
          'data-tooltip': '删除流程',
          dataset: { flowDelete: selected.flowId },
          onClick: (event) => void removeFlow(selected, event.currentTarget),
        }),
      );
    }

    const headTitleBlock = isEditing
      ? h('div', { class: 'c-grow' }, [
        h('label', { class: 'c-recording-field' }, [
          h('span', { text: '流程名称' }),
          h('input', {
            class: 'c-input',
            type: 'text',
            value: editingFlow.name || '',
            'aria-label': '流程名称',
            onInput: (event) => { editingFlow.name = event.target.value; },
          }),
        ]),
      ])
      : h('div', {}, [
        selectedProjName
          ? h('div', { class: 'c-flow-detail-project' }, [
            h('span', { class: 'c-project-tag' }, [
              h('span', { class: 'c-project-tag-dot', 'aria-hidden': 'true' }),
              h('span', { text: selectedProjName }),
            ]),
          ])
          : null,
        h('h2', { text: selected.name }),
        h('p', {
          class: 'c-muted',
          text: `${selected.steps.length} 个步骤 · ${selected.status === 'saved' ? '已保存' : '草稿'}${vars.length ? ` · 含 ${vars.length} 个变量` : ''}${canReplay ? '' : ' · 现场补录（不可自动回放）'}`,
        }),
      ]);

    main.append(card(h('div', { class: 'c-flow-detail-head' }, [
      headTitleBlock,
      h('div', { class: 'c-flow-detail-actions' }, detailActions.filter(Boolean)),
    ]), { class: 'c-flow-card' }));

    const stepsContainer = [];
    const displaySteps = isEditing ? editingFlow.steps : (activeRun?.flow?.steps || selected.steps);
    stepsContainer.push(h('h2', { text: isEditing ? '编排步骤' : '步骤' }));

    if (!isEditing && isViewingHistory && viewedRun) {
      const en = isEnglish();
      const replayEn = { passed: 'Passed', failed: 'Failed', stopped: 'Stopped', running: 'Running', paused: 'Paused' };
      const runStatusText = en
        ? (replayEn[viewedRun.status] || 'Ran')
        : (replayLabels[viewedRun.status] || '已运行');
      stepsContainer.push(h('div', { class: 'c-history-banner' }, [
        h('span', {
          text: en
            ? `Viewing run: ${new Date(viewedRun.updatedAt || viewedRun.startedAt).toLocaleString('en-US')} · ${formatRevisionLabel(viewedRun.revisionId)} · ${runStatusText}`
            : `正在回看历史记录：${new Date(viewedRun.updatedAt || viewedRun.startedAt).toLocaleString('zh-CN')} · ${formatRevisionLabel(viewedRun.revisionId)} · ${runStatusText}`,
        }),
        button([iconEl('refresh'), h('span', { text: '回到最新' })], { size: 'sm', title: '返回最新一次回放结果', onClick: () => { viewedRunId = null; render(); } }),
      ]));
    }

    if (!isEditing) {
      const progressEl = renderProgress(activeRun, displaySteps.length);
      if (progressEl) stepsContainer.push(progressEl);
    }

    const stepList = h('ol', { class: 'c-step-list' });
    let activeRowEl = null;
    const cat = catalog();

    if (isEditing) {
      stepList.append(buildInsertGap(editingFlow, 0));
      editingFlow.steps.forEach((step, index) => {
        const info = describeStep(step, cat);
        const valueControl = ['fill', 'select', 'wait'].includes(step.kind)
          ? h('input', {
            class: 'c-input c-recording-step-input',
            type: 'text',
            value: step.value || '',
            placeholder: step.kind === 'wait' ? '等待毫秒数（0-30000）' : '示例值或 {{变量名}}',
            'aria-label': `第 ${index + 1} 步值`,
            onInput: (event) => { step.value = event.target.value; },
          })
          : step.kind === 'check'
            ? h('input', {
              class: 'c-input c-recording-step-input',
              type: 'text',
              value: step.expected?.text || '',
              placeholder: '期望出现的文字或 {{变量名}}',
              'aria-label': `第 ${index + 1} 步检查文本`,
              onInput: (event) => { step.expected = { ...(step.expected || { visible: true }), text: event.target.value }; },
            })
            : null;
        const noteControl = h('input', {
          class: 'c-input c-recording-step-input',
          type: 'text',
          value: step.note || '',
          placeholder: '备注（可选）',
          'aria-label': `第 ${index + 1} 步备注`,
          onInput: (event) => {
            const trimmed = event.target.value.trim();
            if (trimmed) step.note = trimmed;
            else delete step.note;
          },
        });
        const controls = h('div', { class: 'c-step-edit-controls' }, [
          button(iconEl('arrow-up'), {
            class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined',
            disabled: index === 0,
            'data-tooltip': '上移一步',
            'aria-label': `第 ${index + 1} 步上移`,
            dataset: { stepMoveUp: String(index) },
            onClick: () => {
              if (index <= 0) return;
              [editingFlow.steps[index - 1], editingFlow.steps[index]] = [editingFlow.steps[index], editingFlow.steps[index - 1]];
              render();
            },
          }),
          button(iconEl('arrow-down'), {
            class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined',
            disabled: index >= editingFlow.steps.length - 1,
            'data-tooltip': '下移一步',
            'aria-label': `第 ${index + 1} 步下移`,
            dataset: { stepMoveDown: String(index) },
            onClick: () => {
              if (index >= editingFlow.steps.length - 1) return;
              [editingFlow.steps[index], editingFlow.steps[index + 1]] = [editingFlow.steps[index + 1], editingFlow.steps[index]];
              render();
            },
          }),
          button(iconEl('trash'), {
            class: 'c-icon-tool c-icon-tool-sm c-danger-text',
            'data-tooltip': '删除步骤',
            'aria-label': '删除步骤',
            dataset: { stepRemove: String(index) },
            onClick: () => {
              if (editingFlow.steps.length <= 1) {
                toast('已保存流程至少需保留 1 个步骤', { tone: 'error' });
                return;
              }
              editingFlow.steps.splice(index, 1);
              render();
            },
          }),
        ]);
        const body = h('div', { class: 'c-grow' }, [
          h('div', { class: 'c-step-head' }, [
            h('span', { class: 'c-step-badge', text: info.action }),
            h('strong', { class: 'c-step-target', text: info.target }),
            info.page ? h('span', { class: 'c-step-page', text: info.page }) : null,
          ]),
          h('div', { class: 'c-step-edit-fields' }, [valueControl, noteControl]),
        ]);
        stepList.append(h('li', { class: 'c-step-row' }, [
          h('span', { class: 'c-step-no', text: String(index + 1) }),
          body,
          controls,
        ]));
        stepList.append(buildInsertGap(editingFlow, index + 1));
      });
    } else {
      displaySteps.forEach((step, index) => {
        const result = activeRun?.results?.[index];
        const isCurrentActive = Boolean(
          activeRun
          && ['running', 'paused'].includes(activeRun.status)
          && activeRun.nextStepIndex === index,
        );
        const info = describeStep(step, cat);
        const stateBadgeText = isCurrentActive
          ? (activeRun.status === 'running' ? '正在执行…' : '等待单步继续')
          : result
            ? `${replayLabels[result.status] || '已执行'}${Number.isFinite(result.durationMs) ? ` · ${result.durationMs}ms` : ''}`
            : '待执行';

        const body = h('div', { class: 'c-grow' }, [
          h('div', { class: 'c-step-head' }, [
            h('span', { class: 'c-step-badge', text: info.action }),
            h('strong', { class: 'c-step-target', text: info.target }),
            info.page ? h('span', { class: 'c-step-page', text: info.page }) : null,
            h('span', { class: 'c-step-meta c-muted', text: stateBadgeText }),
          ]),
          step.note ? h('p', { class: 'c-step-note c-muted', text: step.note }) : null,
        ]);

        if (result?.status === 'failed') {
          body.append(h('p', { class: 'c-error', text: result.message || '这一步未通过。可以查看现场截图并重新回放。' }));
          if (result.evidenceId && activeRun?.runId && desktop?.getReplayEvidence) {
            const cacheKey = `${activeRun.runId}:${result.evidenceId}`;
            const previewHost = h('div');
            if (evidenceCache.has(cacheKey)) {
              previewHost.append(h('img', { class: 'c-step-evidence', src: evidenceCache.get(cacheKey), alt: `第 ${index + 1} 步失败现场截图` }));
            }
            const shotLabel = h('span', { text: evidenceCache.has(cacheKey) ? '收起失败截图' : '查看失败截图' });
            const viewShot = button([iconEl('image'), shotLabel], {
              size: 'sm',
              title: '展开或收起该步骤的失败现场截图',
              onClick: async (event) => {
                if (previewHost.children.length) {
                  previewHost.replaceChildren();
                  shotLabel.textContent = '查看失败截图';
                  return;
                }
                event.currentTarget.disabled = true;
                try {
                  await ensureWorkspaceActive(selected.workspaceId);
                  const dataUrl = evidenceCache.get(cacheKey) || await desktop.getReplayEvidence(activeRun.runId, result.evidenceId);
                  if (dataUrl) {
                    evidenceCache.set(cacheKey, dataUrl);
                    previewHost.replaceChildren(h('img', { class: 'c-step-evidence', src: dataUrl, alt: `第 ${index + 1} 步失败现场截图` }));
                    shotLabel.textContent = '收起失败截图';
                  }
                } catch {
                  window.stonemarkReviewMessage?.('失败截图读取失败，请重试。');
                } finally {
                  event.currentTarget.disabled = false;
                }
              },
            });
            body.append(viewShot, previewHost);
          }
        }

        const rowClasses = [
          'c-step-row',
          result?.status === 'failed' ? 'c-step-fail' : '',
          result?.status === 'passed' ? 'c-step-passed' : '',
          isCurrentActive ? 'c-step-active' : '',
        ].filter(Boolean).join(' ');
        const row = h('li', { class: rowClasses, dataset: { stepIndex: String(index) } }, [
          h('span', { class: 'c-step-no', text: String(index + 1) }),
          body,
        ]);
        if (isCurrentActive) activeRowEl = row;
        stepList.append(row);
      });
    }

    stepsContainer.push(stepList);
    main.append(card(stepsContainer, { class: 'c-flow-card' }));

    const historyBody = flowRuns.length
      ? h('div', { class: 'c-history-list', role: 'list' }, flowRuns.map((item) => {
        const isSelectedRun = activeRun?.runId === item.runId;
        const timeStr = new Date(item.updatedAt || item.startedAt).toLocaleString(isEnglish() ? 'en-US' : 'zh-CN');
        return h('button', {
          class: `c-history-item${isSelectedRun ? ' c-on' : ''}`,
          type: 'button',
          dataset: { historyRunId: item.runId },
          'aria-pressed': String(isSelectedRun),
          onclick: () => {
            viewedRunId = item.runId;
            render();
          },
        }, [
          status(replayLabels[item.status] || '已运行', item.status === 'failed' ? 'draft' : item.status === 'passed' ? 'done' : 'ai'),
          h('span', { text: `${formatRevisionLabel(item.revisionId)} · ${item.results.length}/${item.flow?.steps?.length ?? item.results.length} 步` }),
          h('span', { class: 'c-grow' }),
          h('time', { class: 'c-muted', text: timeStr }),
        ]);
      }))
      : h('p', { class: 'c-muted', text: '尚未回放过。' });

    main.append(card([h('h2', { text: '回放历史' }), historyBody], { class: 'c-flow-card' }));
    content.append(h('div', { class: 'c-flows-layout' }, [list, main]));

    if (activeRowEl) {
      requestAnimationFrame(() => {
        activeRowEl?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      });
    }
  }

  async function saveEdit() {
    if (!editingFlow || savingEdit) return;
    if (!editingFlow.name?.trim()) {
      toast('请填写流程名称', { tone: 'error' });
      return;
    }
    if (!editingFlow.steps?.length) {
      toast('流程至少需要一个步骤', { tone: 'error' });
      return;
    }
    savingEdit = true;
    render();
    try {
      await ensureWorkspaceActive(editingFlow.workspaceId);
      const payload = {
        flowId: editingFlow.flowId,
        workspaceId: editingFlow.workspaceId,
        name: editingFlow.name.trim(),
        revisionId: editingFlow.revisionId,
        entryPageId: editingFlow.entryPageId,
        scenarioId: editingFlow.scenarioId ?? null,
        viewport: editingFlow.viewport,
        startMode: editingFlow.startMode,
        reconstructible: Boolean(editingFlow.reconstructible),
        status: 'saved',
        durationMs: Math.max(0, Number(editingFlow.durationMs) || 0),
        steps: sanitizeStepsForSave(editingFlow),
      };
      const saved = await desktop.saveRecordedFlow(payload, editingFlow.version ?? null);
      if (!saved) throw new Error('保存未返回结果');
      const enriched = {
        ...saved,
        workspaceId: saved.workspaceId || editingFlow.workspaceId,
        projectName: editingFlow.projectName,
        projectPath: editingFlow.projectPath,
      };
      flows = flows.map((item) => item.flowId === enriched.flowId ? enriched : item);
      selected = enriched;
      editingFlow = null;
      toast('流程修改已保存');
    } catch {
      toast('保存失败，请检查等待时长（0-30000）及检查点内容后重试', { tone: 'error' });
    } finally {
      savingEdit = false;
      if (ctx.isCurrent?.()) render();
    }
  }

  async function removeFlow(flow, trigger) {
    const confirmed = await confirmDialog({
      title: `删除流程「${flow.name}」？`,
      description: '将从所属项目的流程列表中移除该流程。',
      confirmText: '删除',
      cancelText: '取消',
      confirmTone: 'danger',
      trigger,
    });
    if (!confirmed || !ctx.isCurrent?.()) return;
    try {
      await ensureWorkspaceActive(flow.workspaceId);
      if (typeof desktop?.deleteRecordedFlow === 'function') {
        await desktop.deleteRecordedFlow(flow.flowId);
      } else {
        addHiddenFlowId(flow.workspaceId || initWorkspaceId, flow.flowId);
      }
      flows = flows.filter((item) => item.flowId !== flow.flowId);
      if (selected?.flowId === flow.flowId) {
        selected = visibleFlows()[0] || null;
        editingFlow = null;
        viewedRunId = null;
      }
      toast(`已删除流程「${flow.name}」`);
      render();
    } catch {
      toast('删除流程失败，请稍后重试。', { tone: 'error' });
    }
  }

  async function requestStartReplay(flow, mode) {
    const varNames = extractFlowVariables(flow);
    let variables = {};
    if (varNames.length > 0) {
      const filled = await openVariablesDialog(flow, varNames, mode === 'step' ? '单步回放' : '回放');
      if (!filled || !ctx.isCurrent?.()) return;
      variables = filled;
    }
    await startReplay(flow, mode, variables);
  }

  async function startReplay(flow, mode, variables = {}) {
    try {
      await ensureWorkspaceActive(flow.workspaceId);
      if (flow.workspaceId && !revisions.length) {
        await ensureRevisionsLoaded(flow.workspaceId);
      }
      const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
      const revisionId = selectedRevision || snapshot.preview?.revisionId || revisions[0]?.revisionId || flow.revisionId;
      if (!revisionId) throw new Error('当前没有可用版本');
      viewedRunId = null;
      const stepDelayMs = pace === 'observe' ? 600 : 0;
      currentRun = await desktop.startReplay({
        flowId: flow.flowId,
        revisionId,
        mode,
        variables,
        pace,
        stepDelayMs,
      });
      if (currentRun?.runId) runs = [currentRun, ...runs.filter((item) => item.runId !== currentRun.runId)];
      render();
    } catch {
      window.stonemarkReviewMessage?.(flow?.reconstructible === false
        ? '该流程从当前现场补录，缺少可重建入口，不能自动回放。'
        : '无法开始回放。影响：没有创建独立回放会话。下一步：先打开项目画布并重试。');
    }
  }

  async function controlReplay(action) {
    try {
      viewedRunId = null;
      currentRun = action === 'step'
        ? await desktop.stepReplay()
        : action === 'run'
          ? await desktop.runReplay()
          : await desktop.stopReplay();
      if (currentRun?.runId) runs = [currentRun, ...runs.filter((item) => item.runId !== currentRun.runId)];
      render();
    } catch {
      window.stonemarkReviewMessage?.('回放操作未完成。影响：当前回放状态未改变。下一步：稍后重试或停止回放。');
    }
  }

  const unsub = desktop?.onReplayState?.((run) => {
    currentRun = run;
    if (run?.runId) runs = [run, ...runs.filter((item) => item.runId !== run.runId)];
    if (ctx.isCurrent?.()) render();
  });
  const unsubLocale = onLocaleChange(() => {
    if (ctx.isCurrent?.()) render();
  });
  ctx.cleanup?.(() => {
    unsub?.();
    unsubLocale?.();
    projectFilterDropdown.destroy?.();
    activeRevDropdown?.destroy?.();
    activeRevDropdown = null;
  });

  await loadAll();
}
