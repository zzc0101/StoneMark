import { h, button, toast, AI_HOST_OPTIONS, getDefaultAIHost, setDefaultAIHost } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatPlatformLabel, formatProjectDisplayName } from '../ui/labels.js';
import { navigate } from '../ui/router.js';
import { getLocale, onLocaleChange } from '../ui/i18n.js';

const FALLBACK = {
  settings: { title:'设置', help:'管理主题外观、默认画布视口、AI 助手接入与本机服务状态。', general:'常规', ai:'AI 接入', diagnostics:'诊断', theme:'主题', themeSystem:'跟随系统', themeLight:'浅色', themeDark:'深色', viewport:'默认视口', network:'允许的网络来源', entry:'默认入口页面', scenario:'默认场景', save:'保存设置', saved:'设置已保存。', noWorkspace:'打开一个已登记工作区后可编辑工作区设置。', service:'服务状态', storage:'存储用量', retry:'重试', previewRecovery:'预览恢复', recoverPage:'重开当前页', recoverEntry:'从入口重开', recoverRetry:'重试桌面服务', openAI:'打开 AI 接入', handoff:'交接与连接诊断', diagnosticEmpty:'当前没有诊断信息。', diagnosticFailed:'诊断读取失败，请重试。', serviceFailed:'服务状态读取失败，请重试。', settingsFailed:'工作区设置读取失败，请重试。', resolved:'当前预览默认值', resolve:'解析预览默认值', unknown:'未知', responsive:'自适应', desktop:'桌面', mobile:'手机', custom:'自定义', fit:'适应窗口', inherit:'继承项目默认', none:'无场景', width:'宽', height:'高', originsHint:'每行一个 HTTP(S) 来源', language:'界面语言', languageZh:'简体中文', statusReady:'已就绪', statusNotReady:'未就绪' },
  quality: { liveReady:'已应用主题：{theme}', liveSaved:'设置已保存。', errorRetry:'操作失败，请重试。', empty:'暂无内容' },
};
const AI_PRECONFIG_PREFIX = 'stonemark.aiHostPreconfig.';
let messages = FALLBACK;
const t = (key, fallback = '') => key.split('.').reduce((value, part) => value?.[part], messages) || fallback;

async function loadLocale() {
  try {
    const response = await fetch(new URL('../locales/zh-CN.json', import.meta.url));
    if (response.ok) messages = { ...FALLBACK, ...(await response.json()) };
  } catch { /* file:// 不能 fetch 时继续使用嵌入的中文回退文案。 */ }
}

function context() { return window.stonemarkFlowContext?.() || window.stonemarkViewBridge?.snapshot?.() || {}; }
function workspaceId() { return context()?.workspaceId || null; }
function safeStorage() { try { return window.localStorage; } catch { return null; } }
function systemDark() { return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches); }
function applyTheme(mode, root) {
  const actual = mode === 'system' ? (systemDark() ? 'dark' : 'light') : mode;
  root.dataset.theme = actual;
  root.dataset.themePreference = mode;
  root.style.colorScheme = actual;
  return actual;
}
function readTheme() { const value = safeStorage()?.getItem('stonemark-theme'); return ['system', 'light', 'dark'].includes(value) ? value : 'system'; }
function saveTheme(mode) { try { safeStorage()?.setItem('stonemark-theme', mode); } catch { /* 本机存储不可用时仍应用当前会话主题。 */ } }

