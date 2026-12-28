import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { brandMarkSvg, closeAllDropdowns, computeFloatingPosition, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatPlatformLabel, formatProjectDisplayName, formatRevisionLabel } from '../ui/labels.js';
import { getLocale, isEnglish, onLocaleChange, t } from '../ui/i18n.js';

export const HOME_VIEW_STORAGE_KEY = 'stonemark-home-view';
export const HOME_RANGE_STORAGE_KEY = 'stonemark-home-range';
export const HOME_CUSTOM_RANGE_STORAGE_KEY = 'stonemark-home-custom-range';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VALID_VIEWS = new Set(['dashboard', 'insights', 'overview']);
const VALID_PRESET_RANGES = new Set([7, 14, 30]);
const MAX_CUSTOM_RANGE_DAYS = 365;
const LOCAL_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HISTOGRAM_BUCKETS = ['<10m', '10-30m', '30-60m', '1-3h', '>3h'];
const PRIORITY_KEYS = ['high', 'medium', 'low'];
const STATUS_COLORS = {
  passed: 'var(--low)',
  review: 'var(--home-blue)',
  ai: 'var(--clay)',
  draft: 'var(--mid)',
};

let gradientSeed = 0;

function parseLocalYmd(value) {
  if (typeof value !== 'string') return null;
  const match = LOCAL_YMD_RE.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return date;
}

function diffLocalYmdDays(startDate, endDate) {
  const start = parseLocalYmd(startDate);
  const end = parseLocalYmd(endDate);
  if (!start || !end) return null;
  const sUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const eUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((eUtc - sUtc) / 86400000) + 1;
}

export function validateHomeCustomRange(startDate, endDate, locale = getLocale()) {
  const en = isEnglish(locale);
  const s = typeof startDate === 'string' ? startDate.trim() : '';
  const e = typeof endDate === 'string' ? endDate.trim() : '';
  if (!parseLocalYmd(s) || !parseLocalYmd(e)) {
    return {
      valid: false,
      days: 0,
      error: en ? 'Please select valid start and end dates.' : '请选择有效的开始日期和结束日期',
    };
  }
  if (s > e) {
    return {
      valid: false,
      days: 0,
      error: en ? 'Start date cannot be later than end date.' : '开始日期不能晚于结束日期',
    };
  }
  const days = diffLocalYmdDays(s, e);
  if (days === null || days < 1) {
    return {
      valid: false,
      days: 0,
      error: en ? 'Please select valid start and end dates.' : '请选择有效的开始日期和结束日期',
    };
  }
  if (days > MAX_CUSTOM_RANGE_DAYS) {
    return {
      valid: false,
      days,
      error: en ? `Date range cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days.` : `自定义日期跨度不能超过 ${MAX_CUSTOM_RANGE_DAYS} 天`,
    };
  }
  return { valid: true, days, startDate: s, endDate: e, error: '' };
}

export function readHomeViewPreference(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(HOME_VIEW_STORAGE_KEY);
    if (raw && VALID_VIEWS.has(raw)) return 'dashboard';
  } catch { /* ignore storage errors */ }
  return 'dashboard';
}

export function writeHomeViewPreference(_view, storage = globalThis.localStorage) {
  const next = 'dashboard';
  try {
    storage?.setItem?.(HOME_VIEW_STORAGE_KEY, next);
  } catch { /* ignore storage errors */ }
  return next;
}

export function readHomeRangePreference(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(HOME_RANGE_STORAGE_KEY);
    if (raw === 'custom') return 'custom';
    const numeric = Number(raw);
    if (VALID_PRESET_RANGES.has(numeric)) return numeric;
  } catch { /* ignore storage errors */ }
  return 14;
}

export function writeHomeRangePreference(range, storage = globalThis.localStorage) {
  const next = range === 'custom'
    ? 'custom'
    : (VALID_PRESET_RANGES.has(Number(range)) ? Number(range) : 14);
  try {
    storage?.setItem?.(HOME_RANGE_STORAGE_KEY, String(next));
  } catch { /* ignore storage errors */ }
  return next;
}

export function readHomeCustomRangePreference(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(HOME_CUSTOM_RANGE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const check = validateHomeCustomRange(parsed.startDate, parsed.endDate);
    if (!check.valid) return null;
    return { startDate: check.startDate, endDate: check.endDate };
  } catch { /* ignore storage errors */ }
  return null;
}

export function writeHomeCustomRangePreference(customRange, storage = globalThis.localStorage) {
  if (!customRange || typeof customRange !== 'object') return null;
  const check = validateHomeCustomRange(customRange.startDate, customRange.endDate);
  if (!check.valid) return null;
  const normalized = { startDate: check.startDate, endDate: check.endDate };
  try {
    storage?.setItem?.(HOME_CUSTOM_RANGE_STORAGE_KEY, JSON.stringify(normalized));
  } catch { /* ignore storage errors */ }
  return normalized;
}

function toNonNegInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function toNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function formatLocalYmd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildEmptyDays(count, factory, anchorDate = null) {
  const anchor = anchorDate instanceof Date && !Number.isNaN(anchorDate.getTime())
    ? new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate(), 12, 0, 0, 0)
    : (() => {
      const d = new Date();
      d.setHours(12, 0, 0, 0);
      return d;
    })();
  const list = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - offset);
    list.push(factory(formatLocalYmd(d)));
  }
  return list;
}

function buildDateRangePoints(startDate, endDate, factory) {
  const start = parseLocalYmd(startDate);
  const days = diffLocalYmdDays(startDate, endDate);
  if (!start || days === null || days < 1) return [];
  const list = [];
  for (let offset = 0; offset < days; offset += 1) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
    list.push(factory(formatLocalYmd(d)));
  }
  return list;
}

function defaultCustomRangeDates(now = new Date()) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 13);
  return { startDate: formatLocalYmd(start), endDate: formatLocalYmd(end) };
}

function normalizePriorities(rawPriorities) {
  const map = new Map();
  if (Array.isArray(rawPriorities)) {
    for (const item of rawPriorities) {
      if (!item || typeof item !== 'object') continue;
      const key = item.key === 'mid' ? 'medium' : String(item.key || '');
      if (PRIORITY_KEYS.includes(key)) {
        map.set(key, { key, total: toNonNegInt(item.total), open: toNonNegInt(item.open) });
      }
    }
  } else if (rawPriorities && typeof rawPriorities === 'object') {
    for (const key of PRIORITY_KEYS) {
      const entry = rawPriorities[key] || (key === 'medium' ? rawPriorities.mid : null);
      if (entry && typeof entry === 'object') {
        map.set(key, { key, total: toNonNegInt(entry.total), open: toNonNegInt(entry.open) });
      }
    }
  }
  return PRIORITY_KEYS.map((key) => map.get(key) || { key, total: 0, open: 0 });
}

function normalizeProjects(rawProjects, fallbackProjects = []) {
  const source = Array.isArray(rawProjects) && rawProjects.length
    ? rawProjects
    : (Array.isArray(fallbackProjects) ? fallbackProjects : []);
  return source
    .filter((item) => item && typeof item === 'object' && item.workspaceId)
    .map((item) => {
      const draft = toNonNegInt(item.draft);
      const ai = toNonNegInt(item.ai);
      const review = toNonNegInt(item.review);
      const passed = toNonNegInt(item.passed);
      const sum = draft + ai + review + passed;
      return {
        workspaceId: String(item.workspaceId),
        name: String(item.name || item.projectName || '未命名项目'),
        directory: String(item.directory || ''),
        lastOpenedAt: item.lastOpenedAt ? String(item.lastOpenedAt) : null,
        updatedAt: item.updatedAt ? String(item.updatedAt) : null,
        baselineRevisionId: item.baselineRevisionId ? String(item.baselineRevisionId) : null,
        latestRevisionId: item.latestRevisionId ? String(item.latestRevisionId) : null,
        draft,
        ai,
        review,
        passed,
        total: Math.max(sum, toNonNegInt(item.total)),
        highOpen: toNonNegInt(item.highOpen),
        flowsPass: toNonNegInt(item.flowsPass),
        flowsTotal: toNonNegInt(item.flowsTotal),
      };
    });
}

export function normalizeGlobalOverview(raw, fallbackProjects = []) {
  const hasRaw = raw && typeof raw === 'object';
  const projects = normalizeProjects(hasRaw ? raw.projects : null, fallbackProjects);
  const rawSummary = hasRaw && raw.summary && typeof raw.summary === 'object' ? raw.summary : {};

  const draftOrReturned = toNonNegInt(rawSummary.draftOrReturned);
  const aiProcessing = toNonNegInt(rawSummary.aiProcessing);
  const readyForReview = toNonNegInt(rawSummary.readyForReview);
  const passed = toNonNegInt(rawSummary.passed);
  const issuesSum = draftOrReturned + aiProcessing + readyForReview + passed;

  const sevenDaysAgo = Date.now() - 7 * 86400000;
  const fallbackActive7d = projects.filter((p) => {
    const ts = Date.parse(p.lastOpenedAt || p.updatedAt || '');
    return Number.isFinite(ts) && ts >= sevenDaysAgo;
  }).length;

  const summary = {
    projectsTotal: hasRaw && rawSummary.projectsTotal != null ? toNonNegInt(rawSummary.projectsTotal) : projects.length,
    projectsActive7d: hasRaw && rawSummary.projectsActive7d != null ? toNonNegInt(rawSummary.projectsActive7d) : fallbackActive7d,
    issuesTotal: Math.max(issuesSum, toNonNegInt(rawSummary.issuesTotal)),
    draftOrReturned,
    aiProcessing,
    readyForReview,
    passed,
    avgCloseMinutes: toNullableNumber(rawSummary.avgCloseMinutes),
    medianCloseMinutes: toNullableNumber(rawSummary.medianCloseMinutes),
    firstPassRate: rawSummary.firstPassRate == null ? null : Math.min(100, toNonNegInt(rawSummary.firstPassRate)),
    flowsTotal: toNonNegInt(rawSummary.flowsTotal),
    flowsPass: toNonNegInt(rawSummary.flowsPass),
    flowsFail: toNonNegInt(rawSummary.flowsFail),
    flowsUnrun: toNonNegInt(rawSummary.flowsUnrun),
  };

  const trend14d = Array.isArray(hasRaw ? raw.trend14d : null) && raw.trend14d.length
    ? raw.trend14d.map((item) => ({
      date: String(item?.date || ''),
      created: toNonNegInt(item?.created),
      passed: toNonNegInt(item?.passed),
    }))
    : buildEmptyDays(14, (date) => ({ date, created: 0, passed: 0 }));

  const rawRange = hasRaw && raw.range && typeof raw.range === 'object' ? raw.range : null;
  const range = rawRange
    && ['7d', '14d', '30d', 'custom'].includes(String(rawRange.mode || ''))
    && typeof rawRange.startDate === 'string'
    && typeof rawRange.endDate === 'string'
    ? {
      mode: String(rawRange.mode),
      days: toNonNegInt(rawRange.days),
      startDate: String(rawRange.startDate),
      endDate: String(rawRange.endDate),
    }
    : null;

  const trend = Array.isArray(hasRaw ? raw.trend : null) && raw.trend.length
    ? raw.trend.map((item) => ({
      date: String(item?.date || ''),
      created: toNonNegInt(item?.created),
      passed: toNonNegInt(item?.passed),
    }))
    : null;

  const heatmap28d = Array.isArray(hasRaw ? raw.heatmap28d : null) && raw.heatmap28d.length
    ? raw.heatmap28d.map((item) => ({
      date: String(item?.date || ''),
      count: toNonNegInt(item?.count),
    }))
    : buildEmptyDays(28, (date) => ({ date, count: 0 }));

  const histMap = new Map();
  if (Array.isArray(hasRaw ? raw.closeHistogram : null)) {
    for (const item of raw.closeHistogram) {
      if (item && HISTOGRAM_BUCKETS.includes(item.bucket)) {
        histMap.set(item.bucket, toNonNegInt(item.count));
      }
    }
  }
  const closeHistogram = HISTOGRAM_BUCKETS.map((bucket) => ({
    bucket,
    count: histMap.get(bucket) || 0,
  }));

  const reviewQueue = Array.isArray(hasRaw ? raw.reviewQueue : null)
    ? raw.reviewQueue
      .filter((item) => item && typeof item === 'object' && item.reviewId && item.workspaceId)
      .map((item) => ({
        workspaceId: String(item.workspaceId),
        projectName: String(item.projectName || '未命名项目'),
        reviewId: String(item.reviewId),
        batchId: item.batchId ? String(item.batchId) : null,
        title: String(item.title || '待验收问题'),
        priority: PRIORITY_KEYS.includes(item.priority) ? item.priority : 'medium',
        updatedAt: String(item.updatedAt || ''),
      }))
    : [];

  return {
    generatedAt: hasRaw && raw.generatedAt ? String(raw.generatedAt) : new Date().toISOString(),
    summary,
    priorities: normalizePriorities(hasRaw ? raw.priorities : null),
    projects,
    trend14d,
    range,
    trend,
    heatmap28d,
    closeHistogram,
    reviewQueue,
  };
}

