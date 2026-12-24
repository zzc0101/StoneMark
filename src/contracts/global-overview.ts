export type GlobalOverviewPriorityKey = 'high' | 'medium' | 'low';

export type GlobalOverviewCloseBucket = '<10m' | '10-30m' | '30-60m' | '1-3h' | '>3h';

export const GLOBAL_OVERVIEW_PRESET_DAYS = [7, 14, 30] as const;

export const GLOBAL_OVERVIEW_MAX_RANGE_DAYS = 365;

export type GlobalOverviewPresetDays = (typeof GLOBAL_OVERVIEW_PRESET_DAYS)[number];

export type GlobalOverviewRangeMode = '7d' | '14d' | '30d' | 'custom';

export interface GlobalOverviewRangeInput {
  days?: GlobalOverviewPresetDays;
  startDate?: string;
  endDate?: string;
}

export interface GlobalOverviewRange {
  mode: GlobalOverviewRangeMode;
  days: number;
  startDate: string;
  endDate: string;
}

export interface GlobalOverviewSummary {
  projectsTotal: number;
  projectsActive7d: number;
  issuesTotal: number;
  draftOrReturned: number;
  aiProcessing: number;
  readyForReview: number;
  passed: number;
  avgCloseMinutes: number | null;
  medianCloseMinutes: number | null;
  firstPassRate: number | null;
  flowsTotal: number;
  flowsPass: number;
  flowsFail: number;
  flowsUnrun: number;
}

export interface GlobalOverviewPriorityStat {
  key: GlobalOverviewPriorityKey;
  total: number;
  open: number;
}

export interface GlobalOverviewProjectStat {
  workspaceId: string;
  name: string;
  directory: string;
  lastOpenedAt: string | null;
  updatedAt: string | null;
  draft: number;
  ai: number;
  review: number;
  passed: number;
  total: number;
  highOpen: number;
  flowsPass: number;
  flowsTotal: number;
}

export interface GlobalOverviewTrendPoint {
  date: string;
  created: number;
  passed: number;
}

export interface GlobalOverviewHeatmapPoint {
  date: string;
  count: number;
}

export interface GlobalOverviewCloseHistogramBucket {
  bucket: GlobalOverviewCloseBucket;
  count: number;
}

export interface GlobalOverviewReviewQueueItem {
  workspaceId: string;
  projectName: string;
  reviewId: string;
  batchId: string | null;
  title: string;
  priority: GlobalOverviewPriorityKey;
  updatedAt: string;
}

export interface GlobalOverview {
  generatedAt: string;
  summary: GlobalOverviewSummary;
  priorities: Array<GlobalOverviewPriorityStat>;
  projects: Array<GlobalOverviewProjectStat>;
  trend14d: Array<GlobalOverviewTrendPoint>;
  range?: GlobalOverviewRange;
  trend?: Array<GlobalOverviewTrendPoint>;
  heatmap28d: Array<GlobalOverviewHeatmapPoint>;
  closeHistogram: Array<GlobalOverviewCloseHistogramBucket>;
  reviewQueue: Array<GlobalOverviewReviewQueueItem>;
}

export const GLOBAL_OVERVIEW_PRIORITY_KEYS: readonly GlobalOverviewPriorityKey[] = ['high', 'medium', 'low'];

export const GLOBAL_OVERVIEW_CLOSE_BUCKETS: readonly GlobalOverviewCloseBucket[] = ['<10m', '10-30m', '30-60m', '1-3h', '>3h'];

export const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function buildLocalDateWindow(days: number, now: Date = new Date()): string[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dates: string[] = [];
  for (let offset = -(days - 1); offset <= 0; offset += 1) {
    dates.push(formatLocalDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset)));
  }
  return dates;
}

const LOCAL_DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseLocalDateKeyString(value: string): Date | null {
  if (typeof value !== 'string') return null;
  const match = LOCAL_DATE_KEY_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

export function diffLocalDateKeyDays(startDate: string, endDate: string): number | null {
  const start = parseLocalDateKeyString(startDate);
  const end = parseLocalDateKeyString(endDate);
  if (!start || !end) return null;
  const startUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((endUtc - startUtc) / 86_400_000) + 1;
}

export function buildLocalDateRange(startDate: string, endDate: string): string[] {
  const start = parseLocalDateKeyString(startDate);
  const days = diffLocalDateKeyDays(startDate, endDate);
  if (!start || days === null || days < 1) {
    throw new Error('无效的日期范围');
  }
  const dates: string[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    dates.push(formatLocalDateKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset)));
  }
  return dates;
}