function readPreconfiguredHost(host) {
  try {
    const raw = safeStorage()?.getItem(`${AI_PRECONFIG_PREFIX}${host}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        host,
        command: typeof parsed.command === 'string' ? parsed.command : '',
        args: Array.isArray(parsed.args) ? parsed.args.map((line) => String(line)) : [],
        provider: typeof parsed.provider === 'string' ? parsed.provider : '',
        model: typeof parsed.model === 'string' ? parsed.model : '',
      };
    }
  } catch { /* ignore */ }
  return null;
}

function writePreconfiguredHost(host, configuration) {
  try {
    safeStorage()?.setItem(`${AI_PRECONFIG_PREFIX}${host}`, JSON.stringify({
      host,
      command: configuration.command || '',
      args: Array.isArray(configuration.args) ? configuration.args : [],
      provider: configuration.provider || '',
      model: configuration.model || '',
    }));
  } catch { /* ignore */ }
}

/** 未打开项目时生成的本机通用 MCP 配置模板（打开项目后会自动填入真实工作区 ID 与路径） */
export function buildLocalMcpTemplate(host) {
  const server = {
    command: 'stonemark',
    args: ['dist/mcp-cli/main.js'],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      STONEMARK_WORKSPACE_ID: '<打开项目后自动填入工作区 ID>',
    },
  };
  if (host === 'codex') {
    return `[mcp_servers.stonemark]\ncommand = ${JSON.stringify(server.command)}\nargs = [${server.args.map((a) => JSON.stringify(a)).join(', ')}]\n\n[mcp_servers.stonemark.env]\nELECTRON_RUN_AS_NODE = "1"\nSTONEMARK_WORKSPACE_ID = "<打开项目后自动填入工作区 ID>"\n`;
  }
  if (host === 'dsh') {
    return JSON.stringify([{
      insert: [{
        id: 'mcp-stonemark',
        name: '@deepseek-ai/dsh-mcp-client',
        config: { serverName: 'stonemark', transport: 'stdio', ...server },
      }],
    }], null, 2);
  }
  return JSON.stringify({ mcpServers: { stonemark: server } }, null, 2);
}

async function copyTextFallback(text) {
  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  return false;
}

function field(label, control, description) {
  const wrap = h('div', { class: 'c-settings-field' });
  wrap.append(h('label', { text: label }), control);
  if (description) wrap.append(h('small', { class: 'c-settings-muted', text: description }));
  return wrap;
}
function selectOption(value, label) { return h('option', { value, text: label }); }
function formatBytes(value) {
  const bytes = Number(value ?? 0);
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function mountSettings(root, _params = {}, routeCtx = {}) {
  const page = h('div', { class: 'c-settings' });
  root.replaceChildren(page);
  let theme = readTheme();
  const initialTab = routeCtx.search?.get('tab');
  let activeTab = ['general', 'ai', 'diagnostics'].includes(initialTab) ? initialTab : 'general';
  let selectedAIHost = getDefaultAIHost();
  let appPrefs = { defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: selectedAIHost };
  let version = null;
  let loadedWorkspace = null;
  let settings = {};
  let disposed = false;
  let revisionInfo = null;
  let dirtySaving = false;
  const listeners = [];
  const dirtyRegistry = new Map();

  const live = h('div', { class: 'c-settings-status', role: 'status', 'aria-live': 'polite' });
  const tabs = h('div', { class: 'c-settings-tabs', role: 'tablist', 'aria-label': '设置分区' });
  const panel = h('div', { class: 'c-settings-panel' });
  const host = document.querySelector('.c-ui') || page;
  applyTheme(theme, host);

  // 统一底部「未保存更改」悬浮条
  const dirtyTextEl = h('span', { class: 'c-settings-dirty-text', text: '有未保存更改' });
  const dirtyDiscardBtn = button('放弃', {
    class: 'c-btn c-sm c-ghost',
    dataset: { settingsDirtyDiscard: '' },
    onClick: () => {
      if (dirtySaving) return;
      for (const entry of dirtyRegistry.values()) {
        if (entry.isDirty()) entry.discard();
      }
      syncDirtyBar();
      say('已放弃未保存更改。');
      toast('已放弃未保存更改');
    },
  });
  const dirtySaveBtn = button([iconEl('check'), h('span', { text: '保存更改' })], {
    tone: 'primary',
    size: 'sm',
    dataset: { settingsDirtySave: '' },
    onClick: async () => {
      if (dirtySaving) return;
      const dirtyEntries = [...dirtyRegistry.values()].filter((entry) => entry.isDirty());
      if (!dirtyEntries.length) {
        syncDirtyBar();
        return;
      }
      dirtySaving = true;
      dirtySaveBtn.disabled = true;
      dirtyDiscardBtn.disabled = true;
      let allOk = true;
      try {
        for (const entry of dirtyEntries) {
          const ok = await entry.save();
          if (ok === false) allOk = false;
        }
        if (allOk && !disposed) {
          toast('设置更改已保存');
        }
      } finally {
        dirtySaving = false;
        dirtySaveBtn.disabled = false;
        dirtyDiscardBtn.disabled = false;
        syncDirtyBar();
      }
    },
  });
  const dirtyBar = h('div', {
    class: 'c-settings-dirty-bar',
    role: 'region',
    'aria-label': '未保存设置操作栏',
    'aria-hidden': 'true',
    dataset: { settingsDirtyBar: '' },
  }, [
    dirtyTextEl,
    h('div', { class: 'c-settings-dirty-actions' }, [dirtyDiscardBtn, dirtySaveBtn]),
  ]);

  function syncDirtyBar() {
    const dirtyCount = [...dirtyRegistry.values()].filter((entry) => {
      try { return Boolean(entry.isDirty()); } catch { return false; }
    }).length;
    const hasDirty = dirtyCount > 0;
    dirtyBar.classList.toggle('c-show', hasDirty);
    dirtyBar.setAttribute('aria-hidden', String(!hasDirty));
    dirtyTextEl.textContent = dirtyCount > 1 ? `有未保存更改（${dirtyCount} 项）` : '有未保存更改';
    for (const entry of dirtyRegistry.values()) {
      entry.onDirtyStateChange?.(hasDirty);
    }
  }

  function registerDirtyCard(id, entry) {
    dirtyRegistry.set(id, entry);
    syncDirtyBar();
  }

  function say(text, kind = 'info') { live.textContent = text; live.dataset.kind = kind; }
  function isCurrent(id) { return !disposed && id === workspaceId(); }
  function workspaceSnapshot() { return context(); }

  function buildThemeCard() {
    const card = h('section', { class: 'c-settings-card' });
    const controls = h('div', { class: 'c-settings-theme', role: 'group', 'aria-label': t('settings.theme', '主题') });
    const syncPressed = () => {
      controls.querySelectorAll('button[data-theme-option]').forEach((item) => {
        item.setAttribute('aria-pressed', String(item.dataset.themeOption === theme));
      });
    };
    for (const [value, label] of [['system', t('settings.themeSystem', '跟随系统')], ['light', t('settings.themeLight', '浅色')], ['dark', t('settings.themeDark', '深色')]]) {
      const control = button(label, { class: 'c-btn', 'data-theme-option': value, 'aria-pressed': String(theme === value), onClick: () => {
        theme = value; saveTheme(theme); if (window.stonemarkTheme?.set) window.stonemarkTheme.set(theme); else window.stonemarkDesktop?.setThemePreference?.(theme)?.catch?.(() => undefined); applyTheme(theme, host); syncPressed(); say(t('quality.liveReady', '已应用主题：{theme}').replace('{theme}', label));
      } });
      controls.append(control);
    }
    const onThemeChanged = (event) => {
      const nextPref = event?.detail?.preference;
      if (['system', 'light', 'dark'].includes(nextPref) && nextPref !== theme) {
        theme = nextPref;
        syncPressed();
      }
    };
    window.addEventListener('stonemark:theme-changed', onThemeChanged);
    listeners.push(() => window.removeEventListener('stonemark:theme-changed', onThemeChanged));
    card.append(h('h2', { text: t('settings.theme', '主题') }), controls);
    return card;
  }

  function buildLanguageCard() {
    const card = h('section', { class: 'c-settings-card', 'data-settings-language': 'true' });
    const controls = h('div', { class: 'c-settings-theme', role: 'group', 'aria-label': t('settings.language', '界面语言') });
    const currentLang = () => window.stonemarkLocale?.get?.() || getLocale();
    const syncPressed = () => {
      const active = currentLang();
      controls.querySelectorAll('button[data-locale-option]').forEach((item) => {
        item.setAttribute('aria-pressed', String(item.dataset.localeOption === active));
      });
    };
    for (const [value, label] of [['zh-CN', '简体中文'], ['en-US', 'English']]) {
      const control = button(label, {
        class: 'c-btn',
        'data-locale-option': value,
        'aria-pressed': String(currentLang() === value),
        onClick: () => {
          if (window.stonemarkLocale?.set) window.stonemarkLocale.set(value);
          else window.stonemarkDesktop?.setLocalePreference?.(value)?.catch?.(() => undefined);
          syncPressed();
          say(value === 'en-US' ? 'Language switched to: English' : '已切换界面语言为：简体中文');
        },
      });
      controls.append(control);
    }
    const unsubLocale = onLocaleChange(syncPressed);
    listeners.push(unsubLocale);
    card.append(
      h('h2', { text: t('settings.language', '界面语言') }),
      h('p', { class: 'c-settings-muted', text: '选择应用显示语言，将同步更新界面与顶部菜单栏。' }),
      controls,
    );
    return card;
  }

  function buildGeneral() {
    const fragment = document.createDocumentFragment();
    fragment.append(buildThemeCard(), buildLanguageCard());

    // 应用级偏好（本机持久化，未打开项目也可编辑）
    const appCard = h('section', { class: 'c-settings-card' });
    appCard.append(h('h2', { text: '应用级默认偏好' }), h('p', { class: 'c-settings-muted', text: '保存于本机桌面偏好，新项目或未单独配置的项目将继承这些默认值。' }));
    const appForm = h('div', { class: 'c-settings-form' });
    const viewport = h('select', { id: 'c-settings-viewport', 'aria-label': '应用级默认视口' });
    for (const [value, label] of [['responsive', t('settings.responsive', '自适应')], ['desktop', t('settings.desktop', '桌面')], ['mobile', t('settings.mobile', '手机')], ['custom', t('settings.custom', '自定义')]]) viewport.append(selectOption(value, label));
    const width = h('input', { id: 'c-settings-width', type: 'number', min: 240, max: 2560, inputMode: 'numeric' });
    const height = h('input', { id: 'c-settings-height', type: 'number', min: 240, max: 2560, inputMode: 'numeric' });
    const zoom = h('select', { id: 'c-settings-zoom', 'aria-label': t('settings.zoom', '缩放') });
    for (const [value, label] of [['fit', t('settings.fit', '适应窗口')], ['25', '25%'], ['50', '50%'], ['75', '75%'], ['100', '100%']]) zoom.append(selectOption(value, label));
    const defaultHost = h('select', { id: 'c-settings-default-host', 'aria-label': '默认 AI 宿主' });
    for (const [value, label] of AI_HOST_OPTIONS) defaultHost.append(selectOption(value, label));
    const widthField = field(t('settings.width', '宽'), width);
    const heightField = field(t('settings.height', '高'), height);
    const dimensions = h('div', { class: 'c-settings-inline' });
    dimensions.append(widthField, heightField);
    appForm.append(field('应用级默认视口', viewport), dimensions, field('应用级默认缩放', zoom), field('默认 AI 宿主', defaultHost));
    const syncDimensions = () => { const custom = viewport.value === 'custom'; widthField.hidden = !custom; heightField.hidden = !custom; };
    viewport.addEventListener('change', syncDimensions);
    syncDimensions();

    const normalizeOrigins = (raw) => String(raw || '').split(/\r?\n/u).map((v) => v.trim()).filter(Boolean).join('\n');
    const isAppDirty = () => {
      const baseVp = appPrefs.defaultViewport || { mode: 'responsive', zoom: 'fit' };
      const baseMode = baseVp.mode || 'responsive';
      const baseZoom = String(baseVp.zoom ?? 'fit');
      const baseHost = appPrefs.defaultAIHost || selectedAIHost;
      if (viewport.value !== baseMode || zoom.value !== baseZoom || defaultHost.value !== baseHost) return true;
      if (viewport.value === 'custom') {
        if (String(width.value ?? '') !== String(baseVp.width ?? '') || String(height.value ?? '') !== String(baseVp.height ?? '')) return true;
      }
      return false;
    };

    const restoreAppSnapshot = () => {
      const baseVp = appPrefs.defaultViewport || { mode: 'responsive', zoom: 'fit' };
      viewport.value = baseVp.mode || 'responsive';
      width.value = baseVp.width ?? '';
      height.value = baseVp.height ?? '';
      zoom.value = String(baseVp.zoom ?? 'fit');
      defaultHost.value = appPrefs.defaultAIHost || selectedAIHost;
      syncDimensions();
    };

    const saveAppPrefs = async () => {
      const mode = viewport.value;
      const widthValue = Number(width.value);
      const heightValue = Number(height.value);
      if (mode === 'custom' && (!Number.isInteger(widthValue) || !Number.isInteger(heightValue) || widthValue < 240 || heightValue < 240)) {
        say(t('settings.invalidViewport', '自定义视口需要填写有效的宽和高。'), 'error');
        return false;
      }
      const nextPrefs = {
        defaultViewport: { mode, zoom: zoom.value === 'fit' ? 'fit' : Number(zoom.value), ...(mode === 'custom' ? { width: widthValue, height: heightValue } : {}) },
        defaultAIHost: defaultHost.value,
      };
      try {
        saveAppBtn.disabled = true;
        if (window.stonemarkDesktop?.setAppPreferences) appPrefs = await window.stonemarkDesktop.setAppPreferences(nextPrefs);
        else appPrefs = nextPrefs;
        selectedAIHost = setDefaultAIHost(nextPrefs.defaultAIHost);
        say('应用级默认偏好已保存。');
        syncDirtyBar();
        return true;
      } catch {
        say('应用偏好保存失败，请重试。', 'error');
        return false;
      } finally {
        saveAppBtn.disabled = false;
      }
    };

    const saveAppBtn = button('保存应用偏好', { class: 'c-btn', onClick: () => void saveAppPrefs() });
    appForm.append(h('div', { class: 'c-settings-actions' }, [saveAppBtn]));
    appCard.append(appForm);
    fragment.append(appCard);

    // 当前项目工作区设置
    const snap = workspaceSnapshot();
    const rawProjectTitle = snap.index?.project?.name || snap.project?.name || '';
    const projectTitle = rawProjectTitle ? formatProjectDisplayName(rawProjectTitle) : '';
    const card = h('section', { class: 'c-settings-card' });
    card.append(h('h2', { text: projectTitle ? `当前项目网络设置 · ${projectTitle}` : '当前项目网络设置' }));
    const form = h('div', { class: 'c-settings-form' });
    const origins = h('textarea', { id: 'c-settings-origins', rows: 4, 'aria-label': t('settings.network', '允许的网络来源') });
    form.append(field(t('settings.network', '允许的网络来源'), origins, t('settings.originsHint', '每行一个 HTTP(S) 来源')));
    const actions = h('div', { class: 'c-settings-actions' });

    const isNetworkDirty = () => {
      if (!loadedWorkspace) return false;
      return normalizeOrigins(origins.value) !== normalizeOrigins((settings.network?.allowedOrigins || []).join('\n'));
    };

    const restoreNetworkSnapshot = () => {
      origins.value = (settings.network?.allowedOrigins || []).join('\n');
    };

    const saveNetworkSettings = async () => {
      const id = loadedWorkspace;
      if (!id || id !== workspaceId()) {
        say(t('settings.noWorkspace', '打开一个已登记工作区后可编辑工作区设置。'));
        return false;
      }
      const next = { ...settings, network: { allowedOrigins: origins.value.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean) } };
      try {
        save.disabled = true;
        const result = await window.stonemarkDesktop?.saveWorkspaceSettings?.({ settings: next, expectedVersion: version }, id);
        if (!isCurrent(id) || result?.workspaceId !== id) return false;
        version = result.version;
        settings = result.settings || next;
        say(t('quality.liveSaved', '设置已保存。'));
        syncDirtyBar();
        return true;
      } catch {
        say(t('settings.saveFailed', '保存失败，输入已保留，请重试。'), 'error');
        return false;
      } finally {
        save.disabled = false;
      }
    };

    const save = button(t('settings.save', '保存设置'), { class: 'c-btn', disabled: !loadedWorkspace, onClick: () => void saveNetworkSettings() });
    for (const ctrl of [viewport, zoom, defaultHost]) ctrl.addEventListener('change', syncDirtyBar);
    for (const ctrl of [width, height]) ctrl.addEventListener('input', syncDirtyBar);
    origins.addEventListener('input', syncDirtyBar);

    registerDirtyCard('app-prefs', {
      isDirty: isAppDirty,
      save: saveAppPrefs,
      discard: restoreAppSnapshot,
    });
    registerDirtyCard('workspace-network', {
      isDirty: isNetworkDirty,
      save: saveNetworkSettings,
      discard: restoreNetworkSnapshot,
    });

    const resolve = button(t('settings.resolve', '解析预览默认值'), { class: 'c-btn', disabled: !loadedWorkspace, onClick: async () => { const currentSnap = workspaceSnapshot(); if (!loadedWorkspace || !currentSnap.revisionId) return say(t('settings.noWorkspace', '打开一个已登记工作区后可编辑工作区设置。')); try { await window.stonemarkDesktop?.resolvePreviewDefaults?.({ revisionId: currentSnap.revisionId }); if (isCurrent(loadedWorkspace)) say(t('settings.resolved', '已解析当前预览默认值。')); } catch { say(t('settings.resolveFailed', '预览默认值解析失败，请重试。'), 'error'); } } });
    const manageBtn = button('项目默认视口与入口', { class: 'c-btn', disabled: !loadedWorkspace, onClick: () => navigate('/projects/manage') });
    const ai = button([h('span', { text: t('settings.openAI', '打开 AI 接入') }), iconEl('arrow-right')], { class: 'c-btn', onClick: () => renderTab('ai') });
    actions.append(save, resolve, manageBtn, ai);
    form.append(actions);
    card.append(form);
    fragment.append(card);

    const about = h('section', { class: 'c-settings-card c-settings-about' });
    about.append(h('h2', { text: '关于' }), h('p', { class: 'c-settings-muted', text: 'StoneMark 本机原型评审工作台' }), h('p', { class: 'c-settings-muted', text: '版本 0.1.0 · 本地桌面交付版' }));
    fragment.append(about);
    return { fragment, viewport, width, height, zoom, defaultHost, origins, syncPrimary: syncDirtyBar };
  }

  function renderDiagnostics() {
    const card = h('section', { class: 'c-settings-card' });
    const service = h('p', { class: 'c-settings-muted', text: t('settings.service', '服务状态') });
    const storage = h('p', { class: 'c-settings-muted', text: t('settings.storage', '存储用量') });
    const list = h('div', { class: 'c-settings-diagnostics' });
    const retry = button([iconEl('refresh'), h('span', { text: t('settings.retry', '重试') })], { class: 'c-btn c-sm', onClick: () => void refreshDiagnostics(service, storage, list, retry) });
    const cardHead = h('div', { class: 'c-settings-card-head' }, [h('h2', { text: t('settings.diagnostics', '诊断') }), retry]);
    const recovery = h('div', { class: 'c-settings-recovery', 'aria-label': t('settings.previewRecovery', '预览恢复') });
    const recoveryStatus = h('p', { class: 'c-settings-muted', role: 'status', 'aria-live': 'polite' });
    for (const [mode, label] of [['page', t('settings.recoverPage', '重开当前页')], ['entry', t('settings.recoverEntry', '从入口重开')], ['retry', t('settings.recoverRetry', '重试桌面服务')]]) recovery.append(button(label, { class: 'c-btn c-sm', onClick: async () => { try { if (mode === 'retry') await window.stonemarkDesktop?.retry?.(); else await window.stonemarkDesktop?.recoverPreview?.(mode); recoveryStatus.textContent = t('settings.recoverySubmitted', '已提交恢复操作。'); } catch { recoveryStatus.textContent = t('settings.recoveryFailed', '恢复操作失败，请重试。'); } } }));
    card.append(cardHead, service, storage, list, h('h3', { class: 'c-settings-subhead', text: t('settings.previewRecovery', '预览恢复') }), recovery, recoveryStatus);
    if (!loadedWorkspace) card.append(h('p', { class: 'c-settings-muted', text: t('settings.noWorkspace', '打开一个已登记工作区后可编辑工作区设置。') }));
    return { card, service, storage, list, retry };
  }

  async function refreshDiagnostics(service, storage, list, retry) {
    const id = workspaceId(); retry.disabled = true;
    try { const result = await window.stonemarkDesktop?.getServiceStatus?.(); const plat = result?.platform ? ` · ${formatPlatformLabel(result.platform)}` : ''; if (!disposed) service.textContent = `${t('settings.service', '服务状态')}：${result?.ready ? t('settings.statusReady', '已就绪') : t('settings.statusNotReady', '未就绪')}${plat}`; } catch { service.textContent = t('settings.serviceFailed', '服务状态读取失败，请重试。'); }
    if (id) try { const result = await window.stonemarkDesktop?.getWorkspaceDiagnostics?.(); if (isCurrent(id)) { storage.textContent = `${t('settings.storage', '存储用量')}：${formatBytes(result.totalBytes)} · 数据库 ${formatBytes(result.databaseBytes)}`; list.replaceChildren(...(result.diagnostics || []).map((item) => h('p', { class: 'c-settings-diagnostic', text: typeof item === 'string' ? item : item.message || '发现一项诊断信息' }))); } } catch { if (isCurrent(id)) storage.textContent = t('settings.diagnosticFailed', '诊断读取失败，请重试。'); }
    retry.disabled = false;
  }

  /** AI 接入页签：支持未打开项目时的本机预配模式与已打开项目时的完整工作区模式 */
  function renderAI() {
    const fragment = document.createDocumentFragment();
    const id = workspaceId();
    const isPreconfigMode = !id;

    if (isPreconfigMode) {
      const preconfigBanner = h('section', {
        class: 'c-settings-preconfig-note',
        role: 'status',
        dataset: { settingsAiPreconfig: 'true' },
      }, [
        iconEl('sparkles'),
        h('div', {}, [
          h('strong', { text: '未打开项目 · 本机预配模式' }),
          h('p', {
            class: 'c-settings-muted',
            text: '你可以现在选择默认 AI 宿主、查看并复制本机 MCP 配置模板、预填启动命令与参数，或运行本机服务连接诊断；打开项目后将自动套用。',
          }),
        ]),
      ]);
      fragment.append(preconfigBanner);
    }

    const mcpCard = h('section', { class: 'c-settings-card' });
    mcpCard.append(h('h2', { text: 'MCP 接入与连接诊断' }));
    const hostSelect = h('select', { class: 'c-input', 'aria-label': '选择 AI 宿主', dataset: { settingsAiHostSelect: '' } }, [
      ['codex', 'Codex'],
      ['claude-code', 'Claude Code'],
      ['dsh', 'DSH（DeepSeek Harness）'],
      ['antigravity', 'Antigravity（agy）'],
    ].map(([val, label]) => h('option', { value: val, text: label, selected: val === selectedAIHost })));
    const configArea = h('textarea', {
      class: 'c-input',
      rows: 8,
      readOnly: true,
      'aria-label': 'MCP 配置文本',
      dataset: { settingsMcpConfig: '' },
      value: isPreconfigMode ? buildLocalMcpTemplate(selectedAIHost) : '正在生成 MCP 配置…',
    });
    const mcpPathHint = h('p', { class: 'c-settings-muted', text: '' });
    const diagText = h('p', {
      class: 'c-settings-muted',
      role: 'status',
      dataset: { settingsDiagResult: '' },
      text: isPreconfigMode
        ? '点击“运行连接诊断”检查本机桌面服务与工作区运行环境。'
        : '点击“运行连接诊断”检查本机工作区服务与 MCP 契约。',
    });
    const dshBtn = button('导出 DSH 插件', {
      class: 'c-btn',
      hidden: selectedAIHost !== 'dsh',
      disabled: isPreconfigMode,
      title: isPreconfigMode ? '打开项目后可导出该项目专属 DSH 插件包' : '导出 DSH 插件包',
      onClick: async () => {
        if (!id) return say('打开项目后可导出该项目专属 DSH 插件包。');
        try {
          const res = await window.stonemarkDesktop?.exportDshPlugin?.(id);
          if (res?.cancelled) say('已取消导出 DSH 插件。');
          else if (res?.directory) say(`DSH 插件已导出到：${res.directory}`);
        } catch { say('DSH 插件导出失败，请稍后重试。', 'error'); }
      },
    });
    const copyBtn = button([iconEl('copy'), h('span', { text: '复制 MCP 配置' })], {
      class: 'c-btn c-primary',
      dataset: { settingsCopyMcp: '' },
      onClick: async () => {
        try {
          if (!isPreconfigMode && window.stonemarkDesktop?.copyHandoff) {
            const res = await window.stonemarkDesktop.copyHandoff({ kind: 'configuration', host: selectedAIHost });
            if (res?.copied) {
              say('MCP 配置已复制到剪贴板。');
              toast('MCP 配置已复制');
              return;
            }
          }
          const ok = await copyTextFallback(configArea.value);
          if (ok) {
            say(isPreconfigMode ? '本机 MCP 配置模板已复制到剪贴板。' : 'MCP 配置已复制到剪贴板。');
            toast('MCP 配置已复制');
          } else {
            say('复制失败，可手动从上方文本框复制。', 'error');
          }
        } catch {
          const ok = await copyTextFallback(configArea.value).catch(() => false);
          if (ok) {
            say('MCP 配置已复制到剪贴板。');
            toast('MCP 配置已复制');
          } else {
            say('复制 MCP 配置失败，请重试。', 'error');
          }
        }
      },
    });
    const diagBtn = button([iconEl('refresh'), h('span', { text: '运行连接诊断' })], {
      class: 'c-btn',
      dataset: { settingsRunDiagnose: '' },
      onClick: async () => {
        diagBtn.disabled = true;
        diagText.textContent = isPreconfigMode ? '正在检测本机服务状态…' : '正在诊断本机服务与 MCP 契约…';
        try {
          if (!isPreconfigMode && typeof window.stonemarkDesktop?.diagnoseHandoff === 'function') {
            const res = await window.stonemarkDesktop.diagnoseHandoff();
            diagText.textContent = res ? `${res.status === 'connected' ? '已连接' : '需检查'}：${res.message || ''}` : '诊断未返回结果。';
            return;
          }
          const svc = await window.stonemarkDesktop?.getServiceStatus?.();
          if (svc?.ready) {
            diagText.textContent = `本机服务已就绪${svc.platform ? `（${formatPlatformLabel(svc.platform)}）` : ''}：打开任意项目后即可直接与 ${selectedAIHost} 完成 MCP 契约握手。`;
          } else {
            diagText.textContent = '需检查：本机工作区服务尚未就绪，可前往「诊断」页重试桌面服务。';
          }
        } catch {
          diagText.textContent = '连接诊断失败，请确认本机工作区服务运行正常。';
        } finally {
          diagBtn.disabled = false;
        }
      },
    });
    mcpCard.append(h('div', { class: 'c-settings-form' }, [
      field('外部 AI 宿主', hostSelect),
      field(isPreconfigMode ? '本机 MCP 配置模板' : '宿主 MCP 配置', configArea),
      mcpPathHint,
      diagText,
      h('div', { class: 'c-settings-actions' }, [copyBtn, diagBtn, dshBtn]),
    ]));

    const hostCard = h('section', { class: 'c-settings-card' });
    hostCard.append(h('h2', { text: isPreconfigMode ? '预配宿主启动命令与参数' : '一键启动宿主配置' }));
    const discoveryNote = h('p', {
      class: 'c-settings-muted',
      text: isPreconfigMode
        ? '预填的命令与参数会保存在本机偏好中，打开项目后自动生效。'
        : '正在检测本机宿主命令…',
    });
    const cmdInput = h('input', { class: 'c-input', type: 'text', placeholder: '留空则自动定位本机宿主命令', 'aria-label': '宿主启动命令', dataset: { settingsHostCmd: '' } });
    const argsInput = h('textarea', { class: 'c-input', rows: 2, placeholder: '可选，每行一个启动参数（禁止使用跳过审批类参数）', 'aria-label': '宿主启动参数', dataset: { settingsHostArgs: '' } });
    const providerInput = h('input', { class: 'c-input', type: 'text', placeholder: '可选（留空使用宿主默认）', 'aria-label': 'Model Provider', dataset: { settingsHostProvider: '' } });
    const modelInput = h('input', { class: 'c-input', type: 'text', placeholder: '可选（留空使用宿主默认）', 'aria-label': 'Model', dataset: { settingsHostModel: '' } });
    const providerField = field('Model Provider（可选）', providerInput);
    let hostConfigVersion = null;
    let hostConfigBase = null;

    const isHostDirty = () => {
      if (!hostConfigBase) return false;
      const hideProvider = ['claude-code', 'antigravity'].includes(selectedAIHost);
      const baseCmd = String(hostConfigBase.command || '').trim();
      const baseArgs = (Array.isArray(hostConfigBase.args) ? hostConfigBase.args : []).map((line) => String(line).trim()).filter(Boolean).join('\n');
      const baseProvider = hideProvider ? '' : String(hostConfigBase.provider || '').trim();
      const baseModel = String(hostConfigBase.model || '').trim();
      const curArgs = argsInput.value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).join('\n');
      return cmdInput.value.trim() !== baseCmd
        || curArgs !== baseArgs
        || (hideProvider ? '' : providerInput.value.trim()) !== baseProvider
        || modelInput.value.trim() !== baseModel;
    };

    const restoreHostSnapshot = () => {
      const cfg = hostConfigBase || { command: '', args: [], provider: '', model: '' };
      cmdInput.value = cfg.command || '';
      argsInput.value = Array.isArray(cfg.args) ? cfg.args.join('\n') : '';
      providerInput.value = cfg.provider || '';
      modelInput.value = cfg.model || '';
    };

    const syncAIState = () => {
      const dirty = isHostDirty();
      copyBtn.classList.toggle('c-primary', !dirty);
      syncDirtyBar();
    };

    const saveHostConfig = async () => {
      saveHostBtn.disabled = true;
      try {
        const hideProvider = ['claude-code', 'antigravity'].includes(selectedAIHost);
        const args = argsInput.value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
        const configuration = {
          host: selectedAIHost,
          command: cmdInput.value.trim() || null,
          args,
          provider: hideProvider ? null : (providerInput.value.trim() || null),
          model: modelInput.value.trim() || null,
        };
        writePreconfiguredHost(selectedAIHost, configuration);
        setDefaultAIHost(selectedAIHost);
        if (!isPreconfigMode && typeof window.stonemarkDesktop?.saveAIHostConfiguration === 'function') {
          const saved = await window.stonemarkDesktop.saveAIHostConfiguration({ configuration, expectedVersion: hostConfigVersion });
          if (saved) {
            hostConfigVersion = saved.version ?? hostConfigVersion;
            hostConfigBase = saved.configuration || configuration;
          } else {
            hostConfigBase = configuration;
          }
          say('宿主配置已保存。');
        } else {
          hostConfigBase = configuration;
          say('宿主预配参数已保存至本机偏好。');
        }
        syncAIState();
        return true;
      } catch {
        say('宿主配置保存失败，请检查字段格式后重试。', 'error');
        return false;
      } finally {
        saveHostBtn.disabled = false;
      }
    };

    const saveHostBtn = button(isPreconfigMode ? '保存本机预配' : '保存宿主配置', {
      class: 'c-btn',
      dataset: { settingsSaveHost: '' },
      onClick: () => void saveHostConfig(),
    });
    for (const inputEl of [cmdInput, argsInput, providerInput, modelInput]) {
      inputEl.addEventListener('input', syncAIState);
    }

    registerDirtyCard('ai-host', {
      isDirty: isHostDirty,
      save: saveHostConfig,
      discard: restoreHostSnapshot,
      onDirtyStateChange: (hasDirty) => {
        copyBtn.classList.toggle('c-primary', !hasDirty);
      },
    });

    hostCard.append(h('div', { class: 'c-settings-form' }, [
      discoveryNote,
      field('启动命令', cmdInput),
      field('启动参数（可选）', argsInput),
      providerField,
      field('Model（可选）', modelInput),
      h('div', { class: 'c-settings-actions' }, [saveHostBtn]),
    ]));

    const loadHostData = async (targetHost) => {
      hostConfigBase = null;
      syncAIState();
      dshBtn.hidden = targetHost !== 'dsh';
      providerField.hidden = ['claude-code', 'antigravity'].includes(targetHost);
      mcpPathHint.textContent = targetHost === 'antigravity'
        ? 'Antigravity 配置位置：将上述 JSON 合并到 ~/.gemini/antigravity/mcp_config.json（或在 Antigravity 菜单 “... > MCP Servers” 中添加）。'
        : '';

      const preconfig = readPreconfiguredHost(targetHost) || { host: targetHost, command: '', args: [], provider: '', model: '' };

      if (isPreconfigMode) {
        configArea.value = buildLocalMcpTemplate(targetHost);
        hostConfigVersion = null;
        hostConfigBase = preconfig;
        restoreHostSnapshot();
        discoveryNote.textContent = '未打开项目时可预填宿主启动命令与参数，保存后会在后续项目中自动套用。';
        syncAIState();
        return;
      }

      configArea.value = '正在生成 MCP 配置…';
      discoveryNote.textContent = '正在检测本机宿主命令…';
      try {
        const setup = await window.stonemarkDesktop?.handoffSetup?.(targetHost);
        if (!disposed && selectedAIHost === targetHost) {
          configArea.value = setup?.content || setup?.configuration || JSON.stringify(setup?.server || {}, null, 2);
        }
      } catch {
        if (!disposed && selectedAIHost === targetHost) configArea.value = buildLocalMcpTemplate(targetHost);
      }
      try {
        const info = await window.stonemarkDesktop?.getAIHostConfiguration?.(targetHost);
        if (disposed || selectedAIHost !== targetHost) return;
        const cfg = info?.configuration || {};
        const isEmptyWorkspaceCfg = !cfg.command && !(Array.isArray(cfg.args) && cfg.args.length) && !cfg.provider && !cfg.model;
        hostConfigVersion = cfg.version ?? null;
        hostConfigBase = isEmptyWorkspaceCfg ? preconfig : cfg;
        restoreHostSnapshot();
        syncAIState();
        const disc = info?.discovery;
        discoveryNote.textContent = disc?.available
          ? `已检测到可用宿主命令：${disc.resolvedPath || disc.command || targetHost}`
          : (disc?.message || '未自动检测到该宿主命令，可手动填写路径或使用上方 MCP 配置在原对话继续。');
      } catch {
        if (!disposed && selectedAIHost === targetHost) {
          hostConfigBase = preconfig;
          restoreHostSnapshot();
          discoveryNote.textContent = '暂时无法读取宿主配置，已加载本机预配参数。';
          syncAIState();
        }
      }
    };

    hostSelect.addEventListener('change', () => {
      selectedAIHost = setDefaultAIHost(hostSelect.value);
      void loadHostData(selectedAIHost);
    });
    void loadHostData(selectedAIHost);
    fragment.append(mcpCard, hostCard);
    return fragment;
  }

  function renderTab(tab) {
    activeTab = tab;
    dirtyRegistry.clear();
    syncDirtyBar();
    tabs.querySelectorAll('button').forEach((item) => {
      const selected = item.dataset.tab === tab;
      item.setAttribute('aria-selected', String(selected));
    });
    panel.replaceChildren();
    if (tab === 'general') {
      const general = buildGeneral();
      panel.append(general.fragment);
      void populateGeneral(general);
    }
    if (tab === 'ai') {
      panel.append(renderAI());
    }
    if (tab === 'diagnostics') {
      const diagnostic = renderDiagnostics();
      panel.append(diagnostic.card);
      void refreshDiagnostics(diagnostic.service, diagnostic.storage, diagnostic.list, diagnostic.retry);
    }
  }

  async function populateGeneral(form) {
    const viewportValue = appPrefs.defaultViewport || { mode: 'responsive', zoom: 'fit' };
    form.viewport.value = viewportValue.mode || 'responsive';
    form.width.value = viewportValue.width ?? '';
    form.height.value = viewportValue.height ?? '';
    form.zoom.value = String(viewportValue.zoom ?? 'fit');
    if (form.defaultHost) form.defaultHost.value = appPrefs.defaultAIHost || selectedAIHost;
    form.origins.value = (settings.network?.allowedOrigins || []).join('\n');
    form.viewport.dispatchEvent(new Event('change'));
    form.syncPrimary?.();
  }

  async function loadWorkspace() {
    try {
      const loadedPrefs = await window.stonemarkDesktop?.getAppPreferences?.();
      if (loadedPrefs && !disposed) {
        appPrefs = loadedPrefs;
        if (loadedPrefs.defaultAIHost) selectedAIHost = setDefaultAIHost(loadedPrefs.defaultAIHost);
      }
    } catch { /* 保留默认应用偏好 */ }
    const id = workspaceId();
    loadedWorkspace = id;
    if (!id) { settings = {}; version = null; revisionInfo = null; return; }
    try {
      const result = await window.stonemarkDesktop?.getWorkspaceSettings?.();
      if (!isCurrent(id)) return;
      version = result.version;
      settings = result.settings || {};
      const snap = workspaceSnapshot();
      if (snap.revisionId) revisionInfo = await window.stonemarkDesktop?.revisionInfo?.(id, snap.revisionId);
    } catch {
      if (isCurrent(id)) say(t('settings.settingsFailed', '工作区设置读取失败，请重试。'), 'error');
    }
  }

  const header = h('header', { class: 'c-page-head c-settings-head' }, [
    h('h1', { text: t('settings.title', '设置') }),
    h('p', { class: 'c-lead', text: t('settings.help', '管理主题外观、默认画布视口、AI 助手接入与本机服务状态。') }),
  ]);
  page.append(header);
  const layout = h('div', { class: 'c-settings-layout' });
  for (const [tab, label] of [['general', t('settings.general', '常规')], ['ai', t('settings.ai', 'AI 接入')], ['diagnostics', t('settings.diagnostics', '诊断')]]) {
    tabs.append(button(label, { class: 'c-settings-tab', 'data-tab': tab, role: 'tab', 'aria-selected': String(tab === activeTab), onClick: () => renderTab(tab) }));
  }
  layout.append(tabs, panel);
  page.append(layout, live, dirtyBar);

  const preference = () => { if (theme === 'system') applyTheme(theme, host); };
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', preference);
  if (media?.addListener) media.addListener(preference);
  listeners.push(() => media?.removeEventListener?.('change', preference), () => media?.removeListener?.(preference));

  await loadLocale();
  if (disposed) return;
  const themeRequest = window.stonemarkDesktop?.getThemePreference?.();
  const persistedTheme = themeRequest ? await themeRequest.catch(() => null) : null;
  if (['system', 'light', 'dark'].includes(persistedTheme)) {
    theme = persistedTheme;
    saveTheme(theme);
    applyTheme(theme, host);
  }
  await loadWorkspace();
  if (disposed) return;
  renderTab(activeTab);
  window.stonemarkSettings = { open: () => renderTab('general'), close: () => {}, isOpen: () => false, reload: () => loadWorkspace() };
  routeCtx.cleanup?.(() => {
    disposed = true;
    listeners.forEach((dispose) => dispose?.());
    if (window.stonemarkSettings?.isOpen?.() === false) delete window.stonemarkSettings;
  });
}
