import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, writeFile, lstat, realpath, mkdir, open, rename, chmod, rm, readdir, rmdir, link, unlink, statfs } from 'node:fs/promises';
import { realpathSync, type BigIntStats } from 'node:fs';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { validateProject, projectPagePath, contract, reviewBatchSchema, reviewSubmitSchema, pathSchema, type Project, type DemoBaseline } from '../contracts/index.js';
import { workspaceEndpoint, startWorkspaceTransport } from './transport.js';
import { WorkspaceDatabase } from './database.js';
import { WorkspaceObjects } from './objects.js';
import type { WorkspaceContext, WorkspaceDiagnostic, WorkspaceDiagnostics, WorkspaceServiceStatus } from '../contracts/workspace-service.js';
import { timingSafeEqual } from 'node:crypto';
import { workspaceDataRoot, writeManagementKey, validateManagementDirectory, normalizeSystemRootPath } from './management-key.js';
import { scanProjectDirectory, getProjectIndex, initializeProjectManifest, registerProjectPageInManifest, readProjectManifest } from './project-index.js';
import type { ProjectInspection, ProjectImportInput, ProjectIndex, ProjectRegisterInput, RegisteredWorkspace, ProjectTemplate, ProjectTemplateInput, ProjectTemplateInitializeInput, WorkspaceLifecycle } from '../contracts/project-index.js';
import type { RevisionDraft, RevisionHistory, RevisionInfo, RevisionPreview } from '../contracts/revisions.js';
import { RevisionMonitor } from './revision-monitor.js';
import { createPreviewSession } from '../desktop/preview-server.js';
import { deleteReviewDraftsInputSchema } from '../contracts/review-drafts.js';
import { archivePassedIssuesInputSchema, createFeedbackBatchInputSchema, feedbackCommentSchema, feedbackDecisionSchema, feedbackReasonSchema, reviewStatusSchema, type ReviewStatus } from '../contracts/review-feedback.js';
import { recordedFlowPayloadSchema } from '../contracts/recorded-flows.js';
import { replayRunPayloadSchema } from '../contracts/replay-runs.js';
import { publishedReviewListOptionsSchema } from '../contracts/review-handoff.js';
import { aiHostConfigurationPayloadSchema, aiHostRunCreateInputSchema, aiHostRunUpdateInputSchema, aiHostRunConfirmExitInputSchema } from '../contracts/ai-hosts.js';
import { exportWorkspacePackageInputSchema, inspectWorkspacePackageInputSchema, importWorkspacePackageInputSchema, materializeRevisionForExportInputSchema, materializationAckInputSchema, materializationStatusSchema, transferManifestSchema, transferCountsSchema, type ImportWorkspacePackageInput, type TransferCounts, type MaterializationAckInput, type MaterializationStatus } from '../contracts/workspace-transfer.js';
import { createWorkspaceArchive, readSnapshotTransferData, readSafeZip, removeSafeZipStage, archiveHash, normalizeTransferPath, TRANSFER_MANIFEST_MAX_BYTES } from './workspace-transfer.js';
import { validateTransferTables } from './transfer-validator.js';
import { planWorkspaceTransferMerge } from './transfer-merge.js';
import { resolveWindowsPipeHelper } from './windows-helper-path.js';
import { normalizeAllowedOrigins, resolveWorkspacePreviewDefaults, saveWorkspaceSettingsInputSchema, workspaceSettingsPayloadSchema } from '../contracts/workspace-settings.js';
import { parseGlobalOverviewRangeInput, type GlobalOverview, type GlobalOverviewRangeInput } from '../contracts/global-overview.js';
import { buildGlobalOverview } from './global-overview.js';
import { applicationVersion } from '../shared/app-version.js';

type RegistryEntry = { workspaceId: string; directory: string; identity: string; projectId: string; lifecycle: WorkspaceLifecycle; archivedAt: string | null; deletedAt: string | null };
type Opened = { kind:'workspace'|'demo'; workspaceId:string; entry?:RegistryEntry; project:Project; db:WorkspaceDatabase; objects:WorkspaceObjects; recovery:Awaited<ReturnType<WorkspaceObjects['recover']>>; revisions:{revisionId:string;project:Project}[]; directoryIdentity:string; monitor?:RevisionMonitor; previews?:Map<string,{workspaceId:string;close:()=>Promise<void>}>; scanStatus?:import('../contracts/revisions.js').RevisionScanStatus };
const here = path.dirname(fileURLToPath(import.meta.url));
export const endpoint = workspaceEndpoint();
const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const execFileAsync = promisify(execFile);
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,159}$/u.test(value);
const dataRoot = workspaceDataRoot;
const registryPath = () => path.join(dataRoot(), 'workspaces.json');
const templatesPath = () => path.join(dataRoot(), 'project-templates.json');
const LIFECYCLE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
let instanceId = process.env.STONEMARK_INSTANCE_ID ?? `stonemark-${process.pid}-${Date.now()}`;
const opened = new Map<string, Promise<Opened>>();
const replayRecoveryCompleted = new Set<string>();
const aiHostRecoveryCompleted = new Set<string>();
let initialized = false;
let controlKey = '';
let registryQueue: Promise<unknown> = Promise.resolve();
const selections = new Map<string,{directory:string,identity:string,manifestVersion:string,expires:number}>();
const transferPreviews = new Map<string,{archivePath:string,identity:string,manifestSha256:string,archiveSha256:string,manifest:import('../contracts/workspace-transfer.js').TransferManifest,expires:number}>();
const workspaceTails=new Map<string,Promise<unknown>>();
type MaterializationRecord = {
  operationId: string;
  targetDirectory: string;
  targetIdentity: string;
  parentDirectory: string;
  parentIdentity: string;
  completionMarkerPath: string;
  stageDirectory: string;
  stageIdentity: string;
  workspaceId: string;
  revisionId: string;
  serviceInstanceId: string;
  servicePid: number;
  endpoint: string;
  trackCompletion: boolean;
  state: 'writing' | 'ready' | 'complete' | 'failed';
  message: string | null;
  completedAt: string | null;
};
let materializationQueue:Promise<unknown>=Promise.resolve();
const materializationDiagnostics: WorkspaceDiagnostic[] = [];
const materializationIndexPath = (activeEndpoint: string) => path.join(dataRoot(), `materialization-${createHash('sha256').update(activeEndpoint).digest('hex').slice(0,24)}.json`);
const materializationMarkerPath = (targetDirectory: string) => `${targetDirectory}.stonemark-materialization.json`;
const identityString = (value: { dev: bigint | number; ino: bigint | number }) => `${value.dev}:${value.ino}`;

function serializeMaterialization<T>(work:()=>Promise<T>):Promise<T> {
  const result = materializationQueue.then(work, work);
  materializationQueue = result.then(() => undefined, () => undefined);
  return result;
}

function isMaterializationRecord(value: unknown): value is MaterializationRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.operationId === 'string'
    && typeof row.targetDirectory === 'string' && path.isAbsolute(row.targetDirectory)
    && typeof row.targetIdentity === 'string'
    && typeof row.parentDirectory === 'string' && path.isAbsolute(row.parentDirectory)
    && typeof row.parentIdentity === 'string'
    && typeof row.completionMarkerPath === 'string' && path.isAbsolute(row.completionMarkerPath)
    && typeof row.stageDirectory === 'string' && path.isAbsolute(row.stageDirectory)
    && typeof row.stageIdentity === 'string'
    && safeId(row.workspaceId) && safeId(row.revisionId)
    && typeof row.serviceInstanceId === 'string' && Number.isSafeInteger(row.servicePid)
    && typeof row.endpoint === 'string' && typeof row.trackCompletion === 'boolean'
    && ['writing','ready','complete','failed'].includes(String(row.state))
    && (row.message === null || typeof row.message === 'string')
    && (row.completedAt === null || typeof row.completedAt === 'string');
}

async function readMaterializationRecords(activeEndpoint: string): Promise<MaterializationRecord[]> {
  const file = materializationIndexPath(activeEndpoint);
  const stat = await lstat(file).catch(cause => (cause as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(cause));
  if (!stat) return [];
  if (!stat.isFile() || stat.isSymbolicLink() || await realpath(file) !== file) {
    throw fail('MATERIALIZATION_INDEX_INVALID', '修订物化索引不是安全普通文件');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(file, 'utf8')); }
  catch { throw fail('MATERIALIZATION_INDEX_INVALID', '修订物化索引无法读取'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw fail('MATERIALIZATION_INDEX_INVALID', '修订物化索引格式无效');
  }
  const root = parsed as Record<string, unknown>;
  if (root.format !== 'stonemark-materialization-index' || root.version !== 2 || root.endpoint !== activeEndpoint || !Array.isArray(root.items)) {
    throw fail('MATERIALIZATION_INDEX_INVALID', '修订物化索引版本或端点无效');
  }
  const records: MaterializationRecord[] = [];
  for (const value of root.items) {
    if (!isMaterializationRecord(value) || value.endpoint !== activeEndpoint) {
      throw fail('MATERIALIZATION_INDEX_INVALID', '修订物化索引条目无效');
    }
    records.push(value);
  }
  return records;
}

async function writeMaterializationRecords(activeEndpoint: string, records: MaterializationRecord[]): Promise<void> {
  const root = await ensureRealDir(dataRoot(), true);
  const file = materializationIndexPath(activeEndpoint);
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({ format: 'stonemark-materialization-index', version: 2, endpoint: activeEndpoint, items: records }));
    await handle.sync();
  } finally {
    await handle.close();
  }
  const currentRoot = await ensureRealDir(dataRoot());
  if (currentRoot.st.dev !== root.st.dev || currentRoot.st.ino !== root.st.ino) {
    await rm(temporary, { force: true });
    throw fail('MATERIALIZATION_INDEX_INVALID', '修订物化索引目录身份已变化');
  }
  await rename(temporary, file);
}

async function writeStageMarker(record: MaterializationRecord): Promise<void> {
  const markerPath = `${record.stageDirectory}.marker`;
  const marker = { format: 'stonemark-materialization-stage', version: 1, operationId: record.operationId, workspaceId: record.workspaceId, revisionId: record.revisionId, stageDirectory: record.stageDirectory, stageIdentity: record.stageIdentity, parentDirectory: record.parentDirectory, parentIdentity: record.parentIdentity, serviceInstanceId: record.serviceInstanceId, servicePid: record.servicePid, endpoint: record.endpoint, state: record.state };
  const temporary = `${markerPath}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(marker));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, markerPath);
}

function completionMarker(record: MaterializationRecord): Record<string, unknown> {
  return {
    format: 'stonemark-materialization-complete',
    version: 1,
    operationId: record.operationId,
    workspaceId: record.workspaceId,
    revisionId: record.revisionId,
    targetDirectory: record.targetDirectory,
    targetIdentity: record.targetIdentity,
    parentDirectory: record.parentDirectory,
    parentIdentity: record.parentIdentity,
    serviceInstanceId: record.serviceInstanceId,
    servicePid: record.servicePid,
    completedAt: record.completedAt,
  };
}

async function writeCompletionMarker(record: MaterializationRecord): Promise<void> {
  const temporary = `${record.completionMarkerPath}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(completionMarker(record)));
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(temporary, record.completionMarkerPath);
  } catch (cause) {
    await rm(temporary, { force: true });
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = await readCompletionMarker(record.completionMarkerPath);
      if (existing && isDeepStrictEqual(existing, completionMarker(record))) return;
    }
    throw cause;
  }
  await unlink(temporary);
}

async function readCompletionMarker(markerPath: string): Promise<unknown | undefined> {
  const stat = await lstat(markerPath).catch(cause => (cause as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(cause));
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || await realpath(markerPath) !== markerPath) return undefined;
  try { return JSON.parse(await readFile(markerPath, 'utf8')); }
  catch { return undefined; }
}

async function mutateMaterializationRecords<T>(activeEndpoint: string, operation: (records: MaterializationRecord[]) => { records: MaterializationRecord[]; result: T } | Promise<{ records: MaterializationRecord[]; result: T }>): Promise<T> {
  return serializeMaterialization(async () => {
    const records = await readMaterializationRecords(activeEndpoint);
    const updated = await operation(records);
    await writeMaterializationRecords(activeEndpoint, updated.records);
    return updated.result;
  });
}

async function upsertMaterializationRecord(record: MaterializationRecord): Promise<void> {
  await mutateMaterializationRecords(record.endpoint, records => ({
    records: [...records.filter(item => item.operationId !== record.operationId), record],
    result: undefined,
  }));
}

async function reserveMaterializationRecord(record: MaterializationRecord): Promise<void> {
  await mutateMaterializationRecords(record.endpoint, records => {
    if (records.some(item => item.operationId === record.operationId)) {
      throw fail('MATERIALIZATION_OPERATION_EXISTS', '物化操作标识已使用，请先查询该操作状态');
    }
    return { records: [...records, record], result: undefined };
  });
}

async function removeMaterializationRecord(activeEndpoint: string, operationId: string): Promise<void> {
  await mutateMaterializationRecords(activeEndpoint, records => ({
    records: records.filter(item => item.operationId !== operationId),
    result: undefined,
  }));
}

async function processIsAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    return code !== 'ESRCH';
  }
}

async function verifyMaterializationDirectory(directory: string, identity: string, expectedParent?: string, expectedParentIdentity?: string): Promise<boolean> {
  try {
    const absolute = path.resolve(directory);
    if (absolute !== directory) return false;
    const stat = await lstat(absolute, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(absolute) !== absolute || identityString(stat) !== identity) return false;
    if (expectedParent !== undefined) {
      const parentStat = await lstat(expectedParent, { bigint: true });
      if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || await realpath(expectedParent) !== expectedParent || identityString(parentStat) !== expectedParentIdentity) return false;
      if (path.dirname(absolute) !== expectedParent) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function finalizeReadyMaterialization(record: MaterializationRecord): Promise<MaterializationRecord | null> {
  if (!await verifyMaterializationDirectory(record.parentDirectory, record.parentIdentity)) return null;
  const targetExists = await lstat(record.targetDirectory).then(() => true, cause => {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw cause;
  });
  if (!targetExists) {
    if (!await verifyMaterializationDirectory(record.stageDirectory, record.stageIdentity, record.parentDirectory, record.parentIdentity)) return null;
    await rename(record.stageDirectory, record.targetDirectory);
  } else if (!await verifyMaterializationDirectory(record.targetDirectory, record.targetIdentity, record.parentDirectory, record.parentIdentity)) {
    return null;
  }
  const complete: MaterializationRecord = { ...record, state: 'complete', message: null, completedAt: record.completedAt ?? new Date().toISOString() };
  if (complete.trackCompletion) await writeCompletionMarker(complete);
  await unlink(`${record.stageDirectory}.marker`).catch(cause => {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
  });
  return complete;
}

async function cleanupMaterializationStages(activeEndpoint: string): Promise<void> {
  let records: MaterializationRecord[];
  try {
    records = await readMaterializationRecords(activeEndpoint);
  } catch (cause) {
    const errorCode = (cause as { code?: string }).code ?? 'MATERIALIZATION_INDEX_INVALID';
    materializationDiagnostics.push({ code: errorCode, stage: 'materialization-index', path: materializationIndexPath(activeEndpoint), message: '暂存恢复索引损坏或不可用，已保留原文件并跳过自动清理' });
    process.stderr.write(`工作区服务诊断 ${errorCode}：暂存恢复索引不可用，已跳过自动清理\n`);
    return;
  }

  const remaining: MaterializationRecord[] = [];
  for (const record of records) {
    if (record.serviceInstanceId === instanceId || await processIsAlive(record.servicePid)) {
      remaining.push(record);
      continue;
    }
    if (record.state === 'complete' || record.state === 'failed') {
      remaining.push(record);
      continue;
    }
    if (record.state === 'ready') {
      try {
        const completed = await finalizeReadyMaterialization(record);
        if (completed) {
          remaining.push(completed);
          continue;
        }
      } catch {
        remaining.push({ ...record, state: 'failed', message: '服务重启时无法安全完成已校验的修订物化' });
        continue;
      }
      remaining.push({ ...record, state: 'failed', message: '服务重启时暂存目录或目标身份已变化' });
      continue;
    }
    const parentSafe = await verifyMaterializationDirectory(record.parentDirectory, record.parentIdentity);
    const stageSafe = await verifyMaterializationDirectory(record.stageDirectory, record.stageIdentity, record.parentDirectory, record.parentIdentity);
    const markerPath = `${record.stageDirectory}.marker`;
    const stageMarker = await readCompletionMarker(markerPath);
    const expectedStageMarker = { format: 'stonemark-materialization-stage', version: 1, operationId: record.operationId, workspaceId: record.workspaceId, revisionId: record.revisionId, stageDirectory: record.stageDirectory, stageIdentity: record.stageIdentity, parentDirectory: record.parentDirectory, parentIdentity: record.parentIdentity, serviceInstanceId: record.serviceInstanceId, servicePid: record.servicePid, endpoint: record.endpoint, state: record.state };
    if (!parentSafe || !stageSafe || !isDeepStrictEqual(stageMarker, expectedStageMarker)) {
      remaining.push({ ...record, state: 'failed', message: '服务重启时暂存目录身份不匹配，未执行清理' });
      continue;
    }
    try {
      await rm(record.stageDirectory, { recursive: true, force: false });
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code ?? 'MATERIALIZATION_STAGE_CLEANUP_FAILED';
      materializationDiagnostics.push({
        code,
        stage: 'materialization-stage-cleanup',
        path: record.stageDirectory,
        message: `修订物化暂存目录清理失败，已保留任务记录并跳过：${code}`,
      });
      remaining.push(record);
      continue;
    }
    try {
      await unlink(markerPath);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code ?? 'MATERIALIZATION_STAGE_CLEANUP_FAILED';
      materializationDiagnostics.push({
        code,
        stage: 'materialization-stage-cleanup',
        path: markerPath,
        message: `修订物化标记清理失败，已保留任务记录并跳过：${code}`,
      });
      remaining.push(record);
      continue;
    }
    if (record.trackCompletion) remaining.push({ ...record, state: 'failed', message: '服务在修订物化完成前退出' });
  }
  try {
    await writeMaterializationRecords(activeEndpoint, remaining);
  } catch (cause) {
    materializationDiagnostics.push({ code: (cause as { code?: string }).code ?? 'MATERIALIZATION_INDEX_WRITE_FAILED', stage: 'materialization-index', path: materializationIndexPath(activeEndpoint), message: '暂存恢复结果无法写回索引，服务继续运行并保留已验证文件' });
  }
}
function serialized<T>(work:()=>Promise<T>):Promise<T> { const result=registryQueue.then(work,work); registryQueue=result.then(()=>undefined,()=>undefined); return result; }
function inWorkspaceOrder<T>(id:string,work:()=>Promise<T>):Promise<T> {
  const prior=workspaceTails.get(id)??Promise.resolve();
  const result=prior.then(work,work);
  const tail=result.then(()=>undefined,()=>undefined);
  workspaceTails.set(id,tail);
  void tail.then(()=>{if(workspaceTails.get(id)===tail) workspaceTails.delete(id);});
  return result;
}
function checkControlKey(value:unknown) { if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)||!controlKey||!timingSafeEqual(Buffer.from(value),Buffer.from(controlKey))) throw fail('CONTROL_KEY_REQUIRED','本地管理请求缺少有效控制凭据'); }

