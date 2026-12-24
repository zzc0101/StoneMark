import { getLocale, isEnglish } from './i18n.js';

const scenarioField = 'scenarioId';

const samplePageNames = {
  orders: { zh: '订单列表', en: 'Order List' },
  order: { zh: '订单列表', en: 'Order List' },
  detail: { zh: '订单详情', en: 'Order Detail' },
  'order-detail': { zh: '订单详情', en: 'Order Detail' },
  review: { zh: '审核记录', en: 'Review History' },
  'review-record': { zh: '审核记录', en: 'Review History' },
  archived: { zh: '归档订单', en: 'Archived Orders' },
  archive: { zh: '归档订单', en: 'Archived Orders' },
  operations: { zh: '运营看板', en: 'Ops Dashboard' },
  operation: { zh: '运营看板', en: 'Ops Dashboard' },
  dashboard: { zh: '运营看板', en: 'Ops Dashboard' },
};

const samplePageNameZhToEn = Object.freeze({
  '订单列表': 'Order List',
  '订单详情': 'Order Detail',
  '审核记录': 'Review History',
  '归档订单': 'Archived Orders',
  '运营看板': 'Ops Dashboard',
});

const sampleModuleNames = {
  orders: { zh: '订单', en: 'Orders' },
  order: { zh: '订单', en: 'Orders' },
  operations: { zh: '运营', en: 'Operations' },
  operation: { zh: '运营', en: 'Operations' },
};

const sampleModuleNameZhToEn = Object.freeze({
  '订单': 'Orders',
  '运营': 'Operations',
});

function pickSampleLabel(entry, locale) {
  if (!entry) return '';
  return isEnglish(locale) ? entry.en : entry.zh;
}

export function scenarioKey() { return scenarioField; }

export function scenarioValue(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value || null;
  return value.scenarioId ?? value.id ?? null;
}

export function withScenario(target, value) {
  return { ...(target || {}), scenarioId: scenarioValue(value) };
}

function asList(value, key) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.[key])) return value[key];
  return [];
}

export function pageCatalog(value) {
  return asList(value, 'pages');
}

export function scenarioCatalog(value) {
  return asList(value, 'scenarios');
}

export function moduleLabel(value, locale = getLocale()) {
  const en = isEnglish(locale);
  if (value && typeof value === 'object' && typeof value.name === 'string' && value.name.trim()) {
    const trimmed = value.name.trim();
    return en ? (sampleModuleNameZhToEn[trimmed] || trimmed) : trimmed;
  }
  const raw = typeof value === 'string' ? value : value?.directory || value?.id || '';
  const trimmedRaw = String(raw).trim();
  if (en && sampleModuleNameZhToEn[trimmedRaw]) return sampleModuleNameZhToEn[trimmedRaw];
  const stem = raw.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/\.[^.]+$/, '') || '';
  if (!stem || stem === '.') return en ? 'Default Module' : '默认模块';
  const sample = sampleModuleNames[stem.toLowerCase()];
  if (sample) return pickSampleLabel(sample, locale);
  return cleanIdentifier(stem);
}

