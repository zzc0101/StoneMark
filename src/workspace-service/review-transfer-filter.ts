import { reviewDraftPayloadSchema, type ReviewDraftPayload } from '../contracts/review-drafts.js';
import { recordedFlowPayloadSchema } from '../contracts/recorded-flows.js';
import { replayRunPayloadSchema } from '../contracts/replay-runs.js';

type Tables = Record<string, unknown[]>;
type Row = Record<string, unknown>;
type DraftReference = { draft: ReviewDraftPayload; rank: string; order: number; current: boolean };

const emptyTables = ['ai_host_configurations', 'ai_host_runs'] as const;

export function filterReviewTransferTables(input: Tables): { tables: Tables; referencedHashes: Set<string>; diagnostics: string[] } {
  const tables = structuredClone(input);
  const diagnostics: string[] = [];
  const evidenceRows = requiredRows(tables, 'evidence_objects');
  const objectRows = requiredRows(tables, 'objects');
  const evidenceById = new Map<string, Row>();
  for (const row of evidenceRows) evidenceById.set(text(row.evidence_id, 'evidence ID'), row);
  const objectByHash = new Map<string, Row>();
  for (const row of objectRows) objectByHash.set(text(row.sha256, '对象 SHA-256'), row);

  const draftRefs = collectDrafts(tables);
  const currentAliases = new Map<string, DraftReference[]>();
  const historicalAliases = new Map<string, DraftReference[]>();
  const neededEvidence = new Set<string>();
  const directEvidence = new Set<string>();
  for (const reference of draftRefs) {
    const evidence = reference.draft.evidence;
    const logicalId = evidence.evidenceId;
    const finalId = evidence.screenshot ?? logicalId;
    neededEvidence.add(finalId);
    directEvidence.add(finalId);
    neededEvidence.add(logicalId);
    const history = historicalAliases.get(logicalId) ?? [];
    history.push(reference);
    historicalAliases.set(logicalId, history);
    if (reference.current) {
      const current = currentAliases.get(logicalId) ?? [];
      current.push(reference);
      currentAliases.set(logicalId, current);
    }
    for (const attachment of reference.draft.attachments) { neededEvidence.add(attachment.evidenceId); directEvidence.add(attachment.evidenceId); }
  }

  const flowReferences = flowEvidenceIds(tables);
  for (const id of flowReferences.ids) neededEvidence.add(id);
  for (const id of flowReferences.directIds) directEvidence.add(id);
  const aliasHash = new Map<string, string>();
  for (const [logicalId, candidates] of historicalAliases) {
    const selected = selectLatestAlias(logicalId, currentAliases.get(logicalId) ?? candidates, evidenceById, objectByHash);
    const finalId = selected.draft.evidence.screenshot ?? logicalId;
    const finalRow = evidenceById.get(finalId);
    if (!finalRow) throw new Error(`评审截图 ${finalId} 缺少证据对象映射`);
    const hash = text(finalRow.sha256, '证据 SHA-256');
    if (!objectByHash.has(hash)) throw new Error(`评审截图 ${finalId} 引用的对象 ${hash} 缺失`);
    if (directEvidence.has(logicalId)) {
      const direct = evidenceById.get(logicalId);
      if (!direct) throw new Error(`逻辑证据 ${logicalId} 同时被直接引用，但缺少独立证据映射`);
      const directHash = text(direct.sha256, '直接证据 SHA-256');
      if (directHash !== hash) throw new Error(`证据 ${logicalId} 同时作为独立附件、最终图或回放截图及逻辑别名引用，无法安全合并`);
    }
    aliasHash.set(logicalId, hash);
  }

  const filteredEvidence: Row[] = [];
  for (const evidenceId of neededEvidence) {
    const alias = aliasHash.get(evidenceId);
    const source = evidenceById.get(evidenceId);
    if (alias) {
      filteredEvidence.push({ evidence_id: evidenceId, sha256: alias });
      continue;
    }
    if (!source) throw new Error(`评审、流程或回放引用的证据 ${evidenceId} 缺失`);
    const hash = text(source.sha256, '证据 SHA-256');
    if (!objectByHash.has(hash)) throw new Error(`证据 ${evidenceId} 引用的对象 ${hash} 缺失`);
    filteredEvidence.push({ evidence_id: evidenceId, sha256: hash });
  }
  tables.evidence_objects = filteredEvidence;

  const referencedHashes = new Set<string>();
  for (const row of requiredRows(tables, 'revision_files')) referencedHashes.add(text(row.sha256, '修订文件 SHA-256'));
  for (const row of filteredEvidence) referencedHashes.add(text(row.sha256, '证据 SHA-256'));
  for (const hash of referencedHashes) if (!objectByHash.has(hash)) throw new Error(`冻结修订或证据引用的对象 ${hash} 缺失`);
  tables.objects = [...referencedHashes].map(hash => objectByHash.get(hash)!);

  for (const table of emptyTables) tables[table] = [];
  return { tables, referencedHashes, diagnostics };
}

