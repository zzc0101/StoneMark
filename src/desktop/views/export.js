import { h, button, card, enhanceSelect, quietEmpty, status, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { formatProjectDisplayName, formatRevisionLabel, pageLabel, scenarioLabel, scenarioValue, withScenario } from '../ui/labels.js';
import { isEnglish, onLocaleChange, t } from '../ui/i18n.js';

const AUTO_INSPECT_DEBOUNCE_MS = 300;
const platforms = [{ value: 'windows', label: 'Windows' }, { value: 'macos', label: 'macOS' }, { value: 'both', label: 'Windows + macOS' }];
const exportKindLabels = { prototype: '离线原型', review: '评审包', backup: '完整备份' };
const api = (name) => window.stonemarkDesktop?.[name];

async function workspaceSnapshot() {
  const bridge = window.stonemarkViewBridge?.snapshot?.() || {};
  const delivery = typeof window.stonemarkDeliverySnapshot === 'function' ? await window.stonemarkDeliverySnapshot() : {};
  return { ...bridge, ...delivery, index: delivery?.index || bridge.index, project: delivery?.project || bridge.project || bridge.index?.project };
}

function option(label, value, selected = false) { return h('option', { text: label, value, selected }); }

function formatShortTime(iso) {
  const en = isEnglish();
  if (!iso) return en ? 'Not recorded' : '尚未记录';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return en ? 'Recently' : '最近';
  return date.toLocaleString(en ? 'en-US' : 'zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export async function mountExport(root, params = {}, ctx = {}) {
  const isGlobalCapable = typeof api('listGlobalDeliveries') === 'function';
  const page = h('div', { class: 'c-export-page' });
  const content = h('section', { class: 'c-export-content' });
  page.append(
    h('header', { class: 'c-page-head' }, [
      h('h1', { text: '交付与导出' }),
    ]),
    content,
  );
  root.replaceChildren(page);

  const requestedWorkspace = ctx.search?.get?.('workspace') || params?.workspaceId || '';
  let scopeWorkspaceId = isGlobalCapable ? requestedWorkspace : '';
  let globalProjects = [];
  let globalItems = [];
  let globalError = '';
  let globalLoading = isGlobalCapable;
  let globalTab = params?.tab === 'import' && !requestedWorkspace ? 'import' : 'overview';

  let tab = params?.tab || 'prototype';
  let snapshot = {};
  let workspaceId = null;
  let revisions = [];
  let baseline = null;
  let selectedRevision = '';
  let selectedEntry = '';
  let selectedScenario = '';
  let platform = window.stonemarkDesktop?.platform === 'darwin' ? 'macos' : 'windows';
  let inspection = null;
  let importPreview = null;
  let busy = false;
  let switchingWorkspace = false;
  let lastResult = null;
  let lastResultTab = null;
  let requestId = null;
  let mode = 'independent';
  let confirmRebind = false;
  let autoInspectTimer = null;
  let inspectGeneration = 0;
  let autoInspecting = false;
  let disposed = false;
  let activeDropdowns = [];

  const disposeDropdowns = () => {
    for (const dd of activeDropdowns) dd.destroy?.();
    activeDropdowns = [];
  };
  const registerDropdown = (dd) => {
    activeDropdowns.push(dd);
    return dd;
  };

  const message = h('p', { class: 'c-export-message', role: 'status' });
  const setMessage = (text, error = false) => {
    message.textContent = text;
    message.className = `c-export-message${error ? ' c-error' : ''}`;
  };

  function applySnapshot(nextSnap) {
    snapshot = nextSnap || {};
    workspaceId = snapshot?.workspaceId || window.stonemarkFlowContext?.()?.workspaceId || null;
    revisions = snapshot?.revisions || snapshot?.history?.revisions || [];
    baseline = snapshot?.baseline || snapshot?.history?.baseline || null;
    selectedRevision = snapshot?.selectedRevision || baseline?.revisionId || revisions.at(-1)?.revisionId || '';
    selectedEntry = baseline?.entryPageId || snapshot?.index?.project?.entryPageId || snapshot?.project?.entryPageId || '';
    selectedScenario = scenarioValue(baseline) || '';
    inspection = null;
    lastResult = null;
    lastResultTab = null;
  }

  async function activateAndLoadProject(targetWorkspaceId) {
    if (!targetWorkspaceId) {
      scopeWorkspaceId = '';
      cancelAutoInspect();
      render();
      return;
    }
    switchingWorkspace = true;
    cancelAutoInspect();
    render();
    try {
      const currentWid = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
      if (targetWorkspaceId !== currentWid && typeof api('openRegistered') === 'function') {
        const opened = await api('openRegistered')(targetWorkspaceId);
        if (opened) await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
      }
      if (disposed || (ctx.isCurrent && !ctx.isCurrent())) return;
      scopeWorkspaceId = targetWorkspaceId;
      const nextSnap = await workspaceSnapshot();
      if (disposed || (ctx.isCurrent && !ctx.isCurrent())) return;
      applySnapshot(nextSnap);
      setMessage('');
    } catch {
      toast('切换到目标项目失败，请检查项目目录是否仍可访问。', { tone: 'error' });
    } finally {
      switchingWorkspace = false;
      if (!disposed) render();
    }
  }

  async function loadGlobalDeliveries() {
    globalLoading = true;
    globalError = '';
    render();
    try {
      const res = await api('listGlobalDeliveries')();
      if (disposed || (ctx.isCurrent && !ctx.isCurrent())) return;
      if (res?.serviceError) {
        globalError = String(res.serviceError);
        globalProjects = Array.isArray(res.projects) ? res.projects : [];
        globalItems = [];
      } else {
        globalProjects = Array.isArray(res?.projects) ? res.projects : [];
        globalItems = Array.isArray(res?.items) ? res.items : [];
      }
    } catch (err) {
      if (disposed || (ctx.isCurrent && !ctx.isCurrent())) return;
      globalError = String(err?.message || '交付汇总数据读取失败，请稍后重试。');
    } finally {
      globalLoading = false;
      if (!disposed) render();
    }
  }

  const currentParamKey = () => `${selectedRevision}|${selectedEntry}|${selectedScenario}|${platform}`;

  function cancelAutoInspect() {
    if (autoInspectTimer !== null) {
      clearTimeout(autoInspectTimer);
      autoInspectTimer = null;
    }
    inspectGeneration += 1;
    autoInspecting = false;
  }

  function selectRevisionOptions(select) {
    const latestId = revisions.at(-1)?.revisionId || '';
    select.replaceChildren(...revisions.map((item) => {
      const opts = { isBaseline: item.revisionId === baseline?.revisionId, isLatest: item.revisionId === latestId };
      const rawName = typeof item.name === 'string' ? item.name.trim() : '';
      const isCodeLikeName = /^(?:[Rr][-_.\s]?\d+|(?:rev|revision|ver|version|v)[-_.\s]?\d+)$/i.test(rawName);
      const displayLabel = rawName && !isCodeLikeName
        ? rawName
        : formatRevisionLabel(item.revisionId, opts);
      return option(displayLabel, item.revisionId, item.revisionId === selectedRevision);
    }));
  }

  async function refreshRevisionInfo() {
    if (!workspaceId || !selectedRevision || !api('revisionInfo')) return null;
    try { return await api('revisionInfo')(workspaceId, selectedRevision); } catch { return null; }
  }

  async function inspectPrototype({ silent = false } = {}) {
    if (disposed || busy || !workspaceId || !selectedRevision || !api('inspectPrototypeExport')) return;
    if (autoInspectTimer !== null) {
      clearTimeout(autoInspectTimer);
      autoInspectTimer = null;
    }
    const gen = ++inspectGeneration;
    const paramKey = currentParamKey();
    if (silent) {
      autoInspecting = true;
      setMessage(t('正在自动检查依赖…', 'Checking dependencies automatically…'));
    } else {
      busy = true;
      autoInspecting = false;
      render();
    }
    try {
      const info = await refreshRevisionInfo();
      if (disposed || gen !== inspectGeneration || tab !== 'prototype' || paramKey !== currentParamKey()) return;
      const entry = selectedEntry || info?.project?.entryPageId || '';
      selectedEntry = entry;
      const result = await api('inspectPrototypeExport')(withScenario({ revisionId: selectedRevision, entryPageId: entry, platform }, selectedScenario || null));
      if (disposed || gen !== inspectGeneration || tab !== 'prototype') return;
      inspection = result;
      const errors = (result?.diagnostics || []).filter((item) => item.severity === 'error');
      setMessage(
        errors.length
          ? t('依赖检查发现问题，请修复后再导出。', 'Dependency check found issues. Fix them before exporting.')
          : t('依赖检查通过，可以导出。', 'Dependency check passed. Ready to export.'),
        errors.length > 0,
      );
    } catch {
      if (disposed || gen !== inspectGeneration) return;
      inspection = null;
      setMessage(t('依赖检查失败，请确认工作区仍可用后重试。', 'Dependency check failed. Verify the workspace is available and retry.'), true);
    } finally {
      if (!silent) busy = false;
      if (gen === inspectGeneration) autoInspecting = false;
      if (!disposed && (gen === inspectGeneration || !silent)) render();
    }
  }

  function handlePrototypeParamChange(fieldName) {
    cancelAutoInspect();
    inspection = null;
    if (lastResultTab === 'prototype') {
      lastResult = null;
      lastResultTab = null;
    }
    const canAutoInspect = Boolean(workspaceId && selectedRevision && api('inspectPrototypeExport'));
    setMessage(canAutoInspect ? t('参数已变更，即将自动检查依赖…', 'Parameters changed, preparing automatic dependency check…') : '');
    render(fieldName);
    if (!canAutoInspect) return;
    autoInspectTimer = setTimeout(() => {
      autoInspectTimer = null;
      if (!disposed && tab === 'prototype') void inspectPrototype({ silent: true });
    }, AUTO_INSPECT_DEBOUNCE_MS);
    autoInspectTimer?.unref?.();
  }

  async function exportPrototype() {
    if (busy || !inspection || inspection.diagnostics?.some((item) => item.severity === 'error')) return;
    busy = true; render();
    try {
      const result = await api('exportPrototype')(withScenario({ revisionId: selectedRevision, entryPageId: selectedEntry, platform }, selectedScenario || null));
      if (result?.cancelled) setMessage('已取消导出。');
      else if (!result?.archivePath || !result?.fileName) throw new Error();
      else { lastResult = result; lastResultTab = 'prototype'; setMessage(`已导出 ${result.fileName}。`); }
    } catch {
      setMessage('导出未完成，可以保留当前选择后重试。', true);
    } finally {
      busy = false; render();
    }
  }

  async function exportPackage(kind) {
    if (busy || !workspaceId || !api('exportWorkspacePackage')) return;
    busy = true; render();
    try {
      const result = await api('exportWorkspacePackage')({ kind });
      if (result?.cancelled) setMessage('已取消导出。');
      else if (!result?.archivePath || (!result?.fileName && !result.archivePath)) throw new Error();
      else { lastResult = result; lastResultTab = 'review'; setMessage('评审资料已导出。'); }
    } catch {
      setMessage('评审资料导出失败，可以再次提交。', true);
    } finally {
      busy = false; render();
    }
  }

  async function inspectPackage() {
    if (busy || !api('inspectWorkspacePackage')) return;
    busy = true; render();
    try {
      const result = await api('inspectWorkspacePackage')();
      if (result?.cancelled) { busy = false; render(); return; }
      importPreview = result; requestId = null; mode = 'independent'; confirmRebind = false;
      setMessage('检查完成，可以选择导入方式。');
    } catch {
      importPreview = null; setMessage('无法检查这个工作区包，请重新选择文件。', true);
    } finally {
      busy = false; render();
    }
  }

  async function importPackage() {
    if (busy || !importPreview?.previewToken || (mode === 'restore' && !confirmRebind)) return;
    busy = true; render(); requestId ||= globalThis.crypto?.randomUUID?.() || `transfer-${Date.now()}`;
    try {
      const result = await api('importWorkspacePackage')({ previewToken: importPreview.previewToken, requestId, mode, ...(mode === 'restore' ? { confirmRebind: true } : {}) });
      if (result?.cancelled) setMessage('已取消导入。');
      else { await window.stonemarkApplyTransferredWorkspace?.(result); setMessage('导入完成，当前页面会使用新的工作区资料。'); }
    } catch {
      setMessage('导入未完成，当前选择已保留，可以重试。', true);
    } finally {
      busy = false; render();
    }
  }

  function openFolder() {
    if (!lastResult?.archivePath) return;
    if (api('openExportFolder')) void Promise.resolve(api('openExportFolder')(lastResult.archivePath)).catch(() => toast('无法打开导出文件夹，请在系统文件夹中查看。'));
    else toast('文件已生成，可在系统文件夹中查看。');
  }

  function buildAside() {
    const projectName = formatProjectDisplayName(snapshot?.project?.name || snapshot?.index?.project?.name || '当前项目');
    const pageCount = snapshot?.index?.pages?.filter((p) => p.status === 'present').length ?? snapshot?.index?.pages?.length ?? 0;
    const revCount = revisions.length;
    const tips = tab === 'prototype'
      ? ['仅打包所选版本的静态页面、资源与离线运行壳。', '修改版本、入口、场景或平台后会自动预检依赖，也可以手动点击“检查依赖”。', '不会修改你的源项目目录。']
      : tab === 'review'
        ? ['评审包包含已保存的问题、流程脚本与现场截图，适合团队移交。', '完整备份额外包含完整版本历史，可用于跨机器恢复。']
        : ['导入前会先校验工作区包完整性与清单结构。', '“独立导入”不会覆盖当前已打开的项目资料。'];
    return card([
      h('h3', { text: '当前交付概览' }),
      h('div', { class: 'c-kv-row' }, [h('span', { class: 'c-k', text: '项目' }), h('span', { class: 'c-v', text: projectName })]),
      h('div', { class: 'c-kv-row' }, [h('span', { class: 'c-k', text: '页面 / 版本' }), h('span', { class: 'c-v', text: `${pageCount} 页 · ${revCount} 个版本` })]),
      h('div', { class: 'c-kv-row' }, [h('span', { class: 'c-k', text: '演示基线' }), h('span', { class: 'c-v', text: baseline?.revisionId ? formatRevisionLabel(baseline.revisionId) : '未设置（默认最新）' })]),
      h('h3', { text: '交付说明', style: { marginTop: '14px' } }),
      h('ul', { class: 'c-export-tips' }, tips.map((line) => h('li', { text: line }))),
    ], { class: 'c-export-aside' });
  }

  function buildZeroBaselineSummary() {
    return h('div', { class: 'c-delivery-summary-grid c-delivery-summary-grid-3', dataset: { deliverySummary: '' } }, [
      card([h('span', { class: 'c-delivery-kpi-label', text: '可交付项目' }), h('strong', { class: 'c-tabular-nums', text: '0' })], { class: 'c-delivery-kpi' }),
      card([h('span', { class: 'c-delivery-kpi-label', text: '待验收问题' }), h('strong', { class: 'c-tabular-nums', text: '0' })], { class: 'c-delivery-kpi' }),
      card([h('span', { class: 'c-delivery-kpi-label', text: '近期导出记录' }), h('strong', { class: 'c-tabular-nums', text: '0' })], { class: 'c-delivery-kpi' }),
    ]);
  }

  function buildQuietDeliveryEmpty() {
    return quietEmpty({
      icon: 'delivery',
      title: '暂无可交付的项目',
      description: '关联本地原型项目后，可在此统一导出离线原型包或管理分享链接。',
      link: {
        label: '前往项目列表 →',
        dataset: { quietEmptyLink: 'projects' },
        onClick: () => navigate('/projects'),
      },
      dataset: { quietEmpty: 'export' },
    });
  }

  function buildImportCard() {
    const preview = h('div', { class: 'c-import-preview' });
    if (importPreview) {
      preview.append(
        h('p', { text: `${importPreview.manifest?.name || '工作区包'} 已检查，可以选择导入方式。` }),
        h('p', { class: 'c-muted', text: (importPreview.diagnostics || []).join ? (importPreview.diagnostics || []).join(' ') : '检查通过。' }),
      );
    } else {
      preview.append(h('p', { class: 'c-muted', text: '选择一个工作区包进行检查。' }));
    }
    const modeSelect = h('select', { class: 'c-select', 'aria-label': '导入方式', value: mode, onChange: (event) => { mode = event.target.value; render(); } }, [
      option('独立导入', 'independent', mode === 'independent'),
      option('合并到当前工作区', 'merge', mode === 'merge'),
      option('恢复当前工作区', 'restore', mode === 'restore'),
    ]);
    modeSelect.value = mode;
    const modeDropdown = registerDropdown(enhanceSelect(modeSelect, { size: 'md', className: 'c-dropdown-block' }));
    const confirm = h('label', { class: 'c-check', hidden: mode !== 'restore' }, [
      h('input', { type: 'checkbox', checked: confirmRebind, onChange: (event) => { confirmRebind = event.target.checked; render(); } }),
      '确认替换当前工作区资料',
    ]);
    return card([
      h('h2', { text: '导入工作区包' }),
      preview,
      h('div', { class: 'c-import-file-row' }, [
        button([iconEl('folder'), h('span', { text: '选择并检查文件' })], { onClick: inspectPackage, disabled: busy }),
      ]),
      h('label', { text: '导入方式' }),
      modeDropdown,
      confirm,
      h('div', { class: 'c-actions c-export-card-actions' }, [
        button([iconEl('delivery'), h('span', { text: '开始导入' })], { tone: 'primary', onClick: importPackage, disabled: busy || !importPreview || (mode === 'restore' && !confirmRebind) }),
      ]),
      message,
    ], { class: 'c-export-card' });
  }

  function buildScopeBar() {
    const projectSelect = h('select', {
      class: 'c-input c-project-filter-select',
      'aria-label': '选择交付项目',
      dataset: { deliveryProjectSelect: '' },
      onchange: (event) => {
        const nextId = event.target.value || '';
        if (!nextId) {
          scopeWorkspaceId = '';
          globalTab = 'overview';
          render();
        } else {
          void activateAndLoadProject(nextId);
        }
      },
    }, [
      option(`全部项目总览（${globalProjects.length}）`, '', !scopeWorkspaceId),
      ...globalProjects.map((p) => option(
        formatProjectDisplayName(p.projectName || p.name || '未命名项目'),
        p.workspaceId,
        p.workspaceId === scopeWorkspaceId,
      )),
    ]);
    projectSelect.value = scopeWorkspaceId || '';
    const projectDropdown = registerDropdown(enhanceSelect(projectSelect, {
      size: 'md',
      className: 'c-delivery-project-dropdown',
      tooltip: '切换全部项目交付总览或进入单个项目的详细交付面板',
    }));

    const barItems = [
      scopeWorkspaceId
        ? button([iconEl('arrow-left'), h('span', { text: '返回全部项目' })], {
          class: 'c-ghost',
          dataset: { deliveryBackAll: '' },
          onClick: () => {
            scopeWorkspaceId = '';
            globalTab = 'overview';
            render();
          },
        })
        : null,
      projectDropdown,
      h('span', { class: 'c-grow' }),
      button(iconEl('refresh'), {
        class: 'c-icon-tool c-icon-tool-outlined c-delivery-refresh-btn',
        'aria-label': '刷新交付状态',
        'data-tooltip': '刷新交付状态',
        dataset: { deliveryRefresh: '' },
        disabled: globalLoading || switchingWorkspace,
        onClick: () => {
          void loadGlobalDeliveries();
          if (scopeWorkspaceId) void activateAndLoadProject(scopeWorkspaceId);
        },
      }),
    ].filter(Boolean);

    return h('div', { class: 'c-export-scope-bar', dataset: { deliveryScopeBar: '' } }, barItems);
  }

  function renderGlobalOverview() {
    content.append(buildScopeBar());
    if (globalLoading && !globalItems.length) {
      content.append(h('div', { class: 'c-loading', role: 'status', text: '正在汇总全部项目的交付状态…' }));
      return;
    }
    if (globalError && !globalItems.length) {
      content.append(h('div', { class: 'c-empty c-error-card', role: 'alert', dataset: { deliveryLoadError: '' } }, [
        h('h2', { text: '交付汇总读取失败' }),
        h('p', { text: globalError }),
        h('div', { class: 'c-actions' }, [
          button([iconEl('refresh'), h('span', { text: '重新加载' })], {
            tone: 'primary',
            dataset: { deliveryRetry: '' },
            onClick: async () => {
              const retryFn = api('retryConnection') || api('retry');
              if (typeof retryFn === 'function') {
                try { await retryFn(); } catch { /* ignore */ }
              }
              await loadGlobalDeliveries();
            },
          }),
          button([iconEl('settings'), h('span', { text: '查看服务诊断' })], {
            dataset: { deliveryDiagnostics: '' },
            onClick: () => navigate('/settings?tab=diagnostics'),
          }),
        ]),
      ]));
      return;
    }
    const tabs = h('div', { class: 'c-export-tabs', role: 'tablist', 'aria-label': '交付视角' }, [
      button('全部项目交付总览', {
        class: globalTab === 'overview' ? 'c-on' : '',
        role: 'tab',
        'aria-selected': String(globalTab === 'overview'),
        onClick: () => { globalTab = 'overview'; render(); },
      }),
      button('导入工作区包', {
        class: globalTab === 'import' ? 'c-on' : '',
        role: 'tab',
        'aria-selected': String(globalTab === 'import'),
        onClick: () => { globalTab = 'import'; render(); },
      }),
    ]);
    content.append(tabs);

    if (globalTab === 'import') {
      content.append(h('div', { class: 'c-export-layout c-export-layout-single' }, [buildImportCard()]));
      return;
    }

    if (!globalProjects.length && !globalItems.length) {
      content.append(buildZeroBaselineSummary(), buildQuietDeliveryEmpty(), message);
      return;
    }

    const totalReady = globalItems.reduce((sum, item) => sum + (Number(item.issues?.readyForReview) || 0), 0);
    const totalPassed = globalItems.reduce((sum, item) => sum + (Number(item.issues?.passed) || 0), 0);
    const totalIssues = globalItems.reduce((sum, item) => sum + (Number(item.issues?.total) || 0), 0);
    const totalShares = globalItems.reduce((sum, item) => sum + (Number(item.activeShareCount) || 0), 0);

    const summaryBar = h('div', { class: 'c-delivery-summary-grid', dataset: { deliverySummary: '' } }, [
      card([h('span', { class: 'c-delivery-kpi-label', text: '活跃项目' }), h('strong', { class: 'c-tabular-nums', text: String(globalItems.length) })], { class: 'c-delivery-kpi' }),
      card([h('span', { class: 'c-delivery-kpi-label', text: '累计闭环问题' }), h('strong', { class: 'c-tabular-nums', text: `${totalPassed}/${totalIssues}` })], { class: 'c-delivery-kpi' }),
      card([h('span', { class: 'c-delivery-kpi-label', text: '全软件待验收' }), h('strong', { class: `c-tabular-nums${totalReady > 0 ? ' c-kpi-clay' : ''}`, text: String(totalReady) })], { class: 'c-delivery-kpi' }),
      card([h('span', { class: 'c-delivery-kpi-label', text: '有效只读分享' }), h('strong', { class: 'c-tabular-nums', text: String(totalShares) })], { class: 'c-delivery-kpi' }),
    ]);

    const list = h('div', { class: 'c-delivery-list', dataset: { deliveryList: '' } }, globalItems.map((item) => {
      const displayName = formatProjectDisplayName(item.projectName || item.name || '未命名项目');
      const revLabel = item.latestRevisionId
        ? formatRevisionLabel(item.latestRevisionId, { isBaseline: Boolean(item.baselineRevisionId && item.baselineRevisionId === item.latestRevisionId) })
        : '暂无版本';
      const issues = item.issues || { total: 0, passed: 0, readyForReview: 0, open: 0 };
      const closePct = issues.total > 0 ? Math.round((issues.passed / issues.total) * 100) : 100;
      const readyTone = issues.readyForReview > 0 ? 'review' : issues.open > 0 ? 'ai' : 'done';
      const readyText = issues.readyForReview > 0
        ? `${issues.readyForReview} 条待验收`
        : issues.open > 0
          ? `${issues.open} 条待闭环`
          : '可随时交付';
      const lastExportText = item.lastExport
        ? `${exportKindLabels[item.lastExport.kind] || '产物'} · ${item.lastExport.fileName || ''} · ${formatShortTime(item.lastExport.exportedAt)}`
        : '尚未导出离线包';

      return card([
        h('div', { class: 'c-delivery-item-head' }, [
          h('div', { class: 'c-delivery-item-title' }, [
            h('span', { class: 'c-project-dot', 'aria-hidden': 'true' }),
            h('strong', { text: displayName }),
            status(readyText, readyTone),
          ]),
          h('span', { class: 'c-muted c-tabular-nums', text: `${revLabel} · ${item.revisionCount || 0} 个版本 · ${item.pageCount || 0} 页` }),
        ]),
        h('div', { class: 'c-delivery-item-metrics c-tabular-nums' }, [
          h('span', { text: `问题闭环 ${issues.passed}/${issues.total}（${closePct}%）` }),
          h('span', { text: `录制流程 ${item.flowsTotal || 0} 条` }),
          h('span', { text: `最近交付：${lastExportText}` }),
        ]),
        h('div', { class: 'c-delivery-item-actions' }, [
          button([iconEl('delivery'), h('span', { text: '进入交付导出' })], {
            size: 'sm',
            tone: 'primary',
            dataset: { deliveryOpenProject: item.workspaceId },
            onClick: () => void activateAndLoadProject(item.workspaceId),
          }),
          h('div', { class: 'c-delivery-item-quick' }, [
            button(iconEl('external'), {
              class: 'c-icon-tool c-icon-tool-sm',
              'aria-label': '打开工作台',
              'data-tooltip': '打开工作台',
              dataset: { deliveryOpenWorkbench: item.workspaceId },
              onClick: async () => {
                try {
                  if (typeof api('openRegistered') === 'function') {
                    const opened = await api('openRegistered')(item.workspaceId);
                    if (opened) await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
                  }
                  navigate('/workbench');
                } catch {
                  toast('无法打开目标项目工作台，请检查目录是否可用。', { tone: 'error' });
                }
              },
            }),
            button(iconEl('board'), {
              class: 'c-icon-tool c-icon-tool-sm',
              'aria-label': '问题看板',
              'data-tooltip': '问题看板',
              dataset: { deliveryOpenBoard: item.workspaceId },
              onClick: () => navigate(`/board?workspace=${encodeURIComponent(item.workspaceId)}`),
            }),
          ]),
        ]),
      ], { class: 'c-delivery-card', dataset: { deliveryCard: item.workspaceId } });
    }));

    content.append(summaryBar, list);
  }

  function render(restoreFocusField = null) {
    if (disposed) return;
    disposeDropdowns();
    content.replaceChildren();

    if (isGlobalCapable && !scopeWorkspaceId) {
      renderGlobalOverview();
      return;
    }

    if (isGlobalCapable) {
      content.append(buildScopeBar());
    }

    if (switchingWorkspace) {
      content.append(h('div', { class: 'c-loading', role: 'status', text: '正在切换到所选项目并加载交付配置…' }));
      return;
    }

    const tabs = h('div', { class: 'c-export-tabs', role: 'tablist', 'aria-label': '交付方式' });
    [['prototype', '导出原型'], ['review', '评审包'], ['import', '导入工作区包']].forEach(([value, label]) =>
      tabs.append(button(label, {
        class: value === tab ? 'c-on' : '',
        role: 'tab',
        'aria-selected': String(value === tab),
        onClick: () => { if (!busy) { cancelAutoInspect(); tab = value; render(); } },
      })),
    );
    content.append(tabs);

    if (!workspaceId && tab !== 'import') {
      content.append(buildZeroBaselineSummary(), buildQuietDeliveryEmpty(), message);
      return;
    }

    let mainCard;
    if (tab === 'prototype') {
      const revision = h('select', { class: 'c-select', 'aria-label': '选择版本', dataset: { exportField: 'revision' }, onChange: (event) => { selectedRevision = event.target.value; handlePrototypeParamChange('revision'); } });
      selectRevisionOptions(revision);
      revision.value = selectedRevision;
      const revisionDropdown = registerDropdown(enhanceSelect(revision, { size: 'md', className: 'c-dropdown-block' }));
      const entryPages = snapshot.index?.pages || [];
      const entry = h('select', { class: 'c-select', 'aria-label': '入口页面', dataset: { exportField: 'entry' } }, [
        option('选择入口页面', '', !selectedEntry),
        ...entryPages.map((item) => option(pageLabel(item, snapshot.index), item.pageId || item.id, (item.pageId || item.id) === selectedEntry)),
      ]);
      entry.value = selectedEntry;
      entry.addEventListener('change', (event) => { selectedEntry = event.target.value; handlePrototypeParamChange('entry'); });
      const entryDropdown = registerDropdown(enhanceSelect(entry, { size: 'md', className: 'c-dropdown-block' }));
      const scenarios = snapshot.index?.scenarios || snapshot.project?.scenarios || [];
      const scene = h('select', { class: 'c-select', 'aria-label': '场景', dataset: { exportField: 'scene' } }, [
        option('默认场景', '', !selectedScenario),
        ...scenarios.map((item) => option(scenarioLabel(item, scenarios), scenarioValue(item), scenarioValue(item) === selectedScenario)),
      ]);
      scene.value = selectedScenario;
      scene.addEventListener('change', (event) => { selectedScenario = event.target.value; handlePrototypeParamChange('scene'); });
      const sceneDropdown = registerDropdown(enhanceSelect(scene, { size: 'md', className: 'c-dropdown-block' }));
      const platformSelect = h('select', { class: 'c-select', 'aria-label': '平台', dataset: { exportField: 'platform' }, value: platform, onChange: (event) => { platform = event.target.value; handlePrototypeParamChange('platform'); } }, platforms.map((item) => option(item.label, item.value, item.value === platform)));
      platformSelect.value = platform;
      const platformDropdown = registerDropdown(enhanceSelect(platformSelect, { size: 'md', className: 'c-dropdown-block' }));
      const diagnostics = h('div', { class: 'c-diagnostics' });
      (inspection?.diagnostics || []).forEach((item) => diagnostics.append(h('p', { class: item.severity === 'error' ? 'c-error' : 'c-muted', text: item.message || '依赖提示' })));
      const result = h('div', { class: 'c-export-result' });
      if (lastResult?.archivePath && lastResultTab === 'prototype' && tab === 'prototype') {
        result.append(h('span', { text: '导出完成。' }), button([iconEl('folder'), h('span', { text: '打开文件夹' })], { size: 'sm', 'data-tooltip': '在系统文件管理器中打开', onClick: openFolder }));
      }
      const canExport = !busy && !autoInspecting && Boolean(inspection) && !inspection.diagnostics?.some((item) => item.severity === 'error');
      mainCard = card([
        h('h2', { text: '导出可运行原型' }),
        h('p', { class: 'c-muted', text: '选择冻结版本、入口和平台，导出前会自动检查资源引用。如需携带问题与截图，请使用「评审包」页签。' }),
        h('label', { text: '版本' }), revisionDropdown,
        h('label', { text: '入口页面' }), entryDropdown,
        h('label', { text: '场景' }), sceneDropdown,
        h('label', { text: '平台' }), platformDropdown,
        diagnostics,
        h('div', { class: 'c-actions' }, [
          button([iconEl('refresh'), h('span', { text: '检查依赖' })], { 'data-tooltip': '手动检查原型资源依赖', onClick: () => void inspectPrototype({ silent: false }), disabled: busy }),
          button([iconEl('delivery'), h('span', { text: '选择位置并导出' })], { tone: 'primary', onClick: exportPrototype, disabled: !canExport }),
        ]),
        result,
        message,
      ], { class: 'c-export-card' });
    } else if (tab === 'review') {
      const result = h('div', { class: 'c-export-result' });
      if (lastResult?.archivePath && lastResultTab === 'review' && tab === 'review') {
        result.append(h('span', { text: '导出完成。' }), button([iconEl('folder'), h('span', { text: '打开文件夹' })], { size: 'sm', title: '在系统文件管理器中打开', onClick: openFolder }));
      }
      mainCard = card([
        h('h2', { text: '导出评审包' }),
        h('p', { class: 'c-muted', text: '评审包包含已保存的问题、流程及相关截图。导出配置只保留在本机本次选择。' }),
        h('div', { class: 'c-actions' }, [
          button([iconEl('delivery'), h('span', { text: '导出评审包' })], { tone: 'primary', onClick: () => void exportPackage('review'), disabled: busy }),
          button([iconEl('folder'), h('span', { text: '导出完整备份' })], { onClick: () => void exportPackage('backup'), disabled: busy }),
        ]),
        result,
        message,
      ], { class: 'c-export-card' });
    } else {
      mainCard = buildImportCard();
    }
    content.append(h('div', { class: 'c-export-layout' }, [mainCard, buildAside()]));
    if (restoreFocusField) {
      const fieldEl = content.querySelector(`[data-export-field="${restoreFocusField}"]`);
      const focusTarget = fieldEl?.closest?.('.c-dropdown')?.querySelector?.('[data-dropdown-trigger]') || fieldEl;
      focusTarget?.focus?.();
    }
  }

  const unsubLocale = onLocaleChange(() => {
    if (!disposed) render();
  });
  ctx.cleanup?.(() => {
    disposed = true;
    disposeDropdowns();
    cancelAutoInspect();
    unsubLocale?.();
  });

  if (isGlobalCapable) {
    if (scopeWorkspaceId) {
      await Promise.all([loadGlobalDeliveries(), activateAndLoadProject(scopeWorkspaceId)]);
    } else {
      await loadGlobalDeliveries();
    }
  } else {
    try { applySnapshot(await workspaceSnapshot()); } catch { applySnapshot({}); }
    if (disposed || (ctx.isCurrent && !ctx.isCurrent()) || ctx.signal?.aborted) return;
    render();
  }
}
