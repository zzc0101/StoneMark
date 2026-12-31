import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { batchAttemptSchema, reviewBatchSchema, demoBaselineSchema, pathSchema, projectPagePath, validateProject, type BatchAttempt, type ReviewBatch, type DemoBaseline, type Project } from '../contracts/index.js';
import type { FrozenRevision, RevisionChange, RevisionDraft, RevisionFile, RevisionSummary, RevisionChanges } from '../contracts/revisions.js';
import { deleteReviewDraftsInputSchema, reviewDraftPayloadSchema, type DeleteReviewDraftsResult, type ReviewDraft, type ReviewDraftPayload, type ReviewDraftPage } from '../contracts/review-drafts.js';
import { firstMatchingRevision, fixReportSchema, reviewSubmitSchema, type FixReport, type ReviewSubmit } from '../contracts/index.js';
import { archivePassedIssuesInputSchema, createFeedbackBatchInputSchema, feedbackCommentSchema, feedbackDecisionSchema, feedbackReasonSchema, reviewStatusSchema, type ArchivePassedIssuesResult, type CreateFeedbackBatchInput, type FeedbackBatch, type FeedbackBatchPage, type ReviewIssue, type ReviewIssueDetail, type ReviewIssuePage, type ReviewStatus } from '../contracts/review-feedback.js';
import { recordedFlowPayloadSchema, type RecordedFlow, type RecordedFlowPage, type RecordedFlowPayload } from '../contracts/recorded-flows.js';
import { replayRunPayloadSchema, type ReplayRun, type ReplayRunPage, type ReplayRunPayload } from '../contracts/replay-runs.js';
import { publishedReviewListOptionsSchema, type PublishedReviewDetail, type PublishedReviewPage, type PublishedReviewSummary, type PublishedEvidence } from '../contracts/review-handoff.js';
import type { ReviewVerificationContext } from '../contracts/review-verification.js';
import { aiHostConfigurationPayloadSchema, aiHostConfigurationSchema, aiHostRunSchema, aiHostRunCreateInputSchema, aiHostRunUpdateInputSchema, aiHostRunConfirmExitInputSchema, type AIHostConfiguration, type AIHostConfigurationPayload, type AIHostRun, type AIHostRunPayload, type AIHostRunCreateInput, type AIHostRunUpdateInput, type AIHostRunConfirmExitInput, type AIHostRunPage } from '../contracts/ai-hosts.js';
import { planWorkspaceTransferMerge } from './transfer-merge.js';
import { transferCountsSchema } from '../contracts/workspace-transfer.js';
import { saveWorkspaceSettingsInputSchema, workspaceSettingsPayloadSchema, workspaceSettingsSchema, type NormalizedWorkspaceSettings, type WorkspaceSettings } from '../contracts/workspace-settings.js';
import { normalizeSystemRootPath } from './management-key.js';

type State = { sequence: number; stableRevisionId: string | null; saving: boolean; objectCount: number; evidenceCount: number; batchCount: number; activeAttemptId: string | null };
type DbError = Error & { code: string };
type MetaRow = { sequence: number; revision_id: string | null; saving: number; workspace_id: string };
type BatchRow = { payload: string };
type AttemptRow = { payload: string; status: string };
type ObjectRow = { sha256: string; size_bytes: number };
type RevisionRow = { revision_id: string; parent_revision_id: string | null; content_sha256: string; created_at: string; project_json: string; file_count: number };
const error = (code: string, message: string): DbError => Object.assign(new Error(message), { code });

function parseTransferMergeCounts(serialized: string): import('../contracts/workspace-transfer.js').TransferCounts {
  let value: unknown;
  try { value = JSON.parse(serialized); }
  catch { throw error('TRANSFER_RECEIPT_CORRUPT', '合并请求回执损坏'); }
  const parsed = transferCountsSchema.safeParse(value);
  if (!parsed.success) throw error('TRANSFER_RECEIPT_CORRUPT', '合并请求回执损坏');
  return parsed.data;
}

const transferTableColumns = [
  ['objects', ['sha256', 'size_bytes']],
  ['evidence_objects', ['evidence_id', 'sha256']],
  ['revisions', ['revision_id', 'parent_revision_id', 'content_sha256', 'created_at', 'project_json', 'file_count']],
  ['revision_files', ['revision_id', 'path', 'sha256', 'size_bytes']],
  ['demo_baseline', ['singleton', 'payload']],
  ['batches', ['batch_id', 'payload']],
  ['attempts', ['attempt_id', 'batch_id', 'request_id', 'payload', 'status']],
  ['review_drafts', ['review_id', 'payload', 'version', 'created_at', 'updated_at']],
  ['feedback_batches', ['batch_id', 'request_id', 'request_json', 'payload', 'created_at']],
  ['review_issues', ['review_id', 'payload', 'status', 'batch_id', 'attempt_id', 'base_revision_id', 'target_revision_id', 'review_revision_id', 'report_json', 'updated_at']],
  ['feedback_events', ['sequence', 'review_id', 'at', 'kind', 'message', 'revision_id', 'attempt_id']],
  ['feedback_submissions', ['request_id', 'payload', 'result_json']],
  ['recorded_flows', ['flow_id', 'payload', 'version', 'created_at', 'updated_at']],
  ['replay_runs', ['run_id', 'flow_id', 'status', 'payload', 'version', 'created_at', 'updated_at']],
  ['published_flows', ['batch_id', 'flow_id', 'payload']],
  ['published_review_targets', ['batch_id', 'review_id', 'payload']],
  ['ai_host_configurations', ['workspace_id', 'host', 'payload', 'version', 'updated_at']],
  ['ai_host_runs', ['run_id', 'workspace_id', 'request_id', 'batch_id', 'host', 'claim_request_id', 'previous_run_id', 'status', 'payload', 'request_json', 'version', 'created_at', 'updated_at']],
  ['workspace_settings', ['workspace_id', 'payload', 'version', 'updated_at']],
] as const;

export class WorkspaceDatabase {
  private readonly db: DatabaseSync;
  private closed = false;

  getWorkspaceSettings(): WorkspaceSettings {
    this.ensureOpen();
    const row = this.db.prepare('SELECT workspace_id,payload,version,updated_at FROM workspace_settings WHERE workspace_id=?').get(this.workspaceId) as {workspace_id:string;payload:string;version:number;updated_at:string}|undefined;
    if (!row) {
      return {
        workspaceId: this.workspaceId,
        version: null,
        updatedAt: null,
        settings: { network: { allowedOrigins: [] } },
      };
    }
    try {
      return workspaceSettingsSchema.parse({
        workspaceId: row.workspace_id,
        version: row.version,
        updatedAt: row.updated_at,
        settings: JSON.parse(row.payload),
      });
    } catch {
      throw error('WORKSPACE_SETTINGS_CORRUPT', '工作区设置记录损坏');
    }
  }

  saveWorkspaceSettings(input: unknown): WorkspaceSettings {
    this.ensureOpen();
    let parsed: ReturnType<typeof saveWorkspaceSettingsInputSchema.parse>;
    try { parsed = saveWorkspaceSettingsInputSchema.parse(input); }
    catch (cause) { throw error('INVALID_WORKSPACE_SETTINGS', (cause as Error).message); }
    const settings = workspaceSettingsPayloadSchema.parse(parsed.settings) as NormalizedWorkspaceSettings;
    return this.transaction(() => {
      const current = this.db.prepare('SELECT version,payload,updated_at FROM workspace_settings WHERE workspace_id=?').get(this.workspaceId) as {version:number;payload:string;updated_at:string}|undefined;
      if (parsed.expectedVersion === null) {
        if (current) throw error('WORKSPACE_SETTINGS_CONFLICT', '工作区设置已被其他操作修改，请刷新后重试');
      } else if (!current || current.version !== parsed.expectedVersion) {
        throw error('WORKSPACE_SETTINGS_CONFLICT', '工作区设置版本已变化，请刷新后重试');
      }
      const serialized = JSON.stringify(settings);
      if (current?.payload === serialized) {
        return { value: { workspaceId: this.workspaceId, version: current.version, updatedAt: current.updated_at, settings }, changed: false };
      }
      const version = (current?.version ?? 0) + 1;
      const updatedAt = new Date().toISOString();
      this.db.prepare(`INSERT INTO workspace_settings(workspace_id,payload,version,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(workspace_id) DO UPDATE SET payload=excluded.payload,version=excluded.version,updated_at=excluded.updated_at`)
        .run(this.workspaceId, serialized, version, updatedAt);
      return { value: { workspaceId: this.workspaceId, version, updatedAt, settings }, changed: true };
    });
  }