function remapWorkspaceTransferTables(tables: Record<string, unknown[]>, sourceWorkspaceId: string, targetWorkspaceId: string): Record<string, unknown[]> {
  const mapped = structuredClone(tables) as Record<string, unknown[]>;
  const parsePayload = (value: unknown, label: string): Record<string, unknown> => {
    if (typeof value !== 'string') throw fail('INVALID_TRANSFER_ARCHIVE', `${label}内容无效`);
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw fail('INVALID_TRANSFER_ARCHIVE', `${label}内容无效`);
    return parsed as Record<string, unknown>;
  };
  const writePayload = (row: Record<string, unknown>, key: string, value: Record<string, unknown>) => { row[key] = JSON.stringify(value); };
  const remapEvidence = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const evidence = value as Record<string, unknown>;
    if (evidence.workspaceId === sourceWorkspaceId) evidence.workspaceId = targetWorkspaceId;
  };
  const remapIssue = (value: Record<string, unknown>) => {
    const draft = value.draft;
    if (draft && typeof draft === 'object' && !Array.isArray(draft)) remapEvidence((draft as Record<string, unknown>).evidence);
  };
  const remapRows = (table: string, callback: (row: Record<string, unknown>) => void) => {
    for (const value of mapped[table] ?? []) callback(value as Record<string, unknown>);
  };

  remapRows('workspace_meta', row => { row.workspace_id = targetWorkspaceId; });
  remapRows('workspace_settings', row => { row.workspace_id = targetWorkspaceId; });
  remapRows('ai_host_configurations', row => { row.workspace_id = targetWorkspaceId; });
  remapRows('ai_host_runs', row => {
    row.workspace_id = targetWorkspaceId;
    const payload = parsePayload(row.payload, '宿主运行');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', payload);
  });
  remapRows('batches', row => {
    const payload = parsePayload(row.payload, '旧批次');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', payload);
  });
  remapRows('attempts', row => {
    const payload = parsePayload(row.payload, '领取尝试');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', payload);
  });
  remapRows('review_drafts', row => {
    const payload = parsePayload(row.payload, '评审草稿');
    remapEvidence(payload.evidence);
    writePayload(row, 'payload', payload);
  });
  remapRows('feedback_batches', row => {
    const payload = parsePayload(row.payload, '评审批次');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    const batchAttempt = payload.attempt;
    if (batchAttempt && typeof batchAttempt === 'object' && !Array.isArray(batchAttempt)) {
      const attempt = batchAttempt as Record<string, unknown>;
      if (attempt.workspaceId === sourceWorkspaceId) attempt.workspaceId = targetWorkspaceId;
    }
    if (Array.isArray(payload.items)) {
      for (const item of payload.items) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const issue = item as Record<string, unknown>;
          remapIssue(issue);
          const attempt = issue.attempt;
          if (attempt && typeof attempt === 'object' && !Array.isArray(attempt)) {
            const batchAttempt = attempt as Record<string, unknown>;
            if (batchAttempt.workspaceId === sourceWorkspaceId) batchAttempt.workspaceId = targetWorkspaceId;
          }
        }
      }
    }
    writePayload(row, 'payload', payload);
  });
  remapRows('review_issues', row => {
    const payload = parsePayload(row.payload, '评审问题');
    remapIssue(payload);
    writePayload(row, 'payload', payload);
  });
  remapRows('demo_baseline', row => {
    const payload = parsePayload(row.payload, '演示基线');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', payload);
  });
  remapRows('feedback_submissions', row => {
    const request = parsePayload(row.payload, '提交请求');
    if (request.workspaceId === sourceWorkspaceId) request.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', request);
    if (typeof row.result_json !== 'string') throw fail('INVALID_TRANSFER_ARCHIVE', '提交结果内容无效');
    const results: unknown = JSON.parse(row.result_json);
    if (!Array.isArray(results)) throw fail('INVALID_TRANSFER_ARCHIVE', '提交结果内容无效');
    for (const result of results) if (result && typeof result === 'object' && !Array.isArray(result)) remapIssue(result as Record<string, unknown>);
    row.result_json = JSON.stringify(results);
  });
  remapRows('recorded_flows', row => {
    const payload = parsePayload(row.payload, '已录流程');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', payload);
  });
  remapRows('replay_runs', row => {
    const payload = parsePayload(row.payload, '回放记录');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    if (payload.flow && typeof payload.flow === 'object' && !Array.isArray(payload.flow)) {
      const flow = payload.flow as Record<string, unknown>;
      if (flow.workspaceId === sourceWorkspaceId) flow.workspaceId = targetWorkspaceId;
    }
    writePayload(row, 'payload', payload);
  });
  remapRows('published_flows', row => {
    const payload = parsePayload(row.payload, '已发布流程');
    if (payload.workspaceId === sourceWorkspaceId) payload.workspaceId = targetWorkspaceId;
    writePayload(row, 'payload', payload);
  });
  return mapped;
}
async function ensureControlKey() {
  const { absolute, st } = await ensureRealDir(dataRoot(), true);
  if (process.platform !== 'win32' && st.uid === BigInt(process.getuid?.() ?? 0) && (st.mode & 0o077n) !== 0n) {
    await chmod(absolute, 0o700);
  }
  try { await validateManagementDirectory(); controlKey=await writeManagementKey(endpoint); }
  catch(e) { throw fail('UNSAFE_CONTROL_KEY',`无法安全创建本地控制凭据：${(e as Error).message}`); }
}
export async function closeDatabases() { for (const pending of opened.values()) { const value=await pending.catch(()=>undefined); if(value){await value.monitor?.close(); for(const p of value.previews?.values()??[]) await p.close(); value.db.close();} } opened.clear(); }

async function ensureRealDir(dir: string, create = false) {
  const absolute = normalizeSystemRootPath(dir);
  if (create) { const parent=path.dirname(absolute); await mkdir(parent,{recursive:true}); await mkdir(absolute,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=='EEXIST') throw e;}); }
  const st = await lstat(absolute, { bigint: true });
  if (!st.isDirectory() || st.isSymbolicLink() || await realpath(absolute) !== absolute) throw fail('UNSAFE_DIRECTORY', '目录必须是真实目录，不能包含符号链接或目录联接');
  return { absolute, st };
}
async function verifyTransferArchive(archivePath: string, retainStage = false) {
  const absolute = normalizeSystemRootPath(archivePath);
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(absolute) !== absolute) throw fail('INVALID_TRANSFER_ARCHIVE','归档必须是路径稳定的普通文件');
  const entries = await readSafeZip(absolute);
  let retained = false;
  try {
    const allowed = new Set(['manifest.json','metadata.json']);
    const manifestEntry = entries.find(entry => entry.path === 'manifest.json');
    const metadataEntry = entries.find(entry => entry.path === 'metadata.json');
    if (!manifestEntry || !metadataEntry) throw fail('INVALID_TRANSFER_ARCHIVE','归档缺少必要清单');
    if (manifestEntry.sizeBytes > TRANSFER_MANIFEST_MAX_BYTES || metadataEntry.sizeBytes > 64 * 1024 * 1024) throw fail('INVALID_TRANSFER_ARCHIVE','归档manifest或元数据超过大小限制');
    const manifestBytes = await readFile(manifestEntry.stagedPath);
    const metadataBytes = await readFile(metadataEntry.stagedPath);
    let manifest;
    try { manifest = transferManifestSchema.parse(JSON.parse(manifestBytes.toString('utf8'))); }
    catch (cause) { throw fail('INVALID_TRANSFER_ARCHIVE',(cause as Error).message); }
    if (manifest.sourceSchemaVersion > 10) throw fail('TRANSFER_SCHEMA_UNSUPPORTED','归档数据库版本高于当前支持范围');
    if (manifest.metadata.sha256 !== createHash('sha256').update(metadataBytes).digest('hex') || manifest.metadata.sizeBytes !== metadataBytes.byteLength) throw fail('INVALID_TRANSFER_ARCHIVE','归档元数据摘要校验失败');
    let metadata: unknown;
    try { metadata = JSON.parse(metadataBytes.toString('utf8')); }
    catch { throw fail('INVALID_TRANSFER_ARCHIVE','归档元数据不是有效 JSON'); }
    if (!metadata || typeof metadata !== 'object' || Object.keys(metadata).length!==1 || !('tables' in metadata) || !metadata.tables || typeof metadata.tables !== 'object' || Array.isArray(metadata.tables)) throw fail('INVALID_TRANSFER_ARCHIVE','归档缺少表清单或包含未知元数据字段');
    const tables = (metadata as {tables:Record<string,unknown>}).tables;
    let validated;
    try { validated = validateTransferTables(tables, manifest.workspaceId, manifest.sourceSchemaVersion); }
    catch (cause) { throw fail('INVALID_TRANSFER_ARCHIVE',(cause as Error).message); }
    if (validated.project.projectId !== manifest.projectId || validated.project.name !== manifest.name) throw fail('INVALID_TRANSFER_ARCHIVE','归档项目标识与manifest不匹配');
    const meta = (tables.workspace_meta as Array<{revision_id:string|null}>)[0];
    if ((meta?.revision_id ?? null) !== manifest.selectedRevisionId) throw fail('INVALID_TRANSFER_ARCHIVE','归档当前修订与manifest不匹配');
    const baselineRows = tables.demo_baseline as Array<{payload:string}>;
    const baseline = baselineRows[0] ? JSON.parse(baselineRows[0].payload) : null;
    if (JSON.stringify(baseline) !== JSON.stringify(manifest.baseline)) throw fail('INVALID_TRANSFER_ARCHIVE','归档基线与manifest不匹配');
    if (JSON.stringify(validated.counts) !== JSON.stringify(manifest.counts)) throw fail('INVALID_TRANSFER_ARCHIVE','归档计数与验证后的表行数不匹配');
    const rows = tables.objects as Array<{sha256:string;size_bytes:number}>;
    const metadataObjects = new Map(rows.map(row => [row.sha256,{sha256:row.sha256,sizeBytes:row.size_bytes,path:`objects/${row.sha256}`}]));
    const manifestObjects = new Map(manifest.objects.map(object => [object.sha256,object]));
    if (metadataObjects.size !== rows.length || manifestObjects.size !== manifest.objects.length || metadataObjects.size !== manifestObjects.size) throw fail('INVALID_TRANSFER_ARCHIVE','归档对象清单存在重复或数量不匹配');
    for (const [hash,object] of metadataObjects) {
      const manifestObject = manifestObjects.get(hash);
      if (!manifestObject || manifestObject.sha256 !== hash || manifestObject.sizeBytes !== object.sizeBytes || manifestObject.path !== object.path) throw fail('INVALID_TRANSFER_ARCHIVE','manifest对象与元数据对象不一致');
    }
    const expectedEntries = new Set(['manifest.json','metadata.json',...manifest.objects.map(object=>object.path)]);
    if (entries.length !== expectedEntries.size || entries.some(entry=>!expectedEntries.has(entry.path))) throw fail('INVALID_TRANSFER_ARCHIVE','归档包含未登记条目或缺少条目');
    for (const object of manifest.objects) {
      if (object.path !== `objects/${object.sha256}`) throw fail('INVALID_TRANSFER_ARCHIVE','归档对象路径不规范');
      const staged = entries.find(entry=>entry.path===object.path);
      if (!staged || staged.sizeBytes !== object.sizeBytes || staged.sha256 !== object.sha256) throw fail('INVALID_TRANSFER_ARCHIVE','归档对象摘要或长度校验失败');
    }
    const objectEntries=new Map(entries.filter(entry=>entry.path.startsWith('objects/')).map(entry=>[entry.path,entry]));
    const revisionRows=tables.revisions as Array<{revision_id:string;project_json:string}>;
    const revisionFiles=tables.revision_files as Array<{revision_id:string;path:string;sha256:string;size_bytes:number}>;
    for(const revision of revisionRows){
      const manifestFile=revisionFiles.find(file=>file.revision_id===revision.revision_id&&file.path==='stonemark.project.json');
      if(!manifestFile)throw fail('INVALID_TRANSFER_ARCHIVE','冻结修订缺少项目清单文件');
      const object=objectEntries.get(`objects/${manifestFile.sha256}`);
      if(!object||object.sizeBytes!==manifestFile.size_bytes)throw fail('INVALID_TRANSFER_ARCHIVE','冻结项目清单对象缺失或长度不匹配');
      try{
        const storedProject=validateProject(JSON.parse(revision.project_json));
        const fileProject=validateProject(JSON.parse(await readFile(object.stagedPath,'utf8')));
        if(!isDeepStrictEqual(storedProject,fileProject))throw new Error('project mismatch');
      }catch{throw fail('INVALID_TRANSFER_ARCHIVE','冻结项目清单文件与修订数据库内容不匹配');}
    }
    const digest = await archiveHash(absolute);
    const after = await lstat(absolute);
    const sameFile = info.dev === after.dev && info.ino === after.ino && info.size === after.size && info.mtimeMs === after.mtimeMs && info.ctimeMs === after.ctimeMs;
    if (!sameFile || !after.isFile() || after.isSymbolicLink() || await realpath(absolute) !== absolute) throw fail('TRANSFER_ARCHIVE_CHANGED','归档在读取期间被替换或修改');
    const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
    retained = retainStage;
    return {info:after,manifest,validated,digest,manifestSha256,entries,...(retainStage?{release:()=>removeSafeZipStage(entries)}:{})};
  } finally {
    if (!retained) await removeSafeZipStage(entries);
  }
}

type TransferImportMarker = {
  format: 'stonemark-import-origin';
  version: 1;
  requestId: string;
  mode: 'independent' | 'restore';
  canonicalInput: string;
  archivePath: string;
  archiveSha256: string;
  manifestSha256: string;
  workspaceId: string;
  counts: import('../contracts/workspace-transfer.js').TransferCounts;
};
type TransferImportJournal = {
  format: 'stonemark-transfer-import-request';
  version: 1;
  requestId: string;
  mode: 'independent' | 'restore' | 'merge';
  canonicalInput: string;
  archivePath: string;
  archiveSha256: string;
  manifestSha256: string;
  workspaceId: string;
  counts: import('../contracts/workspace-transfer.js').TransferCounts;
  complete: boolean;
};

async function transferImportJournalPath(requestId: string): Promise<{directory:string;path:string;identity:{dev:bigint;ino:bigint}}> {
  const directory = path.join(dataRoot(), 'transfer-import-requests');
  const checked = await ensureRealDir(directory, true);
  return {
    directory,
    path: path.join(directory, `${createHash('sha256').update(requestId).digest('hex')}.json`),
    identity: { dev: checked.st.dev, ino: checked.st.ino },
  };
}

async function readTransferImportJournal(requestId: string): Promise<TransferImportJournal | undefined> {
  const journal = await transferImportJournalPath(requestId);
  const currentDirectory = await ensureRealDir(journal.directory);
  if (currentDirectory.st.dev !== journal.identity.dev || currentDirectory.st.ino !== journal.identity.ino) throw fail('UNSAFE_TRANSFER_PATH', '导入请求记录目录身份已变化');
  const previousPath = `${journal.path}.previous`;
  const sourcePath = await lstat(journal.path).then(() => journal.path, cause => {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    return previousPath;
  });
  try {
    const stat = await lstat(sourcePath);
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(sourcePath) !== sourcePath) throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录不是安全的普通文件');
    const parsed: unknown = JSON.parse(await readFile(sourcePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录格式无效');
    const value = parsed as Record<string, unknown>;
    const keys = ['format','version','requestId','mode','canonicalInput','archivePath','archiveSha256','manifestSha256','workspaceId','counts','complete'];
    if (Object.keys(value).length !== keys.length || keys.some(key => !(key in value)) || value.format !== 'stonemark-transfer-import-request' || value.version !== 1 || value.requestId !== requestId || !['independent','restore','merge'].includes(String(value.mode)) || typeof value.canonicalInput !== 'string' || typeof value.archivePath !== 'string' || !path.isAbsolute(value.archivePath) || typeof value.archiveSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.archiveSha256) || typeof value.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.manifestSha256) || !safeId(value.workspaceId) || typeof value.complete !== 'boolean') {
      throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录格式无效');
    }
    value.counts = transferCountsSchema.parse(value.counts);
    return value as TransferImportJournal;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw cause;
  }
}

async function writeTransferImportJournal(value: TransferImportJournal, createOnly: boolean): Promise<void> {
  const journal = await transferImportJournalPath(value.requestId);
  const currentDirectory = await ensureRealDir(journal.directory);
  if (currentDirectory.st.dev !== journal.identity.dev || currentDirectory.st.ino !== journal.identity.ino) throw fail('UNSAFE_TRANSFER_PATH', '导入请求记录目录身份已变化');
  const content = JSON.stringify(value);
  if (createOnly) {
    const temporary = path.join(journal.directory, `.import-${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', 0o600);
    const created = await handle.stat();
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, journal.path);
    } catch (cause) {
      const current = await lstat(temporary).catch(() => undefined);
      if (current?.isFile() && !current.isSymbolicLink() && current.dev === created.dev && current.ino === created.ino) await unlink(temporary).catch(() => undefined);
      throw cause;
    }
    await unlink(temporary);
    return;
  }
  let stat = await lstat(journal.path).catch(cause => {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw cause;
  });
  if (!stat) {
    const previousPath = `${journal.path}.previous`;
    const previous = await lstat(previousPath).catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw cause;
    });
    if (!previous || !previous.isFile() || previous.isSymbolicLink() || await realpath(previousPath) !== previousPath) {
      throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录及其恢复副本均不可用');
    }
    const recovered = await readTransferImportJournal(value.requestId);
    if (!recovered || recovered.mode !== value.mode || recovered.canonicalInput !== value.canonicalInput || recovered.archivePath !== value.archivePath || recovered.archiveSha256 !== value.archiveSha256 || recovered.manifestSha256 !== value.manifestSha256 || recovered.workspaceId !== value.workspaceId) {
      throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求恢复副本与本次请求不一致');
    }
    try {
      await link(previousPath, journal.path);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录在恢复期间已被创建');
      throw cause;
    }
    stat = await lstat(journal.path);
  }
  if (!stat.isFile() || stat.isSymbolicLink() || await realpath(journal.path) !== journal.path) throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录不是安全的普通文件');
  const temporary = path.join(journal.directory, `.import-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  const afterDirectory = await ensureRealDir(journal.directory);
  if (afterDirectory.st.dev !== journal.identity.dev || afterDirectory.st.ino !== journal.identity.ino) {
    await rm(temporary, { force: true });
    throw fail('UNSAFE_TRANSFER_PATH', '导入请求记录目录身份已变化');
  }
  try {
    await rename(temporary, journal.path);
  } catch (cause) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EEXIST'].includes((cause as NodeJS.ErrnoException).code ?? '')) {
      await rm(temporary, { force: true });
      throw cause;
    }
    const previousPath = `${journal.path}.previous`;
    const previous = await lstat(previousPath).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (previous && (!previous.isFile() || previous.isSymbolicLink() || await realpath(previousPath) !== previousPath)) {
      await rm(temporary, { force: true });
      throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求恢复记录不是安全的普通文件');
    }
    if (previous) await unlink(previousPath);
    const current = await lstat(journal.path);
    if (!current.isFile() || current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino) {
      await rm(temporary, { force: true });
      throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录在更新期间已变化');
    }
    await link(journal.path, previousPath);
    const linkedCurrent = await lstat(journal.path);
    if (linkedCurrent.dev !== stat.dev || linkedCurrent.ino !== stat.ino) {
      await unlink(previousPath).catch(() => undefined);
      await rm(temporary, { force: true });
      throw fail('TRANSFER_IMPORT_JOURNAL_INVALID', '导入请求记录在替换期间已变化');
    }
    await unlink(journal.path);
    try {
      await link(temporary, journal.path);
      await unlink(temporary);
      await unlink(previousPath);
    } catch (replaceError) {
      await link(previousPath, journal.path).catch(() => undefined);
      await rm(temporary, { force: true });
      throw replaceError;
    }
  }
}

async function reserveTransferImportJournal(value: TransferImportJournal): Promise<TransferImportJournal> {
  try {
    await writeTransferImportJournal(value, true);
    return value;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    const existing = await readTransferImportJournal(value.requestId);
    if (!existing || existing.mode !== value.mode || existing.canonicalInput !== value.canonicalInput || existing.archiveSha256 !== value.archiveSha256 || existing.manifestSha256 !== value.manifestSha256 || existing.archivePath !== value.archivePath || existing.workspaceId !== value.workspaceId) {
      throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求标识已用于其他归档或目标');
    }
    return existing;
  }
}

function transferRows(tables: Record<string, unknown[]>, name: string): Array<Record<string, unknown>> {
  return (tables[name] ?? []) as Array<Record<string, unknown>>;
}