export function pageLabel(value, catalog, locale = getLocale()) {
  const en = isEnglish(locale);
  const pages = pageCatalog(catalog);
  const raw = typeof value === 'string' ? value : value?.name || value?.path || value?.pagePath || value?.pageId || '';
  const found = pages.find((page) => {
    const id = page?.pageId || page?.id;
    return page === value || id === raw || page?.path === raw || page?.pagePath === raw || page?.name === raw;
  });
  if (found?.name && String(found.name).trim()) {
    const trimmed = String(found.name).trim();
    return en ? (samplePageNameZhToEn[trimmed] || trimmed) : trimmed;
  }
  if (value && typeof value === 'object' && typeof value.name === 'string' && value.name.trim()) {
    const trimmed = value.name.trim();
    return en ? (samplePageNameZhToEn[trimmed] || trimmed) : trimmed;
  }
  const trimmedRaw = String(raw).trim();
  if (en && samplePageNameZhToEn[trimmedRaw]) return samplePageNameZhToEn[trimmedRaw];
  const filePath = String(found?.path || raw).split(/[?#]/, 1)[0];
  const fileName = filePath.split(/[\\/]/).filter(Boolean).at(-1) || '';
  const stem = fileName.replace(/\.[^.]+$/, '');
  if (!stem) return en ? 'Current Page' : '当前页面';
  if (/unregistered|candidate|未登记/i.test(stem)) return en ? 'Unregistered Page' : '待登记页面';
  const sample = samplePageNames[stem.toLowerCase()];
  if (sample) return pickSampleLabel(sample, locale);
  return cleanIdentifier(stem) || fileName;
}

export function candidateFileLabel(candidate) {
  const raw = typeof candidate === 'string' ? candidate : candidate?.path || candidate?.name || '';
  const clean = String(raw).split(/[?#]/, 1)[0].replace(/^[.][\\/]/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  const safeParts = parts.map((part) => /unregistered/i.test(part) ? '待登记文件.html' : part);
  return safeParts.slice(-2).join('/') || '待登记文件';
}

export function scenarioLabel(value, catalog, locale = getLocale()) {
  const id = scenarioValue(value);
  if (!id) return isEnglish(locale) ? 'Default Scenario' : '默认场景';
  const found = scenarioCatalog(catalog).find((item) => (item?.scenarioId || item?.id) === id);
  return found?.name || id;
}

function cleanIdentifier(value) {
  return String(value).replace(/[-_]+/g, ' ').trim();
}

function formatClockHHMM(timestamp) {
  if (timestamp == null || timestamp === '') return '';
  if (typeof timestamp === 'string') {
    const trimmed = timestamp.trim();
    if (/^\d{1,2}:\d{2}$/.test(trimmed)) {
      const [h, m] = trimmed.split(':');
      return `${String(Number(h)).padStart(2, '0')}:${m}`;
    }
  }
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function extractRevisionNumber(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let m = s.match(/^[Rr][-_.\s]?0*(\d+)$/);
  if (m) return Number(m[1]);
  m = s.match(/^(?:rev|revision|ver|version|v)[-_.\s]?0*(\d+)$/i);
  if (m) return Number(m[1]);
  m = s.match(/^第\s*(\d+)\s*版$/);
  if (m) return Number(m[1]);
  if (/^\d+$/.test(s)) return Number(s);
  return null;
}

/**
 * 将修订版本号格式化为面向用户的自然语言标签。
 * @param {string|{revisionId?: string, id?: string}|null|undefined} revisionId
 * @param {{ isBaseline?: boolean, isLatest?: boolean, timestamp?: string|number|Date|null, short?: boolean, locale?: string }} [opts]
 * @returns {string}
 */
export function formatRevisionLabel(revisionId, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const locale = options.locale || getLocale();
  const en = isEnglish(locale);
  const raw = typeof revisionId === 'string'
    ? revisionId.trim()
    : String(revisionId?.revisionId ?? revisionId?.id ?? '').trim();

  if (!raw) {
    return en ? 'Current' : '当前版本';
  }

  const num = extractRevisionNumber(raw);
  let base;
  if (num !== null && Number.isFinite(num)) {
    base = en ? `v${num}` : `第 ${num} 版`;
  } else if (/^[0-9a-f]{12,}$/i.test(raw)) {
    const shortHash = raw.slice(0, 8);
    base = en ? `v-${shortHash}` : `版本 ${shortHash}`;
  } else if (/^rev[-_]([a-z0-9]{4,})$/i.test(raw)) {
    const token = raw.replace(/^rev[-_]/i, '').slice(0, 8);
    base = en ? `Version ${token}` : `版本 ${token}`;
  } else {
    base = cleanIdentifier(raw) || raw;
  }

  const isBaseline = Boolean(options.isBaseline);
  const isLatest = Boolean(options.isLatest);
  const short = Boolean(options.short);
  const timeText = !short ? formatClockHHMM(options.timestamp) : '';

  let label = base;
  if (isBaseline) {
    label = en
      ? (short ? `${label} (Base)` : `${label} (Baseline)`)
      : (short ? `${label}·基线` : `${label}（基线）`);
  }
  if (isLatest) {
    label = en
      ? `${label} · Latest`
      : (short ? `${label}·最新` : `${label} · 最新`);
  }
  if (timeText) {
    label = `${label} · ${timeText}`;
  }
  return label;
}

const DEMO_PROJECT_PATTERNS = [
  /^订单(?:验收|评审|演示|管理)(?:样例|示例)(?:\s*[-_ ]?\s*[Rr]\d+)?$/u,
  /^orders[-_\s]?r\d+$/i,
  /^orders[-_\s]?demo$/i,
  /^order\s+(?:review|acceptance|management)\s+(?:sample|demo)(?:\s+[Rr]\d+)?$/i,
];

/**
 * 将内置演示项目的工程命名转换为友好展示名，普通项目名原样返回。
 * @param {string|{name?: string, title?: string}|null|undefined} name
 * @param {string} [locale]
 * @returns {string}
 */
export function formatProjectDisplayName(name, locale = getLocale()) {
  const raw = typeof name === 'string'
    ? name.trim()
    : String(name?.name ?? name?.title ?? '').trim();
  if (!raw) return '';
  if (DEMO_PROJECT_PATTERNS.some((pattern) => pattern.test(raw))) {
    return isEnglish(locale) ? 'Order Management Demo' : '订单管理示例';
  }
  return raw;
}

const PLATFORM_LABELS = Object.freeze({
  darwin: 'macOS',
  macos: 'macOS',
  mac: 'macOS',
  osx: 'macOS',
  win32: 'Windows',
  win64: 'Windows',
  windows: 'Windows',
  win: 'Windows',
  linux: 'Linux',
});

/**
 * 将运行平台标识（如 darwin / win32 / linux）格式化为用户可读名称。
 * @param {string|null|undefined} platform
 * @returns {string}
 */
export function formatPlatformLabel(platform) {
  const raw = String(platform || '').trim();
  if (!raw) return '';
  return PLATFORM_LABELS[raw.toLowerCase()] || raw;
}

/**
 * 将包含内部技术术语（如 WAL / SQLite / Staging / Origin / R08）的提示文本转为通俗自然语言。
 * @param {string|null|undefined} text
 * @param {string} [locale]
 * @returns {string}
 */
export function humanizeTechnicalText(text, locale = getLocale()) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const en = isEnglish(locale);
  if (en) {
    return raw
      .replace(/\bR0*(\d{1,3})\b/g, (_m, n) => `Version ${Number(n)}`)
      .replace(/\bSQLite\b/gi, 'local review store')
      .replace(/\bWAL\b/g, 'runtime cache')
      .replace(/\bStaging\b/gi, 'temporary files')
      .replace(/\bPID\b/g, 'process');
  }
  return raw
    .replace(/\bR0*(\d{1,3})\b/g, (_m, n) => `第 ${Number(n)} 版`)
    .replace(/\bSQLite\b/gi, '本地记录库')
    .replace(/\bWAL\b/g, '运行缓存')
    .replace(/\bStaging\b/gi, '暂存文件')
    .replace(/\bOrigins?\b/gi, '外部访问域名')
    .replace(/HTTP\(S\)\s*来源/gi, '外部访问域名')
    .replace(/允许的网络来源/gu, '外部访问域名白名单')
    .replace(/\bPID\s*[:：]?\s*\d+/gi, '后台服务进程')
    .replace(/\bPID\b/g, '后台进程');
}
