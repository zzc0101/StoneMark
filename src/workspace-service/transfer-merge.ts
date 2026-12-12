import type { TransferCounts } from '../contracts/workspace-transfer.js';
import { reviewDraftPayloadSchema, type ReviewDraftPayload } from '../contracts/review-drafts.js';
import { validateTransferTables } from './transfer-validator.js';

type Tables = Record<string, unknown[]>;
type Row = Record<string, unknown>;
type MergePlan = { mergedTables: Tables; insertions: Tables; conflicts: string[]; counts: TransferCounts };

const tableNames = [
  'workspace_meta', 'batches', 'attempts', 'objects', 'evidence_objects', 'revisions', 'revision_files',
  'demo_baseline', 'review_drafts', 'feedback_batches', 'review_issues', 'feedback_events',
  'feedback_submissions', 'recorded_flows', 'replay_runs', 'published_flows', 'published_review_targets',
  'ai_host_configurations', 'ai_host_runs', 'workspace_settings',
] as const;

const primaryKeys: Record<string, string[]> = {
  batches: ['batch_id'], attempts: ['attempt_id'], objects: ['sha256'], evidence_objects: ['evidence_id'],
  revisions: ['revision_id'], revision_files: ['revision_id', 'path'], review_drafts: ['review_id'],
  feedback_batches: ['batch_id'], review_issues: ['review_id'], feedback_submissions: ['request_id'],
  recorded_flows: ['flow_id'], replay_runs: ['run_id'], published_flows: ['batch_id', 'flow_id'],
  published_review_targets: ['batch_id', 'review_id'],
};

const mergeTableNames = [
  'batches', 'attempts', 'objects', 'evidence_objects', 'revisions', 'revision_files', 'review_drafts',
  'feedback_batches', 'review_issues', 'feedback_submissions', 'recorded_flows', 'replay_runs',
  'published_flows', 'published_review_targets',
] as const;

export function planWorkspaceTransferMerge(targetInput: Tables, incomingInput: Tables, workspaceId: string): MergePlan {
  const target = structuredClone(targetInput);
  const incoming = structuredClone(incomingInput);
  validateTransferTables(target, workspaceId);
  validateTransferTables(incoming, workspaceId);

  const targetProjectId = projectId(target);
  const incomingProjectId = projectId(incoming);
  const conflicts: string[] = [];
  const insertions: Tables = Object.fromEntries(tableNames.map(name => [name, []]));
  const mergedTables: Tables = structuredClone(target);
  const counts: TransferCounts = { revisions: 0, drafts: 0, batches: 0, events: 0, flows: 0, replayRuns: 0, objects: 0 };

  if (targetProjectId !== incomingProjectId) {
    conflicts.push(`归档项目 ${incomingProjectId} 与目标项目 ${targetProjectId} 不一致`);
    return { mergedTables, insertions, conflicts, counts };
  }

  const targetDrafts = draftById(target);
  const incomingDrafts = draftById(incoming);
  const aliases = logicalAliases(incoming, incomingDrafts);
  const targetEvidence = rowMap(target.evidence_objects, 'evidence_id');

  appendObjects(incoming, mergedTables, insertions, conflicts, counts);
  appendRevisions(target, incoming, mergedTables, insertions, conflicts, counts);
  appendRevisionFiles(incoming, mergedTables, insertions, conflicts);

  for (const name of mergeTableNames) {
    if (name === 'objects' || name === 'revisions' || name === 'revision_files') continue;
    const sourceRows = rows(incoming, name);
    const destinationRows = rows(mergedTables, name);
    const keyColumns = primaryKeys[name];
    if (!keyColumns) continue;
    const destination = new Map(destinationRows.map(row => [keyFor(row, keyColumns), row]));
    for (const row of sourceRows) {
      const key = keyFor(row, keyColumns);
      const existing = destination.get(key);
      if (existing) {
        if (name === 'evidence_objects' && isCompatibleLogicalAlias(row, existing, aliases, targetDrafts, targetEvidence, incomingDrafts)) continue;
        if (canonicalRow(existing) !== canonicalRow(row)) conflicts.push(`表 ${name} 的 ${key} 与目标记录内容不同`);
        continue;
      }
      if (name === 'evidence_objects' && aliases.has(String(row.evidence_id))) {
        const alias = aliases.get(String(row.evidence_id))!;
        const finalRow = findById(incoming.evidence_objects, 'evidence_id', alias.finalId);
        if (!finalRow || finalRow.sha256 !== row.sha256) {
          conflicts.push(`逻辑证据 ${String(row.evidence_id)} 不能证明其映射指向最终截图`);
          continue;
        }
      }
      const uniqueConflict = uniqueKeyConflict(name, row, destinationRows);
      if (uniqueConflict) {
        conflicts.push(uniqueConflict);
        continue;
      }
      destinationRows.push(row);
      insertions[name]!.push(structuredClone(row));
      destination.set(key, row);
      incrementCount(counts, name);
    }
  }

  mergeFeedbackEvents(incoming, mergedTables, insertions, counts);
  ensureSingleActiveAttempt(mergedTables, conflicts);
  if (conflicts.length === 0) {
    try {
      validateTransferTables(mergedTables, workspaceId);
    } catch (cause) {
      conflicts.push(`合并后引用或状态校验失败：${(cause as Error).message}`);
    }
  }
  if (conflicts.length > 0) {
    for (const name of tableNames) insertions[name] = [];
    counts.revisions = 0;
    counts.drafts = 0;
    counts.batches = 0;
    counts.events = 0;
    counts.flows = 0;
    counts.replayRuns = 0;
    counts.objects = 0;
  }
  return { mergedTables, insertions, conflicts: [...new Set(conflicts)], counts };
}

