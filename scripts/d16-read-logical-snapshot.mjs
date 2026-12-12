import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const databasePath = process.env.STONEMARK_D16_DB;
const workspaceId = process.env.STONEMARK_D16_WORKSPACE;
if (!databasePath || !workspaceId) throw new Error('缺少隔离数据库或工作区标识。');

const database = new DatabaseSync(databasePath, { readOnly: true });
try {
  const metadata = database.prepare('SELECT workspace_id, revision_id FROM workspace_meta').get();
  if (metadata?.workspace_id !== workspaceId) throw new Error('数据库工作区标识不匹配。');

  const settingsRow = database.prepare('SELECT payload, version FROM workspace_settings WHERE workspace_id = ?').get(workspaceId);
  const baselineRow = database.prepare('SELECT payload FROM demo_baseline WHERE singleton = 1').get();
  const drafts = database.prepare('SELECT payload, version FROM review_drafts ORDER BY review_id').all()
    .map(row => ({ ...JSON.parse(row.payload), version: row.version }));
  const flows = database.prepare('SELECT payload, version FROM recorded_flows ORDER BY flow_id').all()
    .map(row => ({ ...JSON.parse(row.payload), version: row.version }));
  const evidenceObjects = database.prepare('SELECT evidence_id, sha256 FROM evidence_objects').all();
  const evidence = drafts.map(draft => {
    const reference = evidenceObjects.find(item => item.evidence_id === draft.evidence.evidenceId);
    if (!reference) throw new Error(`问题 ${draft.reviewId} 的证据对象不存在。`);
    const objectPath = path.join(path.dirname(databasePath), 'objects', reference.sha256);
    const bytes = readFileSync(objectPath);
    return {
      reviewId: draft.reviewId,
      evidenceId: draft.evidence.evidenceId,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  });
  const revisions = database.prepare(
    'SELECT revision_id, parent_revision_id, content_sha256 FROM revisions ORDER BY revision_id DESC LIMIT 50',
  ).all();

  process.stdout.write(JSON.stringify({
    workspaceId,
    settings: settingsRow ? { version: settingsRow.version, settings: JSON.parse(settingsRow.payload) } : null,
    latestRevisionId: metadata.revision_id ?? null,
    baseline: baselineRow ? JSON.parse(baselineRow.payload) : null,
    revisions,
    drafts: drafts.map(draft => ({
      reviewId: draft.reviewId,
      version: draft.version,
      evidenceId: draft.evidence.evidenceId,
      evidenceRevisionId: draft.evidence.revisionId,
      evidencePath: draft.evidence.path,
    })),
    draftEvidence: evidence,
    flows: flows.map(flow => ({
      flowId: flow.flowId,
      version: flow.version,
      revisionId: flow.revisionId,
      entryPageId: flow.entryPageId,
      scenarioId: flow.scenarioId,
      steps: flow.steps,
    })),
  }));
} finally {
  database.close();
}