  constructor(dataDirectory: string, private readonly workspaceId: string) {
    if (!workspaceId) throw error('INVALID_WORKSPACE', '工作区标识不能为空');
    const directory = normalizeSystemRootPath(dataDirectory);
    const dirStat = lstatSync(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || realpathSync(directory) !== directory) throw error('UNSAFE_DIRECTORY', '数据目录必须是已创建的真实目录');
    const file = join(directory, 'reviews.sqlite3');
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      try {
        const stat = lstatSync(file + suffix);
        if (!stat.isFile() || stat.isSymbolicLink()) throw error('UNSAFE_DATABASE', '数据库及日志文件不得是链接或非普通文件');
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
      }
    }
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
      try {
        this.db.exec('PRAGMA journal_mode=WAL;');
      } catch {
        // 兼容只读或不支持 WAL 的文件系统/临时库场景，安全保留默认日志模式
      }
      this.initialize();
      const meta = this.db.prepare('SELECT workspace_id FROM workspace_meta').get() as { workspace_id?: string } | undefined;
      if (meta?.workspace_id !== workspaceId) throw error('WORKSPACE_MISMATCH', '数据库属于其他工作区');
    } catch (cause) {
      this.db.close();
      throw this.mapError(cause);
    }
  }

  createConsistentSnapshot(destinationPath: string): void {
    this.ensureOpen();
    const target = resolve(destinationPath);
    const existing = (() => {
      try { return lstatSync(target); } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw cause;
      }
    })();
    if (existing) throw error('TRANSFER_DESTINATION_EXISTS', '数据库快照目标已存在');
    this.db.prepare('VACUUM INTO ?').run(target);
  }

  importTransferTables(tables: Record<string, unknown[]>): void {
    this.ensureOpen();
    const tableColumns = transferTableColumns;
    const requiredTables = ['workspace_meta', ...tableColumns.map(([name]) => name)];
    if (requiredTables.some(name => !Array.isArray(tables[name]))) {
      throw error('INVALID_TRANSFER_ARCHIVE', '已验证归档缺少必要表');
    }

    try {
      this.db.exec('BEGIN IMMEDIATE');
      const currentMeta = this.db.prepare('SELECT workspace_id,sequence,revision_id,saving FROM workspace_meta').get() as MetaRow | undefined;
      const hasExistingRows = tableColumns.some(([table]) => {
        const result = this.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
        return result.count !== 0;
      });
      if (!currentMeta || currentMeta.workspace_id !== this.workspaceId || currentMeta.sequence !== 0 || currentMeta.revision_id !== null || currentMeta.saving !== 0 || hasExistingRows) {
        throw error('TRANSFER_DESTINATION_NOT_EMPTY', '导入目标数据库并非空工作区');
      }

      const metaRows = tables.workspace_meta as Array<Record<string, unknown>>;
      if (metaRows.length !== 1) throw error('INVALID_TRANSFER_ARCHIVE', '归档工作区元数据数量无效');
      const meta = metaRows[0]!;
      this.db.prepare('UPDATE workspace_meta SET workspace_id=?,sequence=?,revision_id=?,saving=?').run(
        this.workspaceId,
        meta.sequence as SQLInputValue,
        meta.revision_id as SQLInputValue,
        meta.saving as SQLInputValue,
      );

      for (const [table, columns] of tableColumns) {
        const rows = tables[table] as Array<Record<string, unknown>>;
        const names = columns.join(',');
        const placeholders = columns.map(() => '?').join(',');
        const statement = this.db.prepare(`INSERT INTO ${table}(${names}) VALUES(${placeholders})`);
        for (const row of rows) {
          statement.run(...columns.map(column => row[column] as SQLInputValue));
        }
      }
      const foreignKeyViolations = this.db.prepare('PRAGMA foreign_key_check').all();
      if (foreignKeyViolations.length > 0) throw error('INVALID_TRANSFER_ARCHIVE', '导入数据库包含外键引用错误');
      const integrity = this.db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
      if (integrity?.integrity_check !== 'ok') throw error('INVALID_TRANSFER_ARCHIVE', '导入数据库完整性检查失败');
      this.db.exec('COMMIT');
    } catch (cause) {
      try { this.db.exec('ROLLBACK'); } catch { /* 事务已回滚或数据库关闭 */ }
      throw this.mapError(cause);
    }
  }

  getTransferMergeReceipt(requestId: string): { fingerprint: string; counts: import('../contracts/workspace-transfer.js').TransferCounts } | null {
    this.ensureOpen();
    const row = this.db.prepare('SELECT fingerprint,counts_json FROM transfer_merge_receipts WHERE request_id=?').get(requestId) as { fingerprint: string; counts_json: string } | undefined;
    if (!row) return null;
    return { fingerprint: row.fingerprint, counts: parseTransferMergeCounts(row.counts_json) };
  }

  mergeTransferTables(
    incomingTables: Record<string, unknown[]>,
    requestId: string,
    fingerprint: string,
  ): import('../contracts/workspace-transfer.js').TransferCounts {
    this.ensureOpen();
    return this.transaction(() => {
      const receipt = this.db.prepare('SELECT fingerprint,counts_json FROM transfer_merge_receipts WHERE request_id=?').get(requestId) as { fingerprint: string; counts_json: string } | undefined;
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw error('TRANSFER_REQUEST_CONFLICT', '合并请求标识已用于其他归档或目标');
        const counts = parseTransferMergeCounts(receipt.counts_json);
        return { value: counts, changed: false };
      }

      const targetTables: Record<string, unknown[]> = {
        workspace_meta: this.db.prepare('SELECT workspace_id,sequence,revision_id,saving FROM workspace_meta').all(),
      };
      for (const [table] of transferTableColumns) {
        const query = table === 'feedback_batches'
          ? 'SELECT * FROM feedback_batches ORDER BY rowid'
          : `SELECT * FROM ${table}`;
        targetTables[table] = this.db.prepare(query).all();
      }

      const plan = planWorkspaceTransferMerge(targetTables, incomingTables, this.workspaceId);
      if (plan.conflicts.length) {
        throw error('TRANSFER_MERGE_CONFLICT', plan.conflicts.join('；'));
      }

      let insertedRows = 0;
      for (const [table, columns] of transferTableColumns) {
        const rows = plan.insertions[table] as Array<Record<string, unknown>>;
        if (!rows.length) continue;
        const names = columns.join(',');
        const placeholders = columns.map(() => '?').join(',');
        const statement = this.db.prepare(`INSERT INTO ${table}(${names}) VALUES(${placeholders})`);
        for (const row of rows) {
          statement.run(...columns.map(column => row[column] as SQLInputValue));
          insertedRows++;
        }
      }

      const violations = this.db.prepare('PRAGMA foreign_key_check').all();
      if (violations.length) throw error('TRANSFER_MERGE_CONFLICT', '合并后数据库存在外键引用错误');
      const integrity = this.db.prepare('PRAGMA integrity_check').get() as {integrity_check?:string}|undefined;
      if (integrity?.integrity_check !== 'ok') throw error('TRANSFER_MERGE_CONFLICT', '合并后数据库完整性检查失败');
      this.db.prepare('INSERT INTO transfer_merge_receipts(request_id,fingerprint,counts_json,created_at) VALUES(?,?,?,?)')
        .run(requestId, fingerprint, JSON.stringify(plan.counts), new Date().toISOString());
      return { value: plan.counts, changed: insertedRows > 0 };
    });
  }

  listTransferObjectReferences(): Array<{ evidenceId: string | null; sha256: string; sizeBytes: number }> {
    this.ensureOpen();
    const rows = this.db.prepare(`SELECT MIN(evidence.evidence_id) AS evidence_id,objects.sha256,objects.size_bytes
      FROM objects LEFT JOIN evidence_objects AS evidence ON objects.sha256=evidence.sha256
      GROUP BY objects.sha256,objects.size_bytes ORDER BY objects.sha256`).all() as Array<{ evidence_id: string | null; sha256: string; size_bytes: number }>;
    return rows.map(row => ({ evidenceId: row.evidence_id, sha256: row.sha256, sizeBytes: row.size_bytes }));
  }

  private mapError(cause: unknown): DbError {
    const value = cause as { code?: string; message?: string };
    if (/locked|busy/i.test(value.message ?? '')) return error('DATABASE_BUSY', '数据库正忙，请稍后重试');
    if (value.code) return error(value.code, value.message ?? '数据库操作失败');
    return error('DATABASE_ERROR', value.message ?? '数据库操作失败');
  }

  private initialize(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const version = Number((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
      if (version > 10) throw error('DATABASE_VERSION_NEWER', '数据库版本高于当前服务支持版本');
      if (version === 0) {
        this.db.exec(`CREATE TABLE workspace_meta(workspace_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL DEFAULT 0, revision_id TEXT, saving INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE batches(batch_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
          CREATE TABLE attempts(attempt_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(batch_id), request_id TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, UNIQUE(batch_id,request_id));
          CREATE UNIQUE INDEX one_active_attempt ON attempts((1)) WHERE status='active';
          CREATE TABLE objects(sha256 TEXT PRIMARY KEY, size_bytes INTEGER NOT NULL);
          CREATE TABLE evidence_objects(evidence_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL REFERENCES objects(sha256));`);
        this.db.prepare('INSERT INTO workspace_meta(workspace_id) VALUES(?)').run(this.workspaceId);
      }
      const meta = this.db.prepare('SELECT workspace_id FROM workspace_meta').get() as {workspace_id?:string}|undefined;
      if (meta?.workspace_id !== this.workspaceId) throw error('WORKSPACE_MISMATCH', '数据库属于其他工作区');
      if (version < 2) {
        this.db.exec(`CREATE TABLE revisions(revision_id TEXT PRIMARY KEY,parent_revision_id TEXT REFERENCES revisions(revision_id),content_sha256 TEXT NOT NULL,created_at TEXT NOT NULL,project_json TEXT NOT NULL,file_count INTEGER NOT NULL);
          CREATE TABLE revision_files(revision_id TEXT NOT NULL REFERENCES revisions(revision_id),path TEXT NOT NULL,sha256 TEXT NOT NULL REFERENCES objects(sha256),size_bytes INTEGER NOT NULL,PRIMARY KEY(revision_id,path));
          CREATE TABLE demo_baseline(singleton INTEGER PRIMARY KEY CHECK(singleton=1),payload TEXT NOT NULL);`);
        this.db.exec('PRAGMA user_version=2');
      }
      if (version < 3) { this.db.exec('CREATE TABLE review_drafts(review_id TEXT PRIMARY KEY,payload TEXT NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); PRAGMA user_version=3'); }
      if (version < 4) { this.db.exec(`CREATE TABLE feedback_batches(batch_id TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,request_json TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE review_issues(review_id TEXT PRIMARY KEY,payload TEXT NOT NULL,status TEXT NOT NULL,batch_id TEXT,attempt_id TEXT,base_revision_id TEXT,target_revision_id TEXT NOT NULL,review_revision_id TEXT,report_json TEXT,updated_at TEXT NOT NULL);
        CREATE INDEX review_issues_status_updated ON review_issues(status,updated_at DESC,review_id);
        CREATE TABLE feedback_events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,review_id TEXT NOT NULL,at TEXT NOT NULL,kind TEXT NOT NULL,message TEXT NOT NULL,revision_id TEXT,attempt_id TEXT);
        CREATE INDEX feedback_events_issue ON feedback_events(review_id,sequence);
        CREATE TABLE feedback_submissions(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL,result_json TEXT NOT NULL);
        PRAGMA user_version=4`); }
      if (version < 5) { this.db.exec('CREATE TABLE recorded_flows(flow_id TEXT PRIMARY KEY,payload TEXT NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE INDEX recorded_flows_updated ON recorded_flows(updated_at DESC,flow_id); PRAGMA user_version=5'); }
      if (version < 6) { this.db.exec('CREATE TABLE replay_runs(run_id TEXT PRIMARY KEY,flow_id TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE INDEX replay_runs_updated ON replay_runs(updated_at DESC,run_id); CREATE INDEX replay_runs_flow_updated ON replay_runs(flow_id,updated_at DESC,run_id); CREATE INDEX replay_runs_status ON replay_runs(status,updated_at DESC,run_id); PRAGMA user_version=6'); }
      if (version < 7) {
        this.db.exec(`CREATE TABLE published_flows(batch_id TEXT NOT NULL REFERENCES feedback_batches(batch_id),flow_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(batch_id,flow_id));
          CREATE INDEX published_flows_batch ON published_flows(batch_id,flow_id);
          CREATE TABLE published_review_targets(batch_id TEXT NOT NULL REFERENCES feedback_batches(batch_id),review_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(batch_id,review_id));
          PRAGMA user_version=7`);
        this.backfillPublishedTargets();
      }
      if (version < 8) {
        this.db.exec(`CREATE TABLE ai_host_configurations(workspace_id TEXT NOT NULL,host TEXT NOT NULL,payload TEXT NOT NULL,version INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(workspace_id,host));
          CREATE TABLE ai_host_runs(run_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,batch_id TEXT NOT NULL,host TEXT NOT NULL,claim_request_id TEXT NOT NULL,previous_run_id TEXT,status TEXT NOT NULL,payload TEXT NOT NULL,request_json TEXT NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(workspace_id,request_id));
          CREATE INDEX ai_host_runs_workspace_updated ON ai_host_runs(workspace_id,updated_at DESC,run_id);
          CREATE INDEX ai_host_runs_batch_updated ON ai_host_runs(workspace_id,batch_id,updated_at DESC,run_id);
          CREATE INDEX ai_host_runs_status ON ai_host_runs(workspace_id,status,updated_at DESC,run_id);
          PRAGMA user_version=8`);
      }
      if (version < 9) {
        const existingReceiptTable = this.db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='transfer_merge_receipts'").get();
        if (existingReceiptTable) {
          const columns = this.db.prepare('PRAGMA table_info(transfer_merge_receipts)').all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
          const expected = [
            { name: 'request_id', type: 'TEXT', notnull: 0, pk: 1 },
            { name: 'fingerprint', type: 'TEXT', notnull: 1, pk: 0 },
            { name: 'counts_json', type: 'TEXT', notnull: 1, pk: 0 },
            { name: 'created_at', type: 'TEXT', notnull: 1, pk: 0 },
          ];
          if (columns.length !== expected.length || columns.some((column, index) => {
            const wanted = expected[index]!;
            return column.name !== wanted.name || column.type !== wanted.type || column.notnull !== wanted.notnull || column.pk !== wanted.pk;
          })) {
            throw error('DATABASE_SCHEMA_INVALID', '合并回执表结构与服务预期不一致');
          }
        } else {
          this.db.exec('CREATE TABLE transfer_merge_receipts(request_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,counts_json TEXT NOT NULL,created_at TEXT NOT NULL)');
        }
        this.db.exec('PRAGMA user_version=9');
      }
      if (version < 10) {
        const settingsTable = this.db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='workspace_settings'").get();
        if (!settingsTable) {
          this.db.exec('CREATE TABLE workspace_settings(workspace_id TEXT PRIMARY KEY,payload TEXT NOT NULL,version INTEGER NOT NULL,updated_at TEXT NOT NULL)');
        } else {
          const columns = this.db.prepare('PRAGMA table_info(workspace_settings)').all() as Array<{ name: string; type: string; notnull: number; pk: number }>;
          const expected = [
            { name: 'workspace_id', type: 'TEXT', notnull: 0, pk: 1 },
            { name: 'payload', type: 'TEXT', notnull: 1, pk: 0 },
            { name: 'version', type: 'INTEGER', notnull: 1, pk: 0 },
            { name: 'updated_at', type: 'TEXT', notnull: 1, pk: 0 },
          ];
          if (columns.length !== expected.length || columns.some((column, index) => {
            const wanted = expected[index]!;
            return column.name !== wanted.name || column.type !== wanted.type || column.notnull !== wanted.notnull || column.pk !== wanted.pk;
          })) {
            throw error('DATABASE_SCHEMA_INVALID', '工作区设置表结构与服务预期不一致');
          }
        }
        this.db.exec('PRAGMA user_version=10');
      }
      this.db.exec('COMMIT');
    } catch (cause) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw this.mapError(cause);
    }
  }

  private transaction<T>(operation: () => { value: T; changed: boolean }): T {
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const result = operation();
      if (result.changed) this.db.exec('UPDATE workspace_meta SET sequence=sequence+1');
      this.db.exec('COMMIT');
      return result.value;
    } catch (cause) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw this.mapError(cause);
    }
  }
  private ensureOpen(): void { if (this.closed) throw error('DATABASE_CLOSED', '数据库已关闭'); }

  private backfillPublishedTargets(): void {
    const issueRows=this.db.prepare('SELECT batch_id,review_id,payload FROM review_issues WHERE batch_id IS NOT NULL').all() as {batch_id:string;review_id:string;payload:string}[];
    const insert=this.db.prepare('INSERT OR IGNORE INTO published_review_targets(batch_id,review_id,payload) VALUES(?,?,?)');
    for(const row of issueRows){
      try {
        const issue=JSON.parse(row.payload) as ReviewIssue;
        if(issue.reviewId===row.review_id&&issue.draft.relocation){
          insert.run(row.batch_id,row.review_id,JSON.stringify(issue.draft.relocation));
        }
      } catch { /* 忽略无效的旧发布记录，不读取本地草稿 */ }
    }
    const batchRows=this.db.prepare('SELECT batch_id,payload FROM feedback_batches ORDER BY batch_id').all() as {batch_id:string;payload:string}[];
    for(const row of batchRows){
      try {
        const batch=JSON.parse(row.payload) as FeedbackBatch;
        for(const item of batch.items){
          if(item.batchId===row.batch_id&&item.draft.relocation){
            insert.run(row.batch_id,item.reviewId,JSON.stringify(item.draft.relocation));
          }
        }
      } catch { /* 保留该旧批次，但不从非发布数据猜测定位 */ }
    }
  }

  getState(): State {
    this.ensureOpen();
    const meta = this.db.prepare('SELECT sequence,revision_id,saving,workspace_id FROM workspace_meta').get() as MetaRow;
    const count = (table: string): number => Number((this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    const active = this.db.prepare("SELECT attempt_id FROM attempts WHERE status='active'").get() as { attempt_id: string } | undefined;
    return { sequence: meta.sequence, stableRevisionId: meta.revision_id, saving: !!meta.saving, objectCount: count('objects'), evidenceCount: count('evidence_objects'), batchCount: count('batches'), activeAttemptId: active?.attempt_id ?? null };
  }
  setRevisionState(revisionId: string | null, saving: boolean): void {
    this.ensureOpen();
    this.transaction(() => {
      const old = this.db.prepare('SELECT revision_id,saving FROM workspace_meta').get() as { revision_id: string | null; saving: number };
      const nextSaving = saving ? 1 : 0;
      if (old.revision_id === revisionId && old.saving === nextSaving) return { value: undefined, changed: false };
      this.db.prepare('UPDATE workspace_meta SET revision_id=?,saving=?').run(revisionId, nextSaving);
      return { value: undefined, changed: true };
    });
  }
  saveBatch(input: ReviewBatch): void {
    this.ensureOpen();
    const batch = reviewBatchSchema.parse(input);
    if (batch.workspaceId !== this.workspaceId) throw error('WORKSPACE_MISMATCH', '批次属于其他工作区');
    this.transaction(() => {
      const payload = JSON.stringify(batch);
      const row = this.db.prepare('SELECT payload FROM batches WHERE batch_id=?').get(batch.batchId) as BatchRow | undefined;
      if (row) {
        if (row.payload !== payload) throw error('BATCH_CONFLICT', '批次标识已用于不同内容');
        return { value: undefined, changed: false };
      }
      this.db.prepare('INSERT INTO batches(batch_id,payload) VALUES(?,?)').run(batch.batchId, payload);
      return { value: undefined, changed: true };
    });
  }
  claimBatch(batchId: string, requestId: string): BatchAttempt {
    this.ensureOpen();
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT payload FROM attempts WHERE batch_id=? AND request_id=?').get(batchId, requestId) as BatchRow | undefined;
      if (prior) return { value: JSON.parse(prior.payload) as BatchAttempt, changed: false };
      const batchRow = this.db.prepare('SELECT payload FROM batches WHERE batch_id=?').get(batchId) as BatchRow | undefined;
      if (!batchRow) throw error('BATCH_NOT_FOUND', '批次不存在');
      const batch = JSON.parse(batchRow.payload) as ReviewBatch;
      const meta = this.db.prepare('SELECT revision_id,saving FROM workspace_meta').get() as { revision_id: string | null; saving: number };
      if (meta.saving) throw error('WORKSPACE_SAVING', '工作区正在保存，请稍后领取');
      if (!meta.revision_id) throw error('REVISION_UNAVAILABLE', '工作区尚无可用的稳定修订');
      if (this.db.prepare("SELECT 1 FROM attempts WHERE status='active'").get()) throw error('ATTEMPT_ACTIVE', '已有批次尝试正在处理中');
      const managed=this.db.prepare('SELECT 1 FROM feedback_batches WHERE batch_id=?').get(batchId);
      const feedbackItems=managed?batch.items.map(item=>this.getIssueRow(item.reviewId)).filter((item):item is ReviewIssue=>!!item&&item.batchId===batchId&&['unclaimed','continuable'].includes(item.status)):[];
      if(managed&&!feedbackItems.length)throw error('FEEDBACK_BATCH_EMPTY','该批次当前没有可领取的问题');
      const attempt = batchAttemptSchema.parse({ workspaceId: this.workspaceId, batchId, claimRequestId: requestId, attemptId: randomUUID(), baseRevisionId: meta.revision_id, itemIds: managed?feedbackItems.map(item=>item.reviewId):batch.items.map(item => item.reviewId), status: 'active' });
      this.db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?)').run(attempt.attemptId, batchId, requestId, JSON.stringify(attempt), attempt.status);
      for(const issue of feedbackItems){const claimed={...issue,status:'processing' as const,attemptId:attempt.attemptId,baseRevisionId:attempt.baseRevisionId,updatedAt:new Date().toISOString()};this.writeIssue(claimed);this.event(issue.reviewId,'claimed',`已由 ${attempt.attemptId} 领取，起始修订 ${attempt.baseRevisionId}。`,attempt.baseRevisionId,attempt.attemptId);}
      return { value: attempt, changed: true };
    });
  }
  finishAttempt(batchId: string, attemptId: string): void {
    this.ensureOpen();
    this.transaction(() => {
      const changed=this.finishAttemptWithinTransaction(batchId,attemptId);
      return { value: undefined, changed };
    });
  }

  private finishAttemptWithinTransaction(batchId: string, attemptId: string): boolean {
    const row = this.db.prepare(
      'SELECT status FROM attempts WHERE attempt_id=? AND batch_id=?',
    ).get(attemptId, batchId) as { status: string } | undefined;
    if (!row) {
      throw error('ATTEMPT_NOT_FOUND', '尝试不存在');
    }
    if (row.status === 'finished') {
      return false;
    }

    this.db.prepare(
      "UPDATE attempts SET status='finished' WHERE attempt_id=? AND batch_id=?",
    ).run(attemptId, batchId);
    const feedback = this.db.prepare(
      'SELECT 1 FROM feedback_batches WHERE batch_id=?',
    ).get(batchId);
    if (!feedback) {
      return true;
    }

    const batch = this.getFeedbackBatch(batchId);
    for (const item of batch?.items ?? []) {
      if (item.attemptId !== attemptId || item.status !== 'processing') {
        continue;
      }
      const next = {
        ...item,
        status: 'continuable' as const,
        updatedAt: new Date().toISOString(),
      };
      this.writeIssue(next);
      this.event(
        item.reviewId,
        'attempt-finished',
        '本次处理已结束，问题可从原批次继续。',
        undefined,
        attemptId,
      );
    }
    return true;
  }
  referenceObject(evidenceId: string, object: { sha256: string; sizeBytes: number }): void {
    this.ensureOpen();
    if (!/^[a-f\d]{64}$/i.test(object.sha256) || !Number.isSafeInteger(object.sizeBytes) || object.sizeBytes < 0) throw error('INVALID_OBJECT', '对象哈希或大小无效');
    const hash = object.sha256.toLowerCase();
    this.transaction(() => {
      const existing = this.db.prepare('SELECT sha256 FROM evidence_objects WHERE evidence_id=?').get(evidenceId) as { sha256: string } | undefined;
      if (existing) {
        if (existing.sha256 !== hash) throw error('EVIDENCE_REBOUND', '证据已关联其他对象');
        const existingObject = this.db.prepare('SELECT size_bytes FROM objects WHERE sha256=?').get(hash) as { size_bytes: number };
        if (existingObject.size_bytes !== object.sizeBytes) throw error('OBJECT_SIZE_MISMATCH', '同一对象哈希对应的大小不一致');
        return { value: undefined, changed: false };
      }
      const prior = this.db.prepare('SELECT size_bytes FROM objects WHERE sha256=?').get(hash) as { size_bytes: number } | undefined;
      if (prior && prior.size_bytes !== object.sizeBytes) throw error('OBJECT_SIZE_MISMATCH', '同一对象哈希对应的大小不一致');
      this.db.prepare('INSERT OR IGNORE INTO objects VALUES(?,?)').run(hash, object.sizeBytes);
      this.db.prepare('INSERT INTO evidence_objects VALUES(?,?)').run(evidenceId, hash);
      return { value: undefined, changed: true };
    });
  }
  findObjectByEvidence(evidenceId: string): { sha256: string; sizeBytes: number } | null {
    this.ensureOpen();
    const row = this.db.prepare('SELECT o.sha256,o.size_bytes FROM evidence_objects e JOIN objects o USING(sha256) WHERE e.evidence_id=?').get(evidenceId) as ObjectRow | undefined;
    return row ? { sha256: row.sha256, sizeBytes: row.size_bytes } : null;
  }
  listReferencedObjects(): { sha256: string; sizeBytes: number }[] {
    this.ensureOpen();
    return (this.db.prepare('SELECT o.sha256,o.size_bytes FROM objects o JOIN (SELECT sha256 FROM evidence_objects UNION SELECT sha256 FROM revision_files) refs USING(sha256) ORDER BY o.sha256').all() as ObjectRow[]).map(row => ({ sha256: row.sha256, sizeBytes: row.size_bytes }));
  }
  private summary(row: RevisionRow): RevisionSummary { return { revisionId:row.revision_id,parentRevisionId:row.parent_revision_id,contentSha256:row.content_sha256,createdAt:row.created_at,fileCount:row.file_count }; }
  publishRevision(draft: RevisionDraft): RevisionSummary {
    this.ensureOpen();
    let project: Project;
    try { project = validateProject(draft.project); } catch (cause) { throw error('INVALID_REVISION', (cause as Error).message); }
    if (!/^[a-f\d]{64}$/i.test(draft.contentSha256) || !Array.isArray(draft.files)) throw error('INVALID_REVISION', '修订哈希或文件清单无效');
    const paths = new Set<string>();
    const files = draft.files.map(file => {
      if (!file || !pathSchema.safeParse(file.path).success || !/^[a-f\d]{64}$/i.test(file.sha256) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0) throw error('INVALID_REVISION_FILE', '修订文件路径、哈希或大小无效');
      const canonicalPath=file.path.toLocaleLowerCase('en-US');
      if (paths.has(canonicalPath)) throw error('INVALID_REVISION_FILE', '修订文件路径重复'); paths.add(canonicalPath);
      return {path:file.path,sha256:file.sha256.toLowerCase(),sizeBytes:file.sizeBytes};
    }).sort((a,b)=>a.path.localeCompare(b.path));
    return this.transaction(() => {
      const latest = this.db.prepare('SELECT revision_id,content_sha256 FROM revisions ORDER BY CAST(SUBSTR(revision_id,2) AS INTEGER) DESC LIMIT 1').get() as {revision_id:string;content_sha256:string}|undefined;
      if (latest?.content_sha256 === draft.contentSha256.toLowerCase()) {
        const saving=Number((this.db.prepare('SELECT saving FROM workspace_meta').get() as {saving:number}).saving);
        if(saving) this.db.prepare('UPDATE workspace_meta SET saving=0').run();
        const row=this.db.prepare('SELECT * FROM revisions WHERE revision_id=?').get(latest.revision_id) as RevisionRow;
        return {value:this.summary(row),changed:saving===1};
      }
      for (const file of files) {
        const obj = this.db.prepare('SELECT size_bytes FROM objects WHERE sha256=?').get(file.sha256) as {size_bytes:number}|undefined;
        if (obj && obj.size_bytes !== file.sizeBytes) throw error('OBJECT_SIZE_MISMATCH', '同一对象哈希对应的大小不一致');
        this.db.prepare('INSERT OR IGNORE INTO objects VALUES(?,?)').run(file.sha256,file.sizeBytes);
      }
      const maxNum = Number((this.db.prepare('SELECT COALESCE(MAX(CAST(SUBSTR(revision_id,2) AS INTEGER)), 0) AS n FROM revisions').get() as {n:number}).n);
      const revisionId=`R${maxNum+1}`, createdAt=new Date().toISOString();
      this.db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?)').run(revisionId,latest?.revision_id??null,draft.contentSha256.toLowerCase(),createdAt,JSON.stringify(project),files.length);
      const insert=this.db.prepare('INSERT INTO revision_files VALUES(?,?,?,?)');
      for(const file of files) insert.run(revisionId,file.path,file.sha256,file.sizeBytes);
      this.db.prepare('UPDATE workspace_meta SET revision_id=?,saving=0').run(revisionId);
      if(!this.getBaseline()) {
        const scenario=(project.scenarios??[]).find(s=>s.id===project.defaultScenarioId);
        const baseline:DemoBaseline={workspaceId:this.workspaceId,revisionId,entryPageId:scenario?.entryPageId??project.entryPageId,scenarioId:project.defaultScenarioId??null};
        this.db.prepare('INSERT INTO demo_baseline VALUES(1,?)').run(JSON.stringify(baseline));
      }
      this.reconcileWaitingFeedback();
      return {value:{revisionId,parentRevisionId:latest?.revision_id??null,contentSha256:draft.contentSha256.toLowerCase(),createdAt,fileCount:files.length},changed:true};
    });
  }
  getRevision(revisionId:string): FrozenRevision|null {
    this.ensureOpen();
    const row=this.db.prepare('SELECT * FROM revisions WHERE revision_id=?').get(revisionId) as RevisionRow|undefined;
    if(!row) return null;
    const files=this.db.prepare('SELECT path,sha256,size_bytes FROM revision_files WHERE revision_id=? ORDER BY path').all(revisionId) as {path:string;sha256:string;size_bytes:number}[];
    return {...this.summary(row),project:JSON.parse(row.project_json) as Project,files:files.map(f=>({path:f.path,sha256:f.sha256,sizeBytes:f.size_bytes}))};
  }
  listReviewDrafts(offset=0):ReviewDraftPage {
    this.ensureOpen();
    const pageSize=50;
    if(!Number.isSafeInteger(offset)||offset<0)throw error('INVALID_REVIEW_DRAFT','分页参数无效');
    const rows=this.db.prepare('SELECT payload,version,created_at,updated_at FROM review_drafts ORDER BY updated_at DESC,review_id ASC LIMIT ? OFFSET ?').all(pageSize+1,offset) as {payload:string;version:number;created_at:string;updated_at:string}[];
    return {items:rows.slice(0,pageSize).map(row=>({...JSON.parse(row.payload),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at})),nextOffset:rows.length>pageSize?offset+pageSize:null};
  }
  listRecordedFlows(offset=0):RecordedFlowPage {
    this.ensureOpen();if(!Number.isSafeInteger(offset)||offset<0)throw error('INVALID_RECORDED_FLOW','分页参数无效');
    const rows=this.db.prepare('SELECT payload,version,created_at,updated_at FROM recorded_flows ORDER BY updated_at DESC,flow_id ASC LIMIT 51 OFFSET ?').all(offset) as {payload:string;version:number;created_at:string;updated_at:string}[];
    return {items:rows.slice(0,50).map(row=>({...JSON.parse(row.payload),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at})),nextOffset:rows.length>50?offset+50:null};
  }
  getRecordedFlow(flowId:string):RecordedFlow|null {
    this.ensureOpen();const row=this.db.prepare('SELECT payload,version,created_at,updated_at FROM recorded_flows WHERE flow_id=?').get(flowId) as {payload:string;version:number;created_at:string;updated_at:string}|undefined;
    return row?{...JSON.parse(row.payload),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at}:null;
  }
  saveRecordedFlow(input:RecordedFlowPayload,expectedVersion:number|null):RecordedFlow {
    this.ensureOpen();let payload:RecordedFlowPayload;
    try{payload=recordedFlowPayloadSchema.parse(input);}catch(cause){throw error('INVALID_RECORDED_FLOW',(cause as Error).message);}
    if(payload.workspaceId!==this.workspaceId)throw error('WORKSPACE_MISMATCH','流程属于其他工作区');
    if(expectedVersion!==null&&(!Number.isSafeInteger(expectedVersion)||expectedVersion<1))throw error('INVALID_RECORDED_FLOW','流程版本号无效');
    return this.transaction(()=>{
      const current=this.getRecordedFlow(payload.flowId);
      if(current&&this.sameRecordedFlow(current,payload))return {value:current,changed:false};
      if((current?.version??null)!==expectedVersion)throw error(current?'RECORDED_FLOW_CONFLICT':'RECORDED_FLOW_NOT_FOUND','流程已更新或不存在，请重新读取');
      if(current&&(current.workspaceId!==payload.workspaceId||current.revisionId!==payload.revisionId||current.entryPageId!==payload.entryPageId||current.scenarioId!==payload.scenarioId||current.startMode!==payload.startMode||current.reconstructible!==payload.reconstructible))throw error('RECORDED_FLOW_ANCHOR_FROZEN','流程的工作区、修订、入口、场景和起点属性不可更改，请复制为新流程');
      this.validateRecordedFlow(payload);
      const now=new Date().toISOString(),version=(current?.version??0)+1;
      if(current)this.db.prepare('UPDATE recorded_flows SET payload=?,version=?,updated_at=? WHERE flow_id=?').run(JSON.stringify(payload),version,now,payload.flowId);
      else this.db.prepare('INSERT INTO recorded_flows(flow_id,payload,version,created_at,updated_at) VALUES(?,?,?,?,?)').run(payload.flowId,JSON.stringify(payload),version,now,now);
      return {value:{...payload,version,createdAt:current?.createdAt??now,updatedAt:now},changed:true};
    });
  }
  private sameRecordedFlow(current:RecordedFlow,payload:RecordedFlowPayload):boolean {const {version:_version,createdAt:_createdAt,updatedAt:_updatedAt,...stored}=current;return JSON.stringify(stored)===JSON.stringify(payload);}
  private validateRecordedFlow(flow:RecordedFlowPayload):void {
    const revision=this.getRevision(flow.revisionId);if(!revision)throw error('INVALID_RECORDED_FLOW','流程修订不存在');
    const pages=new Map(revision.project.modules.flatMap(module=>module.pages.map(page=>[page.id,{path:projectPagePath(module.directory,page.path)}] as const)));
    const entry=pages.get(flow.entryPageId);if(!entry||!entry.path.toLowerCase().endsWith('.html')||!revision.files.some(file=>file.path===entry.path))throw error('INVALID_RECORDED_FLOW','流程入口页面不属于该修订或页面文件缺失');
    const scenario=flow.scenarioId===null?null:(revision.project.scenarios??[]).find(candidate=>candidate.id===flow.scenarioId)??null;
    if(flow.scenarioId!==null&&!scenario)throw error('INVALID_RECORDED_FLOW','流程场景不属于该修订');
    if(scenario&&!revision.files.some(file=>file.path===scenario.fixturePath))throw error('INVALID_RECORDED_FLOW','流程场景的固定数据不在该修订中');
    for(const step of flow.steps){const page=pages.get(step.pageId);if(!page||!page.path.toLowerCase().endsWith('.html')||!revision.files.some(file=>file.path===page.path))throw error('INVALID_RECORDED_FLOW','流程步骤页面不属于该修订或页面文件缺失');
      for(const evidenceId of step.evidenceIds??[]){const evidence=this.findObjectByEvidence(evidenceId);if(!evidence||evidence.sizeBytes>8*1024*1024)throw error('INVALID_RECORDED_FLOW','流程引用的证据不存在或大小无效');}
    }
  }
  listReplayRuns(flowId: string | null, offset = 0): ReplayRunPage {
    this.ensureOpen();
    if (!Number.isSafeInteger(offset) || offset < 0) throw error('INVALID_REPLAY_RUN', '分页参数无效');
    if (flowId !== null && (typeof flowId !== 'string' || !flowId)) throw error('INVALID_REPLAY_RUN', '流程标识无效');
    const rows = this.db.prepare(`SELECT payload,version,created_at,updated_at FROM replay_runs
      WHERE (? IS NULL OR flow_id=?) ORDER BY updated_at DESC,run_id ASC LIMIT 51 OFFSET ?`).all(flowId, flowId, offset) as { payload: string; version: number; created_at: string; updated_at: string }[];
    const items = rows.slice(0, 50).map(row => ({
      ...JSON.parse(row.payload),
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } as ReplayRun));
    return { items, nextOffset: rows.length > 50 ? offset + 50 : null };
  }

  getReplayRun(runId: string): ReplayRun | null {
    this.ensureOpen();
    const row = this.db.prepare('SELECT payload,version,created_at,updated_at FROM replay_runs WHERE run_id=?').get(runId) as { payload: string; version: number; created_at: string; updated_at: string } | undefined;
    if (!row) return null;
    return { ...JSON.parse(row.payload), version: row.version, createdAt: row.created_at, updatedAt: row.updated_at } as ReplayRun;
  }

  saveReplayRun(input: ReplayRunPayload, expectedVersion: number | null): ReplayRun {
    this.ensureOpen();
    if (input.workspaceId !== this.workspaceId) throw error('WORKSPACE_MISMATCH', '回放运行属于其他工作区');
    let payload: ReplayRunPayload;
    try {
      payload = replayRunPayloadSchema.parse(input);
    } catch (cause) {
      throw error('INVALID_REPLAY_RUN', (cause as Error).message);
    }
    if (payload.workspaceId !== this.workspaceId) throw error('WORKSPACE_MISMATCH', '回放运行属于其他工作区');
    if (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) throw error('INVALID_REPLAY_RUN', '回放版本号无效');

    return this.transaction(() => {
      const current = this.getReplayRun(payload.runId);
      if (current && this.sameReplayRun(current, payload)) return { value: current, changed: false };
      if ((current?.version ?? null) !== expectedVersion) {
        throw error(current ? 'REPLAY_RUN_CONFLICT' : 'REPLAY_RUN_NOT_FOUND', '回放已更新或不存在，请重新读取');
      }

      if (!current) {
        if (!['running', 'paused'].includes(payload.status) || payload.results.length !== 0 || payload.nextStepIndex !== 0) {
          throw error('INVALID_REPLAY_RUN', '新回放必须从运行或暂停状态和第 0 步开始');
        }
        this.validateReplayRunSnapshot(payload);
        const now = new Date().toISOString();
        this.db.prepare(`INSERT INTO replay_runs(run_id,flow_id,status,payload,version,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?)`).run(payload.runId, payload.flow.flowId, payload.status, JSON.stringify(payload), 1, now, now);
        return { value: { ...payload, version: 1, createdAt: now, updatedAt: now }, changed: true };
      }

      if (['passed', 'failed', 'stopped'].includes(current.status)) throw error('REPLAY_RUN_TERMINAL', '已结束的回放不能继续修改');
      if (!this.sameReplaySnapshot(current, payload)) throw error('REPLAY_RUN_FROZEN', '回放启动信息与流程快照不可修改');
      if (payload.results.length < current.results.length || current.results.some((result, index) => JSON.stringify(result) !== JSON.stringify(payload.results[index]))) {
        throw error('REPLAY_RUN_PREFIX_CONFLICT', '回放结果只能在原有结果前缀后追加');
      }
      if (payload.nextStepIndex < current.nextStepIndex) throw error('REPLAY_RUN_PREFIX_CONFLICT', '回放步骤索引不能回退');
      this.validateReplayRunSnapshot(payload, false);

      const now = new Date().toISOString();
      const version = current.version + 1;
      this.db.prepare(`UPDATE replay_runs SET status=?,payload=?,version=?,updated_at=?
        WHERE run_id=? AND version=?`).run(payload.status, JSON.stringify(payload), version, now, payload.runId, current.version);
      return { value: { ...payload, version, createdAt: current.createdAt, updatedAt: now }, changed: true };
    });
  }

  private sameReplaySnapshot(current: ReplayRun, payload: ReplayRunPayload): boolean {
    return current.runId === payload.runId
      && current.workspaceId === payload.workspaceId
      && current.flowVersion === payload.flowVersion
      && (current.sourceBatchId ?? null) === (payload.sourceBatchId ?? null)
      && current.revisionId === payload.revisionId
      && current.mode === payload.mode
      && current.startedAt === payload.startedAt
      && JSON.stringify(current.flow) === JSON.stringify(payload.flow);
  }

  private sameReplayRun(current: ReplayRun, payload: ReplayRunPayload): boolean {
    const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...stored } = current;
    return JSON.stringify(stored) === JSON.stringify(payload);
  }

  private validateReplayRunSnapshot(run: ReplayRunPayload, requireCurrentFlow = true): void {
    const targetRevision = this.getRevision(run.revisionId);
    if (!targetRevision) throw error('INVALID_REPLAY_RUN', '回放目标修订不存在');
    if (run.sourceBatchId) {
      const flow = this.getPublishedFlow(run.sourceBatchId, run.flow.flowId);
      if (!flow || flow.workspaceId !== this.workspaceId || flow.status !== 'saved') {
        throw error('INVALID_REPLAY_RUN', '指定发布批次没有该已保存流程');
      }
      const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...frozenFlow } = flow;
      if (flow.version !== run.flowVersion || JSON.stringify(frozenFlow) !== JSON.stringify(run.flow)) {
        throw error('REPLAY_RUN_FLOW_CONFLICT', '发布流程版本或冻结快照已变化');
      }
    } else {
      const flow = this.getRecordedFlow(run.flow.flowId);
      if (!flow || flow.workspaceId !== this.workspaceId) {
        throw error('INVALID_REPLAY_RUN', '回放流程不存在或属于其他工作区');
      }
      if (requireCurrentFlow) {
      if (flow.status !== 'saved') throw error('INVALID_REPLAY_RUN', '回放流程尚未保存');
      const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...savedFlow } = flow;
      if (flow.version !== run.flowVersion || JSON.stringify(savedFlow) !== JSON.stringify(run.flow)) {
        throw error('REPLAY_RUN_FLOW_CONFLICT', '流程版本或冻结快照已变化');
      }
      }
    }
    this.validateRecordedFlow(run.flow);
    const targetPages = new Map(targetRevision.project.modules.flatMap(module => module.pages.map(page => [page.id, projectPagePath(module.directory, page.path)] as const)));
    const targetEntryPath = targetPages.get(run.flow.entryPageId);
    if (!targetEntryPath || !targetEntryPath.toLowerCase().endsWith('.html') || !targetRevision.files.some(file => file.path === targetEntryPath)) {
      throw error('INVALID_REPLAY_RUN', '回放入口页面不属于目标修订或页面文件缺失');
    }
    if (run.flow.scenarioId !== null) {
      const targetScenario = (targetRevision.project.scenarios ?? []).find(scenario => scenario.id === run.flow.scenarioId);
      if (!targetScenario) throw error('INVALID_REPLAY_RUN', '回放场景不属于目标修订');
      if (!targetRevision.files.some(file => file.path === targetScenario.fixturePath)) throw error('INVALID_REPLAY_RUN', '回放场景固定数据不属于目标修订');
    }
    for (const result of run.results) {
      if (result.evidenceId) {
        const evidence = this.findObjectByEvidence(result.evidenceId);
        if (!evidence || evidence.sizeBytes > 8 * 1024 * 1024) throw error('INVALID_REPLAY_RUN', '步骤引用的证据不存在或大小无效');
      }
      if (result.actual?.pageId && !targetPages.has(result.actual.pageId)) throw error('INVALID_REPLAY_RUN', '实际页面不属于回放目标修订');
    }
  }

  recoverInterruptedReplayRuns(): number {
    this.ensureOpen();
    return this.transaction(() => {
      const rows = this.db.prepare(`SELECT run_id,payload,version FROM replay_runs
        WHERE status IN ('running','paused') ORDER BY run_id`).all() as { run_id: string; payload: string; version: number }[];
      if (rows.length === 0) return { value: 0, changed: false };
      const now = new Date().toISOString();
      for (const row of rows) {
        let run: ReplayRunPayload;
        try {
          run = replayRunPayloadSchema.parse(JSON.parse(row.payload));
        } catch {
          throw error('INVALID_REPLAY_RUN', '无法恢复格式无效的回放记录');
        }
        if (run.nextStepIndex >= run.flow.steps.length) {
          run = { ...run, status: 'passed', finishedAt: now, error: null };
        } else {
          const step = run.flow.steps[run.nextStepIndex]!;
          run = {
            ...run,
            status: 'stopped',
            finishedAt: now,
            error: null,
            results: [...run.results, {
              stepId: step.stepId,
              index: run.nextStepIndex,
              status: 'stopped',
              startedAt: now,
              durationMs: 0,
              message: '工作区服务重启时回放被中断',
              actual: { pageId: step.pageId },
            }],
            nextStepIndex: run.nextStepIndex + 1,
          };
        }
        const parsed = replayRunPayloadSchema.parse(run);
        this.db.prepare(`UPDATE replay_runs SET status=?,payload=?,version=?,updated_at=?
          WHERE run_id=? AND version=?`).run(parsed.status, JSON.stringify(parsed), row.version + 1, now, row.run_id, row.version);
      }
      return { value: rows.length, changed: true };
    });
  }
  getAIHostConfiguration(host: AIHostConfigurationPayload['host']): AIHostConfiguration | null {
    this.ensureOpen();
    const row = this.db.prepare(
      'SELECT payload,version,updated_at FROM ai_host_configurations WHERE workspace_id=? AND host=?',
    ).get(this.workspaceId, host) as { payload: string; version: number; updated_at: string } | undefined;
    if (!row) {
      return null;
    }
    try {
      const payload: unknown = JSON.parse(row.payload);
      return aiHostConfigurationSchema.parse({
        ...payload as Record<string, unknown>,
        version: row.version,
        updatedAt: row.updated_at,
      });
    } catch {
      throw error('INVALID_AI_HOST_CONFIG', '宿主配置记录已损坏，无法读取');
    }
  }
  saveAIHostConfiguration(payload:AIHostConfigurationPayload,expectedVersion:number|null):AIHostConfiguration {
    this.ensureOpen();
    let config:AIHostConfigurationPayload;
    try{config=aiHostConfigurationPayloadSchema.parse(payload);}catch(cause){throw error('INVALID_AI_HOST_CONFIG',(cause as Error).message);}
    return this.transaction(()=>{
      const existing=this.getAIHostConfiguration(config.host);
      if(existing&&this.sameAIHostConfiguration(existing,config))return {value:existing,changed:false};
      if((existing?.version??null)!==expectedVersion)throw error('AI_HOST_CONFIG_CONFLICT','宿主配置已被更新，请重新读取');
      const version=(existing?.version??0)+1;
      const updatedAt=new Date().toISOString();
      this.db.prepare(`INSERT INTO ai_host_configurations(workspace_id,host,payload,version,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(workspace_id,host) DO UPDATE SET payload=excluded.payload,version=excluded.version,updated_at=excluded.updated_at`).run(this.workspaceId,config.host,JSON.stringify(config),version,updatedAt);
      return {value:{...config,version,updatedAt},changed:true};
    });
  }
  private sameAIHostConfiguration(current:AIHostConfiguration,payload:AIHostConfigurationPayload):boolean {
    const {version:_version,updatedAt:_updatedAt,...stored}=current;
    return JSON.stringify(stored)===JSON.stringify(payload);
  }
  listAIHostRuns(offset=0,batchId?:string):AIHostRunPage {
    this.ensureOpen();
    if(!Number.isSafeInteger(offset)||offset<0)throw error('INVALID_AI_HOST_RUN','分页参数无效');
    if(batchId!==undefined&&!/^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,159}$/u.test(batchId))throw error('INVALID_AI_HOST_RUN','批次标识无效');
    const rows=batchId===undefined
      ?this.db.prepare('SELECT payload,version,updated_at FROM ai_host_runs WHERE workspace_id=? ORDER BY updated_at DESC,run_id ASC LIMIT 51 OFFSET ?').all(this.workspaceId,offset) as {payload:string;version:number;updated_at:string}[]
      :this.db.prepare('SELECT payload,version,updated_at FROM ai_host_runs WHERE workspace_id=? AND batch_id=? ORDER BY updated_at DESC,run_id ASC LIMIT 51 OFFSET ?').all(this.workspaceId,batchId,offset) as {payload:string;version:number;updated_at:string}[];
    return {items:rows.slice(0,50).map(row=>this.aiHostRunFromRow(row)),nextOffset:rows.length>50?offset+50:null};
  }
  getAIHostRun(runId:string):AIHostRun|null {
    this.ensureOpen();
    const row=this.db.prepare('SELECT payload,version,updated_at FROM ai_host_runs WHERE workspace_id=? AND run_id=?').get(this.workspaceId,runId) as {payload:string;version:number;updated_at:string}|undefined;
    return row?this.aiHostRunFromRow(row):null;
  }
  private aiHostRunFromRow(row: { payload: string; version: number; updated_at: string }): AIHostRun {
    try {
      const payload: unknown = JSON.parse(row.payload);
      return aiHostRunSchema.parse({
        ...payload as Record<string, unknown>,
        version: row.version,
        updatedAt: row.updated_at,
      });
    } catch {
      throw error('INVALID_AI_HOST_RUN', '宿主运行记录已损坏，无法读取');
    }
  }
  createAIHostRun(input:AIHostRunCreateInput):{run:AIHostRun;created:boolean} {
    this.ensureOpen();
    let request:AIHostRunCreateInput;
    try{request=aiHostRunCreateInputSchema.parse(input);}catch(cause){throw error('INVALID_AI_HOST_RUN',(cause as Error).message);}
    return this.transaction<{run:AIHostRun;created:boolean}>(()=>{
      const requestJson=JSON.stringify(request);
      const prior=this.db.prepare('SELECT payload,version,updated_at,request_json FROM ai_host_runs WHERE workspace_id=? AND request_id=?').get(this.workspaceId,request.requestId) as {payload:string;version:number;updated_at:string;request_json:string}|undefined;
      if(prior){
        if(prior.request_json!==requestJson)throw error('AI_HOST_REQUEST_CONFLICT','请求标识已用于不同的运行参数');
        return {value:{run:this.aiHostRunFromRow(prior),created:false},changed:false};
      }
      if(this.db.prepare('SELECT 1 FROM ai_host_runs WHERE run_id=?').get(request.runId))throw error('AI_HOST_RUN_CONFLICT','运行标识已被占用');
      const batch=this.getFeedbackBatch(request.batchId);
      if(!batch)throw error('AI_HOST_BATCH_UNAVAILABLE','已发布批次不存在');
      if(batch.host!==request.host)throw error('AI_HOST_BATCH_UNAVAILABLE','批次宿主与运行配置不匹配');
      if(this.db.prepare("SELECT 1 FROM attempts WHERE status='active'").get())throw error('AI_HOST_ATTEMPT_ACTIVE','工作区已有有效处理尝试');
      if(this.db.prepare("SELECT 1 FROM ai_host_runs WHERE workspace_id=? AND status NOT IN ('succeeded','failed','stopped')").get(this.workspaceId))throw error('AI_HOST_RUN_ACTIVE','工作区已有未结束的宿主运行');
      const remaining=batch.items.some(item=>['unclaimed','continuable'].includes(item.status));
      if(!remaining)throw error('AI_HOST_BATCH_UNAVAILABLE','批次没有可继续处理的问题');
      const previousRunId=request.previousRunId??null;
      if(previousRunId){
        const previous=this.getAIHostRun(previousRunId);
        if(!previous||previous.workspaceId!==this.workspaceId||previous.batchId!==request.batchId||previous.host!==request.host||!['succeeded','failed','stopped'].includes(previous.status)||!previous.sessionId){
          throw error('AI_HOST_PREVIOUS_RUN_INVALID','续接运行必须引用同工作区、同批次、同宿主且已有会话的已结束记录');
        }
      }
      const now=new Date().toISOString();
      const run:AIHostRunPayload={
        runId:request.runId,
        requestId:request.requestId,
        workspaceId:this.workspaceId,
        batchId:request.batchId,
        host:request.host,
        sourceDirectory:request.sourceDirectory,
        claimRequestId:request.requestId,
        previousRunId,
        sessionId:null,
        turnId:null,
        pid:null,
        status:'starting',
        message:'正在启动宿主进程',
        exitCode:null,
        startedAt:now,
        finishedAt:null,
      };
      const version=1;
      this.db.prepare(`INSERT INTO ai_host_runs(run_id,workspace_id,request_id,batch_id,host,claim_request_id,previous_run_id,status,payload,request_json,version,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(run.runId,this.workspaceId,run.requestId,run.batchId,run.host,run.claimRequestId,run.previousRunId,run.status,JSON.stringify(run),requestJson,version,now,now);
      return {value:{run:{...run,version,updatedAt:now},created:true},changed:true};
    });
  }
  updateAIHostRun(input:AIHostRunUpdateInput):AIHostRun {
    this.ensureOpen();
    let request:AIHostRunUpdateInput;
    try{request=aiHostRunUpdateInputSchema.parse(input);}catch(cause){throw error('INVALID_AI_HOST_RUN',(cause as Error).message);}
    return this.transaction(()=>{
      const current=this.getAIHostRun(request.runId);
      if(!current)throw error('AI_HOST_RUN_NOT_FOUND','宿主运行记录不存在');
      if(['succeeded','failed','stopped'].includes(current.status))throw error('AI_HOST_RUN_CONFLICT','已结束的宿主运行不可再更新');
      if(request.patch.sessionId!==undefined&&current.sessionId!==null&&request.patch.sessionId!==current.sessionId)throw error('AI_HOST_RUN_CONFLICT','宿主会话标识不可替换');
      if(request.patch.status!==undefined&&!this.canTransitionAIHostRun(current.status,request.patch.status))throw error('AI_HOST_RUN_CONFLICT','宿主运行状态顺序无效');
      const {runId:_runId,expectedVersion:_expectedVersion,patch}=request;
      const nextPayload={...this.aiHostRunPayload(current),...patch};
      if(JSON.stringify(this.aiHostRunPayload(current))===JSON.stringify(nextPayload))return {value:current,changed:false};
      if(current.version!==request.expectedVersion)throw error('AI_HOST_RUN_CONFLICT','宿主运行已被更新，请重新读取');
      const version=current.version+1,updatedAt=new Date().toISOString();
      const result=this.db.prepare('UPDATE ai_host_runs SET status=?,payload=?,version=?,updated_at=? WHERE workspace_id=? AND run_id=? AND version=?').run(nextPayload.status,JSON.stringify(nextPayload),version,updatedAt,this.workspaceId,current.runId,current.version);
      if(Number(result.changes)!==1)throw error('AI_HOST_RUN_CONFLICT','宿主运行已被更新，请重新读取');
      return {value:{...nextPayload,version,updatedAt},changed:true};
    });
  }
  private aiHostRunPayload(run:AIHostRun):AIHostRunPayload {
    const {version:_version,updatedAt:_updatedAt,...payload}=run;
    return payload;
  }
  private canTransitionAIHostRun(from: AIHostRun['status'], to: AIHostRun['status']): boolean {
    const transitions: Record<AIHostRun['status'], AIHostRun['status'][]> = {
      starting: ['starting', 'running', 'waitingApproval', 'stopping', 'unknown'],
      running: ['running', 'waitingApproval', 'stopping', 'unknown'],
      waitingApproval: ['waitingApproval', 'running', 'stopping', 'unknown'],
      stopping: ['stopping', 'unknown'],
      unknown: ['unknown', 'running', 'waitingApproval', 'stopping'],
      succeeded: [],
      failed: [],
      stopped: [],
    };
    return transitions[from].includes(to);
  }
  confirmAIHostRunExit(input:AIHostRunConfirmExitInput):AIHostRun {
    this.ensureOpen();
    let request:AIHostRunConfirmExitInput;
    try{request=aiHostRunConfirmExitInputSchema.parse(input);}catch(cause){throw error('INVALID_AI_HOST_RUN',(cause as Error).message);}
    return this.transaction(()=>{
      const current=this.getAIHostRun(request.runId);
      if(!current)throw error('AI_HOST_RUN_NOT_FOUND','宿主运行记录不存在');
      if(['succeeded','failed','stopped'].includes(current.status)){
        const priorConfirmation=current.exitConfirmation;
        if(priorConfirmation){
          if(priorConfirmation.status===request.status&&priorConfirmation.message===request.message&&priorConfirmation.exitCode===request.exitCode)return {value:current,changed:false};
          throw error('AI_HOST_RUN_CONFLICT','已结束的宿主运行不能用不同的退出确认覆盖');
        }
        if(current.status===request.status&&current.message===request.message&&current.exitCode===request.exitCode)return {value:current,changed:false};
        throw error('AI_HOST_RUN_CONFLICT','宿主运行已按其他结果结束');
      }
      if(current.version!==request.expectedVersion)throw error('AI_HOST_RUN_CONFLICT','宿主运行已被更新，请重新读取');
      let attemptRow:{attempt_id:string;payload?:string;status:string}|undefined;
      if(request.status==='succeeded'){
        attemptRow=this.db.prepare('SELECT attempt_id,payload,status FROM attempts WHERE batch_id=? AND request_id=?').get(current.batchId,current.claimRequestId) as {attempt_id:string;payload:string;status:string}|undefined;
      }else{
        attemptRow=this.db.prepare('SELECT attempt_id,status FROM attempts WHERE batch_id=? AND request_id=?').get(current.batchId,current.claimRequestId) as {attempt_id:string;status:string}|undefined;
      }
      let attemptMatches=false;
      let missingReportCount=0;
      let itemCount=0;
      if(request.status==='succeeded'&&attemptRow&&typeof attemptRow.payload==='string'){
        const parsedAttempt=batchAttemptSchema.safeParse(JSON.parse(attemptRow.payload));
        if(parsedAttempt.success){
          const attempt=parsedAttempt.data;
          const attemptStatusMatches=(attemptRow.status==='active'&&attempt.status==='active')
            ||(attemptRow.status==='finished'&&(attempt.status==='active'||attempt.status==='finished'));
          attemptMatches=attempt.attemptId===attemptRow.attempt_id
            &&attemptStatusMatches
            &&attempt.workspaceId===this.workspaceId
            &&attempt.batchId===current.batchId
            &&attempt.claimRequestId===current.claimRequestId
            &&new Set(attempt.itemIds).size===attempt.itemIds.length;
          if(attemptMatches){
            itemCount=attempt.itemIds.length;
            const reportRows=this.db.prepare("SELECT DISTINCT review_id FROM feedback_events WHERE attempt_id=? AND kind IN ('report-fixed','report-noChange','report-blocked','report-needsRelocation')").all(attempt.attemptId) as {review_id:string}[];
            const reported=new Set(reportRows.map(row=>row.review_id));
            missingReportCount=attempt.itemIds.filter(itemId=>!reported.has(itemId)).length;
          }
        }
      }
      let finalStatus=request.status;
      let finalMessage=request.message;
      const exitDescription=request.exitCode===null?'未知':String(request.exitCode);
      if(request.status==='succeeded'&&!attemptMatches){
        finalStatus='failed';
        finalMessage=this.appendAIHostExitDetail(`宿主已退出（退出码 ${exitDescription}）。本轮没有匹配的批次领取记录。`,request.message);
      }else if(request.status==='succeeded'&&missingReportCount>0){
        finalStatus='failed';
        finalMessage=this.appendAIHostExitDetail(`宿主已退出（退出码 ${exitDescription}）。本轮有 ${missingReportCount}/${itemCount} 项缺少本轮处理回报。可从原批次继续。`,request.message);
      }
      if(attemptRow?.status==='active')this.finishAttemptWithinTransaction(current.batchId,attemptRow.attempt_id);
      const now=new Date().toISOString();
      const {exitConfirmation:_priorExitConfirmation,...basePayload}=this.aiHostRunPayload(current);
      const payload:AIHostRunPayload={...basePayload,status:finalStatus,message:finalMessage,exitCode:request.exitCode,...(finalStatus!==request.status||finalMessage!==request.message?{exitConfirmation:{status:request.status,message:request.message,exitCode:request.exitCode}}:{}),finishedAt:now};
      const version=current.version+1;
      const result=this.db.prepare('UPDATE ai_host_runs SET status=?,payload=?,version=?,updated_at=? WHERE workspace_id=? AND run_id=? AND version=?').run(payload.status,JSON.stringify(payload),version,now,this.workspaceId,current.runId,current.version);
      if(Number(result.changes)!==1)throw error('AI_HOST_RUN_CONFLICT','宿主运行已被更新，请重新读取');
      return {value:{...payload,version,updatedAt:now},changed:true};
    });
  }
  private appendAIHostExitDetail(prefix:string,rawMessage:string):string {
    const trimmed=rawMessage.trim();
    if(!trimmed)return prefix;
    const genericMessages=[
      '宿主已正常退出',
      '宿主正常退出',
      'Antigravity 已完成任务',
      'Codex 已完成任务',
      'Claude 已完成任务',
      'DSH 已完成任务',
    ];
    let detail=trimmed;
    for(const generic of genericMessages){
      if(detail===generic)return prefix;
      if(detail.startsWith(generic)){
        const remainder=detail.slice(generic.length).replace(/^[：:；;，,。\-\s]+/u,'').trim();
        if(!remainder)return prefix;
        detail=remainder;
        break;
      }
    }
    const separator=detail.startsWith('输出摘要')||detail.startsWith('宿主')?' ':' 宿主说明：';
    const combined=`${prefix}${separator}${detail}`;
    return combined.length<=4000?combined:`${combined.slice(0,3999)}…`;
  }
  recoverInterruptedAIHostRuns():number {
    this.ensureOpen();
    return this.transaction(()=>{
      const rows=this.db.prepare(`SELECT run_id,payload,version FROM ai_host_runs WHERE workspace_id=?
        AND status NOT IN ('succeeded','failed','stopped') ORDER BY run_id`).all(this.workspaceId) as {run_id:string;payload:string;version:number}[];
      if(!rows.length)return {value:0,changed:false};
      const now=new Date().toISOString();
      for(const row of rows){
        const current=JSON.parse(row.payload) as AIHostRunPayload;
        const payload={...current,status:'unknown' as const,message:'服务重启后等待确认宿主进程状态'};
        this.db.prepare('UPDATE ai_host_runs SET status=?,payload=?,version=?,updated_at=? WHERE run_id=? AND version=?').run(payload.status,JSON.stringify(payload),row.version+1,now,row.run_id,row.version);
      }
      return {value:rows.length,changed:true};
    });
  }
  getReviewDraft(reviewId:string):ReviewDraft|null { this.ensureOpen(); const row=this.db.prepare('SELECT payload,version,created_at,updated_at FROM review_drafts WHERE review_id=?').get(reviewId) as {payload:string;version:number;created_at:string;updated_at:string}|undefined; return row?{...JSON.parse(row.payload),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at}:null; }
  private issueFromRow(row:{payload:string;status:string;batch_id:string|null;attempt_id:string|null;base_revision_id:string|null;target_revision_id:string;review_revision_id:string|null;report_json:string|null;updated_at:string}):ReviewIssue {
    const value=JSON.parse(row.payload) as Omit<ReviewIssue,'status'|'batchId'|'attemptId'|'baseRevisionId'|'targetRevisionId'|'reviewRevisionId'|'report'|'updatedAt'>;
    const archivedAt=typeof value.archivedAt==='string'&&value.archivedAt.length>0?value.archivedAt:undefined;
    return {
      reviewId:value.reviewId,
      draft:value.draft,
      status:reviewStatusSchema.parse(row.status),
      batchId:row.batch_id,
      attemptId:row.attempt_id,
      baseRevisionId:row.base_revision_id,
      targetRevisionId:row.target_revision_id,
      reviewRevisionId:row.review_revision_id,
      report:row.report_json?JSON.parse(row.report_json) as FixReport:null,
      updatedAt:row.updated_at,
      ...(archivedAt!==undefined?{archivedAt}:{}),
    };
  }
  private getIssueRow(reviewId:string):ReviewIssue|null {const row=this.db.prepare('SELECT payload,status,batch_id,attempt_id,base_revision_id,target_revision_id,review_revision_id,report_json,updated_at FROM review_issues WHERE review_id=?').get(reviewId) as {payload:string;status:string;batch_id:string|null;attempt_id:string|null;base_revision_id:string|null;target_revision_id:string;review_revision_id:string|null;report_json:string|null;updated_at:string}|undefined;return row?this.issueFromRow(row):null;}
  private writeIssue(issue:ReviewIssue):void {
    const {status,batchId,attemptId,baseRevisionId,targetRevisionId,reviewRevisionId,report,updatedAt}=issue;
    const payload:Record<string,unknown>={reviewId:issue.reviewId,draft:issue.draft};
    if(status==='passed'&&typeof issue.archivedAt==='string'&&issue.archivedAt.length>0){
      payload.archivedAt=issue.archivedAt;
    }
    this.db.prepare('INSERT INTO review_issues(review_id,payload,status,batch_id,attempt_id,base_revision_id,target_revision_id,review_revision_id,report_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(review_id) DO UPDATE SET payload=excluded.payload,status=excluded.status,batch_id=excluded.batch_id,attempt_id=excluded.attempt_id,base_revision_id=excluded.base_revision_id,target_revision_id=excluded.target_revision_id,review_revision_id=excluded.review_revision_id,report_json=excluded.report_json,updated_at=excluded.updated_at').run(issue.reviewId,JSON.stringify(payload),status,batchId,attemptId,baseRevisionId,targetRevisionId,reviewRevisionId,report?JSON.stringify(report):null,updatedAt);
  }
  private snapshotPriorIssue(issue:ReviewIssue):void {if(!issue.batchId)return;const row=this.db.prepare('SELECT payload FROM feedback_batches WHERE batch_id=?').get(issue.batchId) as {payload:string}|undefined;if(!row)return;const batch=JSON.parse(row.payload) as FeedbackBatch;batch.items=batch.items.map(item=>item.reviewId===issue.reviewId?{...issue,draft:item.draft}:item);this.db.prepare('UPDATE feedback_batches SET payload=? WHERE batch_id=?').run(JSON.stringify(batch),issue.batchId);}
  private event(reviewId:string,kind:string,message:string,revisionId?:string,attemptId?:string):void {this.db.prepare('INSERT INTO feedback_events(review_id,at,kind,message,revision_id,attempt_id) VALUES(?,?,?,?,?,?)').run(reviewId,new Date().toISOString(),kind,message,revisionId??null,attemptId??null);}
  private projectLatestDraft(issue:ReviewIssue):ReviewIssue {if(!['returned','needsRelocation'].includes(issue.status))return issue;const draft=this.getReviewDraft(issue.reviewId);if(!draft)return issue;return {...issue,draft,targetRevisionId:draft.relocation?.revisionId??issue.targetRevisionId,updatedAt:draft.updatedAt};}
  private isFeedbackBatchArchivedHidden(issues:ReviewIssue[],hasActiveAttempt:boolean):boolean {
    if(hasActiveAttempt||issues.length===0)return false;
    return issues.every(issue=>issue.status==='passed'&&typeof issue.archivedAt==='string'&&issue.archivedAt.length>0);
  }
  private summarizeFeedbackBatch(batchPayload:string):{summary:FeedbackBatchPage['items'][number];hidden:boolean} {
    const batch=JSON.parse(batchPayload) as FeedbackBatch;
    const issues=batch.items.map(item=>{
      const current=this.getIssueRow(item.reviewId);
      return current?.batchId===batch.batchId?current:item;
    });
    const remaining=issues.filter(issue=>['unclaimed','continuable','needsRelocation','processing'].includes(issue.status)).length;
    const attempt=this.db.prepare("SELECT attempt_id FROM attempts WHERE batch_id=? AND status='active'").get(batch.batchId) as {attempt_id:string}|undefined;
    const hasActiveAttempt=Boolean(attempt);
    return {
      summary:{
        batchId:batch.batchId,
        workspaceId:this.workspaceId,
        host:batch.host,
        createdAt:batch.createdAt,
        count:batch.items.length,
        remaining,
        readyForReviewCount:issues.filter(issue=>issue.status==='readyForReview').length,
        attemptId:attempt?.attempt_id??null,
      },
      hidden:this.isFeedbackBatchArchivedHidden(issues,hasActiveAttempt),
    };
  }
  listReviewIssues(status:ReviewStatus|null,offset:number,includeArchived=false):ReviewIssuePage {
    this.ensureOpen();
    if(!Number.isSafeInteger(offset)||offset<0)throw error('INVALID_FEEDBACK','分页参数无效');
    if(status!==null&&!reviewStatusSchema.safeParse(status).success)throw error('INVALID_FEEDBACK','问题状态筛选无效');
    if(typeof includeArchived!=='boolean')throw error('INVALID_FEEDBACK','归档筛选参数无效');
    const query=`SELECT d.review_id,d.payload,d.version,d.created_at,d.updated_at,
      i.payload AS issue_payload,i.status,i.batch_id,i.attempt_id,i.base_revision_id,i.target_revision_id,i.review_revision_id,i.report_json,i.updated_at AS issue_updated_at
      FROM review_drafts d LEFT JOIN review_issues i ON i.review_id=d.review_id
      WHERE (? IS NULL OR COALESCE(i.status,'draft')=?)
        AND (? = 1 OR i.payload IS NULL OR json_extract(i.payload,'$.archivedAt') IS NULL)
      ORDER BY COALESCE(i.updated_at,d.updated_at) DESC,d.review_id ASC LIMIT 51 OFFSET ?`;
    const rows=this.db.prepare(query).all(status,status,includeArchived?1:0,offset) as {review_id:string;payload:string;version:number;created_at:string;updated_at:string;issue_payload:string|null;status:string|null;batch_id:string|null;attempt_id:string|null;base_revision_id:string|null;target_revision_id:string|null;review_revision_id:string|null;report_json:string|null;issue_updated_at:string|null}[];
    const items=rows.slice(0,50).map(row=>{
      const draft={...JSON.parse(row.payload),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at} as ReviewDraft;
      if(!row.status)return {reviewId:row.review_id,draft,status:'draft' as const,batchId:null,attemptId:null,baseRevisionId:null,targetRevisionId:draft.relocation?.revisionId??draft.evidence.revisionId,reviewRevisionId:null,report:null,updatedAt:row.updated_at};
      const issue=this.issueFromRow({payload:row.issue_payload!,status:row.status,batch_id:row.batch_id,attempt_id:row.attempt_id,base_revision_id:row.base_revision_id,target_revision_id:row.target_revision_id!,review_revision_id:row.review_revision_id,report_json:row.report_json,updated_at:row.issue_updated_at!});
      return ['returned','needsRelocation'].includes(issue.status)?{...issue,draft,targetRevisionId:draft.relocation?.revisionId??issue.targetRevisionId,updatedAt:draft.updatedAt}:issue;
    });
    return {items,nextOffset:rows.length>50?offset+50:null};
  }
  archivePassedIssues(reviewIds:string[]):ArchivePassedIssuesResult {
    this.ensureOpen();
    let parsed:ReturnType<typeof archivePassedIssuesInputSchema.parse>;
    try{parsed=archivePassedIssuesInputSchema.parse({reviewIds});}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}
    const uniqueIds:string[]=[];
    const seen=new Set<string>();
    for(const id of parsed.reviewIds){
      if(seen.has(id))continue;
      seen.add(id);
      uniqueIds.push(id);
    }
    return this.transaction(()=>{
      const archivedIds:string[]=[];
      const skippedIds:string[]=[];
      const touchedBatchIds=new Set<string>();
      let changed=false;
      const now=new Date().toISOString();
      for(const reviewId of uniqueIds){
        const issue=this.getIssueRow(reviewId);
        if(!issue||issue.status!=='passed'){
          skippedIds.push(reviewId);
          continue;
        }
        if(issue.batchId)touchedBatchIds.add(issue.batchId);
        // 已经移出过列表的保持幂等，不重复写入留痕事件
        if(typeof issue.archivedAt==='string'&&issue.archivedAt.length>0){
          archivedIds.push(reviewId);
          continue;
        }
        const archived:ReviewIssue={...issue,archivedAt:now};
        this.writeIssue(archived);
        this.event(reviewId,'archived','已从默认问题列表移出（保留历史留痕与统计）。',issue.reviewRevisionId??undefined,issue.attemptId??undefined);
        archivedIds.push(reviewId);
        changed=true;
      }
      const hiddenBatchIds:string[]=[];
      for(const batchId of touchedBatchIds){
        const row=this.db.prepare('SELECT payload FROM feedback_batches WHERE batch_id=?').get(batchId) as {payload:string}|undefined;
        if(!row)continue;
        if(this.summarizeFeedbackBatch(row.payload).hidden){
          hiddenBatchIds.push(batchId);
        }
      }
      return {value:{archivedIds,skippedIds,hiddenBatchIds},changed};
    });
  }
  getReviewIssue(reviewId:string):ReviewIssueDetail|null {this.ensureOpen();let item=this.getIssueRow(reviewId);if(!item){const draft=this.getReviewDraft(reviewId);if(!draft)return null;item={reviewId,draft,status:'draft',batchId:null,attemptId:null,baseRevisionId:null,targetRevisionId:draft.relocation?.revisionId??draft.evidence.revisionId,reviewRevisionId:null,report:null,updatedAt:draft.updatedAt};}else item=this.projectLatestDraft(item);const rows=this.db.prepare('SELECT sequence,at,kind,message,revision_id,attempt_id FROM feedback_events WHERE review_id=? ORDER BY sequence').all(reviewId) as {sequence:number;at:string;kind:string;message:string;revision_id:string|null;attempt_id:string|null}[];return {item,history:rows.map(row=>({sequence:row.sequence,at:row.at,kind:row.kind,message:row.message,...(row.revision_id?{revisionId:row.revision_id}:{}),...(row.attempt_id?{attemptId:row.attempt_id}:{})}))};}
  createFeedbackBatch(input:CreateFeedbackBatchInput):FeedbackBatch {
    this.ensureOpen();let request:CreateFeedbackBatchInput;try{request=createFeedbackBatchInputSchema.parse(input);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}
    return this.transaction(()=>{
      const requestJson=JSON.stringify(request),prior=this.db.prepare('SELECT request_json,payload FROM feedback_batches WHERE request_id=?').get(request.requestId) as {request_json:string;payload:string}|undefined;
      if(prior){const stored=JSON.parse(prior.payload) as FeedbackBatch;if(prior.request_json!==requestJson)throw error('FEEDBACK_CONFLICT','该请求标识已用于不同的批次内容');return {value:stored,changed:false};}
      const drafts=request.items.map(selected=>{const draft=this.getReviewDraft(selected.reviewId);if(!draft||draft.version!==selected.version)throw error('REVIEW_DRAFT_CONFLICT','所选草稿不存在或已更新，请重新读取');const existing=this.getIssueRow(selected.reviewId);if(existing&&existing.status!=='returned')throw error('REVIEW_ISSUE_UNAVAILABLE','所选问题当前不能进入新批次');return {draft,existing};});
      const batchId=`batch-${randomUUID()}`,createdAt=new Date().toISOString(),items:ReviewIssue[]=drafts.map(({draft,existing})=>({reviewId:draft.reviewId,draft,status:'unclaimed',batchId,attemptId:null,baseRevisionId:null,targetRevisionId:draft.relocation?.revisionId??existing?.targetRevisionId??draft.evidence.revisionId,reviewRevisionId:null,report:null,updatedAt:createdAt}));
      const batch:FeedbackBatch={batchId,workspaceId:this.workspaceId,host:request.host,createdAt,items,attempt:null};
      const legacy:ReviewBatch={batchId,workspaceId:this.workspaceId,items:items.map(issue=>({reviewId:issue.reviewId,evidenceId:issue.draft.evidence.screenshot??issue.draft.evidence.evidenceId,evidenceRevisionId:issue.draft.evidence.revisionId,targetRevisionId:issue.targetRevisionId,...(issue.draft.evidence.pageId?{pageId:issue.draft.evidence.pageId}:{}),locator:issue.draft.evidence.target?{...issue.draft.evidence.target}:{}}))};
      this.db.prepare('INSERT INTO batches(batch_id,payload) VALUES(?,?)').run(batchId,JSON.stringify(legacy));this.db.prepare('INSERT INTO feedback_batches VALUES(?,?,?,?,?)').run(batchId,request.requestId,requestJson,JSON.stringify(batch),createdAt);
      for(const item of items){
        const previous=drafts.find(value=>value.draft.reviewId===item.reviewId)?.existing;
        if(previous)this.snapshotPriorIssue(previous);
        this.writeIssue(item);
        this.event(item.reviewId,'submitted',`已提交到 ${request.host} 批次。`,undefined,undefined);
        if(item.draft.relocation){
          this.db.prepare('INSERT INTO published_review_targets(batch_id,review_id,payload) VALUES(?,?,?)').run(batchId,item.reviewId,JSON.stringify(item.draft.relocation));
        }
      }
      this.freezePublishedFlows(batchId,items);
      return {value:batch,changed:true};
    });
  }
  listFeedbackBatches(offset:number,includeArchived=false):FeedbackBatchPage {
    this.ensureOpen();
    if(!Number.isSafeInteger(offset)||offset<0)throw error('INVALID_FEEDBACK','分页参数无效');
    if(typeof includeArchived!=='boolean')throw error('INVALID_FEEDBACK','归档筛选参数无效');
    if(includeArchived){
      const rows=this.db.prepare('SELECT batch_id,payload FROM feedback_batches ORDER BY created_at DESC,batch_id ASC LIMIT 51 OFFSET ?').all(offset) as {batch_id:string;payload:string}[];
      const items=rows.slice(0,50).map(row=>this.summarizeFeedbackBatch(row.payload).summary);
      return {items,nextOffset:rows.length>50?offset+50:null};
    }
    const rows=this.db.prepare('SELECT batch_id,payload FROM feedback_batches ORDER BY created_at DESC,batch_id ASC').all() as {batch_id:string;payload:string}[];
    const visible:FeedbackBatchPage['items']=[];
    for(const row of rows){
      const {summary,hidden}=this.summarizeFeedbackBatch(row.payload);
      if(hidden)continue;
      visible.push(summary);
      if(visible.length>offset+50)break;
    }
    return {items:visible.slice(offset,offset+50),nextOffset:visible.length>offset+50?offset+50:null};
  }
  getFeedbackBatch(batchId:string):FeedbackBatch|null {this.ensureOpen();const row=this.db.prepare('SELECT payload FROM feedback_batches WHERE batch_id=?').get(batchId) as {payload:string}|undefined;if(!row)return null;const batch=JSON.parse(row.payload) as FeedbackBatch,attemptRow=this.db.prepare("SELECT payload FROM attempts WHERE batch_id=? AND status='active' ORDER BY rowid DESC LIMIT 1").get(batchId) as {payload:string}|undefined;return {...batch,items:batch.items.map(item=>{const current=this.getIssueRow(item.reviewId);return current?.batchId===batchId?{...current,draft:item.draft}:item;}),attempt:attemptRow?JSON.parse(attemptRow.payload) as BatchAttempt:null};}
  listPublishedReviews(options:{batchId?:string;status?:ReviewStatus;offset?:number}={}):PublishedReviewPage {
    this.ensureOpen();
    let parsed;
    try { parsed=publishedReviewListOptionsSchema.parse(options); }
    catch(cause) { throw error('INVALID_PUBLISHED_QUERY',(cause as Error).message); }
    const batchRows=parsed.batchId
      ? this.db.prepare('SELECT batch_id FROM feedback_batches WHERE batch_id=?').all(parsed.batchId) as {batch_id:string}[]
      : this.db.prepare('SELECT batch_id FROM feedback_batches ORDER BY created_at DESC,batch_id ASC').all() as {batch_id:string}[];
    const summaries:PublishedReviewSummary[]=[];
    for(const row of batchRows){
      const batch=this.getFeedbackBatch(row.batch_id);
      if(!batch)continue;
      for(const item of batch.items){
        if(item.status==='draft')continue;
        if(parsed.status&&item.status!==parsed.status)continue;
        summaries.push({
          batchId:batch.batchId,
          reviewId:item.reviewId,
          status:item.status,
          title:item.draft.fields.expected,
          pageId:item.draft.evidence.pageId??null,
          pagePath:item.draft.evidence.path,
          evidenceRevisionId:item.draft.evidence.revisionId,
          targetRevisionId:item.targetRevisionId,
          baseRevisionId:item.baseRevisionId,
          attemptId:item.attemptId,
          version:item.draft.version,
          updatedAt:item.updatedAt,
        });
      }
    }
    summaries.sort((left,right)=>right.updatedAt.localeCompare(left.updatedAt)||left.batchId.localeCompare(right.batchId)||left.reviewId.localeCompare(right.reviewId));
    const offset=parsed.offset;
    return {items:summaries.slice(offset,offset+50),nextOffset:summaries.length>offset+50?offset+50:null};
  }
  getPublishedReview(batchId:string,reviewId:string):PublishedReviewDetail|null {
    this.ensureOpen();
    const batch=this.getFeedbackBatch(batchId);
    const item=batch?.items.find(candidate=>candidate.reviewId===reviewId);
    if(!batch||!item)return null;
    const target=this.db.prepare('SELECT payload FROM published_review_targets WHERE batch_id=? AND review_id=?').get(batchId,reviewId) as {payload:string}|undefined;
    const flowRows=this.db.prepare('SELECT flow_id FROM published_flows WHERE batch_id=? ORDER BY flow_id').all(batchId) as {flow_id:string}[];
    const events=this.db.prepare('SELECT sequence,at,kind,message,revision_id,attempt_id FROM feedback_events WHERE review_id=? ORDER BY sequence').all(reviewId) as {sequence:number;at:string;kind:string;message:string;revision_id:string|null;attempt_id:string|null}[];
    const currentIssue=this.getIssueRow(reviewId);
    const confirmedTarget=target
      ? JSON.parse(target.payload) as NonNullable<ReviewDraft['relocation']>
      : currentIssue?.batchId===batchId&&currentIssue.draft.relocation
        ? currentIssue.draft.relocation
        : item.draft.relocation??null;
    return {
      batchId,
      item,
      currentTarget:confirmedTarget,
      evidenceRevisionId:item.draft.evidence.revisionId,
      targetRevisionId:item.targetRevisionId,
      baseRevisionId:item.baseRevisionId,
      flowIds:flowRows.map(flow=>flow.flow_id).filter(flowId=>this.publishedFlowReferencesReview(batchId,flowId,reviewId)),
      history:events.map(event=>({sequence:event.sequence,at:event.at,kind:event.kind,message:event.message,...(event.revision_id?{revisionId:event.revision_id}:{}),...(event.attempt_id?{attemptId:event.attempt_id}:{})})),
    };
  }
  getReviewVerification(reviewId: string, batchId?: string): ReviewVerificationContext | null {
    this.ensureOpen();
    const selectedBatchId = batchId ?? this.getIssueRow(reviewId)?.batchId ?? undefined;
    if (selectedBatchId) {
      const published = this.getPublishedReview(selectedBatchId, reviewId);
      if (!published) return null;
      const currentIssue = this.getIssueRow(reviewId);
      const isCurrentBatch = currentIssue?.batchId === selectedBatchId;
      const oldResult = isCurrentBatch ? null : this.latestSubmittedIssue(selectedBatchId, reviewId);
      const history = this.historyForBatch(selectedBatchId, reviewId, published.history);
      const needsLegacyRecovery = !isCurrentBatch
        && oldResult?.report != null
        && published.item.report === null
        && published.item.attemptId === null;
      const item = needsLegacyRecovery
        ? this.restorePublishedIssue(published.item, oldResult, history)
        : published.item;
      const flows = published.flowIds
        .map(flowId => this.getPublishedFlow(selectedBatchId, flowId))
        .filter((flow): flow is RecordedFlow => flow !== null);
      return {
        workspaceId: this.workspaceId,
        reviewId,
        batchId: selectedBatchId,
        item,
        history,
        sourceDraft: published.item.draft,
        currentTarget: published.currentTarget,
        evidenceRevisionId: published.evidenceRevisionId,
        targetRevisionId: published.targetRevisionId,
        baseRevisionId: item.baseRevisionId,
        reviewRevisionId: item.reviewRevisionId,
        flowSummaries: flows.map(flow => ({
          flowId: flow.flowId,
          name: flow.name,
          version: flow.version,
          revisionId: flow.revisionId,
          stepCount: flow.steps.length,
          reconstructible: flow.reconstructible,
        })),
      };
    }

    const draft = this.getReviewDraft(reviewId);
    if (!draft) return null;
    const detail = this.getReviewIssue(reviewId);
    return {
      workspaceId: this.workspaceId,
      reviewId,
      batchId: null,
      item: detail?.item ?? null,
      history: detail?.history ?? [],
      sourceDraft: draft,
      currentTarget: draft.relocation ?? null,
      evidenceRevisionId: draft.evidence.revisionId,
      targetRevisionId: draft.relocation?.revisionId ?? draft.evidence.revisionId,
      baseRevisionId: detail?.item.baseRevisionId ?? null,
      reviewRevisionId: detail?.item.reviewRevisionId ?? null,
      flowSummaries: [],
    };
  }
  private latestSubmittedIssue(batchId: string, reviewId: string): ReviewIssue | null {
    const rows = this.db.prepare(
      'SELECT payload,result_json FROM feedback_submissions ORDER BY rowid DESC',
    ).all() as { payload: string; result_json: string }[];
    for (const row of rows) {
      try {
        const request = JSON.parse(row.payload) as { batchId?: string };
        if (request.batchId !== batchId) continue;
        const results = JSON.parse(row.result_json) as ReviewIssue[];
        const item = results.find(result => result.reviewId === reviewId);
        if (item) return item;
      } catch {
        continue;
      }
    }
    return null;
  }
  private historyForBatch(
    batchId: string,
    reviewId: string,
    history: PublishedReviewDetail['history'],
  ): PublishedReviewDetail['history'] {
    const batchRows = this.db.prepare(
      'SELECT batch_id,payload FROM feedback_batches ORDER BY rowid',
    ).all() as { batch_id: string; payload: string }[];
    const reviewBatches = batchRows.filter(row => {
      try {
        const batch = JSON.parse(row.payload) as FeedbackBatch;
        return batch.items.some(item => item.reviewId === reviewId);
      } catch {
        return false;
      }
    });
    const submittedEvents = history.filter(event => event.kind === 'submitted');
    if (reviewBatches.length === submittedEvents.length) {
      const selectedIndex = reviewBatches.findIndex(row => row.batch_id === batchId);
      if (selectedIndex >= 0) {
        const start = submittedEvents[selectedIndex]!.sequence;
        const end = submittedEvents[selectedIndex + 1]?.sequence ?? Number.POSITIVE_INFINITY;
        return history.filter(event => event.sequence >= start && event.sequence < end);
      }
    }

    // 旧库缺少完整提交标记时，仅保留可由 attempt 外键明确归属的事件。
    const rows = this.db.prepare(
      'SELECT payload FROM attempts WHERE batch_id=?',
    ).all(batchId) as { payload: string }[];
    const attemptIds = new Set<string>();
    for (const row of rows) {
      try {
        const attempt = JSON.parse(row.payload) as BatchAttempt;
        attemptIds.add(attempt.attemptId);
      } catch {
        continue;
      }
    }
    return history.filter(event => event.attemptId !== undefined && attemptIds.has(event.attemptId));
  }
  private restorePublishedIssue(
    frozen: ReviewIssue,
    submitted: ReviewIssue | null,
    history: PublishedReviewDetail['history'],
  ): ReviewIssue {
    const restored = submitted && !frozen.report
      ? { ...frozen, report: submitted.report, baseRevisionId: frozen.baseRevisionId ?? submitted.baseRevisionId }
      : frozen;
    const latestTransition = [...history].reverse().find(event =>
      ['revision-linked', 'revision-unlinked', 'revision-matched', 'passed', 'returned'].includes(event.kind),
    );
    let item = restored;
    if (latestTransition && ['revision-linked', 'revision-unlinked', 'revision-matched'].includes(latestTransition.kind)) {
      item = {
        ...item,
        status: latestTransition.kind === 'revision-unlinked' ? 'continuable' : 'readyForReview',
        reviewRevisionId: latestTransition.kind === 'revision-unlinked' ? null : latestTransition.revisionId ?? item.reviewRevisionId,
      };
    }
    if (latestTransition && ['passed', 'returned'].includes(latestTransition.kind)) {
      item = {
        ...item,
        status: latestTransition.kind as 'passed' | 'returned',
        reviewRevisionId: latestTransition.revisionId ?? item.reviewRevisionId,
        updatedAt: latestTransition.at,
      };
    }
    return { ...item, draft: frozen.draft };
  }
  getPublishedFlow(batchId:string,flowId:string):RecordedFlow|null {
    this.ensureOpen();
    const row=this.db.prepare('SELECT payload FROM published_flows WHERE batch_id=? AND flow_id=?').get(batchId,flowId) as {payload:string}|undefined;
    return row?JSON.parse(row.payload) as RecordedFlow:null;
  }
  getPublishedEvidenceReference(batchId:string,evidenceId:string):Omit<PublishedEvidence,'base64'>|null {
    this.ensureOpen();
    const batch=this.getFeedbackBatch(batchId);
    if(!batch)return null;
    const candidateIds=new Set<string>();
    for(const item of batch.items){
      const evidence=item.draft.evidence;
      const finalScreenshot=evidence.screenshot??evidence.evidenceId;
      if(evidenceId===evidence.evidenceId||evidenceId===finalScreenshot)candidateIds.add(finalScreenshot);
      if(item.draft.attachments.some(attachment=>attachment.evidenceId===evidenceId))candidateIds.add(evidenceId);
    }
    if(candidateIds.size!==1)return null;
    const resolvedId=[...candidateIds][0]!;
    const object=this.findObjectByEvidence(resolvedId);
    if(!object||object.sizeBytes>8*1024*1024)return null;
    const attachment=batch.items.flatMap(item=>item.draft.attachments).find(item=>item.evidenceId===resolvedId);
    const image=batch.items.some(item=>(item.draft.evidence.screenshot??item.draft.evidence.evidenceId)===resolvedId);
    return {
      evidenceId:resolvedId,
      mimeType:image?'image/png':'application/octet-stream',
      ...(attachment?{fileName:attachment.fileName}:{}),
      sizeBytes:object.sizeBytes,
      sha256:object.sha256,
    };
  }
  private publishedFlowReferencesReview(batchId:string,flowId:string,reviewId:string):boolean {
    const flow=this.getPublishedFlow(batchId,flowId);
    const review=this.getPublishedReviewEvidenceIds(batchId,reviewId);
    if(!flow||!review)return false;
    return flow.steps.some(step=>(step.evidenceIds??[]).some(id=>review.has(id)));
  }
  private getPublishedReviewEvidenceIds(batchId:string,reviewId:string):Set<string>|null {
    const batch=this.getFeedbackBatch(batchId);
    const item=batch?.items.find(candidate=>candidate.reviewId===reviewId);
    return item?new Set([item.draft.evidence.evidenceId,...(item.draft.evidence.attachments??[]),...item.draft.attachments.map(attachment=>attachment.evidenceId)]):null;
  }
  private freezePublishedFlows(batchId:string,items:ReviewIssue[]):void {
    const selectedEvidenceIds=new Set(items.map(item=>item.draft.evidence.evidenceId));
    const rows=this.db.prepare("SELECT payload,version,created_at,updated_at FROM recorded_flows WHERE json_extract(payload,'$.status')='saved' ORDER BY flow_id").all() as {payload:string;version:number;created_at:string;updated_at:string}[];
    for(const row of rows){
      const flow={...JSON.parse(row.payload),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at} as RecordedFlow;
      if(!flow.steps.some(step=>(step.evidenceIds??[]).some(id=>selectedEvidenceIds.has(id))))continue;
      this.db.prepare('INSERT INTO published_flows(batch_id,flow_id,payload) VALUES(?,?,?)').run(batchId,flow.flowId,JSON.stringify(flow));
    }
  }
  addFeedbackComment(reviewId:string,text:string):ReviewIssueDetail {this.ensureOpen();let comment:string;try{comment=feedbackCommentSchema.parse(text);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}return this.transaction(()=>{const issue=this.getIssueRow(reviewId);if(!issue)throw error('REVIEW_ISSUE_NOT_FOUND','问题不存在');this.event(reviewId,'comment',comment,undefined,issue.attemptId??undefined);return {value:this.getReviewIssue(reviewId)!,changed:true};});}
  resumeFeedbackBatch(batchId:string):FeedbackBatch {this.ensureOpen();return this.transaction(()=>{const batch=this.getFeedbackBatch(batchId);if(!batch)throw error('FEEDBACK_BATCH_NOT_FOUND','反馈批次不存在');if(this.db.prepare("SELECT 1 FROM attempts WHERE batch_id=? AND status='active'").get(batchId))throw error('ATTEMPT_ACTIVE','原批次仍有有效尝试');return {value:batch,changed:false};});}
  resolveFeedbackRevision(reviewId:string,revisionId:string|null,reason:string,expectedBatchId?:string|null):ReviewIssue {this.ensureOpen();let why:string;try{why=feedbackReasonSchema.parse(reason);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}return this.transaction(()=>{const issue=this.getIssueRow(reviewId);if(!issue)throw error('REVIEW_ISSUE_NOT_FOUND','问题不存在');if(expectedBatchId!==undefined&&issue.batchId!==expectedBatchId)throw error('REVIEW_BATCH_CONFLICT','问题已不属于所选批次，请刷新后重试');const allowed=revisionId?['waitingRevision','continuable','readyForReview','returned']:['waitingRevision','continuable'];if(!allowed.includes(issue.status))throw error('INVALID_REVIEW_STATE','该问题当前不能人工关联修订');if(revisionId&&!this.getRevision(revisionId))throw error('REVISION_UNAVAILABLE','关联修订不存在');const floorRevisionId=issue.baseRevisionId||issue.draft.evidence.revisionId;if(revisionId&&floorRevisionId&&this.getRevision(floorRevisionId)&&!this.isRevisionAtOrAfter(revisionId,floorRevisionId))throw error('INVALID_REVIEW_STATE','关联修订不能早于问题起始修订');const updated={...issue,status:revisionId?'readyForReview' as const:'continuable' as const,reviewRevisionId:revisionId,updatedAt:new Date().toISOString()};this.writeIssue(updated);this.event(reviewId,revisionId?'revision-linked':'revision-unlinked',why,revisionId??undefined,issue.attemptId??undefined);return {value:updated,changed:true};});}
  decideFeedbackIssue(reviewId:string,revisionId:string,decision:'pass'|'return',reason:string,expectedBatchId?:string|null):ReviewIssue {this.ensureOpen();let choice:string,why:string;try{choice=feedbackDecisionSchema.parse(decision);why=feedbackReasonSchema.parse(reason);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}return this.transaction(()=>{const issue=this.getIssueRow(reviewId);if(!issue)throw error('REVIEW_ISSUE_NOT_FOUND','问题不存在');if(expectedBatchId!==undefined&&issue.batchId!==expectedBatchId)throw error('REVIEW_BATCH_CONFLICT','问题已不属于所选批次，请刷新后重试');if(issue.status!=='readyForReview'||issue.reviewRevisionId!==revisionId||!this.getRevision(revisionId))throw error('INVALID_REVIEW_STATE','问题尚未关联可复验修订');const updated={...issue,status:choice==='pass'?'passed' as const:'returned' as const,updatedAt:new Date().toISOString()};this.writeIssue(updated);this.event(reviewId,choice==='pass'?'passed':'returned',why,revisionId,issue.attemptId??undefined);return {value:updated,changed:true};});}
  returnUnfinishedFeedbackIssue(reviewId:string,reason:string,expectedBatchId?:string|null):ReviewIssue {
    this.ensureOpen();
    let why:string;
    try{why=feedbackReasonSchema.parse(reason);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}
    return this.transaction(()=>{
      const issue=this.getIssueRow(reviewId);
      if(!issue)throw error('REVIEW_ISSUE_NOT_FOUND','问题不存在');
      if(expectedBatchId!==undefined&&issue.batchId!==expectedBatchId)throw error('REVIEW_BATCH_CONFLICT','问题已不属于所选批次，请刷新后重试');
      if(issue.batchId&&this.db.prepare("SELECT 1 FROM attempts WHERE batch_id=? AND status='active'").get(issue.batchId))throw error('ATTEMPT_ACTIVE','当前批次仍有活动尝试，请等待完成后再退回');
      if(!['continuable','needsRelocation','waitingRevision'].includes(issue.status))throw error('INVALID_REVIEW_STATE','仅未完成或待补充的问题可直接退回待提交');
      const updated={...issue,status:'returned' as const,updatedAt:new Date().toISOString()};
      this.writeIssue(updated);
      this.event(reviewId,'returned',why,issue.reviewRevisionId??issue.targetRevisionId,issue.attemptId??undefined);
      return {value:updated,changed:true};
    });
  }
  submitFeedbackFix(input:ReviewSubmit):ReviewIssue[] {this.ensureOpen();let request:ReviewSubmit;try{request=reviewSubmitSchema.parse(input);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}if(request.workspaceId!==this.workspaceId)throw error('WORKSPACE_MISMATCH','回报属于其他工作区');if(new Set(request.items.map(item=>item.reviewId)).size!==request.items.length)throw error('INVALID_FEEDBACK','同一回报内问题 ID 不得重复');return this.transaction(()=>{
    const payloadJson=JSON.stringify(request),prior=this.db.prepare('SELECT payload,result_json FROM feedback_submissions WHERE request_id=?').get(request.requestId) as {payload:string;result_json:string}|undefined;if(prior){if(prior.payload!==payloadJson)throw error('FEEDBACK_CONFLICT','该回报请求标识已用于不同内容');return {value:JSON.parse(prior.result_json) as ReviewIssue[],changed:false};}
    const batchRow=this.db.prepare('SELECT 1 FROM feedback_batches WHERE batch_id=?').get(request.batchId);if(!batchRow)throw error('BATCH_NOT_FOUND','批次不存在');const attemptRow=this.db.prepare('SELECT payload,status FROM attempts WHERE attempt_id=? AND batch_id=?').get(request.attemptId,request.batchId) as {payload:string;status:string}|undefined;if(!attemptRow)throw error('ATTEMPT_NOT_FOUND','尝试不存在');if(attemptRow.status!=='active')throw error('ATTEMPT_FINISHED','尝试已结束');const attempt=JSON.parse(attemptRow.payload) as BatchAttempt;
    const results:ReviewIssue[]=[];
    for(const raw of request.items){let report:FixReport;try{report=fixReportSchema.parse(raw);}catch(cause){throw error('INVALID_FEEDBACK',(cause as Error).message);}if(!attempt.itemIds.includes(report.reviewId))throw error('FEEDBACK_ITEM_MISMATCH','问题不属于本次领取项');const issue=this.getIssueRow(report.reviewId);if(!issue||issue.batchId!==request.batchId||issue.attemptId!==attempt.attemptId)throw error('FEEDBACK_ITEM_MISMATCH','问题不属于当前批次或尝试');if(!['processing','waitingRevision'].includes(issue.status))throw error('INVALID_REVIEW_STATE','该问题已有最终回报或不能被覆盖');
      let status:ReviewStatus='processing',reviewRevisionId=issue.reviewRevisionId;
      if(report.result==='fixed'||report.result==='noChange'){const check=report.targetCheck;if(!this.getRevision(check.checkedRevisionId)||!this.getRevision(check.evidenceRevisionId)||!this.getRevision(check.targetRevisionId)||check.evidenceRevisionId!==issue.draft.evidence.revisionId||check.targetRevisionId!==issue.targetRevisionId)throw error('INVALID_FEEDBACK','目标核对修订与问题原定位不匹配');if(report.result==='fixed'){if(check.checkedRevisionId!==attempt.baseRevisionId)throw error('INVALID_FEEDBACK','修改前核对修订必须是本次实际起始修订');const match=this.matchReportRevision(report,attempt.baseRevisionId);if(match){status='readyForReview';reviewRevisionId=match;}else status='waitingRevision';}else{if(!this.isRevisionAtOrAfter(check.checkedRevisionId,attempt.baseRevisionId))throw error('INVALID_FEEDBACK','无修改核查修订早于本次起始修订');const checked=this.getRevision(check.checkedRevisionId)!;for(const file of report.checkedFiles){if(!checked.files.some(candidate=>candidate.path===file.path&&candidate.sha256===file.sha256))throw error('INVALID_FEEDBACK','无修改核查文件与所选修订哈希不一致');}status='readyForReview';reviewRevisionId=check.checkedRevisionId;}}
      else if(report.result==='needsRelocation'){if(!this.getRevision(report.evidenceRevisionId)||report.evidenceRevisionId!==issue.draft.evidence.revisionId)throw error('INVALID_FEEDBACK','待重新定位回报的原证据修订不匹配');status='needsRelocation';}
      const updated={...issue,status,report,reviewRevisionId,updatedAt:new Date().toISOString()};this.writeIssue(updated);this.event(issue.reviewId,`report-${report.result}`,report.note,reviewRevisionId??undefined,attempt.attemptId);results.push(updated);
    }
    for(const result of results)if(result.report?.result==='blocked'){this.event(result.reviewId,'blocked',result.report.reason,undefined,attempt.attemptId);}
    if(request.finishAttempt){this.db.prepare("UPDATE attempts SET status='finished' WHERE attempt_id=?").run(attempt.attemptId);for(const itemId of attempt.itemIds){const issue=this.getIssueRow(itemId);if(issue?.attemptId===attempt.attemptId&&issue.status==='processing'){const updated={...issue,status:'continuable' as const,updatedAt:new Date().toISOString()};this.writeIssue(updated);this.event(itemId,'attempt-finished','尝试结束，可从原批次继续。',undefined,attempt.attemptId);}}}
    const finalResults=results.map(item=>this.getIssueRow(item.reviewId)!);
    this.db.prepare('INSERT INTO feedback_submissions VALUES(?,?,?)').run(request.requestId,payloadJson,JSON.stringify(finalResults));return {value:finalResults,changed:true};
  });}
  private revisionOrder():string[]{return (this.db.prepare('SELECT revision_id FROM revisions ORDER BY CAST(SUBSTR(revision_id,2) AS INTEGER)').all() as {revision_id:string}[]).map(row=>row.revision_id);}
  private isRevisionAtOrAfter(candidate:string,base:string):boolean {const order=this.revisionOrder(),candidateIndex=order.indexOf(candidate),baseIndex=order.indexOf(base);return candidateIndex>=0&&baseIndex>=0&&candidateIndex>=baseIndex;}
  private matchingRevisionIdsAfter(baseRevisionId:string):string[]{const ids=this.revisionOrder(),index=ids.indexOf(baseRevisionId);return index<0?[]:ids.slice(index+1);}
  private matchReportRevision(report:FixReport,baseRevisionId:string):string|null {if(report.result!=='fixed')return null;const snapshots=this.matchingRevisionIdsAfter(baseRevisionId).map(revisionId=>{const revision=this.getRevision(revisionId);return revision?{revisionId,files:revision.files.map(file=>({path:file.path,sha256:file.sha256}))}:null;}).filter((item):item is {revisionId:string;files:{path:string;sha256:string}[]}=>!!item);return firstMatchingRevision(report.changes,snapshots);}
  private reconcileWaitingFeedback():void {const rows=this.db.prepare("SELECT review_id FROM review_issues WHERE status='waitingRevision'").all() as {review_id:string}[];for(const row of rows){const issue=this.getIssueRow(row.review_id);if(!issue?.report||issue.report.result!=='fixed'||!issue.baseRevisionId)continue;const revisionId=this.matchReportRevision(issue.report,issue.baseRevisionId);if(!revisionId)continue;const updated={...issue,status:'readyForReview' as const,reviewRevisionId:revisionId,updatedAt:new Date().toISOString()};this.writeIssue(updated);this.event(issue.reviewId,'revision-matched','文件状态与回报匹配，已关联复验修订。',revisionId,issue.attemptId??undefined);}}
  saveReviewDraft(input:ReviewDraftPayload,expectedVersion:number|null):ReviewDraft {
    this.ensureOpen();
    let payload:ReviewDraftPayload;
    try{payload=reviewDraftPayloadSchema.parse(input);}catch(cause){throw error('INVALID_REVIEW_DRAFT',(cause as Error).message);}
    if(payload.evidence.workspaceId!==this.workspaceId)throw error('WORKSPACE_MISMATCH','证据属于其他工作区');
    return this.transaction(()=>{
      const current=this.getReviewDraft(payload.reviewId);
      const linkedIssue=this.getIssueRow(payload.reviewId);
      if(current&&this.sameReviewDraft(current,payload))return {value:current,changed:false};
      if((current?.version??null)!==expectedVersion)throw error(current?'REVIEW_DRAFT_CONFLICT':'REVIEW_DRAFT_NOT_FOUND','草稿已被更新或不存在，请重新读取');
      if(linkedIssue&&linkedIssue.status!=='returned'&&linkedIssue.status!=='needsRelocation')throw error('REVIEW_DRAFT_PUBLISHED','已发布问题不可直接修改草稿');
      if(linkedIssue?.status==='needsRelocation'&&(!payload.relocation||JSON.stringify(payload.fields)!==JSON.stringify(current?.fields)||JSON.stringify(payload.evidence)!==JSON.stringify(current?.evidence)||JSON.stringify(payload.attachments)!==JSON.stringify(current?.attachments)))throw error('REVIEW_DRAFT_PUBLISHED','待重新定位的问题只能确认新定位，不能修改原证据、附件或问题内容');
      this.validateFrozenEvidence(payload,current);
      this.validateDraftReferences(payload);
      this.validateRelocation(payload);
      const now=new Date().toISOString(),version=(current?.version??0)+1;
      if(current)this.db.prepare('UPDATE review_drafts SET payload=?,version=?,updated_at=? WHERE review_id=?').run(JSON.stringify(payload),version,now,payload.reviewId);
      else this.db.prepare('INSERT INTO review_drafts VALUES(?,?,?,?,?)').run(payload.reviewId,JSON.stringify(payload),version,now,now);
      const saved={...payload,version,createdAt:current?.createdAt??now,updatedAt:now};
      if(linkedIssue?.status==='needsRelocation'){
        const updated={...linkedIssue,draft:saved,status:'continuable' as const,targetRevisionId:payload.relocation!.revisionId,updatedAt:now};
        this.writeIssue(updated);this.event(payload.reviewId,'relocated','已人工确认新定位，可从原批次继续。',payload.relocation!.revisionId,linkedIssue.attemptId??undefined);
        if(linkedIssue.batchId){
          this.db.prepare(`INSERT INTO published_review_targets(batch_id,review_id,payload) VALUES(?,?,?)
            ON CONFLICT(batch_id,review_id) DO UPDATE SET payload=excluded.payload`).run(linkedIssue.batchId,payload.reviewId,JSON.stringify(payload.relocation));
        }
      }
      return {value:saved,changed:true};
    });
  }
  deleteReviewDrafts(reviewIds:string[]):DeleteReviewDraftsResult {
    this.ensureOpen();
    let parsed:ReturnType<typeof deleteReviewDraftsInputSchema.parse>;
    try{parsed=deleteReviewDraftsInputSchema.parse({reviewIds});}catch(cause){throw error('INVALID_REVIEW_DRAFT',(cause as Error).message);}
    const uniqueIds:string[]=[];
    const seen=new Set<string>();
    for(const id of parsed.reviewIds){
      if(seen.has(id))continue;
      seen.add(id);
      uniqueIds.push(id);
    }
    return this.transaction(()=>{
      const deletedIds:string[]=[];
      const skippedIds:string[]=[];
      const hasDraft=this.db.prepare('SELECT 1 FROM review_drafts WHERE review_id=?');
      const hasIssue=this.db.prepare('SELECT 1 FROM review_issues WHERE review_id=?');
      const hasEvent=this.db.prepare('SELECT 1 FROM feedback_events WHERE review_id=? LIMIT 1');
      const hasPublishedTarget=this.db.prepare('SELECT 1 FROM published_review_targets WHERE review_id=? LIMIT 1');
      const removeDraft=this.db.prepare('DELETE FROM review_drafts WHERE review_id=?');
      for(const reviewId of uniqueIds){
        if(!hasDraft.get(reviewId)||hasIssue.get(reviewId)||hasEvent.get(reviewId)||hasPublishedTarget.get(reviewId)){
          skippedIds.push(reviewId);
          continue;
        }
        removeDraft.run(reviewId);
        deletedIds.push(reviewId);
      }
      return {value:{deletedIds,skippedIds},changed:deletedIds.length>0};
    });
  }
  private sameReviewDraft(current:ReviewDraft,payload:ReviewDraftPayload):boolean {
    const {version:_version,createdAt:_createdAt,updatedAt:_updatedAt,...stored}=current;
    return JSON.stringify(stored)===JSON.stringify(payload);
  }
  private validateFrozenEvidence(payload:ReviewDraftPayload,current:ReviewDraft|null):void {
    const evidence=payload.evidence;
    if(current){
      const {evidenceId:_oldId,screenshot:_oldScreenshot,...oldFrozen}=current.evidence;
      const {evidenceId:_newId,screenshot:_newScreenshot,...newFrozen}=evidence;
      if(JSON.stringify(oldFrozen)!==JSON.stringify(newFrozen))throw error('INVALID_REVIEW_DRAFT','原证据现场信息不可被草稿编辑覆盖');
    }
    const revision=this.getRevision(evidence.revisionId);
    if(!revision)throw error('INVALID_REVIEW_DRAFT','原证据修订不存在');
    if(!revision.files.some(file=>file.path===evidence.path)||!evidence.path.toLowerCase().endsWith('.html'))throw error('INVALID_REVIEW_DRAFT','证据路径必须是指定快照中的 HTML');
    if(evidence.pageId&&!revision.project.modules.some(module=>module.pages.some(page=>page.id===evidence.pageId&&projectPagePath(module.directory,page.path)===evidence.path)))throw error('INVALID_REVIEW_DRAFT','原证据页面与快照路径不匹配');
    if(evidence.scenarioId&&!(revision.project.scenarios??[]).some(scenario=>scenario.id===evidence.scenarioId))throw error('INVALID_REVIEW_DRAFT','原证据场景不属于指定修订');
  }
  private validateDraftReferences(payload:ReviewDraftPayload):void {
    const refs=[payload.evidence.evidenceId,payload.evidence.screenshot,...(payload.evidence.attachments??[]),...payload.attachments.map(item=>item.evidenceId)].filter((id):id is string=>!!id);
    for(const id of refs){
      const object=this.findObjectByEvidence(id);
      if(!object||object.sizeBytes>8*1024*1024)throw error('INVALID_REVIEW_DRAFT','草稿引用的附件尚未保存或大小无效');
    }
    for(const attachment of payload.attachments){
      const object=this.findObjectByEvidence(attachment.evidenceId);
      if(!object||object.sizeBytes!==attachment.sizeBytes)throw error('INVALID_REVIEW_DRAFT','附件大小与已保存对象不一致');
    }
  }
  private validateRelocation(payload:ReviewDraftPayload):void {
    const relocation=payload.relocation;
    if(!relocation)return;
    const revision=this.getRevision(relocation.revisionId);
    if(!revision||!revision.files.some(file=>file.path===relocation.path)||!relocation.path.toLowerCase().endsWith('.html'))throw error('INVALID_REVIEW_DRAFT','重新定位路径必须是指定快照中的 HTML');
    if(relocation.pageId&&!revision.project.modules.some(module=>module.pages.some(page=>page.id===relocation.pageId&&projectPagePath(module.directory,page.path)===relocation.path)))throw error('INVALID_REVIEW_DRAFT','重新定位页面与快照路径不匹配');
    if(relocation.scenarioId&&!(revision.project.scenarios??[]).some(scenario=>scenario.id===relocation.scenarioId))throw error('INVALID_REVIEW_DRAFT','重新定位场景不属于指定修订');
  }
  listRevisions(offset=0,limit=50):{revisions:RevisionSummary[];nextOffset:number|null} {
    this.ensureOpen(); if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>500) throw error('INVALID_PAGINATION','分页参数无效');
    const rows=this.db.prepare('SELECT * FROM revisions ORDER BY CAST(SUBSTR(revision_id,2) AS INTEGER) DESC LIMIT ? OFFSET ?').all(limit+1,offset) as RevisionRow[];
    const more=rows.length>limit; return {revisions:rows.slice(0,limit).map(r=>this.summary(r)),nextOffset:more?offset+limit:null};
  }
  getBaseline():DemoBaseline|null { this.ensureOpen(); const row=this.db.prepare('SELECT payload FROM demo_baseline WHERE singleton=1').get() as {payload:string}|undefined; return row?JSON.parse(row.payload) as DemoBaseline:null; }
  setBaseline(input:DemoBaseline):DemoBaseline {
    this.ensureOpen(); const baseline=demoBaselineSchema.parse(input);
    if(baseline.workspaceId!==this.workspaceId) throw error('WORKSPACE_MISMATCH','演示基线属于其他工作区');
    return this.transaction(()=>{const rev=this.getRevision(baseline.revisionId); if(!rev) throw error('REVISION_UNAVAILABLE','演示基线修订不存在');
      const pages=new Set(rev.project.modules.flatMap(m=>m.pages.map(p=>p.id)));
      if(!pages.has(baseline.entryPageId)) throw error('INVALID_BASELINE','基线入口页面不属于目标修订');
      if(baseline.scenarioId!==null&&!(rev.project.scenarios??[]).some(s=>s.id===baseline.scenarioId)) throw error('INVALID_BASELINE','基线场景不属于目标修订');
      const old=this.getBaseline(); if(JSON.stringify(old)===JSON.stringify(baseline)) return {value:baseline,changed:false};
      this.db.prepare('INSERT INTO demo_baseline VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload').run(JSON.stringify(baseline)); return {value:baseline,changed:true}; });
  }
  getRevisionChanges(revisionId:string,fromRevisionId?:string|null,offset=0,limit=200):RevisionChanges {
    this.ensureOpen(); if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>1000) throw error('INVALID_PAGINATION','分页参数无效');
    const to=this.getRevision(revisionId); if(!to) throw error('REVISION_UNAVAILABLE','目标修订不存在');
    const fromId=fromRevisionId===undefined?to.parentRevisionId:fromRevisionId;
    const from=fromId?this.getRevision(fromId):null; if(fromId&&!from) throw error('REVISION_UNAVAILABLE','来源修订不存在');
    const before=new Map((from?.files??[]).map(f=>[f.path,f.sha256])), after=new Map(to.files.map(f=>[f.path,f.sha256])); const changes:RevisionChange[]=[];
    for(const path of [...new Set([...before.keys(),...after.keys()])].sort()) {const a=before.get(path)??null,b=after.get(path)??null;if(a===b)continue;changes.push({path,kind:a===null?'added':b===null?'deleted':'modified',beforeSha256:a,afterSha256:b});}
    return {fromRevisionId:fromId,toRevisionId:revisionId,changes:changes.slice(offset,offset+limit),nextOffset:offset+limit<changes.length?offset+limit:null};
  }
  setRevisionSaving(saving:boolean):void { this.ensureOpen(); if(typeof saving!=='boolean') throw error('INVALID_SAVING_STATE','保存状态无效'); this.transaction(()=>{const old=Number((this.db.prepare('SELECT saving FROM workspace_meta').get() as {saving:number}).saving);if(old===Number(saving))return{value:undefined,changed:false};this.db.prepare('UPDATE workspace_meta SET saving=?').run(Number(saving));return{value:undefined,changed:true};}); }
  close(): void { if (!this.closed) { this.db.close(); this.closed = true; } }
}
