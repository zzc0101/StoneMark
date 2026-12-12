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
