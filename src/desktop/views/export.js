import { h, button, card, empty, toast } from '../ui/components.js';
import { navigate } from '../ui/router.js';
import { pageLabel, scenarioLabel, scenarioValue, withScenario } from '../ui/labels.js';

const platforms = [{ value: 'windows', label: 'Windows' }, { value: 'macos', label: 'macOS' }, { value: 'both', label: 'Windows + macOS' }];
const api = (name) => window.stonemarkDesktop?.[name];
async function workspaceSnapshot() {
  const bridge = window.stonemarkViewBridge?.snapshot?.() || {};
  const delivery = typeof window.stonemarkDeliverySnapshot === 'function' ? await window.stonemarkDeliverySnapshot() : {};
  return { ...bridge, ...delivery, index: delivery?.index || bridge.index, project: delivery?.project || bridge.project || bridge.index?.project };
}
function option(label, value, selected = false) { return h('option', { text: label, value, selected }); }

export async function mountExport(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-export-page' }); const content = h('section', { class: 'c-export-content' });
  page.append(h('header', { class: 'c-page-head' }, [h('div', { class: 'c-kicker', text: 'DELIVERY / 交付' }), h('h1', { text: '导出原型和评审资料' }), h('p', { class: 'c-lead', text: '导出前先检查依赖。导出完成后会按系统返回的位置打开文件夹。' })]), content); root.replaceChildren(page);
  let tab = params?.tab || 'prototype'; let snapshot = {}; let inspection = null; let importPreview = null; let busy = false; let lastResult = null; let lastResultTab = null; let requestId = null;
  const message = h('p', { class: 'c-export-message', role: 'status' });
  const setMessage = (text, error = false) => { message.textContent = text; message.className = `c-export-message${error ? ' c-error' : ''}`; };
  try { snapshot = await workspaceSnapshot(); } catch { snapshot = {}; }
  const workspaceId = snapshot?.workspaceId || window.stonemarkFlowContext?.()?.workspaceId || null;
  const revisions = snapshot?.revisions || snapshot?.history?.revisions || [];
  const baseline = snapshot?.baseline || null;
  let selectedRevision = snapshot?.selectedRevision || baseline?.revisionId || revisions.at(-1)?.revisionId || '';
  let selectedEntry = baseline?.entryPageId || snapshot?.index?.project?.entryPageId || snapshot?.project?.entryPageId || '';
  let selectedScenario = scenarioValue(baseline) || '';
  let platform = window.stonemarkDesktop?.platform === 'darwin' ? 'macos' : 'windows'; let includeReview = true; let mode = 'independent'; let confirmRebind = false;
  function selectRevisionOptions(select) { select.replaceChildren(...revisions.map((item) => option(item.name || `${item.revisionId}${item.revisionId === baseline?.revisionId ? '（演示基线）' : ''}`, item.revisionId, item.revisionId === selectedRevision))); }
  async function refreshRevisionInfo() {
    if (!workspaceId || !selectedRevision || !api('revisionInfo')) return null;
    try { return await api('revisionInfo')(workspaceId, selectedRevision); } catch { return null; }
  }
  async function inspectPrototype() {
    if (busy || !workspaceId || !selectedRevision) return;
    busy = true; render();
    try { const info = await refreshRevisionInfo(); const entry = selectedEntry || info?.project?.entryPageId || ''; selectedEntry = entry; const result = await api('inspectPrototypeExport')(withScenario({ revisionId: selectedRevision, entryPageId: entry, platform }, selectedScenario || null)); inspection = result; const errors = (result?.diagnostics || []).filter((item) => item.severity === 'error'); setMessage(errors.length ? '依赖检查发现问题，请修复后再导出。' : '依赖检查通过，可以导出。', errors.length > 0); }
    catch { inspection = null; setMessage('依赖检查失败，请确认工作区仍可用后重试。', true); }
    finally { busy = false; render(); }
  }
  async function exportPrototype() {
    if (busy || !inspection || inspection.diagnostics?.some((item) => item.severity === 'error')) return;
    busy = true; render();
    try { const result = await api('exportPrototype')(withScenario({ revisionId: selectedRevision, entryPageId: selectedEntry, platform }, selectedScenario || null)); if (result?.cancelled) setMessage('已取消导出。'); else if (!result?.archivePath || !result?.fileName) throw new Error(); else { lastResult = result; lastResultTab = 'prototype'; setMessage(`已导出 ${result.fileName}。`); } }
    catch { setMessage('导出未完成，可以保留当前选择后重试。', true); }
    finally { busy = false; render(); }
  }
  async function exportPackage(kind) {
    if (busy || !workspaceId || !api('exportWorkspacePackage')) return;
    busy = true; render();
    try { const result = await api('exportWorkspacePackage')({ kind }); if (result?.cancelled) setMessage('已取消导出。'); else if (!result?.archivePath || !result?.fileName && !result.archivePath) throw new Error(); else { lastResult = result; lastResultTab = 'review'; setMessage('评审资料已导出。'); } }
    catch { setMessage('评审资料导出失败，可以再次提交。', true); }
    finally { busy = false; render(); }
  }
  async function inspectPackage() {
    if (busy || !api('inspectWorkspacePackage')) return;
    busy = true; render();
    try { const result = await api('inspectWorkspacePackage')(); if (result?.cancelled) { busy = false; render(); return; } importPreview = result; requestId = null; mode = 'independent'; confirmRebind = false; setMessage('检查完成，可以选择导入方式。'); }
    catch { importPreview = null; setMessage('无法检查这个工作区包，请重新选择文件。', true); }
    finally { busy = false; render(); }
  }
  async function importPackage() {
    if (busy || !importPreview?.previewToken || (mode === 'restore' && !confirmRebind)) return;
    busy = true; render(); requestId ||= globalThis.crypto?.randomUUID?.() || `transfer-${Date.now()}`;
    try { const result = await api('importWorkspacePackage')({ previewToken: importPreview.previewToken, requestId, mode, ...(mode === 'restore' ? { confirmRebind: true } : {}) }); if (result?.cancelled) setMessage('已取消导入。'); else { await window.stonemarkApplyTransferredWorkspace?.(result); setMessage('导入完成，当前页面会使用新的工作区资料。'); } }
    catch { setMessage('导入未完成，当前选择已保留，可以重试。', true); }
    finally { busy = false; render(); }
  }
  function openFolder() { if (!lastResult?.archivePath) return; if (api('openExportFolder')) void Promise.resolve(api('openExportFolder')(lastResult.archivePath)).catch(() => toast('无法打开导出文件夹，请在系统文件夹中查看。')); else toast('文件已生成，可在系统文件夹中查看。'); }
  function buildAside() {
    const projectName = snapshot?.project?.name || snapshot?.index?.project?.name || '当前项目';
    const pageCount = snapshot?.index?.pages?.filter((p) => p.status === 'present').length ?? snapshot?.index?.pages?.length ?? 0;
    const revCount = revisions.length;
    const tips = tab === 'prototype'
      ? ['仅打包所选修订的静态页面、资源与离线运行壳。', '导出前请先点击“检查依赖”，确认无缺失文件或外链风险。', '不会修改你的源项目目录。']
      : tab === 'review'
        ? ['评审包包含已保存的问题、流程脚本与现场截图，适合团队移交。', '完整备份额外包含完整修订历史，可用于跨机器恢复。']
        : ['导入前会先校验工作区包完整性与清单结构。', '“独立导入”不会覆盖当前已打开的项目资料。'];
    return card([
      h('h3', { text: '当前交付概览' }),
      h('div', { class: 'c-kv-row' }, [h('span', { class: 'c-k', text: '项目' }), h('span', { class: 'c-v', text: projectName })]),
      h('div', { class: 'c-kv-row' }, [h('span', { class: 'c-k', text: '页面 / 修订' }), h('span', { class: 'c-v', text: `${pageCount} 页 · ${revCount} 个修订` })]),
      h('div', { class: 'c-kv-row' }, [h('span', { class: 'c-k', text: '演示基线' }), h('span', { class: 'c-v', text: baseline?.revisionId || '未设置（默认最新）' })]),
      h('h3', { text: '交付说明', style: { marginTop: '14px' } }),
      h('ul', { class: 'c-export-tips' }, tips.map((line) => h('li', { text: line }))),
    ], { class: 'c-export-aside' });
  }
  function render() {
    content.replaceChildren();
    if (!workspaceId && tab !== 'import') { content.append(empty('请先打开一个已登记项目，再导出原型或评审资料。', button('去工作台', { tone: 'primary', onClick: () => navigate('/workbench') })), message); return; }
    const tabs = h('div', { class: 'c-export-tabs', role: 'tablist', 'aria-label': '交付方式' }); [['prototype', '导出原型'], ['review', '评审包'], ['import', '导入工作区包']].forEach(([value, label]) => tabs.append(button(label, { class: value === tab ? 'c-on' : '', role: 'tab', 'aria-selected': String(value === tab), onClick: () => { if (!busy) { tab = value; render(); } } }))); content.append(tabs);
    let mainCard;
    if (tab === 'prototype') {
      const revision = h('select', { class: 'c-select', 'aria-label': '选择版本', onChange: (event) => { selectedRevision = event.target.value; inspection = null; } }); selectRevisionOptions(revision);
      const entryPages = snapshot.index?.pages || [];
      const entry = h('select', { class: 'c-select', 'aria-label': '入口页面' }, [option('选择入口页面', '', !selectedEntry), ...entryPages.map((item) => option(pageLabel(item, snapshot.index), item.pageId || item.id, (item.pageId || item.id) === selectedEntry))]);
      entry.addEventListener('change', (event) => { selectedEntry = event.target.value; inspection = null; });
      const scenarios = snapshot.index?.scenarios || snapshot.project?.scenarios || []; const scene = h('select', { class: 'c-select', 'aria-label': '场景' }, [option('默认场景', '', !selectedScenario), ...scenarios.map((item) => option(scenarioLabel(item, scenarios), scenarioValue(item), scenarioValue(item) === selectedScenario))]); scene.addEventListener('change', (event) => { selectedScenario = event.target.value; inspection = null; });
      const platformSelect = h('select', { class: 'c-select', value: platform, onChange: (event) => { platform = event.target.value; inspection = null; } }, platforms.map((item) => option(item.label, item.value, item.value === platform)));
      const diagnostics = h('div', { class: 'c-diagnostics' }); (inspection?.diagnostics || []).forEach((item) => diagnostics.append(h('p', { class: item.severity === 'error' ? 'c-error' : 'c-muted', text: item.message || '依赖提示' })));
      const result = h('div', { class: 'c-export-result' }); if (lastResult?.archivePath && lastResultTab === 'prototype' && tab === 'prototype') result.append(h('span', { text: '导出完成。' }), button('打开文件夹', { size: 'sm', onClick: openFolder }));
      mainCard = card([h('h2', { text: '导出可运行原型' }), h('p', { class: 'c-muted', text: '选择冻结版本、入口和平台，导出前会检查资源引用。如需携带问题与截图，请使用「评审包」页签。' }), h('label', { text: '版本' }), revision, h('label', { text: '入口页面' }), entry, h('label', { text: '场景' }), scene, h('label', { text: '平台' }), platformSelect, diagnostics, h('div', { class: 'c-actions' }, [button('检查依赖', { onClick: inspectPrototype, disabled: busy }), button('选择位置并导出', { tone: 'primary', onClick: exportPrototype, disabled: busy || !inspection || inspection.diagnostics?.some((item) => item.severity === 'error') })]), result, message], { class: 'c-export-card' });
    } else if (tab === 'review') {
      const result = h('div', { class: 'c-export-result' }); if (lastResult?.archivePath && lastResultTab === 'review' && tab === 'review') result.append(h('span', { text: '导出完成。' }), button('打开文件夹', { size: 'sm', onClick: openFolder }));
      mainCard = card([h('h2', { text: '导出评审包' }), h('p', { class: 'c-muted', text: '评审包包含已保存的问题、流程及相关截图。导出配置只保留在本机本次选择。' }), h('div', { class: 'c-actions' }, [button('导出评审包', { tone: 'primary', onClick: () => void exportPackage('review'), disabled: busy }), button('导出完整备份', { onClick: () => void exportPackage('backup'), disabled: busy })]), result, message], { class: 'c-export-card' });
    } else {
      const preview = h('div', { class: 'c-import-preview' }); if (importPreview) preview.append(h('p', { text: `${importPreview.manifest?.name || '工作区包'} 已检查，可以选择导入方式。` }), h('p', { class: 'c-muted', text: (importPreview.diagnostics || []).join ? (importPreview.diagnostics || []).join(' ') : '检查通过。' })); else preview.append(h('p', { class: 'c-muted', text: '选择一个石标工作区包进行检查。' }));
      const modeSelect = h('select', { class: 'c-select', value: mode, onChange: (event) => { mode = event.target.value; render(); } }, [option('独立导入', 'independent', mode === 'independent'), option('合并到当前工作区', 'merge', mode === 'merge'), option('恢复当前工作区', 'restore', mode === 'restore')]);
      const confirm = h('label', { class: 'c-check', hidden: mode !== 'restore' }, [h('input', { type: 'checkbox', checked: confirmRebind, onChange: (event) => { confirmRebind = event.target.checked; render(); } }), '确认替换当前工作区资料']);
      mainCard = card([h('h2', { text: '导入工作区包' }), preview, button('选择并检查文件', { onClick: inspectPackage, disabled: busy }), h('label', { text: '导入方式' }), modeSelect, confirm, h('div', { class: 'c-actions' }, [button('开始导入', { tone: 'primary', onClick: importPackage, disabled: busy || !importPreview || (mode === 'restore' && !confirmRebind) })]), message], { class: 'c-export-card' });
    }
    content.append(h('div', { class: 'c-export-layout' }, [mainCard, buildAside()]));
  }
  render();
}
