import { getLocale, isEnglish } from './i18n.js';

const scenarioField = 'scenarioId';

const samplePageNames = {
  orders: '订单列表',
  order: '订单列表',
  detail: '订单详情',
  'order-detail': '订单详情',
  review: '审核记录',
  'review-record': '审核记录',
  archived: '归档订单',
  archive: '归档订单',
  operations: '运营看板',
  operation: '运营看板',
  dashboard: '运营看板',
};

const sampleModuleNames = {
  orders: '订单',
  order: '订单',
  operations: '运营',
  operation: '运营',
};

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

export function moduleLabel(value) {
  if (value && typeof value === 'object' && typeof value.name === 'string' && value.name.trim()) return value.name.trim();
  const raw = typeof value === 'string' ? value : value?.directory || value?.id || '';
  const stem = raw.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/\.[^.]+$/, '') || '';
  if (!stem || stem === '.') return '默认模块';
  return sampleModuleNames[stem.toLowerCase()] || cleanIdentifier(stem);
}

export function pageLabel(value, catalog) {
  const pages = pageCatalog(catalog);
  const raw = typeof value === 'string' ? value : value?.name || value?.path || value?.pagePath || value?.pageId || '';
  const found = pages.find((page) => {
    const id = page?.pageId || page?.id;
    return page === value || id === raw || page?.path === raw || page?.pagePath === raw || page?.name === raw;
  });
  if (found?.name && String(found.name).trim()) return String(found.name).trim();
  if (value && typeof value === 'object' && typeof value.name === 'string' && value.name.trim()) return value.name.trim();
  const filePath = String(found?.path || raw).split(/[?#]/, 1)[0];
  const fileName = filePath.split(/[\\/]/).filter(Boolean).at(-1) || '';
  const stem = fileName.replace(/\.[^.]+$/, '');
  if (!stem) return '当前页面';
  if (/unregistered|candidate|未登记/i.test(stem)) return '待登记页面';
  if (samplePageNames[stem.toLowerCase()]) return samplePageNames[stem.toLowerCase()];
  return cleanIdentifier(stem) || fileName;
}

export function candidateFileLabel(candidate) {
  const raw = typeof candidate === 'string' ? candidate : candidate?.path || candidate?.name || '';
  const clean = String(raw).split(/[?#]/, 1)[0].replace(/^[.][\\/]/, '');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  const safeParts = parts.map((part) => /unregistered/i.test(part) ? '待登记文件.html' : part);
  return safeParts.slice(-2).join('/') || '待登记文件';
}

export function scenarioLabel(value, catalog) {
  const id = scenarioValue(value);
  if (!id) return '默认场景';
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
  let m = s.match(/^[Rr][-_.\s]?(\d+)$/);
  if (m) return Number(m[1]);
  m = s.match(/^(?:rev|revision|ver|version|v)[-_.\s]?(\d+)$/i);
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
