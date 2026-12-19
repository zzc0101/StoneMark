import { h, button, card, empty, status, promptDialog } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { candidateFileLabel, formatProjectDisplayName, moduleLabel, pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

function cleanError() { return '工作区服务未完成请求'; }
function pageStatus(value) { return ({ present: '已登记', missing: '缺失', invalid: '不可用', unsafe: '不安全' })[value] || '待检查'; }

export async function mountProjectsManage(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-project-manage' });
  const head = h('header', { class: 'c-page-head' }, [h('h1', { text: '项目管理' }), h('p', { class: 'c-lead', text: '查看页面清单、登记候选页面、检查缺失资源并重新定位项目。' })]);
  head.append(h('div', { class: 'c-actions' }, [button([iconEl('arrow-right'), h('span', { text: '在画布打开' })], { tone: 'primary', onClick: () => navigate('/workbench') }), button([iconEl('layers'), h('span', { text: '模板' })], { onClick: () => navigate('/projects/templates') }), button([iconEl('arrow-left'), h('span', { text: '返回项目列表' })], { onClick: () => navigate('/projects') })])); page.append(head);
  const content = h('section', { class: 'c-content-block' }); page.append(content); root.replaceChildren(page);
  content.append(h('div', { class: 'c-loading', text: '正在准备项目索引…' }));
  try {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const requested = ctx.search?.get('workspace') || params.workspaceId || snapshot.workspaceId;
    const entries = await window.stonemarkDesktop?.listProjects?.() || [];
    const item = entries.find((entry) => entry.workspaceId === requested) || entries[0];
    if (!item) { content.replaceChildren(empty('还没有已登记项目。先打开一个本地目录开始。', button('打开项目', { tone: 'primary', onClick: () => window.stonemarkViewBridge?.openProject?.() }))); return; }
    const index = await window.stonemarkDesktop.projectIndex(item.workspaceId);
    if (!ctx.isCurrent?.()) return;
    renderIndex(content, item, index);
  } catch (error) { content.replaceChildren(h('div', { class: 'c-error', role: 'alert' }, [h('strong', { text: '项目索引读取失败。' }), h('p', { text: `影响：页面登记和缺失检查暂时不可用。下一步：重新打开项目或重新定位后重试。` }), h('small', { text: cleanError(error) })])); }
}

async function renderIndex(content, item, index) {
  const project = index.project || {}; const pages = index.pages || []; const candidates = index.candidates || []; const scenarios = index.scenarios || project.scenarios || [];
  const rescan = button([iconEl('refresh'), h('span', { text: '重新扫描' })], { title: '重新扫描项目目录中的页面', onClick: async (event) => {
    event.currentTarget.disabled = true;
    try { const next = await window.stonemarkDesktop.projectIndex(item.workspaceId); await renderIndex(content, item, next); }
    catch { window.stonemarkReviewMessage?.('重新扫描失败。请稍后重试。'); }
    finally { event.currentTarget.disabled = false; }
  } });
  const relocate = button([iconEl('locate'), h('span', { text: '重新定位' })], { title: '重新指定本地原型目录位置', onClick: async () => {
    try { const moved = await window.stonemarkDesktop.relocate(item.workspaceId); if (moved) window.stonemarkViewBridge?.adoptWorkspace?.(moved); }
    catch (error) { window.stonemarkReviewMessage?.(`重新定位失败：${cleanError(error)}。请确认目录仍可访问。`); }
  } });
  const displayProjectName = formatProjectDisplayName(project.name || item.name || '未命名项目');
  const summary = h('div', { class: 'c-manage-summary' }, [h('div', { class: 'c-manage-name', text: displayProjectName }), h('div', { class: 'c-manage-meta', text: `${project.modules?.length || 0} 个模块 · ${pages.length + candidates.length} 个页面` }), h('div', { class: 'c-manage-actions' }, [rescan, relocate])]);
  const tree = h('div', { class: 'c-manage-tree' });
  const grouped = new Map((project.modules || []).map((module) => [module.id, { module, pages: [] }]));
  for (const page of pages) grouped.get(page.moduleId)?.pages.push(page);
  for (const { module, pages: listed } of grouped.values()) { const section = h('section', { class: 'c-module' }, [h('h2', { text: moduleLabel(module) })]); for (const current of listed) { const fileName = String(current.path || '').split('/').filter(Boolean).pop() || ''; const metaText = fileName ? `${fileName} · ${pageStatus(current.status)}` : pageStatus(current.status); section.append(h('div', { class: 'c-tree-row c-tree-child' }, [h('span', { text: pageLabel(current, index) }), h('span', { class: 'c-tree-meta', text: metaText }), current.status === 'missing' ? status('缺失', 'draft') : null])); } tree.append(section); }
  const candidateCard = card([h('h2', { text: '待登记页面' }), candidates.length ? h('div', { class: 'c-candidate-list' }, candidates.map((candidate) => h('div', { class: 'c-tree-row c-tree-child' }, [h('span', { text: candidateFileLabel(candidate) }), button('登记', { size: 'sm', onClick: () => registerCandidate(item, index, candidate, content) })]))) : h('p', { class: 'c-muted', text: '没有待登记页面。' })], { class: 'c-manage-card' });
  const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
  const isActiveWorkspace = activeWorkspaceId === item.workspaceId;
  let workspaceSettings = { network: { allowedOrigins: [] } };
  let settingsVersion = null;
  if (isActiveWorkspace) {
    try { const result = await window.stonemarkDesktop?.getWorkspaceSettings?.(); workspaceSettings = result?.settings || { network: { allowedOrigins: [] } }; settingsVersion = result?.version ?? null; } catch { workspaceSettings = { network: { allowedOrigins: [] } }; }
  }
  const projectName = h('input', { class: 'c-input', value: displayProjectName, 'aria-label': '项目名称', readOnly: true, title: '项目名称来自项目清单 stonemark.project.json' });
  const entry = h('select', { class: 'c-input', disabled: !isActiveWorkspace }, [h('option', { value: '', text: '继承项目默认' }), ...pages.map((page) => h('option', { value: page.pageId, text: pageLabel(page, index) }))]);
  entry.value = workspaceSettings.defaultEntryPageId || project.entryPageId || '';
  const viewport = h('select', { class: 'c-input', disabled: !isActiveWorkspace }, [['responsive', '自适应'], ['desktop', '桌面 1440 × 900'], ['mobile', '手机 390 × 844'], ['custom', '自定义']].map(([value, label]) => h('option', { value, text: label })));
  viewport.value = workspaceSettings.viewport?.mode || 'responsive';
  const customWidth = h('input', { class: 'c-input', type: 'number', min: 240, max: 2560, value: String(workspaceSettings.viewport?.width || 1280), 'aria-label': '自定义宽度', placeholder: '宽 (240-2560)', disabled: !isActiveWorkspace });
  const customHeight = h('input', { class: 'c-input', type: 'number', min: 240, max: 2560, value: String(workspaceSettings.viewport?.height || 800), 'aria-label': '自定义高度', placeholder: '高 (240-2560)', disabled: !isActiveWorkspace });
  const customRow = h('div', { class: 'c-actions', hidden: viewport.value !== 'custom', style: { marginTop: '6px' } }, [customWidth, customHeight]);
  viewport.addEventListener('change', () => { customRow.hidden = viewport.value !== 'custom'; });
  const scenario = h('select', { class: 'c-input', disabled: !isActiveWorkspace }, [h('option', { value: '', text: '继承项目默认' }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios) }))]);
  let noScenario = workspaceSettings.defaultScenarioId === null && !scenarios.length;
  const projectDefaultScene = project.defaultScenarioId;
  scenario.value = noScenario ? '' : (workspaceSettings.defaultScenarioId || projectDefaultScene || '');
  scenario.addEventListener('change', () => { noScenario = false; });
  const saveDefaults = button('保存', { tone: 'primary', disabled: !isActiveWorkspace, onClick: async (event) => {
    event.currentTarget.disabled = true;
    try {
      const mode = viewport.value;
      const existingZoom = workspaceSettings.viewport?.zoom ?? 'fit';
      let nextViewport;
      if (mode === 'responsive') nextViewport = { mode: 'responsive', zoom: 'fit' };
      else if (mode === 'desktop') nextViewport = { mode: 'desktop', width: 1440, height: 900, zoom: existingZoom };
      else if (mode === 'mobile') nextViewport = { mode: 'mobile', width: 390, height: 844, zoom: existingZoom };
      else {
        const w = Number(customWidth.value), hVal = Number(customHeight.value);
        if (!Number.isInteger(w) || !Number.isInteger(hVal) || w < 240 || w > 2560 || hVal < 240 || hVal > 2560) {
          window.stonemarkReviewMessage?.('自定义视口宽高需为 240–2560 之间的整数。');
          return;
        }
        nextViewport = { mode: 'custom', width: w, height: hVal, zoom: existingZoom };
      }
      const next = {
        network: workspaceSettings.network || { allowedOrigins: [] },
        ...(entry.value ? { defaultEntryPageId: entry.value } : {}),
        ...(noScenario ? { defaultScenarioId: null } : (scenario.value ? { defaultScenarioId: scenario.value } : {})),
        viewport: nextViewport,
      };
      const result = await window.stonemarkDesktop?.saveWorkspaceSettings?.({ settings: next, expectedVersion: settingsVersion }, item.workspaceId);
      workspaceSettings = result?.settings || next; settingsVersion = result?.version ?? settingsVersion; window.stonemarkReviewMessage?.('项目默认值已保存。');
    } catch { window.stonemarkReviewMessage?.('项目默认值保存失败，请稍后重试。'); }
    finally { event.currentTarget.disabled = false; }
  }});
  const settings = card([h('h2', { text: '项目默认值' }), !isActiveWorkspace ? h('p', { class: 'c-muted', text: '打开此项目画布后可编辑该项目的默认入口、视口与场景。' }) : null, h('label', { text: '项目名称' }), projectName, h('label', { text: '默认入口' }), entry, h('label', { text: '默认视口' }), viewport, customRow, h('label', { text: '默认场景' }), scenario, h('div', { class: 'c-actions' }, saveDefaults)], { class: 'c-manage-card' });
  const archive = button('归档项目', { onClick: async () => { try { if (typeof window.stonemarkDesktop?.archiveProject !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.archiveProject(item.workspaceId); window.stonemarkReviewMessage?.('项目已归档，源目录和石标数据均保留。'); navigate('/projects'); } catch { window.stonemarkReviewMessage?.('归档失败。影响：项目仍保持当前状态。下一步：检查工作区服务后重试。'); } } });
  const remove = button('移入回收站', { tone: 'danger', onClick: async () => { const expected = project.name || item.name || ''; const typed = await promptDialog({ title: '移入回收站', description: `项目登记将在回收站保留 7 天，不会删除源目录。请输入“${expected}”以确认。`, label: '确认项目名称', placeholder: expected, confirmText: '移入回收站', confirmTone: 'danger', expectedValue: expected }); if (typed !== expected) return; try { if (typeof window.stonemarkDesktop?.deleteProject !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.deleteProject(item.workspaceId); window.stonemarkReviewMessage?.('项目已移入回收站，源目录和石标数据均保留。'); navigate('/projects'); } catch { window.stonemarkReviewMessage?.('移入回收站失败。影响：项目仍可使用。下一步：检查工作区服务后重试。'); } } });
  const saveTemplate = button('保存为模板', { onClick: async () => { const name = await promptDialog({ title: '保存为项目模板', description: '模板仅保存项目清单结构（模块、页面与场景约定），不复制源文件。', label: '模板名称', defaultValue: project.name || '项目模板', placeholder: '例如：商品运营原型模板', confirmText: '保存模板' }); if (!name?.trim()) return; try { if (typeof window.stonemarkDesktop?.saveProjectTemplate !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.saveProjectTemplate({ workspaceId: item.workspaceId, name: name.trim() }); window.stonemarkReviewMessage?.('模板已保存。模板只包含项目清单结构，不复制源文件。'); } catch { window.stonemarkReviewMessage?.('模板保存失败。影响：模板未创建。下一步：检查工作区服务后重试。'); } } });
  const danger = card([h('h2', { text: '项目生命周期' }), h('p', { class: 'c-muted', text: '归档会从活动列表隐藏，移入回收站会保留 7 天。删除只移除石标登记和评审记录标记，不会移动或删除源文件。' }), h('div', { class: 'c-actions' }, [archive, saveTemplate, remove])], { class: 'c-manage-card c-danger-note' });
  content.replaceChildren(summary, h('div', { class: 'c-manage-grid' }, [card([h('h2', { text: '页面与模块' }), tree], { class: 'c-manage-card' }), h('div', {}, [candidateCard, settings, danger])]));
}
async function registerCandidate(item, index, candidate, content) { try { const updated = await window.stonemarkDesktop.registerPage(item.workspaceId, { manifestVersion: index.manifestVersion, path: candidate.path, moduleDirectory: candidate.suggestedModuleDirectory || '.', name: candidate.name || '新页面' }); window.stonemarkReviewMessage?.('页面已登记。'); renderIndex(content, item, updated); } catch (error) { window.stonemarkReviewMessage?.(`页面登记失败：${cleanError(error)}。请重新扫描后再试。`); } }
