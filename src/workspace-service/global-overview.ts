import { lstat, readFile, realpath } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateProject } from '../contracts/index.js';
import {
  buildLocalDateWindow,
  compareGlobalOverviewProjects,
  createEmptyGlobalOverview,
  formatLocalDateKey,
  GLOBAL_OVERVIEW_CLOSE_BUCKETS,
  GLOBAL_OVERVIEW_PRIORITY_KEYS,
  isProjectActiveWithin7d,
  parseTimestampMs,
  resolveGlobalOverviewRange,
  type GlobalOverview,
  type GlobalOverviewCloseBucket,
  type GlobalOverviewPriorityKey,
  type GlobalOverviewProjectStat,
  type GlobalOverviewRangeInput,
  type GlobalOverviewReviewQueueItem,
} from '../contracts/global-overview.js';
import type { WorkspaceLifecycle } from '../contracts/project-index.js';
import { reviewStatusSchema, type ReviewStatus } from '../contracts/review-feedback.js';
import { normalizeSystemRootPath } from './management-key.js';

export interface GlobalOverviewWorkspaceEntry {
  workspaceId: string;
  directory: string;
  identity?: string;
  projectId: string;
  lifecycle: WorkspaceLifecycle;
  lastOpenedAt?: string | null;
  fallbackName?: string;
}

export interface GlobalOverviewOptions {
  now?: Date;
  range?: GlobalOverviewRangeInput;
  verifyDirectoryIdentity?: (
    directory: string,
    expectedIdentity: string,
    stat?: BigIntStats,
  ) => Promise<boolean>;
}

const DRAFT_OR_RETURNED_STATUSES = new Set<ReviewStatus>([
  'draft',
  'returned',
  'needsRelocation',
  'continuable',
]);

const AI_PROCESSING_STATUSES = new Set<ReviewStatus>([
  'unclaimed',
  'processing',
  'waitingRevision',
]);

const REVIEW_QUEUE_LIMIT = 12;

interface ParsedIssueRecord {
  reviewId: string;
  status: ReviewStatus;
  batchId: string | null;
  title: string;
  priority: GlobalOverviewPriorityKey;
  createdAt: string | null;
  updatedAt: string | null;
}

interface SingleProjectAggregation {
  project: GlobalOverviewProjectStat;
  flowsFail: number;
  flowsUnrun: number;
  priorities: Record<GlobalOverviewPriorityKey, { total: number; open: number }>;
  closeDurationsMinutes: number[];
  passedCount: number;
  firstPassCount: number;
  trendCreatedDates: string[];
  trendPassedDates: string[];
  heatmapDates: string[];
  reviewQueue: GlobalOverviewReviewQueueItem[];
}

export function mapSeverityToPriority(severity: unknown): GlobalOverviewPriorityKey {
  if (severity === 'blocking' || severity === 'high') return 'high';
  if (severity === 'low') return 'low';
  return 'medium';
}

export function resolveCloseDurationBucket(minutes: number): GlobalOverviewCloseBucket {
  if (minutes < 10) return '<10m';
  if (minutes < 30) return '10-30m';
  if (minutes < 60) return '30-60m';
  if (minutes < 180) return '1-3h';
  return '>3h';
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function parseLocalDateKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return formatLocalDateKey(new Date(ms));
}

function pickLatestIso(current: string | null, candidate: string | null | undefined): string | null {
  if (!candidate) return current;
  const candidateMs = Date.parse(candidate);
  if (!Number.isFinite(candidateMs)) return current;
  if (!current) return candidate;
  const currentMs = Date.parse(current);
  if (!Number.isFinite(currentMs) || candidateMs > currentMs) return candidate;
  return current;
}

function extractDraftMeta(
  draftObject: Record<string, unknown> | null,
  fallbackId: string,
): { title: string; priority: GlobalOverviewPriorityKey; createdAt: string | null } {
  const fields = draftObject?.fields;
  const fieldRecord = fields && typeof fields === 'object' && !Array.isArray(fields)
    ? fields as Record<string, unknown>
    : null;
  const expected = typeof fieldRecord?.expected === 'string' ? fieldRecord.expected.trim() : '';
  const createdAt = typeof draftObject?.createdAt === 'string' ? draftObject.createdAt : null;
  return {
    title: expected || fallbackId,
    priority: mapSeverityToPriority(fieldRecord?.severity),
    createdAt,
  };
}