function appendObjects(incoming: Tables, merged: Tables, insertions: Tables, conflicts: string[], counts: TransferCounts): void {
  const destination = rowMap(rows(merged, 'objects'), 'sha256');
  for (const row of rows(incoming, 'objects')) {
    const existing = destination.get(String(row.sha256));
    if (existing) {
      if (existing.size_bytes !== row.size_bytes) conflicts.push(`对象 ${String(row.sha256)} 的长度与目标不一致`);
      continue;
    }
    rows(merged, 'objects').push(row);
    rows(insertions, 'objects').push(structuredClone(row));
    destination.set(String(row.sha256), row);
    counts.objects++;
  }
}

function appendRevisions(target: Tables, incoming: Tables, merged: Tables, insertions: Tables, conflicts: string[], counts: TransferCounts): void {
  const targetById = rowMap(rows(target, 'revisions'), 'revision_id');
  const targetFiles = fileMap(rows(target, 'revision_files'));
  const incomingFiles = fileMap(rows(incoming, 'revision_files'));
  for (const row of rows(incoming, 'revisions')) {
    const id = String(row.revision_id);
    const existing = targetById.get(id);
    if (existing) {
      const sourceManifest = filesFor(incomingFiles, id);
      const destinationManifest = filesFor(targetFiles, id);
      if (canonicalRevision(existing) !== canonicalRevision(row) || canonical(sourceManifest) !== canonical(destinationManifest)) {
        conflicts.push(`冻结修订 ${id} 在目标中的内容或文件清单不同`);
      }
      continue;
    }
    rows(merged, 'revisions').push(row);
    rows(insertions, 'revisions').push(structuredClone(row));
    counts.revisions++;
  }
}

function appendRevisionFiles(incoming: Tables, merged: Tables, insertions: Tables, conflicts: string[]): void {
  const destination = new Map(rows(merged, 'revision_files').map(row => [keyFor(row, ['revision_id', 'path']), row]));
  for (const row of rows(incoming, 'revision_files')) {
    const key = keyFor(row, ['revision_id', 'path']);
    const existing = destination.get(key);
    if (existing) {
      if (canonical(existing) !== canonical(row)) conflicts.push(`冻结修订文件 ${String(row.revision_id)}:${String(row.path)} 与目标不同`);
      continue;
    }
    rows(merged, 'revision_files').push(row);
    rows(insertions, 'revision_files').push(structuredClone(row));
    destination.set(key, row);
  }
}

