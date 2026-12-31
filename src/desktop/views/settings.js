import { h, button, enhanceSelect, toast, brandMarkSvg, AI_HOST_OPTIONS, getDefaultAIHost, setDefaultAIHost } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatPlatformLabel, formatProjectDisplayName, humanizeTechnicalText } from '../ui/labels.js';
import { navigate } from '../ui/router.js';
import { getLocale, onLocaleChange } from '../ui/i18n.js';

const FALLBACK = {
  settings: {
    title: '设置',
    help: '管理外观主题、默认偏好、Agent 接入、快捷键与本机服务状态。',
    general: '常规',
    ai: 'Agent 接入',
    shortcuts: '快捷键',
    diagnostics: '诊断与数据',
    theme: '外观主题',
    themeSystem: '跟随系统',
    themeLight: '浅色模式',
    themeDark: '深色模式',
    viewport: '默认预览视口',
    startupPage: '启动默认页面',
    startupHome: '首页（数据看板）',
    startupProjects: '项目列表',
    defaultExportDir: '默认导出目录',
    exportDirAsk: '每次导出时询问',
    chooseDir: '选择目录…',
    clearExportDir: '改为每次询问',
    save: '保存设置',
    saved: '设置已保存。',
    noWorkspace: '打开一个已登记工作区后可编辑工作区设置。',
    service: '本地后台服务',
    storage: '本机数据与存储',
    retry: '刷新状态',
    previewRecovery: '预览与服务恢复',
    recoverPage: '重开当前页',
    recoverEntry: '从入口重开',
    recoverRetry: '重启本地后台服务',
    openDataDir: '打开数据目录',
    openServiceLog: '查看服务日志',
    openAI: '打开 Agent 接入',
    handoff: '交接与连接诊断',
    diagnosticEmpty: '本机服务、数据目录与工作区状态全部正常。',
    diagnosticFailed: '诊断读取失败，请重试。',
    serviceFailed: '服务状态读取失败，请重试。',
    settingsFailed: '工作区设置读取失败，请重试。',
    unknown: '未知',
    responsive: '自适应',
    desktop: '桌面',
    mobile: '手机',
    custom: '自定义',
    fit: '适应窗口',
    width: '宽',
    height: '高',
    language: '界面语言',
    languageZh: '简体中文',
    languageEn: 'English',
    statusReady: '运行正常',
    statusNotReady: '未就绪',
  },
  quality: { liveReady: '已应用主题：{theme}', liveSaved: '设置已保存。', errorRetry: '操作失败，请重试。', empty: '暂无内容' },
};

const AI_PRECONFIG_PREFIX = 'stonemark.aiHostPreconfig.';
const STARTUP_PAGE_KEY = 'stonemark.startupPage';
const SVG_NS = 'http://www.w3.org/2000/svg';
const AI_HOST_TABS = [
  { id: 'codex', label: 'Codex', format: 'TOML', pathHint: '~/.codex/config.toml' },
  { id: 'claude-code', label: 'Claude Code', format: 'JSON', pathHint: '~/.claude.json' },
  { id: 'antigravity', label: 'Antigravity', format: 'JSON', pathHint: '~/.gemini/config/mcp_config.json' },
  { id: 'dsh', label: 'DSH', format: 'JSON', pathHint: '~/.dsh/plugins/stonemark-dsh-connector/' },
];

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

function readTheme() {
  const value = safeStorage()?.getItem('stonemark-theme');
  return ['system', 'light', 'dark'].includes(value) ? value : 'system';
}

function saveTheme(mode) {
  try { safeStorage()?.setItem('stonemark-theme', mode); } catch { /* 本机存储不可用时仍应用当前会话主题。 */ }
}

function saveStartupPageCache(pageValue) {
  try { safeStorage()?.setItem(STARTUP_PAGE_KEY, pageValue === 'projects' ? 'projects' : 'home'); } catch { /* ignore */ }
}

function isMacPlatform() {
  if (window.stonemarkDesktop?.platform) return window.stonemarkDesktop.platform === 'darwin';
  return /Mac|iPhone|iPad|iPod/i.test(navigator?.platform || navigator?.userAgent || '');
}

/** 轻量线性 SVG 图标（复用 icons.js，补充 keyboard 与 activity） */
function tabIconEl(name) {
  if (name === 'settings' || name === 'sparkles') return iconEl(name, { size: 15 });
  const shapes = name === 'keyboard'
    ? [
      ['rect', { x: '1.8', y: '3.6', width: '12.4', height: '8.8', rx: '1.8' }],
      ['path', { d: 'M4.4 6.6h.01M7.2 6.6h.01M10 6.6h.01M11.6 6.6h.01M5 9.8h6' }],
    ]
    : [
      ['path', { d: 'M1.8 8.4h2.6l1.7-4.4 2.6 8 1.9-4.6h3.6' }],
    ];
  const make = (tag) => (typeof document.createElementNS === 'function' ? document.createElementNS(SVG_NS, tag) : document.createElement(tag));
  const svg = make('svg');
  svg.setAttribute('class', 'c-svg-icon');
  svg.setAttribute('data-icon', name);
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of shapes) {
    const child = make(tag);
    for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, String(v));
    svg.append(child);
  }
  return svg;
}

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

function normalizeAIHostConfig(host, raw) {
  const hideProvider = ['claude-code', 'antigravity'].includes(host);
  const command = typeof raw?.command === 'string' && raw.command.trim() ? raw.command.trim() : null;
  const args = Array.isArray(raw?.args)
    ? raw.args.map((line) => String(line).trim()).filter(Boolean)
    : [];
  const provider = hideProvider
    ? null
    : (typeof raw?.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : null);
  const model = typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
  return { host, command, args, provider, model };
}

