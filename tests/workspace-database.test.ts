import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';

const batch = { batchId: 'batch-1', workspaceId: 'ws-1', items: [{ reviewId: 'review-1', evidenceId: 'ev-1', evidenceRevisionId: 'rev-old', targetRevisionId: 'rev-old' }] };
const root = resolve('.artifacts/d02/database');
function tempDir(): string { mkdirSync(root, { recursive: true }); return mkdtempSync(join(root, 'case-')); }
function clean(dir: string): void { if (!dir.startsWith(root)) throw new Error('拒绝清理任务根目录之外的路径'); rmSync(dir, { recursive: true, force: true }); }

test('首建、复开、批次与对象引用持久化及领取幂等', () => {
  const dir = tempDir(); let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(dir, 'ws-1'); assert.equal(db.getState().sequence, 0);
    db.setRevisionState('rev-1', false); const seq = db.getState().sequence; db.setRevisionState('rev-1', false); assert.equal(db.getState().sequence, seq);
    db.saveBatch(batch); db.saveBatch(batch); assert.equal(db.getState().sequence, seq + 1);
    assert.throws(() => db!.saveBatch({ ...batch, items: [{ ...batch.items[0]!, evidenceId: 'changed' }] }), { code: 'BATCH_CONFLICT' });
    const first = db.claimBatch('batch-1', 'request-1'); db.finishAttempt('batch-1', first.attemptId); const finishedSeq = db.getState().sequence;
    db.finishAttempt('batch-1', first.attemptId); assert.equal(db.getState().sequence, finishedSeq);
    db.setRevisionState('rev-2', false); assert.deepEqual(db.claimBatch('batch-1', 'request-1'), first);
    const next = db.claimBatch('batch-1', 'request-2'); assert.equal(next.baseRevisionId, 'rev-2');
    const hash = 'a'.repeat(64); db.referenceObject('ev-1', { sha256: hash, sizeBytes: 17 }); const objectSeq = db.getState().sequence;
    db.referenceObject('ev-1', { sha256: hash, sizeBytes: 17 }); assert.equal(db.getState().sequence, objectSeq);
    db.referenceObject('ev-2', { sha256: hash, sizeBytes: 17 }); assert.equal(db.getState().objectCount, 1); db.close(); db = undefined;
    db = new WorkspaceDatabase(dir, 'ws-1'); assert.deepEqual(db.findObjectByEvidence('ev-1'), { sha256: hash, sizeBytes: 17 }); assert.equal(db.listReferencedObjects().length, 1);
    assert.throws(() => new WorkspaceDatabase(dir, 'ws-other'), { code: 'WORKSPACE_MISMATCH' });
  } finally { db?.close(); clean(dir); }
});

test('领取前 revision 校验、保存中拒绝、冲突尝试及对象约束回滚', () => {
  const dir = tempDir(); let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(dir, 'ws-1'); db.saveBatch(batch); assert.throws(() => db!.claimBatch('batch-1', 'r0'), { code: 'REVISION_UNAVAILABLE' });
    db.setRevisionState('rev-1', false); const active = db.claimBatch('batch-1', 'r1');
    assert.throws(() => db!.claimBatch('batch-1', 'r2'), { code: 'ATTEMPT_ACTIVE' });
    db.finishAttempt('batch-1', active.attemptId); db.setRevisionState('rev-2', true); assert.throws(() => db!.claimBatch('batch-1', 'r3'), { code: 'WORKSPACE_SAVING' });
    const hash = 'b'.repeat(64); db.referenceObject('e1', { sha256: hash, sizeBytes: 1 });
    assert.throws(() => db!.referenceObject('e2', { sha256: hash, sizeBytes: 2 }), { code: 'OBJECT_SIZE_MISMATCH' }); assert.equal(db.findObjectByEvidence('e2'), null);
    assert.throws(() => db!.referenceObject('e1', { sha256: 'c'.repeat(64), sizeBytes: 1 }), { code: 'EVIDENCE_REBOUND' });
  } finally { db?.close(); clean(dir); }
});
