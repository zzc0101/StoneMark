import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { toast } from '../ui/components.js';
import { getLocale, isEnglish, onLocaleChange, t } from '../ui/i18n.js';

export const HOME_VIEW_STORAGE_KEY = 'stonemark-home-view';
export const HOME_RANGE_STORAGE_KEY = 'stonemark-home-range';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VALID_VIEWS = new Set(['overview', 'insights']);
const VALID_RANGES = new Set([7, 14]);
const HISTOGRAM_BUCKETS = ['<10m', '10-30m', '30-60m', '1-3h', '>3h'];
const PRIORITY_KEYS = ['high', 'medium', 'low'];

let gradientSeed = 0;

export function readHomeViewPreference(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(HOME_VIEW_STORAGE_KEY);
    if (raw && VALID_VIEWS.has(raw)) return raw;
  } catch { /* ignore storage errors */ }
  return 'overview';
}

export function writeHomeViewPreference(view, storage = globalThis.localStorage) {
  const next = VALID_VIEWS.has(view) ? view : 'overview';
  try {
    storage?.setItem?.(HOME_VIEW_STORAGE_KEY, next);
  } catch { /* ignore storage errors */ }
  return next;
}

export function readHomeRangePreference(storage = globalThis.localStorage) {
  try {
    const raw = Number(storage?.getItem?.(HOME_RANGE_STORAGE_KEY));
    if (VALID_RANGES.has(raw)) return raw;
  } catch { /* ignore storage errors */ }
  return 14;
}

export function writeHomeRangePreference(range, storage = globalThis.localStorage) {
  const numeric = Number(range);
  const next = VALID_RANGES.has(numeric) ? numeric : 14;
  try {
    storage?.setItem?.(HOME_RANGE_STORAGE_KEY, String(next));
  } catch { /* ignore storage errors */ }
  return next;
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

function buildEmptyDays(count, factory) {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const list = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const d = new Date(now.getTime() - offset * 86400000);
    list.push(factory(formatLocalYmd(d)));
  }
  return list;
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
    heatmap28d,
    closeHistogram,
    reviewQueue,
  };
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

function shortDayLabel(ymd) {
  if (!ymd || typeof ymd !== 'string') return '';
  const parts = ymd.split('-');
  if (parts.length === 3) return parts[2];
  return ymd;
}

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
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
    { key: 'passed', label: en ? 'Verified & Passed' : '已通过验收', val: summary.passed, color: 'var(--home-sage)' },
    { key: 'review', label: en ? 'Awaiting Review' : '待人工验收', val: summary.readyForReview, color: 'var(--clay)' },
    { key: 'ai', label: en ? 'AI Processing' : 'AI 修复处理中', val: summary.aiProcessing, color: 'var(--home-blue)' },
    { key: 'draft', label: en ? 'Draft / Returned' : '待提交 / 退回', val: summary.draftOrReturned, color: 'var(--mid)' },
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
      const gap = activeParts.length > 1 ? 3 : 0;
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
        'stroke-linecap': activeParts.length > 1 ? 'round' : 'butt',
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
      'font-weight': '700',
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