function emptyProjectAggregation(
  entry: GlobalOverviewWorkspaceEntry,
  name: string,
): SingleProjectAggregation {
  return {
    project: {
      workspaceId: entry.workspaceId,
      name,
      directory: entry.directory,
      lastOpenedAt: entry.lastOpenedAt ?? null,
      updatedAt: null,
      draft: 0,
      ai: 0,
      review: 0,
      passed: 0,
      total: 0,
      highOpen: 0,
      flowsPass: 0,
      flowsTotal: 0,
    },
    flowsFail: 0,
    flowsUnrun: 0,
    priorities: {
      high: { total: 0, open: 0 },
      medium: { total: 0, open: 0 },
      low: { total: 0, open: 0 },
    },
    closeDurationsMinutes: [],
    passedCount: 0,
    firstPassCount: 0,
    trendCreatedDates: [],
    trendPassedDates: [],
    heatmapDates: [],
    reviewQueue: [],
  };
}

async function verifyRealDirectory(directory: string): Promise<{ absolute: string; stat: BigIntStats } | null> {
  try {
    const absolute = normalizeSystemRootPath(directory);
    const stat = await lstat(absolute, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    if (await realpath(absolute) !== absolute) return null;
    return { absolute, stat };
  } catch {
    return null;
  }
}

async function readManifestProjectName(
  verifiedRoot: string,
  expectedProjectId: string,
): Promise<string | null> {
  try {
    const manifestPath = path.join(verifiedRoot, 'stonemark.project.json');
    const manifestStat = await lstat(manifestPath);
    if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || await realpath(manifestPath) !== manifestPath) {
      return null;
    }
    const text = (await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, '');
    const parsed: unknown = JSON.parse(text);
    const project = validateProject(parsed);
    if (project.projectId === expectedProjectId && project.name.trim()) {
      return project.name.trim();
    }
    return null;
  } catch {
    return null;
  }
}