export function resolveTrendSeries(overview, currentRange, customRange = null) {
  const trend14d = Array.isArray(overview?.trend14d) ? overview.trend14d : [];
  const serverTrend = Array.isArray(overview?.trend) && overview.trend.length ? overview.trend : null;
  const serverRange = overview?.range || null;

  if (currentRange === 'custom' && customRange?.startDate && customRange?.endDate) {
    if (
      serverTrend
      && serverRange?.mode === 'custom'
      && serverRange.startDate === customRange.startDate
      && serverRange.endDate === customRange.endDate
    ) {
      return serverTrend;
    }
    const existing = new Map();
    for (const pt of trend14d) {
      if (pt?.date) existing.set(pt.date, pt);
    }
    if (serverTrend) {
      for (const pt of serverTrend) {
        if (pt?.date) existing.set(pt.date, pt);
      }
    }
    return buildDateRangePoints(customRange.startDate, customRange.endDate, (date) => {
      const hit = existing.get(date);
      return hit
        ? { date, created: toNonNegInt(hit.created), passed: toNonNegInt(hit.passed) }
        : { date, created: 0, passed: 0 };
    });
  }

  const presetDays = VALID_PRESET_RANGES.has(Number(currentRange)) ? Number(currentRange) : 14;
  if (serverTrend && serverRange?.mode === `${presetDays}d` && serverTrend.length === presetDays) {
    return serverTrend;
  }
  if (presetDays <= trend14d.length) {
    return trend14d.slice(-presetDays);
  }
  const existing = new Map();
  for (const pt of trend14d) {
    if (pt?.date) existing.set(pt.date, pt);
  }
  if (serverTrend) {
    for (const pt of serverTrend) {
      if (pt?.date) existing.set(pt.date, pt);
    }
  }
  const lastDateStr = trend14d[trend14d.length - 1]?.date || '';
  const anchor = parseLocalYmd(lastDateStr);
  return buildEmptyDays(presetDays, (date) => {
    const hit = existing.get(date);
    return hit
      ? { date, created: toNonNegInt(hit.created), passed: toNonNegInt(hit.passed) }
      : { date, created: 0, passed: 0 };
  }, anchor);
}

export function computeActiveStreak(heatmap28d = []) {
  if (!Array.isArray(heatmap28d) || !heatmap28d.length) return 0;
  let index = heatmap28d.length - 1;
  if (toNonNegInt(heatmap28d[index]?.count) === 0 && index > 0 && toNonNegInt(heatmap28d[index - 1]?.count) > 0) {
    index -= 1;
  }
  let streak = 0;
  for (let i = index; i >= 0; i -= 1) {
    if (toNonNegInt(heatmap28d[i]?.count) > 0) streak += 1;
    else break;
  }
  return streak;
}

export function formatRelativeTime(iso, locale = getLocale()) {
  const en = isEnglish(locale);
  if (!iso) return en ? 'Not opened yet' : '尚未打开';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return en ? 'Recently' : '最近';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 1) return en ? 'Just now' : '刚刚';
  if (diffMin < 60) return en ? `${diffMin}m ago` : `${diffMin} 分钟前`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return en ? `${diffHour}h ago` : `${diffHour} 小时前`;
  const diffDay = Math.round(diffHour / 24);
  if (diffDay === 1) return en ? 'Yesterday' : '昨天';
  if (diffDay < 14) return en ? `${diffDay}d ago` : `${diffDay} 天前`;
  return new Date(ts).toLocaleDateString(en ? 'en-US' : 'zh-CN', { month: 'numeric', day: 'numeric' });
}

function formatDurationMinutes(minutes, locale = getLocale()) {
  const en = isEnglish(locale);
  if (minutes == null) return '—';
  if (minutes < 1) return en ? '< 1 min' : '< 1 分钟';
  if (minutes < 60) return en ? `${minutes} min` : `${minutes} 分钟`;
  const hours = (minutes / 60).toFixed(1).replace(/\.0$/, '');
  return en ? `${hours} h` : `${hours} 小时`;
}

function shortDateLabel(ymd) {
  if (!ymd || typeof ymd !== 'string') return '';
  const parts = ymd.split('-');
  if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
  return ymd;
}

function formatCustomRangeLabel(customRange, compact = false) {
  if (!customRange?.startDate || !customRange?.endDate) return '';
  const sParts = customRange.startDate.split('-');
  const eParts = customRange.endDate.split('-');
  const crossYear = sParts.length === 3 && eParts.length === 3 && sParts[0] !== eParts[0];
  if (crossYear) {
    const s = compact ? `${sParts[0].slice(2)}/${sParts[1]}/${sParts[2]}` : `${sParts[0]}/${sParts[1]}/${sParts[2]}`;
    const e = compact ? `${eParts[0].slice(2)}/${eParts[1]}/${eParts[2]}` : `${eParts[0]}/${eParts[1]}/${eParts[2]}`;
    return compact ? `${s}–${e}` : `${s} – ${e}`;
  }
  const s = shortDateLabel(customRange.startDate);
  const e = shortDateLabel(customRange.endDate);
  return compact ? `${s}–${e}` : `${s} – ${e}`;
}

function formatTrendChartTitle(currentRange, customRange, locale) {
  const en = isEnglish(locale);
  if (currentRange === 'custom' && customRange?.startDate && customRange?.endDate) {
    const span = formatCustomRangeLabel(customRange, false);
    return en ? `${span} Throughput Trend` : `${span} 吞吐趋势`;
  }
  const days = VALID_PRESET_RANGES.has(Number(currentRange)) ? Number(currentRange) : 14;
  return en
    ? `Global Review Throughput (Last ${days}d)`
    : `全项目评审吞吐趋势（近 ${days} 天）`;
}

function shortDayLabel(ymd) {
  if (!ymd || typeof ymd !== 'string') return '';
  const parts = ymd.split('-');
  if (parts.length === 3) return parts[2];
  return ymd;
}

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') {
      node.textContent = String(v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (!child) continue;
    node.append(child);
  }
  return node;
}

/** 原版 StoneMark 叠石品牌图形（与左上角 Logo 100% 一致） */
function renderAtelierStoneSketch() {
  return brandMarkSvg({ className: 'c-stone-sketch-svg c-brand-mark-hero', ariaLabel: 'StoneMark' });
}

function niceUpperBound(maxVal) {
  if (!Number.isFinite(maxVal) || maxVal <= 4) return 4;
  if (maxVal <= 10) return Math.ceil(maxVal / 2) * 2;
  const magnitude = 10 ** Math.floor(Math.log10(maxVal));
  const normalized = maxVal / magnitude;
  const step = normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return Math.ceil(maxVal / (step * magnitude / 2)) * (step * magnitude / 2);
}

function createTooltipController(container) {
  const tip = h('div', { class: 'c-home-tooltip', role: 'tooltip', 'aria-hidden': 'true' });
  container.append(tip);

  const show = (lines, x, y) => {
    const filtered = (Array.isArray(lines) ? lines : [lines]).filter(Boolean);
    if (!filtered.length) return;
    tip.replaceChildren(
      h('strong', { text: filtered[0] }),
      ...filtered.slice(1).map((line) => h('span', { text: line })),
    );
    tip.classList.add('c-show');
    tip.setAttribute('aria-hidden', 'false');
    move(x, y);
  };

  const move = (x, y) => {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const pad = 12;
    const left = Math.max(8, Math.min(vw - 248, (x || 0) + pad));
    const top = Math.max(8, Math.min(vh - 86, (y || 0) + pad));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  };

  const hide = () => {
    tip.classList.remove('c-show');
    tip.setAttribute('aria-hidden', 'true');
  };

  const bind = (el, lines) => {
    if (!el || !lines) return el;
    el.addEventListener('mouseenter', (event) => show(lines, event.clientX, event.clientY));
    el.addEventListener('mousemove', (event) => move(event.clientX, event.clientY));
    el.addEventListener('mouseleave', hide);
    el.addEventListener('blur', hide);
    return el;
  };

  return {
    node: tip,
    bind,
    hide,
    destroy() {
      tip.remove();
    },
  };
}

function renderDonutChart(summary, locale, tooltip, size = 148) {
  const total = summary.issuesTotal;
  const en = isEnglish(locale);
  const parts = [
    { key: 'passed', label: en ? 'Verified & Passed' : '已通过验收', val: summary.passed, color: STATUS_COLORS.passed },
    { key: 'review', label: en ? 'Awaiting Review' : '待人工验收', val: summary.readyForReview, color: STATUS_COLORS.review },
    { key: 'ai', label: en ? 'AI Processing' : 'AI 修复处理中', val: summary.aiProcessing, color: STATUS_COLORS.ai },
    { key: 'draft', label: en ? 'Draft / Returned' : '待提交 / 退回', val: summary.draftOrReturned, color: STATUS_COLORS.draft },
  ];
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.37;
  const stroke = size * 0.135;
  const circ = 2 * Math.PI * r;
  const passRate = total > 0 ? Math.round((summary.passed / total) * 100) : 0;

  const svg = svgEl('svg', {
    class: 'c-home-donut-svg',
    width: size,
    height: size,
    viewBox: `0 0 ${size} ${size}`,
    role: 'img',
    'aria-label': en ? `Close rate ${passRate}%` : `整体闭环率 ${passRate}%`,
  });

  const baseRing = svgEl('circle', {
    class: total === 0 ? 'c-home-chart-interactive' : null,
    cx,
    cy,
    r,
    fill: 'none',
    stroke: 'var(--line)',
    'stroke-width': stroke,
    opacity: total > 0 ? '0.5' : '0.72',
  });
  svg.append(baseRing);

  if (total === 0) {
    tooltip.bind(baseRing, [
      en ? 'Issue Status Distribution' : '全项目问题状态分布',
      en ? 'No data (0 issues)' : '暂无数据（0 条问题）',
    ]);
  } else {
    const activeParts = parts.filter((p) => p.val > 0);
    let offset = 0;
    for (const part of activeParts) {
      const len = (part.val / total) * circ;
      const gap = activeParts.length > 1 ? 5 : 0;
      const dashLen = activeParts.length > 1 ? Math.max(2, len - gap) : circ;
      const seg = svgEl('circle', {
        class: 'c-home-chart-interactive',
        cx,
        cy,
        r,
        fill: 'none',
        stroke: part.color,
        'stroke-width': stroke,
        'stroke-dasharray': `${dashLen.toFixed(2)} ${circ.toFixed(2)}`,
        'stroke-dashoffset': (-offset).toFixed(2),
        'stroke-linecap': 'round',
        transform: `rotate(-90 ${cx} ${cy})`,
        'data-segment': part.key,
      });
      const pct = Math.round((part.val / total) * 100);
      tooltip.bind(seg, [
        part.label,
        en ? `${part.val} issues (${pct}%)` : `${part.val} 条（占 ${pct}%）`,
      ]);
      svg.append(seg);
      offset += len;
    }
  }

  svg.append(
    svgEl('text', {
      x: cx,
      y: cy - 3,
      'text-anchor': 'middle',
      fill: 'var(--ink)',
      'font-size': size >= 140 ? '21' : '18',
      'font-weight': '600',
      'letter-spacing': '-0.025em',
      text: `${passRate}%`,
    }),
    svgEl('text', {
      x: cx,
      y: cy + 15,
      'text-anchor': 'middle',
      fill: 'var(--muted)',
      'font-size': '11',
      text: en ? 'Close Rate' : '闭环率',
    }),
  );

  return svg;
}

