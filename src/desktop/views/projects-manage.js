import { h, button, card, empty, enhanceSelect, status, promptDialog } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { candidateFileLabel, formatProjectDisplayName, moduleLabel, pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';
import { onLocaleChange } from '../ui/i18n.js';

function cleanError() { return '工作区服务未完成请求'; }
function pageStatus(value) { return ({ present: '已登记', missing: '缺失', invalid: '不可用', unsafe: '不安全' })[value] || '待检查'; }

async function activateWorkspace(workspaceId) {
  if (!workspaceId) return false;
  const activeId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
  if (activeId === workspaceId) return true;
  if (typeof window.stonemarkDesktop?.openRegistered !== 'function') {
    throw new Error('工作区服务不可用');
  }
  const opened = await window.stonemarkDesktop.openRegistered(workspaceId);
  await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
  window.dispatchEvent(new Event('stonemark:issues-updated'));
  return true;
}

export async function mountProjectsManage(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-project-manage' });
  const head = h('header', { class: 'c-page-head' }, [h('h1', { text: '项目管理' }), h('p', { class: 'c-lead', text: '查看页面清单、登记候选页面、检查缺失资源并重新定位项目。' })]);
  let currentItem = null;
  const openInWorkbenchBtn = button([iconEl('arrow-right'), h('span', { text: '在画布打开' })], {
    tone: 'primary',
    dataset: { manageOpenWorkbench: '' },
    onClick: async () => {
      if (currentItem?.workspaceId) {
        openInWorkbenchBtn.disabled = true;
        try {
          await activateWorkspace(currentItem.workspaceId);
          navigate('/workbench');
        } catch {
          window.stonemarkReviewMessage?.('无法切换到该项目，请检查目录是否仍可访问后重试。');
        } finally {
          if (openInWorkbenchBtn.isConnected) openInWorkbenchBtn.disabled = false;
        }
        return;
      }
      navigate('/workbench');
    },
  });
  head.append(h('div', { class: 'c-actions c-subpage-actions' }, [
    button([iconEl('arrow-left'), h('span', { text: '返回项目列表' })], { class: 'c-ghost', onClick: () => navigate('/projects') }),
    h('span', { class: 'c-grow' }),
    button([iconEl('trash'), h('span', { text: '回收站' })], { class: 'c-ghost c-trash-entry-btn', onClick: () => navigate('/projects/trash') }),
    openInWorkbenchBtn,
  ])); page.append(head);
  const content = h('section', { class: 'c-content-block' }); page.append(content); root.replaceChildren(page);
  content.append(h('div', { class: 'c-loading', text: '正在准备项目索引…' }));
  try {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const requested = ctx.search?.get('workspace') || params.workspaceId || snapshot.workspaceId;
    const entries = await window.stonemarkDesktop?.listProjects?.() || [];
    const item = entries.find((entry) => entry.workspaceId === requested) || entries[0];
    currentItem = item || null;
    if (!item) { content.replaceChildren(empty('还没有已登记项目。先打开一个本地目录开始。', button('打开本地目录', { tone: 'primary', onClick: () => navigate('/import') }))); return; }
    const index = await window.stonemarkDesktop.projectIndex(item.workspaceId);
    if (!ctx.isCurrent?.()) return;
    let activeDropdowns = [];
    const dropdownCtx = {
      dispose() {
        for (const dd of activeDropdowns) dd.destroy?.();
        activeDropdowns = [];
      },
      register(dd) {
        activeDropdowns.push(dd);
        return dd;
      },
    };
    await renderIndex(content, item, index, dropdownCtx);
    const unsubLocale = onLocaleChange(() => {
      if (!ctx.isCurrent?.()) return;
      const latestDisplayName = formatProjectDisplayName(index?.project?.name || item.name || '未命名项目');
      const nameHeading = content.querySelector('.c-manage-name');
      if (nameHeading) nameHeading.textContent = latestDisplayName;
      const nameInput = content.querySelector('input[aria-label="项目名称"], input[aria-label="Project Name"]');
      if (nameInput && nameInput.readOnly) nameInput.value = latestDisplayName;
    });
    ctx.cleanup?.(() => {
      dropdownCtx.dispose();
      unsubLocale?.();
    });
  } catch (error) { content.replaceChildren(h('div', { class: 'c-error', role: 'alert' }, [h('strong', { text: '项目索引读取失败。' }), h('p', { text: `影响：页面登记和缺失检查暂时不可用。下一步：重新打开项目或重新定位后重试。` }), h('small', { text: cleanError(error) })])); }
}

async function renderIndex(content, item, index, dropdownCtx = null) {
  dropdownCtx?.dispose?.();
  const project = index.project || {}; const pages = index.pages || []; const candidates = index.candidates || []; const scenarios = index.scenarios || project.scenarios || [];
  const rescan = button([iconEl('refresh'), h('span', { text: '重新扫描' })], { 'data-tooltip': '重新扫描项目目录中的页面', onClick: async (event) => {
    event.currentTarget.disabled = true;
    try { const next = await window.stonemarkDesktop.projectIndex(item.workspaceId); await renderIndex(content, item, next, dropdownCtx); }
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
  const candidateCard = card([h('h2', { text: '待登记页面' }), candidates.length ? h('div', { class: 'c-candidate-list' }, candidates.map((candidate) => h('div', { class: 'c-tree-row c-tree-child' }, [h('span', { text: candidateFileLabel(candidate) }), button('登记', { size: 'sm', onClick: () => registerCandidate(item, index, candidate, content, dropdownCtx) })]))) : h('p', { class: 'c-muted', text: '没有待登记页面。' })], { class: 'c-manage-card' });
  const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
  const isActiveWorkspace = activeWorkspaceId === item.workspaceId;
  let workspaceSettings = { network: { allowedOrigins: [] } };
  let settingsVersion = null;
  let canSaveNetworkDirectly = isActiveWorkspace;
  try {
    const result = isActiveWorkspace
      ? await window.stonemarkDesktop?.getWorkspaceSettings?.()
      : await window.stonemarkDesktop?.getWorkspaceSettings?.(item.workspaceId);
    if (result && (!result.workspaceId || result.workspaceId === item.workspaceId)) {
      workspaceSettings = result.settings || { network: { allowedOrigins: [] } };
      settingsVersion = result.version ?? null;
      if (!isActiveWorkspace && result.workspaceId === item.workspaceId) canSaveNetworkDirectly = true;
    }
  } catch { workspaceSettings = { network: { allowedOrigins: [] } }; }
  const projectName = h('input', { class: 'c-input', value: displayProjectName, 'aria-label': '项目名称', readOnly: true, title: '项目名称来自项目清单 stonemark.project.json' });
  const entry = h('select', { class: 'c-input', 'aria-label': '默认入口', disabled: !isActiveWorkspace }, [h('option', { value: '', text: '继承项目默认' }), ...pages.map((page) => h('option', { value: page.pageId, text: pageLabel(page, index) }))]);
  entry.value = workspaceSettings.defaultEntryPageId || project.entryPageId || '';
  const entryDropdown = enhanceSelect(entry, { size: 'md', className: 'c-dropdown-block' });
  dropdownCtx?.register?.(entryDropdown);
  const viewport = h('select', { class: 'c-input', 'aria-label': '默认视口', disabled: !isActiveWorkspace }, [['responsive', '自适应'], ['desktop', '桌面 1440 × 900'], ['mobile', '手机 390 × 844'], ['custom', '自定义']].map(([value, label]) => h('option', { value, text: label })));
  viewport.value = workspaceSettings.viewport?.mode || 'responsive';
  const viewportDropdown = enhanceSelect(viewport, { size: 'md', className: 'c-dropdown-block' });
  dropdownCtx?.register?.(viewportDropdown);
  const customWidth = h('input', { class: 'c-input', type: 'number', min: 240, max: 2560, value: String(workspaceSettings.viewport?.width || 1280), 'aria-label': '自定义宽度', placeholder: '宽 (240-2560)', disabled: !isActiveWorkspace });
  const customHeight = h('input', { class: 'c-input', type: 'number', min: 240, max: 2560, value: String(workspaceSettings.viewport?.height || 800), 'aria-label': '自定义高度', placeholder: '高 (240-2560)', disabled: !isActiveWorkspace });
  const customRow = h('div', { class: 'c-actions', hidden: viewport.value !== 'custom', style: { marginTop: '6px' } }, [customWidth, customHeight]);
  viewport.addEventListener('change', () => { customRow.hidden = viewport.value !== 'custom'; });
  const scenario = h('select', { class: 'c-input', 'aria-label': '默认场景', disabled: !isActiveWorkspace }, [h('option', { value: '', text: '继承项目默认' }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios) }))]);
  let noScenario = workspaceSettings.defaultScenarioId === null && !scenarios.length;
  const projectDefaultScene = project.defaultScenarioId;
  scenario.value = noScenario ? '' : (workspaceSettings.defaultScenarioId || projectDefaultScene || '');
  scenario.addEventListener('change', () => { noScenario = false; });
  const scenarioDropdown = enhanceSelect(scenario, { size: 'md', className: 'c-dropdown-block' });
  dropdownCtx?.register?.(scenarioDropdown);
  const saveDefaults = button('保存', { ...(isActiveWorkspace ? { tone: 'primary' } : {}), disabled: !isActiveWorkspace, onClick: async (event) => {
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
  const activateAndEditBtn = !isActiveWorkspace
    ? button([iconEl('play'), h('span', { text: '设为当前项目并编辑' })], {
      size: 'sm',
      dataset: { manageActivateWorkspace: item.workspaceId },
      onClick: async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        try {
          await activateWorkspace(item.workspaceId);
          window.stonemarkReviewMessage?.(`已切换当前项目为「${displayProjectName}」，现可编辑默认设置。`);
          await renderIndex(content, item, index, dropdownCtx);
        } catch {
          if (btn.isConnected) btn.disabled = false;
          window.stonemarkReviewMessage?.('切换当前项目失败，请检查项目目录是否可用后重试。');
        }
      },
    })
    : null;
  const settings = card([h('h2', { text: '项目默认值' }), !isActiveWorkspace ? h('div', { class: 'c-actions', style: { marginBottom: '10px' } }, [h('p', { class: 'c-muted', text: '当前未激活此项目，切换后即可编辑默认入口、视口与场景。' }), activateAndEditBtn]) : null, h('label', { text: '项目名称' }), projectName, h('label', { text: '默认入口' }), entryDropdown, h('label', { text: '默认视口' }), viewportDropdown, customRow, h('label', { text: '默认场景' }), scenarioDropdown, h('div', { class: 'c-actions' }, saveDefaults)], { class: 'c-manage-card' });

  // 单项目外部访问域名白名单（从全局设置统一收归至项目管理）
  const originsInput = h('textarea', {
    class: 'c-input c-mono',
    rows: 4,
    value: (workspaceSettings.network?.allowedOrigins || []).join('\n'),
    placeholder: '每行一个 https://... 外部访问域名，例如：\nhttps://cdn.example.com',
    'aria-label': '外部访问域名白名单',
    dataset: { manageAllowedOrigins: '' },
    disabled: !canSaveNetworkDirectly,
  });
  const originsError = h('p', { class: 'c-field-error', hidden: true, role: 'alert' });
  originsInput.addEventListener('input', () => {
    originsInput.classList.remove('c-field-invalid');
    originsError.hidden = true;
    originsError.textContent = '';
  });
  const parseAllowedOrigins = (rawText) => {
    const lines = String(rawText || '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    const normalized = [];
    for (const line of lines) {
      try {
        const parsed = new URL(line);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          return { ok: false, error: `「${line}」不是有效的 http:// 或 https:// 域名。` };
        }
        if (!normalized.includes(parsed.origin)) normalized.push(parsed.origin);
      } catch {
        return { ok: false, error: `「${line}」格式无效，请填写完整域名（例如 https://cdn.example.com）。` };
      }
    }
    return { ok: true, origins: normalized };
  };
  const saveOriginsBtn = button('保存白名单', {
    size: 'sm',
    ...(canSaveNetworkDirectly ? { tone: 'primary' } : {}),
    disabled: !canSaveNetworkDirectly,
    dataset: { manageSaveOrigins: '' },
    onClick: async (event) => {
      const btn = event.currentTarget;
      const parsed = parseAllowedOrigins(originsInput.value);
      if (!parsed.ok) {
        originsInput.classList.add('c-field-invalid');
        originsError.textContent = parsed.error;
        originsError.hidden = false;
        return;
      }
      btn.disabled = true;
      try {
        const next = {
          ...workspaceSettings,
          network: { allowedOrigins: parsed.origins },
        };
        const result = isActiveWorkspace
          ? await window.stonemarkDesktop?.saveWorkspaceSettings?.({ settings: next, expectedVersion: settingsVersion }, item.workspaceId)
          : await window.stonemarkDesktop?.saveWorkspaceSettings?.({ settings: next, expectedVersion: settingsVersion }, item.workspaceId, { allowInactive: true });
        workspaceSettings = result?.settings || next;
        settingsVersion = result?.version ?? settingsVersion;
        originsInput.value = (workspaceSettings.network?.allowedOrigins || parsed.origins).join('\n');
        window.stonemarkReviewMessage?.('外部访问域名白名单已保存。');
      } catch {
        window.stonemarkReviewMessage?.('外部访问域名白名单保存失败，请稍后重试。');
      } finally {
        if (btn.isConnected) btn.disabled = false;
      }
    },
  });
  const networkCard = card([
    h('h2', { text: '外部访问域名白名单' }),
    h('p', { class: 'c-muted', text: '原型预览默认拦截外部网络请求以保障安全；每行填写一个允许访问的 https://... 域名。' }),
    originsInput,
    originsError,
    h('div', { class: 'c-actions' }, [saveOriginsBtn]),
  ], { class: 'c-manage-card', dataset: { manageNetworkCard: item.workspaceId } });
  const archive = button('归档项目', { onClick: async () => { try { if (typeof window.stonemarkDesktop?.archiveProject !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.archiveProject(item.workspaceId); window.stonemarkReviewMessage?.('项目已归档，源目录和石标数据均保留。'); navigate('/projects'); } catch { window.stonemarkReviewMessage?.('归档失败。影响：项目仍保持当前状态。下一步：检查工作区服务后重试。'); } } });
  const remove = button('移入回收站', { tone: 'danger', onClick: async () => { const expected = project.name || item.name || ''; const typed = await promptDialog({ title: '移入回收站', description: `项目登记将在回收站保留 7 天，不会删除源目录。请输入“${expected}”以确认。`, label: '确认项目名称', placeholder: expected, confirmText: '移入回收站', confirmTone: 'danger', expectedValue: expected }); if (typed !== expected) return; try { if (typeof window.stonemarkDesktop?.deleteProject !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.deleteProject(item.workspaceId); window.stonemarkReviewMessage?.('项目已移入回收站，源目录和石标数据均保留。'); navigate('/projects'); } catch { window.stonemarkReviewMessage?.('移入回收站失败。影响：项目仍可使用。下一步：检查工作区服务后重试。'); } } });
  const danger = card([h('h2', { text: '项目生命周期' }), h('p', { class: 'c-muted', text: '归档会从活动列表隐藏，移入回收站会保留 7 天。删除只移除石标登记和评审记录标记，不会移动或删除源文件。' }), h('div', { class: 'c-actions' }, [archive, remove])], { class: 'c-manage-card c-danger-note' });
  content.replaceChildren(summary, h('div', { class: 'c-manage-grid' }, [card([h('h2', { text: '页面与模块' }), tree], { class: 'c-manage-card' }), h('div', {}, [candidateCard, settings, networkCard, danger])]));
}
async function registerCandidate(item, index, candidate, content, dropdownCtx = null) { try { const updated = await window.stonemarkDesktop.registerPage(item.workspaceId, { manifestVersion: index.manifestVersion, path: candidate.path, moduleDirectory: candidate.suggestedModuleDirectory || '.', name: candidate.name || '新页面' }); window.stonemarkReviewMessage?.('页面已登记。'); renderIndex(content, item, updated, dropdownCtx); } catch (error) { window.stonemarkReviewMessage?.(`页面登记失败：${cleanError(error)}。请重新扫描后再试。`); } }
