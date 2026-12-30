import { createHash } from 'node:crypto';
import { batchAttemptSchema, demoBaselineSchema, projectPagePath, reviewBatchSchema, validateProject, type Project, fixReportSchema } from '../contracts/index.js';
import { reviewDraftPayloadSchema, type ReviewDraftPayload } from '../contracts/review-drafts.js';
import { recordedFlowPayloadSchema } from '../contracts/recorded-flows.js';
import { replayRunPayloadSchema } from '../contracts/replay-runs.js';
import { aiHostConfigurationPayloadSchema, aiHostRunCreateInputSchema, aiHostRunSchema } from '../contracts/ai-hosts.js';
import { createFeedbackBatchInputSchema, feedbackHostSchema, feedbackSubmitSchema, reviewStatusSchema, type FeedbackBatch } from '../contracts/review-feedback.js';
import { type ReviewBatch } from '../contracts/index.js';
import { evidenceTargetSchema, idSchema, pathSchema } from '../contracts/index.js';
import { aiHostRunPayloadSchema } from '../contracts/ai-hosts.js';
import { workspaceSettingsPayloadSchema } from '../contracts/workspace-settings.js';
import { z } from 'zod';

const columns: Record<string, string[]> = {
  workspace_meta: ['workspace_id','sequence','revision_id','saving'], batches: ['batch_id','payload'],
  attempts: ['attempt_id','batch_id','request_id','payload','status'], objects: ['sha256','size_bytes'],
  evidence_objects: ['evidence_id','sha256'], revisions: ['revision_id','parent_revision_id','content_sha256','created_at','project_json','file_count'],
  revision_files: ['revision_id','path','sha256','size_bytes'], demo_baseline: ['singleton','payload'],
  review_drafts: ['review_id','payload','version','created_at','updated_at'],
  feedback_batches: ['batch_id','request_id','request_json','payload','created_at'],
  review_issues: ['review_id','payload','status','batch_id','attempt_id','base_revision_id','target_revision_id','review_revision_id','report_json','updated_at'],
  feedback_events: ['sequence','review_id','at','kind','message','revision_id','attempt_id'],
  feedback_submissions: ['request_id','payload','result_json'],
  recorded_flows: ['flow_id','payload','version','created_at','updated_at'],
  replay_runs: ['run_id','flow_id','status','payload','version','created_at','updated_at'],
  published_flows: ['batch_id','flow_id','payload'], published_review_targets: ['batch_id','review_id','payload'],
  ai_host_configurations: ['workspace_id','host','payload','version','updated_at'],
  ai_host_runs: ['run_id','workspace_id','request_id','batch_id','host','claim_request_id','previous_run_id','status','payload','request_json','version','created_at','updated_at'],
  workspace_settings: ['workspace_id','payload','version','updated_at'],
};
const nullableColumns = new Set([
  'workspace_meta.revision_id', 'revisions.parent_revision_id', 'review_issues.batch_id',
  'review_issues.attempt_id', 'review_issues.base_revision_id', 'review_issues.review_revision_id',
  'review_issues.report_json', 'feedback_events.revision_id', 'feedback_events.attempt_id',
  'ai_host_runs.previous_run_id',
]);
const integerColumns = new Set([
  'workspace_meta.sequence', 'workspace_meta.saving', 'objects.size_bytes', 'revisions.file_count',
  'revision_files.size_bytes', 'review_drafts.version', 'feedback_events.sequence',
  'recorded_flows.version', 'replay_runs.version', 'ai_host_configurations.version',
  'ai_host_runs.version', 'demo_baseline.singleton',
  'workspace_settings.version',
]);
const identifierColumns = new Set([
  'workspace_meta.workspace_id','workspace_meta.revision_id','batches.batch_id','attempts.attempt_id',
  'attempts.batch_id','attempts.request_id','objects.sha256','evidence_objects.evidence_id','evidence_objects.sha256',
  'revisions.revision_id','revisions.parent_revision_id','revisions.content_sha256','revision_files.revision_id',
  'revision_files.sha256','review_drafts.review_id','feedback_batches.batch_id','feedback_batches.request_id',
  'review_issues.review_id','review_issues.batch_id','review_issues.attempt_id','review_issues.base_revision_id',
  'review_issues.target_revision_id','review_issues.review_revision_id','feedback_events.review_id',
  'feedback_events.revision_id','feedback_events.attempt_id','feedback_submissions.request_id','recorded_flows.flow_id',
  'replay_runs.run_id','replay_runs.flow_id','published_flows.batch_id','published_flows.flow_id',
  'published_review_targets.batch_id','published_review_targets.review_id','ai_host_configurations.workspace_id',
  'ai_host_runs.run_id','ai_host_runs.workspace_id','ai_host_runs.request_id','ai_host_runs.batch_id',
  'ai_host_runs.claim_request_id','ai_host_runs.previous_run_id',
  'workspace_settings.workspace_id',
]);