function renderTrendChart(trend14d, range, locale, tooltip, height = 166) {
  const en = isEnglish(locale);
  const series = (Array.isArray(trend14d) ? trend14d : []).slice(-range);
  const w = 440;
  const hgt = height;
  const padL = 30;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = hgt - padT - padB;

  const maxRaw = series.reduce((acc, item) => Math.max(acc, item.created || 0, item.passed || 0), 0);
  const maxVal = niceUpperBound(maxRaw);
  const step = series.length ? plotW / series.length : plotW;
  const barW = Math.min(18, Math.max(6, step * 0.44));
  const gradId = `c-home-area-grad-${++gradientSeed}`;

  const svg = svgEl('svg', {
    class: 'c-home-svg-fluid',
    viewBox: `0 0 ${w} ${hgt}`,
    role: 'img',
    'data-range': String(range),
    'aria-label': en ? `Last ${range} days trend` : `近 ${range} 天趋势图`,
  });

  const defs = svgEl('defs', {}, [
    svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' }, [
      svgEl('stop', { offset: '0%', 'stop-color': 'var(--clay)', 'stop-opacity': '0.24' }),
      svgEl('stop', { offset: '100%', 'stop-color': 'var(--clay)', 'stop-opacity': '0.01' }),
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
        'stroke-dasharray': val === 0 ? null : '3 3',
      }),
      svgEl('text', {
        x: padL - 6,
        y: (y + 3.5).toFixed(1),
        'text-anchor': 'end',
        fill: 'var(--muted)',
        'font-size': '10.5',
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
      rx: '3.5',
      fill: 'var(--mid)',
      opacity: '0.5',
      'data-bar-date': item.date,
    });
    tooltip.bind(bar, tipLines);
    svg.append(bar);

    const showLabel = range <= 7 || index % 2 === 0 || index === series.length - 1;
    if (showLabel) {
      svg.append(svgEl('text', {
        x: cx.toFixed(1),
        y: String(hgt - 6),
        'text-anchor': 'middle',
        fill: 'var(--muted)',
        'font-size': '10.5',
        text: range <= 7 ? dateShort : shortDayLabel(item.date),
      }));
    }

    const cy = padT + plotH - (passed / maxVal) * plotH;
    points.push({ cx, cy, item, tipLines });
  });

  if (points.length) {
    const lineD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.cx.toFixed(1)} ${p.cy.toFixed(1)}`).join(' ');
    const baseLine = (padT + plotH).toFixed(1);
    const areaD = `${lineD} L ${points[points.length - 1].cx.toFixed(1)} ${baseLine} L ${points[0].cx.toFixed(1)} ${baseLine} Z`;
    svg.append(
      svgEl('path', { d: areaD, fill: `url(#${gradId})` }),
      svgEl('path', {
        d: lineD,
        fill: 'none',
        stroke: 'var(--clay)',
        'stroke-width': '2.2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    );
    for (const pt of points) {
      const dot = svgEl('circle', {
        class: 'c-home-chart-interactive',
        cx: pt.cx.toFixed(1),
        cy: pt.cy.toFixed(1),
        r: '3.5',
        fill: 'var(--card)',
        stroke: 'var(--clay)',
        'stroke-width': '2',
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
  const w = 296;
  const hgt = 138;
  const padL = 8;
  const padR = 8;
  const padT = 20;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = hgt - padT - padB;
  const step = plotW / items.length;
  const bw = step * 0.56;

  const svg = svgEl('svg', {
    class: 'c-home-svg-fluid',
    viewBox: `0 0 ${w} ${hgt}`,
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
        'font-size': '10.5',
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
    { key: 'passed', val: project.passed, color: 'var(--home-sage)' },
    { key: 'review', val: project.review, color: 'var(--clay)' },
    { key: 'ai', val: project.ai, color: 'var(--home-blue)' },
    { key: 'draft', val: project.draft, color: 'var(--mid)' },
  ].filter((s) => s.val > 0);

  const track = h('div', {
    class: total > 0 ? 'c-home-stack-track' : 'c-home-stack-track c-home-stack-track-empty',
    style: { width: `${widthPct}%` },
  }, segs.map((s) => h('div', {
    class: 'c-home-stack-seg',
    style: { width: `${((s.val / total) * 100).toFixed(1)}%`, background: s.color },
  })));

  tooltip.bind(track, [
    project.name,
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
  const platformText = ready && service?.platform ? ` · ${service.platform}` : '';

  return h('div', { class: 'c-home-service-bar', dataset: { serviceReady: String(ready) } }, [
    h('div', { class: 'c-home-service-meta' }, [
      h('i', { class: `c-home-dot ${dotClass}`, 'aria-hidden': 'true' }),
      h('span', { text: `${statusText}${platformText}` }),
    ]),
    h('button', {
      class: 'c-btn c-ghost c-sm',
      type: 'button',
      text: en ? 'Diagnostics' : '查看诊断',
      onclick: () => navigate('/settings?tab=diagnostics'),
    }),
  ]);
}

function renderNoDataTag(locale) {
  const en = isEnglish(locale);
  return h('span', {
    class: 'c-home-nodata-tag',
    dataset: { homeNodata: '' },
    text: en ? 'No data' : '暂无数据',
  });
}

function renderZeroProjectsBanner(locale) {
  const en = isEnglish(locale);
  return h('section', {
    class: 'c-card c-home-empty-banner',
    role: 'status',
    dataset: { homeEmptyBanner: 'no-projects' },
  }, [
    h('div', { class: 'c-home-empty-banner-copy' }, [
      h('span', { class: 'c-home-empty-banner-dot', 'aria-hidden': 'true' }),
      h('span', {
        text: en
          ? 'No local projects registered yet — charts show 0. Click "Open Project" to start your first review.'
          : '当前尚未登记本地项目，图表均显示为 0 · 点击「打开项目」开始你的第一次评审',
      }),
    ]),
    h('div', { class: 'c-home-empty-banner-actions' }, [
      h('button', {
        class: 'c-btn c-primary c-sm',
        type: 'button',
        dataset: { homeBannerOpenProject: '' },
        text: en ? 'Open Project' : '打开项目',
        onclick: () => navigate('/import'),
      }),
      h('button', {
        class: 'c-btn c-sm',
        type: 'button',
        dataset: { homeBannerTemplate: '' },
        text: en ? 'Start from Template' : '从模板开始',
        onclick: () => navigate('/projects/templates'),
      }),
    ]),
  ]);
}

export async function mountHome(root, _params = {}, ctx = {}) {
  let currentView = readHomeViewPreference();
  let currentRange = readHomeRangePreference();
  let overview = normalizeGlobalOverview(null, []);
  let serviceStatus = null;
  let loaded = false;
  let requestSeq = 0;

  const page = h('div', { class: 'c-home-page', dataset: { homeView: currentView, homeRange: String(currentRange) } });
  const tooltip = createTooltipController(page);
  root.replaceChildren(page);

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

  const resumeLastReview = async () => {
    const activeWorkspaceId = window.stonemarkViewBridge?.snapshot?.()?.workspaceId || null;
    if (activeWorkspaceId) {
      navigate('/workbench');
      return;
    }
    const recent = sortRecentProjects(overview.projects)[0];
    if (recent?.workspaceId) {
      await openProjectAndGo(recent.workspaceId, '/workbench');
      return;
    }
    navigate('/import');
  };

  const openIssueItem = async (item) => {
    if (!item?.reviewId) {
      navigate('/board');
      return;
    }
    const query = item.batchId ? `?batch=${encodeURIComponent(item.batchId)}` : '';
    await openProjectAndGo(item.workspaceId, `/issues/${encodeURIComponent(item.reviewId)}${query}`);
  };

  const renderControlsBar = (locale) => {
    const en = isEnglish(locale);
    const hasProjects = overview.summary.projectsTotal > 0 || overview.projects.length > 0;
    const recentFirst = sortRecentProjects(overview.projects)[0] || null;
    const activeSnapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const activeProjectName = activeSnapshot.index?.project?.name || recentFirst?.name || '';

    const viewSwitch = h('div', {
      class: 'c-viewseg c-home-seg',
      role: 'tablist',
      'aria-label': en ? 'Home View' : '首页视图',
      dataset: { homeViewSwitch: '' },
    }, [
      h('button', {
        type: 'button',
        role: 'tab',
        class: currentView === 'overview' ? 'c-on' : '',
        'aria-selected': String(currentView === 'overview'),
        dataset: { homeViewBtn: 'overview' },
        text: en ? 'Overview' : '总览',
        onclick: () => {
          if (currentView === 'overview') return;
          currentView = writeHomeViewPreference('overview');
          render();
        },
      }),
      h('button', {
        type: 'button',
        role: 'tab',
        class: currentView === 'insights' ? 'c-on' : '',
        'aria-selected': String(currentView === 'insights'),
        dataset: { homeViewBtn: 'insights' },
        text: en ? 'Insights' : '洞察',
        onclick: () => {
          if (currentView === 'insights') return;
          currentView = writeHomeViewPreference('insights');
          render();
        },
      }),
    ]);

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
        onclick: () => {
          if (currentRange === 7) return;
          currentRange = writeHomeRangePreference(7);
          render();
        },
      }),
      h('button', {
        type: 'button',
        class: currentRange === 14 ? 'c-on' : '',
        'aria-pressed': String(currentRange === 14),
        dataset: { homeRangeBtn: '14' },
        text: en ? 'Last 14d' : '近 14 天',
        onclick: () => {
          if (currentRange === 14) return;
          currentRange = writeHomeRangePreference(14);
          render();
        },
      }),
    ]);

    const greeting = getGreeting(locale);
    const titleText = currentView === 'insights'
      ? (en ? `${greeting}, Global Insights` : `${greeting}，全局数据洞察`)
      : (en ? `${greeting}, Global Review Overview` : `${greeting}，全局评审概览`);

    const leadText = !hasProjects
      ? (en
        ? 'Open a local HTML prototype folder to start your first cross-project review.'
        : '打开一个本地 HTML 原型目录，开始你的第一次跨项目评审。')
      : en
        ? `Aggregated reviews, AI handoffs, and replay health across ${overview.summary.projectsTotal} project${overview.summary.projectsTotal === 1 ? '' : 's'}${activeProjectName ? ` · Recent: ${activeProjectName}` : ''}`
        : `汇总本机 ${overview.summary.projectsTotal} 个项目的评审、AI 交付与流程回放数据${activeProjectName ? ` · 最近打开：${activeProjectName}` : ''}`;

    const actionButtons = h('div', { class: 'c-home-head-actions' }, [
      hasProjects
        ? h('button', {
          class: 'c-btn c-primary',
          type: 'button',
          dataset: { homeResume: '' },
          text: en ? 'Resume Last Review' : '继续上次评审',
          onclick: () => void resumeLastReview(),
        })
        : null,
      h('button', {
        class: hasProjects ? 'c-btn' : 'c-btn c-primary',
        type: 'button',
        dataset: { homeOpenProject: '' },
        text: en ? 'Open Project' : '打开项目',
        onclick: () => navigate('/import'),
      }),
      h('button', {
        class: 'c-btn',
        type: 'button',
        dataset: { homeShare: '' },
        text: en ? 'Share Link' : '分享链接',
        onclick: () => document.querySelector('[data-share]')?.click(),
      }),
    ]);

    return h('header', { class: 'c-page-head c-home-head' }, [
      h('div', { class: 'c-home-head-main' }, [
        h('div', { class: 'c-home-head-copy' }, [
          h('div', { class: 'c-kicker', text: en ? 'WORKSPACE / GLOBAL HOME' : 'WORKSPACE / 全项目首页' }),
          h('h1', { text: titleText }),
          h('p', { class: 'c-lead', text: leadText }),
        ]),
        h('div', { class: 'c-home-head-controls' }, [
          h('div', { class: 'c-home-switch-row' }, [viewSwitch, rangeSwitch]),
          actionButtons,
        ]),
      ]),
    ]);
  };

  const renderOverviewBody = (locale, { showZeroBanner = false } = {}) => {
    const en = isEnglish(locale);
    const s = overview.summary;
    const hasProjects = s.projectsTotal > 0 || overview.projects.length > 0;
    const hasIssues = s.issuesTotal > 0;
    const passRate = hasIssues ? Math.round((s.passed / s.issuesTotal) * 100) : 0;
    const highOpen = overview.priorities.find((p) => p.key === 'high')?.open ?? 0;
    const reviewProjectCount = overview.projects.filter((p) => p.review > 0).length;
    const maxProjTotal = overview.projects.reduce((acc, p) => Math.max(acc, p.draft + p.ai + p.review + p.passed), 1);
    const trendSlice = (Array.isArray(overview.trend14d) ? overview.trend14d : []).slice(-currentRange);
    const trendHasData = trendSlice.some((item) => toNonNegInt(item.created) > 0 || toNonNegInt(item.passed) > 0);

    // 4 张 KPI 卡
    const kpiGrid = h('div', { class: 'c-home-kpi-grid', dataset: { homeKpis: '' } }, [
      h('section', { class: 'c-card c-home-kpi-card' }, [
        h('div', { class: 'c-home-kpi-label', text: en ? 'All Projects / Active' : '全部项目 / 活跃' }),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { text: String(s.projectsTotal) }),
          h('span', { class: 'c-kpi-sage', text: en ? `${s.projectsActive7d} active in 7d` : `${s.projectsActive7d} 个本周活跃` }),
        ]),
        h('div', { class: 'c-home-kpi-note', text: en ? `${s.issuesTotal} total review issues` : `共 ${s.issuesTotal} 条累计评审记录` }),
      ]),
      h('section', { class: 'c-card c-home-kpi-card' }, [
        h('div', { class: 'c-home-kpi-label', text: en ? 'Open / In AI' : '全局待处理 / AI 处理中' }),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { text: String(s.draftOrReturned + s.aiProcessing) }),
          h('span', {
            class: 'c-kpi-amber',
            text: en
              ? `Draft ${s.draftOrReturned} · AI ${s.aiProcessing}`
              : `待提 ${s.draftOrReturned} · AI中 ${s.aiProcessing}`,
          }),
        ]),
        h('div', {
          class: highOpen > 0 ? 'c-home-kpi-note c-kpi-high' : 'c-home-kpi-note',
          text: highOpen > 0
            ? (en ? `${highOpen} high-priority open` : `含 ${highOpen} 条高优先级问题`)
            : (en ? 'No high-priority backlog' : '无高优先级积压'),
        }),
      ]),
      h('button', {
        class: 'c-card c-home-kpi-card c-home-kpi-accent',
        type: 'button',
        dataset: { homeReviewKpi: '' },
        onclick: () => {
          const first = overview.reviewQueue[0];
          if (first) void openIssueItem(first);
          else navigate('/board');
        },
      }, [
        h('div', { class: 'c-home-kpi-label c-kpi-clay-deep', text: en ? 'Awaiting Verification' : '等你人工验收' }),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { class: 'c-kpi-clay', text: String(s.readyForReview) }),
          h('span', {
            class: 'c-muted',
            text: en
              ? `Across ${reviewProjectCount} project${reviewProjectCount === 1 ? '' : 's'}`
              : `分布在 ${reviewProjectCount} 个项目`,
          }),
        ]),
        h('div', {
          class: 'c-home-kpi-note c-kpi-clay-deep',
          text: s.readyForReview > 0
            ? (en ? 'Click to open Issue Board →' : '点击直达问题看板 →')
            : (en ? 'No items awaiting review' : '当前无待验收项'),
        }),
      ]),
      h('section', { class: 'c-card c-home-kpi-card' }, [
        h('div', { class: 'c-home-kpi-label', text: en ? 'Close Rate / Avg. Time' : '整体闭环率 / 平均耗时' }),
        h('div', { class: 'c-home-kpi-valrow' }, [
          h('b', { text: `${passRate}%` }),
          h('span', {
            class: s.avgCloseMinutes == null ? 'c-muted' : 'c-kpi-sage',
            text: s.avgCloseMinutes == null
              ? (en ? 'No data' : '暂无数据')
              : (en ? `${formatDurationMinutes(s.avgCloseMinutes, locale)}/issue` : `${formatDurationMinutes(s.avgCloseMinutes, locale)}/条`),
          }),
        ]),
        h('div', { class: 'c-home-kpi-note', text: en ? `${s.passed} verified & passed` : `已验收通过 ${s.passed} 条` }),
      ]),
    ]);

    // 图 1：状态分布环形图（0 数据时仍完整渲染灰环与 4 项图例）
    const statusLegendItems = [
      { label: en ? 'Verified & Passed' : '已通过验收', val: s.passed, color: 'var(--home-sage)' },
      { label: en ? 'Awaiting Review' : '待人工验收', val: s.readyForReview, color: 'var(--clay)' },
      { label: en ? 'AI Processing' : 'AI 修复处理中', val: s.aiProcessing, color: 'var(--home-blue)' },
      { label: en ? 'Draft / Returned' : '待提交 / 退回', val: s.draftOrReturned, color: 'var(--mid)' },
    ];
    const donutCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'status-donut' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? 'Issue Status Distribution' : '全项目问题状态分布' }),
          h('p', { class: 'c-sub', text: en ? 'Live cross-project status breakdown' : '跨项目实时状态构成，悬停查看明细' }),
        ]),
        h('div', { class: 'c-home-head-badges' }, [
          !hasIssues ? renderNoDataTag(locale) : null,
          h('span', { class: 'c-chip c-sage', text: en ? `Total ${s.issuesTotal}` : `总计 ${s.issuesTotal}` }),
        ]),
      ]),
      h('div', { class: 'c-home-donut-layout' }, [
        renderDonutChart(s, locale, tooltip, 148),
        h('div', { class: 'c-home-legend-list' }, statusLegendItems.map((item) => {
          const pct = hasIssues ? Math.round((item.val / s.issuesTotal) * 100) : 0;
          return h('div', { class: 'c-home-legend-row' }, [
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

    // 图 2：近 7/14 天趋势图
    const trendCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'trend' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? `Last ${currentRange}d Review & Approval Trend` : `近 ${currentRange} 天评审与验收趋势` }),
          h('p', { class: 'c-sub', text: en ? 'Daily created vs. manually passed across projects' : '全项目每日新增问题 vs 人工验收通过' }),
        ]),
        h('div', { class: 'c-home-head-badges' }, [
          !trendHasData ? renderNoDataTag(locale) : null,
          h('div', { class: 'c-home-inline-legend' }, [
            h('span', {}, [h('i', { class: 'c-swatch-bar' }), en ? 'Created' : '新增']),
            h('span', {}, [h('i', { class: 'c-swatch-line' }), en ? 'Passed' : '通过']),
          ]),
        ]),
      ]),
      renderTrendChart(overview.trend14d, currentRange, locale, tooltip, 166),
    ]);

    // 图 3：各项目评审进度对比
    const progressCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'project-progress' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? 'Project Review Progress' : '各项目评审进度对比' }),
          h('p', { class: 'c-sub', text: en ? 'Sorted by open issues; click to open workbench' : '按未闭环量排序，点击可直接进入项目工作台' }),
        ]),
        h('div', { class: 'c-home-head-badges' }, [
          (!overview.projects.length || !hasIssues) ? renderNoDataTag(locale) : null,
          h('button', {
            class: 'c-btn c-link c-sm',
            type: 'button',
            text: en ? 'View All Projects →' : '查看全部项目 →',
            onclick: () => navigate('/projects'),
          }),
        ]),
      ]),
      overview.projects.length
        ? h('div', { class: 'c-home-proj-bars' }, overview.projects.slice(0, 5).map((project) => {
          const tot = project.draft + project.ai + project.review + project.passed;
          return h('button', {
            type: 'button',
            class: 'c-home-proj-bar-btn',
            dataset: { openProject: project.workspaceId },
            onclick: () => void openProjectAndGo(project.workspaceId, '/workbench'),
          }, [
            h('div', { class: 'c-home-proj-bar-top' }, [
              h('span', { class: 'c-home-proj-name' }, [
                project.name,
                project.highOpen > 0
                  ? h('span', { class: 'c-pri c-h', text: en ? `High ${project.highOpen}` : `高优 ${project.highOpen}` })
                  : null,
              ]),
              h('span', {
                class: 'c-muted',
                text: en
                  ? `Passed ${project.passed}/${tot} · Review ${project.review}`
                  : `已通过 ${project.passed}/${tot} · 待验 ${project.review}`,
              }),
            ]),
            renderStackedBar(project, maxProjTotal, locale, tooltip),
          ]);
        }))
        : h('div', { class: 'c-home-inline-empty c-home-inline-empty-sm' }, [
          h('span', { text: en ? 'No project data yet' : '暂无项目数据' }),
          h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            text: en ? 'Open Project' : '打开项目',
            onclick: () => navigate('/import'),
          }),
        ]),
    ]);

    // 图 4：全局流程回放健康度 + 优先级构成
    const flowRate = s.flowsTotal > 0 ? Math.round((s.flowsPass / s.flowsTotal) * 100) : null;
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
        [en ? 'Global Flow Replay Health' : '全局流程回放健康度', en ? 'No data (0 flows)' : '暂无数据（0 条流程）'],
      );

    const flowPriorityCard = h('section', { class: 'c-card c-home-chart-card c-home-flow-card', dataset: { chart: 'flow-health' } }, [
      h('div', {}, [
        h('div', { class: 'c-home-card-head' }, [
          h('div', {}, [
            h('h3', { text: en ? 'Global Flow Replay Health' : '全局流程回放健康度' }),
            h('p', {
              class: 'c-sub',
              text: en
                ? `Latest standalone replay across ${s.flowsTotal} recorded flow${s.flowsTotal === 1 ? '' : 's'}`
                : `全项目 ${s.flowsTotal} 条核心录制流程最近一次独立回放`,
            }),
          ]),
          h('div', { class: 'c-home-head-badges' }, [
            s.flowsTotal === 0 ? renderNoDataTag(locale) : null,
            h('button', {
              class: 'c-btn c-link c-sm',
              type: 'button',
              text: flowRate == null ? (en ? 'Flows →' : '查看流程 →') : (en ? `${flowRate}% pass` : `${flowRate}% 通过`),
              onclick: () => navigate('/flows'),
            }),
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
          h('div', { class: 'c-home-sublabel', text: en ? 'Global Priority Breakdown' : '全局问题优先级构成' }),
          !hasIssues ? renderNoDataTag(locale) : null,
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

    const chartsGrid = h('div', { class: 'c-home-charts-grid' }, [
      donutCard,
      trendCard,
      progressCard,
      flowPriorityCard,
    ]);

    // 底部两栏：待验收队列 + 最近打开项目与本机服务
    const reviewQueueCard = h('section', { class: 'c-card c-home-chart-card c-home-queue-card', dataset: { homeReviewQueue: '' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', {
          text: en
            ? `Cross-Project Review Queue (${s.readyForReview})`
            : `跨项目待验收队列（${s.readyForReview}）`,
        }),
        h('div', { class: 'c-home-head-badges' }, [
          overview.reviewQueue.length === 0 ? renderNoDataTag(locale) : null,
          h('button', {
            class: 'c-btn c-link c-sm',
            type: 'button',
            text: en ? 'Open Issue Board →' : '进入问题看板 →',
            onclick: () => navigate('/board'),
          }),
        ]),
      ]),
      overview.reviewQueue.length
        ? h('div', { class: 'c-home-list-rows' }, overview.reviewQueue.slice(0, 5).map((item) => {
          const meta = priorityMeta(item.priority, locale);
          return h('div', { class: 'c-home-queue-row', dataset: { reviewId: item.reviewId, workspaceId: item.workspaceId } }, [
            h('div', { class: 'c-home-queue-copy' }, [
              h('div', { class: 'c-home-queue-title-line' }, [
                h('span', { class: `c-pri c-${meta.tone[0]}`, text: meta.short }),
                h('strong', { text: item.title }),
              ]),
              h('small', {
                class: 'c-muted',
                text: `${item.projectName} · ${formatRelativeTime(item.updatedAt, locale)}`,
              }),
            ]),
            h('button', {
              class: 'c-btn c-sm',
              type: 'button',
              dataset: { openIssue: item.reviewId },
              text: en ? 'Verify' : '去验收',
              onclick: () => void openIssueItem(item),
            }),
          ]);
        }))
        : h('div', { class: 'c-home-inline-empty c-home-inline-empty-sm' }, [
          h('span', { text: en ? 'No cross-project issues awaiting verification.' : '当前暂无跨项目待验收问题。' }),
          h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            text: hasProjects ? (en ? 'Go to Workbench' : '前往工作台') : (en ? 'Open Project' : '打开项目'),
            onclick: () => (hasProjects ? void resumeLastReview() : navigate('/import')),
          }),
        ]),
    ]);

    const recentProjects = sortRecentProjects(overview.projects).slice(0, 4);
    const recentProjectsCard = h('section', { class: 'c-card c-home-chart-card c-home-recent-card', dataset: { homeRecentProjects: '' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('h3', { text: en ? 'Recently Opened Projects' : '最近打开的项目' }),
        h('div', { class: 'c-home-head-badges' }, [
          recentProjects.length === 0 ? renderNoDataTag(locale) : null,
          h('span', { class: 'c-muted', text: en ? `${s.projectsTotal} total` : `共 ${s.projectsTotal} 个` }),
        ]),
      ]),
      recentProjects.length
        ? h('div', { class: 'c-home-list-rows' }, recentProjects.map((project) => {
          const pending = project.draft + project.ai + project.review;
          return h('div', { class: 'c-home-recent-row', dataset: { workspaceId: project.workspaceId } }, [
            h('div', { class: 'c-home-recent-copy' }, [
              h('strong', { text: project.name }),
              h('small', {
                class: 'c-muted',
                text: `${formatRelativeTime(project.lastOpenedAt || project.updatedAt, locale)} · ${en ? `${pending} open` : `待处理 ${pending}`}`,
              }),
            ]),
            h('button', {
              class: 'c-btn c-sm',
              type: 'button',
              dataset: { openRecentProject: project.workspaceId },
              text: en ? 'Open' : '打开',
              onclick: () => void openProjectAndGo(project.workspaceId, '/workbench'),
            }),
          ]);
        }))
        : h('div', { class: 'c-home-inline-empty c-home-inline-empty-sm' }, [
          h('span', { text: en ? 'No recent projects yet' : '暂无最近项目' }),
          h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            text: en ? 'Open Project' : '打开项目',
            onclick: () => navigate('/import'),
          }),
        ]),
      h('div', { class: 'c-home-recent-foot' }, [renderServiceBadge(serviceStatus, locale)]),
    ]);

    const bottomGrid = h('div', { class: 'c-home-bottom-grid' }, [reviewQueueCard, recentProjectsCard]);

    return h('div', { class: 'c-home-stack', dataset: { homePanel: 'overview' } }, [
      showZeroBanner ? renderZeroProjectsBanner(locale) : null,
      kpiGrid,
      chartsGrid,
      bottomGrid,
    ]);
  };

  const renderInsightsBody = (locale, { showZeroBanner = false } = {}) => {
    const en = isEnglish(locale);
    const s = overview.summary;
    const hasProjects = s.projectsTotal > 0 || overview.projects.length > 0;
    const hasIssues = s.issuesTotal > 0;
    const passRate = hasIssues ? Math.round((s.passed / s.issuesTotal) * 100) : 0;
    const flowRate = s.flowsTotal > 0 ? Math.round((s.flowsPass / s.flowsTotal) * 100) : null;
    const streak = computeActiveStreak(overview.heatmap28d);
    const maxProjTotal = overview.projects.reduce((acc, p) => Math.max(acc, p.draft + p.ai + p.review + p.passed), 1);
    const trendSlice = (Array.isArray(overview.trend14d) ? overview.trend14d : []).slice(-currentRange);
    const trendHasData = trendSlice.some((item) => toNonNegInt(item.created) > 0 || toNonNegInt(item.passed) > 0);
    const heatmapHasData = overview.heatmap28d.some((item) => toNonNegInt(item.count) > 0);

    // Hero 健康横幅
    const heroHeadline = !hasIssues
      ? (!hasProjects
        ? (en ? 'Global close rate 0% · No project or review data yet' : '整体评审闭环率 0% · 暂无项目与评审数据')
        : (en
          ? `Global close rate 0% · ${s.projectsTotal} project${s.projectsTotal === 1 ? '' : 's'} registered`
          : `整体评审闭环率 0% · 已登记 ${s.projectsTotal} 个项目`))
      : en
        ? `Global close rate ${passRate}%${s.firstPassRate != null ? `, AI first-pass rate ${s.firstPassRate}%` : ''}`
        : `整体评审闭环率 ${passRate}%${s.firstPassRate != null ? `，AI 一次通过率 ${s.firstPassRate}%` : ''}`;

    const heroSummary = !hasIssues
      ? (!hasProjects
        ? (en
          ? 'No local projects are registered yet; all charts display a 0 baseline. Open a project to start collecting metrics.'
          : '当前尚未登记本地项目，所有图表均以 0 基线完整展示；点击「打开项目」开始评审后会自动汇聚指标。')
        : (en
          ? 'All projects currently have 0 recorded review issues. Open a workbench to annotate UI changes or record replay flows.'
          : '当前所有项目尚未记录评审问题，进入工作台标注界面问题或录制交互流程即可在这里跟踪交付效率。'))
      : en
        ? `${s.issuesTotal} issues recorded (${s.passed} passed)${s.avgCloseMinutes != null ? `, avg. close time ${formatDurationMinutes(s.avgCloseMinutes, locale)}` : ''}${flowRate != null ? `; replay pass rate ${flowRate}%` : ''}.`
        : `累计记录 ${s.issuesTotal} 条界面与交互问题（已通过 ${s.passed} 条）${s.avgCloseMinutes != null ? `，平均闭环耗时 ${formatDurationMinutes(s.avgCloseMinutes, locale)}` : ''}${flowRate != null ? `；核心交互流程回放通过率 ${flowRate}%` : ''}。`;

    const heroBanner = h('section', { class: 'c-card c-home-hero', dataset: { homeInsightsHero: '' } }, [
      h('div', { class: 'c-home-hero-left' }, [
        renderDonutChart(s, locale, tooltip, 124),
        h('div', { class: 'c-home-hero-copy' }, [
          h('div', { class: 'c-home-hero-pills' }, [
            h('span', { class: 'c-chip c-sage', text: en ? `Global · ${s.projectsTotal} projects` : `全项目汇总 · ${s.projectsTotal} 个项目` }),
            h('span', { class: 'c-chip c-clay', text: en ? `${s.readyForReview} awaiting review` : `${s.readyForReview} 条待你验收` }),
            !hasIssues ? renderNoDataTag(locale) : null,
          ]),
          h('h2', { text: heroHeadline }),
          h('p', { class: 'c-muted', text: heroSummary }),
        ]),
      ]),
      h('div', { class: 'c-home-hero-actions' }, hasProjects
        ? [
          h('button', {
            class: 'c-btn c-primary',
            type: 'button',
            text: en ? 'Resume Last Review' : '继续上次评审',
            onclick: () => void resumeLastReview(),
          }),
          h('button', {
            class: 'c-btn',
            type: 'button',
            text: en ? 'Open Project' : '打开项目',
            onclick: () => navigate('/import'),
          }),
        ]
        : [
          h('button', {
            class: 'c-btn c-primary',
            type: 'button',
            text: en ? 'Open Project' : '打开项目',
            onclick: () => navigate('/import'),
          }),
          h('button', {
            class: 'c-btn',
            type: 'button',
            text: en ? 'Go to Workbench' : '前往工作台',
            onclick: () => navigate('/workbench'),
          }),
        ]),
    ]);

    // 中上两栏：吞吐趋势 + 28天热力图
    const trendPanel = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'trend' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? `Global Review Throughput (Last ${currentRange}d)` : `全项目评审吞吐趋势（近 ${currentRange} 天）` }),
          h('p', { class: 'c-sub', text: en ? 'Convergence of newly created issues vs. passed reviews' : '新增问题（柱）与验收通过（线）的收敛关系' }),
        ]),
        h('div', { class: 'c-home-head-badges' }, [
          !trendHasData ? renderNoDataTag(locale) : null,
          h('div', { class: 'c-home-inline-legend' }, [
            h('span', {}, [h('i', { class: 'c-swatch-bar' }), en ? 'Created (Bar)' : '新增（柱）']),
            h('span', {}, [h('i', { class: 'c-swatch-line' }), en ? 'Passed (Line)' : '验收通过（线）']),
          ]),
        ]),
      ]),
      renderTrendChart(overview.trend14d, currentRange, locale, tooltip, 174),
    ]);

    const heatmapPanel = h('section', { class: 'c-card c-home-chart-card c-home-heat-card', dataset: { chart: 'heatmap' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? '28-Day Review Activity Heatmap' : '近 28 天评审活跃热力' }),
          h('p', { class: 'c-sub', text: en ? 'Total annotations, fixes, and verifications across projects' : '所有项目的标注、修复与验收总频次' }),
        ]),
        h('div', { class: 'c-home-head-badges' }, [
          !heatmapHasData ? renderNoDataTag(locale) : null,
          h('span', { class: 'c-home-streak', text: en ? `${streak}d streak` : `连续活跃 ${streak} 天` }),
        ]),
      ]),
      renderHeatmapGrid(overview.heatmap28d, locale, tooltip),
    ]);

    const topRow = h('div', { class: 'c-home-insights-top' }, [trendPanel, heatmapPanel]);

    // 中下三列：闭环耗时分布 + 项目负载排行 + 优先级收敛与流程回归
    const totalHist = overview.closeHistogram.reduce((acc, item) => acc + item.count, 0);
    const under30 = overview.closeHistogram
      .filter((item) => item.bucket === '<10m' || item.bucket === '10-30m')
      .reduce((acc, item) => acc + item.count, 0);
    const under30Pct = totalHist > 0 ? Math.round((under30 / totalHist) * 100) : null;

    const histogramCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'histogram' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? 'AI Collaboration Close-Time Distribution' : 'AI 协同闭环耗时分布' }),
          h('p', { class: 'c-sub', text: en ? 'Time from draft submission to manual approval' : '从提交标注到人工验收通过的耗时区间' }),
        ]),
        totalHist === 0 ? renderNoDataTag(locale) : null,
      ]),
      renderHistogramChart(overview.closeHistogram, locale, tooltip),
      totalHist > 0
        ? h('div', { class: 'c-home-hist-foot' }, [
          en ? 'Median ' : '中位数 ',
          h('strong', { text: formatDurationMinutes(s.medianCloseMinutes, locale) }),
          under30Pct != null
            ? (en ? ` · ${under30Pct}% closed within 30m` : ` · ${under30Pct}% 在 30 分钟内闭环`)
            : '',
        ])
        : h('div', { class: 'c-home-hist-foot', text: en ? 'Median — · No data' : '中位数 — · 暂无数据' }),
    ]);

    const loadRankingCard = h('section', { class: 'c-card c-home-chart-card', dataset: { chart: 'project-load' } }, [
      h('div', { class: 'c-home-card-head' }, [
        h('div', {}, [
          h('h3', { text: en ? 'Project Issue Load Ranking' : '各项目问题负载排行' }),
          h('p', { class: 'c-sub', text: en ? 'Click any project bar to open its workbench' : '点击项目条可直接进入该工作台' }),
        ]),
        (!overview.projects.length || !hasIssues) ? renderNoDataTag(locale) : null,
      ]),
      overview.projects.length
        ? h('div', { class: 'c-home-proj-bars' }, overview.projects.slice(0, 4).map((project) => {
          const pending = project.draft + project.ai + project.review;
          return h('button', {
            type: 'button',
            class: 'c-home-proj-bar-btn',
            dataset: { openProject: project.workspaceId },
            onclick: () => void openProjectAndGo(project.workspaceId, '/workbench'),
          }, [
            h('div', { class: 'c-home-proj-bar-top' }, [
              h('span', { class: 'c-home-proj-name', text: project.name }),
              h('span', { class: 'c-muted', text: en ? `${pending} open` : `待处理 ${pending}` }),
            ]),
            renderStackedBar(project, maxProjTotal, locale, tooltip),
          ]);
        }))
        : h('div', { class: 'c-home-inline-empty c-home-inline-empty-sm' }, [
          h('span', { text: en ? 'No project data yet' : '暂无项目数据' }),
          h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            text: en ? 'Open Project' : '打开项目',
            onclick: () => navigate('/import'),
          }),
        ]),
    ]);

    const qualityCard = h('section', { class: 'c-card c-home-chart-card c-home-quality-card', dataset: { chart: 'priority-convergence' } }, [
      h('div', {}, [
        h('div', { class: 'c-home-card-head' }, [
          h('div', {}, [
            h('h3', { text: en ? 'Flow Regression & Quality Metrics' : '流程回归与质量指标' }),
            h('p', { class: 'c-sub', text: en ? 'Core replay flows & priority closure progress' : '全项目核心交互流程与优先级收敛进度' }),
          ]),
          !hasIssues ? renderNoDataTag(locale) : null,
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
          text: en ? 'View All Flows →' : '查看全部流程 →',
          onclick: () => navigate('/flows'),
        }),
      ]),
    ]);

    const midRow = h('div', { class: 'c-home-insights-mid' }, [histogramCard, loadRankingCard, qualityCard]);

    // 底部快捷项目切换条 + 本机服务就绪状态
    const quickBar = h('section', { class: 'c-card c-home-quick-bar', dataset: { homeQuickSwitch: '' } }, [
      h('div', { class: 'c-home-quick-projects' }, [
        h('span', { class: 'c-home-quick-label', text: en ? 'Quick Switch:' : '快速切换项目：' }),
        ...(overview.projects.length
          ? overview.projects.slice(0, 4).map((project) => h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            dataset: { quickSwitchProject: project.workspaceId },
            onclick: () => void openProjectAndGo(project.workspaceId, '/workbench'),
          }, [
            project.name,
            project.review > 0
              ? h('span', { class: 'c-muted', text: en ? ` (${project.review} rev)` : ` (${project.review}待验)` })
              : null,
          ]))
          : [
            renderNoDataTag(locale),
            h('button', {
              class: 'c-btn c-sm',
              type: 'button',
              text: en ? 'Open Project' : '打开项目',
              onclick: () => navigate('/import'),
            }),
          ]),
      ]),
      renderServiceBadge(serviceStatus, locale),
    ]);

    return h('div', { class: 'c-home-stack', dataset: { homePanel: 'insights' } }, [
      showZeroBanner ? renderZeroProjectsBanner(locale) : null,
      heroBanner,
      topRow,
      midRow,
      quickBar,
    ]);
  };

  const render = () => {
    tooltip.hide();
    const locale = getLocale();
    page.dataset.homeView = currentView;
    page.dataset.homeRange = String(currentRange);

    const hasProjects = overview.summary.projectsTotal > 0 || overview.projects.length > 0;
    const showZeroBanner = loaded && !hasProjects;
    const body = h('div', { class: 'c-home-content' });

    if (!loaded && !hasProjects) {
      body.append(h('div', { class: 'c-home-loading' }, [
        h('div', { class: 'c-sk c-sk-card' }),
        h('div', { class: 'c-home-charts-grid' }, [
          h('div', { class: 'c-sk c-sk-card' }),
          h('div', { class: 'c-sk c-sk-card' }),
        ]),
      ]));
    } else if (currentView === 'insights') {
      body.append(renderInsightsBody(locale, { showZeroBanner }));
    } else {
      body.append(renderOverviewBody(locale, { showZeroBanner }));
    }

    page.replaceChildren(renderControlsBar(locale), body, tooltip.node);
  };

  const loadData = async () => {
    const seq = ++requestSeq;
    const [overviewResult, fallbackProjectsResult, serviceResult] = await Promise.all([
      (async () => {
        try {
          return await window.stonemarkDesktop?.getGlobalOverview?.();
        } catch {
          return null;
        }
      })(),
      (async () => {
        try {
          return await window.stonemarkDesktop?.listProjects?.();
        } catch {
          return [];
        }
      })(),
      (async () => {
        try {
          return await window.stonemarkDesktop?.getServiceStatus?.();
        } catch {
          return { ready: false };
        }
      })(),
    ]);
    if (seq !== requestSeq || (ctx.isCurrent && !ctx.isCurrent()) || ctx.signal?.aborted) return;
    overview = normalizeGlobalOverview(overviewResult, Array.isArray(fallbackProjectsResult) ? fallbackProjectsResult : []);
    serviceStatus = serviceResult || { ready: false };
    loaded = true;
    render();
  };

  render();

  const onIssuesUpdated = () => {
    void loadData();
  };
  window.addEventListener('stonemark:issues-updated', onIssuesUpdated);
  const unsubLocale = onLocaleChange(() => {
    if (ctx.isCurrent && !ctx.isCurrent()) return;
    render();
  });

  ctx.cleanup?.(() => {
    window.removeEventListener('stonemark:issues-updated', onIssuesUpdated);
    unsubLocale?.();
    tooltip.destroy();
  });

  await loadData();
}