export function parseGlobalOverviewRangeInput(raw: unknown): GlobalOverviewRangeInput | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('统计日期范围参数必须是对象');
  }
  const record = raw as Record<string, unknown>;
  const allowedKeys = new Set(['days', 'startDate', 'endDate']);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`统计日期范围包含不支持的参数：${key}`);
    }
  }

  const rawDays = record.days;
  const rawStart = record.startDate;
  const rawEnd = record.endDate;

  let days: GlobalOverviewPresetDays | undefined;
  if (rawDays !== undefined) {
    if (typeof rawDays !== 'number' || !(GLOBAL_OVERVIEW_PRESET_DAYS as readonly number[]).includes(rawDays)) {
      throw new Error('统计周期仅支持 7、14 或 30 天');
    }
    days = rawDays as GlobalOverviewPresetDays;
  }

  const hasCustom = rawStart !== undefined || rawEnd !== undefined;
  if (hasCustom) {
    if (typeof rawStart !== 'string' || typeof rawEnd !== 'string' || !rawStart || !rawEnd) {
      throw new Error('自定义日期范围必须同时提供开始日期和结束日期（YYYY-MM-DD）');
    }
    if (!parseLocalDateKeyString(rawStart) || !parseLocalDateKeyString(rawEnd)) {
      throw new Error('日期格式无效，请使用合法的 YYYY-MM-DD 日期');
    }
    if (rawStart > rawEnd) {
      throw new Error('开始日期不能晚于结束日期');
    }
    const spanDays = diffLocalDateKeyDays(rawStart, rawEnd);
    if (spanDays === null || spanDays < 1) {
      throw new Error('无效的日期范围');
    }
    if (spanDays > GLOBAL_OVERVIEW_MAX_RANGE_DAYS) {
      throw new Error(`自定义日期范围跨度不能超过 ${GLOBAL_OVERVIEW_MAX_RANGE_DAYS} 天`);
    }
    return { startDate: rawStart, endDate: rawEnd };
  }

  if (days !== undefined) {
    return { days };
  }
  return undefined;
}

export function resolveGlobalOverviewRange(
  input?: GlobalOverviewRangeInput | null,
  now: Date = new Date(),
): { range: GlobalOverviewRange; dates: string[] } {
  const parsed = parseGlobalOverviewRangeInput(input);
  if (parsed?.startDate && parsed?.endDate) {
    const dates = buildLocalDateRange(parsed.startDate, parsed.endDate);
    return {
      range: {
        mode: 'custom',
        days: dates.length,
        startDate: parsed.startDate,
        endDate: parsed.endDate,
      },
      dates,
    };
  }
  const days: GlobalOverviewPresetDays = parsed?.days ?? 14;
  const dates = buildLocalDateWindow(days, now);
  return {
    range: {
      mode: `${days}d`,
      days,
      startDate: dates[0]!,
      endDate: dates[dates.length - 1]!,
    },
    dates,
  };
}

export function compareGlobalOverviewProjects(
  left: GlobalOverviewProjectStat,
  right: GlobalOverviewProjectStat,
): number {
  const leftOpen = left.total - left.passed;
  const rightOpen = right.total - right.passed;
  if (rightOpen !== leftOpen) return rightOpen - leftOpen;
  if (right.total !== left.total) return right.total - left.total;

  const leftOpened = parseTimestampMs(left.lastOpenedAt);
  const rightOpened = parseTimestampMs(right.lastOpenedAt);
  if (rightOpened !== leftOpened) return rightOpened - leftOpened;

  const leftUpdated = parseTimestampMs(left.updatedAt);
  const rightUpdated = parseTimestampMs(right.updatedAt);
  if (rightUpdated !== leftUpdated) return rightUpdated - leftUpdated;

  return left.name.localeCompare(right.name) || left.workspaceId.localeCompare(right.workspaceId);
}

export function isProjectActiveWithin7d(
  project: Pick<GlobalOverviewProjectStat, 'lastOpenedAt' | 'updatedAt'>,
  nowMs: number,
): boolean {
  const cutoff = nowMs - ACTIVE_WINDOW_MS;
  const openedMs = parseTimestampMs(project.lastOpenedAt);
  if (openedMs >= cutoff) return true;
  const updatedMs = parseTimestampMs(project.updatedAt);
  return updatedMs >= cutoff;
}

export function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function createEmptyGlobalOverview(
  now: Date = new Date(),
  rangeInput?: GlobalOverviewRangeInput,
): GlobalOverview {
  const { range, dates } = resolveGlobalOverviewRange(rangeInput, now);
  return {
    generatedAt: now.toISOString(),
    summary: {
      projectsTotal: 0,
      projectsActive7d: 0,
      issuesTotal: 0,
      draftOrReturned: 0,
      aiProcessing: 0,
      readyForReview: 0,
      passed: 0,
      avgCloseMinutes: null,
      medianCloseMinutes: null,
      firstPassRate: null,
      flowsTotal: 0,
      flowsPass: 0,
      flowsFail: 0,
      flowsUnrun: 0,
    },
    priorities: GLOBAL_OVERVIEW_PRIORITY_KEYS.map((key) => ({ key, total: 0, open: 0 })),
    projects: [],
    trend14d: buildLocalDateWindow(14, now).map((date) => ({ date, created: 0, passed: 0 })),
    range,
    trend: dates.map((date) => ({ date, created: 0, passed: 0 })),
    heatmap28d: buildLocalDateWindow(28, now).map((date) => ({ date, count: 0 })),
    closeHistogram: GLOBAL_OVERVIEW_CLOSE_BUCKETS.map((bucket) => ({ bucket, count: 0 })),
    reviewQueue: [],
  };
}