type TransferTables = Record<string, unknown[]>;
const reviewDraftSchema = reviewDraftPayloadSchema.safeExtend({ version: z.number().int().positive(), createdAt: z.string().datetime(), updatedAt: z.string().datetime() });
const feedbackIssueSchema = z.object({
  reviewId: idSchema,
  draft: reviewDraftSchema,
  status: reviewStatusSchema,
  batchId: idSchema.nullable(),
  attemptId: idSchema.nullable(),
  baseRevisionId: idSchema.nullable(),
  targetRevisionId: idSchema,
  reviewRevisionId: idSchema.nullable(),
  report: fixReportSchema.nullable(),
  updatedAt: z.string().datetime(),
  archivedAt: z.string().datetime().optional(),
}).strict();
const feedbackBatchSchema = z.object({
  batchId: idSchema,
  workspaceId: idSchema,
  host: feedbackHostSchema,
  createdAt: z.string().datetime(),
  items: z.array(feedbackIssueSchema).max(200),
  attempt: batchAttemptSchema.nullable(),
}).strict();
const recordedFlowSchema = recordedFlowPayloadSchema.safeExtend({
  version: z.number().int().positive(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
const replayRunSchema = replayRunPayloadSchema.safeExtend({
  version: z.number().int().positive(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
const relocationSchema = z.object({
  revisionId: idSchema,
  pageId: idSchema.optional(),
  path: pathSchema,
  scenarioId: idSchema.optional(),
  target: evidenceTargetSchema,
  confirmedAt: z.string().datetime(),
}).strict();

function validateIssueReferences(
  issue: z.infer<typeof feedbackIssueSchema>,
  expectedWorkspaceId: string,
  projects: Map<string, Project>,
  evidenceIds: Map<string, string>,
  objects: Map<string, number>,
): void {
  const { draft } = issue;
  const sourceProject = projects.get(draft.evidence.revisionId);
  if (!sourceProject || draft.evidence.workspaceId !== expectedWorkspaceId) throw new Error('评审草稿原修订引用无效');
  if (!evidenceIds.has(draft.evidence.evidenceId) || !evidenceIds.has(draft.evidence.screenshot ?? draft.evidence.evidenceId)) throw new Error('评审草稿截图引用缺失');
  if (draft.evidence.pageId && !sourceProject.modules.some(module => module.pages.some(page => page.id === draft.evidence.pageId))) throw new Error('评审草稿页面不属于原修订');
  if (draft.evidence.scenarioId && !(sourceProject.scenarios ?? []).some(scenario => scenario.id === draft.evidence.scenarioId)) throw new Error('评审草稿场景不属于原修订');
  for (const attachment of draft.attachments) {
    const hash = evidenceIds.get(attachment.evidenceId);
    if (!hash || objects.get(hash) !== attachment.sizeBytes) throw new Error('评审附件引用缺失或长度不匹配');
  }
  if (draft.relocation) {
    const targetProject = projects.get(draft.relocation.revisionId);
    if (!targetProject) throw new Error('评审重新定位修订不存在');
    if (!draft.relocation.path.toLowerCase().endsWith('.html')) throw new Error('评审重新定位路径必须是HTML');
    if (draft.relocation.pageId && !targetProject.modules.some(module => module.pages.some(page => page.id === draft.relocation!.pageId && projectPagePath(module.directory,page.path) === draft.relocation!.path))) throw new Error('评审重新定位页面不属于目标修订路径');
    if (draft.relocation.scenarioId && !(targetProject.scenarios ?? []).some(scenario => scenario.id === draft.relocation!.scenarioId)) throw new Error('评审重新定位场景不属于目标修订');
  }
  if (issue.batchId === null && issue.status !== 'draft') throw new Error('未发布问题状态无效');
  if (issue.batchId !== null && issue.status === 'draft') throw new Error('已发布问题状态无效');
  for (const revisionId of [issue.baseRevisionId, issue.targetRevisionId, issue.reviewRevisionId]) {
    if (revisionId !== null && !projects.has(revisionId)) throw new Error('评审问题修订引用无效');
  }
  if (issue.report?.result === 'needsRelocation' && issue.report.evidenceRevisionId !== draft.evidence.revisionId) throw new Error('待重新定位回报的原证据修订不一致');
  if (issue.report && 'targetCheck' in issue.report) {
    if (!projects.has(issue.report.targetCheck.checkedRevisionId) || issue.report.targetCheck.evidenceRevisionId !== draft.evidence.revisionId || issue.report.targetCheck.targetRevisionId !== issue.targetRevisionId) throw new Error('修复回报核对修订引用不一致');
  }
}

function validateFlowReferences(
  flow: z.infer<typeof recordedFlowSchema>,
  expectedWorkspaceId: string,
  projects: Map<string, Project>,
  evidenceIds: Map<string, string>,
): void {
  if (flow.workspaceId !== expectedWorkspaceId) throw new Error('流程工作区不匹配');
  const project = projects.get(flow.revisionId);
  if (!project) throw new Error('流程引用的冻结修订不存在');
  const pageIds = new Set(project.modules.flatMap(module => module.pages.map(page => page.id)));
  if (!pageIds.has(flow.entryPageId)) throw new Error('流程入口页面不属于冻结修订');
  if (flow.scenarioId !== null && !(project.scenarios ?? []).some(scenario => scenario.id === flow.scenarioId)) {
    throw new Error('流程场景不属于冻结修订');
  }
  for (const step of flow.steps) {
    if (!pageIds.has(step.pageId)) throw new Error('流程步骤页面不属于冻结修订');
    for (const evidenceId of step.evidenceIds ?? []) {
      if (!evidenceIds.has(evidenceId)) throw new Error('流程引用的证据对象缺失');
    }
  }
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('表行必须是对象');
  return value as Record<string, unknown>;
};
const exactRow = (table: string, value: unknown): Record<string, unknown> => {
  const row = object(value);
  const expected = columns[table];
  if (!expected || Object.keys(row).length !== expected.length || expected.some(key => !(key in row))) {
    throw new Error(`表 ${table} 的列结构不匹配`);
  }
  return row;
};
const parseJson = (value: unknown, label: string): unknown => {
  if (typeof value !== 'string') throw new Error(`${label} 必须是JSON文本`);
  try { return JSON.parse(value); } catch { throw new Error(`${label} 不是有效JSON`); }
};
const revisionContentHash = (files: Array<{path:string;sha256:string;sizeBytes:number}>): string => {
  const hash = createHash('sha256').update('stonemark-revision-v1\0');
  // revision-monitor 使用 Array.sort() 的 UTF-16 顺序生成摘要；必须完全一致。
  for (const file of [...files].sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
  }
  return hash.digest('hex');
};

export function validateTransferTables(input: unknown, expectedWorkspaceId: string, sourceSchemaVersion = 9): { tables: TransferTables; project: Project; counts: Record<string, number> } {
  const root = { ...object(input) };
  if (sourceSchemaVersion < 10 && !('workspace_settings' in root)) root.workspace_settings = [];
  if (Object.keys(root).some(name => !(name in columns))) throw new Error('归档包含未知表');
  const tables: TransferTables = {};
  for (const [name, schemaColumns] of Object.entries(columns)) {
    const rows = root[name];
    if (!Array.isArray(rows)) throw new Error(`归档缺少表 ${name}`);
    tables[name] = rows.map(row => exactRow(name, row));
    void schemaColumns;
  }
  for (const [table, rows] of Object.entries(tables)) {
    for (const value of rows) {
      const row = exactRow(table, value);
      for (const column of columns[table]!) {
        const key = `${table}.${column}`;
        const cell = row[column];
        if (cell === null && nullableColumns.has(key)) continue;
        if (integerColumns.has(key)) {
          if (typeof cell !== 'number' || !Number.isSafeInteger(cell)) throw new Error(`${key} 必须是整数`);
        } else if (typeof cell !== 'string') {
          throw new Error(`${key} 必须是文本${nullableColumns.has(key) ? '或空值' : ''}`);
        }
        if (cell !== null && identifierColumns.has(key) && !idSchema.safeParse(cell).success) throw new Error(`${key} 标识格式无效`);
        if (cell !== null && (key==='objects.sha256'||key==='evidence_objects.sha256'||key==='revisions.content_sha256'||key==='revision_files.sha256') && (typeof cell!=='string'||!/^[a-f0-9]{64}$/.test(cell))) throw new Error(`${key}摘要格式无效`);
        if (table === 'revision_files' && column === 'path' && !pathSchema.safeParse(cell).success) throw new Error('revision_files.path 路径无效');
      }
    }
  }
  const text = (value: unknown, label: string, nullable = false): string | null => {
    if (nullable && value === null) return null;
    if (typeof value !== 'string') throw new Error(`${label} 必须是${nullable ? '文本或空值' : '文本'}`);
    return value;
  };
  const integer = (value: unknown, label: string, minimum = 0): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new Error(`${label} 必须是有效整数`);
    return value;
  };
  const sha = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`${label}摘要格式无效`);
    return value;
  };
  const timestamp = (value: unknown, label: string): string => {
    const parsed = text(value, label)!;
    if (!Number.isFinite(Date.parse(parsed)) || !/^\d{4}-\d\d-\d\dT/.test(parsed)) throw new Error(`${label}时间格式无效`);
    return parsed;
  };
  if (tables.workspace_settings!.length > 1) throw new Error('工作区设置最多只能有一行');
  for (const value of tables.workspace_settings!) {
    const row = exactRow('workspace_settings', value);
    if (text(row.workspace_id, 'workspace_settings.workspace_id') !== expectedWorkspaceId) throw new Error('工作区设置所属工作区不匹配');
    integer(row.version, 'workspace_settings.version', 1);
    timestamp(row.updated_at, 'workspace_settings.updated_at');
    workspaceSettingsPayloadSchema.parse(parseJson(row.payload, '工作区设置'));
  }
  const unique = (name:string,key:string) => {
    const values = tables[name]!.map(row => {
      const value = exactRow(name,row)[key];
      return text(value, `${name}.${key}`)!;
    });
    if (new Set(values).size !== values.length) throw new Error(`表 ${name} 存在重复 ${key}`);
  };
  for (const [table,key] of [['workspace_meta','workspace_id'],['batches','batch_id'],['attempts','attempt_id'],['objects','sha256'],['evidence_objects','evidence_id'],['revisions','revision_id'],['review_drafts','review_id'],['feedback_batches','batch_id'],['review_issues','review_id'],['feedback_submissions','request_id'],['recorded_flows','flow_id'],['replay_runs','run_id'],['ai_host_runs','run_id']] as const) unique(table,key);
  const uniqueComposite = (table:string, fields:string[]) => {
    const seen = new Set<string>();
    for (const value of tables[table]!) {
      const row=exactRow(table,value);
      const key=JSON.stringify(fields.map(field=>row[field]));
      if(seen.has(key))throw new Error(`表 ${table} 存在重复复合键`);
      seen.add(key);
    }
  };
  uniqueComposite('revision_files',['revision_id','path']);
  uniqueComposite('attempts',['batch_id','request_id']);
  uniqueComposite('published_flows',['batch_id','flow_id']);
  uniqueComposite('published_review_targets',['batch_id','review_id']);
  uniqueComposite('ai_host_configurations',['workspace_id','host']);
  uniqueComposite('ai_host_runs',['workspace_id','request_id']);
  uniqueComposite('ai_host_runs',['run_id']);
  unique('feedback_batches','request_id');
  uniqueComposite('feedback_events',['sequence']);
  if (tables.demo_baseline!.length > 1) throw new Error('演示基线最多只能有一条');
  if (tables.attempts!.filter(value => exactRow('attempts', value).status === 'active').length > 1) throw new Error('归档包含多个活动领取尝试');
  const meta = exactRow('workspace_meta', tables.workspace_meta![0]);
  integer(meta.sequence, 'workspace_meta.sequence');
  if (meta.saving !== 0 && meta.saving !== 1) throw new Error('workspace_meta.saving 状态无效');
  text(meta.revision_id, 'workspace_meta.revision_id', true);
  if (meta.workspace_id !== expectedWorkspaceId || tables.workspace_meta!.length !== 1) throw new Error('归档工作区元数据不匹配');
  const objects = new Map(tables.objects!.map(value => {
    const row = exactRow('objects', value);
    const hash = sha(row.sha256, 'objects.sha256');
    return [hash, integer(row.size_bytes, 'objects.size_bytes')];
  }));
  const evidenceIds = new Map<string,string>();
  for (const value of tables.evidence_objects!) {
    const row = exactRow('evidence_objects', value);
    const evidenceId = text(row.evidence_id, 'evidence_objects.evidence_id')!;
    const hash = sha(row.sha256, 'evidence_objects.sha256');
    if (!objects.has(hash)) throw new Error('证据映射引用不存在对象');
    evidenceIds.set(evidenceId, hash);
  }
  const revisionFileKeys = new Set<string>();
  for (const value of tables.revision_files!) {
    const row = exactRow('revision_files', value);
    const revisionId = text(row.revision_id, 'revision_files.revision_id')!;
    const filePath = text(row.path, 'revision_files.path')!;
    const hash = sha(row.sha256, 'revision_files.sha256');
    const size = integer(row.size_bytes, 'revision_files.size_bytes');
    const key = `${revisionId}\0${filePath.normalize('NFC').toLocaleLowerCase('en-US')}`;
    if (revisionFileKeys.has(key)) throw new Error('修订文件路径重复');
    revisionFileKeys.add(key);
    if (!objects.has(hash) || objects.get(hash) !== size) throw new Error('修订文件引用缺失或对象长度不一致');
  }
  const referencedHashes = new Set<string>([
    ...tables.revision_files!.map(value=>exactRow('revision_files',value).sha256 as string),
    ...tables.evidence_objects!.map(value=>exactRow('evidence_objects',value).sha256 as string),
  ]);
  if (referencedHashes.size !== objects.size || [...referencedHashes].some(hash=>!objects.has(hash))) throw new Error('对象表包含未引用对象或缺少引用对象');
  const projects=new Map<string,Project>();
  for (const value of tables.revisions!) {
    const row = exactRow('revisions', value);
    const revisionId = text(row.revision_id, 'revisions.revision_id')!;
    const parentRevisionId = text(row.parent_revision_id, 'revisions.parent_revision_id', true);
    const revisionNumber = /^R([1-9]\d*)$/.exec(revisionId);
    if (!revisionNumber) throw new Error('冻结修订标识格式无效');
    if (parentRevisionId !== null) {
      const parentNumber = /^R([1-9]\d*)$/.exec(parentRevisionId);
      if (!parentNumber || parentRevisionId === revisionId || Number(parentNumber[1]) >= Number(revisionNumber[1])) {
        throw new Error('冻结修订父级顺序无效');
      }
    }
    const contentSha = sha(row.content_sha256, 'revisions.content_sha256');
    timestamp(row.created_at, 'revisions.created_at');
    const project = validateProject(parseJson(row.project_json, '项目清单'));
    if (project.projectId !== (tables.revisions![0] && validateProject(parseJson(exactRow('revisions', tables.revisions![0]).project_json, '项目清单')).projectId)) {
      throw new Error('修订项目标识与工作区不一致');
    }
    projects.set(revisionId, project);
    if (parentRevisionId !== null && !tables.revisions!.some(candidate => exactRow('revisions', candidate).revision_id === parentRevisionId)) throw new Error('修订父版本不存在');
    const files = tables.revision_files!
      .filter(file => exactRow('revision_files', file).revision_id === revisionId)
      .map(file => {
        const fileRow = exactRow('revision_files', file);
        return { path: text(fileRow.path, 'revision_files.path')!, sha256: sha(fileRow.sha256, 'revision_files.sha256'), sizeBytes: integer(fileRow.size_bytes, 'revision_files.size_bytes') };
      });
    if (files.length !== integer(row.file_count, 'revisions.file_count') || revisionContentHash(files) !== contentSha) throw new Error('修订文件清单数量或内容摘要不匹配');
  }
  for (const value of tables.revision_files!) {
    const revisionId=text(exactRow('revision_files',value).revision_id,'revision_files.revision_id')!;
    if(!projects.has(revisionId))throw new Error('修订文件所属修订不存在');
  }
  const project=meta.revision_id === null ? undefined : projects.get(text(meta.revision_id, 'workspace_meta.revision_id')!);
  if(!project && projects.size > 0)throw new Error('工作区当前修订不存在');
  const baseline=tables.demo_baseline![0];
  if(baseline){
    const row=exactRow('demo_baseline',baseline);
    if(row.singleton!==1)throw new Error('演示基线主键无效');
    const parsed=demoBaselineSchema.parse(parseJson(row.payload,'演示基线'));
    const baselineProject=projects.get(parsed.revisionId);
    if(parsed.workspaceId!==expectedWorkspaceId||!baselineProject)throw new Error('基线引用工作区或修订无效');
    if(!baselineProject.modules.some(module=>module.pages.some(page=>page.id===parsed.entryPageId)))throw new Error('基线入口页面不属于修订');
    if(parsed.scenarioId!==null&&!(baselineProject.scenarios??[]).some(scenario=>scenario.id===parsed.scenarioId))throw new Error('基线场景不属于修订');
  }
  const drafts = new Map<string, ReviewDraftPayload>();
  for(const value of tables.review_drafts!){
    const row=exactRow('review_drafts',value);
    integer(row.version, 'review_drafts.version', 1);
    timestamp(row.created_at, 'review_drafts.created_at');
    timestamp(row.updated_at, 'review_drafts.updated_at');
    const draft=reviewDraftPayloadSchema.parse(parseJson(row.payload,'评审草稿')) as ReviewDraftPayload;
    if(draft.reviewId!==row.review_id||draft.evidence.workspaceId!==expectedWorkspaceId||!projects.has(draft.evidence.revisionId)||!evidenceIds.has(draft.evidence.evidenceId)||!evidenceIds.has(draft.evidence.screenshot??draft.evidence.evidenceId))throw new Error('评审草稿标识、工作区、证据或修订引用不匹配');
    const sourceProject=projects.get(draft.evidence.revisionId)!;
    if (draft.evidence.pageId && !sourceProject.modules.some(module => module.pages.some(page => page.id === draft.evidence.pageId))) throw new Error('评审草稿页面不属于证据修订');
    if (draft.evidence.scenarioId && !(sourceProject.scenarios ?? []).some(scenario => scenario.id === draft.evidence.scenarioId)) throw new Error('评审草稿场景不属于证据修订');
    for(const attachment of draft.attachments){const hash=evidenceIds.get(attachment.evidenceId);if(!hash||objects.get(hash)!==attachment.sizeBytes)throw new Error('评审附件缺少对象或长度不匹配');}
    if(draft.relocation){
      const targetProject=projects.get(draft.relocation.revisionId);
      if(!targetProject)throw new Error('人工重新定位修订不存在');
      if (draft.relocation.pageId && !targetProject.modules.some(module => module.pages.some(page => page.id === draft.relocation!.pageId))) throw new Error('人工重新定位页面不属于修订');
      if (draft.relocation.scenarioId && !(targetProject.scenarios ?? []).some(scenario => scenario.id === draft.relocation!.scenarioId)) throw new Error('人工重新定位场景不属于修订');
    }
    drafts.set(draft.reviewId, draft);
  }
  for (const value of tables.batches!) {
    const row = exactRow('batches', value);
    const batch = reviewBatchSchema.parse(parseJson(row.payload, '旧批次')) as ReviewBatch;
    if (batch.batchId !== row.batch_id || batch.workspaceId !== expectedWorkspaceId) throw new Error('旧批次标识或工作区不匹配');
    // D02 旧批次的历史资源按旧接口保留原样，不虚构缺失的冻结修订。
  }
  const feedbackBatchIds=new Set<string>();
  const batchPayloads = new Map<string, ReturnType<typeof feedbackBatchSchema.parse>>();
  for(const value of tables.feedback_batches!){
    const row=exactRow('feedback_batches',value);
    const request = createFeedbackBatchInputSchema.parse(parseJson(row.request_json, '反馈批次请求'));
    const batch=feedbackBatchSchema.parse(parseJson(row.payload,'反馈批次'));
    timestamp(row.created_at, 'feedback_batches.created_at');
    if(batch.batchId!==row.batch_id||batch.workspaceId!==expectedWorkspaceId||batch.createdAt!==row.created_at||request.requestId!==row.request_id)throw new Error('反馈批次标识、请求或工作区不匹配');
    for (const item of batch.items) {
      if (item.batchId !== batch.batchId || !drafts.has(item.reviewId) || item.draft.reviewId !== item.reviewId) throw new Error('反馈批次包含未保存的问题或草稿');
      const requested=request.items.find(selection=>selection.reviewId===item.reviewId);
      if(!requested||requested.version!==item.draft.version)throw new Error('反馈批次冻结草稿版本与请求不匹配');
      validateIssueReferences(item, expectedWorkspaceId, projects, evidenceIds, objects);
    }
    const selectedIds = new Set(request.items.map(item => item.reviewId));
    const frozenIds = new Set(batch.items.map(item => item.reviewId));
    if(batch.items.length!==request.items.length||frozenIds.size!==batch.items.length||[...selectedIds].some(id=>!frozenIds.has(id))||batch.host!==request.host)throw new Error('反馈批次内容与请求不匹配');
    feedbackBatchIds.add(row.batch_id);
    batchPayloads.set(row.batch_id, batch);
  }
  const issueIds = new Set<string>();
  for(const value of tables.review_issues!){
    const row=exactRow('review_issues',value);
    const status=reviewStatusSchema.parse(row.status);
    const payload=object(parseJson(row.payload,'评审问题'));
    const payloadKeys=Object.keys(payload).sort().join(',');
    if (payloadKeys !== 'draft,reviewId' && payloadKeys !== 'archivedAt,draft,reviewId') throw new Error('评审问题JSON字段与数据库结构不匹配');
    let archivedAt: string | undefined;
    if ('archivedAt' in payload) {
      if (status !== 'passed') throw new Error('仅已通过的评审问题允许记录归档时间');
      archivedAt = timestamp(payload.archivedAt, 'review_issues.payload.archivedAt');
    }
    const draft=reviewDraftSchema.parse(payload.draft) as ReviewDraftPayload & {version:number;createdAt:string;updatedAt:string};
    if(payload.reviewId!==row.review_id||draft.reviewId!==row.review_id||!drafts.has(draft.reviewId))throw new Error('评审问题标识或草稿关联无效');
    if(row.batch_id!==null&&!feedbackBatchIds.has(text(row.batch_id,'review_issues.batch_id')!))throw new Error('评审问题批次关联无效');
    const batchId = text(row.batch_id,'review_issues.batch_id',true);
    const attemptId = text(row.attempt_id,'review_issues.attempt_id',true);
    const baseRevisionId = text(row.base_revision_id,'review_issues.base_revision_id',true);
    const targetRevisionId = text(row.target_revision_id,'review_issues.target_revision_id')!;
    const reviewRevisionId = text(row.review_revision_id,'review_issues.review_revision_id',true);
    const report = row.report_json === null ? null : fixReportSchema.parse(parseJson(row.report_json,'修复报告'));
    const updatedAt = timestamp(row.updated_at,'review_issues.updated_at');
    if (!projects.has(targetRevisionId) || (baseRevisionId !== null && !projects.has(baseRevisionId)) || (reviewRevisionId !== null && !projects.has(reviewRevisionId))) throw new Error('评审问题修订引用无效');
    if (attemptId !== null) {
      const attemptRowValue=tables.attempts!.find(candidate=>exactRow('attempts',candidate).attempt_id===attemptId);
      if(!attemptRowValue)throw new Error('评审问题领取尝试不存在');
      const attemptRow=exactRow('attempts',attemptRowValue);
      const attempt=batchAttemptSchema.parse(parseJson(attemptRow.payload,'批次尝试'));
      if(batchId!==attempt.batchId||!attempt.itemIds.includes(text(row.review_id,'review_issues.review_id')!))throw new Error('评审问题尝试与批次项目不匹配');
    }
    const issue = feedbackIssueSchema.parse({
      reviewId: payload.reviewId,
      draft,
      status,
      batchId,
      attemptId,
      baseRevisionId,
      targetRevisionId,
      reviewRevisionId,
      report,
      updatedAt,
      ...(archivedAt !== undefined ? { archivedAt } : {}),
    });
    validateIssueReferences(issue, expectedWorkspaceId, projects, evidenceIds, objects);
    const frozenBatch=batchId===null?undefined:batchPayloads.get(batchId);
    if(frozenBatch&&!frozenBatch.items.some(item=>item.reviewId===issue.reviewId))throw new Error('评审问题不属于其SQL批次');
    issueIds.add(row.review_id as string);
  }
  const validatedEvents:Array<{reviewId:string;sequence:number;kind:string}> = [];
  for(const value of tables.feedback_events!){
    const row=exactRow('feedback_events',value);
    integer(row.sequence,'feedback_events.sequence',1); timestamp(row.at,'feedback_events.at');
    const reviewId=text(row.review_id,'feedback_events.review_id')!;
    const attemptId=text(row.attempt_id,'feedback_events.attempt_id',true);
    const revisionId=text(row.revision_id,'feedback_events.revision_id',true);
    const message=text(row.message,'feedback_events.message')!;
    const kind=text(row.kind,'feedback_events.kind')!;
    if (!['submitted','claimed','comment','report-fixed','report-noChange','report-blocked','report-needsRelocation','blocked','attempt-finished','revision-linked','revision-unlinked','revision-matched','passed','returned','relocated','archived'].includes(kind)) throw new Error('反馈历史事件类型无效');
    if (!message.length) throw new Error('反馈历史消息不能为空');
    if(!issueIds.has(reviewId))throw new Error('反馈历史的问题不存在');
    if(attemptId!==null&&!tables.attempts!.some(attemptRow=>exactRow('attempts',attemptRow).attempt_id===attemptId))throw new Error('反馈历史的尝试不存在');
    if(revisionId!==null&&!projects.has(revisionId))throw new Error('反馈历史修订不存在');
    validatedEvents.push({reviewId,sequence:integer(row.sequence,'feedback_events.sequence',1),kind});
  }
  const submittedReviewIds=new Set(validatedEvents.filter(event=>event.kind==='submitted').map(event=>event.reviewId));
  for(const reviewId of submittedReviewIds){
    const expected=tables.feedback_batches!.filter(batchValue=>{
      const batch=feedbackBatchSchema.parse(parseJson(exactRow('feedback_batches',batchValue).payload,'反馈批次'));
      return batch.items.some(item=>item.reviewId===reviewId);
    }).length;
    const actual=validatedEvents.filter(event=>event.reviewId===reviewId&&event.kind==='submitted').length;
    if(expected!==actual)throw new Error('批次创建顺序与提交历史数量不一致');
  }
  for(const value of tables.feedback_batches!){
    const batch=feedbackBatchSchema.parse(parseJson(exactRow('feedback_batches',value).payload,'反馈批次'));
    for(const item of batch.items)if(!submittedReviewIds.has(item.reviewId))throw new Error('反馈批次缺少提交历史');
  }
  for(const value of tables.feedback_submissions!){
    const row=exactRow('feedback_submissions',value);
    const payload=feedbackSubmitSchema.parse(parseJson(row.payload,'提交回报'));
    if(row.request_id!==payload.requestId||payload.workspaceId!==expectedWorkspaceId||!feedbackBatchIds.has(payload.batchId))throw new Error('提交回报请求、工作区或批次不存在');
    if(!tables.attempts!.some(attemptRow=>exactRow('attempts',attemptRow).attempt_id===payload.attemptId&&exactRow('attempts',attemptRow).batch_id===payload.batchId))throw new Error('提交回报领取尝试不存在');
    const attemptRow=tables.attempts!.find(attemptRow=>exactRow('attempts',attemptRow).attempt_id===payload.attemptId)!;
    const attempt=batchAttemptSchema.parse(parseJson(exactRow('attempts',attemptRow).payload,'批次尝试'));
    const results= z.array(feedbackIssueSchema).parse(parseJson(row.result_json,'提交结果'));
    const resultIds = new Set(results.map(result => result.reviewId));
    const requestIds = new Set(payload.items.map(report => report.reviewId));
    if(results.some(result=>result.batchId!==payload.batchId)||resultIds.size!==results.length||resultIds.size!==requestIds.size||[...requestIds].some(id=>!resultIds.has(id)))throw new Error('提交结果与原批次请求项目不一致');
    for (const result of results) {
      validateIssueReferences(result, expectedWorkspaceId, projects, evidenceIds, objects);
      const submittedReport=payload.items.find(report=>report.reviewId===result.reviewId);
      if(!submittedReport||JSON.stringify(submittedReport)!==JSON.stringify(result.report))throw new Error('提交结果报告与原请求不一致');
      if(result.baseRevisionId!==attempt.baseRevisionId)throw new Error('提交结果起始修订与领取尝试不一致');
    }
  }
  for(const value of tables.attempts!){
    const row=exactRow('attempts',value);
    const attempt=batchAttemptSchema.parse(parseJson(row.payload,'批次尝试'));
    const statusMatches=attempt.status===row.status||(row.status==='finished'&&attempt.status==='active');
    if(attempt.attemptId!==row.attempt_id||attempt.batchId!==row.batch_id||attempt.claimRequestId!==row.request_id||attempt.workspaceId!==expectedWorkspaceId||!statusMatches)throw new Error('批次尝试列与内容不匹配');
    if(!tables.batches!.some(item=>exactRow('batches',item).batch_id===row.batch_id))throw new Error('批次尝试引用的基础批次不存在');
    const legacyBatchValue = tables.batches!.find(item=>exactRow('batches',item).batch_id===row.batch_id);
    if (!legacyBatchValue) throw new Error('批次尝试引用的基础批次不存在');
    const legacyBatchRow = exactRow('batches', legacyBatchValue);
    const legacyBatch = reviewBatchSchema.parse(parseJson(legacyBatchRow.payload,'基础批次'));
    if (legacyBatch.workspaceId !== expectedWorkspaceId || legacyBatch.batchId !== row.batch_id || attempt.itemIds.some(itemId=>!legacyBatch.items.some(item=>item.reviewId===itemId))) throw new Error('批次尝试项目与基础批次不匹配');
    const managedBatch = batchPayloads.get(attempt.batchId);
    if (managedBatch) {
      const attemptIds = new Set(attempt.itemIds);
      const managedIds = new Set(managedBatch.items.map(item => item.reviewId));
      if (!projects.has(attempt.baseRevisionId) || attemptIds.size !== attempt.itemIds.length || [...attemptIds].some(itemId => !managedIds.has(itemId))) {
        throw new Error('领取尝试项目或起始修订不属于管理批次');
      }
    }
  }
  const flows = new Map<string,z.infer<typeof recordedFlowSchema>>();
  for(const value of tables.recorded_flows!){
    const row=exactRow('recorded_flows',value);
    const flow=recordedFlowSchema.parse({...object(parseJson(row.payload,'已录流程')),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at});
    if(flow.flowId!==row.flow_id||flow.workspaceId!==expectedWorkspaceId||!projects.has(flow.revisionId))throw new Error('已录流程标识、工作区或修订不匹配');
    validateFlowReferences(flow, expectedWorkspaceId, projects, evidenceIds);
    flows.set(flow.flowId,flow);
  }
  for (const value of tables.published_flows!) {
    const row=exactRow('published_flows',value);
    const batch=batchPayloads.get(text(row.batch_id,'published_flows.batch_id')!);
    const flow=recordedFlowSchema.parse(parseJson(row.payload,'已发布流程'));
    if(!batch||flow.flowId!==row.flow_id)throw new Error('已发布流程工作区或批次不匹配');
    if (flow.status !== 'saved') throw new Error('已发布流程状态无效');
    validateFlowReferences(flow, expectedWorkspaceId, projects, evidenceIds);
    if(!flow.steps.some(step=>(step.evidenceIds??[]).some(id=>batch.items.some(item=>item.draft.evidence.evidenceId===id))))throw new Error('已发布流程未关联本批评审证据');
  }
  for (const value of tables.published_review_targets!) {
    const row=exactRow('published_review_targets',value);
    const batch=batchPayloads.get(text(row.batch_id,'published_review_targets.batch_id')!);
    const target=relocationSchema.parse(parseJson(row.payload,'已发布重新定位'));
    const item=batch?.items.find(candidate=>candidate.reviewId===row.review_id);
    if(!item||!projects.has(target.revisionId))throw new Error('已发布重新定位不属于冻结评审项');
    const targetProject=projects.get(target.revisionId)!;
    if(target.pageId&&!targetProject.modules.some(module=>module.pages.some(page=>page.id===target.pageId&&projectPagePath(module.directory,page.path)===target.path)))throw new Error('已发布重新定位页面路径不匹配');
    if(target.scenarioId&&!(targetProject.scenarios??[]).some(scenario=>scenario.id===target.scenarioId))throw new Error('已发布重新定位场景不存在');
  }
  for(const value of tables.replay_runs!){
    const row=exactRow('replay_runs',value);
    const run=replayRunSchema.parse({...object(parseJson(row.payload,'回放记录')),version:row.version,createdAt:row.created_at,updatedAt:row.updated_at});
    if(run.runId!==row.run_id||run.workspaceId!==expectedWorkspaceId||run.flow.flowId!==row.flow_id||!projects.has(run.revisionId)||run.status!==row.status)throw new Error('回放记录字段或修订引用不匹配');
    const runProject=projects.get(run.revisionId)!;
    const snapshotProject=projects.get(run.flow.revisionId);
    if(!snapshotProject||!snapshotProject.modules.some(module=>module.pages.some(page=>page.id===run.flow.entryPageId)))throw new Error('回放冻结流程的入口修订或页面不存在');
    if(run.flow.scenarioId!==null&&!(snapshotProject.scenarios??[]).some(scenario=>scenario.id===run.flow.scenarioId))throw new Error('回放冻结流程场景不存在');
    for(const step of run.flow.steps){
      if(!snapshotProject.modules.some(module=>module.pages.some(page=>page.id===step.pageId)))throw new Error('回放冻结流程步骤页面不存在');
      for(const evidenceId of step.evidenceIds??[])if(!evidenceIds.has(evidenceId))throw new Error('回放冻结流程引用证据缺失');
    }
    for(const result of run.results){
      if(result.evidenceId&&!evidenceIds.has(result.evidenceId))throw new Error('回放结果证据对象不存在');
      if(result.actual?.pageId&&!runProject.modules.some(module=>module.pages.some(page=>page.id===result.actual!.pageId)))throw new Error('回放结果页面不属于目标修订');
    }
    if(run.sourceBatchId){
      const publishedRow=tables.published_flows!.find(flowRow=>exactRow('published_flows',flowRow).batch_id===run.sourceBatchId&&exactRow('published_flows',flowRow).flow_id===run.flow.flowId);
      if(!publishedRow)throw new Error('回放记录的发布流程引用不存在');
      const published=recordedFlowSchema.parse(parseJson(exactRow('published_flows',publishedRow).payload,'已发布流程'));
      const {version:_version,createdAt:_createdAt,updatedAt:_updatedAt,...publishedSnapshot}=published;
      if(JSON.stringify(publishedSnapshot)!==JSON.stringify(run.flow)||published.version!==run.flowVersion)throw new Error('回放记录流程快照与发布流程不一致');
    }
  }
  for(const value of tables.ai_host_configurations!){
    const row=exactRow('ai_host_configurations',value);
    const config=aiHostConfigurationPayloadSchema.parse(parseJson(row.payload,'宿主配置'));
    integer(row.version,'ai_host_configurations.version',1);timestamp(row.updated_at,'ai_host_configurations.updated_at');
    if(config.host!==row.host||row.workspace_id!==expectedWorkspaceId)throw new Error('宿主配置标识不匹配');
  }
  for(const value of tables.ai_host_runs!){
    const row=exactRow('ai_host_runs',value);
    const payload=aiHostRunPayloadSchema.parse(parseJson(row.payload,'宿主运行'));
    const run=aiHostRunSchema.parse({...payload,version:row.version,updatedAt:row.updated_at});
    const request=aiHostRunCreateInputSchema.parse(parseJson(row.request_json,'宿主运行请求'));
    integer(row.version,'ai_host_runs.version',1);timestamp(row.created_at,'ai_host_runs.created_at');timestamp(row.updated_at,'ai_host_runs.updated_at');
    if(run.runId!==row.run_id||run.workspaceId!==expectedWorkspaceId||row.workspace_id!==expectedWorkspaceId||run.requestId!==row.request_id||run.batchId!==row.batch_id||run.host!==row.host||run.claimRequestId!==row.claim_request_id||run.previousRunId!==row.previous_run_id||run.status!==row.status)throw new Error('宿主运行字段不匹配');
    if (request.runId!==run.runId||request.requestId!==run.requestId||request.batchId!==run.batchId||request.host!==run.host||request.sourceDirectory!==run.sourceDirectory||(request.previousRunId??null)!==(run.previousRunId??null)) throw new Error('宿主运行请求与存储内容不一致');
    const batch=batchPayloads.get(run.batchId);
    if(!batch||batch.host!==run.host||run.claimRequestId!==run.requestId)throw new Error('宿主运行与发布批次或claim请求不匹配');
    if(run.previousRunId){
      const previous=tables.ai_host_runs!.map(candidate=>exactRow('ai_host_runs',candidate)).find(candidate=>candidate.run_id===run.previousRunId);
      if(!previous)throw new Error('宿主续接运行不存在');
      const previousRun=aiHostRunSchema.parse({...object(parseJson(previous.payload,'宿主续接运行')),version:previous.version,updatedAt:previous.updated_at});
      if(previousRun.workspaceId!==expectedWorkspaceId||previousRun.batchId!==run.batchId||previousRun.host!==run.host||!['succeeded','failed','stopped'].includes(previousRun.status)||!previousRun.sessionId)throw new Error('宿主续接关系不匹配');
    }
  }
  if (!project) throw new Error('工作区当前修订不存在');
  return {tables,project,counts:{revisions:tables.revisions!.length,drafts:tables.review_drafts!.length,batches:tables.feedback_batches!.length,events:tables.feedback_events!.length,flows:tables.recorded_flows!.length,replayRuns:tables.replay_runs!.length,objects:tables.objects!.length}};
}