function buildSmoothCurvePath(points, minY, maxY) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].cx.toFixed(1)} ${points[0].cy.toFixed(1)}`;
  const clampY = (y) => Math.max(minY, Math.min(maxY, y));
  let d = `M ${points[0].cx.toFixed(1)} ${points[0].cy.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.cx + (p2.cx - p0.cx) / 6;
    const cp1y = clampY(p1.cy + (p2.cy - p0.cy) / 6);
    const cp2x = p2.cx - (p3.cx - p1.cx) / 6;
    const cp2y = clampY(p2.cy - (p3.cy - p1.cy) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.cx.toFixed(1)} ${p2.cy.toFixed(1)}`;
  }
  return d;
}

function isInsideNode(target, container) {
  if (!target || !container) return false;
  if (typeof container.contains === 'function') {
    try {
      return container.contains(target);
    } catch { /* fallback to parentElement walk */ }
  }
  let cur = target;
  while (cur) {
    if (cur === container) return true;
    cur = cur.parentElement || cur.parentNode || null;
  }
  return false;
}

function shouldShowTrendXLabel(index, count) {
  if (count <= 7) return true;
  if (count <= 14) return index % 2 === 0 || index === count - 1;
  const labelStep = Math.max(2, Math.ceil((count - 1) / 6));
  if (index === 0 || index === count - 1) return true;
  return index % labelStep === 0 && (count - 1 - index) >= Math.ceil(labelStep * 0.6);
}

function renderTrendChart(trendSeries, currentRange, customRange, locale, tooltip, height = 176, seriesOpts = {}) {
  const en = isEnglish(locale);
  const showCreated = seriesOpts.showCreated !== false;
  const showPassed = seriesOpts.showPassed !== false;
  const series = Array.isArray(trendSeries) ? trendSeries : [];
  const count = series.length;
  const w = 600;
  const hgt = height;
  const padL = 32;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = hgt - padT - padB;

  const maxRaw = series.reduce((acc, item) => Math.max(acc, item.created || 0, item.passed || 0), 0);
  const maxVal = niceUpperBound(maxRaw);
  const step = count ? plotW / count : plotW;
  const barW = count <= 14
    ? Math.min(22, Math.max(6, step * 0.42))
    : count <= 35
      ? Math.min(12, Math.max(3.5, step * 0.56))
      : Math.min(8, Math.max(1.8, step * 0.64));
  const barRadius = count <= 14 ? '4' : count <= 35 ? '2.5' : '1.2';
  const dotRadius = count <= 14 ? '3.2' : count <= 35 ? '2.3' : '2';
  const gradId = `c-home-area-grad-${++gradientSeed}`;
  const ariaLabel = formatTrendChartTitle(currentRange, customRange, locale);

  const svg = svgEl('svg', {
    class: 'c-home-svg-fluid c-home-trend-svg',
    viewBox: `0 0 ${w} ${hgt}`,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'img',
    'data-range': String(currentRange),
    'data-range-days': String(count),
    'aria-label': ariaLabel,
  });

  const defs = svgEl('defs', {}, [
    svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' }, [
      svgEl('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.20' }),
      svgEl('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.01' }),
    ]),
  ]);
  svg.append(defs);

  const ticks = [0, Math.round(maxVal / 2), maxVal];
  for (const val of ticks) {
    const y = padT + plotH - (val / maxVal) * plotH;
    svg.append(
      svgEl('line', {
        x1: padL,
        y1: y.toFixed(1),
        x2: w - padR,
        y2: y.toFixed(1),
        stroke: 'var(--line)',
        'stroke-dasharray': val === 0 ? null : '2 4',
        'stroke-opacity': val === 0 ? '1' : '0.8',
      }),
      svgEl('text', {
        x: padL - 6,
        y: (y + 3.5).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--muted)',
        'font-size': '11',
        text: String(val),
      }),
    );
  }

  const points = [];
  series.forEach((item, index) => {
    const cx = padL + step * index + step / 2;
    const created = toNonNegInt(item.created);
    const passed = toNonNegInt(item.passed);
    const bh = (created / maxVal) * plotH;
    const barY = padT + plotH - bh;
    const dateShort = shortDateLabel(item.date);
    const tipLines = [
      item.date || dateShort,
      en ? `Created: ${created}` : `新增问题：${created} 条`,
      en ? `Passed: ${passed}` : `验收通过：${passed} 条`,
    ];

    const bar = svgEl('rect', {
      class: 'c-home-chart-interactive',
      x: (cx - barW / 2).toFixed(1),
      y: barY.toFixed(1),
      width: barW.toFixed(1),
      height: Math.max(created > 0 ? 2 : 0, bh).toFixed(1),
      rx: barRadius,
      fill: 'var(--mid)',
      opacity: showCreated ? '0.46' : '0',
      'pointer-events': showCreated ? 'auto' : 'none',
      'data-bar-date': item.date,
    });
    tooltip.bind(bar, tipLines);
    svg.append(bar);

    if (shouldShowTrendXLabel(index, count)) {
      const labelText = (count <= 7 || count > 14) ? dateShort : shortDayLabel(item.date);
      svg.append(svgEl('text', {
        x: cx.toFixed(1),
        y: String(hgt - 6),
        'text-anchor': index === 0 && count > 14 ? 'start' : index === count - 1 && count > 14 ? 'end' : 'middle',
        fill: 'var(--muted)',
        'font-size': count > 14 ? '10' : '11',
        'data-x-label': item.date,
        text: labelText,
      }));
    }

    const cy = padT + plotH - (passed / maxVal) * plotH;
    points.push({ cx, cy, item, passed, tipLines });
  });

  if (points.length && showPassed) {
    const lineD = buildSmoothCurvePath(points, padT, padT + plotH);
    const baseLine = (padT + plotH).toFixed(1);
    const areaD = `${lineD} L ${points[points.length - 1].cx.toFixed(1)} ${baseLine} L ${points[0].cx.toFixed(1)} ${baseLine} Z`;
    svg.append(
      svgEl('path', { d: areaD, fill: `url(#${gradId})` }),
      svgEl('path', {
        d: lineD,
        fill: 'none',
        stroke: 'var(--accent)',
        'stroke-width': count > 35 ? '1.8' : '2.2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
    const showAllDots = count <= 35;
    for (const pt of points) {
      if (!showAllDots && pt.passed <= 0) continue;
      const dot = svgEl('circle', {
        class: 'c-home-chart-interactive',
        cx: pt.cx.toFixed(1),
        cy: pt.cy.toFixed(1),
        r: dotRadius,
        fill: 'var(--card)',
        stroke: 'var(--accent)',
        'stroke-width': count > 14 ? '1.6' : '2',
      });
      tooltip.bind(dot, pt.tipLines);
      svg.append(dot);
    }
  }

  return svg;
}

function renderHistogramChart(closeHistogram, locale, tooltip) {
  const en = isEnglish(locale);
  const items = Array.isArray(closeHistogram) && closeHistogram.length
    ? closeHistogram
    : HISTOGRAM_BUCKETS.map((bucket) => ({ bucket, count: 0 }));
  const totalClosed = items.reduce((sum, item) => sum + toNonNegInt(item.count), 0);

  const maxCount = items.reduce((acc, item) => Math.max(acc, toNonNegInt(item.count)), 1);
  const w = 360;
  const hgt = 138;
  const padL = 10;
  const padR = 10;
  const padT = 20;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = hgt - padT - padB;
  const step = plotW / items.length;
  const bw = Math.min(42, step * 0.52);

  const svg = svgEl('svg', {
    class: 'c-home-svg-fluid c-home-hist-svg',
    viewBox: `0 0 ${w} ${hgt}`,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'img',
    'aria-label': en ? 'Close time histogram' : '闭环耗时分布直方图',
  });

  svg.append(svgEl('line', {
    x1: String(padL),
    y1: (padT + plotH).toFixed(1),
    x2: String(w - padR),
    y2: (padT + plotH).toFixed(1),
    stroke: 'var(--line)',
  }));

  items.forEach((item, index) => {
    const count = toNonNegInt(item.count);
    const cx = padL + step * index + step / 2;
    const bh = count > 0 ? Math.max(4, (count / maxCount) * plotH) : 4;
    const y = padT + plotH - bh;
    const isPeak = count > 0 && count === maxCount;
    const rect = svgEl('rect', {
      class: 'c-home-chart-interactive',
      x: (cx - bw / 2).toFixed(1),
      y: y.toFixed(1),
      width: bw.toFixed(1),
      height: bh.toFixed(1),
      rx: count > 0 ? '5' : '2',
      fill: count > 0 ? (isPeak ? 'var(--clay)' : 'var(--home-sage-mid)') : 'var(--line-2)',
      opacity: count > 0 ? (isPeak ? '0.94' : '0.72') : '0.72',
      'data-bucket': item.bucket,
    });
    const share = totalClosed > 0 ? Math.round((count / totalClosed) * 100) : 0;
    tooltip.bind(rect, [
      en ? `Close time ${item.bucket}` : `闭环耗时 ${item.bucket}`,
      en ? `${count} passed (${share}%)` : `共 ${count} 条已通过（占 ${share}%）`,
    ]);
    svg.append(
      rect,
      svgEl('text', {
        x: cx.toFixed(1),
        y: (y - 5).toFixed(1),
        'text-anchor': 'middle',
        fill: count > 0 ? 'var(--ink-2)' : 'var(--muted)',
        'font-size': '11',
        'font-weight': '600',
        text: String(count),
      }),
      svgEl('text', {
        x: cx.toFixed(1),
        y: String(hgt - 6),
        'text-anchor': 'middle',
        fill: 'var(--muted)',
        'font-size': '11',
        text: item.bucket,
      }),
    );
  });

  return svg;
}

function renderStackedBar(project, maxTotal, locale, tooltip) {
  const en = isEnglish(locale);
  const total = project.draft + project.ai + project.review + project.passed;
  const safeMax = Math.max(1, maxTotal);
  const widthPct = total > 0 ? Math.max(14, Math.round((total / safeMax) * 100)) : 100;
  const segs = [
    { key: 'passed', val: project.passed, color: STATUS_COLORS.passed },
    { key: 'review', val: project.review, color: STATUS_COLORS.review },
    { key: 'ai', val: project.ai, color: STATUS_COLORS.ai },
    { key: 'draft', val: project.draft, color: STATUS_COLORS.draft },
  ].filter((s) => s.val > 0);

  const track = h('div', {
    class: total > 0 ? 'c-home-stack-track' : 'c-home-stack-track c-home-stack-track-empty',
    style: { width: `${widthPct}%` },
  }, segs.map((s) => h('div', {
    class: 'c-home-stack-seg',
    style: { width: `${((s.val / total) * 100).toFixed(1)}%`, background: s.color },
  })));

  tooltip.bind(track, [
    formatProjectDisplayName(project.name, locale),
    en
      ? `Passed ${project.passed} · Review ${project.review} · AI ${project.ai} · Draft ${project.draft}`
      : `已通过 ${project.passed} · 待验收 ${project.review} · AI中 ${project.ai} · 待处理 ${project.draft}`,
  ]);

  return h('div', { class: 'c-home-stack-shell' }, [track]);
}

function renderHeatmapGrid(heatmap28d, locale, tooltip) {
  const en = isEnglish(locale);
  const weekdays = en ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['一', '二', '三', '四', '五', '六', '日'];
  const maxVal = heatmap28d.reduce((acc, item) => Math.max(acc, toNonNegInt(item.count)), 0);
  const levelOf = (count) => {
    if (count <= 0) return 0;
    if (maxVal <= 4) return Math.min(4, count);
    const ratio = count / maxVal;
    if (ratio <= 0.25) return 1;
    if (ratio <= 0.5) return 2;
    if (ratio <= 0.75) return 3;
    return 4;
  };

  let leadBlank = 0;
  if (heatmap28d[0]?.date) {
    const parsed = new Date(`${heatmap28d[0].date}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      leadBlank = (parsed.getDay() + 6) % 7;
    }
  }

  const grid = h('div', { class: 'c-home-heat-grid', dataset: { chart: 'heatmap-cells' } }, [
    ...weekdays.map((day) => h('div', { class: 'c-home-heat-head', text: day })),
    ...Array.from({ length: leadBlank }, () => h('div', { class: 'c-home-heat-spacer', 'aria-hidden': 'true' })),
  ]);

  for (const cell of heatmap28d) {
    const count = toNonNegInt(cell.count);
    const level = levelOf(count);
    const node = h('div', {
      class: `c-home-heat-cell c-heat-lv-${level}`,
      dataset: { heatDate: cell.date, heatCount: String(count), heatLevel: String(level) },
      text: count > 0 ? String(count) : '',
    });
    tooltip.bind(node, [
      cell.date || (en ? 'Activity' : '评审活动'),
      en ? `${count} review/verification events` : `共 ${count} 次评审/验收活动`,
    ]);
    grid.append(node);
  }

  const legend = h('div', { class: 'c-home-heat-legend' }, [
    h('span', { text: en ? 'Less' : '低活跃' }),
    h('div', { class: 'c-home-heat-swatches' }, [0, 1, 2, 3, 4].map((lv) => h('i', { class: `c-heat-lv-${lv}` }))),
    h('span', { text: en ? 'More' : '高活跃' }),
  ]);

  return h('div', { class: 'c-home-heat-wrap' }, [grid, legend]);
}

function getGreeting(locale = getLocale()) {
  const hour = new Date().getHours();
  if (isEnglish(locale)) {
    return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  }
  return hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
}

function priorityMeta(key, locale = getLocale()) {
  const en = isEnglish(locale);
  if (key === 'high') {
    return { label: en ? 'High Priority' : '高优先级', short: en ? 'High' : '高', tone: 'high' };
  }
  if (key === 'low') {
    return { label: en ? 'Low Priority' : '低优先级', short: en ? 'Low' : '低', tone: 'low' };
  }
  return { label: en ? 'Medium Priority' : '中优先级', short: en ? 'Med' : '中', tone: 'medium' };
}

function sortRecentProjects(projects) {
  return [...projects].sort((a, b) => {
    const ta = Date.parse(a.lastOpenedAt || a.updatedAt || '') || 0;
    const tb = Date.parse(b.lastOpenedAt || b.updatedAt || '') || 0;
    return tb - ta;
  });
}

function renderServiceBadge(service, locale) {
  const en = isEnglish(locale);
  const ready = Boolean(service?.ready);
  const loading = service === null;
  const statusText = loading
    ? (en ? 'Checking' : '检查中')
    : ready
      ? (en ? 'Local Service Ready' : '本机服务正常')
      : (en ? 'Local Service Not Ready' : '本机服务未就绪');
  const dotClass = loading ? 'c-dot-warn' : ready ? 'c-dot-ok' : 'c-dot-err';
  const formattedPlatform = ready && service?.platform ? formatPlatformLabel(service.platform) : '';
  const platformText = formattedPlatform ? ` · ${formattedPlatform}` : '';

  return h('div', { class: 'c-home-service-bar', dataset: { serviceReady: String(ready) } }, [
    h('div', { class: 'c-home-service-meta' }, [
      h('i', { class: `c-home-dot ${dotClass}`, 'aria-hidden': 'true' }),
      h('span', { text: `${statusText}${platformText}` }),
    ]),
    h('button', {
      class: 'c-btn c-ghost c-sm',
      type: 'button',
      onclick: () => navigate('/settings?tab=diagnostics'),
    }, [h('span', { text: en ? 'Diagnostics' : '查看诊断' }), iconEl('arrow-right')]),
  ]);
}

export async function mountHome(root, _params = {}, ctx = {}) {
  let currentView = readHomeViewPreference();
  let customRange = readHomeCustomRangePreference();
  let currentRange = readHomeRangePreference();
  if (currentRange === 'custom' && !customRange) {
    currentRange = 14;
  }
  let trendShowCreated = true;
  let trendShowPassed = true;
  let projectSortMode = 'open';
  let popoverOpen = false;
  let draftStartDate = '';
  let draftEndDate = '';
  let popoverError = '';
  let activeRangeAnchor = null;
  let overview = normalizeGlobalOverview(null, []);
  let serviceStatus = null;
  let loaded = false;
  let projectsError = '';
  let overviewError = '';
  let retryingService = false;
  let requestSeq = 0;
  let overviewSeq = 0;

  const page = h('div', { class: 'c-home-page', dataset: { homeView: currentView, homeRange: String(currentRange) } });
  const tooltip = createTooltipController(page);
  root.replaceChildren(page);

  const buildRangeRequestOptions = () => {
    if (currentRange === 'custom' && customRange?.startDate && customRange?.endDate) {
      return { startDate: customRange.startDate, endDate: customRange.endDate };
    }
    const days = VALID_PRESET_RANGES.has(Number(currentRange)) ? Number(currentRange) : 14;
    return { days };
  };

  const closePopover = () => {
    if (!popoverOpen) return;
    popoverOpen = false;
    popoverError = '';
    render();
  };

  const positionRangePopover = () => {
    if (!popoverOpen || !activeRangeAnchor) return;
    const pop = activeRangeAnchor.querySelector?.('.c-home-range-popover');
    const triggerBtn = activeRangeAnchor.querySelector?.('[data-home-range-btn="custom"]');
    if (!pop || !triggerBtn || typeof triggerBtn.getBoundingClientRect !== 'function') return;
    let triggerRect = null;
    try { triggerRect = triggerBtn.getBoundingClientRect(); } catch { return; }
    if (!triggerRect || (!Number(triggerRect.width) && !Number(triggerRect.height))) return;
    let popRect = null;
    try { popRect = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : null; } catch { popRect = null; }
    const vw = Number(window?.innerWidth) || Number(document?.documentElement?.clientWidth) || 1440;
    const vh = Number(window?.innerHeight) || Number(document?.documentElement?.clientHeight) || 900;
    const pos = computeFloatingPosition({
      triggerRect,
      menuWidth: popRect?.width > 0 ? popRect.width : 272,
      menuHeight: popRect?.height > 0 ? popRect.height : 156,
      viewportWidth: vw,
      viewportHeight: vh,
      preferredPlacement: 'bottom-end',
      minWidth: 268,
      gap: 6,
      margin: 8,
    });
    if (pop.style) {
      pop.style.position = 'fixed';
      pop.style.left = `${pos.left}px`;
      pop.style.top = `${pos.top}px`;
      pop.style.right = 'auto';
      pop.style.bottom = 'auto';
    }
    if (pop.dataset) pop.dataset.placement = pos.placement;
  };

  const openPopover = () => {
    closeAllDropdowns();
    const seed = customRange || defaultCustomRangeDates();
    draftStartDate = seed.startDate;
    draftEndDate = seed.endDate;
    popoverError = '';
    popoverOpen = true;
    render();
  };

  const selectPresetRange = (days) => {
    const wasPopoverOpen = popoverOpen;
    popoverOpen = false;
    popoverError = '';
    if (currentRange === days) {
      if (wasPopoverOpen) render();
      return;
    }
    currentRange = writeHomeRangePreference(days);
    render();
    void refreshOverviewForRange();
  };

  const openProjectAndGo = async (workspaceId, targetPath = '/workbench') => {
    if (!workspaceId) {
      navigate(targetPath);
      return;
    }
    const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    try {
      if (workspaceId !== activeWorkspaceId) {
        if (typeof window.stonemarkDesktop?.openRegistered !== 'function') {
          throw new Error('openRegistered unavailable');
        }
        const opened = await window.stonemarkDesktop.openRegistered(workspaceId);
        await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
      }
      navigate(targetPath);
    } catch {
      toast(
        t('项目暂时无法打开，请检查目录是否仍可访问后重试。', 'Unable to open project. Check that its folder is accessible and retry.'),
        { tone: 'error' },
      );
    }
  };

  const resumeLastReview = async (targetPath = '/workbench') => {
    const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    if (activeWorkspaceId) {
      navigate(targetPath);
      return;
    }
    const recent = sortRecentProjects(overview.projects)[0];
    if (recent?.workspaceId) {
      await openProjectAndGo(recent.workspaceId, targetPath);
      return;
    }
    navigate('/projects');
  };

  const openIssueItem = async (item, { compare = false } = {}) => {
    if (!item?.reviewId) {
      navigate('/board');
      return;
    }
    const query = item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : '';
    const path = compare
      ? `/issues/${encodeURIComponent(item.reviewId)}/compare${query}`
      : `/issues/${encodeURIComponent(item.reviewId)}${query}`;
    await openProjectAndGo(item.workspaceId, path);
  };

  const hasFatalServiceError = () => {
    const hasProjects = overview.summary.projectsTotal > 0 || overview.projects.length > 0;
    if (hasProjects) return false;
    return Boolean(projectsError || overviewError || (serviceStatus !== null && serviceStatus.ready === false));
  };

  const renderServiceErrorCard = (locale) => {
    const en = isEnglish(locale);
    const detailText = projectsError || overviewError || '';
    return h('div', { class: 'c-home-stack c-atelier-empty-stage', dataset: { homePanel: 'error' } }, [
      h('section', {
        class: 'c-card c-home-error-card',
        role: 'alert',
        dataset: { homeError: 'service-unavailable' },
      }, [
        h('div', { class: 'c-atelier-empty-art' }, [renderAtelierStoneSketch()]),
        h('h2', { text: en ? 'Workspace Service Unavailable' : '工作区服务连接异常' }),
        h('p', {
          class: 'c-muted',
          text: en
            ? 'Unable to load your local projects or review metrics from the workspace service. Reconnect to retry or open diagnostics.'
            : '未能从本机工作区服务读取项目列表与评审统计，请重新连接后重试，或查看服务诊断排查原因。',
        }),
        detailText ? h('div', { class: 'c-home-error-detail', text: detailText }) : null,
        h('div', { class: 'c-atelier-empty-actions' }, [
          h('button', {
            class: 'c-btn c-primary',
            type: 'button',
            disabled: retryingService,
            dataset: { homeRetryConnect: '' },
            onclick: () => void retryServiceAndReload(),
          }, [iconEl('refresh'), h('span', { text: retryingService ? (en ? 'Reconnecting…' : '正在重新连接…') : (en ? 'Reconnect & Reload' : '重新连接并加载') })]),
          h('button', {
            class: 'c-btn',
            type: 'button',
            dataset: { homeDiagnostics: '' },
            onclick: () => navigate('/settings?tab=diagnostics'),
          }, [iconEl('settings'), h('span', { text: en ? 'Service Diagnostics' : '查看服务诊断' })]),
        ]),
        h('div', { class: 'c-atelier-empty-foot' }, [renderServiceBadge(serviceStatus, locale)]),
      ]),
    ]);
  };

  const renderOverviewWarningBanner = (locale) => {
    const en = isEnglish(locale);
    return h('section', {
      class: 'c-card c-home-warn-banner',
      role: 'status',
      dataset: { homeOverviewWarning: '' },
    }, [
      h('div', { class: 'c-home-warn-banner-copy' }, [
        h('span', { class: 'c-home-warn-banner-dot', 'aria-hidden': 'true' }),
        h('span', {
          text: en
            ? 'Global metrics are temporarily unavailable; showing local projects first.'
            : '全局统计暂时不可用，已先加载本地项目列表。',
        }),
      ]),
      h('div', { class: 'c-home-warn-banner-actions' }, [
        h('button', {
          class: 'c-btn c-sm',
          type: 'button',
          dataset: { homeWarnRetry: '' },
          onclick: () => void loadData(),
        }, [iconEl('refresh'), h('span', { text: en ? 'Retry' : '重试统计' })]),
        h('button', {
          class: 'c-btn c-ghost c-sm',
          type: 'button',
          onclick: () => navigate('/settings?tab=diagnostics'),
        }, [h('span', { text: en ? 'Diagnostics' : '查看诊断' })]),
      ]),
    ]);
  };

  const renderControlsBar = (locale) => {
    const en = isEnglish(locale);
    const hasProjects = overview.summary.projectsTotal > 0 || overview.projects.length > 0;
    const recentFirst = sortRecentProjects(overview.projects)[0] || null;
    const activeSnapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const rawActiveName = activeSnapshot.index?.project?.name || recentFirst?.name || '';
    const activeProjectName = rawActiveName ? formatProjectDisplayName(rawActiveName, locale) : '';
    const fatalError = loaded && hasFatalServiceError();

    const customActive = currentRange === 'custom' && Boolean(customRange);
    const customBtnLabel = customActive
      ? formatCustomRangeLabel(customRange, true)
      : (en ? 'Custom' : '自定义');

    const rangeSwitch = h('div', {
      class: 'c-viewseg c-home-seg',
      role: 'group',
      'aria-label': en ? 'Time Range' : '统计周期',
      dataset: { homeRangeSwitch: '' },
    }, [
      h('button', {
        type: 'button',
        class: currentRange === 7 ? 'c-on' : '',
        'aria-pressed': String(currentRange === 7),
        dataset: { homeRangeBtn: '7' },
        text: en ? 'Last 7d' : '近 7 天',
        onclick: () => selectPresetRange(7),
      }),
      h('button', {
        type: 'button',
        class: currentRange === 14 ? 'c-on' : '',
        'aria-pressed': String(currentRange === 14),
        dataset: { homeRangeBtn: '14' },
        text: en ? 'Last 14d' : '近 14 天',
        onclick: () => selectPresetRange(14),
      }),
      h('button', {
        type: 'button',
        class: currentRange === 30 ? 'c-on' : '',
        'aria-pressed': String(currentRange === 30),
        dataset: { homeRangeBtn: '30' },
        text: en ? 'Last 30d' : '近 30 天',
        onclick: () => selectPresetRange(30),
      }),
      h('button', {
        type: 'button',
        class: customActive ? 'c-on' : '',
        'aria-pressed': String(customActive),
        'aria-expanded': String(popoverOpen),
        'aria-haspopup': 'dialog',
        'aria-label': en ? 'Custom Date Range' : '自定义日期范围',
        dataset: {
          homeRangeBtn: 'custom',
          tooltip: en ? 'Custom Date Range' : '自定义日期范围',
        },
        text: customBtnLabel,
        onclick: (event) => {
          event?.stopPropagation?.();
          if (popoverOpen) closePopover();
          else openPopover();
        },
      }),
    ]);

    let rangePopover = null;
    if (popoverOpen) {
      let errorEl = null;
      const clearPopoverErrorInline = () => {
        if (!popoverError) return;
        popoverError = '';
        if (errorEl) {
          errorEl.remove();
          errorEl = null;
        }
      };

      const startInput = h('input', {
        type: 'date',
        value: draftStartDate,
        'aria-label': en ? 'Start Date' : '开始日期',
        dataset: { homeRangeStart: '' },
        oninput: (event) => {
          draftStartDate = String(event?.target?.value ?? startInput.value ?? '');
          clearPopoverErrorInline();
        },
        onchange: (event) => {
          draftStartDate = String(event?.target?.value ?? startInput.value ?? '');
          clearPopoverErrorInline();
        },
        onkeydown: (event) => {
          if (event?.key === 'Enter') {
            event.preventDefault?.();
            applyCustomRange();
          }
        },
      });
      const endInput = h('input', {
        type: 'date',
        value: draftEndDate,
        'aria-label': en ? 'End Date' : '结束日期',
        dataset: { homeRangeEnd: '' },
        oninput: (event) => {
          draftEndDate = String(event?.target?.value ?? endInput.value ?? '');
          clearPopoverErrorInline();
        },
        onchange: (event) => {
          draftEndDate = String(event?.target?.value ?? endInput.value ?? '');
          clearPopoverErrorInline();
        },
        onkeydown: (event) => {
          if (event?.key === 'Enter') {
            event.preventDefault?.();
            applyCustomRange();
          }
        },
      });

      const applyCustomRange = () => {
        const nextStart = String(startInput.value ?? startInput.getAttribute?.('value') ?? draftStartDate ?? '').trim();
        const nextEnd = String(endInput.value ?? endInput.getAttribute?.('value') ?? draftEndDate ?? '').trim();
        draftStartDate = nextStart;
        draftEndDate = nextEnd;
        const result = validateHomeCustomRange(nextStart, nextEnd, locale);
        if (!result.valid) {
          popoverError = result.error;
          render();
          return;
        }
        customRange = writeHomeCustomRangePreference({ startDate: result.startDate, endDate: result.endDate });
        currentRange = writeHomeRangePreference('custom');
        popoverOpen = false;
        popoverError = '';
        render();
        void refreshOverviewForRange();
      };

      errorEl = popoverError
        ? h('div', {
          class: 'c-home-range-popover-err',
          role: 'alert',
          dataset: { homeRangeError: '' },
          text: popoverError,
        })
        : null;

      rangePopover = h('div', {
        class: 'c-home-range-popover c-popover-surface',
        role: 'dialog',
        'aria-label': en ? 'Custom Date Range' : '自定义日期范围',
        dataset: { homeRangePopover: '' },
        onclick: (event) => event?.stopPropagation?.(),
      }, [
        h('div', { class: 'c-home-range-popover-row' }, [
          h('label', { text: en ? 'Start Date' : '开始日期' }),
          startInput,
        ]),
        h('div', { class: 'c-home-range-popover-row' }, [
          h('label', { text: en ? 'End Date' : '结束日期' }),
          endInput,
        ]),
        errorEl,
        h('div', { class: 'c-home-range-popover-actions' }, [
          h('button', {
            type: 'button',
            class: 'c-btn c-ghost c-sm',
            dataset: { homeRangeCancel: '' },
            text: en ? 'Cancel' : '取消',
            onclick: () => closePopover(),
          }),
          h('button', {
            type: 'button',
            class: 'c-btn c-primary c-sm',
            dataset: { homeRangeApply: '' },
            text: en ? 'Apply' : '应用',
            onclick: () => applyCustomRange(),
          }),
        ]),
      ]);
    }

    const rangeAnchor = h('div', {
      class: 'c-home-range-anchor',
      style: { position: 'relative' },
    }, [rangeSwitch, rangePopover]);
    activeRangeAnchor = rangeAnchor;

    const greeting = getGreeting(locale);
    const titleText = greeting;

    const projectsCount = overview.summary.projectsTotal || overview.projects.length;
    const readyCount = overview.summary.readyForReview;
    const leadText = !loaded && !hasProjects
      ? (en ? 'Loading local projects and workspace status…' : '正在读取本地项目与工作区状态…')
      : fatalError
        ? (en ? 'Local workspace service did not respond normally.' : '本地工作区服务未能正常响应，请先重连或查看诊断。')
        : !hasProjects
          ? (en
            ? '0 projects · Link a local prototype in Projects to start tracking.'
            : '0 个项目 · 可在左侧「项目」页关联本地原型')
          : readyCount > 0
            ? (en
              ? `${projectsCount} project${projectsCount === 1 ? '' : 's'} · ${readyCount} awaiting verification`
              : `${projectsCount} 个项目 · ${readyCount} 项待你验收`)
            : (en
              ? `${projectsCount} project${projectsCount === 1 ? '' : 's'}${activeProjectName ? ` · Last opened: ${activeProjectName}` : ''}`
              : `${projectsCount} 个项目${activeProjectName ? ` · 最近打开：${activeProjectName}` : ''}`);

    if (fatalError || (!loaded && !hasProjects)) {
      activeRangeAnchor = null;
      return h('header', { class: 'c-page-head c-home-head c-home-head-minimal' }, [
        h('div', { class: 'c-home-head-main' }, [
          h('div', { class: 'c-home-head-copy' }, [
            h('h1', { text: titleText }),
            h('p', { class: 'c-lead', text: leadText }),
          ]),
        ]),
      ]);
    }

    const actionButtons = hasProjects
      ? h('div', { class: 'c-home-head-actions' }, [
        h('button', {
          class: 'c-btn c-primary',
          type: 'button',
          dataset: { homeResume: '' },
          onclick: () => void resumeLastReview(),
        }, [iconEl('play'), h('span', { text: en ? 'Continue Review' : '继续评审' })]),
      ])
      : null;

    return h('header', { class: 'c-page-head c-home-head' }, [
      h('div', { class: 'c-home-head-main' }, [
        h('div', { class: 'c-home-head-copy' }, [
          h('h1', { text: titleText }),
          h('p', { class: 'c-lead', text: leadText }),
        ]),
        h('div', { class: 'c-home-head-controls' }, [
          h('div', { class: 'c-home-switch-row' }, [rangeAnchor]),
          actionButtons,
        ]),
      ]),
    ]);
  };

  /** 首页默认视图：完整保留原全量数据统计看板 + 待验收快捷下钻队列 + 快捷项目入口 */
  const renderDashboardBody = (locale) => {
    const en = isEnglish(locale);
    const s = overview.summary;
    const hasProjects = s.projectsTotal > 0 || overview.projects.length > 0;
    const hasIssues = s.issuesTotal > 0;
    const passRate = hasIssues ? Math.round((s.passed / s.issuesTotal) * 100) : 0;
    const flowRate = s.flowsTotal > 0 ? Math.round((s.flowsPass / s.flowsTotal) * 100) : null;
    const highOpen = overview.priorities.find((p) => p.key === 'high')?.open ?? 0;
    const reviewProjectCount = overview.projects.filter((p) => p.review > 0).length;
    const streak = computeActiveStreak(overview.heatmap28d);
    const maxProjTotal = overview.projects.reduce((acc, p) => Math.max(acc, p.draft + p.ai + p.review + p.passed), 1);
    const trendSlice = resolveTrendSeries(overview, currentRange, customRange);
    const trendHasData = trendSlice.some((item) => toNonNegInt(item.created) > 0 || toNonNegInt(item.passed) > 0);
    const heatmapHasData = overview.heatmap28d.some((item) => toNonNegInt(item.count) > 0);

    // 4 张极简可点击 KPI 卡片（去第 3 行废话，hover 右上角浮现 ↗ 下钻）
    const kpiGrid = h('div', { class: 'c-home-kpi-grid', dataset: { homeKpis: '' } }, [
      h('button', {
        class: 'c-card c-home-kpi-card c-home-kpi-interactive',
        type: 'button',
        dataset: { homeKpi: 'projects' },
        onclick: () => navigate('/projects'),
      }, [
        h('div', { class: 'c-home-kpi-head' }, [
          h('div', { class: 'c-home-kpi-label', text: en ? 'Active Projects' : '全部项目 / 活跃' }),
          h('span', { class: 'c-home-kpi-arrow', 'aria-hidden': 'true', text: '↗' }),
        ]),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { text: String(s.projectsTotal) }),
          h('span', { class: 'c-kpi-sage', text: en ? `${s.projectsActive7d} active in 7d` : `${s.projectsActive7d} 个本周活跃` }),
        ]),
        hasIssues
          ? h('div', { class: 'c-home-kpi-note', text: en ? `${s.issuesTotal} review issues` : `累计 ${s.issuesTotal} 条问题` })
          : null,
      ]),
      h('button', {
        class: 'c-card c-home-kpi-card c-home-kpi-interactive',
        type: 'button',
        dataset: { homeKpi: 'open' },
        onclick: () => navigate('/board'),
      }, [
        h('div', { class: 'c-home-kpi-head' }, [
          h('div', { class: 'c-home-kpi-label', text: en ? 'Open / In AI' : '待处理 / AI 中' }),
          h('span', { class: 'c-home-kpi-arrow', 'aria-hidden': 'true', text: '↗' }),
        ]),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { text: String(s.draftOrReturned + s.aiProcessing) }),
          h('span', {
            class: 'c-kpi-amber',
            text: en
              ? `Draft ${s.draftOrReturned} · AI ${s.aiProcessing}`
              : `待提 ${s.draftOrReturned} · AI中 ${s.aiProcessing}`,
          }),
        ]),
        highOpen > 0
          ? h('div', { class: 'c-home-kpi-note c-kpi-high', text: en ? `${highOpen} high-priority` : `高优 ${highOpen} 条` })
          : null,
      ]),
      h('button', {
        class: 'c-card c-home-kpi-card c-home-kpi-interactive c-home-kpi-accent',
        type: 'button',
        dataset: { homeReviewKpi: '' },
        onclick: () => {
          const first = overview.reviewQueue[0];
          if (first) void openIssueItem(first);
          else navigate('/board');
        },
      }, [
        h('div', { class: 'c-home-kpi-head' }, [
          h('div', { class: 'c-home-kpi-label c-kpi-clay-deep', text: en ? 'Awaiting Verification' : '等你人工验收' }),
          h('span', { class: 'c-home-kpi-arrow c-kpi-clay-deep', 'aria-hidden': 'true', text: '↗' }),
        ]),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { class: 'c-kpi-clay', text: String(s.readyForReview) }),
          h('span', {
            class: 'c-muted',
            text: en
              ? `${reviewProjectCount} project${reviewProjectCount === 1 ? '' : 's'}`
              : `${reviewProjectCount} 个项目`,
          }),
        ]),
        s.readyForReview > 0
          ? h('div', { class: 'c-home-kpi-note c-kpi-clay-deep c-home-inline-cta' }, [
            h('span', { text: en ? 'Verify now' : '立即验收' }),
            iconEl('arrow-right'),
          ])
          : null,
      ]),
      h('button', {
        class: 'c-card c-home-kpi-card c-home-kpi-interactive',
        type: 'button',
        dataset: { homeKpi: 'rate' },
        onclick: () => navigate('/board'),
      }, [
        h('div', { class: 'c-home-kpi-head' }, [
          h('div', { class: 'c-home-kpi-label', text: en ? 'Close Rate / Avg. Time' : '闭环率 / 平均耗时' }),
          h('span', { class: 'c-home-kpi-arrow', 'aria-hidden': 'true', text: '↗' }),
        ]),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { text: `${passRate}%` }),
          h('span', {
            class: s.avgCloseMinutes == null ? 'c-muted' : 'c-kpi-sage',
            text: s.avgCloseMinutes == null
              ? (en ? 'No data' : '暂无数据')
              : (en ? `${formatDurationMinutes(s.avgCloseMinutes, locale)}/issue` : `${formatDurationMinutes(s.avgCloseMinutes, locale)}/条`),
          }),
        ]),
        s.passed > 0
          ? h('div', { class: 'c-home-kpi-note', text: en ? `${s.passed} passed` : `已通过 ${s.passed} 条` })
          : null,
      ]),
    ]);

    // 紧凑 Hero 健康总览（去大段说教文案，直接提供行动按钮）
    const heroHeadline = !hasIssues
      ? (!hasProjects
        ? (en ? '0% Close Rate · No Projects Yet' : '整体闭环率 0% · 尚未关联项目')
        : (en
          ? `0% Close Rate · ${s.projectsTotal} Project${s.projectsTotal === 1 ? '' : 's'}`
          : `整体闭环率 0% · ${s.projectsTotal} 个项目`))
      : en
        ? `${passRate}% Close Rate${s.firstPassRate != null ? ` · ${s.firstPassRate}% AI First-Pass` : ''}`
        : `整体闭环率 ${passRate}%${s.firstPassRate != null ? ` · AI 一次通过率 ${s.firstPassRate}%` : ''}`;

    const heroMetaText = hasIssues
      ? (en
        ? `${s.passed}/${s.issuesTotal} passed${s.avgCloseMinutes != null ? ` · Avg ${formatDurationMinutes(s.avgCloseMinutes, locale)}` : ''}${flowRate != null ? ` · Flows ${flowRate}%` : ''}`
        : `已闭环 ${s.passed}/${s.issuesTotal} 条${s.avgCloseMinutes != null ? ` · 均耗时 ${formatDurationMinutes(s.avgCloseMinutes, locale)}` : ''}${flowRate != null ? ` · 流程通过 ${flowRate}%` : ''}`)
      : '';

    const heroActions = hasProjects
      ? h('div', { class: 'c-home-hero-actions' }, [
        h('button', {
          class: 'c-btn c-sm',
          type: 'button',
          dataset: { homeHeroRecord: '' },
          onclick: () => void resumeLastReview('/workbench/record'),
        }, [iconEl('record'), h('span', { text: en ? 'Record Flow' : '录制流程' })]),
        s.readyForReview > 0
          ? h('button', {
            class: 'c-btn c-primary c-sm',
            type: 'button',
            dataset: { homeHeroVerify: '' },
            onclick: () => {
              const first = overview.reviewQueue[0];
              if (first) void openIssueItem(first, { compare: true });
              else navigate('/board');
            },
          }, [iconEl('compare'), h('span', { text: en ? 'Compare & Verify' : '对比验收' })])
          : h('button', {
            class: 'c-btn c-primary c-sm',
            type: 'button',
            dataset: { homeHeroAnnotate: '' },
            onclick: () => void resumeLastReview('/workbench/annotate'),
          }, [iconEl('annotate'), h('span', { text: en ? 'Start Annotating' : '开始标注' })]),
      ])
      : null;

    const heroStats = h('div', { class: 'c-home-hero-stats', dataset: { homeHeroStats: '' } }, [
      h('div', { class: 'c-home-hero-stat' }, [
        h('span', { class: 'c-home-hero-stat-label', text: en ? 'Total Issues' : '累计问题' }),
        h('strong', { class: 'c-home-hero-stat-val', text: String(s.issuesTotal) }),
      ]),
      h('div', { class: 'c-home-hero-stat' }, [
        h('span', { class: 'c-home-hero-stat-label', text: en ? 'Flows Passed' : '流程通过' }),
        h('strong', { class: 'c-home-hero-stat-val', text: `${s.flowsPass}/${s.flowsTotal}` }),
      ]),
      h('div', { class: 'c-home-hero-stat' }, [
        h('span', { class: 'c-home-hero-stat-label', text: en ? 'Active Streak' : '连续活跃' }),
        h('strong', { class: 'c-home-hero-stat-val', text: en ? `${streak}d` : `${streak} 天` }),
      ]),
    ]);

    const heroBanner = h('section', { class: 'c-card c-home-hero c-home-hero-compact', dataset: { homeInsightsHero: '' } }, [
      h('div', { class: 'c-home-hero-left' }, [
        renderDonutChart(s, locale, tooltip, 96),
        h('div', { class: 'c-home-hero-copy' }, [
          h('div', { class: 'c-home-hero-pills' }, [
            h('span', { class: 'c-chip c-sage', text: en ? `${s.projectsTotal} projects` : `${s.projectsTotal} 个项目` }),
            h('span', { class: 'c-chip c-clay', text: en ? `${s.readyForReview} to verify` : `${s.readyForReview} 条待验收` }),
          ]),
          h('h2', { text: heroHeadline }),
          heroMetaText ? h('p', { class: 'c-muted c-tabular-nums', text: heroMetaText }) : null,
        ]),
      ]),
      h('div', { class: 'c-home-hero-right' }, [
        heroStats,
        heroActions,
      ]),
    ]);

    // 图 1：状态分布环形图（单行标题 + ⓘ 悬停口径 + 可点图例）
    const statusLegendItems = [
      { key: 'passed', label: en ? 'Verified & Passed' : '已通过验收', val: s.passed, color: STATUS_COLORS.passed },
      { key: 'review', label: en ? 'Awaiting Review' : '待人工验收', val: s.readyForReview, color: STATUS_COLORS.review },
      { key: 'ai', label: en ? 'AI Processing' : 'AI 修复处理中', val: s.aiProcessing, color: STATUS_COLORS.ai },
      { key: 'draft', label: en ? 'Draft / Returned' : '待提交 / 退回', val: s.draftOrReturned, color: STATUS_COLORS.draft },
    ];
    const donutSvg = renderDonutChart(s, locale, tooltip, 148);
    const donutCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'status-donut' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', { text: en ? 'Issue Status' : '问题状态分布' }),
        h('div', { class: 'c-home-head-badges' }, [
          h('span', { class: 'c-chip c-sage', text: en ? `Total ${s.issuesTotal}` : `总计 ${s.issuesTotal}` }),
        ]),
      ]),
      h('div', { class: 'c-home-donut-layout' }, [
        donutSvg,
        h('div', { class: 'c-home-legend-list' }, statusLegendItems.map((item) => {
          const pct = hasIssues ? Math.round((item.val / s.issuesTotal) * 100) : 0;
          return h('button', {
            type: 'button',
            class: 'c-home-legend-row c-home-legend-btn',
            dataset: { statusLegend: item.key },
            onclick: () => navigate('/board'),
          }, [
            h('span', { class: 'c-home-legend-name' }, [
              h('i', { class: 'c-home-dot', style: { background: item.color } }),
              item.label,
            ]),
            h('span', { class: 'c-home-legend-val' }, [
              h('strong', { text: String(item.val) }),
              h('span', { class: 'c-muted', text: ` (${pct}%)` }),
            ]),
          ]);
        })),
      ]),
    ]);

    // 图 2：吞吐趋势图（单行标题 + 可点击图例过滤新增/通过）
    const toggleTrendSeries = (seriesKey) => {
      if (seriesKey === 'created') {
        if (trendShowCreated && !trendShowPassed) return;
        trendShowCreated = !trendShowCreated;
      } else {
        if (trendShowPassed && !trendShowCreated) return;
        trendShowPassed = !trendShowPassed;
      }
      render();
    };
    const trendPanel = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'trend' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', { text: formatTrendChartTitle(currentRange, customRange, locale) }),
        h('div', { class: 'c-home-head-badges' }, [
          h('div', { class: 'c-home-inline-legend', role: 'group', 'aria-label': en ? 'Toggle series' : '切换趋势序列' }, [
            h('button', {
              type: 'button',
              class: `c-home-legend-toggle${trendShowCreated ? ' c-on' : ''}`,
              'aria-pressed': String(trendShowCreated),
              dataset: { trendToggle: 'created' },
              onclick: () => toggleTrendSeries('created'),
            }, [h('i', { class: 'c-swatch-bar' }), en ? 'Created' : '新增']),
            h('button', {
              type: 'button',
              class: `c-home-legend-toggle${trendShowPassed ? ' c-on' : ''}`,
              'aria-pressed': String(trendShowPassed),
              dataset: { trendToggle: 'passed' },
              onclick: () => toggleTrendSeries('passed'),
            }, [h('i', { class: 'c-swatch-line' }), en ? 'Passed' : '通过']),
          ]),
        ]),
      ]),
      renderTrendChart(trendSlice, currentRange, customRange, locale, tooltip, 176, {
        showCreated: trendShowCreated,
        showPassed: trendShowPassed,
      }),
    ]);

    // 图 3：各项目评审进度对比（单行标题 + 实时排序分段控件 + hover 箭头）
    const sortedProjects = projectSortMode === 'recent'
      ? sortRecentProjects(overview.projects)
      : [...overview.projects].sort((a, b) => {
        const openA = a.draft + a.ai + a.review;
        const openB = b.draft + b.ai + b.review;
        if (openB !== openA) return openB - openA;
        return Date.parse(b.lastOpenedAt || '') - Date.parse(a.lastOpenedAt || '');
      });
    const progressCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'project-progress' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', { text: en ? 'Project Progress' : '各项目评审进度' }),
        h('div', { class: 'c-home-head-badges' }, [
          overview.projects.length > 1
            ? h('div', { class: 'c-viewseg c-home-sort-seg', role: 'group', 'aria-label': en ? 'Sort projects' : '项目排序' }, [
              h('button', {
                type: 'button',
                class: projectSortMode === 'open' ? 'c-on' : '',
                'aria-pressed': String(projectSortMode === 'open'),
                dataset: { projectSort: 'open' },
                text: en ? 'Open ↓' : '未闭环 ↓',
                onclick: () => { if (projectSortMode !== 'open') { projectSortMode = 'open'; render(); } },
              }),
              h('button', {
                type: 'button',
                class: projectSortMode === 'recent' ? 'c-on' : '',
                'aria-pressed': String(projectSortMode === 'recent'),
                dataset: { projectSort: 'recent' },
                text: en ? 'Recent' : '最近',
                onclick: () => { if (projectSortMode !== 'recent') { projectSortMode = 'recent'; render(); } },
              }),
            ])
            : null,
          h('button', {
            class: 'c-btn c-link c-sm',
            type: 'button',
            onclick: () => navigate('/projects'),
          }, [h('span', { text: en ? 'All Projects' : '全部项目' }), iconEl('arrow-right')]),
        ]),
      ]),
      sortedProjects.length
        ? h('div', { class: 'c-home-proj-bars' }, sortedProjects.slice(0, 5).map((project) => {
          const tot = project.draft + project.ai + project.review + project.passed;
          return h('button', {
            type: 'button',
            class: 'c-home-proj-bar-btn',
            dataset: { openProject: project.workspaceId },
            onclick: () => void openProjectAndGo(project.workspaceId, '/workbench'),
          }, [
            h('div', { class: 'c-home-proj-bar-top' }, [
              h('span', { class: 'c-home-proj-name' }, [
                formatProjectDisplayName(project.name, locale),
                project.highOpen > 0
                  ? h('span', { class: 'c-pri c-h', text: en ? `High ${project.highOpen}` : `高优 ${project.highOpen}` })
                  : null,
              ]),
              h('span', { class: 'c-home-proj-meta-wrap' }, [
                h('span', {
                  class: 'c-muted',
                  text: en
                    ? `Passed ${project.passed}/${tot} · Review ${project.review}`
                    : `已通过 ${project.passed}/${tot} · 待验 ${project.review}`,
                }),
                h('span', { class: 'c-home-proj-arrow', 'aria-hidden': 'true', text: '→' }),
              ]),
            ]),
            renderStackedBar(project, maxProjTotal, locale, tooltip),
          ]);
        }))
        : h('div', { class: 'c-home-inline-empty c-home-inline-empty-sm' }, [
          h('span', { text: en ? 'No projects yet' : '暂无已登记项目' }),
        ]),
    ]);

    // 图 4：流程回放健康度 + 优先级构成（去掉长副标题和冗余药丸）
    const flowSegs = s.flowsTotal > 0
      ? h('div', { class: 'c-home-flow-bar' }, [
        s.flowsPass > 0 ? tooltip.bind(
          h('div', { class: 'c-flow-pass', style: { width: `${(s.flowsPass / s.flowsTotal) * 100}%` } }),
          [en ? 'Passed Flows' : '回放通过', en ? `${s.flowsPass} flows` : `${s.flowsPass} 条`],
        ) : null,
        s.flowsFail > 0 ? tooltip.bind(
          h('div', { class: 'c-flow-fail', style: { width: `${(s.flowsFail / s.flowsTotal) * 100}%` } }),
          [en ? 'Failed Flows' : '回放失败', en ? `${s.flowsFail} flows` : `${s.flowsFail} 条`],
        ) : null,
        s.flowsUnrun > 0 ? tooltip.bind(
          h('div', { class: 'c-flow-unrun', style: { width: `${(s.flowsUnrun / s.flowsTotal) * 100}%` } }),
          [en ? 'Not Run Yet' : '尚未回放', en ? `${s.flowsUnrun} flows` : `${s.flowsUnrun} 条`],
        ) : null,
      ])
      : tooltip.bind(
        h('div', {
          class: 'c-home-flow-bar c-home-flow-bar-empty',
          role: 'img',
          'aria-label': en ? 'No recorded flows yet' : '暂无已录制流程',
        }),
        [en ? 'Flow Replay Health' : '流程回放健康度', en ? '0 recorded flows' : '0 条已录制流程'],
      );

    const flowPriorityCard = h('section', { class: 'c-card c-home-chart-card c-home-flow-card', dataset: { chart: 'flow-health' } }, [
      h('div', {}, [
        h('div', { class: 'c-home-card-head' }, [
          h('h3', { text: en ? 'Flow Replay Health' : '流程回放健康度' }),
          h('div', { class: 'c-home-head-badges' }, [
            h('button', {
              class: 'c-btn c-link c-sm',
              type: 'button',
              onclick: () => navigate('/flows'),
            }, [
              h('span', { text: flowRate == null ? (en ? 'Flows' : '查看流程') : (en ? `${flowRate}% pass` : `${flowRate}% 通过`) }),
              iconEl('arrow-right'),
            ]),
          ]),
        ]),
        flowSegs,
        h('div', { class: 'c-home-flow-meta' }, [
          h('span', { text: en ? `Pass ${s.flowsPass}` : `通过 ${s.flowsPass}` }),
          h('span', { class: s.flowsFail > 0 ? 'c-kpi-high' : '', text: en ? `Fail ${s.flowsFail}` : `失败 ${s.flowsFail}` }),
          h('span', { text: en ? `Unrun ${s.flowsUnrun}` : `未跑过 ${s.flowsUnrun}` }),
        ]),
      ]),
      h('div', { class: 'c-home-priority-block' }, [
        h('div', { class: 'c-home-sublabel-row' }, [
          h('div', { class: 'c-home-sublabel', text: en ? 'Priority Breakdown' : '问题优先级构成' }),
        ]),
        h('div', { class: 'c-home-priority-grid' }, overview.priorities.map((pr) => {
          const meta = priorityMeta(pr.key, locale);
          return h('div', { class: `c-home-pri-pill c-pri-tone-${meta.tone}` }, [
            h('div', { class: 'c-home-pri-label', text: meta.label }),
            h('strong', { text: String(pr.total) }),
            h('small', { text: en ? `${pr.open} open` : `未闭环 ${pr.open}` }),
          ]);
        })),
      ]),
    ]);

    const primaryChartsGrid = h('div', { class: 'c-home-charts-grid c-home-charts-primary' }, [
      donutCard,
      trendPanel,
    ]);

    const secondaryChartsGrid = h('div', { class: 'c-home-charts-grid c-home-charts-secondary' }, [
      progressCard,
      flowPriorityCard,
    ]);

    // 28 天热力图 + 耗时直方图 + 优先级收敛（全部单行标题 + ⓘ 悬停口径）
    const heatmapPanel = h('section', { class: 'c-card c-home-chart-card c-home-heat-card', dataset: { chart: 'heatmap' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', { text: en ? '28-Day Review Activity Heatmap' : '近 28 天评审活跃热力' }),
        h('div', { class: 'c-home-head-badges' }, [
          h('span', { class: 'c-home-streak', text: en ? `${streak}d streak` : `连续活跃 ${streak} 天` }),
        ]),
      ]),
      renderHeatmapGrid(overview.heatmap28d, locale, tooltip),
    ]);

    const totalHist = overview.closeHistogram.reduce((acc, item) => acc + item.count, 0);
    const under30 = overview.closeHistogram
      .filter((item) => item.bucket === '<10m' || item.bucket === '10-30m')
      .reduce((acc, item) => acc + item.count, 0);
    const under30Pct = totalHist > 0 ? Math.round((under30 / totalHist) * 100) : null;

    const histogramCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'histogram' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', { text: en ? 'Close-Time Distribution' : '闭环耗时分布' }),
      ]),
      renderHistogramChart(overview.closeHistogram, locale, tooltip),
      totalHist > 0
        ? h('div', { class: 'c-home-hist-foot' }, [
          en ? 'Median ' : '中位数 ',
          h('strong', { text: formatDurationMinutes(s.medianCloseMinutes, locale) }),
          under30Pct != null
            ? (en ? ` · ${under30Pct}% within 30m` : ` · ${under30Pct}% 在 30 分钟内闭环`)
            : '',
        ])
        : h('div', { class: 'c-home-hist-foot', text: en ? 'Median — · No data' : '中位数 — · 暂无数据' }),
    ]);

    const qualityCard = h('section', { class: 'c-card c-home-chart-card c-home-quality-card', dataset: { chart: 'priority-convergence' } }, [
      h('div', {}, [
        h('div', { class: 'c-home-card-head' }, [
          h('h3', { text: en ? 'Priority Closure' : '优先级收敛进度' }),
        ]),
        h('div', { class: 'c-home-pri-progress-list' }, overview.priorities.map((pr) => {
          const meta = priorityMeta(pr.key, locale);
          const closed = Math.max(0, pr.total - pr.open);
          const ratio = pr.total > 0 ? Math.round((closed / pr.total) * 100) : 0;
          const bar = h('div', { class: 'c-home-pri-bar-track' }, [
            h('div', { class: `c-home-pri-bar-fill c-pri-fill-${meta.tone}`, style: { width: `${ratio}%` } }),
          ]);
          tooltip.bind(bar, [
            meta.label,
            en ? `Closed ${closed}/${pr.total} (${ratio}%)` : `已闭环 ${closed}/${pr.total}（${ratio}%）`,
          ]);
          return h('div', { class: 'c-home-pri-progress-row' }, [
            h('div', { class: 'c-home-pri-progress-meta' }, [
              h('span', { text: meta.label }),
              h('span', {
                class: 'c-muted',
                text: en ? `${pr.open} open / ${pr.total}` : `未闭环 ${pr.open} / 共 ${pr.total}`,
              }),
            ]),
            bar,
          ]);
        })),
      ]),
      h('div', { class: 'c-home-quality-foot' }, [
        h('span', { class: 'c-muted', text: en ? `Flows passed: ${s.flowsPass}/${s.flowsTotal}` : `流程通过：${s.flowsPass}/${s.flowsTotal}` }),
        h('button', {
          class: 'c-btn c-link c-sm',
          type: 'button',
          onclick: () => navigate('/flows'),
        }, [h('span', { text: en ? 'All Flows' : '全部流程' }), iconEl('arrow-right')]),
      ]),
    ]);

    const midRow = h('div', { class: 'c-home-insights-mid' }, [heatmapPanel, histogramCard, qualityCard]);

    // 待验收快捷下钻队列
    const queueItems = overview.reviewQueue.slice(0, 6);
    const reviewQueueCard = h('section', { class: 'c-card c-atelier-queue', dataset: { homeReviewQueue: '' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', {
          text: en
            ? `Awaiting Verification (${s.readyForReview})`
            : `待你人工验收（${s.readyForReview}）`,
        }),
        h('button', {
          class: 'c-btn c-link c-sm',
          type: 'button',
          onclick: () => navigate('/board'),
        }, [h('span', { text: en ? 'Issue Board' : '问题看板' }), iconEl('arrow-right')]),
      ]),
      queueItems.length
        ? h('div', { class: 'c-atelier-queue-list' }, queueItems.map((item) => {
          const meta = priorityMeta(item.priority, locale);
          return h('div', {
            class: 'c-atelier-queue-item',
            dataset: { reviewId: item.reviewId, workspaceId: item.workspaceId },
          }, [
            h('span', { class: 'c-atelier-queue-dot', 'aria-hidden': 'true' }),
            h('div', { class: 'c-atelier-queue-copy' }, [
              h('div', { class: 'c-home-queue-title-line' }, [
                h('span', { class: `c-pri c-${meta.tone[0]}`, text: meta.short }),
                h('strong', { text: item.title }),
              ]),
              h('small', {
                class: 'c-muted c-tabular-nums',
                text: `${formatProjectDisplayName(item.projectName, locale)} · ${formatRelativeTime(item.updatedAt, locale)}`,
              }),
            ]),
            h('button', {
              class: 'c-btn c-sm',
              type: 'button',
              dataset: { openIssue: item.reviewId },
              onclick: () => void openIssueItem(item, { compare: true }),
            }, [iconEl('compare'), h('span', { text: en ? 'Compare & Verify' : '对比验收' })]),
          ]);
        }))
        : h('div', { class: 'c-atelier-queue-empty' }, [
          iconEl('check'),
          h('strong', { text: en ? 'All caught up' : '当前无待验收问题' }),
        ]),
    ]);

    // 底部快捷项目入口条 + 本机服务就绪状态
    const recentQuickProjects = sortRecentProjects(overview.projects).slice(0, 6);
    const quickBar = h('section', { class: 'c-card c-home-quick-bar', dataset: { homeQuickSwitch: '' } }, [
      h('div', { class: 'c-home-quick-projects' }, [
        h('span', { class: 'c-home-quick-label', text: en ? 'Open Workbench:' : '快捷进入工作台：' }),
        ...(recentQuickProjects.length
          ? recentQuickProjects.map((project) => h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            dataset: { quickSwitchProject: project.workspaceId },
            onclick: () => void openProjectAndGo(project.workspaceId, '/workbench'),
          }, [
            formatProjectDisplayName(project.name, locale),
            project.review > 0
              ? h('span', { class: 'c-muted', text: en ? ` (${project.review} to verify)` : ` (${project.review}待验)` })
              : null,
          ]))
          : [
            h('span', { class: 'c-muted', text: en ? 'No projects yet' : '暂无已登记项目' }),
          ]),
      ]),
      renderServiceBadge(serviceStatus, locale),
    ]);

    return h('div', { class: 'c-home-stack', dataset: { homePanel: 'dashboard' } }, [
      overviewError && hasProjects ? renderOverviewWarningBanner(locale) : null,
      heroBanner,
      kpiGrid,
      primaryChartsGrid,
      secondaryChartsGrid,
      midRow,
      reviewQueueCard,
      quickBar,
    ]);
  };

  const render = () => {
    tooltip.hide();
    const locale = getLocale();
    page.dataset.homeView = currentView;
    page.dataset.homeRange = String(currentRange);

    const hasProjects = overview.summary.projectsTotal > 0 || overview.projects.length > 0;
    const body = h('div', { class: 'c-home-content' });

    if (!loaded && !hasProjects) {
      body.append(h('div', { class: 'c-home-loading' }, [
        h('div', { class: 'c-sk c-sk-card' }),
        h('div', { class: 'c-home-charts-grid' }, [
          h('div', { class: 'c-sk c-sk-card' }),
          h('div', { class: 'c-sk c-sk-card' }),
        ]),
      ]));
    } else if (hasFatalServiceError()) {
      body.append(renderServiceErrorCard(locale));
    } else {
      body.append(renderDashboardBody(locale));
    }

    page.replaceChildren(renderControlsBar(locale), body, tooltip.node);
    if (popoverOpen) {
      positionRangePopover();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => positionRangePopover());
      }
    }
  };

  const retryServiceAndReload = async () => {
    if (retryingService) return;
    retryingService = true;
    render();
    try {
      const retryFn = window.stonemarkDesktop?.retryConnection || window.stonemarkDesktop?.retry;
      if (typeof retryFn === 'function') {
        await retryFn().catch(() => null);
      }
    } finally {
      retryingService = false;
    }
    await loadData();
  };

  const refreshOverviewForRange = async () => {
    if (typeof window.stonemarkDesktop?.getGlobalOverview !== 'function') return;
    const ovSeq = ++overviewSeq;
    const isStale = () => ovSeq !== overviewSeq || (ctx.isCurrent && !ctx.isCurrent()) || ctx.signal?.aborted;
    try {
      const res = await window.stonemarkDesktop.getGlobalOverview(buildRangeRequestOptions());
      if (isStale()) return;
      if (res && typeof res.serviceError === 'string' && res.serviceError.trim()) {
        overviewError = res.serviceError.trim();
        render();
        return;
      }
      overviewError = '';
      overview = normalizeGlobalOverview(res, overview.projects);
      loaded = true;
      render();
    } catch (err) {
      if (isStale()) return;
      overviewError = String(err?.message || err || '全局统计暂不可用');
      render();
    }
  };

  const loadData = async () => {
    const seq = ++requestSeq;
    const ovSeq = ++overviewSeq;
    let latestOverviewRaw = null;
    let latestFallbackProjects = [];
    let nextProjectsError = '';
    let nextOverviewError = '';
    const isStale = () => seq !== requestSeq || (ctx.isCurrent && !ctx.isCurrent()) || ctx.signal?.aborted;

    const applyState = ({ markLoaded = false } = {}) => {
      if (isStale()) return;
      projectsError = nextProjectsError;
      overviewError = nextOverviewError;
      overview = normalizeGlobalOverview(latestOverviewRaw, latestFallbackProjects);
      if (markLoaded) loaded = true;
      render();
    };

    // 1) 快通道：项目列表返回即立刻渐进渲染，不被慢 getGlobalOverview() 死卡
    const projectsTask = (async () => {
      if (typeof window.stonemarkDesktop?.listProjects !== 'function') return;
      try {
        const list = await window.stonemarkDesktop.listProjects();
        if (isStale()) return;
        latestFallbackProjects = Array.isArray(list) ? list : [];
        nextProjectsError = '';
        if (latestFallbackProjects.length > 0) {
          applyState({ markLoaded: true });
        }
      } catch (err) {
        if (isStale()) return;
        nextProjectsError = String(err?.message || err || '读取项目列表失败');
        applyState({ markLoaded: true });
      }
    })();

    // 2) 快通道：本机服务状态返回即刻刷新徽章；若服务明确未就绪且无项目，立刻显示错误态
    const serviceTask = (async () => {
      if (typeof window.stonemarkDesktop?.getServiceStatus !== 'function') {
        serviceStatus = { ready: true };
        return;
      }
      try {
        const res = await window.stonemarkDesktop.getServiceStatus();
        if (isStale()) return;
        serviceStatus = res || { ready: false };
        if (serviceStatus.ready === false && latestFallbackProjects.length === 0 && !latestOverviewRaw) {
          applyState({ markLoaded: true });
        } else if (loaded) {
          render();
        }
      } catch (err) {
        if (isStale()) return;
        serviceStatus = { ready: false };
        if (!nextProjectsError) nextProjectsError = String(err?.message || err || '无法连接本机工作区服务');
        applyState({ markLoaded: true });
      }
    })();

    // 3) 聚合通道：getGlobalOverview 返回后无缝补充统计/图表，兼容 serviceError 字段与 reject
    const overviewTask = (async () => {
      if (typeof window.stonemarkDesktop?.getGlobalOverview !== 'function') return;
      try {
        const res = await window.stonemarkDesktop.getGlobalOverview(buildRangeRequestOptions());
        if (isStale() || ovSeq !== overviewSeq) return;
        if (res && typeof res.serviceError === 'string' && res.serviceError.trim()) {
          nextOverviewError = res.serviceError.trim();
          latestOverviewRaw = null;
        } else {
          nextOverviewError = '';
          latestOverviewRaw = res;
        }
        applyState({ markLoaded: true });
      } catch (err) {
        if (isStale() || ovSeq !== overviewSeq) return;
        nextOverviewError = String(err?.message || err || '全局统计暂不可用');
        latestOverviewRaw = null;
        applyState({ markLoaded: true });
      }
    })();

    await Promise.allSettled([projectsTask, serviceTask, overviewTask]);
    if (isStale() || ovSeq !== overviewSeq) return;
    serviceStatus = serviceStatus || { ready: false };
    applyState({ markLoaded: true });
  };

  render();

  let activeLoadPromise = null;
  const runLoadData = () => {
    const promise = loadData();
    activeLoadPromise = promise;
    return promise;
  };

  const onIssuesUpdated = () => {
    void runLoadData();
  };
  const onDocumentPointerDown = (event) => {
    if (!popoverOpen) return;
    if (isInsideNode(event?.target, activeRangeAnchor)) return;
    closePopover();
  };
  const onWindowKeyDown = (event) => {
    if (!popoverOpen) return;
    if (event?.key === 'Escape') {
      event.preventDefault?.();
      closePopover();
    }
  };
  const onWindowViewportChange = () => {
    if (popoverOpen) positionRangePopover();
  };
  window.addEventListener('stonemark:issues-updated', onIssuesUpdated);
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('resize', onWindowViewportChange);
  window.addEventListener('scroll', onWindowViewportChange, true);
  document?.addEventListener?.('mousedown', onDocumentPointerDown);
  document?.addEventListener?.('pointerdown', onDocumentPointerDown, true);
  const unsubLocale = onLocaleChange(() => {
    if (ctx.isCurrent && !ctx.isCurrent()) return;
    if (popoverError) {
      const check = validateHomeCustomRange(draftStartDate, draftEndDate, getLocale());
      popoverError = check.valid ? '' : check.error;
    }
    render();
  });

  ctx.cleanup?.(() => {
    window.removeEventListener('stonemark:issues-updated', onIssuesUpdated);
    window.removeEventListener('keydown', onWindowKeyDown);
    window.removeEventListener('resize', onWindowViewportChange);
    window.removeEventListener('scroll', onWindowViewportChange, true);
    document?.removeEventListener?.('mousedown', onDocumentPointerDown);
    document?.removeEventListener?.('pointerdown', onDocumentPointerDown, true);
    unsubLocale?.();
    tooltip.destroy();
  });

  await runLoadData();
  while (activeLoadPromise) {
    const pending = activeLoadPromise;
    await pending;
    if (activeLoadPromise === pending || (ctx.isCurrent && !ctx.isCurrent()) || ctx.signal?.aborted) break;
  }
}