function mergeFeedbackEvents(incoming: Tables, merged: Tables, insertions: Tables, counts: TransferCounts): void {
  const existing = rows(merged, 'feedback_events');
  const multiplicity = new Map<string, number>();
  for (const row of existing) {
    const key = eventKey(row);
    multiplicity.set(key, (multiplicity.get(key) ?? 0) + 1);
  }
  let nextSequence = existing.reduce((max, row) => Math.max(max, Number(row.sequence)), 0);
  const incomingRows = [...rows(incoming, 'feedback_events')].sort((a, b) => Number(a.sequence) - Number(b.sequence));
  const sourceSeen = new Map<string, number>();
  for (const row of incomingRows) {
    const key = eventKey(row);
    const ordinal = (sourceSeen.get(key) ?? 0) + 1;
    sourceSeen.set(key, ordinal);
    if (ordinal <= (multiplicity.get(key) ?? 0)) continue;
    const added = { ...row, sequence: ++nextSequence };
    existing.push(added);
    rows(insertions, 'feedback_events').push(structuredClone(added));
    multiplicity.set(key, ordinal);
    counts.events++;
  }
}

function ensureSingleActiveAttempt(tables: Tables, conflicts: string[]): void {
  const active = rows(tables, 'attempts').filter(row => row.status === 'active');
  if (active.length > 1) conflicts.push('合并会产生多个活动领取尝试');
}

type Alias = { finalId: string; hash: string; reviewIds: Set<string> };
function logicalAliases(tables: Tables, drafts: Map<string, ReviewDraftPayload>): Map<string, Alias> {
  const aliases = new Map<string, Alias>();
  const currentByLogical = new Map<string, Array<{ draft: ReviewDraftPayload; updatedAt: string; finalId: string; hash: string }>>();
  for (const row of rows(tables, 'review_drafts')) {
    const draft = drafts.get(String(row.review_id));
    if (!draft) continue;
    const logicalId = draft.evidence.evidenceId;
    const finalId = draft.evidence.screenshot ?? logicalId;
    const finalRow = findById(tables.evidence_objects, 'evidence_id', finalId);
    const logicalRow = findById(tables.evidence_objects, 'evidence_id', logicalId);
    if (!finalRow || !logicalRow || logicalRow.sha256 !== finalRow.sha256) continue;
    const current = currentByLogical.get(logicalId) ?? [];
    current.push({ draft, updatedAt: String(row.updated_at), finalId, hash: String(finalRow.sha256) });
    currentByLogical.set(logicalId, current);
  }
  for (const [logicalId, candidates] of currentByLogical) {
    const newestAt = candidates.reduce((latest, candidate) => candidate.updatedAt > latest ? candidate.updatedAt : latest, '');
    const newest = candidates.filter(candidate => candidate.updatedAt === newestAt);
    const hashes = new Set(newest.map(candidate => candidate.hash));
    if (hashes.size !== 1 || newest.some(candidate => candidate.finalId === logicalId)) continue;
    aliases.set(logicalId, {
      finalId: newest[0]!.finalId,
      hash: newest[0]!.hash,
      reviewIds: new Set(newest.map(candidate => candidate.draft.reviewId)),
    });
  }
  return aliases;
}

function isCompatibleLogicalAlias(
  incoming: Row,
  target: Row,
  aliases: Map<string, Alias>,
  targetDrafts: Map<string, ReviewDraftPayload>,
  targetEvidence: Map<string, Row>,
  incomingDrafts: Map<string, ReviewDraftPayload>,
): boolean {
  const id = String(incoming.evidence_id);
  const alias = aliases.get(id);
  if (!alias || !alias.reviewIds.size || alias.hash !== incoming.sha256 || target.sha256 === incoming.sha256) return false;
  const finalRow = targetEvidence.get(alias.finalId);
  if (!finalRow || finalRow.sha256 !== alias.hash) return false;
  const targetRow = targetEvidence.get(id);
  if (!targetRow || targetRow.sha256 !== target.sha256) return false;
  for (const reviewId of alias.reviewIds) {
    const existingDraft = targetDrafts.get(reviewId);
    const incomingDraft = incomingDrafts.get(reviewId);
    if (!existingDraft || !incomingDraft || draftSemantic(existingDraft) !== draftSemantic(incomingDraft)) return false;
  }
  return true;
}