async function readTransferImportMarker(directory: string): Promise<TransferImportMarker | undefined> {
  const markerPath = path.join(directory, '.stonemark', 'transfer-import.json');
  try {
    const stat = await lstat(markerPath);
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(markerPath) !== markerPath) throw fail('TRANSFER_IMPORT_MARKER_INVALID', '导入记录文件不安全');
    const parsed: unknown = JSON.parse(await readFile(markerPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw fail('TRANSFER_IMPORT_MARKER_INVALID', '导入记录内容无效');
    const marker = parsed as Record<string, unknown>;
    if (marker.format !== 'stonemark-import-origin' || marker.version !== 1 || !safeId(marker.requestId) || !['independent', 'restore'].includes(String(marker.mode)) || typeof marker.canonicalInput !== 'string' || typeof marker.archivePath !== 'string' || !path.isAbsolute(marker.archivePath) || typeof marker.archiveSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(marker.archiveSha256) || typeof marker.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(marker.manifestSha256) || !safeId(marker.workspaceId) || !marker.counts || typeof marker.counts !== 'object') {
      throw fail('TRANSFER_IMPORT_MARKER_INVALID', '导入记录内容无效');
    }
    marker.counts = transferCountsSchema.parse(marker.counts);
    const markerKeys = ['format','version','requestId','mode','canonicalInput','archivePath','archiveSha256','manifestSha256','workspaceId','counts'];
    if (Object.keys(marker).length !== markerKeys.length || markerKeys.some(key => !(key in marker))) throw fail('TRANSFER_IMPORT_MARKER_INVALID', '导入记录包含未知字段');
    return marker as TransferImportMarker;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw cause;
  }
}

async function verifyEmptyOrMissingTransferDestination(target: string, allowExistingContent = false) {
  const parentPath = path.dirname(target);
  const parent = await ensureRealDir(parentPath);
  if (parent.absolute !== parentPath) throw fail('UNSAFE_TRANSFER_PATH', '导入目标父目录不是稳定路径');
  const current = await lstat(target, { bigint: true }).catch(cause => {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw cause;
  });
  if (!current) return { parent, exists: false as const, identity: undefined };
  const currentReal = await realpath(target);
  if (!current.isDirectory() || current.isSymbolicLink() || currentReal !== target) throw fail('TRANSFER_DESTINATION_UNSAFE', '导入目标必须是本机真实目录');
  const identity = await directoryIdentity(target, current);
  if (!allowExistingContent && (await readdir(target)).length !== 0) throw fail('TRANSFER_DESTINATION_NOT_EMPTY', '导入目标目录必须为空');
  return { parent, exists: true as const, identity };
}

async function removeOwnedTransferDirectory(directory: string, parent: string, identity: { dev: bigint; ino: bigint }): Promise<void> {
  const absolute = path.resolve(directory);
  if (path.dirname(absolute) !== path.resolve(parent)) throw fail('UNSAFE_TRANSFER_PATH', '导入暂存目录越出目标父目录');
  const current = await lstat(absolute, { bigint: true }).catch(cause => (cause as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(cause));
  if (!current) return;
  if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino || await realpath(absolute) !== absolute) {
    throw fail('UNSAFE_TRANSFER_PATH', '导入暂存目录身份已变化，拒绝清理');
  }
  await rm(absolute, { recursive: true, force: false });
}

async function buildImportedWorkspace(
  stage: string,
  workspaceId: string,
  tables: Record<string, unknown[]>,
  validated: Awaited<ReturnType<typeof verifyTransferArchive>>['validated'],
  entries: Awaited<ReturnType<typeof readSafeZip>>,
  marker: TransferImportMarker,
): Promise<void> {
  const storagePath = path.join(stage, '.stonemark');
  await mkdir(storagePath, { recursive: false, mode: 0o700 });
  const objects = await WorkspaceObjects.open(storagePath);
  const archiveObjects = new Map(entries.filter(entry => entry.path.startsWith('objects/')).map(entry => [entry.path, entry]));
  for (const value of transferRows(tables, 'objects')) {
    const sha256 = String(value.sha256);
    const staged = archiveObjects.get(`objects/${sha256}`);
    if (!staged) throw fail('INVALID_TRANSFER_ARCHIVE', '归档对象文件缺失');
    await objects.importVerified({ sha256, sizeBytes: Number(value.size_bytes) }, staged.stagedPath);
  }

  const db = new WorkspaceDatabase(storagePath, workspaceId);
  try {
    const mapped = remapWorkspaceTransferTables(tables, String(transferRows(tables, 'workspace_meta')[0]!.workspace_id), workspaceId);
    db.importTransferTables(mapped);
    const selectedRevisionId = transferRows(tables, 'workspace_meta')[0]!.revision_id;
    const revision = transferRows(tables, 'revisions').find(row => row.revision_id === selectedRevisionId);
    if (!revision || typeof revision.project_json !== 'string') throw fail('INVALID_TRANSFER_ARCHIVE', '归档缺少当前冻结修订');
    const expectedProject = validated.project;
    const storedProject = validateProject(JSON.parse(revision.project_json));
    if (!isDeepStrictEqual(storedProject, expectedProject)) throw fail('INVALID_TRANSFER_ARCHIVE', '当前修订项目内容与归档项目不一致');
    const latestFiles = transferRows(tables, 'revision_files').filter(row => row.revision_id === selectedRevisionId);
    for (const file of latestFiles) {
      const relativePath = normalizeTransferPath(String(file.path));
      const destination = path.resolve(stage, ...relativePath.split('/'));
      if (destination === stage || !destination.startsWith(`${stage}${path.sep}`)) throw fail('INVALID_TRANSFER_ARCHIVE', '冻结修订文件路径越界');
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await objects.copyVerified({ sha256: String(file.sha256), sizeBytes: Number(file.size_bytes) }, destination);
    }
    const projectFile = path.join(stage, 'stonemark.project.json');
    const projectStat = await lstat(projectFile).catch(() => undefined);
    if (!projectStat?.isFile() || projectStat.isSymbolicLink() || await realpath(projectFile) !== projectFile) throw fail('INVALID_TRANSFER_ARCHIVE', '归档当前修订缺少项目清单文件');
    const manifestProject = validateProject(JSON.parse(await readFile(projectFile, 'utf8')));
    if (!isDeepStrictEqual(manifestProject, expectedProject)) throw fail('INVALID_TRANSFER_ARCHIVE', '物化项目清单与冻结修订不一致');
    await writeFile(path.join(storagePath, 'transfer-import.json'), JSON.stringify(marker), { flag: 'wx', mode: 0o600 });
  } finally {
    db.close();
  }
}
async function loadRegistry(): Promise<RegistryEntry[]> {
  await ensureRealDir(dataRoot(), true);
  const file = registryPath();
  try {
    const st = await lstat(file);
    if (!st.isFile() || st.isSymbolicLink() || await realpath(file) !== file) throw fail('UNSAFE_REGISTRY', '工作区登记文件不是安全的普通文件');
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { version?: number; entries?: Array<Partial<RegistryEntry> & Pick<RegistryEntry, 'workspaceId'|'directory'|'identity'|'projectId'>> };
    if (![1, 2].includes(parsed.version ?? 0) || !Array.isArray(parsed.entries)) throw fail('INVALID_REGISTRY', '工作区登记文件格式无效');
    const seenIds=new Set<string>(), seenDirectories=new Set<string>();
    let migrated = parsed.version !== 2;
    const entries: RegistryEntry[] = [];
    for (const raw of parsed.entries) {
      const entry = { ...raw, lifecycle: raw.lifecycle ?? 'active', archivedAt: raw.archivedAt ?? null, deletedAt: raw.deletedAt ?? null } as RegistryEntry;
      if (!entry || !safeId(entry.workspaceId) || !safeId(entry.projectId) || typeof entry.directory !== 'string' || !path.isAbsolute(entry.directory) || typeof entry.identity !== 'string' || !/^(?:\d+:\d+|win32:[a-f0-9]{16}:[a-f0-9]{32})$/.test(entry.identity) || path.resolve(entry.directory)!==entry.directory || seenIds.has(entry.workspaceId) || seenDirectories.has(entry.directory) || !['active','archived','deleted'].includes(entry.lifecycle) || (entry.archivedAt !== null && (typeof entry.archivedAt !== 'string' || Number.isNaN(Date.parse(entry.archivedAt)))) || (entry.deletedAt !== null && (typeof entry.deletedAt !== 'string' || Number.isNaN(Date.parse(entry.deletedAt))))) throw fail('INVALID_REGISTRY','工作区登记内容无效或包含重复项');
      seenIds.add(entry.workspaceId); seenDirectories.add(entry.directory);
      if (entry.lifecycle === 'deleted' && entry.deletedAt && Date.now() - Date.parse(entry.deletedAt) >= LIFECYCLE_RETENTION_MS) { migrated = true; continue; }
      entries.push(entry);
    }
    if (migrated) await saveRegistry(entries);
    return entries;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
}
async function saveRegistry(entries: RegistryEntry[]) {
  const file = registryPath(), temp = `${file}.${randomUUID()}.tmp`;
  const h = await open(temp, 'wx', 0o600);
  try { await h.writeFile(JSON.stringify({ version: 2, entries })); await h.sync(); await h.close(); await rename(temp, file); if (process.platform !== 'win32') await chmod(file, 0o600); }
  catch(e) { await h.close().catch(()=>undefined); await import('node:fs/promises').then(fs=>fs.unlink(temp).catch(()=>undefined)); throw e; }
}
function authorizedDirectory(directory: string) {
  if (!path.isAbsolute(directory)) throw fail('INVALID_WORKSPACE_PATH', '授权目录必须是绝对路径');
  if(directory.startsWith('\\\\')) throw fail('INVALID_WORKSPACE_PATH','仅允许本机磁盘目录，不能授权网络共享路径');
  return normalizeSystemRootPath(directory);
}
const helperPath = () => resolveWindowsPipeHelper(here, (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath);
async function directoryIdentity(directory:string, stat?: BigIntStats):Promise<string> {
  const info=stat??await lstat(directory,{bigint:true});
  if(process.platform!=='win32') return `${info.dev}:${info.ino}`;
  try {
    const {stdout}=await execFileAsync(helperPath(),['--directory-identity',directory],{windowsHide:true,timeout:3000,maxBuffer:256});
    const value=stdout.trim();
    if(!/^win32:[a-f0-9]{16}:[a-f0-9]{32}$/.test(value)) throw new Error('身份格式无效');
    return value;
  } catch { throw fail('DIRECTORY_IDENTITY_FAILED','无法安全核验工作区目录身份，请检查本机服务组件'); }
}
async function openEntry(entry: RegistryEntry): Promise<Opened> {
  const { absolute, st } = await ensureRealDir(entry.directory);
  const identity=await directoryIdentity(absolute,st);
  if (absolute !== entry.directory || identity !== entry.identity) throw fail('WORKSPACE_CHANGED', '已登记工作区目录已移除或被替换，请重新授权');
  const directory = path.join(absolute, '.stonemark');
  try { await ensureRealDir(directory); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; await mkdir(directory, { mode: 0o700 }); }
  const storageStat=await ensureRealDir(directory);
  const db = new WorkspaceDatabase(directory, entry.workspaceId);
  try {
    if(!replayRecoveryCompleted.has(entry.workspaceId)){db.recoverInterruptedReplayRuns();replayRecoveryCompleted.add(entry.workspaceId);}
    if(!aiHostRecoveryCompleted.has(entry.workspaceId)){db.recoverInterruptedAIHostRuns();aiHostRecoveryCompleted.add(entry.workspaceId);}
    const objects = await WorkspaceObjects.open(directory); const recovery = await objects.recover(db.listReferencedObjects());
    let project:Project; let snapshot = db.listRevisions(0,1).revisions[0] ? db.getRevision(db.listRevisions(0,1).revisions[0]!.revisionId) : null;
    try { const manifest=await readProjectManifest(absolute); if(manifest.project.projectId!==entry.projectId) throw fail('WORKSPACE_CHANGED','项目标识与登记信息不一致'); project=manifest.project; }
    catch(error) { if((error as {code?:string}).code==='WORKSPACE_CHANGED') throw error; project=snapshot?.project as Project; }
    const value:Opened={kind:'workspace',workspaceId:entry.workspaceId,entry,project,db,objects,recovery,revisions:[],directoryIdentity:`${storageStat.st.dev}:${storageStat.st.ino}`,previews:new Map(),scanStatus:{state:'pending'}};
    const verifyWorkspace=async()=>{const now=await ensureRealDir(entry.directory);if(now.absolute!==entry.directory||await directoryIdentity(now.absolute,now.st)!==entry.identity)throw fail('WORKSPACE_CHANGED','已登记工作区目录已替换');const anchor=await ensureRealDir(directory);if(`${anchor.st.dev}:${anchor.st.ino}`!==`${storageStat.st.dev}:${storageStat.st.ino}`)throw fail('WORKSPACE_CHANGED','工作区存储锚点已替换');};
    value.monitor=new RevisionMonitor({root:absolute,expectedProjectId:entry.projectId,objects,verifyWorkspace,publish:(draft:RevisionDraft)=>{db.publishRevision(draft);value.project=draft.project;},setSaving:(saving)=>db.setRevisionSaving(saving)});
    return value;
  }
  catch(e) { db.close(); throw e; }
}

async function assertWorkspaceCanBeRebound(entry: RegistryEntry): Promise<string[]> {
  const pending = opened.get(entry.workspaceId);
  const active = await pending?.catch(() => undefined);
  if (active?.previews?.size) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有预览会话，请先在当前工作台关闭预览后重试');
  if (active) {
    if (active.db.getState().activeAttemptId) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有活动评审尝试，结束当前任务后才能恢复');
    let replayOffset = 0;
    while (true) {
      const page = active.db.listReplayRuns(null, replayOffset);
      if (page.items.some(run => !['passed', 'failed', 'stopped'].includes(run.status))) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有未结束的回放任务，停止或完成当前回放后才能恢复');
      if (page.nextOffset === null) break;
      replayOffset = page.nextOffset;
    }
    let offset = 0;
    while (true) {
      const page = active.db.listAIHostRuns(offset);
      if (page.items.some(run => !['succeeded', 'failed', 'stopped'].includes(run.status))) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有未结束的宿主任务，结束当前任务后才能恢复');
      if (page.nextOffset === null) break;
      offset = page.nextOffset;
    }
    return [];
  }

  let source: Awaited<ReturnType<typeof ensureRealDir>>;
  try {
    source = await ensureRealDir(entry.directory);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return ['原登记来源目录已不存在；已使用归档中完整验证的工作区数据恢复。'];
    return ['原登记来源目录当前不可读取；未读取该目录，已使用归档中完整验证的工作区数据恢复。'];
  }
  const { absolute, st } = source;
  if (absolute !== entry.directory || await directoryIdentity(absolute, st) !== entry.identity) {
    return ['原登记来源目录身份已变化；未读取该目录，已使用归档中完整验证的工作区数据恢复。'];
  }
  const databasePath = path.join(absolute, '.stonemark', 'reviews.sqlite3');
  let databaseStat: Awaited<ReturnType<typeof lstat>>;
  try {
    databaseStat = await lstat(databasePath);
  } catch {
    return ['原登记工作区数据库缺失；已使用归档中完整验证的工作区数据恢复。'];
  }
  if (!databaseStat.isFile() || databaseStat.isSymbolicLink() || await realpath(databasePath) !== databasePath) {
    return ['原登记工作区数据库不可安全读取；未打开该文件，已使用归档中完整验证的工作区数据恢复。'];
  }
  let database: InstanceType<(typeof import('node:sqlite'))['DatabaseSync']>;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    database = new DatabaseSync(databasePath, { readOnly: true });
  } catch {
    return ['原登记工作区数据库无法打开；已使用归档中完整验证的工作区数据恢复。'];
  }
  try {
    if (database.prepare("SELECT 1 FROM attempts WHERE status='active' LIMIT 1").get()) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有活动评审尝试，结束当前任务后才能恢复');
    if (database.prepare("SELECT 1 FROM replay_runs WHERE status NOT IN ('passed','failed','stopped') LIMIT 1").get()) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有未结束的回放任务，停止或完成当前回放后才能恢复');
    const rows = database.prepare("SELECT status FROM ai_host_runs WHERE status NOT IN ('succeeded','failed','stopped') LIMIT 1").get();
    if (rows) throw fail('TRANSFER_WORKSPACE_BUSY', '该工作区仍有未结束的宿主任务，结束当前任务后才能恢复');
  } catch (cause) {
    if ((cause as { code?: string }).code === 'TRANSFER_WORKSPACE_BUSY') throw cause;
    return ['原登记工作区数据库结构损坏或不受支持；已使用归档中完整验证的工作区数据恢复。'];
  } finally {
    database.close();
  }
  return [];
}

async function registerImportedWorkspace(
  directory: string,
  workspaceId: string,
  input: ImportWorkspacePackageInput & { mode: 'independent' | 'restore' },
  _counts: TransferCounts,
): Promise<import('../contracts/workspace-transfer.js').ImportWorkspacePackageResult> {
  const { absolute, st } = await ensureRealDir(directory);
  if (absolute !== directory) throw fail('UNSAFE_TRANSFER_PATH', '导入目录真实路径不匹配');
  const identity = await directoryIdentity(absolute, st);
  const manifest = await readProjectManifest(absolute);
  const registry = await loadRegistry();
  const sameId = registry.find(entry => entry.workspaceId === workspaceId);
  if (sameId?.directory === absolute && sameId.identity === identity) {
    const openedValue = await getOpened(workspaceId, () => openEntry(sameId));
    startMonitor(openedValue);
    return { workspace: context(openedValue), mode: input.mode, counts: _counts };
  }
  if (sameId && input.mode !== 'restore') throw fail('WORKSPACE_ID_CONFLICT', '导入工作区标识已登记到其他目录');
  if (sameId && input.confirmRebind !== true) throw fail('TRANSFER_REBIND_CONFIRMATION_REQUIRED', '该工作区标识已登记，需明确确认重新绑定');
  const diagnostics = sameId ? await assertWorkspaceCanBeRebound(sameId) : [];
  if (registry.some(entry => entry.workspaceId !== workspaceId && entry.directory === absolute)) throw fail('TRANSFER_DESTINATION_REGISTERED', '导入目录已登记为其他工作区');

  const nextEntry: RegistryEntry = { workspaceId, directory: absolute, identity, projectId: manifest.project.projectId, lifecycle: 'active', archivedAt: null, deletedAt: null };
  if (sameId) {
    replayRecoveryCompleted.delete(workspaceId);
    aiHostRecoveryCompleted.delete(workspaceId);
  }
  const nextOpened = await openEntry(nextEntry);
  const nextRegistry = registry.filter(entry => entry.workspaceId !== workspaceId);
  nextRegistry.push(nextEntry);
  try {
    await saveRegistry(nextRegistry);
  } catch {
    await nextOpened.monitor?.close();
    nextOpened.db.close();
    throw fail('TRANSFER_REGISTRY_FAILED', '工作区已完整导入，但本机登记未完成；可使用相同请求重试');
  }
  const priorPromise = opened.get(workspaceId);
  opened.delete(workspaceId);
  const prior = await priorPromise?.catch(() => undefined);
  if (prior && prior !== nextOpened) {
    await prior.monitor?.close();
    for (const preview of prior.previews?.values() ?? []) await preview.close();
    prior.db.close();
  }
  opened.set(workspaceId, Promise.resolve(nextOpened));
  startMonitor(nextOpened);
  return { workspace: context(nextOpened), mode: input.mode, counts: _counts, ...(diagnostics.length ? { diagnostics } : {}) };
}

async function mergeWorkspacePackage(input: ImportWorkspacePackageInput): Promise<import('../contracts/workspace-transfer.js').ImportWorkspacePackageResult> {
  if (!input.workspaceId || !safeId(input.workspaceId) || input.destinationDirectory !== undefined) {
    throw fail('INVALID_TRANSFER_REQUEST', '合并导入必须指定目标工作区且不能指定新目录');
  }
  const workspaceId = input.workspaceId;
  const canonicalInput = JSON.stringify({ mode: 'merge', workspaceId });
  return inWorkspaceOrder(workspaceId, () => serialized(async () => {
    let journal = await readTransferImportJournal(input.requestId);
    if (journal && (journal.mode !== 'merge' || journal.canonicalInput !== canonicalInput || journal.workspaceId !== workspaceId)) {
      throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求标识已用于其他目标或模式');
    }
    const target = await getWorkspace(workspaceId);
    if (target.kind !== 'workspace' || !target.entry) throw fail('WORKSPACE_MISMATCH', '演示工作区不支持合并导入');
    let preview = transferPreviews.get(input.previewToken);
    if (preview && preview.expires < Date.now()) {
      transferPreviews.delete(input.previewToken);
      preview = undefined;
    }
    if (journal && preview && (preview.archivePath !== journal.archivePath || preview.archiveSha256 !== journal.archiveSha256 || preview.manifestSha256 !== journal.manifestSha256)) {
      throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求标识已用于其他归档');
    }
    if (journal) {
      const receipt = target.db.getTransferMergeReceipt(input.requestId);
      if (receipt) {
        const fingerprint = mergeReceiptFingerprint(canonicalInput, workspaceId, journal.archiveSha256, journal.manifestSha256);
        if (receipt.fingerprint !== fingerprint || journal.archivePath !== path.resolve(journal.archivePath)) {
          throw fail('TRANSFER_REQUEST_CONFLICT', '合并请求回执与持久请求记录不一致');
        }
        return { workspace: context(target), mode: 'merge', counts: receipt.counts };
      }
    }
    if (!preview && !journal) throw fail('INVALID_TRANSFER_PREVIEW', '导入预览不存在或已过期，请重新检查归档');

    const archivePath = journal?.archivePath ?? preview!.archivePath;
    const verified = await verifyTransferArchive(archivePath, true);
    try {
      const currentIdentity = `${verified.info.dev}:${verified.info.ino}:${verified.info.size}:${verified.info.mtimeMs}:${verified.info.ctimeMs}`;
      if (journal && (journal.archivePath !== archivePath || journal.archiveSha256 !== verified.digest.sha256 || journal.manifestSha256 !== verified.manifestSha256)) {
        throw fail('TRANSFER_REQUEST_CONFLICT', '导入归档与持久请求记录不一致');
      }
      if (preview && (preview.archivePath !== archivePath || preview.identity !== currentIdentity || preview.archiveSha256 !== verified.digest.sha256 || preview.manifestSha256 !== verified.manifestSha256 || preview.manifest.kind !== verified.manifest.kind)) {
        throw fail('TRANSFER_PREVIEW_CHANGED', '归档在预览后被替换或修改，请重新检查');
      }

      const stagingDirectory = path.join(target.entry.directory, '.stonemark', 'transfer-staging');
      const stagingRoot = await ensureRealDir(stagingDirectory, true);
      const snapshotPath = path.join(stagingDirectory, `${randomUUID()}.merge.sqlite3`);
      try {
        target.db.createConsistentSnapshot(snapshotPath);
        const targetSnapshot = readSnapshotTransferData(snapshotPath, 'backup');
        const incomingTables = remapWorkspaceTransferTables(verified.validated.tables, verified.manifest.workspaceId, workspaceId);
        const plan = planWorkspaceTransferMerge(targetSnapshot.tables, incomingTables, workspaceId);
        if (plan.conflicts.length) throw fail('TRANSFER_MERGE_CONFLICT', plan.conflicts.join('；'));

        const candidate: TransferImportJournal = {
          format: 'stonemark-transfer-import-request',
          version: 1,
          requestId: input.requestId,
          mode: 'merge',
          canonicalInput,
          archivePath,
          archiveSha256: verified.digest.sha256,
          manifestSha256: verified.manifestSha256,
          workspaceId,
          counts: plan.counts,
          complete: false,
        };
        journal = journal ?? await reserveTransferImportJournal(candidate);
        if (journal.workspaceId !== workspaceId || journal.archiveSha256 !== candidate.archiveSha256 || journal.manifestSha256 !== candidate.manifestSha256) {
          throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求预留数据与归档不一致');
        }

        const objectRows = incomingTables.objects as Array<{sha256:string;size_bytes:number}>;
        const stagedByPath = new Map(verified.entries.map(entry => [entry.path, entry]));
        for (const object of objectRows) {
          const descriptor = { sha256: object.sha256, sizeBytes: object.size_bytes };
          try {
            await target.objects.verify(descriptor);
            continue;
          } catch (cause) {
            if ((cause as {code?:string}).code !== 'OBJECT_MISSING') throw fail('TRANSFER_OBJECT_CONFLICT', '目标工作区已有对象内容损坏，拒绝覆盖');
          }
          const staged = stagedByPath.get(`objects/${object.sha256}`);
          if (!staged) throw fail('INVALID_TRANSFER_ARCHIVE', '合并归档缺少已验证对象');
          await target.objects.importVerified(descriptor, staged.stagedPath);
        }

        const fingerprint = mergeReceiptFingerprint(canonicalInput, workspaceId, journal.archiveSha256, journal.manifestSha256);
        const counts = target.db.mergeTransferTables(incomingTables, input.requestId, fingerprint);
        await writeTransferImportJournal({ ...journal, counts, complete: true }, false);
        return { workspace: context(target), mode: 'merge', counts };
      } finally {
        const currentStaging = await ensureRealDir(stagingDirectory);
        if (currentStaging.st.dev !== stagingRoot.st.dev || currentStaging.st.ino !== stagingRoot.st.ino) {
          throw fail('UNSAFE_TRANSFER_PATH', '合并暂存目录身份已变化');
        }
        await rm(snapshotPath, { force: true });
      }
    } finally {
      await verified.release?.();
    }
  }));
}

function mergeReceiptFingerprint(canonicalInput: string, workspaceId: string, archiveSha256: string, manifestSha256: string): string {
  return createHash('sha256')
    .update(JSON.stringify({ mode: 'merge', canonicalInput, workspaceId, archiveSha256, manifestSha256 }))
    .digest('hex');
}

export async function authorizeDirectories(directories: string[]) {
  const entries = await loadRegistry();
  for (const raw of directories) {
    const directory = authorizedDirectory(raw);
    const { absolute, st } = await ensureRealDir(directory);
    const manifest = path.join(absolute, 'stonemark.project.json');
    let project: Project;
    try { const ms = await lstat(manifest); if (!ms.isFile() || ms.isSymbolicLink() || await realpath(manifest) !== manifest) throw new Error(); project = validateProject(JSON.parse(await readFile(manifest, 'utf8'))); }
    catch { throw fail('INVALID_PROJECT_MANIFEST', `授权目录缺少有效的 stonemark.project.json：${directory}`); }
    const identity = await directoryIdentity(absolute,st);
    let entry = entries.find(x => x.directory === absolute && x.identity === identity);
    if (!entry && process.platform==='win32') {
      const prior=entries.find(x=>x.directory===absolute&&/^\d+:\d+$/.test(x.identity));
      if(prior) {
        const oldInode=prior.identity.split(':')[1];
        if(prior.projectId!==project.projectId||oldInode!==String(Number(st.ino))) throw fail('WORKSPACE_CHANGED','旧版工作区登记无法验证当前目录，请勿自动重新绑定');
        prior.identity=identity; entry=prior; await saveRegistry(entries);
      }
    }
    if (!entry) { entries.splice(0,entries.length,...entries.filter(x=>x.directory!==absolute)); entry = { workspaceId: `ws-${randomUUID()}`, directory: absolute, identity, projectId: project.projectId, lifecycle: 'active', archivedAt: null, deletedAt: null }; entries.push(entry); await saveRegistry(entries); }
    if (entry.projectId !== project.projectId) throw fail('WORKSPACE_CHANGED', '项目标识与登记信息不一致');
  }
  return entries;
}
async function openDemo():Promise<Opened> {
  const root = path.resolve(here, '../../samples');
  const read = async (rev: string) => validateProject(JSON.parse(await readFile(path.join(root, `orders-${rev.toLowerCase()}`, 'stonemark.project.json'), 'utf8')));
  const revisions: { revisionId: 'R17' | 'R18'; project: Project }[] = [
    { revisionId: 'R17', project: await read('R17') },
    { revisionId: 'R18', project: await read('R18') },
  ];
  const id = 'ws-orders-demo'; const dir = path.join(dataRoot(), 'demo', id);
  await ensureRealDir(dir, true);
  const db = new WorkspaceDatabase(dir, id);
  try { if(db.getState().stableRevisionId===null) db.setRevisionState('R18', false); const objects = await WorkspaceObjects.open(dir); const recovery = await objects.recover(db.listReferencedObjects()); const storageStat=await ensureRealDir(dir); return {kind:'demo',workspaceId:id,project:revisions[1]!.project,revisions,db,objects,recovery,directoryIdentity:`${storageStat.st.dev}:${storageStat.st.ino}`}; } catch(e) { db.close(); throw e; }
}
function getOpened(id:string, factory:()=>Promise<Opened>):Promise<Opened> { let pending=opened.get(id); if(!pending){ pending=factory(); opened.set(id,pending); void pending.catch(()=>{if(opened.get(id)===pending)opened.delete(id);}); } return pending; }
function startMonitor(value:Opened){if(value.kind==='workspace'&&value.monitor)value.monitor.start();}
function context(value: Opened): WorkspaceContext {
  const storage = value.db.getState();
  return {
    kind: value.kind,
    workspaceId: value.workspaceId,
    instanceId,
    project: value.project,
    revisionId: storage.stableRevisionId,
    revisions: value.revisions,
    revisionStatus:value.monitor?.status()??value.scanStatus,
    storage: { ...storage, recovery: value.recovery },
  };
}

async function probeServiceIoHealth(): Promise<boolean> {
  try {
    const stat = await lstat(dataRoot());
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function serviceStatus(): Promise<WorkspaceServiceStatus> {
  const ready = initialized ? await probeServiceIoHealth() : false;
  return {
    protocolVersion: 1,
    serviceVersion: applicationVersion(),
    capabilities: ['workspace-settings', 'workspace-diagnostics', 'revision-preview-network', 'transfer-v1', 'global-overview'],
    instanceId,
    platform: process.platform,
    pid: process.pid,
    ready,
  };
}

function safeByteCount(value: bigint): number {
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(value);
}

function safeByteSum(...values: number[]): number {
  return values.reduce((total, value) => Math.min(Number.MAX_SAFE_INTEGER, total + value), 0);
}

export function workspaceStorageDiagnostic(stage: string, targetPath: string, cause: unknown, kind: 'file' | 'directory' | 'space'): WorkspaceDiagnostic {
  const code = (cause as NodeJS.ErrnoException)?.code;
  const denied = code === 'EACCES' || code === 'EPERM';
  let diagnosticCode: string;
  let message: string;
  if (denied) {
    diagnosticCode = 'STORAGE_ACCESS_DENIED';
    message = kind === 'space' ? '无权读取磁盘可用空间' : kind === 'file' ? '无权读取存储文件信息' : '无权扫描存储目录';
  } else if (kind === 'file' && code === 'ENOENT') {
    diagnosticCode = 'STORAGE_FILE_MISSING';
    message = '存储文件不存在';
  } else if (kind === 'space') {
    diagnosticCode = 'STORAGE_SPACE_UNAVAILABLE';
    message = '读取磁盘可用空间失败';
  } else if (kind === 'file') {
    diagnosticCode = 'STORAGE_STAT_FAILED';
    message = '读取存储文件信息失败';
  } else {
    diagnosticCode = 'STORAGE_SCAN_FAILED';
    message = '扫描存储目录失败';
  }
  return { code: diagnosticCode, stage, path: targetPath, message };
}

async function collectWorkspaceDiagnostics(value: Opened): Promise<WorkspaceDiagnostics> {
  const diagnostics: WorkspaceDiagnostic[] = [];
  const dataDirectory = value.kind === 'workspace'
    ? path.join(value.entry!.directory, '.stonemark')
    : path.join(dataRoot(), 'demo', value.workspaceId);
  const registry = registryPath();

  const fileBytes = async (file: string, stage: string, optional = false): Promise<number> => {
    try {
      const stat = await lstat(file, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || await realpath(file) !== file) {
        diagnostics.push({ code: 'UNSAFE_STORAGE_PATH', stage, path: file, message: '存储文件不是稳定的普通文件' });
        return 0;
      }
      return safeByteCount(stat.size);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (optional && code === 'ENOENT') return 0;
      diagnostics.push(workspaceStorageDiagnostic(stage, file, cause, 'file'));
      return 0;
    }
  };

  const directoryBytes = async (directory: string, stage: string): Promise<number> => {
    try {
      const rootStat = await lstat(directory, { bigint: true });
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await realpath(directory) !== directory) {
        diagnostics.push({ code: 'UNSAFE_STORAGE_PATH', stage, path: directory, message: '存储根目录不是稳定的普通目录' });
        return 0;
      }
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (stage === 'transfer-staging' && code === 'ENOENT') return 0;
      diagnostics.push(workspaceStorageDiagnostic(stage, directory, cause, 'directory'));
      return 0;
    }
    let total = 0;
    const walk = async (current: string): Promise<void> => {
      try {
        const stat = await lstat(current, { bigint: true });
        if (stat.isSymbolicLink()) {
          diagnostics.push({ code: 'UNSAFE_STORAGE_LINK', stage, path: current, message: '存储目录包含链接，未跟随读取' });
          return;
        }
        if (stat.isFile()) {
          if (await realpath(current) !== current) {
            diagnostics.push({ code: 'UNSAFE_STORAGE_PATH', stage, path: current, message: '存储文件真实路径不匹配' });
            return;
          }
          total = safeByteSum(total, safeByteCount(stat.size));
          return;
        }
        if (!stat.isDirectory() || await realpath(current) !== current) {
          diagnostics.push({ code: 'UNSAFE_STORAGE_PATH', stage, path: current, message: '存储节点不是稳定目录或普通文件' });
          return;
        }
        for (const child of await readdir(current)) await walk(path.join(current, child));
      } catch (cause) {
        diagnostics.push(workspaceStorageDiagnostic(stage, current, cause, 'directory'));
      }
    };
    await walk(directory);
    return total;
  };

  const databaseBytes = await fileBytes(path.join(dataDirectory, 'reviews.sqlite3'), 'database');
  const walBytes = await fileBytes(path.join(dataDirectory, 'reviews.sqlite3-wal'), 'database-wal', true);
  const shmBytes = await fileBytes(path.join(dataDirectory, 'reviews.sqlite3-shm'), 'database-shm', true);
  const registryBytes = await fileBytes(registry, 'registry');
  const objectsBytes = await directoryBytes(path.join(dataDirectory, 'objects'), 'objects');
  const stagingBytes = safeByteSum(
    await directoryBytes(path.join(dataDirectory, 'staging'), 'staging'),
    await directoryBytes(path.join(dataDirectory, 'transfer-staging'), 'transfer-staging'),
  );
  const storageRoot = value.entry?.directory ?? dataDirectory;
  let freeBytes: number | null = null;
  try {
    const stats = await statfs(storageRoot, { bigint: true });
    freeBytes = safeByteCount(stats.bavail * stats.bsize);
  } catch (cause) {
    diagnostics.push(workspaceStorageDiagnostic('filesystem-space', storageRoot, cause, 'space'));
  }

  return {
    workspaceId: value.workspaceId,
    sourceDirectory: value.entry?.directory ?? null,
    dataDirectory,
    registryPath: registry,
    databaseBytes,
    walBytes,
    shmBytes,
    registryBytes,
    objectsBytes,
    stagingBytes,
    totalBytes: safeByteSum(databaseBytes, walBytes, shmBytes, objectsBytes, stagingBytes),
    freeBytes,
    measuredAt: new Date().toISOString(),
    recovery: value.recovery,
    revisionStatus: value.monitor?.status() ?? value.scanStatus ?? null,
    diagnostics: [...diagnostics, ...materializationDiagnostics],
  };
}

async function getWorkspace(id: unknown): Promise<Opened> {
  if (!initialized) throw fail('SERVICE_STARTING','工作区服务正在初始化，请稍后重试');
  if (id === undefined || id === 'ws-orders-demo') { const value=await getOpened('ws-orders-demo',openDemo); await ensureStorage(value); return value; }
  if (!safeId(id)) throw fail('INVALID_WORKSPACE_ID', '工作区标识格式无效');
  const entry = (await loadRegistry()).find(x => x.workspaceId === id);
  if (!entry) throw fail('WORKSPACE_MISMATCH', '工作区未授权；请在服务启动命令中使用 --workspace 授权目录');
  if (entry.lifecycle === 'deleted') throw fail('WORKSPACE_DELETED', '项目已在回收站中，请先恢复后再打开');
  const value=await getOpened(id,()=>openEntry(entry));
  if(entry.lifecycle==='active') startMonitor(value);
  const {absolute,st}=await ensureRealDir(entry.directory);
  if(await directoryIdentity(absolute,st)!==entry.identity) throw fail('WORKSPACE_CHANGED','已登记工作区目录已替换，请重新授权');
  const latest=value.db.listRevisions(0,1).revisions[0]; if(latest){const revision=value.db.getRevision(latest.revisionId);if(revision)value.project=revision.project;}
  value.scanStatus=value.monitor?.status()??value.scanStatus;
  await ensureStorage(value);
  return value;
}
async function inspectDirectory(raw:unknown):Promise<ProjectInspection> {
  if(typeof raw!=='string') throw fail('INVALID_WORKSPACE_PATH','目录必须是文本路径');
  const directory=authorizedDirectory(raw), {absolute,st}=await ensureRealDir(directory), identity=await directoryIdentity(absolute,st);
  const scan=await scanProjectDirectory(absolute);
  let manifestVersion='';
  if(scan.kind==='project') manifestVersion=scan.index.manifestVersion;
  const selectionToken=randomBytes(32).toString('hex');
  for(const [token,item] of selections) if(item.expires<Date.now()) selections.delete(token);
  if(selections.size>=128) selections.delete(selections.keys().next().value!);
  selections.set(selectionToken,{directory:absolute,identity,manifestVersion,expires:Date.now()+5*60_000});
  return {...scan,directory:absolute,selectionToken};
}
async function takeSelection(token:unknown) {
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)) throw fail('INVALID_SELECTION','目录选择凭据无效或已过期');
  const value=selections.get(token); selections.delete(token);
  if(!value||value.expires<Date.now()) throw fail('INVALID_SELECTION','目录选择凭据无效或已过期');
  const {absolute,st}=await ensureRealDir(value.directory);
  if(await directoryIdentity(absolute,st)!==value.identity) throw fail('DIRECTORY_CHANGED','选中目录在确认前已发生变化');
  return value;
}
async function bindDirectory(directory:string,identity:string,projectId:string):Promise<WorkspaceContext> {
  return serialized(async()=>{
    const entries=await loadRegistry();
    const existing=entries.find(e=>e.directory===directory&&e.identity===identity);
    if(existing?.lifecycle==='deleted') throw fail('WORKSPACE_DELETED','项目已在回收站中，请先恢复后再打开');
    if(existing) return context(await getOpened(existing.workspaceId,()=>openEntry(existing)));
    if(entries.some(e=>e.directory===directory)) throw fail('WORKSPACE_CHANGED','此路径已绑定其他目录身份，拒绝自动重绑');
    const entry:RegistryEntry={workspaceId:`ws-${randomUUID()}`,directory,identity,projectId,lifecycle:'active',archivedAt:null,deletedAt:null};
    const value=await openEntry(entry);
    try { entries.push(entry); await saveRegistry(entries); }
    catch(e) { value.db.close(); opened.delete(entry.workspaceId); throw e; }
    opened.set(entry.workspaceId,Promise.resolve(value)); startMonitor(value);
    return context(value);
  });
}
async function openSelected(token:unknown) {
  const selection=await takeSelection(token);
  const manifest=await readProjectManifest(selection.directory);
  if(manifest.manifestVersion!==selection.manifestVersion) throw fail('MANIFEST_CONFLICT','项目清单已变化，请重新检查目录');
  return bindDirectory(selection.directory,selection.identity,manifest.project.projectId);
}
async function initializeSelected(token:unknown,input:unknown) {
  const selection=await takeSelection(token);
  if(selection.manifestVersion) throw fail('MANIFEST_CONFLICT','目录已有项目清单，请重新检查目录');
  await initializeProjectManifest(selection.directory,input,async()=>{ const {absolute,st}=await ensureRealDir(selection.directory); if(absolute!==selection.directory||await directoryIdentity(absolute,st)!==selection.identity) throw fail('DIRECTORY_CHANGED','初始化前选中目录已变化'); });
  const manifest=await readProjectManifest(selection.directory);
  return bindDirectory(selection.directory,selection.identity,manifest.project.projectId);
}
async function registryView(entry: RegistryEntry): Promise<RegisteredWorkspace> {
  let state: RegisteredWorkspace['state'] = 'available';
  let name: string | undefined;
  try {
    const { absolute, st } = await ensureRealDir(entry.directory);
    if (absolute !== entry.directory || await directoryIdentity(absolute, st) !== entry.identity) state = 'changed';
    else {
      await lstat(path.join(absolute, 'stonemark.project.json'));
      const data = await readProjectManifest(absolute);
      name = data.project.name;
      if (data.project.projectId !== entry.projectId) state = 'changed';
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    state = code === 'ENOENT' ? 'missing' : 'unavailable';
  }
  return { workspaceId: entry.workspaceId, projectId: entry.projectId, directory: entry.directory, state, lifecycle: entry.lifecycle, archivedAt: entry.archivedAt, deletedAt: entry.deletedAt, ...(name ? { name } : {}) };
}
async function listWorkspaces():Promise<RegisteredWorkspace[]> {
  return serialized(async()=>{const entries=await loadRegistry(); return await Promise.all(entries.filter(entry=>entry.lifecycle==='active').map(registryView));});
}
async function collectGlobalOverview(range?: GlobalOverviewRangeInput): Promise<GlobalOverview> {
  const entries = await serialized(() => loadRegistry());
  return await buildGlobalOverview(entries, {
    ...(range ? { range } : {}),
    verifyDirectoryIdentity: async (directory, expectedIdentity, stat) => {
      if (stat) {
        return await directoryIdentity(directory, stat) === expectedIdentity;
      }
      const { absolute, st } = await ensureRealDir(directory);
      return absolute === directory && await directoryIdentity(absolute, st) === expectedIdentity;
    },
  });
}
async function listTrash(): Promise<RegisteredWorkspace[]> {
  return serialized(async()=>{const entries=await loadRegistry(); return (await Promise.all(entries.filter(entry=>entry.lifecycle==='deleted').map(registryView))).sort((a,b)=>(b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''));});
}
async function listArchived(): Promise<RegisteredWorkspace[]> {
  return serialized(async()=>{const entries=await loadRegistry(); return (await Promise.all(entries.filter(entry=>entry.lifecycle==='archived').map(registryView))).sort((a,b)=>(b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''));});
}
async function updateLifecycle(workspaceId: unknown, action: 'archive'|'unarchive'|'delete'|'restore'|'purge'): Promise<RegisteredWorkspace|null> {
  return serialized(async()=>{
    const entries = await loadRegistry();
    const entry = entries.find(item => item.workspaceId === workspaceId);
    if (!entry || !safeId(workspaceId)) throw fail(!safeId(workspaceId) ? 'INVALID_WORKSPACE_ID' : 'WORKSPACE_MISMATCH', !safeId(workspaceId) ? '工作区标识格式无效' : '工作区未登记');
    const now = new Date().toISOString();
    if (action === 'archive') { if (entry.lifecycle !== 'active') throw fail('INVALID_LIFECYCLE', '只有活动项目可以归档'); entry.lifecycle = 'archived'; entry.archivedAt = now; }
    if (action === 'unarchive') { if (entry.lifecycle !== 'archived') throw fail('INVALID_LIFECYCLE', '只有已归档项目可以恢复'); entry.lifecycle = 'active'; entry.archivedAt = null; }
    if (action === 'delete') { if (entry.lifecycle === 'deleted') return await registryView(entry); entry.lifecycle = 'deleted'; entry.deletedAt = now; }
    if (action === 'restore') { if (entry.lifecycle !== 'deleted') throw fail('INVALID_LIFECYCLE', '只有回收站项目可以恢复'); entry.lifecycle = 'active'; entry.deletedAt = null; entry.archivedAt = null; }
    if (action === 'purge') {
      if (entry.lifecycle !== 'deleted') throw fail('INVALID_LIFECYCLE', '只有回收站项目可以永久移除');
      const index = entries.indexOf(entry); entries.splice(index, 1); await saveRegistry(entries);
      const pending = opened.get(entry.workspaceId); const value = await pending?.catch(() => undefined);
      if (value) { await value.monitor?.close(); for (const preview of value.previews?.values() ?? []) await preview.close(); value.db.close(); opened.delete(entry.workspaceId); }
      return null;
    }
    await saveRegistry(entries);
    if (action === 'archive' || action === 'delete') {
      const pending = opened.get(entry.workspaceId); const value = await pending?.catch(() => undefined);
      if (value) { await value.monitor?.close(); for (const preview of value.previews?.values() ?? []) await preview.close(); value.db.close(); opened.delete(entry.workspaceId); }
    }
    return await registryView(entry);
  });
}
type TemplateStore = { version: 1; items: ProjectTemplate[] };
async function loadTemplates(): Promise<ProjectTemplate[]> {
  await ensureRealDir(dataRoot(), true);
  try {
    const stat = await lstat(templatesPath());
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(templatesPath()) !== templatesPath()) throw fail('UNSAFE_TEMPLATES', '项目模板文件不是安全的普通文件');
    const parsed = JSON.parse(await readFile(templatesPath(), 'utf8')) as TemplateStore;
    if (parsed.version !== 1 || !Array.isArray(parsed.items)) throw fail('INVALID_TEMPLATES', '项目模板文件格式无效');
    for (const item of parsed.items) { if (!safeId(item.templateId) || !safeId(item.sourceProjectId) || typeof item.name !== 'string' || typeof item.description !== 'string' || typeof item.createdAt !== 'string') throw fail('INVALID_TEMPLATES', '项目模板内容无效'); validateProject(item.project); }
    return parsed.items;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
async function saveTemplates(items: ProjectTemplate[]): Promise<void> {
  const file = templatesPath(); const temp = `${file}.${randomUUID()}.tmp`; const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify({ version: 1, items })); await handle.sync(); await handle.close(); await rename(temp, file); if (process.platform !== 'win32') await chmod(file, 0o600); }
  catch (error) { await handle.close().catch(() => undefined); await unlink(temp).catch(() => undefined); throw error; }
}
async function saveTemplate(input: unknown): Promise<ProjectTemplate> {
  const value = input as Partial<ProjectTemplateInput>;
  if (!safeId(value.workspaceId) || typeof value.name !== 'string' || !value.name.trim()) throw fail('INVALID_TEMPLATE', '模板名称或工作区无效');
  if (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 1000)) throw fail('INVALID_TEMPLATE', '模板说明无效');
  const workspace = await getWorkspace(value.workspaceId);
  if (workspace.kind !== 'workspace') throw fail('WORKSPACE_MISMATCH', '演示工作区不能保存模板');
  const template: ProjectTemplate = { templateId: `template-${randomUUID()}`, name: value.name.trim().slice(0, 160), description: (value.description ?? '').trim(), createdAt: new Date().toISOString(), sourceProjectId: workspace.project.projectId, project: structuredClone(workspace.project) };
  validateProject(template.project);
  const items = await loadTemplates(); items.push(template); await saveTemplates(items); return template;
}
async function initializeTemplate(input: unknown): Promise<WorkspaceContext> {
  const value = input as Partial<ProjectTemplateInitializeInput>;
  if (!safeId(value.templateId) || typeof value.destinationDirectory !== 'string') throw fail('INVALID_TEMPLATE', '模板初始化参数无效');
  const template = (await loadTemplates()).find(item => item.templateId === value.templateId);
  if (!template) throw fail('TEMPLATE_NOT_FOUND', '项目模板不存在');
  const destination = authorizedDirectory(value.destinationDirectory);
  let parent: Awaited<ReturnType<typeof ensureRealDir>>;
  try { parent = await ensureRealDir(path.dirname(destination)); }
  catch { throw fail('UNSAFE_TEMPLATE_PATH', '模板目标父目录不存在或不安全'); }
  if (destination === parent.absolute) throw fail('UNSAFE_TEMPLATE_PATH', '模板目标目录无效');
  const existing = await lstat(destination).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(error));
  if (existing) throw fail('TEMPLATE_DESTINATION_EXISTS', '模板目标目录已存在');
  await mkdir(destination, { mode: 0o700 });
  const targetStat = await lstat(destination, { bigint: true });
  if (targetStat.isSymbolicLink() || await realpath(destination) !== destination) { await rm(destination, { recursive: true, force: true }); throw fail('UNSAFE_TEMPLATE_PATH', '模板目标目录身份校验失败'); }
  const project = structuredClone(template.project) as Project;
  project.projectId = randomUUID(); project.name = typeof value.name === 'string' && value.name.trim() ? value.name.trim().slice(0, 160) : template.name;
  validateProject(project);
  try { await writeFile(path.join(destination, 'stonemark.project.json'), JSON.stringify(project, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { await rm(destination, { recursive: true, force: true }); throw fail('TEMPLATE_INITIALIZE_FAILED', `模板初始化失败：${(error as Error).message}`); }
  const identity = await directoryIdentity(destination, targetStat);
  return await bindDirectory(destination, identity, project.projectId);
}
async function relocateWorkspace(id:unknown,token:unknown):Promise<WorkspaceContext> {
  if(!safeId(id)) throw fail('INVALID_WORKSPACE_ID','工作区标识格式无效');
  return serialized(async()=>{
    const selection=await takeSelection(token), entries=await loadRegistry(), old=entries.find(e=>e.workspaceId===id);
    if(!old) throw fail('WORKSPACE_MISMATCH','工作区未登记');
    try {
      const source=await ensureRealDir(old.directory);
      if(await directoryIdentity(source.absolute,source.st)===old.identity) throw fail('RELOCATION_SOURCE_ACTIVE','原目录仍是已登记物理目录，拒绝重定位');
    } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e; }
    const target=await ensureRealDir(selection.directory);
    if(await directoryIdentity(target.absolute,target.st)!==selection.identity) throw fail('DIRECTORY_CHANGED','目标目录在重定位期间已变化');
    const targetManifest=await readProjectManifest(selection.directory);
    if(targetManifest.manifestVersion!==selection.manifestVersion) throw fail('MANIFEST_CONFLICT','目标项目清单在重定位期间已变化');
    if(entries.some(e=>e.workspaceId!==id&&(e.directory===selection.directory||e.identity===selection.identity))) throw fail('WORKSPACE_ALREADY_BOUND','目标目录已绑定其他工作区');
    const manifest=await readProjectManifest(selection.directory); if(manifest.project.projectId!==old.projectId) throw fail('PROJECT_MISMATCH','目标项目标识与原工作区不一致');
    const storagePath=path.join(selection.directory,'.stonemark'); const storageStat=await lstat(storagePath); if(!storageStat.isDirectory()||storageStat.isSymbolicLink()||await realpath(storagePath)!==storagePath) throw fail('UNSAFE_DIRECTORY','目标存储目录必须是真实目录');
    const dbPath=path.join(storagePath,'reviews.sqlite3'); const dbstat=await lstat(dbPath); if(!dbstat.isFile()||dbstat.isSymbolicLink()||await realpath(dbPath)!==dbPath) throw fail('UNSAFE_DATABASE','目标数据库必须是普通文件');
    for(const suffix of ['-journal','-wal','-shm']) {const file=dbPath+suffix; const st=await lstat(file).catch(e=>(e as NodeJS.ErrnoException).code==='ENOENT'?undefined:Promise.reject(e)); if(st&&(!st.isFile()||st.isSymbolicLink()||await realpath(file)!==file)) throw fail('UNSAFE_DATABASE','目标数据库日志必须是普通文件');}
    const {DatabaseSync}=await import('node:sqlite'); const check=new DatabaseSync(dbPath,{readOnly:true});
    try {const row=check.prepare('SELECT workspace_id FROM workspace_meta LIMIT 1').get() as {workspace_id?:string}|undefined; if(row?.workspace_id!==id) throw fail('WORKSPACE_MISMATCH','目标数据库不属于原工作区或数据库格式无效');} catch(e) {if((e as Error).message==='目标数据库不属于原工作区或数据库格式无效') throw e; throw fail('WORKSPACE_MISMATCH','目标数据库不属于原工作区或数据库格式无效');} finally {check.close();}
    const candidate={...old,directory:selection.directory,identity:selection.identity}; const openedValue=await openEntry(candidate);
    const updated=entries.map(e=>e.workspaceId===id?candidate:e);
    try {await saveRegistry(updated);} catch(e) {await openedValue.monitor?.close();openedValue.db.close(); throw e;}
    const previous=opened.get(String(id)); opened.delete(String(id)); const stale=await previous?.catch(()=>undefined); if(stale&&stale!==openedValue){await stale.monitor?.close();for(const p of stale.previews?.values()??[])await p.close();stale.db.close();} opened.set(String(id),Promise.resolve(openedValue));startMonitor(openedValue); return context(openedValue);
  });
}
async function ensureStorage(value:Opened){ const directory=value.kind==='demo'?path.join(dataRoot(),'demo',value.workspaceId):path.join(value.entry!.directory,'.stonemark'); const {st}=await ensureRealDir(directory); if(`${st.dev}:${st.ino}`!==value.directoryIdentity) throw fail('WORKSPACE_CHANGED','工作区存储目录已替换，拒绝访问'); }
export async function dispatch(input: unknown) {
  const req=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:undefined;
  const id=safeId(req?.workspaceId)?req.workspaceId:undefined;
  return id?inWorkspaceOrder(id,()=>dispatchRequest(input)):dispatchRequest(input);
}
async function dispatchRequest(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('INVALID_REQUEST', '请求必须是 JSON 对象');
  const req = input as Record<string, unknown>;
  const replayMethods=['replay_run_list','replay_run_get','replay_run_save'];
  const aiHostMethods=['ai_host_configuration_get','ai_host_configuration_save','ai_host_run_list','ai_host_run_get','ai_host_run_create','ai_host_run_update','ai_host_run_confirm_exit'];
  const transferMethods=['workspace_transfer_export','workspace_transfer_inspect','workspace_transfer_import','workspace_transfer_materialize','workspace_materialization_status','workspace_materialization_ack'];
  const publishedMethods=['published_review_list','published_review_get','published_batch_list','published_batch_get','published_evidence_get','published_flow_get'];
  const management=['project_inspect_directory','project_open_directory','project_initialize_directory','project_list_workspaces','project_list_archived','project_list_trash','project_archive_workspace','project_unarchive_workspace','project_delete_workspace','project_restore_workspace','project_purge_workspace','project_template_save','project_template_list','project_template_initialize','project_register_page','project_relocate_workspace','workspace_settings_get','workspace_settings_save','workspace_get_diagnostics','global_overview_get','/v1/global-overview',...replayMethods,...aiHostMethods,...transferMethods];
  const revisionMethods=['revision_list','revision_get','revision_changes','revision_refresh','revision_open_preview','revision_close_preview','revision_set_baseline'];
  const draftMethods=['review_draft_list','review_draft_get','review_draft_save','review_draft_delete'];
  const feedbackMethods=['review_issue_list','review_issue_get','review_issue_archive_passed','review_verification_get','feedback_batch_list','feedback_batch_get','feedback_batch_create','feedback_batch_resume','feedback_comment_add','feedback_revision_resolve','feedback_issue_decide','feedback_issue_return_unfinished','feedback_attempt_finish','review_claim_batch','review_submit_fix'];
  const feedbackControlMethods=feedbackMethods.filter(method=>!['review_claim_batch','review_submit_fix'].includes(method));
  const recordedFlowMethods=['recorded_flow_list','recorded_flow_get','recorded_flow_save'];
  const methods=['service_get_status','project_get_contract','project_get_context','project_get_index','evidence_save_object','evidence_get_object','batch_save','batch_claim','attempt_finish',...draftMethods,...feedbackMethods,...recordedFlowMethods,...replayMethods,...publishedMethods,...aiHostMethods,...revisionMethods,...management];
  if(typeof req.method!=='string'||!methods.includes(req.method)) throw fail('METHOD_NOT_FOUND','不支持的工作区服务方法');
  if(req.method==='service_get_status') return await serviceStatus();
  if(management.includes(req.method)) checkControlKey(req.controlKey);
  if(management.includes(req.method)&&!initialized) throw fail('SERVICE_STARTING','工作区服务正在初始化，请稍后重试');
  const fields:Record<string,string[]>={project_get_contract:['method'],project_get_context:['method','workspaceId'],evidence_save_object:['method','workspaceId','evidenceId','base64'],evidence_get_object:['method','workspaceId','evidenceId'],batch_save:['method','workspaceId','batch'],batch_claim:['method','workspaceId','batchId','requestId'],attempt_finish:['method','workspaceId','batchId','attemptId'],revision_list:['method','workspaceId','offset'],revision_get:['method','workspaceId','revisionId'],revision_changes:['method','workspaceId','revisionId','fromRevisionId','offset'],revision_refresh:['method','workspaceId'],revision_open_preview:['method','workspaceId','revisionId','scenarioId','pageId','pagePath'],revision_close_preview:['method','workspaceId','sessionId'],revision_set_baseline:['method','workspaceId','revisionId','entryPageId','scenarioId','controlKey'],project_inspect_directory:['method','directory','controlKey'],project_open_directory:['method','selectionToken','controlKey'],project_initialize_directory:['method','selectionToken','input','controlKey'],project_list_workspaces:['method','controlKey'],project_list_archived:['method','controlKey'],project_list_trash:['method','controlKey'],project_archive_workspace:['method','workspaceId','controlKey'],project_unarchive_workspace:['method','workspaceId','controlKey'],project_delete_workspace:['method','workspaceId','controlKey'],project_restore_workspace:['method','workspaceId','controlKey'],project_purge_workspace:['method','workspaceId','controlKey'],project_template_save:['method','input','controlKey'],project_template_list:['method','controlKey'],project_template_initialize:['method','input','controlKey'],project_get_index:['method','workspaceId'],project_register_page:['method','workspaceId','input','controlKey'],project_relocate_workspace:['method','workspaceId','selectionToken','controlKey']};
  if(req.method==='revision_set_baseline') checkControlKey(req.controlKey);
  Object.assign(fields,{review_draft_list:['method','workspaceId','offset'],review_draft_get:['method','workspaceId','reviewId'],review_draft_save:['method','workspaceId','draft','expectedVersion'],review_draft_delete:['method','workspaceId','reviewIds','controlKey']});
  Object.assign(fields,{review_issue_list:['method','workspaceId','status','offset','includeArchived','controlKey'],review_issue_get:['method','workspaceId','reviewId','controlKey'],review_issue_archive_passed:['method','workspaceId','reviewIds','controlKey'],review_verification_get:['method','workspaceId','reviewId','batchId','controlKey'],feedback_batch_list:['method','workspaceId','offset','includeArchived','controlKey'],feedback_batch_get:['method','workspaceId','batchId','controlKey'],feedback_batch_create:['method','workspaceId','input','controlKey'],feedback_batch_resume:['method','workspaceId','batchId','controlKey'],feedback_comment_add:['method','workspaceId','reviewId','text','controlKey'],feedback_revision_resolve:['method','workspaceId','reviewId','revisionId','reason','expectedBatchId','controlKey'],feedback_issue_decide:['method','workspaceId','reviewId','revisionId','decision','reason','expectedBatchId','controlKey'],feedback_issue_return_unfinished:['method','workspaceId','reviewId','reason','expectedBatchId','controlKey'],feedback_attempt_finish:['method','workspaceId','batchId','attemptId','controlKey'],review_claim_batch:['method','workspaceId','batchId','requestId'],review_submit_fix:['method','workspaceId','input']});
  Object.assign(fields,{recorded_flow_list:['method','workspaceId','offset'],recorded_flow_get:['method','workspaceId','flowId'],recorded_flow_save:['method','workspaceId','flow','expectedVersion','controlKey']});
  Object.assign(fields,{replay_run_list:['method','workspaceId','flowId','offset','controlKey'],replay_run_get:['method','workspaceId','runId','controlKey'],replay_run_save:['method','workspaceId','payload','expectedVersion','controlKey']});
  Object.assign(fields,{published_review_list:['method','workspaceId','batchId','status','offset'],published_review_get:['method','workspaceId','batchId','reviewId'],published_batch_list:['method','workspaceId','offset'],published_batch_get:['method','workspaceId','batchId'],published_evidence_get:['method','workspaceId','batchId','evidenceId'],published_flow_get:['method','workspaceId','batchId','flowId']});
  Object.assign(fields,{ai_host_configuration_get:['method','workspaceId','host','controlKey'],ai_host_configuration_save:['method','workspaceId','configuration','expectedVersion','controlKey'],ai_host_run_list:['method','workspaceId','offset','batchId','controlKey'],ai_host_run_get:['method','workspaceId','runId','controlKey'],ai_host_run_create:['method','workspaceId','input','controlKey'],ai_host_run_update:['method','workspaceId','input','controlKey'],ai_host_run_confirm_exit:['method','workspaceId','input','controlKey']});
  Object.assign(fields,{workspace_transfer_export:['method','workspaceId','input','controlKey'],workspace_transfer_inspect:['method','input','controlKey'],workspace_transfer_import:['method','input','controlKey'],workspace_transfer_materialize:['method','workspaceId','input','controlKey'],workspace_materialization_status:['method','workspaceId','operationId','controlKey'],workspace_materialization_ack:['method','workspaceId','input','controlKey']});
  Object.assign(fields,{workspace_settings_get:['method','workspaceId','controlKey'],workspace_settings_save:['method','workspaceId','input','controlKey'],workspace_get_diagnostics:['method','workspaceId','controlKey'],global_overview_get:['method','days','startDate','endDate','controlKey'],'/v1/global-overview':['method','days','startDate','endDate','controlKey']});
  if(Object.keys(req).some(key=>!fields[req.method as string]!.includes(key))) throw fail('INVALID_REQUEST','请求包含未支持的字段');
  const optional=new Set(['workspaceId','offset','fromRevisionId','scenarioId','pageId','pagePath','expectedBatchId','status','flowId','controlKey','batchId','previousRunId','days','startDate','endDate','includeArchived']);
  if((req.method==='review_draft_save'||req.method==='recorded_flow_save'||req.method==='replay_run_save')&&req.expectedVersion!==null&&(!Number.isSafeInteger(req.expectedVersion)||Number(req.expectedVersion)<1))throw fail('INVALID_REQUEST','版本号无效');
  for(const key of fields[req.method as string]!) if(!(key in req)&&!optional.has(key)) throw fail('INVALID_REQUEST',`请求缺少必填字段：${key}`);
  if(feedbackControlMethods.includes(req.method)||req.method==='review_draft_delete')checkControlKey(req.controlKey);
  if(req.method==='review_issue_list'&&req.status!==undefined&&req.status!==null&&!reviewStatusSchema.safeParse(req.status).success)throw fail('INVALID_REVIEW_STATUS','问题状态筛选无效');
  if((req.method==='review_issue_list'||req.method==='feedback_batch_list')&&req.includeArchived!==undefined&&typeof req.includeArchived!=='boolean')throw fail('INVALID_REQUEST','归档筛选参数无效');
  if(req.method==='review_issue_archive_passed'){try{req.reviewIds=archivePassedIssuesInputSchema.parse({reviewIds:req.reviewIds}).reviewIds;}catch(cause){throw fail('INVALID_FEEDBACK',(cause as Error).message);}}
  if(req.method==='feedback_batch_create'){try{req.input=createFeedbackBatchInputSchema.parse(req.input);}catch(e){throw fail('INVALID_FEEDBACK_BATCH',(e as Error).message);}}
  if(req.method==='feedback_comment_add'){const parsed=feedbackCommentSchema.safeParse(req.text);if(!parsed.success)throw fail('INVALID_FEEDBACK_COMMENT','评论内容无效');req.text=parsed.data;}
  if(req.method==='workspace_settings_save'){try{req.input=saveWorkspaceSettingsInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_WORKSPACE_SETTINGS',(cause as Error).message);}}
  if(req.method==='feedback_revision_resolve'||req.method==='feedback_issue_decide'){const reason=feedbackReasonSchema.safeParse(req.reason);if(!reason.success)throw fail('INVALID_FEEDBACK_REASON','操作原因无效');req.reason=reason.data;if(req.method==='feedback_revision_resolve'&&req.revisionId!==null&&!safeId(req.revisionId))throw fail('INVALID_REVISION_ID','修订标识无效');if(req.method==='feedback_issue_decide'&&!safeId(req.revisionId))throw fail('INVALID_REVISION_ID','修订标识无效');if(req.method==='feedback_issue_decide'&&!feedbackDecisionSchema.safeParse(req.decision).success)throw fail('INVALID_FEEDBACK_DECISION','复验决定无效');}
  if(req.method==='review_submit_fix'){try{const parsed=reviewSubmitSchema.parse(req.input);if(parsed.workspaceId!==req.workspaceId)throw new Error('提交工作区不匹配');req.input=parsed;}catch(e){throw fail('INVALID_REVIEW_SUBMIT',(e as Error).message);}}
  if (req.method === 'project_get_contract') return { contract };
  if(req.method==='project_inspect_directory') return await inspectDirectory(req.directory);
  if(req.method==='project_list_workspaces') return await listWorkspaces();
  if(req.method==='global_overview_get'||req.method==='/v1/global-overview') {
    let range: GlobalOverviewRangeInput | undefined;
    try {
      range = parseGlobalOverviewRangeInput({
        ...(req.days !== undefined ? { days: req.days } : {}),
        ...(req.startDate !== undefined ? { startDate: req.startDate } : {}),
        ...(req.endDate !== undefined ? { endDate: req.endDate } : {}),
      });
    } catch (cause) {
      throw fail('INVALID_GLOBAL_OVERVIEW_RANGE', (cause as Error).message);
    }
    return await collectGlobalOverview(range);
  }
  if(req.method==='project_list_archived') return await listArchived();
  if(req.method==='project_list_trash') return await listTrash();
  if(req.method==='project_archive_workspace') return await updateLifecycle(req.workspaceId, 'archive');
  if(req.method==='project_unarchive_workspace') return await updateLifecycle(req.workspaceId, 'unarchive');
  if(req.method==='project_delete_workspace') return await updateLifecycle(req.workspaceId, 'delete');
  if(req.method==='project_restore_workspace') return await updateLifecycle(req.workspaceId, 'restore');
  if(req.method==='project_purge_workspace') { await updateLifecycle(req.workspaceId, 'purge'); return null; }
  if(req.method==='project_template_save') return await saveTemplate(req.input);
  if(req.method==='project_template_list') return await loadTemplates();
  if(req.method==='project_template_initialize') return await initializeTemplate(req.input);
  if(req.method==='project_open_directory') return await openSelected(req.selectionToken);
  if(req.method==='project_initialize_directory') return await initializeSelected(req.selectionToken,req.input);
  if(req.method==='project_relocate_workspace') return await relocateWorkspace(req.workspaceId,req.selectionToken);
  if(req.method==='workspace_settings_get') {
    const value = await getWorkspace(req.workspaceId);
    return value.db.getWorkspaceSettings();
  }
  if(req.method==='workspace_settings_save') {
    const value = await getWorkspace(req.workspaceId);
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区不能保存工作区设置');
    return value.db.saveWorkspaceSettings(req.input);
  }
  if(req.method==='workspace_get_diagnostics') {
    const value = await getWorkspace(req.workspaceId);
    return await collectWorkspaceDiagnostics(value);
  }
  if(req.method==='workspace_transfer_export') {
    if(!safeId(req.workspaceId))throw fail('INVALID_WORKSPACE_ID','工作区标识格式无效');
    let input;try{input=exportWorkspacePackageInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_TRANSFER_REQUEST',(cause as Error).message);}
    const value=await getWorkspace(req.workspaceId);
    if(value.kind!=='workspace'||!value.entry)throw fail('WORKSPACE_MISMATCH','演示工作区不支持归档');
    const target=normalizeSystemRootPath(input.destinationPath);
    const parent=await ensureRealDir(path.dirname(target));
    if(parent.absolute!==path.dirname(target))throw fail('UNSAFE_TRANSFER_PATH','归档目录身份校验失败');
    const requestDirectory=path.join(value.entry.directory,'.stonemark','transfer-requests');
    await ensureRealDir(path.join(value.entry.directory,'.stonemark'));
    await mkdir(requestDirectory,{mode:0o700}).catch(cause=>{if((cause as NodeJS.ErrnoException).code!=='EEXIST')throw cause;});
    const requestRoot=await ensureRealDir(requestDirectory);
    const requestPath=path.join(requestDirectory,`${createHash('sha256').update(input.requestId).digest('hex')}.json`);
    await ensureRealDir(requestDirectory);
    const requestStat=await lstat(requestPath).catch(cause=>{if((cause as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw cause;});
    if(requestStat&&(!requestStat.isFile()||requestStat.isSymbolicLink()||await realpath(requestPath)!==requestPath))throw fail('UNSAFE_TRANSFER_PATH','归档幂等记录不是安全的普通文件');
    const prior=await readFile(requestPath,'utf8').then(text=>JSON.parse(text) as {kind:string;destinationPath:string;result:unknown},cause=>{if((cause as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw cause;});
    const checkedRequestRoot=await ensureRealDir(requestDirectory);
    if(checkedRequestRoot.st.dev!==requestRoot.st.dev||checkedRequestRoot.st.ino!==requestRoot.st.ino)throw fail('UNSAFE_TRANSFER_PATH','归档幂等目录身份已变化');
    if(prior){
      if(prior.kind!==input.kind||prior.destinationPath!==target)throw fail('TRANSFER_REQUEST_CONFLICT','归档请求标识已用于其他导出');
      const verified=await verifyTransferArchive(target);
      if(verified.manifest.requestId!==input.requestId||verified.manifest.workspaceId!==value.workspaceId||verified.manifest.kind!==input.kind)throw fail('TRANSFER_REQUEST_CONFLICT','已完成归档的请求身份不匹配');
      const currentHash=verified.digest;
      const saved=prior.result as {sha256?:string;sizeBytes?:number};
      if(currentHash.sha256!==saved.sha256||currentHash.sizeBytes!==saved.sizeBytes)throw fail('TRANSFER_REQUEST_CONFLICT','已完成归档与幂等记录不一致');
      return prior.result;
    }
    const staging=path.join(value.entry.directory,'.stonemark','transfer-staging');
    const stagingRoot=await ensureRealDir(staging,true);
    const existingArchive=await lstat(target).then(()=>true,cause=>{if((cause as NodeJS.ErrnoException).code==='ENOENT')return false;throw cause;});
    if(existingArchive){
      const verified=await verifyTransferArchive(target);
      if(verified.manifest.requestId!==input.requestId||verified.manifest.kind!==input.kind||verified.manifest.workspaceId!==value.workspaceId)throw fail('TRANSFER_DESTINATION_EXISTS','归档目标已存在');
      return {archivePath:target,...verified.digest,manifest:verified.manifest};
    }
    const snapshot=path.join(staging,`${randomUUID()}.sqlite3`);
    const objectPaths=new Map<string,string>();
    try {
      value.db.createConsistentSnapshot(snapshot);
      let snapshotData;
      try {
        snapshotData=readSnapshotTransferData(snapshot,input.kind);
      } catch (cause) {
        throw fail(input.kind==='review'?'TRANSFER_REVIEW_INVALID':'INVALID_TRANSFER_ARCHIVE',(cause as Error).message);
      }
      const objectRows=snapshotData.tables.objects as Array<{sha256:string;size_bytes:number}>;
      for(const hash of snapshotData.referencedHashes){
        const row=objectRows.find(object=>object.sha256===hash);
        if(!row)throw fail('INVALID_TRANSFER_ARCHIVE','固定快照引用对象缺失');
        const staged=path.join(staging,`${randomUUID()}.object`);
        await value.objects.copyVerified({sha256:row.sha256,sizeBytes:row.size_bytes},staged);
        objectPaths.set(row.sha256,staged);
      }
      const manifest=await createWorkspaceArchive(snapshot,target,input.kind,objectPaths,input.requestId,snapshotData);
      const digest=await archiveHash(target);
      const result={archivePath:target,...digest,manifest};
      await writeFile(requestPath,JSON.stringify({kind:input.kind,destinationPath:target,result}),{flag:'wx',mode:0o600});
      return result;
    } finally {
      const currentStaging=await ensureRealDir(staging);
      if(currentStaging.st.dev!==stagingRoot.st.dev||currentStaging.st.ino!==stagingRoot.st.ino)throw fail('UNSAFE_TRANSFER_PATH','归档暂存目录身份已变化');
      await rm(snapshot,{force:true});
      for(const objectPath of objectPaths.values())await rm(objectPath,{force:true});
    }
  }
  if(req.method==='workspace_transfer_inspect') {
    let input;try{input=inspectWorkspacePackageInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_TRANSFER_REQUEST',(cause as Error).message);}
    const archivePath=normalizeSystemRootPath(input.archivePath);
    const verified=await verifyTransferArchive(archivePath);
    const {manifest,info,digest,manifestSha256}=verified;
    const previewToken=randomUUID();
    const identity=`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    for (const [token, preview] of transferPreviews) if (preview.expires < Date.now()) transferPreviews.delete(token);
    if (transferPreviews.size >= 128) transferPreviews.delete(transferPreviews.keys().next().value!);
    transferPreviews.set(previewToken,{archivePath,identity,manifestSha256,archiveSha256:digest.sha256,manifest,expires:Date.now()+10*60_000});
    const existingWorkspaceId=!!(await loadRegistry()).find(entry=>entry.workspaceId===manifest.workspaceId);
    const diagnostics=input.workspaceId&&manifest.workspaceId!==input.workspaceId?['归档来源工作区与目标工作区不同，独立导入仍可继续']:[];
    let merge = { allowed: false, conflicts: ['检查合并前需要指定目标工作区'] };
    if (input.workspaceId) {
      try {
        merge = await inWorkspaceOrder(input.workspaceId, async () => {
          const target = await getWorkspace(input.workspaceId!);
          if (target.kind !== 'workspace' || !target.entry) {
            return { allowed: false, conflicts: ['演示工作区不支持归档合并'] };
          }
          const stagingDirectory = path.join(target.entry.directory, '.stonemark', 'transfer-staging');
          const stagingRoot = await ensureRealDir(stagingDirectory, true);
          const snapshotPath = path.join(stagingDirectory, `${randomUUID()}.inspect.sqlite3`);
          try {
            target.db.createConsistentSnapshot(snapshotPath);
            const targetSnapshot = readSnapshotTransferData(snapshotPath, 'backup');
            const incomingTables = remapWorkspaceTransferTables(verified.validated.tables, manifest.workspaceId, target.workspaceId);
            const plan = planWorkspaceTransferMerge(targetSnapshot.tables, incomingTables, target.workspaceId);
            return { allowed: plan.conflicts.length === 0, conflicts: plan.conflicts };
          } finally {
            const currentStaging = await ensureRealDir(stagingDirectory);
            if (currentStaging.st.dev !== stagingRoot.st.dev || currentStaging.st.ino !== stagingRoot.st.ino) {
              throw fail('UNSAFE_TRANSFER_PATH', '合并检查暂存目录身份已变化');
            }
            await rm(snapshotPath, { force: true });
          }
        });
      } catch (cause) {
        diagnostics.push(`无法评估目标工作区合并：${(cause as Error).message}`);
        merge = { allowed: false, conflicts: ['目标工作区当前不能安全执行合并'] };
      }
    }
    return {previewToken,manifest,counts:manifest.counts,totalBytes:digest.sizeBytes,diagnostics,merge,restore:{existingWorkspaceId,requiresConfirmRebind:existingWorkspaceId}};
  }
  if(req.method==='workspace_transfer_import') {
    let input;
    try { input = importWorkspacePackageInputSchema.parse(req.input); }
    catch (cause) { throw fail('INVALID_TRANSFER_REQUEST', (cause as Error).message); }
    if (input.mode === 'merge') return await mergeWorkspacePackage(input);
    if (!input.destinationDirectory) throw fail('INVALID_TRANSFER_REQUEST', '导入目标目录不能为空');
    const requestedMode: 'independent' | 'restore' = input.mode === 'restore' ? 'restore' : 'independent';
    const destination = authorizedDirectory(input.destinationDirectory);
    const canonicalInput = JSON.stringify({
      mode: requestedMode,
      destinationDirectory: destination,
      confirmRebind: input.confirmRebind === true,
      workspaceId: input.workspaceId ?? null,
    });

    const importAction = () => serialized(async () => {
      const targetState = await verifyEmptyOrMissingTransferDestination(destination, true);
      const existingMarker = targetState.exists ? await readTransferImportMarker(destination) : undefined;
      let journal = await readTransferImportJournal(input.requestId);
      if (journal && (journal.mode !== requestedMode || journal.canonicalInput !== canonicalInput)) {
        throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求标识已用于其他目标或模式');
      }
      let preview = transferPreviews.get(input.previewToken);
      if (preview && preview.expires < Date.now()) {
        transferPreviews.delete(input.previewToken);
        preview = undefined;
      }

      if (existingMarker) {
        if (!journal || existingMarker.requestId !== input.requestId || existingMarker.mode !== requestedMode || existingMarker.canonicalInput !== canonicalInput || existingMarker.workspaceId !== journal.workspaceId || existingMarker.archivePath !== journal.archivePath || existingMarker.archiveSha256 !== journal.archiveSha256 || existingMarker.manifestSha256 !== journal.manifestSha256) {
          throw fail('TRANSFER_REQUEST_CONFLICT', '导入目标已由其他请求占用');
        }
        if (preview) {
          if (preview.archiveSha256 !== journal.archiveSha256 || preview.manifestSha256 !== journal.manifestSha256 || preview.archivePath !== journal.archivePath) {
            throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求与已完成归档不一致');
          }
        }
        const counts = transferCountsSchema.parse(journal.counts);
        const completedInput = { ...input, mode: requestedMode };
        const result = await registerImportedWorkspace(destination, existingMarker.workspaceId, completedInput, counts);
        await writeTransferImportJournal({ ...journal, complete: true }, false);
        return result;
      }

      if (targetState.exists && (await readdir(destination)).length !== 0) throw fail('TRANSFER_DESTINATION_NOT_EMPTY', '导入目标目录必须为空');

      if (!preview && !journal) throw fail('INVALID_TRANSFER_PREVIEW', '导入预览不存在或已过期，请重新检查归档');
      const archivePath = journal?.archivePath ?? preview!.archivePath;
      const verified = await verifyTransferArchive(archivePath, true);
      try {
        const currentIdentity = `${verified.info.dev}:${verified.info.ino}:${verified.info.size}:${verified.info.mtimeMs}:${verified.info.ctimeMs}`;
        if (requestedMode === 'restore' && verified.manifest.kind !== 'backup') throw fail('TRANSFER_REVIEW_RESTORE_NOT_SUPPORTED', '评审包不能恢复原工作区标识，请使用独立导入');
        if (journal && (verified.manifestSha256 !== journal.manifestSha256 || verified.digest.sha256 !== journal.archiveSha256 || (journal.mode === 'restore' && verified.manifest.workspaceId !== journal.workspaceId))) {
          throw fail('TRANSFER_REQUEST_CONFLICT', '导入归档与已登记请求不一致');
        }
        if (preview && (verified.manifestSha256 !== preview.manifestSha256 || verified.digest.sha256 !== preview.archiveSha256 || currentIdentity !== preview.identity || verified.manifest.workspaceId !== preview.manifest.workspaceId || verified.manifest.kind !== preview.manifest.kind || archivePath !== preview.archivePath)) {
          throw fail('TRANSFER_PREVIEW_CHANGED', '归档在预览后被替换或修改，请重新检查');
        }

        const entries = await loadRegistry();
        const sameId = entries.find(entry => entry.workspaceId === verified.manifest.workspaceId);
        let newWorkspaceId: string;
        if (requestedMode === 'restore') {
          if (input.workspaceId !== undefined && input.workspaceId !== verified.manifest.workspaceId) throw fail('WORKSPACE_MISMATCH', '恢复目标工作区标识必须与归档来源一致');
          if (sameId && input.confirmRebind !== true) throw fail('TRANSFER_REBIND_CONFIRMATION_REQUIRED', '该工作区标识已登记，需明确确认重新绑定');
          if (sameId) await assertWorkspaceCanBeRebound(sameId);
          newWorkspaceId = verified.manifest.workspaceId;
        } else {
          if (input.workspaceId !== undefined) throw fail('INVALID_TRANSFER_REQUEST', '独立导入不能指定已有工作区标识');
          newWorkspaceId = journal?.workspaceId ?? `ws-${randomUUID()}`;
          if (entries.some(entry => entry.workspaceId === newWorkspaceId)) throw fail('WORKSPACE_ID_CONFLICT', '无法分配新的工作区标识，请重试');
        }
        if (journal && journal.workspaceId !== newWorkspaceId) throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求预留的工作区标识与归档不匹配');

        if (entries.some(entry => entry.directory === destination && entry.workspaceId !== newWorkspaceId)) {
          throw fail('TRANSFER_DESTINATION_REGISTERED', '导入目标目录已登记为其他工作区');
        }
        const freshTargetState = await verifyEmptyOrMissingTransferDestination(destination);
        if (freshTargetState.exists !== targetState.exists || (freshTargetState.exists && freshTargetState.identity !== targetState.identity)) {
          throw fail('TRANSFER_DESTINATION_CHANGED', '导入目标目录在检查期间发生变化');
        }
        const counts = transferCountsSchema.parse(verified.validated.counts);
        const candidateJournal: TransferImportJournal = {
          format: 'stonemark-transfer-import-request',
          version: 1,
          requestId: input.requestId,
          mode: requestedMode,
          canonicalInput,
          archivePath,
          archiveSha256: verified.digest.sha256,
          manifestSha256: verified.manifestSha256,
          workspaceId: newWorkspaceId,
          counts,
          complete: false,
        };
        journal = journal ?? await reserveTransferImportJournal(candidateJournal);
        if (journal.workspaceId !== newWorkspaceId) throw fail('TRANSFER_REQUEST_CONFLICT', '导入请求已预留其他工作区标识');
        const stage = path.join(freshTargetState.parent.absolute, `.stonemark-import-${randomUUID()}`);
        await mkdir(stage, { recursive: false, mode: 0o700 });
        const stageStat = await lstat(stage, { bigint: true });
        if (!stageStat.isDirectory() || stageStat.isSymbolicLink() || await realpath(stage) !== stage) throw fail('UNSAFE_TRANSFER_PATH', '导入暂存目录身份校验失败');
        const marker: TransferImportMarker = {
          format: 'stonemark-import-origin',
          version: 1,
          requestId: input.requestId,
          mode: requestedMode,
          canonicalInput,
          archivePath,
          archiveSha256: verified.digest.sha256,
          manifestSha256: verified.manifestSha256,
          workspaceId: newWorkspaceId,
          counts,
        };
        try {
          await buildImportedWorkspace(stage, newWorkspaceId, verified.validated.tables, verified.validated, verified.entries, marker);
          const latestTargetState = await verifyEmptyOrMissingTransferDestination(destination);
          if (latestTargetState.exists !== targetState.exists || (latestTargetState.exists && latestTargetState.identity !== targetState.identity)) {
            throw fail('TRANSFER_DESTINATION_CHANGED', '导入目标目录在提交前发生变化');
          }
          if (latestTargetState.exists) {
            const finalStat = await lstat(destination, { bigint: true });
            if (await directoryIdentity(destination, finalStat) !== latestTargetState.identity || (await readdir(destination)).length !== 0) {
              throw fail('TRANSFER_DESTINATION_CHANGED', '空导入目标在提交前已被替换或写入');
            }
            await rmdir(destination);
          }
          await rename(stage, destination);
          const completedInput = { ...input, mode: requestedMode };
          const result = await registerImportedWorkspace(destination, newWorkspaceId, completedInput, counts);
          await writeTransferImportJournal({ ...journal, complete: true }, false);
          return result;
        } catch (cause) {
          const code = (cause as { code?: string }).code;
          if (code === 'TRANSFER_DESTINATION_CHANGED' || code === 'TRANSFER_DESTINATION_NOT_EMPTY' || code === 'EEXIST' || code === 'ENOTEMPTY') throw cause;
          throw cause;
        } finally {
          const stageAfter = await lstat(stage, { bigint: true }).catch(cause => (cause as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(cause));
          if (stageAfter) await removeOwnedTransferDirectory(stage, freshTargetState.parent.absolute, stageStat);
        }
      } finally {
        await verified.release?.();
      }
    });
    if (requestedMode === 'restore') {
      const preview = transferPreviews.get(input.previewToken);
      const journal = await readTransferImportJournal(input.requestId);
      const sourceWorkspaceId = preview?.manifest.workspaceId ?? journal?.workspaceId;
      if (!sourceWorkspaceId) throw fail('INVALID_TRANSFER_PREVIEW', '恢复请求缺少有效预览或持久请求记录');
      return inWorkspaceOrder(sourceWorkspaceId, importAction);
    }
    return importAction();
  }
  if (req.method === 'workspace_materialization_status') {
    if (!safeId(req.workspaceId) || !safeId(req.operationId)) throw fail('INVALID_REQUEST', '物化任务标识无效');
    const value = await getWorkspace(req.workspaceId);
    if (value.kind !== 'workspace') throw fail('WORKSPACE_MISMATCH', '演示工作区没有修订物化任务');
    let records: MaterializationRecord[];
    try {
      records = await readMaterializationRecords(endpoint);
    } catch (cause) {
      const code = (cause as { code?: string }).code ?? 'MATERIALIZATION_INDEX_INVALID';
      if (!materializationDiagnostics.some(item => item.code === code && item.stage === 'materialization-index')) {
        materializationDiagnostics.push({
          code,
          stage: 'materialization-index',
          path: materializationIndexPath(endpoint),
          message: '修订物化索引损坏或不可用，保留原文件并拒绝读取',
        });
      }
      throw cause;
    }
    const record = records.find(item => item.operationId === req.operationId);
    if (!record) {
      return materializationStatusSchema.parse({
        operationId: req.operationId,
        state: 'notFound',
        workspaceId: null,
        revisionId: null,
        targetDirectory: null,
        targetIdentity: null,
        parentDirectory: null,
        parentIdentity: null,
        completionMarkerPath: null,
        message: null,
      });
    }
    if (record.workspaceId !== value.workspaceId) throw fail('MATERIALIZATION_NOT_FOUND', '物化任务不存在');
    return materializationStatusSchema.parse({
      operationId: record.operationId,
      state: record.state === 'ready' ? 'writing' : record.state,
      workspaceId: record.workspaceId,
      revisionId: record.revisionId,
      targetDirectory: record.targetDirectory,
      targetIdentity: record.targetIdentity,
      parentDirectory: record.parentDirectory,
      parentIdentity: record.parentIdentity,
      completionMarkerPath: record.trackCompletion ? record.completionMarkerPath : null,
      message: record.message,
    });
  }
  if (req.method === 'workspace_materialization_ack') {
    if (!safeId(req.workspaceId)) throw fail('INVALID_WORKSPACE_ID', '工作区标识无效');
    let ack: MaterializationAckInput;
    try {
      ack = materializationAckInputSchema.parse(req.input);
    } catch {
      throw fail('INVALID_REQUEST', '物化清理确认信息无效');
    }
    const value = await getWorkspace(req.workspaceId);
    if (value.kind !== 'workspace') throw fail('WORKSPACE_MISMATCH', '演示工作区没有修订物化任务');
    await mutateMaterializationRecords(endpoint, async records => {
      const record = records.find(item => item.operationId === ack.operationId);
      if (!record || record.workspaceId !== value.workspaceId) throw fail('MATERIALIZATION_NOT_FOUND', '物化任务不存在');
      const matches = record.state === 'complete'
        && record.targetDirectory === ack.targetDirectory
        && record.targetIdentity === ack.targetIdentity
        && record.parentDirectory === ack.parentDirectory
        && record.parentIdentity === ack.parentIdentity
        && record.completionMarkerPath === ack.completionMarkerPath;
      if (!matches) throw fail('MATERIALIZATION_ACK_MISMATCH', '物化清理确认与服务记录不匹配');
      if (!await verifyMaterializationDirectory(record.parentDirectory, record.parentIdentity)) {
        throw fail('MATERIALIZATION_ACK_MISMATCH', '物化目标父目录身份已变化');
      }
      const targetExists = await lstat(record.targetDirectory).then(() => true, cause => {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw cause;
      });
      if (targetExists && !await verifyMaterializationDirectory(record.targetDirectory, record.targetIdentity, record.parentDirectory, record.parentIdentity)) {
        throw fail('MATERIALIZATION_ACK_MISMATCH', '物化目标身份已变化');
      }
      const markerStat = await lstat(record.completionMarkerPath).catch(cause => {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw cause;
      });
      if (markerStat) {
        const marker = await readCompletionMarker(record.completionMarkerPath);
        if (!marker || !isDeepStrictEqual(marker, completionMarker(record))) {
          throw fail('MATERIALIZATION_ACK_MISMATCH', '物化完成标记与服务记录不匹配');
        }
      }
      return { records: records.filter(item => item.operationId !== ack.operationId), result: undefined };
    });
    return null;
  }
  if(req.method==='workspace_transfer_materialize') {
    if(!safeId(req.workspaceId))throw fail('INVALID_WORKSPACE_ID','工作区标识格式无效');
    let input;try{input=materializeRevisionForExportInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_TRANSFER_REQUEST',(cause as Error).message);}
    const value=await getWorkspace(req.workspaceId);
    if(value.kind!=='workspace'||!value.entry)throw fail('WORKSPACE_MISMATCH','演示工作区不能物化修订');
    const revision=value.db.getRevision(input.revisionId);
    if(!revision)throw fail('REVISION_UNAVAILABLE','指定修订不存在');
    const entry=revision.project.modules.flatMap(module=>module.pages.map(page=>({module,page}))).find(item=>item.page.id===input.entryPageId);
    if(!entry)throw fail('INVALID_TRANSFER_SELECTION','入口页面不属于指定修订');
    const entryPath=projectPagePath(entry.module.directory,entry.page.path);
    if(!revision.files.some(file=>file.path===entryPath))throw fail('INVALID_TRANSFER_SELECTION','入口页面 HTML 不属于指定修订文件');
    const scenario=input.scenarioId===null?undefined:(revision.project.scenarios??[]).find(item=>item.id===input.scenarioId);
    if(input.scenarioId!==null&&!scenario)throw fail('INVALID_TRANSFER_SELECTION','场景不属于指定修订');
    if(scenario){
      const fixture=revision.files.find(file=>file.path===scenario.fixturePath);
      if(!fixture)throw fail('INVALID_TRANSFER_SELECTION','场景固定数据不属于指定修订文件');
      try {
        const parsed=JSON.parse((await value.objects.read(fixture)).toString('utf8').replace(/^\uFEFF/,''));
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error();
      } catch { throw fail('INVALID_TRANSFER_SELECTION','场景固定数据不是有效 JSON object'); }
    }
    const target = normalizeSystemRootPath(input.destinationDirectory);
    const parent = await ensureRealDir(path.dirname(target));
    if (parent.absolute !== path.dirname(target)) throw fail('UNSAFE_TRANSFER_PATH', '物化目标父目录身份校验失败');
    const targetExists = await lstat(target).then(() => true, cause => {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw cause;
    });
    if (targetExists) throw fail('TRANSFER_DESTINATION_EXISTS', '物化目标目录必须不存在');
    const parentIdentity = identityString(parent.st);
    const operationId = input.operationId ?? randomUUID();
    const trackCompletion = input.operationId !== undefined;
    const stage = path.join(parent.absolute, `.stonemark-materialize-${randomUUID()}`);
    await mkdir(stage, { recursive: false, mode: 0o700 });
    const stageStat = await lstat(stage, { bigint: true });
    if (!stageStat.isDirectory() || stageStat.isSymbolicLink() || await realpath(stage) !== stage) {
      throw fail('UNSAFE_TRANSFER_PATH', '修订物化暂存目录身份校验失败');
    }
    let record: MaterializationRecord = {
      operationId,
      targetDirectory: target,
      targetIdentity: identityString(stageStat),
      parentDirectory: parent.absolute,
      parentIdentity,
      completionMarkerPath: materializationMarkerPath(target),
      stageDirectory: stage,
      stageIdentity: identityString(stageStat),
      workspaceId: value.workspaceId,
      revisionId: revision.revisionId,
      serviceInstanceId: instanceId,
      servicePid: process.pid,
      endpoint,
      trackCompletion,
      state: 'writing',
      message: null,
      completedAt: null,
    };
    const files: Array<{ path: string; sha256: string; sizeBytes: number }> = [];
    let reserved = false;
    try {
      await reserveMaterializationRecord(record);
      reserved = true;
      await writeStageMarker(record);
      for (const file of revision.files) {
        const relativePath = normalizeTransferPath(file.path);
        const destination = path.resolve(stage, ...relativePath.split('/'));
        if (!destination.startsWith(`${stage}${path.sep}`)) throw fail('UNSAFE_TRANSFER_PATH', '修订文件路径越出物化目录');
        await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
        await value.objects.copyVerified({ sha256: file.sha256, sizeBytes: file.sizeBytes }, destination);
        files.push({ path: relativePath, sha256: file.sha256, sizeBytes: file.sizeBytes });
      }
      const manifestPath = path.join(stage, 'stonemark.project.json');
      const materializedProject = validateProject(JSON.parse(await readFile(manifestPath, 'utf8')));
      if (JSON.stringify(materializedProject) !== JSON.stringify(revision.project)) throw fail('INVALID_TRANSFER_SELECTION', '冻结项目清单与修订元数据不一致');
      record = { ...record, state: 'ready' };
      await writeStageMarker(record);
      await upsertMaterializationRecord(record);
      const finalized = await finalizeReadyMaterialization(record);
      if (!finalized) throw fail('UNSAFE_TRANSFER_PATH', '物化目标或父目录身份已变化');
      record = finalized;
      await upsertMaterializationRecord(record);
      if (!trackCompletion) await removeMaterializationRecord(endpoint, operationId);
      return {
        revision,
        selection: { revisionId: input.revisionId, entryPageId: input.entryPageId, scenarioId: input.scenarioId },
        project: revision.project,
        files,
        directory: target,
        operationId,
        completionMarkerPath: trackCompletion ? record.completionMarkerPath : null,
        targetIdentity: record.targetIdentity,
        parentDirectory: record.parentDirectory,
        parentIdentity: record.parentIdentity,
      };
    } catch (cause) {
      if (await verifyMaterializationDirectory(stage, record.stageIdentity, record.parentDirectory, record.parentIdentity)) {
        await rm(stage, { recursive: true, force: false }).catch(() => undefined);
      }
      await unlink(`${stage}.marker`).catch(() => undefined);
      if (reserved && record.state !== 'complete') {
        record = { ...record, state: 'failed', message: (cause as Error).message.slice(0, 1000), completedAt: new Date().toISOString() };
        await upsertMaterializationRecord(record).catch(() => undefined);
      }
      throw fail('TRANSFER_MATERIALIZE_FAILED', `修订物化失败：${(cause as Error).message}`);
    }
  }
  if(revisionMethods.includes(String(req.method))) {
    if(!safeId(req.workspaceId)) throw fail('INVALID_WORKSPACE_ID','工作区标识格式无效');
    const ws=await getWorkspace(req.workspaceId);
    if(req.method==='revision_refresh'){ws.monitor?.requestRefresh();return null;}
    if(req.method==='revision_close_preview'){const p=ws.previews?.get(String(req.sessionId));if(!p||p.workspaceId!==ws.workspaceId)throw fail('PREVIEW_NOT_FOUND','预览会话不存在');await p.close();ws.previews!.delete(String(req.sessionId));return null;}
    if(req.method==='revision_set_baseline'){if(!safeId(req.revisionId)||!safeId(req.entryPageId)||(req.scenarioId!==null&&req.scenarioId!==undefined&&!safeId(req.scenarioId)))throw fail('INVALID_BASELINE','基线参数格式无效');checkControlKey(req.controlKey);return ws.db.setBaseline({workspaceId:ws.workspaceId,revisionId:String(req.revisionId),entryPageId:String(req.entryPageId),scenarioId:typeof req.scenarioId==='string'?req.scenarioId:null});}
    if(req.method==='revision_open_preview'){
      const rev=ws.db.getRevision(String(req.revisionId));if(!rev)throw fail('REVISION_UNAVAILABLE','目标修订不存在');
      if(req.pageId!==undefined&&req.pageId!==null&&!safeId(req.pageId))throw fail('INVALID_PAGE','入口页面标识格式无效');
      if(req.pagePath!==undefined&&(!pathSchema.safeParse(req.pagePath).success||!String(req.pagePath).toLowerCase().endsWith('.html')&&!String(req.pagePath).toLowerCase().endsWith('.htm')))throw fail('INVALID_PAGE','固定HTML页面路径无效');
      if(req.pagePath!==undefined&&!rev.files.some(file=>file.path===req.pagePath))throw fail('INVALID_PAGE','固定修订中不存在该HTML页面');
      if(req.pagePath!==undefined&&req.pageId!==undefined&&req.pageId!==null)throw fail('INVALID_PAGE','页面标识和路径不能同时指定');
      const storedSettings=ws.db.getWorkspaceSettings().settings;
      const allowedOrigins=normalizeAllowedOrigins(storedSettings.network.allowedOrigins);
      let pageId:string;
      let chosenScenario:string|null;
      let previewDiagnostics:string[]=[];
      try{
        const explicit: {entryPageId?:string|null;scenarioId?:string|null}={};
        if(req.pageId!==undefined) explicit.entryPageId=req.pageId as string|null;
        if(req.scenarioId!==undefined) explicit.scenarioId=req.scenarioId as string|null;
        const resolved=resolveWorkspacePreviewDefaults(rev.project,storedSettings,explicit);
        pageId=resolved.entryPageId;
        chosenScenario=resolved.scenarioId;
        previewDiagnostics=resolved.diagnostics;
      }catch(cause){
        const message=(cause as Error).message;
        throw fail(message.includes('场景')?'INVALID_SCENARIO':'INVALID_PAGE',message);
      }
      const scenario=chosenScenario?(rev.project.scenarios??[]).find(s=>s.id===chosenScenario):undefined;
      if(req.pagePath===undefined&&!rev.project.modules.some(m=>m.pages.some(p=>p.id===pageId)))throw fail('INVALID_PAGE','入口页面不属于目标修订');
      if(scenario){
        const fixture=rev.files.find(file=>file.path===scenario.fixturePath);
        if(!fixture)throw fail('INVALID_SCENARIO',`演示场景 ${scenario.id} 的 fixture 未包含在目标修订：${scenario.fixturePath}`);
        try { const parsed=JSON.parse((await ws.objects.read(fixture)).toString('utf8').replace(/^\uFEFF/,'')); if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)) throw new Error(); }
        catch { throw fail('INVALID_SCENARIO',`演示场景 ${scenario.id} 的 fixture 不是有效 JSON object：${scenario.fixturePath}`); }
      }
      const session=await createPreviewSession({revision:rev.revisionId,project:rev.project,files:rev.files,readObject:async(file)=>ws.objects.read(file),allowedOrigins});
      const sessionId=randomUUID();ws.previews??=new Map();ws.previews.set(sessionId,{workspaceId:ws.workspaceId,close:session.close});
      const url=typeof req.pagePath==='string'?session.urlForPath(req.pagePath,chosenScenario):session.urlFor(pageId,chosenScenario);
      if(process.env.STONEMARK_D06_VERIFY_BROWSER==='1'){
        void session.waitForRequest(15000).then(hit=>{if(!hit)return;const ua=hit.userAgent;const browser=/Electron/i.test(ua)?'electron':/Firefox|Safari|Chrome|Chromium|Edg/i.test(ua)?'system':'other';process.stderr.write(`D06_PREVIEW_ENTRY ${JSON.stringify({workspaceId:ws.workspaceId,revisionId:rev.revisionId,scenarioId:chosenScenario,pageId,browser})}\n`);});
      }
      const pathPage=typeof req.pagePath==='string'?rev.project.modules.flatMap(module=>module.pages.map(page=>({module,page}))).find(item=>projectPagePath(item.module.directory,item.page.path)===req.pagePath)?.page.id:undefined;
      return {sessionId,origin:session.origin,url,revisionId:rev.revisionId,entryPageId:pathPage??pageId,scenarioId:chosenScenario,allowedOrigins,diagnostics:previewDiagnostics} satisfies RevisionPreview;
    }
    if(req.method==='revision_list'){const offset=Number.isSafeInteger(req.offset)?Number(req.offset):0;const page=ws.db.listRevisions(offset,50);return {latestRevisionId:ws.db.getState().stableRevisionId,baseline:ws.db.getBaseline(),...page,status:ws.monitor?.status()??ws.scanStatus??{state:'pending'}} satisfies RevisionHistory;}
    if(req.method==='revision_get'){const rev=ws.db.getRevision(String(req.revisionId));if(!rev)throw fail('REVISION_UNAVAILABLE','目标修订不存在');const {files:_files,...info}=rev;return info satisfies RevisionInfo;}
    if(req.method==='revision_changes') {if(typeof req.revisionId!=='string'||(req.fromRevisionId!==undefined&&req.fromRevisionId!==null&&typeof req.fromRevisionId!=='string')||(req.offset!==undefined&&(!Number.isSafeInteger(req.offset)||Number(req.offset)<0)))throw fail('INVALID_REQUEST','修订变更分页参数无效');return ws.db.getRevisionChanges(req.revisionId,req.fromRevisionId===undefined?undefined:typeof req.fromRevisionId==='string'?req.fromRevisionId:null,Number.isSafeInteger(req.offset)?Number(req.offset):0,200);}
  }
  if(req.method==='project_get_index') { if(!safeId(req.workspaceId)) throw fail('INVALID_WORKSPACE_ID','工作区标识格式无效'); const ws=await getWorkspace(req.workspaceId); if(ws.kind!=='workspace') throw fail('WORKSPACE_MISMATCH','演示工作区没有项目目录索引'); const live=await readProjectManifest(ws.entry!.directory);if(live.project.projectId!==ws.entry!.projectId)throw fail('WORKSPACE_CHANGED','项目标识与登记信息不一致');return await getProjectIndex(ws.entry!.directory); }
  if(req.method==='project_register_page') { if(!safeId(req.workspaceId)) throw fail('INVALID_WORKSPACE_ID','工作区标识格式无效'); return await serialized(async()=>{const ws=await getWorkspace(req.workspaceId); if(ws.kind!=='workspace') throw fail('WORKSPACE_MISMATCH','演示工作区不能登记页面'); const entry=ws.entry!; return await registerProjectPageInManifest(entry.directory,req.input,async()=>{const {absolute,st}=await ensureRealDir(entry.directory); if(absolute!==entry.directory||await directoryIdentity(absolute,st)!==entry.identity) throw fail('DIRECTORY_CHANGED','清单发布前工作区目录已变化');});}); }
  if (req.method !== 'project_get_context' && !safeId(req.workspaceId)) throw fail('INVALID_WORKSPACE_ID','写入和批次请求必须提供合法工作区标识');
  for(const key of ['evidenceId','batchId','requestId','attemptId']) if(key in req&&!safeId(req[key])) throw fail('INVALID_REQUEST',`${key} 格式无效`);
  if(req.method==='evidence_save_object'||req.method==='evidence_get_object') if(!safeId(req.evidenceId)) throw fail('INVALID_REQUEST','证据标识格式无效');
  if(req.method==='batch_save') { try { const batch=reviewBatchSchema.parse(req.batch); if(batch.workspaceId!==req.workspaceId) throw new Error('批次工作区不匹配'); req.batch=batch; } catch(e) { throw fail('INVALID_BATCH',(e as Error).message||'批次格式无效'); } }
  if(req.method==='evidence_save_object') { const text=req.base64; if(typeof text!=='string'||text.length>Math.ceil(8*1024*1024/3)*4||text.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw fail('INVALID_OBJECT','证据对象 Base64 格式无效或超过 8 MiB'); const raw=Buffer.from(text,'base64'); if(raw.byteLength>8*1024*1024||raw.toString('base64')!==text) throw fail('INVALID_OBJECT','证据对象 Base64 格式无效或超过 8 MiB'); }
  const value = await getWorkspace(req.workspaceId);
  if(aiHostMethods.includes(String(req.method))){
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区不支持 AI 宿主运行');
    if(req.method==='ai_host_configuration_get'){
      if(typeof req.host!=='string'||!['codex','claude-code','dsh','antigravity'].includes(req.host))throw fail('INVALID_AI_HOST_CONFIG','宿主标识无效');
      return value.db.getAIHostConfiguration(req.host as 'codex'|'claude-code'|'dsh'|'antigravity');
    }
    if(req.method==='ai_host_configuration_save'){
      let config;try{config=aiHostConfigurationPayloadSchema.parse(req.configuration);}catch(cause){throw fail('INVALID_AI_HOST_CONFIG',(cause as Error).message);}
      if(req.expectedVersion!==null&&(!Number.isSafeInteger(req.expectedVersion)||Number(req.expectedVersion)<1))throw fail('INVALID_AI_HOST_CONFIG','配置版本号无效');
      return value.db.saveAIHostConfiguration(config,req.expectedVersion as number|null);
    }
    if(req.method==='ai_host_run_list'){
      if(req.offset!==undefined&&(!Number.isSafeInteger(req.offset)||Number(req.offset)<0))throw fail('INVALID_AI_HOST_RUN','分页参数无效');
      if(req.batchId!==undefined&&!safeId(req.batchId))throw fail('INVALID_AI_HOST_RUN','批次标识无效');
      return value.db.listAIHostRuns(Number.isSafeInteger(req.offset)?Number(req.offset):0,typeof req.batchId==='string'?req.batchId:undefined);
    }
    if(req.method==='ai_host_run_get'){
      if(!safeId(req.runId))throw fail('INVALID_AI_HOST_RUN','运行标识无效');
      const run=value.db.getAIHostRun(String(req.runId));if(!run)throw fail('AI_HOST_RUN_NOT_FOUND','宿主运行记录不存在');return run;
    }
    if(req.method==='ai_host_run_create'){
      let input;try{input=aiHostRunCreateInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_AI_HOST_RUN',(cause as Error).message);}
      if(!value.entry)throw fail('WORKSPACE_MISMATCH','演示工作区不能启动 AI 宿主');
      const source=await ensureRealDir(value.entry.directory);
      if(source.absolute!==value.entry.directory||await directoryIdentity(source.absolute,source.st)!==value.entry.identity)throw fail('WORKSPACE_CHANGED','授权工作区目录已变化');
      return value.db.createAIHostRun({...input,sourceDirectory:source.absolute});
    }
    if(req.method==='ai_host_run_update'){
      let input;try{input=aiHostRunUpdateInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_AI_HOST_RUN',(cause as Error).message);}
      return value.db.updateAIHostRun(input);
    }
    let input;try{input=aiHostRunConfirmExitInputSchema.parse(req.input);}catch(cause){throw fail('INVALID_AI_HOST_RUN',(cause as Error).message);}
    return value.db.confirmAIHostRunExit(input);
  }
  if(publishedMethods.includes(String(req.method))){
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区没有已发布的评审数据');
    if(req.method==='published_review_list'){
      const query=publishedReviewListOptionsSchema.safeParse({batchId:req.batchId,status:req.status,offset:req.offset});
      if(!query.success)throw fail('INVALID_PUBLISHED_QUERY','已发布问题查询条件无效');
      return value.db.listPublishedReviews(query.data);
    }
    if(req.method==='published_batch_list'){
      if(req.offset!==undefined&&(!Number.isSafeInteger(req.offset)||Number(req.offset)<0))throw fail('INVALID_PUBLISHED_QUERY','分页参数无效');
      return value.db.listFeedbackBatches(Number.isSafeInteger(req.offset)?Number(req.offset):0);
    }
    if(req.method==='published_batch_get'){
      if(!safeId(req.batchId))throw fail('INVALID_REQUEST','批次标识无效');
      const batch=value.db.getFeedbackBatch(String(req.batchId));
      if(!batch)throw fail('PUBLISHED_BATCH_NOT_FOUND','已发布批次不存在');
      return batch;
    }
    if(req.method==='published_review_get'){
      if(!safeId(req.batchId)||!safeId(req.reviewId))throw fail('INVALID_REQUEST','批次或问题标识无效');
      const item=value.db.getPublishedReview(String(req.batchId),String(req.reviewId));
      if(!item)throw fail('PUBLISHED_REVIEW_NOT_FOUND','批次中不存在该已发布问题');
      return item;
    }
    if(req.method==='published_flow_get'){
      if(!safeId(req.batchId)||!safeId(req.flowId))throw fail('INVALID_REQUEST','批次或流程标识无效');
      const flow=value.db.getPublishedFlow(String(req.batchId),String(req.flowId));
      if(!flow)throw fail('PUBLISHED_FLOW_NOT_FOUND','该批次没有关联的已发布流程');
      return flow;
    }
    if(!safeId(req.batchId)||!safeId(req.evidenceId))throw fail('INVALID_REQUEST','批次或证据标识无效');
    const reference=value.db.getPublishedEvidenceReference(String(req.batchId),String(req.evidenceId));
    if(!reference)throw fail('PUBLISHED_EVIDENCE_NOT_FOUND','该批次没有此已发布证据');
    const bytes=await value.objects.read(reference);
    return {...reference,base64:bytes.toString('base64')};
  }
  if(replayMethods.includes(String(req.method))){
    checkControlKey(req.controlKey);
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区不支持回放记录');
    if(req.method==='replay_run_list'){
      if(req.offset!==undefined&&(!Number.isSafeInteger(req.offset)||Number(req.offset)<0))throw fail('INVALID_REPLAY_RUN','分页参数无效');
      if(req.flowId!==undefined&&req.flowId!==null&&!safeId(req.flowId))throw fail('INVALID_REPLAY_RUN','流程标识无效');
      return value.db.listReplayRuns(req.flowId===undefined?null:req.flowId===null?null:String(req.flowId),Number.isSafeInteger(req.offset)?Number(req.offset):0);
    }
    if(req.method==='replay_run_get'){
      if(!safeId(req.runId))throw fail('INVALID_REPLAY_RUN','回放标识无效');
      const run=value.db.getReplayRun(String(req.runId));if(!run)throw fail('REPLAY_RUN_NOT_FOUND','回放记录不存在');return run;
    }
    let payload;try{payload=replayRunPayloadSchema.parse(req.payload);}catch(cause){throw fail('INVALID_REPLAY_RUN',(cause as Error).message);}
    if(payload.workspaceId!==value.workspaceId)throw fail('WORKSPACE_MISMATCH','回放记录属于其他工作区');
    return value.db.saveReplayRun(payload,req.expectedVersion as number|null);
  }
  if(recordedFlowMethods.includes(String(req.method))){
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区不能读取或保存录制流程');
    if(req.method==='recorded_flow_list'){if(req.offset!==undefined&&(!Number.isSafeInteger(req.offset)||Number(req.offset)<0))throw fail('INVALID_RECORDED_FLOW','分页参数无效');return value.db.listRecordedFlows(Number.isSafeInteger(req.offset)?Number(req.offset):0);}
    if(req.method==='recorded_flow_get'){if(!safeId(req.flowId))throw fail('INVALID_RECORDED_FLOW','流程标识格式无效');const flow=value.db.getRecordedFlow(String(req.flowId));if(!flow)throw fail('RECORDED_FLOW_NOT_FOUND','录制流程不存在');return flow;}
    if(req.method==='recorded_flow_save'){
      checkControlKey(req.controlKey);
      let flow;try{flow=recordedFlowPayloadSchema.parse(req.flow);}catch(cause){throw fail('INVALID_RECORDED_FLOW',(cause as Error).message);}
      if(flow.workspaceId!==value.workspaceId)throw fail('WORKSPACE_MISMATCH','流程属于其他工作区');
      if(req.expectedVersion!==null&&(!Number.isSafeInteger(req.expectedVersion)||Number(req.expectedVersion)<1))throw fail('INVALID_RECORDED_FLOW','流程版本号无效');
      return value.db.saveRecordedFlow(flow,req.expectedVersion as number|null);
    }
  }
  if(draftMethods.includes(String(req.method))){
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区不能保存问题草稿');
    if(req.method==='review_draft_list'){const offset=Number.isSafeInteger(req.offset)?Number(req.offset):0;return value.db.listReviewDrafts(offset);}
    if(req.method==='review_draft_get'){if(!safeId(req.reviewId))throw fail('INVALID_REVIEW_DRAFT','问题标识格式无效');const draft=value.db.getReviewDraft(String(req.reviewId));if(!draft)throw fail('REVIEW_DRAFT_NOT_FOUND','问题草稿不存在');return draft;}
    if(req.method==='review_draft_save'){return value.db.saveReviewDraft(req.draft as import('../contracts/review-drafts.js').ReviewDraftPayload,req.expectedVersion as number|null);}
    if(req.method==='review_draft_delete'){
      checkControlKey(req.controlKey);
      let parsed:ReturnType<typeof deleteReviewDraftsInputSchema.parse>;
      try{parsed=deleteReviewDraftsInputSchema.parse({reviewIds:req.reviewIds});}catch(cause){throw fail('INVALID_REVIEW_DRAFT',(cause as Error).message);}
      return value.db.deleteReviewDrafts(parsed.reviewIds);
    }
  }
  if(feedbackMethods.includes(String(req.method))){
    if(value.kind!=='workspace')throw fail('WORKSPACE_MISMATCH','演示工作区不能读取或修改评审状态');
    for(const key of ['reviewId','batchId','attemptId','requestId'])if(key in req&&!safeId(req[key]))throw fail('INVALID_REQUEST',`${key} 格式无效`);
    const db=value.db as WorkspaceDatabase & Record<string,(...args:any[])=>any>;
    switch(req.method){
      case 'review_issue_list': return db.listReviewIssues((req.status??null) as ReviewStatus|null,Number.isSafeInteger(req.offset)&&Number(req.offset)>=0?Number(req.offset):0,req.includeArchived===true);
      case 'review_issue_get': {const issue=db.getReviewIssue(String(req.reviewId));if(!issue)throw fail('REVIEW_ISSUE_NOT_FOUND','问题不存在');return issue;}
      case 'review_issue_archive_passed': return db.archivePassedIssues(req.reviewIds as string[]);
      case 'review_verification_get': {if(!safeId(req.reviewId)||(req.batchId!==undefined&&!safeId(req.batchId)))throw fail('INVALID_REQUEST','问题或批次标识无效');const item=db.getReviewVerification(String(req.reviewId),typeof req.batchId==='string'?req.batchId:undefined);if(!item)throw fail('REVIEW_VERIFICATION_NOT_FOUND','复验问题或发布批次不存在');return item;}
      case 'feedback_batch_list': return db.listFeedbackBatches(Number.isSafeInteger(req.offset)&&Number(req.offset)>=0?Number(req.offset):0,req.includeArchived===true);
      case 'feedback_batch_get': {const batch=db.getFeedbackBatch(String(req.batchId));if(!batch)throw fail('FEEDBACK_BATCH_NOT_FOUND','反馈批次不存在');return batch;}
      case 'feedback_batch_create': return db.createFeedbackBatch(req.input as ReturnType<typeof createFeedbackBatchInputSchema.parse>);
      case 'feedback_batch_resume': return db.resumeFeedbackBatch(String(req.batchId));
      case 'feedback_comment_add': return db.addFeedbackComment(String(req.reviewId),String(req.text));
      case 'feedback_revision_resolve': {if(req.expectedBatchId!==undefined&&req.expectedBatchId!==null&&!safeId(req.expectedBatchId))throw fail('INVALID_REQUEST','批次标识无效');return db.resolveFeedbackRevision(String(req.reviewId),req.revisionId as string|null,String(req.reason),req.expectedBatchId as string|null|undefined);}
      case 'feedback_issue_decide': {if(req.expectedBatchId!==undefined&&req.expectedBatchId!==null&&!safeId(req.expectedBatchId))throw fail('INVALID_REQUEST','批次标识无效');return db.decideFeedbackIssue(String(req.reviewId),String(req.revisionId),req.decision as 'pass'|'return',String(req.reason),req.expectedBatchId as string|null|undefined);}
      case 'feedback_issue_return_unfinished': {if(req.expectedBatchId!==undefined&&req.expectedBatchId!==null&&!safeId(req.expectedBatchId))throw fail('INVALID_REQUEST','批次标识无效');return db.returnUnfinishedFeedbackIssue(String(req.reviewId),String(req.reason),req.expectedBatchId as string|null|undefined);}
      case 'feedback_attempt_finish': return db.finishAttempt(String(req.batchId),String(req.attemptId));
      case 'review_claim_batch': return db.claimBatch(String(req.batchId),String(req.requestId));
      case 'review_submit_fix': return db.submitFeedbackFix(req.input as ReturnType<typeof reviewSubmitSchema.parse>);
    }
  }
  if (req.method === 'project_get_context') { if(value.kind==='workspace'){try{const live=await readProjectManifest(value.entry!.directory);if(live.project.projectId!==value.entry!.projectId)throw fail('WORKSPACE_CHANGED','项目标识与登记信息不一致');value.project=live.project;}catch(e){if((e as {code?:string}).code==='WORKSPACE_CHANGED')throw e;const latest=value.db.listRevisions(0,1).revisions[0];if(latest)value.project=value.db.getRevision(latest.revisionId)?.project as Project;}} return context(value); }
  if (req.method === 'evidence_save_object') {
    const bytes = Buffer.from(req.base64 as string, 'base64');
    const existing = value.db.findObjectByEvidence(req.evidenceId as string); if (existing) { const hash=createHash('sha256').update(bytes).digest('hex'); if(existing.sha256!==hash||existing.sizeBytes!==bytes.byteLength) throw fail('EVIDENCE_REBOUND','证据标识已关联不同对象'); return existing; }
    const descriptor = await value.objects.write(bytes); value.db.referenceObject(String(req.evidenceId), descriptor); return descriptor;
  }
  if (req.method === 'evidence_get_object') { const ref = value.db.findObjectByEvidence(req.evidenceId as string); if (!ref) throw fail('EVIDENCE_NOT_FOUND', '证据对象不存在'); return { base64: (await value.objects.read(ref)).toString('base64') }; }
  if (req.method === 'batch_save') { value.db.saveBatch(req.batch as ReturnType<typeof reviewBatchSchema.parse>); return null; }
  if (req.method === 'batch_claim') return value.db.claimBatch(req.batchId as string, req.requestId as string);
  if (req.method === 'attempt_finish') { value.db.finishAttempt(req.batchId as string, req.attemptId as string); return null; }
  throw fail('METHOD_NOT_FOUND','不支持的工作区服务方法');
}
function workspaceArgs(args: string[]) { const dirs: string[] = []; for (let i=0;i<args.length;i++) { if (args[i] === '--workspace' && args[i+1]) dirs.push(args[++i]!); else throw fail('INVALID_ARGUMENT', '启动参数仅支持 --workspace <目录>'); } return dirs; }
async function serve() {
  const helper = process.platform === 'win32' ? helperPath() : '';
  const transport = await startWorkspaceTransport(endpoint, helper, dispatch);
  try {
    await ensureControlKey();
    await cleanupMaterializationStages(endpoint);
    const entries = await authorizeDirectories(workspaceArgs(process.argv.slice(2)));
    const activeEntries = entries.filter(entry => entry.lifecycle === 'active');
    for (const entry of activeEntries) { try { const value=await getOpened(entry.workspaceId,()=>openEntry(entry));startMonitor(value); } catch (e) { process.stderr.write(`工作区 ${entry.workspaceId} 暂不可用：${(e as Error).message}\n`); } }
    initialized=true;
    for(const entry of activeEntries) process.stderr.write(`已授权工作区 ${entry.workspaceId}：${entry.directory}\n`);
    process.stderr.write(`工作区服务启动，实例 ${instanceId}，已授权 ${opened.size} 个工作区\n`);
    const stop = () => { void transport.close(); };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    await transport.closed;
  } finally { initialized=false; await transport.close(); await closeDatabases(); }
}
function isDirectEntry(): boolean {
  if (!process.argv[1]) return false;
  let resolved: string;
  try { resolved = realpathSync(process.argv[1]); }
  catch { resolved = path.resolve(process.argv[1]); }
  return import.meta.url === pathToFileURL(resolved).href;
}
if (isDirectEntry()) void serve().catch(e=>{process.stderr.write(`工作区服务启动失败：${(e as Error).message}\n`);process.exitCode=1;});