function collectDrafts(tables: Tables): DraftReference[] {
  const output: DraftReference[] = [];
  let order = 0;
  for (const value of requiredRows(tables, 'review_drafts')) {
    const draft = parseDraft(value.payload, '保存草稿');
    output.push({ draft, rank: text(value.updated_at, '草稿更新时间'), order: order++, current: true });
  }
  for (const value of requiredRows(tables, 'feedback_batches')) {
    const payload = object(parseJson(value.payload, '反馈批次'));
    const items = array(payload.items, '反馈批次项目');
    for (const item of items) output.push({ draft: parseDraft(object(item).draft, '批次冻结草稿'), rank: draftRank(object(item).draft), order: order++, current: false });
  }
  for (const value of requiredRows(tables, 'review_issues')) {
    const payload = object(parseJson(value.payload, '评审问题'));
    output.push({ draft: parseDraft(payload.draft, '评审问题草稿'), rank: draftRank(payload.draft), order: order++, current: false });
  }
  for (const value of requiredRows(tables, 'feedback_submissions')) {
    const result = parseJson(value.result_json, '提交结果');
    for (const item of array(result, '提交结果项目')) output.push({ draft: parseDraft(object(item).draft, '提交结果草稿'), rank: draftRank(object(item).draft), order: order++, current: false });
  }
  return output;
}

function flowEvidenceIds(tables: Tables): { ids: Set<string>; directIds: Set<string> } {
  const ids = new Set<string>();
  const directIds = new Set<string>();
  for (const row of requiredRows(tables, 'recorded_flows')) {
    const flow = recordedFlowPayloadSchema.parse(parseJson(row.payload, '已录流程'));
    for (const step of flow.steps) for (const id of step.evidenceIds ?? []) ids.add(id);
  }
  for (const row of requiredRows(tables, 'published_flows')) {
    const flow = parseFlow(row.payload, '已发布流程');
    for (const step of flow.steps) for (const id of step.evidenceIds ?? []) ids.add(id);
  }
  for (const row of requiredRows(tables, 'replay_runs')) {
    const run = replayRunPayloadSchema.parse(parseJson(row.payload, '回放记录'));
    for (const step of run.flow.steps) for (const id of step.evidenceIds ?? []) ids.add(id);
    for (const result of run.results) if (result.evidenceId) {
      ids.add(result.evidenceId);
      directIds.add(result.evidenceId);
    }
  }
  return { ids, directIds };
}

function parseDraft(value: unknown, label: string): ReviewDraftPayload {
  const parsed = typeof value === 'string' ? parseJson(value, label) : value;
  const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...payload } = object(parsed);
  return reviewDraftPayloadSchema.parse(payload);
}
function parseFlow(value: unknown, label: string) {
  const parsed = object(parseJson(value, label));
  const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...payload } = parsed;
  return recordedFlowPayloadSchema.parse(payload);
}
function selectLatestAlias(logicalId: string, candidates: DraftReference[], evidenceById: Map<string, Row>, objectByHash: Map<string, Row>): DraftReference {
  const sorted = [...candidates].sort(compareDraftRef);
  const latest = sorted.at(-1)!;
  const tied = sorted.filter(candidate => candidate.rank === latest.rank);
  const hashes = new Set(tied.map(candidate => {
    const finalId = candidate.draft.evidence.screenshot ?? logicalId;
    const row = evidenceById.get(finalId);
    if (!row) throw new Error(`并列逻辑证据 ${logicalId} 的最终截图 ${finalId} 缺失`);
    const hash = text(row.sha256, '最终截图 SHA-256');
    if (!objectByHash.has(hash)) throw new Error(`最终截图对象 ${hash} 缺失`);
    return hash;
  }));
  if (hashes.size > 1) throw new Error(`逻辑证据 ${logicalId} 存在时间相同但最终截图不同的历史记录`);
  return latest;
}
function draftRank(value: unknown): string {
  const draft = object(value);
  return typeof draft.updatedAt === 'string' ? draft.updatedAt : typeof draft.createdAt === 'string' ? draft.createdAt : '';
}
function compareDraftRef(a: DraftReference, b: DraftReference): number { return a.rank.localeCompare(b.rank) || a.order - b.order; }
function requiredRows(tables: Tables, name: string): Row[] { return array(tables[name], `表 ${name}`).map(object); }
function array(value: unknown, label: string): unknown[] { if (!Array.isArray(value)) throw new Error(`${label}必须是数组`); return value; }
function object(value: unknown): Row { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('记录必须是对象'); return value as Row; }
function text(value: unknown, label: string): string { if (typeof value !== 'string' || !value) throw new Error(`${label}无效`); return value; }
function parseJson(value: unknown, label: string): unknown { if (typeof value !== 'string') throw new Error(`${label}必须是JSON文本`); try { return JSON.parse(value); } catch { throw new Error(`${label}不是有效JSON`); } }