function draftById(tables: Tables): Map<string, ReviewDraftPayload> {
  const drafts = new Map<string, ReviewDraftPayload>();
  for (const row of rows(tables, 'review_drafts')) {
    const parsed = reviewDraftPayloadSchema.safeParse(parseJsonRow(row.payload));
    if (parsed.success) drafts.set(String(row.review_id), parsed.data);
  }
  return drafts;
}

function draftSemantic(value: ReviewDraftPayload): string {
  return canonical(value);
}

function uniqueKeyConflict(table: string, row: Row, existingRows: Row[]): string | null {
  const unique: string[][] = table === 'feedback_batches' ? [['request_id']]
    : table === 'attempts' ? [['batch_id', 'request_id']]
    : table === 'published_flows' ? [['batch_id', 'flow_id']]
    : table === 'published_review_targets' ? [['batch_id', 'review_id']]
    : table === 'feedback_submissions' ? [['request_id']]
    : [];
  for (const fields of unique) {
    const collision = existingRows.find(candidate => fields.every(field => candidate[field] === row[field]));
    if (collision && canonicalRow(collision) !== canonicalRow(row)) return `表 ${table} 的唯一键 ${fields.join('/')} 与目标记录冲突`;
  }
  return null;
}

function incrementCount(counts: TransferCounts, table: string): void {
  if (table === 'review_drafts') counts.drafts++;
  if (table === 'feedback_batches') counts.batches++;
  if (table === 'recorded_flows') counts.flows++;
  if (table === 'replay_runs') counts.replayRuns++;
}

function projectId(tables: Tables): string {
  const latest = rows(tables, 'workspace_meta')[0]?.revision_id;
  const selected = rows(tables, 'revisions').find(row => row.revision_id === latest) ?? rows(tables, 'revisions')[0];
  if (!selected) return '';
  const project = JSON.parse(String(selected.project_json)) as { projectId?: unknown };
  return typeof project.projectId === 'string' ? project.projectId : '';
}

function canonicalRevision(row: Row): string {
  const normalized = { ...row };
  delete normalized.created_at;
  return canonicalRow(normalized);
}
function canonicalRow(row: Row): string {
  const parsed = { ...row };
  for (const column of ['payload', 'request_json', 'result_json', 'project_json']) {
    if (typeof parsed[column] === 'string') {
      try { parsed[column] = JSON.parse(parsed[column] as string); } catch { /* 非 JSON 列按文本比较 */ }
    }
  }
  return canonical(parsed);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const row = value as Row;
    return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${canonical(row[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
function parseJsonRow(value: unknown): Row {
  const parsed = parseJsonValue(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Row;
}
function parseJsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}
function rowMap(values: unknown[], key: string): Map<string, Row> {
  return new Map(values.map(value => { const row = asRow(value); return [String(row[key]), row]; }));
}
function findById(values: unknown[], key: string, id: string): Row | undefined { return rowMap(values, key).get(id); }
function fileMap(values: unknown[]): Map<string, Row[]> {
  const output = new Map<string, Row[]>();
  for (const value of values) { const row = asRow(value); const id = String(row.revision_id); const list = output.get(id) ?? []; list.push(row); output.set(id, list); }
  return output;
}
function filesFor(files: Map<string, Row[]>, revisionId: string): Row[] { return [...(files.get(revisionId) ?? [])].sort((a, b) => String(a.path).localeCompare(String(b.path))); }
function eventKey(row: Row): string {
  const event = { review_id: row.review_id, at: row.at, kind: row.kind, message: row.message, revision_id: row.revision_id, attempt_id: row.attempt_id };
  return canonicalRow(event);
}
function keyFor(row: Row, columns: string[]): string { return JSON.stringify(columns.map(column => row[column])); }
function rows(tables: Tables, name: string): Row[] { const value = tables[name]; return Array.isArray(value) ? value as Row[] : []; }
function asRow(value: unknown): Row { return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}; }