function hasNonEmptyAIHostConfig(cfg) {
  return Boolean(
    cfg
    && (
      cfg.command
      || (Array.isArray(cfg.args) && cfg.args.length > 0)
      || cfg.provider
      || cfg.model
    ),
  );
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

function settingRow({ title, description, control, className = '', dataset = null }) {
  const copy = h('div', { class: 'c-setting-row-copy' }, [
    h('div', { class: 'c-setting-row-title', text: title }),
    description ? h('div', { class: 'c-setting-row-desc', text: description }) : null,
  ]);
  const right = h('div', { class: 'c-setting-row-control' }, Array.isArray(control) ? control : [control]);
  return h('div', { class: `c-setting-row${className ? ` ${className}` : ''}`, ...(dataset ? { dataset } : {}) }, [copy, right]);
}

function selectOption(value, label) { return h('option', { value, text: label }); }

function formatBytes(value) {
  const bytes = Number(value ?? 0);
  const en = getLocale() === 'en-US';
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} ${en ? 'B' : '字节'}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatShareDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const locale = getLocale() === 'en-US' ? 'en-US' : 'zh-CN';
  return date.toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatCompactPath(dirPath) {
  const text = String(dirPath || '').trim();
  if (!text) return '';
  if (text.length <= 42) return text;
  const parts = text.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return text;
  return `…/${parts.slice(-2).join('/')}`;
}

function buildThemePreviewVisual(mode) {
  if (mode === 'system') {
    return h('div', { class: 'c-theme-preview c-theme-preview-system', 'aria-hidden': 'true' }, [
      h('div', { class: 'c-theme-half c-theme-half-light' }, [
        h('span', { class: 'c-tp-bar' }),
        h('span', { class: 'c-tp-card' }),
      ]),
      h('div', { class: 'c-theme-half c-theme-half-dark' }, [
        h('span', { class: 'c-tp-bar' }),
        h('span', { class: 'c-tp-card' }),
      ]),
    ]);
  }
  return h('div', { class: `c-theme-preview c-theme-preview-${mode}`, 'aria-hidden': 'true' }, [
    h('div', { class: 'c-tp-sidebar' }, [
      h('span', { class: 'c-tp-dot' }),
      h('span', { class: 'c-tp-line' }),
      h('span', { class: 'c-tp-line c-short' }),
    ]),
    h('div', { class: 'c-tp-main' }, [
      h('span', { class: 'c-tp-bar' }),
      h('span', { class: 'c-tp-card' }),
      h('span', { class: 'c-tp-card c-sm' }),
    ]),
  ]);
}

function kbdGroup(keys) {
  const parts = [];
  keys.forEach((key, idx) => {
    if (idx > 0) parts.push(h('span', { class: 'c-kbd-plus', text: '+' }));
    parts.push(h('kbd', { class: 'c-kbd', text: key }));
  });
  return h('span', { class: 'c-kbd-group' }, parts);
}

export async function mountSettings(root, params = {}, routeCtx = {}) {
  const page = h('div', { class: 'c-settings' });
  root.replaceChildren(page);
  const initialPref = window.stonemarkTheme?.getPreference?.();
  let theme = ['system', 'light', 'dark'].includes(initialPref) ? initialPref : readTheme();
  let themeSyncedFromEvent = false;
  let activeSyncThemePressed = null;
  const initialTab = params?.tab || routeCtx.search?.get('tab');
  let activeTab = ['general', 'ai', 'shortcuts', 'diagnostics'].includes(initialTab) ? initialTab : 'general';
  let selectedAIHost = getDefaultAIHost();
  let appPrefs = {
    defaultViewport: { mode: 'responsive', zoom: 'fit' },
    defaultAIHost: selectedAIHost,
    startupPage: 'home',
    defaultExportDir: null,
  };
  let loadedWorkspace = null;
  let disposed = false;
  let dirtySaving = false;
  const listeners = [];
  let tabListeners = [];
  const dirtyRegistry = new Map();

  const clearTabListeners = () => {
    for (const dispose of tabListeners) dispose?.();
    tabListeners = [];
  };

  const live = h('div', { class: 'c-settings-status', role: 'status', 'aria-live': 'polite' });
  const tabs = h('div', { class: 'c-settings-tabs', role: 'tablist', 'aria-label': '设置分区' });
  const panel = h('div', { class: 'c-settings-panel' });
  const host = document.querySelector('.c-ui') || page;
  applyTheme(theme, host);

  const syncDirtyHostClass = (hasDirty) => {
    host.classList?.toggle?.('c-settings-dirty-active', hasDirty);
    document.body?.classList?.toggle?.('c-settings-dirty-active', hasDirty);
  };

  // 统一底部「未保存更改」毛玻璃悬浮条
  const dirtyTextEl = h('span', { class: 'c-settings-dirty-text', text: '有未保存更改' });
  const dirtyDiscardBtn = button('放弃', {
    size: 'sm',
    class: 'c-ghost',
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
          toast('设置更改已保存', { tone: 'success' });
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
    syncDirtyHostClass(hasDirty);
    for (const entry of dirtyRegistry.values()) {
      entry.onDirtyStateChange?.(hasDirty);
    }
  }

  function registerDirtyCard(id, entry) {
    dirtyRegistry.set(id, entry);
    syncDirtyBar();
  }

  function say(text, kind = 'info') {
    live.textContent = text;
    live.dataset.kind = kind;
  }

  function isCurrent(id) { return !disposed && id === workspaceId(); }

  /* ======================== Tab 1 · 常规 ======================== */
  function buildAppearanceCard() {
    const card = h('section', { class: 'c-settings-card', 'data-settings-language': 'true' });
    card.append(
      h('div', { class: 'c-settings-card-header' }, [
        h('h2', { text: '外观与语言' }),
        h('p', { class: 'c-settings-muted', text: '自定义界面配色模式与显示语言，选择后立即生效。' }),
      ]),
    );

    // 主题 3 张迷你可视化预览卡
    const themeControls = h('div', { class: 'c-theme-cards', role: 'group', 'aria-label': t('settings.theme', '外观主题') });
    const syncThemePressed = () => {
      themeControls.querySelectorAll('button[data-theme-option]').forEach((item) => {
        const active = item.dataset.themeOption === theme;
        item.setAttribute('aria-pressed', String(active));
        item.classList.toggle('c-theme-card-active', active);
      });
    };
    activeSyncThemePressed = syncThemePressed;
    tabListeners.push(() => {
      if (activeSyncThemePressed === syncThemePressed) activeSyncThemePressed = null;
    });
    const themeOptions = [
      ['system', t('settings.themeSystem', '跟随系统')],
      ['light', t('settings.themeLight', '浅色模式')],
      ['dark', t('settings.themeDark', '深色模式')],
    ];
    for (const [value, label] of themeOptions) {
      const cardBtn = h('button', {
        type: 'button',
        class: `c-theme-card${theme === value ? ' c-theme-card-active' : ''}`,
        'data-theme-option': value,
        'aria-pressed': String(theme === value),
        onClick: () => {
          theme = value;
          themeSyncedFromEvent = true;
          saveTheme(theme);
          if (window.stonemarkTheme?.set) {
            window.stonemarkTheme.set(theme);
          } else {
            const actual = applyTheme(theme, host);
            window.stonemarkDesktop?.setThemePreference?.(theme)?.catch?.(() => undefined);
            try {
              window.dispatchEvent(new CustomEvent('stonemark:theme-changed', { detail: { theme: actual, preference: theme } }));
            } catch { /* ignore */ }
          }
          syncThemePressed();
          say(t('quality.liveReady', '已应用主题：{theme}').replace('{theme}', label));
          toast(`已切换外观：${label}`);
        },
      }, [
        buildThemePreviewVisual(value),
        h('span', { class: 'c-theme-card-foot' }, [
          h('span', { class: 'c-theme-card-label', text: label }),
          h('span', { class: 'c-theme-card-check', 'aria-hidden': 'true' }, [iconEl('check', { size: 11 })]),
        ]),
      ]);
      themeControls.append(cardBtn);
    }

    const themeBlock = h('div', { class: 'c-setting-block' }, [
      h('div', { class: 'c-setting-row-copy' }, [
        h('div', { class: 'c-setting-row-title', text: t('settings.theme', '外观主题') }),
        h('div', { class: 'c-setting-row-desc', text: '选择固定亮/暗外观，或自动跟随系统外观变化。' }),
      ]),
      themeControls,
    ]);

    // 界面语言行内分段胶囊
    const currentLang = () => window.stonemarkLocale?.get?.() || getLocale();
    const langControls = h('div', { class: 'c-viewseg c-settings-seg', role: 'group', 'aria-label': t('settings.language', '界面语言') });
    const syncLangPressed = () => {
      const active = currentLang();
      langControls.querySelectorAll('button[data-locale-option]').forEach((item) => {
        const selected = item.dataset.localeOption === active;
        item.setAttribute('aria-pressed', String(selected));
        item.classList.toggle('c-on', selected);
      });
    };
    for (const [value, label] of [['zh-CN', '简体中文'], ['en-US', 'English']]) {
      const btn = h('button', {
        type: 'button',
        class: currentLang() === value ? 'c-on' : '',
        'data-locale-option': value,
        'aria-pressed': String(currentLang() === value),
        text: label,
        onClick: () => {
          if (window.stonemarkLocale?.set) window.stonemarkLocale.set(value);
          else window.stonemarkDesktop?.setLocalePreference?.(value)?.catch?.(() => undefined);
          syncLangPressed();
          const msg = value === 'en-US' ? 'Language switched to: English' : '已切换界面语言为：简体中文';
          say(msg);
          toast(msg);
        },
      });
      langControls.append(btn);
    }
    const unsubLocale = onLocaleChange(syncLangPressed);
    tabListeners.push(unsubLocale);

    const langRow = settingRow({
      title: t('settings.language', '界面语言'),
      description: '同步更新应用界面与顶部菜单栏显示语言。',
      control: langControls,
    });

    card.append(themeBlock, langRow);
    return card;
  }

  function buildGeneral() {
    const fragment = document.createDocumentFragment();
    fragment.append(buildAppearanceCard());

    // 启动与默认偏好卡
    const appCard = h('section', { class: 'c-settings-card' });
    appCard.append(
      h('div', { class: 'c-settings-card-header' }, [
        h('h2', { text: '启动与默认偏好' }),
        h('p', { class: 'c-settings-muted', text: '保存于本机桌面偏好，新项目或未单独配置的项目将自动继承这些默认值。' }),
      ]),
    );

    // 1. 启动默认页面分段胶囊
    let draftStartupPage = appPrefs.startupPage === 'projects' ? 'projects' : 'home';
    const startupSeg = h('div', { class: 'c-viewseg c-settings-seg', role: 'group', 'aria-label': t('settings.startupPage', '启动默认页面') });
    const syncStartupPressed = () => {
      startupSeg.querySelectorAll('button[data-startup-page-option]').forEach((item) => {
        const selected = item.dataset.startupPageOption === draftStartupPage;
        item.setAttribute('aria-pressed', String(selected));
        item.classList.toggle('c-on', selected);
      });
    };
    for (const [val, label] of [
      ['home', t('settings.startupHome', '首页（数据看板）')],
      ['projects', t('settings.startupProjects', '项目列表')],
    ]) {
      startupSeg.append(h('button', {
        type: 'button',
        class: draftStartupPage === val ? 'c-on' : '',
        'data-startup-page-option': val,
        'aria-pressed': String(draftStartupPage === val),
        text: label,
        onClick: () => {
          if (draftStartupPage === val) return;
          draftStartupPage = val;
          syncStartupPressed();
          syncDirtyBar();
        },
      }));
    }

    // 2. 默认预览视口 + 自定义展开行 + 就地校验
    const viewport = h('select', { id: 'c-settings-viewport', class: 'c-settings-select', 'aria-label': '默认预览视口' });
    for (const [value, label] of [
      ['responsive', t('settings.responsive', '自适应')],
      ['desktop', t('settings.desktop', '桌面')],
      ['mobile', t('settings.mobile', '手机')],
      ['custom', t('settings.custom', '自定义')],
    ]) viewport.append(selectOption(value, label));

    const width = h('input', { id: 'c-settings-width', type: 'number', min: 240, max: 2560, inputMode: 'numeric', placeholder: '1280', 'aria-label': '自定义宽度' });
    const height = h('input', { id: 'c-settings-height', type: 'number', min: 240, max: 2560, inputMode: 'numeric', placeholder: '800', 'aria-label': '自定义高度' });
    const dimError = h('p', { class: 'c-field-error', hidden: true, role: 'alert', dataset: { settingsViewportError: '' } });

    const clearViewportInvalid = () => {
      width.classList.remove('c-field-invalid');
      height.classList.remove('c-field-invalid');
      dimError.hidden = true;
      dimError.textContent = '';
    };
    const validateCustomViewport = () => {
      if (viewport.value !== 'custom') {
        clearViewportInvalid();
        return true;
      }
      const wVal = Number(width.value);
      const hVal = Number(height.value);
      const wBad = !Number.isInteger(wVal) || wVal < 240 || wVal > 2560;
      const hBad = !Number.isInteger(hVal) || hVal < 240 || hVal > 2560;
      width.classList.toggle('c-field-invalid', wBad);
      height.classList.toggle('c-field-invalid', hBad);
      if (wBad || hBad) {
        dimError.textContent = '自定义视口宽和高须为 240–2560 之间的整数（像素）。';
        dimError.hidden = false;
        return false;
      }
      clearViewportInvalid();
      return true;
    };

    const customSubrow = h('div', { class: 'c-setting-subrow', hidden: true, dataset: { settingsCustomDimensions: '' } }, [
      h('div', { class: 'c-setting-dim-row' }, [
        h('label', { class: 'c-setting-dim-field' }, [h('span', { text: t('settings.width', '宽') }), width]),
        h('span', { class: 'c-setting-dim-sep', text: '×' }),
        h('label', { class: 'c-setting-dim-field' }, [h('span', { text: t('settings.height', '高') }), height]),
        h('span', { class: 'c-setting-dim-unit', text: 'px' }),
      ]),
      dimError,
    ]);

    const syncDimensions = () => {
      const isCustom = viewport.value === 'custom';
      customSubrow.hidden = !isCustom;
      if (!isCustom) clearViewportInvalid();
    };
    viewport.addEventListener('change', () => {
      syncDimensions();
      syncDirtyBar();
    });
    for (const dimInput of [width, height]) {
      dimInput.addEventListener('input', () => {
        if (width.classList.contains('c-field-invalid') || height.classList.contains('c-field-invalid')) {
          validateCustomViewport();
        }
        syncDirtyBar();
      });
    }

    // 3. 默认画布缩放
    const zoom = h('select', { id: 'c-settings-zoom', class: 'c-settings-select', 'aria-label': '默认画布缩放' });
    for (const [value, label] of [['fit', t('settings.fit', '适应窗口')], ['25', '25%'], ['50', '50%'], ['75', '75%'], ['100', '100%']]) {
      zoom.append(selectOption(value, label));
    }

    // 4. 默认 Agent
    const defaultHost = h('select', { id: 'c-settings-default-host', class: 'c-settings-select', 'aria-label': '默认 Agent' });
    for (const [value, label] of AI_HOST_OPTIONS) defaultHost.append(selectOption(value, label));

    const viewportDropdown = enhanceSelect(viewport, { size: 'md', className: 'c-dropdown-block' });
    const zoomDropdown = enhanceSelect(zoom, { size: 'md', className: 'c-dropdown-block' });
    const defaultHostDropdown = enhanceSelect(defaultHost, { size: 'md', className: 'c-dropdown-block' });
    tabListeners.push(() => {
      viewportDropdown.destroy();
      zoomDropdown.destroy();
      defaultHostDropdown.destroy();
    });

    // 5. 默认导出目录
    let draftExportDir = appPrefs.defaultExportDir || null;
    const exportDirLabel = h('span', {
      class: 'c-export-dir-pill',
      dataset: { settingsExportDirLabel: '' },
      text: t('settings.exportDirAsk', '每次导出时询问'),
    });
    const clearExportDirBtn = button(t('settings.clearExportDir', '改为每次询问'), {
      size: 'sm',
      class: 'c-ghost',
      hidden: !draftExportDir,
      dataset: { settingsClearExportDir: '' },
      onClick: () => {
        draftExportDir = null;
        syncExportDirUI();
        syncDirtyBar();
      },
    });
    const chooseExportDirBtn = button([iconEl('folder', { size: 14 }), h('span', { text: t('settings.chooseDir', '选择目录…') })], {
      size: 'sm',
      dataset: { settingsChooseExportDir: '' },
      onClick: async () => {
        if (typeof window.stonemarkDesktop?.chooseDirectory !== 'function') {
          toast('当前环境暂不支持系统目录选择。', { tone: 'warning' });
          return;
        }
        try {
          const picked = await window.stonemarkDesktop.chooseDirectory('选择默认导出目录');
          if (picked && typeof picked === 'string') {
            draftExportDir = picked;
            syncExportDirUI();
            syncDirtyBar();
          }
        } catch {
          toast('目录选择失败，请重试。', { tone: 'error' });
        }
      },
    });
    const syncExportDirUI = () => {
      if (draftExportDir) {
        exportDirLabel.textContent = formatCompactPath(draftExportDir);
        exportDirLabel.title = draftExportDir;
        exportDirLabel.classList.add('c-has-path');
        clearExportDirBtn.hidden = false;
      } else {
        exportDirLabel.textContent = t('settings.exportDirAsk', '每次导出时询问');
        exportDirLabel.title = '';
        exportDirLabel.classList.remove('c-has-path');
        clearExportDirBtn.hidden = true;
      }
    };
    const exportDirControl = h('div', { class: 'c-export-dir-control' }, [
      exportDirLabel,
      h('div', { class: 'c-export-dir-actions' }, [chooseExportDirBtn, clearExportDirBtn]),
    ]);

    const wrapSelect = (sel) => h('div', { class: 'c-settings-field c-settings-field-compact' }, [sel]);

    const rowsWrap = h('div', { class: 'c-setting-rows' }, [
      settingRow({
        title: t('settings.startupPage', '启动默认页面'),
        description: '冷启动应用且未指定页面链接时，默认打开的起始视图。',
        control: startupSeg,
      }),
      h('div', { class: 'c-setting-row-group' }, [
        settingRow({
          title: t('settings.viewport', '默认预览视口'),
          description: '打开新项目或未单独设置视口时继承的画布尺寸。',
          control: wrapSelect(viewportDropdown),
          className: 'c-setting-row-borderless',
        }),
        customSubrow,
      ]),
      settingRow({
        title: '默认画布缩放',
        description: '进入工作台预览原型时的初始画布缩放比例。',
        control: wrapSelect(zoomDropdown),
      }),
      settingRow({
        title: '默认 Agent',
        description: '将评审问题交接给本机 Agent 执行时默认选中的工具。',
        control: wrapSelect(defaultHostDropdown),
      }),
      settingRow({
        title: t('settings.defaultExportDir', '默认导出目录'),
        description: '导出离线原型或工作区备份时的默认保存位置。',
        control: exportDirControl,
        className: 'c-setting-row-wide',
      }),
      settingRow({
        title: '产品使用引导',
        description: '随时重新打开首次运行时的 3 步快速上手导览。',
        control: button('查看使用引导', {
          size: 'sm',
          dataset: { settingsOpenOnboarding: '' },
          onClick: () => {
            if (typeof window.stonemarkOnboarding?.open === 'function') {
              window.stonemarkOnboarding.open({ startStep: 0 });
            } else {
              toast('当前页面暂不支持打开引导弹窗。');
            }
          },
        }),
      }),
    ]);

    const isAppDirty = () => {
      const baseVp = appPrefs.defaultViewport || { mode: 'responsive', zoom: 'fit' };
      const baseMode = baseVp.mode || 'responsive';
      const baseZoom = String(baseVp.zoom ?? 'fit');
      const baseHost = appPrefs.defaultAIHost || selectedAIHost;
      const baseStartup = appPrefs.startupPage === 'projects' ? 'projects' : 'home';
      const baseExport = appPrefs.defaultExportDir || null;
      if (
        viewport.value !== baseMode
        || zoom.value !== baseZoom
        || defaultHost.value !== baseHost
        || draftStartupPage !== baseStartup
        || (draftExportDir || null) !== baseExport
      ) return true;
      if (viewport.value === 'custom') {
        if (String(width.value ?? '') !== String(baseVp.width ?? '') || String(height.value ?? '') !== String(baseVp.height ?? '')) {
          return true;
        }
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
      draftStartupPage = appPrefs.startupPage === 'projects' ? 'projects' : 'home';
      draftExportDir = appPrefs.defaultExportDir || null;
      viewportDropdown.sync();
      zoomDropdown.sync();
      defaultHostDropdown.sync();
      syncStartupPressed();
      syncExportDirUI();
      syncDimensions();
    };

    const saveAppPrefs = async () => {
      if (!validateCustomViewport()) {
        say('自定义视口需要填写 240–2560 之间的整数宽和高。', 'error');
        return false;
      }
      const mode = viewport.value;
      const widthValue = Number(width.value);
      const heightValue = Number(height.value);
      const nextPrefs = {
        defaultViewport: {
          mode,
          zoom: zoom.value === 'fit' ? 'fit' : Number(zoom.value),
          ...(mode === 'custom' ? { width: widthValue, height: heightValue } : {}),
        },
        defaultAIHost: defaultHost.value,
        startupPage: draftStartupPage,
        defaultExportDir: draftExportDir || null,
      };
      try {
        if (window.stonemarkDesktop?.setAppPreferences) {
          const saved = await window.stonemarkDesktop.setAppPreferences(nextPrefs);
          appPrefs = { ...nextPrefs, ...(saved && typeof saved === 'object' ? saved : {}) };
        } else {
          appPrefs = nextPrefs;
        }
        const savedHost = appPrefs.defaultAIHost || nextPrefs.defaultAIHost;
        if (savedHost && AI_HOST_OPTIONS.some(([id]) => id === savedHost)) {
          selectedAIHost = savedHost;
          try { safeStorage()?.setItem('stonemark.defaultAIHost', selectedAIHost); } catch { /* ignore */ }
        }
        saveStartupPageCache(appPrefs.startupPage);
        say('默认偏好已保存。');
        syncDirtyBar();
        return true;
      } catch {
        say('默认偏好保存失败，请重试。', 'error');
        return false;
      }
    };

    for (const ctrl of [zoom, defaultHost]) ctrl.addEventListener('change', syncDirtyBar);

    registerDirtyCard('app-prefs', {
      isDirty: isAppDirty,
      save: saveAppPrefs,
      discard: restoreAppSnapshot,
    });

    appCard.append(rowsWrap);
    fragment.append(appCard);

    // 关于 StoneMark 与软件更新卡
    const isEnLocale = () => getLocale() === 'en-US';
    const formatSize = (bytes) => {
      const num = Number(bytes);
      if (!Number.isFinite(num) || num <= 0) return '';
      if (num < 1024) return `${Math.round(num)} B`;
      if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
      return `${(num / (1024 * 1024)).toFixed(1)} MB`;
    };

    const versionPill = h('span', { class: 'c-settings-version-pill', dataset: { settingsVersionPill: '' }, text: 'v0.1.1' });
    const checkBtn = button(isEnLocale() ? 'Check for Updates' : '检查更新', {
      size: 'sm',
      dataset: { updateCheckBtn: '' },
      onClick: async () => {
        if (!window.stonemarkDesktop?.checkForUpdates) return;
        try {
          await window.stonemarkDesktop.checkForUpdates();
        } catch (error) {
          toast(error?.message || String(error), { tone: 'danger' });
        }
      },
    });
    const updateBody = h('div', { class: 'c-update-body', dataset: { updateBody: '' } });

    let latestUpdateSnap = null;
    function renderUpdateCard(snap) {
      latestUpdateSnap = snap;
      const en = isEnLocale();
      if (snap?.currentVersion) {
        versionPill.textContent = `v${String(snap.currentVersion).replace(/^v/i, '')}`;
      }
      checkBtn.disabled = !snap || snap.status === 'checking' || snap.status === 'downloading' || snap.status === 'installing';
      checkBtn.textContent = snap?.status === 'checking'
        ? (en ? 'Checking…' : '检查中…')
        : (en ? 'Check for Updates' : '检查更新');

      const nodes = [];
      if (snap?.lastInstallNotice) {
        nodes.push(h('div', {
          class: `c-update-notice ${snap.lastInstallNotice.kind === 'upgraded' ? 'is-ok' : 'is-warn'}`,
          text: snap.lastInstallNotice.message,
        }));
      }

      if (!snap || snap.status === 'idle') {
        const checkedText = snap?.lastCheckedAt
          ? (en ? `Last checked: ${new Date(snap.lastCheckedAt).toLocaleString()}` : `上次检查：${new Date(snap.lastCheckedAt).toLocaleString()}`)
          : (en ? 'Updates are delivered from GitHub Releases.' : '默认从 GitHub Releases 检查并获取官方更新。');
        nodes.push(h('p', { class: 'c-settings-muted c-update-status-line', text: checkedText }));
      } else if (snap.status === 'checking') {
        nodes.push(h('p', { class: 'c-settings-muted c-update-status-line', text: en ? 'Checking GitHub Releases for new versions…' : '正在连接更新源检查新版本…' }));
      } else if (snap.status === 'not_available') {
        nodes.push(h('p', {
          class: 'c-update-status-line is-ok',
          text: en ? `StoneMark v${snap.currentVersion} is up to date.` : `当前已是最新版本（v${snap.currentVersion}）。`,
        }));
      } else if (snap.status === 'available' && snap.available) {
        const sizeLabel = formatSize(snap.available.artifactSize);
        const headText = en
          ? `New version v${snap.available.version} is available${sizeLabel ? ` (${sizeLabel})` : ''}`
          : `发现新版本 v${snap.available.version}${sizeLabel ? `（约 ${sizeLabel}）` : ''}`;
        nodes.push(h('div', { class: 'c-update-release-box' }, [
          h('strong', { text: headText }),
          snap.available.releaseNotes
            ? h('pre', { class: 'c-update-notes', text: snap.available.releaseNotes })
            : h('p', { class: 'c-settings-muted', text: en ? 'Click Download to fetch and verify the installer.' : '点击下载并自动校验安装包完整性，下载完成后再由你确认安装。' }),
          h('div', { class: 'c-update-actions' }, [
            button(en ? 'Download Update' : '下载更新', {
              tone: 'primary',
              size: 'sm',
              dataset: { updateDownloadBtn: '' },
              onClick: () => { void window.stonemarkDesktop?.downloadUpdate?.(); },
            }),
            button(en ? 'View on GitHub' : '在 GitHub 查看', {
              size: 'sm',
              class: 'c-ghost',
              onClick: () => { void window.stonemarkDesktop?.openUpdateReleasePage?.(); },
            }),
            button(en ? 'Skip This Version' : '跳过此版本', {
              size: 'sm',
              class: 'c-ghost',
              onClick: () => { void window.stonemarkDesktop?.skipUpdateVersion?.(snap.available.version); },
            }),
          ]),
        ]));
      } else if (snap.status === 'downloading') {
        const pct = Math.round(snap.progress?.percent ?? 0);
        const detail = snap.progress?.total
          ? `${formatSize(snap.progress.transferred)} / ${formatSize(snap.progress.total)}${snap.progress.bytesPerSecond ? ` · ${formatSize(snap.progress.bytesPerSecond)}/s` : ''}`
          : `${formatSize(snap.progress?.transferred ?? 0)}`;
        nodes.push(h('div', { class: 'c-update-release-box' }, [
          h('strong', { text: en ? `Downloading v${snap.available?.version ?? ''}… ${pct}%` : `正在下载 v${snap.available?.version ?? ''}… ${pct}%` }),
          h('div', { class: 'c-update-progress-track' }, [
            h('div', { class: 'c-update-progress-fill', style: { width: `${Math.max(2, Math.min(100, pct))}%` } }),
          ]),
          h('div', { class: 'c-update-progress-meta' }, [
            h('span', { class: 'c-settings-muted', text: detail }),
            button(en ? 'Cancel Download' : '取消下载', {
              size: 'sm',
              class: 'c-ghost',
              dataset: { updateCancelBtn: '' },
              onClick: () => { void window.stonemarkDesktop?.cancelUpdateDownload?.(); },
            }),
          ]),
        ]));
      } else if (snap.status === 'downloaded') {
        const isManualDmg = snap.installMode === 'macos_dmg_manual';
        nodes.push(h('div', { class: 'c-update-release-box is-ready' }, [
          h('strong', { text: en ? `v${snap.available?.version ?? ''} is downloaded and verified` : `v${snap.available?.version ?? ''} 已下载并完成 SHA-512 校验` }),
          h('p', {
            class: 'c-settings-muted',
            text: isManualDmg
              ? (en ? 'StoneMark will check that all workspaces are idle, stop background services, and open the DMG installer.' : '将先确认全部工作区与 Agent 空闲、安全停止后台服务，然后自动打开 DMG 映像。')
              : (en ? 'StoneMark will verify all workspaces are idle before closing and launching the installer.' : '将先确认全部工作区与 Agent 空闲、优雅退出后启动安装程序完成升级。'),
          }),
          h('div', { class: 'c-update-actions' }, [
            button(
              isManualDmg
                ? (en ? 'Open DMG Installer' : '打开 DMG 安装包')
                : (en ? 'Restart & Install' : '立即重启并更新'),
              {
                tone: 'primary',
                size: 'sm',
                dataset: { updateInstallBtn: '' },
                onClick: () => { void window.stonemarkDesktop?.installUpdate?.(); },
              },
            ),
          ]),
        ]));
      } else if (snap.status === 'checking_guard') {
        nodes.push(h('p', { class: 'c-settings-muted c-update-status-line', text: en ? 'Checking whether workspaces and AI tasks are idle…' : '正在执行升级前安全门禁检查…' }));
      } else if (snap.status === 'blocked') {
        nodes.push(h('div', { class: 'c-update-release-box is-blocked' }, [
          h('strong', { text: en ? 'Update paused due to active tasks:' : '检测到活动任务，已暂缓安装更新：' }),
          h('ul', { class: 'c-update-blocker-list' }, (snap.blockers || []).map((item) => h('li', { text: item.message }))),
          h('div', { class: 'c-update-actions' }, [
            button(en ? 'Re-check & Install' : '重新检查并安装', {
              tone: 'primary',
              size: 'sm',
              dataset: { updateRetryInstallBtn: '' },
              onClick: () => { void window.stonemarkDesktop?.installUpdate?.(); },
            }),
          ]),
        ]));
      } else if (snap.status === 'installing') {
        nodes.push(h('div', { class: 'c-update-release-box is-ready' }, [
          h('strong', {
            text: snap.manualInstallOpened
              ? (en ? 'DMG image opened' : 'DMG 安装映像已打开')
              : (en ? 'Preparing installer…' : '正在准备重启并安装…'),
          }),
          h('p', {
            class: 'c-settings-muted',
            text: snap.manualInstallOpened
              ? (en ? 'Drag StoneMark into Applications to replace the existing version, then relaunch StoneMark.' : '请将 StoneMark 拖入「应用程序」文件夹替换旧版，替换完成后重新启动。')
              : (en ? 'Closing background services safely before launching the installer.' : '正在安全关闭本地工作区服务并移交安装程序…'),
          }),
          snap.manualInstallOpened
            ? h('div', { class: 'c-update-actions' }, [
                button(en ? 'Quit StoneMark to Finish' : '退出 StoneMark 以完成替换', {
                  tone: 'primary',
                  size: 'sm',
                  onClick: () => { void window.stonemarkDesktop?.quitForManualUpdate?.(); },
                }),
              ])
            : null,
        ].filter(Boolean)));
      } else if (snap.status === 'error') {
        nodes.push(h('div', { class: 'c-update-release-box is-error' }, [
          h('strong', { text: en ? 'Update check or download failed' : '更新检查或下载未完成' }),
          h('p', { class: 'c-settings-muted', text: snap.error || (en ? 'Please check your network or proxy settings and try again.' : '请检查网络连接或系统代理设置后重试。') }),
          h('div', { class: 'c-update-actions' }, [
            button(en ? 'Retry' : '重试', {
              size: 'sm',
              onClick: () => { void window.stonemarkDesktop?.checkForUpdates?.(); },
            }),
            button(en ? 'Open GitHub Releases' : '前往 GitHub Releases', {
              size: 'sm',
              class: 'c-ghost',
              onClick: () => { void window.stonemarkDesktop?.openUpdateReleasePage?.(); },
            }),
          ]),
        ]));
      }

      updateBody.replaceChildren(...nodes);
    }

    const about = h('section', { class: 'c-settings-card c-settings-about-card', dataset: { settingsUpdate: 'true' } }, [
      h('div', { class: 'c-settings-about' }, [
        h('div', { class: 'c-settings-about-brand' }, [
          brandMarkSvg({ className: 'c-settings-brand-mark' }),
          h('div', { class: 'c-settings-about-copy' }, [
            h('strong', { text: 'StoneMark' }),
            h('p', { class: 'c-settings-muted', text: '本机 HTML 原型评审与 AI 协同工作台 · 离线本地优先' }),
          ]),
        ]),
        h('div', { class: 'c-update-header-right' }, [
          versionPill,
          checkBtn,
        ]),
      ]),
      updateBody,
    ]);
    fragment.append(about);

    if (typeof window.stonemarkDesktop?.getAppVersion === 'function') {
      void Promise.resolve(window.stonemarkDesktop.getAppVersion()).then((ver) => {
        if (!disposed && typeof ver === 'string' && ver.trim()) {
          versionPill.textContent = `v${ver.trim().replace(/^v/i, '')}`;
        }
      }).catch(() => undefined);
    }
    if (typeof window.stonemarkDesktop?.getUpdateState === 'function') {
      const unsubUpdate = window.stonemarkDesktop.onUpdateState?.((snap) => {
        if (!disposed) renderUpdateCard(snap);
      });
      if (typeof unsubUpdate === 'function') tabListeners.push(unsubUpdate);
      void Promise.resolve(window.stonemarkDesktop.getUpdateState()).then((snap) => {
        if (!disposed) renderUpdateCard(snap);
      }).catch(() => undefined);
    } else {
      renderUpdateCard(null);
    }
    const unsubUpdateLocale = onLocaleChange(() => {
      if (!disposed) renderUpdateCard(latestUpdateSnap);
    });
    tabListeners.push(unsubUpdateLocale);

    return {
      fragment,
      aboutCard: about,
      restoreAppSnapshot,
      syncPrimary: syncDirtyBar,
    };
  }

  /* ======================== Tab 2 · Agent 接入 ======================== */
  function renderAI() {
    const fragment = document.createDocumentFragment();
    const id = workspaceId();
    const isPreconfigMode = !id;

    // 卡片 0：Agent 绑定
    const bindingCard = h('section', { class: 'c-settings-card c-agent-binding-card', dataset: { settingsAgentBindings: 'true' } });
    const bindingListEl = h('div', { class: 'c-agent-binding-list', dataset: { agentBindingsList: '' } });
    const bindingNoticeEl = h('div', { class: 'c-agent-binding-empty', hidden: true });
    const skillPathCode = h('code', {
      text: '~/.agents/skills/stonemark-ui-workflow/SKILL.md',
      title: '~/.agents/skills/stonemark-ui-workflow/SKILL.md',
    });
    const skillBar = h('div', { class: 'c-agent-skill-bar' }, [
      h('span', { class: 'c-agent-skill-label', text: '全局 Skill' }),
      skillPathCode,
    ]);
    let bindingsBusy = false;

    const componentChip = (label, state) => {
      const toneClass = state === 'bound' || state === 'degraded'
        ? ' is-ok'
        : state === 'outdated'
          ? ' is-warn'
          : state === 'error'
            ? ' is-err'
            : '';
      const tipSuffix = state === 'bound'
        ? '已同步'
        : state === 'degraded'
          ? '已关联'
          : state === 'outdated'
            ? '需更新'
            : state === 'error'
              ? '异常'
              : '未绑定';
      return h('span', {
        class: `c-agent-chip c-agent-part-chip${toneClass}`,
        dataset: { tooltip: `${label}：${tipSuffix}` },
      }, [
        h('i', { class: 'c-agent-part-dot', 'aria-hidden': 'true' }),
        h('span', { text: label }),
      ]);
    };

    const overallStatusChip = (item) => {
      if (item.status === 'bound') return h('span', { class: 'c-agent-chip is-ok', text: '已绑定' });
      if (item.status === 'outdated') return h('span', { class: 'c-agent-chip is-warn', text: '需更新' });
      if (item.status === 'error') return h('span', { class: 'c-agent-chip is-err', text: '配置异常' });
      if (item.status === 'unbound') return h('span', { class: 'c-agent-chip is-warn', text: '未绑定' });
      return h('span', { class: 'c-agent-chip', text: '未检测到' });
    };

    const renderBindingsOverview = (overview) => {
      if (!overview || !Array.isArray(overview.agents)) {
        bindingNoticeEl.hidden = false;
        bindingNoticeEl.textContent = '当前环境未启用本机 Agent 自动绑定接口。';
        bindingListEl.replaceChildren();
        return;
      }
      if (overview.summary?.canonicalSkillPath) {
        skillPathCode.textContent = overview.summary.canonicalSkillPath;
        skillPathCode.title = overview.summary.canonicalSkillPath;
      }
      if (!overview.summary?.anyInstalled) {
        bindingNoticeEl.hidden = false;
        bindingNoticeEl.textContent = '未检测到本机已安装的 Agent，安装后点击「重新扫描」或手动同步即可接入。';
      } else {
        bindingNoticeEl.hidden = true;
        bindingNoticeEl.textContent = '';
      }
      bindingListEl.replaceChildren(...overview.agents.map((item) => {
        const actions = [];
        const primaryLabel = item.installed ? '同步' : '手动同步';
        actions.push(button(primaryLabel, {
          size: 'sm',
          tone: item.status === 'unbound' || item.status === 'outdated' ? 'primary' : undefined,
          disabled: bindingsBusy,
          dataset: { agentBindBtn: item.agent },
          onClick: async () => {
            if (bindingsBusy || typeof window.stonemarkDesktop?.bindAgent !== 'function') return;
            bindingsBusy = true;
            syncAllBtn.disabled = true;
            rescanBtn.disabled = true;
            let nextOverview = null;
            try {
              const res = await window.stonemarkDesktop.bindAgent(item.agent);
              nextOverview = res?.overview ?? null;
              if (res?.ok) {
                say(`已完成 ${item.label} 的绑定同步。`);
                toast(`${item.label} 绑定已同步`, { tone: 'success' });
              } else {
                say(res?.error || `${item.label} 同步失败，请检查配置文件后重试。`, 'error');
              }
            } catch (error) {
              say(`同步 ${item.label} 失败：${error?.message || '请重试'}`, 'error');
            } finally {
              bindingsBusy = false;
              syncAllBtn.disabled = false;
              rescanBtn.disabled = false;
              if (!disposed && nextOverview) renderBindingsOverview(nextOverview);
            }
          },
        }));
        if (item.status === 'bound' || item.status === 'outdated') {
          actions.push(button('解绑', {
            size: 'sm',
            class: 'c-ghost',
            disabled: bindingsBusy,
            dataset: { agentUnbindBtn: item.agent },
            onClick: async () => {
              if (bindingsBusy || typeof window.stonemarkDesktop?.unbindAgent !== 'function') return;
              bindingsBusy = true;
              syncAllBtn.disabled = true;
              rescanBtn.disabled = true;
              let nextOverview = null;
              try {
                const res = await window.stonemarkDesktop.unbindAgent(item.agent);
                nextOverview = res?.overview ?? null;
                if (res?.ok) {
                  say(`已解除 ${item.label} 的 StoneMark 绑定。`);
                  toast(`已解绑 ${item.label}`);
                } else {
                  say(res?.error || `解绑 ${item.label} 失败。`, 'error');
                }
              } catch (error) {
                say(`解绑 ${item.label} 失败：${error?.message || '请重试'}`, 'error');
              } finally {
                bindingsBusy = false;
                syncAllBtn.disabled = false;
                rescanBtn.disabled = false;
                if (!disposed && nextOverview) renderBindingsOverview(nextOverview);
              }
            },
          }));
        }
        const errorLine = item.status === 'error' && item.message
          ? h('p', { class: 'c-agent-binding-desc is-err', text: item.message })
          : null;
        return h('div', { class: 'c-agent-binding-row', dataset: { agentBindingRow: item.agent } }, [
          h('div', { class: 'c-agent-binding-main' }, [
            h('div', { class: 'c-agent-binding-head' }, [
              h('strong', { text: item.label }),
              overallStatusChip(item),
              h('div', { class: 'c-agent-binding-chips' }, [
                componentChip('MCP', item.mcpState),
                componentChip('Skill', item.skillState),
                componentChip('入口', item.anchorState),
              ]),
            ]),
            errorLine,
          ].filter(Boolean)),
          h('div', { class: 'c-agent-binding-controls' }, actions),
        ]);
      }));
    };

    const rescanBtn = button([iconEl('refresh', { size: 13 }), h('span', { text: '重新扫描' })], {
      size: 'sm',
      dataset: { settingsRescanAgents: '' },
      onClick: async () => {
        if (bindingsBusy || typeof window.stonemarkDesktop?.listAgentBindings !== 'function') return;
        bindingsBusy = true;
        rescanBtn.disabled = true;
        syncAllBtn.disabled = true;
        let nextOverview = null;
        try {
          nextOverview = await window.stonemarkDesktop.listAgentBindings();
          say('已完成本机 Agent 扫描。');
        } catch {
          say('扫描本机 Agent 失败，请稍后重试。', 'error');
        } finally {
          bindingsBusy = false;
          rescanBtn.disabled = false;
          syncAllBtn.disabled = false;
          if (!disposed && nextOverview) renderBindingsOverview(nextOverview);
        }
      },
    });
    const syncAllBtn = button([iconEl('sparkles', { size: 13 }), h('span', { text: '全部同步' })], {
      size: 'sm',
      tone: 'primary',
      dataset: { settingsSyncAllAgents: '' },
      onClick: async () => {
        if (bindingsBusy || typeof window.stonemarkDesktop?.syncAllAgentBindings !== 'function') return;
        bindingsBusy = true;
        syncAllBtn.disabled = true;
        rescanBtn.disabled = true;
        let nextOverview = null;
        try {
          const res = await window.stonemarkDesktop.syncAllAgentBindings();
          nextOverview = res?.overview ?? null;
          const count = res?.overview?.summary?.boundCount ?? 0;
          if (!res?.overview?.summary?.anyInstalled) {
            say('当前未检测到本机已安装的受支持 Agent，可安装后再同步或针对单个 Agent 手动写入。', 'warn');
          } else {
            say(`已完成本机 Agent 同步（当前已绑定 ${count} 个）。`);
            toast(`已同步 ${count} 个 Agent`, { tone: 'success' });
          }
        } catch {
          say('手动同步 Agent 失败，请稍后重试。', 'error');
        } finally {
          bindingsBusy = false;
          syncAllBtn.disabled = false;
          rescanBtn.disabled = false;
          if (!disposed && nextOverview) renderBindingsOverview(nextOverview);
        }
      },
    });

    bindingCard.append(
      h('div', { class: 'c-settings-card-head c-agent-binding-card-head' }, [
        h('div', { class: 'c-agent-binding-title-copy' }, [
          h('h2', { text: 'Agent 绑定' }),
          h('p', {
            class: 'c-settings-muted',
            text: '自动同步本机 Agent 的 MCP 与全局 Skill',
          }),
        ]),
        h('div', { class: 'c-agent-sync-actions' }, [rescanBtn, syncAllBtn]),
      ]),
      skillBar,
      bindingNoticeEl,
      bindingListEl,
    );

    if (typeof window.stonemarkDesktop?.listAgentBindings === 'function') {
      void Promise.resolve(window.stonemarkDesktop.listAgentBindings()).then((overview) => {
        if (!disposed) renderBindingsOverview(overview);
      }).catch(() => undefined);
      const unsubBindings = window.stonemarkDesktop.onAgentBindingsChanged?.((overview) => {
        if (!disposed) renderBindingsOverview(overview);
      });
      if (typeof unsubBindings === 'function') tabListeners.push(unsubBindings);
    } else {
      renderBindingsOverview(null);
    }

    fragment.append(bindingCard);

    // 卡片 1：MCP 接入与连接诊断
    const mcpCard = h('section', { class: 'c-settings-card' });

    // 保留并双向同步的原生 select（兼容既有测试和脚本操作）
    const hostSelect = h('select', {
      class: 'c-sr-only-select',
      'aria-label': '选择 Agent',
      dataset: { settingsAiHostSelect: '' },
    }, AI_HOST_TABS.map((item) => h('option', {
      value: item.id,
      text: item.label,
      selected: item.id === selectedAIHost,
    })));

    // 现代分段胶囊切换
    const hostSeg = h('div', { class: 'c-viewseg c-ai-host-seg', role: 'group', 'aria-label': '切换 Agent' });
    const syncHostPills = () => {
      hostSelect.value = selectedAIHost;
      hostSeg.querySelectorAll('button[data-ai-host-pill]').forEach((btn) => {
        const active = btn.dataset.aiHostPill === selectedAIHost;
        btn.classList.toggle('c-on', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    };
    for (const item of AI_HOST_TABS) {
      hostSeg.append(h('button', {
        type: 'button',
        class: item.id === selectedAIHost ? 'c-on' : '',
        dataset: { aiHostPill: item.id },
        'aria-pressed': String(item.id === selectedAIHost),
        text: item.label,
        onClick: () => {
          if (selectedAIHost === item.id) return;
          selectedAIHost = setDefaultAIHost(item.id);
          syncHostPills();
          void loadHostData(selectedAIHost);
        },
      }));
    }

    const mcpHead = h('div', { class: 'c-settings-card-head c-ai-card-head' }, [
      h('div', {}, [
        h('h2', { text: 'MCP 接入与连接诊断' }),
        h('p', { class: 'c-settings-muted', text: isPreconfigMode ? '选择目标编码助手，复制本机 MCP 配置模板并验证服务连通性。' : '选择目标编码助手，复制当前项目 MCP 配置并验证连通性。' }),
      ]),
      h('div', { class: 'c-ai-host-switcher' }, [hostSeg, hostSelect]),
    ]);

    // 带顶栏的代码终端块
    const formatBadge = h('span', { class: 'c-code-lang-badge', text: 'TOML' });
    const mcpPathLabel = h('span', { class: 'c-code-path-hint', text: '' });
    const configArea = h('textarea', {
      class: 'c-code-terminal-area',
      rows: 9,
      readOnly: true,
      spellcheck: false,
      'aria-label': 'MCP 配置文本',
      dataset: { settingsMcpConfig: '' },
      value: isPreconfigMode ? buildLocalMcpTemplate(selectedAIHost) : '正在生成 MCP 配置…',
    });

    const copyBtn = button([iconEl('copy', { size: 13 }), h('span', { text: '复制配置' })], {
      size: 'sm',
      tone: 'primary',
      dataset: { settingsCopyMcp: '' },
      onClick: async () => {
        try {
          if (!isPreconfigMode && window.stonemarkDesktop?.copyHandoff) {
            const res = await window.stonemarkDesktop.copyHandoff({ kind: 'configuration', host: selectedAIHost });
            if (res?.copied) {
              say('MCP 配置已复制到剪贴板。');
              toast('MCP 配置已复制', { tone: 'success' });
              return;
            }
          }
          const ok = await copyTextFallback(configArea.value);
          if (ok) {
            say(isPreconfigMode ? '本机 MCP 配置模板已复制到剪贴板。' : 'MCP 配置已复制到剪贴板。');
            toast('MCP 配置已复制', { tone: 'success' });
          } else {
            say('复制失败，可手动从上方代码框复制。', 'error');
          }
        } catch {
          const ok = await copyTextFallback(configArea.value).catch(() => false);
          if (ok) {
            say('MCP 配置已复制到剪贴板。');
            toast('MCP 配置已复制', { tone: 'success' });
          } else {
            say('复制 MCP 配置失败，请重试。', 'error');
          }
        }
      },
    });

    const terminalBlock = h('div', { class: 'c-code-terminal' }, [
      h('div', { class: 'c-code-terminal-head' }, [
        h('div', { class: 'c-code-terminal-meta' }, [formatBadge, mcpPathLabel]),
        copyBtn,
      ]),
      configArea,
    ]);

    const mcpPathDetail = h('p', { class: 'c-settings-muted c-mcp-detail-hint', hidden: true, text: '' });

    // 连接诊断独立状态行
    const diagDot = h('span', { class: 'c-status-dot c-dot-idle', 'aria-hidden': 'true' });
    const diagText = h('p', {
      class: 'c-diag-result-text',
      role: 'status',
      dataset: { settingsDiagResult: '' },
      text: isPreconfigMode
        ? '点击“运行连接诊断”检查本机桌面服务与工作区运行环境。'
        : '点击“运行连接诊断”检查本机工作区服务与 MCP 契约。',
    });
    const dshBtn = button('导出 DSH 插件', {
      size: 'sm',
      hidden: selectedAIHost !== 'dsh',
      disabled: isPreconfigMode,
      title: isPreconfigMode ? '打开项目后可导出该项目专属 DSH 插件包' : '导出 DSH 插件包',
      onClick: async () => {
        if (!id) return say('打开项目后可导出该项目专属 DSH 插件包。');
        try {
          const res = await window.stonemarkDesktop?.exportDshPlugin?.(id);
          if (res?.cancelled) say('已取消导出 DSH 插件。');
          else if (res?.directory) {
            say(`DSH 插件已导出到：${res.directory}`);
            toast('DSH 插件已导出', { tone: 'success' });
          }
        } catch { say('DSH 插件导出失败，请稍后重试。', 'error'); }
      },
    });
    const diagBtn = button([iconEl('refresh', { size: 13 }), h('span', { text: '运行连接诊断' })], {
      size: 'sm',
      dataset: { settingsRunDiagnose: '' },
      onClick: async () => {
        diagBtn.disabled = true;
        diagDot.className = 'c-status-dot c-dot-warn';
        diagText.textContent = isPreconfigMode ? '正在检测本机服务状态…' : '正在诊断本机服务与 MCP 契约…';
        try {
          if (!isPreconfigMode && typeof window.stonemarkDesktop?.diagnoseHandoff === 'function') {
            const res = await window.stonemarkDesktop.diagnoseHandoff();
            const ok = res?.status === 'connected';
            diagDot.className = `c-status-dot ${ok ? 'c-dot-ok' : 'c-dot-warn'}`;
            diagText.textContent = res ? `${ok ? '已连接' : '需检查'}：${res.message || ''}` : '诊断未返回结果。';
            return;
          }
          const svc = await window.stonemarkDesktop?.getServiceStatus?.();
          if (svc?.ready) {
            diagDot.className = 'c-status-dot c-dot-ok';
            diagText.textContent = `本机服务已就绪${svc.platform ? `（${formatPlatformLabel(svc.platform)}）` : ''}：打开任意项目后即可直接与 ${selectedAIHost} 完成 MCP 契约握手。`;
          } else {
            diagDot.className = 'c-status-dot c-dot-warn';
            diagText.textContent = '需检查：本机工作区服务尚未就绪，可前往「诊断与数据」重启本地后台服务。';
          }
        } catch {
          diagDot.className = 'c-status-dot c-dot-err';
          diagText.textContent = '连接诊断失败，请确认本机工作区服务运行正常。';
        } finally {
          diagBtn.disabled = false;
        }
      },
    });

    const diagRow = h('div', { class: 'c-diag-status-row' }, [
      h('div', { class: 'c-diag-status-info' }, [diagDot, diagText]),
      h('div', { class: 'c-diag-status-actions' }, [dshBtn, diagBtn]),
    ]);

    mcpCard.append(mcpHead, terminalBlock, mcpPathDetail, diagRow);

    // 卡片 2：高级启动参数（默认折叠，DSH 或已自定义时自动展开）
    const hostCard = h('details', { class: 'c-settings-card c-agent-launch-card', dataset: { settingsHostAdvanced: 'true' } });
    const hostCardHint = h('span', {
      class: 'c-agent-launch-hint',
      text: '留空则自动识别命令与默认模型',
    });
    hostCard.append(
      h('summary', { class: 'c-agent-launch-summary' }, [
        h('div', { class: 'c-agent-launch-title-wrap' }, [
          h('h2', { text: '高级启动参数' }),
          hostCardHint,
        ]),
        h('div', { class: 'c-agent-launch-right' }, [
          h('span', { class: 'c-agent-launch-caret', 'aria-hidden': 'true' }, [iconEl('chevron-right', { size: 14 })]),
        ]),
      ]),
    );

    const cmdInput = h('input', {
      class: 'c-mono-input',
      type: 'text',
      placeholder: '自动识别',
      'aria-label': 'Agent 启动命令',
      dataset: { settingsHostCmd: '' },
    });
    const argsInput = h('textarea', {
      class: 'c-mono-input c-agent-args-compact',
      rows: 2,
      placeholder: '可选，每行一个',
      'aria-label': 'Agent 启动参数',
      dataset: { settingsHostArgs: '' },
    });
    const providerInput = h('input', {
      type: 'text',
      placeholder: '默认',
      'aria-label': 'Model Provider',
      dataset: { settingsHostProvider: '' },
    });
    const modelInput = h('input', {
      type: 'text',
      placeholder: '默认',
      'aria-label': 'Model',
      dataset: { settingsHostModel: '' },
    });
    const cmdField = field('启动命令', cmdInput);
    const providerField = field('Provider', providerInput);
    const modelField = field('Model', modelInput);
    const argsField = field('启动参数', argsInput);
    const modelGrid = h('div', { class: 'c-agent-launch-grid' }, [cmdField, providerField, modelField]);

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
          say('Agent 配置已保存。');
        } else {
          hostConfigBase = configuration;
          say('Agent 预配参数已保存至本机偏好。');
        }
        syncAIState();
        return true;
      } catch {
        say('Agent 配置保存失败，请检查字段格式后重试。', 'error');
        return false;
      }
    };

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

    hostCard.append(h('div', { class: 'c-settings-form c-agent-launch-body' }, [
      modelGrid,
      argsField,
    ]));

    const syncHostCardOpen = (targetHost, cfg) => {
      hostCardHint.textContent = targetHost === 'dsh'
        ? 'DSH 需填写 Provider 与 Model'
        : '留空则自动识别命令与默认模型';
      hostCard.open = targetHost === 'dsh' || hasNonEmptyAIHostConfig(normalizeAIHostConfig(targetHost, cfg));
    };

    const loadHostData = async (targetHost) => {
      hostConfigBase = null;
      syncHostPills();
      syncAIState();
      const meta = AI_HOST_TABS.find((item) => item.id === targetHost) || AI_HOST_TABS[0];
      formatBadge.textContent = meta.format;
      mcpPathLabel.textContent = meta.pathHint;
      dshBtn.hidden = targetHost !== 'dsh';
      const hideProvider = ['claude-code', 'antigravity'].includes(targetHost);
      providerField.hidden = hideProvider;
      modelGrid.classList.toggle('c-two-col', hideProvider);

      if (targetHost === 'antigravity') {
        mcpPathDetail.textContent = 'Antigravity 配置位置：将上述 JSON 合并到 ~/.gemini/config/mcp_config.json（或在 Antigravity 菜单 “... > MCP Servers” 中添加）；石标启动 Antigravity Agent 时也会自动同步该配置。';
        mcpPathDetail.hidden = false;
      } else {
        mcpPathDetail.textContent = '';
        mcpPathDetail.hidden = true;
      }

      const preconfig = readPreconfiguredHost(targetHost) || { host: targetHost, command: '', args: [], provider: '', model: '' };

      if (isPreconfigMode) {
        configArea.value = buildLocalMcpTemplate(targetHost);
        hostConfigVersion = null;
        hostConfigBase = preconfig;
        restoreHostSnapshot();
        syncHostCardOpen(targetHost, preconfig);
        syncAIState();
        return;
      }

      configArea.value = '正在生成 MCP 配置…';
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
        const normalizedPreconfig = normalizeAIHostConfig(targetHost, preconfig);
        const hasPreconfig = hasNonEmptyAIHostConfig(normalizedPreconfig);
        if (isEmptyWorkspaceCfg && hasPreconfig) {
          let synced = false;
          if (typeof window.stonemarkDesktop?.saveAIHostConfiguration === 'function') {
            try {
              const saved = await window.stonemarkDesktop.saveAIHostConfiguration({
                configuration: normalizedPreconfig,
                expectedVersion: hostConfigVersion,
              });
              if (disposed || selectedAIHost !== targetHost) return;
              const savedCfg = saved?.configuration || saved || normalizedPreconfig;
              hostConfigVersion = saved?.version ?? savedCfg?.version ?? hostConfigVersion;
              hostConfigBase = {
                host: targetHost,
                command: savedCfg.command || '',
                args: Array.isArray(savedCfg.args) ? savedCfg.args : [],
                provider: savedCfg.provider || '',
                model: savedCfg.model || '',
              };
              restoreHostSnapshot();
              synced = true;
              say('已将本机预配自动同步到当前项目。');
            } catch {
              if (disposed || selectedAIHost !== targetHost) return;
              synced = false;
            }
          }
          if (!synced) {
            hostConfigBase = {
              host: targetHost,
              command: cfg.command || '',
              args: Array.isArray(cfg.args) ? cfg.args : [],
              provider: cfg.provider || '',
              model: cfg.model || '',
            };
            cmdInput.value = normalizedPreconfig.command || '';
            argsInput.value = normalizedPreconfig.args.join('\n');
            providerInput.value = normalizedPreconfig.provider || '';
            modelInput.value = normalizedPreconfig.model || '';
            say('检测到本机预配参数尚未同步到当前项目，请点击「保存更改」写入项目配置。', 'warn');
          }
        } else {
          hostConfigBase = cfg;
          restoreHostSnapshot();
        }
        syncHostCardOpen(targetHost, hostConfigBase);
        syncAIState();
      } catch {
        if (!disposed && selectedAIHost === targetHost) {
          hostConfigBase = preconfig;
          restoreHostSnapshot();
          syncHostCardOpen(targetHost, preconfig);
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

  /* ======================== Tab 3 · 快捷键 ======================== */
  function renderShortcuts() {
    const fragment = document.createDocumentFragment();
    const isMac = isMacPlatform();
    const mod = isMac ? '⌘' : 'Ctrl';

    const buildGroupCard = (title, description, items) => {
      const card = h('section', { class: 'c-settings-card' }, [
        h('div', { class: 'c-settings-card-header' }, [
          h('h2', { text: title }),
          h('p', { class: 'c-settings-muted', text: description }),
        ]),
      ]);
      const list = h('div', { class: 'c-shortcut-list' });
      for (const item of items) {
        const keyNodes = Array.isArray(item.altKeys)
          ? h('div', { class: 'c-shortcut-keys-multi' }, [
            kbdGroup(item.keys),
            h('span', { class: 'c-kbd-or', text: '/' }),
            kbdGroup(item.altKeys),
          ])
          : kbdGroup(item.keys);
        list.append(h('div', { class: 'c-shortcut-row' }, [
          h('div', { class: 'c-setting-row-copy' }, [
            h('div', { class: 'c-setting-row-title', text: item.title }),
            item.desc ? h('div', { class: 'c-setting-row-desc', text: item.desc }) : null,
          ]),
          keyNodes,
        ]));
      }
      card.append(list);
      return card;
    };

    fragment.append(
      buildGroupCard(
        '全局导航与命令',
        `当前已自动识别为 ${isMac ? 'macOS' : 'Windows / Linux'} 键位，输入框聚焦时自动避让不冲突。`,
        [
          { title: '打开命令面板', desc: '快速搜索项目、原型页面、问题或执行全局命令', keys: [mod, 'K'] },
          { title: '打开设置页面', desc: '从任意视图快速进入应用设置', keys: [mod, ','] },
          { title: '收起或展开侧边栏', desc: '为画布或问题看板腾出更多横向空间', keys: [mod, 'B'], altKeys: [mod, '\\'] },
          { title: '快速切换主导航视图', desc: '依次跳转至 1 首页 · 2 项目 · 3 问题看板 · 4 流程 · 5 交付', keys: [mod, '1~5'] },
          { title: '双键视图跳转', desc: '按下 G 后接 H / P / W / B / F / S 跳转对应页面', keys: ['G', 'H / P / W / B / F / S'] },
          { title: '快捷键速查浮层', desc: '随时呼出简洁键盘速查表', keys: ['?'] },
          { title: '关闭浮层或返回上一页', desc: '退出弹窗、命令面板或子页面', keys: ['Esc'] },
        ],
      ),
      buildGroupCard(
        '工作台画布与评审',
        '在画布预览、标注与演示模式中高频使用的快捷操作。',
        [
          { title: '保存当前标注草稿', desc: '立即持久化正在编辑的问题内容与截图', keys: [mod, 'S'] },
          { title: '全局快捷取证', desc: '截取当前预览画面并直接进入标注模式', keys: [mod, 'Shift', 'K'] },
          { title: '缩放或复位画布', desc: '滚轮缩放画布，或使用 + / - / 0 调整至适应窗口', keys: [mod, '滚轮'], altKeys: ['+', '-', '0'] },
          { title: '切换工作台交互模式', desc: 'V 浏览 · H 抓手拖曳 · C 标注 · R 录制 · P 演示模式', keys: ['V / H / C / R / P'] },
          { title: '演示模式翻页', desc: '在全屏演示中切换上一页或下一页原型', keys: ['← / → / 空格'] },
        ],
      ),
    );
    return fragment;
  }

  /* ======================== Tab 4 · 诊断与数据 ======================== */
  function renderDiagnostics() {
    const fragment = document.createDocumentFragment();

    // 卡片 1：服务与存储双列瓦片
    const refreshBtn = button(iconEl('refresh', { size: 14 }), {
      class: 'c-icon-tool',
      'aria-label': t('settings.retry', '刷新状态'),
      dataset: {
        settingsRefreshDiag: '',
        tooltip: '刷新服务与存储状态',
        tooltipPos: 'left',
      },
      onClick: () => void refreshDiagnosticsAll(),
    });

    const serviceBadge = h('span', { class: 'c-diag-pill c-diag-pill-idle', dataset: { settingsServiceBadge: '' }, text: '检测中…' });
    const serviceVersionEl = h('span', { class: 'c-mono', text: 'v0.1.1' });
    const serviceLatencyEl = h('span', { class: 'c-mono', text: '—' });
    const servicePlatformEl = h('span', { text: formatPlatformLabel(window.stonemarkDesktop?.platform) || '本地桌面' });

    const serviceTile = h('div', { class: 'c-diag-tile', dataset: { settingsServiceTile: '' } }, [
      h('div', { class: 'c-diag-tile-head' }, [
        h('span', { class: 'c-diag-tile-title', text: t('settings.service', '本地后台服务') }),
        serviceBadge,
      ]),
      h('div', { class: 'c-diag-kv-list' }, [
        h('div', { class: 'c-diag-kv' }, [h('span', { text: '版本' }), serviceVersionEl]),
        h('div', { class: 'c-diag-kv' }, [h('span', { text: '响应速度' }), serviceLatencyEl]),
        h('div', { class: 'c-diag-kv' }, [h('span', { text: '运行环境' }), servicePlatformEl]),
      ]),
    ]);

    const storageTotalEl = h('span', { class: 'c-diag-total c-mono', dataset: { settingsStorageTotal: '' }, text: '—' });
    const storageDbEl = h('span', { class: 'c-mono', text: '—' });
    const storageCacheEl = h('span', { class: 'c-mono', text: '—' });
    const storageFreeEl = h('span', { class: 'c-mono', text: '—' });

    const storageTile = h('div', { class: 'c-diag-tile', dataset: { settingsStorageTile: '' } }, [
      h('div', { class: 'c-diag-tile-head' }, [
        h('span', { class: 'c-diag-tile-title', text: t('settings.storage', '本机数据与存储') }),
        storageTotalEl,
      ]),
      h('div', { class: 'c-diag-kv-list' }, [
        h('div', { class: 'c-diag-kv' }, [h('span', { text: '评审记录库' }), storageDbEl]),
        h('div', { class: 'c-diag-kv' }, [h('span', { text: '临时缓存' }), storageCacheEl]),
        h('div', { class: 'c-diag-kv' }, [h('span', { text: '磁盘剩余空间' }), storageFreeEl]),
      ]),
    ]);

    const openDataDirBtn = button([iconEl('folder', { size: 14 }), h('span', { text: t('settings.openDataDir', '打开数据目录') })], {
      size: 'sm',
      dataset: { settingsOpenDataDir: '' },
      onClick: async () => {
        if (typeof window.stonemarkDesktop?.openDataDirectory !== 'function') {
          toast('当前桌面版本暂不支持直接打开数据目录。', { tone: 'warning' });
          return;
        }
        try {
          const res = await window.stonemarkDesktop.openDataDirectory();
          if (res?.ok) toast('已打开本地数据目录');
          else toast(res?.error || '无法打开本地数据目录，请检查磁盘权限。', { tone: 'error' });
        } catch {
          toast('无法打开本地数据目录，请重试。', { tone: 'error' });
        }
      },
    });
    const openLogBtn = button([iconEl('external', { size: 14 }), h('span', { text: t('settings.openServiceLog', '查看服务日志') })], {
      size: 'sm',
      class: 'c-ghost',
      dataset: { settingsOpenServiceLog: '' },
      onClick: async () => {
        if (typeof window.stonemarkDesktop?.openServiceLog !== 'function') {
          toast('当前桌面版本暂不支持直接打开服务日志。', { tone: 'warning' });
          return;
        }
        try {
          const res = await window.stonemarkDesktop.openServiceLog();
          if (res?.ok) {
            toast(res.existed ? '已定位本地服务日志文件' : '尚未生成日志文件，已打开数据目录');
          } else {
            toast(res?.error || '无法查看服务日志，请重试。', { tone: 'error' });
          }
        } catch {
          toast('无法查看服务日志，请重试。', { tone: 'error' });
        }
      },
    });

    const overviewCard = h('section', { class: 'c-settings-card' }, [
      h('div', { class: 'c-settings-card-head' }, [
        h('div', {}, [
          h('h2', { text: '运行状态与本机存储' }),
          h('p', { class: 'c-settings-muted', text: '实时查看后台服务健康度与评审数据占用情况。' }),
        ]),
        refreshBtn,
      ]),
      h('div', { class: 'c-diag-tiles' }, [serviceTile, storageTile]),
      h('div', { class: 'c-diag-card-foot' }, [openDataDirBtn, openLogBtn]),
    ]);

    // 卡片 2：诊断检查项
    const checksBody = h('div', { class: 'c-settings-diagnostics', dataset: { settingsDiagChecks: '' } }, [
      h('p', { class: 'c-settings-muted', text: '正在检查本机服务与工作区状态…' }),
    ]);
    const checksCard = h('section', { class: 'c-settings-card' }, [
      h('div', { class: 'c-settings-card-header' }, [
        h('h2', { text: '诊断检查项' }),
        h('p', { class: 'c-settings-muted', text: '自动排查本地连接、数据目录与当前项目的潜在异常。' }),
      ]),
      checksBody,
    ]);

    // 卡片 3：活跃只读分享链接
    const sharesList = h('div', { class: 'c-share-manage-list', dataset: { settingsShareSessions: '' } }, [
      h('p', { class: 'c-settings-muted', text: '正在读取活跃只读分享链接…' }),
    ]);
    const sharesCard = h('section', { class: 'c-settings-card' }, [
      h('div', { class: 'c-settings-card-header' }, [
        h('h2', { text: '活跃只读分享链接' }),
        h('p', { class: 'c-settings-muted', text: '汇总本机正在生效的只读评审分享会话，可随时一键撤销。' }),
      ]),
      sharesList,
    ]);

    // 卡片 4：预览与服务恢复
    const recoveryStatus = h('p', { class: 'c-settings-muted c-recovery-status', role: 'status', 'aria-live': 'polite' });
    const runRecovery = async (mode, btn) => {
      btn.disabled = true;
      recoveryStatus.textContent = mode === 'restart' ? '正在重启本地后台服务…' : '正在提交恢复操作…';
      try {
        if (mode === 'restart') {
          if (typeof window.stonemarkDesktop?.restartWorkspaceService === 'function') {
            const res = await window.stonemarkDesktop.restartWorkspaceService();
            if (res?.ok === false) throw new Error(res.error || '重启失败');
          } else {
            await window.stonemarkDesktop?.retry?.();
          }
          recoveryStatus.textContent = '本地后台服务已重启，正在同步最新状态。';
          toast('本地后台服务已重启', { tone: 'success' });
          await refreshDiagnosticsAll();
        } else {
          await window.stonemarkDesktop?.recoverPreview?.(mode);
          recoveryStatus.textContent = mode === 'page' ? '已请求重开当前预览页。' : '已请求从项目入口文件重开预览。';
          toast(recoveryStatus.textContent);
        }
      } catch {
        recoveryStatus.textContent = '恢复操作失败，请稍后重试。';
        toast('恢复操作失败，请重试。', { tone: 'error' });
      } finally {
        if (btn.isConnected) btn.disabled = false;
      }
    };

    const recoverPageBtn = button(t('settings.recoverPage', '重开当前页'), {
      size: 'sm',
      onClick: (e) => void runRecovery('page', e.currentTarget),
    });
    const recoverEntryBtn = button(t('settings.recoverEntry', '从入口重开'), {
      size: 'sm',
      onClick: (e) => void runRecovery('entry', e.currentTarget),
    });
    const restartServiceBtn = button([iconEl('refresh', { size: 13 }), h('span', { text: t('settings.recoverRetry', '重启本地后台服务') })], {
      size: 'sm',
      dataset: { settingsRestartService: '' },
      onClick: (e) => void runRecovery('restart', e.currentTarget),
    });

    const recoveryCard = h('section', { class: 'c-settings-card' }, [
      h('div', { class: 'c-settings-card-header' }, [
        h('h2', { text: t('settings.previewRecovery', '预览与服务恢复') }),
        h('p', { class: 'c-settings-muted', text: '遇到画布白屏或状态卡顿时，可按以下层级安全恢复，不会丢失已保存的标注。' }),
      ]),
      h('div', { class: 'c-setting-rows' }, [
        settingRow({
          title: '重开当前预览页',
          description: '仅刷新当前正在查看的原型页面，保留已填写的评审记录。',
          control: recoverPageBtn,
        }),
        settingRow({
          title: '从入口文件重开',
          description: '将画布重置回项目默认入口页，清理页面内异常状态。',
          control: recoverEntryBtn,
        }),
        settingRow({
          title: '重启本地后台服务',
          description: '当预览无响应或项目数据同步卡顿时，重新拉起本机后台服务。',
          control: restartServiceBtn,
        }),
      ]),
      recoveryStatus,
    ]);

    fragment.append(overviewCard, checksCard, sharesCard, recoveryCard);

    const renderHealthOk = () => {
      checksBody.replaceChildren(h('div', { class: 'c-diag-health-ok', dataset: { settingsHealthOk: 'true' } }, [
        h('span', { class: 'c-diag-health-icon', 'aria-hidden': 'true' }, [iconEl('check', { size: 14 })]),
        h('div', {}, [
          h('strong', { text: '本机服务、数据目录与工作区状态全部正常' }),
          h('p', { class: 'c-settings-muted', text: '未检测到连接中断、权限受限或项目文件缺失告警。' }),
        ]),
      ]));
    };

    const refreshShareSessions = async () => {
      if (typeof window.stonemarkDesktop?.listShareSessions !== 'function') {
        sharesList.replaceChildren(h('div', { class: 'c-share-empty', text: '当前没有有效的只读分享链接' }));
        return;
      }
      try {
        const res = await window.stonemarkDesktop.listShareSessions(null);
        if (disposed) return;
        const rawList = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : (Array.isArray(res?.sessions) ? res.sessions : []));
        const now = Date.now();
        const activeSessions = rawList.filter((item) => {
          if (!item || item.revoked || item.revokedAt || item.status === 'revoked' || item.status === 'expired') return false;
          if (item.expiresAt && new Date(item.expiresAt).getTime() <= now) return false;
          return true;
        });
        if (!activeSessions.length) {
          sharesList.replaceChildren(h('div', { class: 'c-share-empty', text: '当前没有有效的只读分享链接' }));
          return;
        }
        sharesList.replaceChildren(...activeSessions.map((item) => {
          const displayName = formatProjectDisplayName(item.projectName || item.title || '只读评审分享');
          const created = formatShareDate(item.createdAt);
          const expires = formatShareDate(item.expiresAt);
          const metaParts = [];
          if (created) metaParts.push(`创建于 ${created}`);
          if (expires) metaParts.push(`有效期至 ${expires}`);
          if (!metaParts.length) metaParts.push('本机只读生效中');

          const openBtn = button(iconEl('external', { size: 14 }), {
            class: 'c-icon-tool',
            'aria-label': '在新窗口打开只读分享',
            dataset: {
              settingsOpenShare: item.token || '',
              tooltip: '在新窗口打开只读分享',
              tooltipPos: 'top',
            },
            onClick: async () => {
              if (!item.token) return;
              if (typeof window.stonemarkDesktop?.openShareWindow === 'function') {
                await window.stonemarkDesktop.openShareWindow(item.token).catch(() => navigate(`/share/viewer?token=${encodeURIComponent(item.token)}`));
              } else {
                navigate(`/share/viewer?token=${encodeURIComponent(item.token)}`);
              }
            },
          });
          const revokeBtn = button('撤销', {
            size: 'sm',
            class: 'c-danger-subtle',
            dataset: { settingsRevokeShare: item.token || '' },
            onClick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              try {
                await window.stonemarkDesktop?.revokeShareSession?.(item.token);
                toast('已撤销该只读分享链接');
                await refreshShareSessions();
              } catch {
                if (btn.isConnected) btn.disabled = false;
                toast('撤销失败，请重试。', { tone: 'error' });
              }
            },
          });
          return h('div', { class: 'c-share-manage-row', dataset: { shareToken: item.token || '' } }, [
            h('div', { class: 'c-share-manage-info' }, [
              h('div', { class: 'c-share-manage-title' }, [
                h('strong', { text: displayName }),
                h('span', { class: 'c-diag-pill c-diag-pill-ok c-diag-pill-xs', text: '生效中' }),
              ]),
              h('small', { class: 'c-settings-muted', text: metaParts.join(' · ') }),
            ]),
            h('div', { class: 'c-share-manage-actions' }, [openBtn, revokeBtn]),
          ]);
        }));
      } catch {
        if (!disposed) sharesList.replaceChildren(h('div', { class: 'c-share-empty', text: '当前没有有效的只读分享链接' }));
      }
    };

    const refreshDiagnosticsAll = async () => {
      const id = workspaceId();
      refreshBtn.disabled = true;
      const warnings = [];
      try {
        const result = await window.stonemarkDesktop?.getServiceStatus?.();
        if (!disposed) {
          const ready = Boolean(result?.ready);
          serviceBadge.textContent = ready ? '运行正常' : '未就绪';
          serviceBadge.className = `c-diag-pill ${ready ? 'c-diag-pill-ok' : 'c-diag-pill-err'}`;
          serviceVersionEl.textContent = result?.version ? `v${String(result.version).replace(/^v/i, '')}` : 'v0.1.1';
          serviceLatencyEl.textContent = Number.isFinite(Number(result?.latencyMs)) ? `${Math.max(0, Math.round(Number(result.latencyMs)))} ms` : '正常';
          servicePlatformEl.textContent = formatPlatformLabel(result?.platform || window.stonemarkDesktop?.platform) || '本地桌面';
          if (!ready) warnings.push('本地后台服务当前未就绪，可尝试点击下方「重启本地后台服务」。');
        }
      } catch {
        if (!disposed) {
          serviceBadge.textContent = '连接失败';
          serviceBadge.className = 'c-diag-pill c-diag-pill-err';
          serviceLatencyEl.textContent = '—';
          warnings.push('无法读取本地后台服务状态，请检查服务是否已启动。');
        }
      }

      if (id) {
        try {
          const diag = await window.stonemarkDesktop?.getWorkspaceDiagnostics?.();
          if (isCurrent(id) && diag) {
            storageTotalEl.textContent = formatBytes(diag.totalBytes);
            storageDbEl.textContent = formatBytes(diag.databaseBytes);
            const tempBytes = (Number(diag.walBytes) || 0) + (Number(diag.stagingBytes) || 0);
            storageCacheEl.textContent = formatBytes(tempBytes);
            storageFreeEl.textContent = Number.isFinite(Number(diag.availableBytes)) ? formatBytes(diag.availableBytes) : '充足';
            for (const item of diag.diagnostics || []) {
              const rawMsg = typeof item === 'string' ? item : (item?.message || '发现一项待处理的健康提示');
              warnings.push(humanizeTechnicalText(rawMsg));
            }
          }
        } catch {
          if (isCurrent(id)) {
            storageTotalEl.textContent = '读取失败';
            warnings.push('项目存储信息读取失败，请刷新重试。');
          }
        }
      } else if (!disposed) {
        storageTotalEl.textContent = '未打开项目';
        storageDbEl.textContent = '打开项目后显示';
        storageCacheEl.textContent = '—';
        storageFreeEl.textContent = '—';
      }

      if (!disposed) {
        if (!warnings.length) {
          renderHealthOk();
        } else {
          checksBody.replaceChildren(...warnings.map((msg) => h('div', { class: 'c-settings-diagnostic' }, [
            h('span', { class: 'c-status-dot c-dot-warn', 'aria-hidden': 'true' }),
            h('span', { text: msg }),
          ])));
        }
      }

      await refreshShareSessions();
      if (!disposed) refreshBtn.disabled = false;
    };

    return { fragment, refreshDiagnosticsAll };
  }

  function renderTab(tab) {
    activeTab = tab;
    clearTabListeners();
    dirtyRegistry.clear();
    syncDirtyBar();
    tabs.querySelectorAll('button[data-tab]').forEach((item) => {
      const selected = item.dataset.tab === tab;
      item.setAttribute('aria-selected', String(selected));
    });
    panel.replaceChildren();
    if (tab === 'general') {
      const general = buildGeneral();
      panel.append(general.fragment);
      general.restoreAppSnapshot();
      general.syncPrimary?.();
      try {
        const parsed = new URL(location.hash.slice(1) || '/settings', 'https://stonemark.local');
        if (parsed.searchParams.get('focus') === 'update') {
          requestAnimationFrame(() => {
            general.aboutCard?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
          });
        }
      } catch { /* ignore */ }
    } else if (tab === 'ai') {
      panel.append(renderAI());
    } else if (tab === 'shortcuts') {
      panel.append(renderShortcuts());
    } else if (tab === 'diagnostics') {
      const diagnostic = renderDiagnostics();
      panel.append(diagnostic.fragment);
      void diagnostic.refreshDiagnosticsAll();
    }
  }

  async function loadWorkspace() {
    try {
      const loadedPrefs = await window.stonemarkDesktop?.getAppPreferences?.();
      if (loadedPrefs && !disposed) {
        appPrefs = {
          defaultViewport: loadedPrefs.defaultViewport || { mode: 'responsive', zoom: 'fit' },
          defaultAIHost: loadedPrefs.defaultAIHost || selectedAIHost,
          startupPage: loadedPrefs.startupPage === 'projects' ? 'projects' : 'home',
          defaultExportDir: loadedPrefs.defaultExportDir || null,
        };
        if (appPrefs.defaultAIHost && AI_HOST_OPTIONS.some(([id]) => id === appPrefs.defaultAIHost)) {
          selectedAIHost = appPrefs.defaultAIHost;
          try { safeStorage()?.setItem('stonemark.defaultAIHost', selectedAIHost); } catch { /* ignore */ }
        }
        saveStartupPageCache(appPrefs.startupPage);
      }
    } catch { /* 保留默认应用偏好 */ }
    loadedWorkspace = workspaceId();
  }

  const header = h('header', { class: 'c-page-head c-settings-head' }, [
    h('h1', { text: t('settings.title', '设置') }),
  ]);
  page.append(header);

  const layout = h('div', { class: 'c-settings-layout' });
  const tabDefs = [
    ['general', t('settings.general', '常规'), 'settings'],
    ['ai', t('settings.ai', 'Agent 接入'), 'sparkles'],
    ['shortcuts', t('settings.shortcuts', '快捷键'), 'keyboard'],
    ['diagnostics', t('settings.diagnostics', '诊断与数据'), 'activity'],
  ];
  for (const [tab, label, iconName] of tabDefs) {
    tabs.append(button([tabIconEl(iconName), h('span', { text: label })], {
      class: 'c-settings-tab',
      'data-tab': tab,
      role: 'tab',
      'aria-selected': String(tab === activeTab),
      onClick: () => renderTab(tab),
    }));
  }
  layout.append(tabs, panel);
  page.append(layout, live, dirtyBar);

  const onGlobalThemeChanged = (event) => {
    const nextPref = event?.detail?.preference;
    if (['system', 'light', 'dark'].includes(nextPref)) {
      themeSyncedFromEvent = true;
      if (nextPref !== theme) {
        theme = nextPref;
      }
      activeSyncThemePressed?.();
    }
  };
  window.addEventListener('stonemark:theme-changed', onGlobalThemeChanged);
  listeners.push(() => window.removeEventListener('stonemark:theme-changed', onGlobalThemeChanged));

  const preference = () => { if (theme === 'system') applyTheme(theme, host); };
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', preference);
  if (media?.addListener) media.addListener(preference);
  listeners.push(() => media?.removeEventListener?.('change', preference), () => media?.removeListener?.(preference));

  await loadLocale();
  if (disposed) return;
  const themeRequest = window.stonemarkDesktop?.getThemePreference?.();
  const persistedTheme = themeRequest ? await themeRequest.catch(() => null) : null;
  const livePref = window.stonemarkTheme?.getPreference?.();
  if (['system', 'light', 'dark'].includes(livePref)) {
    theme = livePref;
  } else if (!themeSyncedFromEvent && ['system', 'light', 'dark'].includes(persistedTheme)) {
    theme = persistedTheme;
    saveTheme(theme);
    applyTheme(theme, host);
  }
  await loadWorkspace();
  if (disposed) return;
  renderTab(activeTab);

  window.stonemarkSettings = {
    open: () => renderTab('general'),
    close: () => {},
    isOpen: () => false,
    reload: () => loadWorkspace().then(() => { if (!disposed) renderTab(activeTab); }),
  };

  const unsubLocaleRefresh = onLocaleChange(() => {
    if (disposed) return;
    const hasDirty = [...dirtyRegistry.values()].some((entry) => {
      try { return Boolean(entry.isDirty()); } catch { return false; }
    });
    if (!hasDirty) {
      renderTab(activeTab);
    }
  });
  listeners.push(unsubLocaleRefresh);

  routeCtx.cleanup?.(() => {
    disposed = true;
    syncDirtyHostClass(false);
    clearTabListeners();
    listeners.forEach((dispose) => dispose?.());
    if (window.stonemarkSettings?.isOpen?.() === false) delete window.stonemarkSettings;
  });
}
