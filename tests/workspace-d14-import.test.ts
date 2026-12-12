import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';

const root = path.resolve('.artifacts/d14/import-db');
const emptyTransferTables = (workspaceId: string): Record<string, unknown[]> => ({
  workspace_meta: [{ workspace_id: workspaceId, sequence: 7, revision_id: null, saving: 0 }],
  objects: [],
  evidence_objects: [],
  revisions: [],
  revision_files: [],
  demo_baseline: [],
  batches: [],
  attempts: [],
  review_drafts: [],
  feedback_batches: [],
  review_issues: [],
  feedback_events: [],
  feedback_submissions: [],
  recorded_flows: [],
  replay_runs: [],
  published_flows: [],
  published_review_targets: [],
  ai_host_configurations: [],
  ai_host_runs: [],
  workspace_settings: [],
});

test('D14 trusted DB导入只写空目标且失败时不改既有记录', async () => {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'db-'));
  const workspaceId = 'ws-d14-import-db';
  const database = new WorkspaceDatabase(directory, workspaceId);
  try {
    database.importTransferTables(emptyTransferTables(workspaceId));
    assert.equal(database.getState().sequence, 7);
    assert.equal(database.getState().stableRevisionId, null);

    database.saveBatch({ batchId: 'existing-batch', workspaceId, items: [{ reviewId: 'existing-review', evidenceId: 'existing-evidence', evidenceRevisionId: 'R17', targetRevisionId: 'R18' }] });
    const before = database.getState();
    assert.throws(() => database.importTransferTables(emptyTransferTables(workspaceId)), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_DESTINATION_NOT_EMPTY');
    assert.equal(database.getState().sequence, before.sequence);
    assert.equal(database.getState().batchCount, 1);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