async function verifySafeSqliteFile(dbPath: string): Promise<boolean> {
  try {
    const stat = await lstat(dbPath);
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(dbPath) !== dbPath) {
      return false;
    }
    for (const suffix of ['-journal', '-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`;
      const sidecarStat = await lstat(sidecar).catch((cause) => {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw cause;
      });
      if (sidecarStat && (!sidecarStat.isFile() || sidecarStat.isSymbolicLink() || await realpath(sidecar) !== sidecar)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function readIssuesFromDatabase(db: DatabaseSync, tables: Set<string>): ParsedIssueRecord[] {
  const hasDrafts = tables.has('review_drafts');
  const hasIssues = tables.has('review_issues');
  const records: ParsedIssueRecord[] = [];

  if (hasDrafts && hasIssues) {
    type JoinedRow = {
      review_id: string;
      draft_payload: string;
      draft_created_at: string;
      draft_updated_at: string;
      issue_payload: string | null;
      status: string | null;
      batch_id: string | null;
      issue_updated_at: string | null;
    };
    const joinedRows = db.prepare(`
      SELECT
        d.review_id,
        d.payload AS draft_payload,
        d.created_at AS draft_created_at,
        d.updated_at AS draft_updated_at,
        i.payload AS issue_payload,
        i.status,
        i.batch_id,
        i.updated_at AS issue_updated_at
      FROM review_drafts d
      LEFT JOIN review_issues i ON i.review_id = d.review_id
    `).all() as JoinedRow[];

    for (const row of joinedRows) {
      const parsedStatus = row.status ? reviewStatusSchema.safeParse(row.status) : null;
      const status: ReviewStatus = parsedStatus?.success ? parsedStatus.data : 'draft';
      const draftObj = parseJsonObject(row.draft_payload);
      const issueObj = parseJsonObject(row.issue_payload);
      const issueDraftObj = issueObj?.draft && typeof issueObj.draft === 'object' && !Array.isArray(issueObj.draft)
        ? issueObj.draft as Record<string, unknown>
        : null;

      // 与 WorkspaceDatabase.listReviewIssues 保持一致：
      // 草稿/退回/待重定位状态展示最新草稿内容与草稿更新时间，其它状态使用 issue 快照。
      const useLatestDraft = !row.status || status === 'returned' || status === 'needsRelocation';
      const effectiveDraft = useLatestDraft ? (draftObj ?? issueDraftObj) : (issueDraftObj ?? draftObj);
      const meta = extractDraftMeta(effectiveDraft, row.review_id);
      const updatedAt = useLatestDraft
        ? row.draft_updated_at
        : (row.issue_updated_at ?? row.draft_updated_at);

      records.push({
        reviewId: row.review_id,
        status,
        batchId: row.batch_id ?? null,
        title: meta.title,
        priority: meta.priority,
        createdAt: row.draft_created_at || meta.createdAt || updatedAt,
        updatedAt,
      });
    }

    // 兜底：若存在未在 review_drafts 中保留的孤立 review_issues 记录，一并纳入避免漏统计。
    type OrphanIssueRow = {
      review_id: string;
      issue_payload: string;
      status: string;
      batch_id: string | null;
      issue_updated_at: string;
    };
    const orphanRows = db.prepare(`
      SELECT
        i.review_id,
        i.payload AS issue_payload,
        i.status,
        i.batch_id,
        i.updated_at AS issue_updated_at
      FROM review_issues i
      WHERE NOT EXISTS (SELECT 1 FROM review_drafts d WHERE d.review_id = i.review_id)
    `).all() as OrphanIssueRow[];

    for (const row of orphanRows) {
      const parsedStatus = reviewStatusSchema.safeParse(row.status);
      const status: ReviewStatus = parsedStatus.success ? parsedStatus.data : 'draft';
      const issueObj = parseJsonObject(row.issue_payload);
      const issueDraftObj = issueObj?.draft && typeof issueObj.draft === 'object' && !Array.isArray(issueObj.draft)
        ? issueObj.draft as Record<string, unknown>
        : null;
      const meta = extractDraftMeta(issueDraftObj, row.review_id);
      records.push({
        reviewId: row.review_id,
        status,
        batchId: row.batch_id ?? null,
        title: meta.title,
        priority: meta.priority,
        createdAt: meta.createdAt || row.issue_updated_at,
        updatedAt: row.issue_updated_at,
      });
    }
    return records;
  }

  if (hasDrafts) {
    const draftRows = db.prepare(
      'SELECT review_id, payload, created_at, updated_at FROM review_drafts',
    ).all() as Array<{ review_id: string; payload: string; created_at: string; updated_at: string }>;
    for (const row of draftRows) {
      const meta = extractDraftMeta(parseJsonObject(row.payload), row.review_id);
      records.push({
        reviewId: row.review_id,
        status: 'draft',
        batchId: null,
        title: meta.title,
        priority: meta.priority,
        createdAt: row.created_at || meta.createdAt || row.updated_at,
        updatedAt: row.updated_at,
      });
    }
    return records;
  }

  if (hasIssues) {
    const issueRows = db.prepare(
      'SELECT review_id, payload, status, batch_id, updated_at FROM review_issues',
    ).all() as Array<{ review_id: string; payload: string; status: string; batch_id: string | null; updated_at: string }>;
    for (const row of issueRows) {
      const parsedStatus = reviewStatusSchema.safeParse(row.status);
      const status: ReviewStatus = parsedStatus.success ? parsedStatus.data : 'draft';
      const issueObj = parseJsonObject(row.payload);
      const issueDraftObj = issueObj?.draft && typeof issueObj.draft === 'object' && !Array.isArray(issueObj.draft)
        ? issueObj.draft as Record<string, unknown>
        : null;
      const meta = extractDraftMeta(issueDraftObj, row.review_id);
      records.push({
        reviewId: row.review_id,
        status,
        batchId: row.batch_id ?? null,
        title: meta.title,
        priority: meta.priority,
        createdAt: meta.createdAt || row.updated_at,
        updatedAt: row.updated_at,
      });
    }
  }

  return records;
}

async function collectSingleProject(
  entry: GlobalOverviewWorkspaceEntry,
  options: GlobalOverviewOptions,
): Promise<SingleProjectAggregation> {
  let resolvedName = entry.fallbackName?.trim() || entry.projectId;
  let hasAuthoritativeName = false;

  const dir = await verifyRealDirectory(entry.directory);
  if (!dir) {
    return emptyProjectAggregation(entry, resolvedName);
  }
  if (entry.identity) {
    if (options.verifyDirectoryIdentity) {
      const valid = await options.verifyDirectoryIdentity(dir.absolute, entry.identity, dir.stat).catch(() => false);
      if (!valid) return emptyProjectAggregation(entry, resolvedName);
    } else if (process.platform !== 'win32' && `${dir.stat.dev}:${dir.stat.ino}` !== entry.identity) {
      return emptyProjectAggregation(entry, resolvedName);
    }
  }

  const manifestName = await readManifestProjectName(dir.absolute, entry.projectId);
  if (manifestName) {
    resolvedName = manifestName;
    hasAuthoritativeName = true;
  }

  const storageDir = await verifyRealDirectory(path.join(dir.absolute, '.stonemark'));
  if (!storageDir) {
    return emptyProjectAggregation(entry, resolvedName);
  }

  const dbPath = path.join(storageDir.absolute, 'reviews.sqlite3');
  if (!await verifySafeSqliteFile(dbPath)) {
    return emptyProjectAggregation(entry, resolvedName);
  }

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return emptyProjectAggregation(entry, resolvedName);
  }

  try {
    db.exec('PRAGMA busy_timeout = 3000;');
    const tableRows = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all() as Array<{ name: string }>;
    const tables = new Set(tableRows.map((row) => row.name));

    if (!tables.has('workspace_meta')) {
      return emptyProjectAggregation(entry, resolvedName);
    }
    const meta = db.prepare('SELECT workspace_id FROM workspace_meta LIMIT 1').get() as { workspace_id?: string } | undefined;
    if (meta?.workspace_id !== entry.workspaceId) {
      return emptyProjectAggregation(entry, resolvedName);
    }

    let latestUpdatedAt: string | null = null;

    if (tables.has('revisions')) {
      const latestRev = db.prepare(
        'SELECT created_at, project_json FROM revisions ORDER BY CAST(SUBSTR(revision_id, 2) AS INTEGER) DESC LIMIT 1',
      ).get() as { created_at?: string; project_json?: string } | undefined;
      if (latestRev?.created_at) {
        latestUpdatedAt = pickLatestIso(latestUpdatedAt, latestRev.created_at);
      }
      if (!hasAuthoritativeName && latestRev?.project_json) {
        const revProject = parseJsonObject(latestRev.project_json);
        if (
          revProject?.projectId === entry.projectId
          && typeof revProject.name === 'string'
          && revProject.name.trim()
        ) {
          resolvedName = revProject.name.trim();
        }
      }
    }

    const result = emptyProjectAggregation(entry, resolvedName);

    const returnedReviewIds = new Set<string>();
    const lastPassedAtByReviewId = new Map<string, string>();
    if (tables.has('feedback_events')) {
      const eventRows = db.prepare(
        'SELECT review_id, at, kind FROM feedback_events ORDER BY sequence ASC',
      ).all() as Array<{ review_id: string; at: string; kind: string }>;
      for (const event of eventRows) {
        latestUpdatedAt = pickLatestIso(latestUpdatedAt, event.at);
        const eventDay = parseLocalDateKey(event.at);
        if (eventDay) result.heatmapDates.push(eventDay);
        if (event.kind === 'returned') {
          returnedReviewIds.add(event.review_id);
        } else if (event.kind === 'passed') {
          const prev = lastPassedAtByReviewId.get(event.review_id) ?? null;
          const latest = pickLatestIso(prev, event.at);
          if (latest) lastPassedAtByReviewId.set(event.review_id, latest);
        }
      }
    }

    const issues = readIssuesFromDatabase(db, tables);
    for (const issue of issues) {
      result.project.total += 1;
      latestUpdatedAt = pickLatestIso(latestUpdatedAt, issue.createdAt);
      latestUpdatedAt = pickLatestIso(latestUpdatedAt, issue.updatedAt);

      result.priorities[issue.priority].total += 1;
      if (issue.status !== 'passed') {
        result.priorities[issue.priority].open += 1;
        if (issue.priority === 'high') {
          result.project.highOpen += 1;
        }
      }

      if (DRAFT_OR_RETURNED_STATUSES.has(issue.status)) {
        result.project.draft += 1;
      } else if (AI_PROCESSING_STATUSES.has(issue.status)) {
        result.project.ai += 1;
      } else if (issue.status === 'readyForReview') {
        result.project.review += 1;
        result.reviewQueue.push({
          workspaceId: entry.workspaceId,
          projectName: resolvedName,
          reviewId: issue.reviewId,
          batchId: issue.batchId,
          title: issue.title,
          priority: issue.priority,
          updatedAt: issue.updatedAt ?? issue.createdAt ?? new Date(0).toISOString(),
        });
      } else if (issue.status === 'passed') {
        result.project.passed += 1;
        result.passedCount += 1;
        if (!returnedReviewIds.has(issue.reviewId)) {
          result.firstPassCount += 1;
        }
        const passedAt = lastPassedAtByReviewId.get(issue.reviewId) ?? issue.updatedAt;
        const passedDay = parseLocalDateKey(passedAt);
        if (passedDay) result.trendPassedDates.push(passedDay);

        const createdMs = parseTimestampMs(issue.createdAt);
        const passedMs = parseTimestampMs(passedAt);
        if (Number.isFinite(createdMs) && Number.isFinite(passedMs) && passedMs >= createdMs) {
          result.closeDurationsMinutes.push((passedMs - createdMs) / 60_000);
        }
      }

      const createdDay = parseLocalDateKey(issue.createdAt);
      if (createdDay) {
        result.trendCreatedDates.push(createdDay);
        result.heatmapDates.push(createdDay);
      }
      if (issue.updatedAt && issue.updatedAt !== issue.createdAt) {
        const updatedDay = parseLocalDateKey(issue.updatedAt);
        if (updatedDay) result.heatmapDates.push(updatedDay);
      }
    }

    if (tables.has('recorded_flows')) {
      const flowRows = db.prepare(
        'SELECT flow_id, updated_at FROM recorded_flows',
      ).all() as Array<{ flow_id: string; updated_at: string }>;
      const latestRunByFlow = new Map<string, string>();
      if (tables.has('replay_runs')) {
        const runRows = db.prepare(
          'SELECT flow_id, status, updated_at FROM replay_runs ORDER BY updated_at DESC, run_id ASC',
        ).all() as Array<{ flow_id: string; status: string; updated_at: string }>;
        for (const run of runRows) {
          latestUpdatedAt = pickLatestIso(latestUpdatedAt, run.updated_at);
          if (!latestRunByFlow.has(run.flow_id)) {
            latestRunByFlow.set(run.flow_id, run.status);
          }
        }
      }

      result.project.flowsTotal = flowRows.length;
      for (const flow of flowRows) {
        latestUpdatedAt = pickLatestIso(latestUpdatedAt, flow.updated_at);
        const lastStatus = latestRunByFlow.get(flow.flow_id);
        if (lastStatus === 'passed') {
          result.project.flowsPass += 1;
        } else if (lastStatus === 'failed') {
          result.flowsFail += 1;
        } else {
          result.flowsUnrun += 1;
        }
      }
    }

    result.project.updatedAt = latestUpdatedAt;
    return result;
  } catch {
    return emptyProjectAggregation(entry, resolvedName);
  } finally {
    try {
      db.close();
    } catch {
      // 忽略关闭只读句柄时的次级异常
    }
  }
}

export async function buildGlobalOverview(
  entries: readonly GlobalOverviewWorkspaceEntry[],
  options: GlobalOverviewOptions = {},
): Promise<GlobalOverview> {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const { range, dates } = resolveGlobalOverviewRange(options.range, now);
  const activeEntries = entries.filter((entry) => entry.lifecycle === 'active');

  if (activeEntries.length === 0) {
    return createEmptyGlobalOverview(now, options.range);
  }

  const results = await Promise.all(
    activeEntries.map((entry) => collectSingleProject(entry, options)),
  );

  const trend14d = buildLocalDateWindow(14, now).map((date) => ({ date, created: 0, passed: 0 }));
  const trend14dMap = new Map(trend14d.map((point) => [point.date, point]));

  const trend = dates.map((date) => ({ date, created: 0, passed: 0 }));
  const trendMap = new Map(trend.map((point) => [point.date, point]));

  const heatmap28d = buildLocalDateWindow(28, now).map((date) => ({ date, count: 0 }));
  const heatmapMap = new Map(heatmap28d.map((point) => [point.date, point]));

  const histogramMap = new Map<GlobalOverviewCloseBucket, number>(
    GLOBAL_OVERVIEW_CLOSE_BUCKETS.map((bucket) => [bucket, 0]),
  );

  const priorityMap = new Map<GlobalOverviewPriorityKey, { total: number; open: number }>(
    GLOBAL_OVERVIEW_PRIORITY_KEYS.map((key) => [key, { total: 0, open: 0 }]),
  );

  let projectsActive7d = 0;
  let issuesTotal = 0;
  let draftOrReturned = 0;
  let aiProcessing = 0;
  let readyForReview = 0;
  let passed = 0;
  let passedCount = 0;
  let firstPassCount = 0;
  let flowsTotal = 0;
  let flowsPass = 0;
  let flowsFail = 0;
  let flowsUnrun = 0;
  const allCloseMinutes: number[] = [];
  const allReviewQueue: GlobalOverviewReviewQueueItem[] = [];
  const projects: GlobalOverviewProjectStat[] = [];

  for (const item of results) {
    projects.push(item.project);
    if (isProjectActiveWithin7d(item.project, nowMs)) {
      projectsActive7d += 1;
    }

    issuesTotal += item.project.total;
    draftOrReturned += item.project.draft;
    aiProcessing += item.project.ai;
    readyForReview += item.project.review;
    passed += item.project.passed;

    passedCount += item.passedCount;
    firstPassCount += item.firstPassCount;

    flowsTotal += item.project.flowsTotal;
    flowsPass += item.project.flowsPass;
    flowsFail += item.flowsFail;
    flowsUnrun += item.flowsUnrun;

    for (const key of GLOBAL_OVERVIEW_PRIORITY_KEYS) {
      const target = priorityMap.get(key)!;
      target.total += item.priorities[key].total;
      target.open += item.priorities[key].open;
    }

    for (const minutes of item.closeDurationsMinutes) {
      allCloseMinutes.push(minutes);
      const bucket = resolveCloseDurationBucket(minutes);
      histogramMap.set(bucket, (histogramMap.get(bucket) ?? 0) + 1);
    }

    for (const date of item.trendCreatedDates) {
      const point14d = trend14dMap.get(date);
      if (point14d) point14d.created += 1;
      const point = trendMap.get(date);
      if (point) point.created += 1;
    }

    for (const date of item.trendPassedDates) {
      const point14d = trend14dMap.get(date);
      if (point14d) point14d.passed += 1;
      const point = trendMap.get(date);
      if (point) point.passed += 1;
    }

    for (const date of item.heatmapDates) {
      const point = heatmapMap.get(date);
      if (point) point.count += 1;
    }

    allReviewQueue.push(...item.reviewQueue);
  }

  projects.sort(compareGlobalOverviewProjects);

  allReviewQueue.sort((left, right) => {
    const rightMs = parseTimestampMs(right.updatedAt);
    const leftMs = parseTimestampMs(left.updatedAt);
    if (rightMs !== leftMs) return rightMs - leftMs;
    return right.updatedAt.localeCompare(left.updatedAt)
      || left.workspaceId.localeCompare(right.workspaceId)
      || left.reviewId.localeCompare(right.reviewId);
  });

  let avgCloseMinutes: number | null = null;
  let medianCloseMinutes: number | null = null;
  if (allCloseMinutes.length > 0) {
    const sum = allCloseMinutes.reduce((acc, value) => acc + value, 0);
    avgCloseMinutes = Math.round(sum / allCloseMinutes.length);
    const sorted = [...allCloseMinutes].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianRaw = sorted.length % 2 === 1
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
    medianCloseMinutes = Math.round(medianRaw);
  }

  const firstPassRate = passedCount > 0
    ? Math.round((firstPassCount / passedCount) * 100)
    : null;

  return {
    generatedAt: now.toISOString(),
    summary: {
      projectsTotal: activeEntries.length,
      projectsActive7d,
      issuesTotal,
      draftOrReturned,
      aiProcessing,
      readyForReview,
      passed,
      avgCloseMinutes,
      medianCloseMinutes,
      firstPassRate,
      flowsTotal,
      flowsPass,
      flowsFail,
      flowsUnrun,
    },
    priorities: GLOBAL_OVERVIEW_PRIORITY_KEYS.map((key) => {
      const stat = priorityMap.get(key)!;
      return { key, total: stat.total, open: stat.open };
    }),
    projects,
    trend14d,
    range,
    trend,
    heatmap28d,
    closeHistogram: GLOBAL_OVERVIEW_CLOSE_BUCKETS.map((bucket) => ({
      bucket,
      count: histogramMap.get(bucket) ?? 0,
    })),
    reviewQueue: allReviewQueue.slice(0, REVIEW_QUEUE_LIMIT),
  };
}
