import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import type { ReviewDraftPayload } from '../src/contracts/review-drafts.js';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

const root = resolve('.artifacts/d11');
const workspaceId = 'ws-d11';
const project = {
  schemaVersion: 1 as const,
  projectId: 'd11-project',
  name: 'D11 评审样例',
  entryPageId: 'orders.detail',
  modules: [{
    id: 'orders',
    directory: '订单 模块',
    pages: [{ id: 'orders.detail', path: 'detail.html', name: '订单详情' }],
  }],
};

function createDirectory(): string {
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, 'case-'));
}

function cleanDirectory(directory: string): void {
  const absolute = realpathSync(directory);
  const relativePath = relative(realpathSync(root), absolute);
  const parentPrefix = `..${process.platform === 'win32' ? '\\' : '/'}`;
  if (!relativePath || relativePath === '..' || relativePath.startsWith(parentPrefix) || isAbsolute(relativePath)) {
    throw new Error('拒绝清理 D11 目录之外的路径');
  }
  rmSync(absolute, { recursive: true, force: true });
}

function createDraft(reviewId: string, evidenceId = `evidence-${reviewId}`): ReviewDraftPayload {
  return {
    reviewId,
    evidence: {
      evidenceId,
      workspaceId,
      revisionId: 'R1',
      path: '订单 模块/detail.html',
      screenshot: evidenceId,
      target: { kind: 'element', stonemarkId: 'orders.submit' },
      viewport: { width: 1280, height: 720, scale: 1 },
      scroll: { x: 0, y: 120 },
      capturedAt: '2026-11-18T00:00:00.000Z',
    },
    fields: {
      expected: `预期内容 ${reviewId}`,
      actual: `实际内容 ${reviewId}`,
      severity: 'normal',
      reproduction: '点击订单提交',
    },
    attachments: [],
  };
}

function createFlow(flowId: string, evidenceId: string, status: 'draft' | 'saved' = 'saved'): RecordedFlowPayload {
  return {
    flowId,
    workspaceId,
    name: `流程 ${flowId}`,
    revisionId: 'R1',
    entryPageId: 'orders.detail',
    scenarioId: null,
    viewport: { width: 1280, height: 720 },
    startMode: 'entry',
    reconstructible: true,
    status,
    durationMs: 300,
    steps: [{
      stepId: `step-${flowId}`,
      kind: 'check',
      pageId: 'orders.detail',
      expected: { visible: true },
      evidenceIds: [evidenceId],
      offsetMs: 100,
    }],
  };
}

function setup(db: WorkspaceDatabase): void {
  db.publishRevision({
    project,
    contentSha256: '1'.repeat(64),
    files: [{ path: '订单 模块/detail.html', sha256: 'a'.repeat(64), sizeBytes: 10 }],
  });
  for (const [index, reviewId] of ['one', 'two', 'three'].entries()) {
    const id = `evidence-review-${reviewId}`;
    db.referenceObject(id, { sha256: String(index + 2).repeat(64), sizeBytes: 20 + index });
    db.saveReviewDraft(createDraft(`review-${reviewId}`, id), null);
  }
}

function save(db: WorkspaceDatabase, reviewId: string) {
  return db.getReviewDraft(reviewId)!;
}

function publishSecondRevision(db: WorkspaceDatabase): void {
  db.publishRevision({
    project: { ...project, name: 'D11 评审样例 R2' },
    contentSha256: '2'.repeat(64),
    files: [{ path: '订单 模块/detail.html', sha256: 'b'.repeat(64), sizeBytes: 12 }],
  });
}

test('D11 仅发布所选问题和关联流程快照，并按未登记页面路径查询', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    setup(db);
    const original = db.getReviewDraft('review-one')!;
    assert.equal(original.evidence.pageId, undefined);
    db.saveRecordedFlow(createFlow('flow-linked', original.evidence.evidenceId), null);
    db.referenceObject('evidence-not-selected', { sha256: '7'.repeat(64), sizeBytes: 18 });
    db.saveRecordedFlow(createFlow('flow-unrelated', 'evidence-not-selected'), null);

    const batch = db.createFeedbackBatch({
      requestId: 'publish-selected',
      host: 'codex',
      items: [
        { reviewId: 'review-one', version: save(db, 'review-one').version },
        { reviewId: 'review-two', version: save(db, 'review-two').version },
      ],
    });

    const page = db.listPublishedReviews({ batchId: batch.batchId });
    assert.deepEqual(page.items.map(item => item.reviewId).sort(), ['review-one', 'review-two']);
    assert.equal(page.items.find(item => item.reviewId === 'review-one')?.pageId, null);
    assert.equal(page.items.find(item => item.reviewId === 'review-one')?.pagePath, '订单 模块/detail.html');
    assert.equal(db.getPublishedReview(batch.batchId, 'review-three'), null);
    assert.deepEqual(db.getPublishedReview(batch.batchId, 'review-one')?.flowIds, ['flow-linked']);
    assert.equal(db.getPublishedFlow(batch.batchId, 'flow-unrelated'), null);
    assert.equal(db.getPublishedEvidenceReference(batch.batchId, 'evidence-review-two')?.evidenceId, 'evidence-review-two');

    const currentFlow = db.getRecordedFlow('flow-linked')!;
    db.saveRecordedFlow({ ...createFlow('flow-linked', original.evidence.evidenceId, 'draft'), name: '后来编辑的草稿' }, currentFlow.version);
    const frozenFlow = db.getPublishedFlow(batch.batchId, 'flow-linked');
    assert.ok(frozenFlow);
    assert.equal(frozenFlow.name, '流程 flow-linked');
    assert.equal(frozenFlow.status, 'saved');
    assert.throws(() => db!.listPublishedReviews({ status: 'draft' }), { code: 'INVALID_PUBLISHED_QUERY' });
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D11 逻辑证据只解析到遮盖图，且附件严格限制在当前批次', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    setup(db);
    const draft = createDraft('review-one');
    db.referenceObject('masked-image', { sha256: '9'.repeat(64), sizeBytes: 24 });
    db.referenceObject('published-attachment', { sha256: '8'.repeat(64), sizeBytes: 6 });
    const saved = db.saveReviewDraft({
      ...draft,
      evidence: { ...draft.evidence, screenshot: 'masked-image' },
      attachments: [{ evidenceId: 'published-attachment', fileName: '复现日志.txt', sizeBytes: 6 }],
    }, 1);
    db.saveRecordedFlow(createFlow('flow-mask-linked', draft.evidence.evidenceId), null);

    const batch = db.createFeedbackBatch({ requestId: 'masked-batch', host: 'dsh', items: [{ reviewId: saved.reviewId, version: saved.version }] });
    const logical = db.getPublishedEvidenceReference(batch.batchId, draft.evidence.evidenceId);
    const explicitRaw = db.getPublishedEvidenceReference(batch.batchId, 'evidence-review-one');
    assert.equal(logical?.evidenceId, 'masked-image');
    assert.equal(logical?.sha256, '9'.repeat(64));
    assert.deepEqual(explicitRaw, logical);
    assert.deepEqual(db.getPublishedReview(batch.batchId, saved.reviewId)?.flowIds, ['flow-mask-linked']);
    assert.equal(db.getPublishedEvidenceReference(batch.batchId, 'published-attachment')?.fileName, '复现日志.txt');
    assert.equal(db.getPublishedEvidenceReference('other-batch', draft.evidence.evidenceId), null);
    assert.equal(db.getPublishedEvidenceReference(batch.batchId, 'not-listed'), null);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D11 返回后本地新草稿内容不泄漏到已发布问题', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    setup(db);
    const draft = db.getReviewDraft('review-one')!;
    const batch = db.createFeedbackBatch({ requestId: 'return-batch', host: 'claude-code', items: [{ reviewId: draft.reviewId, version: draft.version }] });
    const attempt = db.claimBatch(batch.batchId, 'claim-return');
    publishSecondRevision(db);
    db.submitFeedbackFix({
      workspaceId,
      batchId: batch.batchId,
      attemptId: attempt.attemptId,
      requestId: 'report-no-change',
      items: [{
        reviewId: draft.reviewId,
        result: 'noChange',
        note: '核验后退回',
        targetCheck: { checkedRevisionId: 'R2', evidenceRevisionId: 'R1', targetRevisionId: 'R1', outcome: 'manuallyConfirmed', rationale: '按原证据核对' },
        retestMethod: '重新提交表单',
        checkedFiles: [{ path: '订单 模块/detail.html', sha256: 'b'.repeat(64) }],
      }],
    });
    db.finishAttempt(batch.batchId, attempt.attemptId);
    assert.doesNotThrow(() => db!.finishAttempt(batch.batchId, attempt.attemptId));
    assert.throws(() => db!.finishAttempt('other-batch', attempt.attemptId), { code: 'ATTEMPT_NOT_FOUND' });
    db.decideFeedbackIssue(draft.reviewId, 'R2', 'return', '需要补充页面状态');
    const latest = db.getReviewDraft(draft.reviewId)!;
    db.saveReviewDraft({
      ...createDraft(draft.reviewId),
      evidence: latest.evidence,
      fields: { ...latest.fields, actual: '私有的本地新描述' },
    }, latest.version);

    const published = db.getPublishedReview(batch.batchId, draft.reviewId)!;
    assert.equal(published.item.status, 'returned');
    assert.equal(published.item.draft.fields.actual, draft.fields.actual);
    const publishedPage = db.listPublishedReviews({ batchId: batch.batchId });
    assert.equal(publishedPage.items[0]?.title, draft.fields.expected);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.items[0]?.draft.fields.actual, draft.fields.actual);
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D11 已确认的 R2 定位与原 R1 现场分离并保留在旧批次', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  let raw: DatabaseSync | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    setup(db);
    const original = db.getReviewDraft('review-one')!;
    const batch = db.createFeedbackBatch({ requestId: 'relocation-batch', host: 'codex', items: [{ reviewId: original.reviewId, version: original.version }] });
    const attempt = db.claimBatch(batch.batchId, 'claim-relocation');
    publishSecondRevision(db);
    db.submitFeedbackFix({
      workspaceId,
      batchId: batch.batchId,
      attemptId: attempt.attemptId,
      requestId: 'report-needs-relocation',
      items: [{ reviewId: original.reviewId, result: 'needsRelocation', note: '新版本元素已移动', reason: 'missing', evidenceRevisionId: 'R1' }],
    });
    db.finishAttempt(batch.batchId, attempt.attemptId);
    const current = db.getReviewDraft(original.reviewId)!;
    const relocation = {
      revisionId: 'R2',
      pageId: 'orders.detail',
      path: '订单 模块/detail.html',
      target: { kind: 'element' as const, stonemarkId: 'orders.submit-new' },
      confirmedAt: '2026-11-18T01:00:00.000Z',
    };
    const confirmed = db.saveReviewDraft({ ...createDraft(original.reviewId), evidence: current.evidence, fields: current.fields, attachments: current.attachments, relocation }, current.version);
    assert.equal(db.getPublishedReview(batch.batchId, original.reviewId)?.currentTarget?.revisionId, confirmed.relocation?.revisionId);
    db.close();
    db = undefined;
    raw = new DatabaseSync(join(directory, 'reviews.sqlite3'));
    raw.exec('DROP TABLE ai_host_runs; DROP TABLE ai_host_configurations; DROP TABLE published_review_targets; DROP TABLE published_flows; PRAGMA user_version=6');
    raw.close();
    raw = undefined;
    db = new WorkspaceDatabase(directory, workspaceId);
    const recovered = db.getPublishedReview(batch.batchId, original.reviewId)!;
    assert.equal(recovered.currentTarget?.revisionId, 'R2');
    assert.equal(recovered.item.draft.evidence.screenshot, original.evidence.screenshot);
    const relocationAttempt = db.claimBatch(batch.batchId, 'continue-after-relocation');
    db.submitFeedbackFix({
      workspaceId,
      batchId: batch.batchId,
      attemptId: relocationAttempt.attemptId,
      requestId: 'report-relocated-no-change',
      items: [{
        reviewId: original.reviewId,
        result: 'noChange',
        note: '新位置确认当前行为',
        targetCheck: { checkedRevisionId: 'R2', evidenceRevisionId: 'R1', targetRevisionId: 'R2', outcome: 'manuallyConfirmed', rationale: '在新修订人工确认定位' },
        retestMethod: '按原步骤再次操作',
        checkedFiles: [{ path: '订单 模块/detail.html', sha256: 'b'.repeat(64) }],
      }],
    });
    db.finishAttempt(batch.batchId, relocationAttempt.attemptId);
    db.decideFeedbackIssue(original.reviewId, 'R2', 'return', '后续还需补充说明');
    const returned = db.getReviewDraft(original.reviewId)!;
    const edited = db.saveReviewDraft({
      ...createDraft(original.reviewId),
      evidence: returned.evidence,
      fields: { ...returned.fields, actual: '退回后更新的说明' },
      attachments: returned.attachments,
      relocation: returned.relocation,
    }, returned.version);
    const nextBatch = db.createFeedbackBatch({ requestId: 'resubmit-relocated', host: 'dsh', items: [{ reviewId: original.reviewId, version: edited.version }] });
    const oldPublished = db.getPublishedReview(batch.batchId, original.reviewId)!;
    const newPublished = db.getPublishedReview(nextBatch.batchId, original.reviewId)!;
    assert.equal(oldPublished.evidenceRevisionId, 'R1');
    assert.equal(oldPublished.targetRevisionId, 'R2');
    assert.equal(oldPublished.baseRevisionId, 'R2');
    assert.equal(oldPublished.currentTarget?.revisionId, 'R2');
    assert.equal(oldPublished.item.draft.evidence.screenshot, original.evidence.screenshot);
    assert.equal(oldPublished.item.draft.evidence.viewport.width, 1280);
    assert.equal(newPublished.currentTarget?.revisionId, 'R2');
    assert.equal(newPublished.item.draft.fields.actual, edited.fields.actual);
  } finally {
    raw?.close();
    db?.close();
    cleanDirectory(directory);
  }
});

test('D11 从 V6 升级保留既有草稿、批次和流程数据', () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  let raw: DatabaseSync | undefined;
  try {
    db = new WorkspaceDatabase(directory, workspaceId);
    setup(db);
    const draft = db.getReviewDraft('review-one')!;
    const batch = db.createFeedbackBatch({ requestId: 'legacy-batch', host: 'codex', items: [{ reviewId: draft.reviewId, version: draft.version }] });
    const flow = db.saveRecordedFlow(createFlow('legacy-flow', draft.evidence.evidenceId), null);
    db.saveReplayRun({
      runId: 'legacy-run',
      workspaceId,
      flow: { ...createFlow('legacy-flow', draft.evidence.evidenceId) },
      flowVersion: flow.version,
      revisionId: 'R1',
      mode: 'all',
      status: 'paused',
      startedAt: '2026-11-18T02:00:00.000Z',
      finishedAt: null,
      nextStepIndex: 0,
      results: [],
      error: null,
    }, null);
    db.close();
    db = undefined;

    raw = new DatabaseSync(join(directory, 'reviews.sqlite3'));
    raw.exec('DROP TABLE ai_host_runs; DROP TABLE ai_host_configurations; DROP TABLE published_review_targets; DROP TABLE published_flows; PRAGMA user_version=6');
    raw.close();
    raw = undefined;

    db = new WorkspaceDatabase(directory, workspaceId);
    assert.equal(db.getReviewDraft(draft.reviewId)?.version, 1);
    assert.equal(db.getFeedbackBatch(batch.batchId)?.items[0]?.reviewId, draft.reviewId);
    assert.equal(db.getReplayRun('legacy-run')?.flow.flowId, 'legacy-flow');
    assert.equal(db.listPublishedReviews({ batchId: batch.batchId }).items.length, 1);
    assert.equal(db.getPublishedFlow(batch.batchId, 'legacy-flow'), null);
  } finally {
    raw?.close();
    db?.close();
    cleanDirectory(directory);
  }
});

test('D11 本机服务仅对显式工作区开放已发布读取并返回最终截图', async () => {
  const directory = createDirectory();
  const firstProject = join(directory, 'project-one');
  const dataDirectory = join(directory, 'service-data');
  const defaultUnixEndpoint = join(directory, 'workspace.sock');
  const usesFallbackEndpoint = process.platform !== 'win32' && Buffer.byteLength(defaultUnixEndpoint) > 96;
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\stonemark-d11-${process.pid}-${randomUUID().slice(0, 8)}`
    : (usesFallbackEndpoint
        ? join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', `sm-d11-${process.pid}-${randomUUID().slice(0, 6)}`, 'w.sock')
        : defaultUnixEndpoint);
  let child: ChildProcess | undefined;
  let stderr = '';
  try {
    await createServiceProject(firstProject, 'd11-transport-one');
    const env = { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: dataDirectory };
    child = spawn(process.execPath, [
      '--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts',
      '--workspace', firstProject,
    ], { cwd: resolve('.'), env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    child.on('error', error => { stderr += `子进程启动失败：${error.message}`; });

    const registryPath = join(dataDirectory, 'workspaces.json');
    let workspaceOne = '';
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !workspaceOne) {
      if (child.exitCode !== null) throw new Error(`工作区服务退出：${stderr}`);
      try {
        const registry = JSON.parse(await readFile(registryPath, 'utf8')) as { entries: { directory: string; workspaceId: string }[] };
        workspaceOne = registry.entries.find(entry => entry.directory === realpathSync(firstProject))?.workspaceId ?? '';
      } catch {
        await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
      }
    }
    assert.ok(workspaceOne);
    const workspaceTwo = 'ws-not-authorized-d11';

    let latestRevisionId = '';
    while (Date.now() < deadline && !latestRevisionId) {
      if (child.exitCode !== null) throw new Error(`工作区服务退出：${stderr}`);
      try {
        const history = await serviceRequest(endpoint, { method: 'revision_list', workspaceId: workspaceOne }, 500) as { latestRevisionId: string | null };
        latestRevisionId = history.latestRevisionId ?? '';
      } catch {
        await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
      }
    }
    assert.ok(latestRevisionId, '等待服务扫描发布首个修订超时');

    const controlKeyPath = join(dataDirectory, `control-${createHash('sha256').update(endpoint).digest('hex').slice(0, 32)}.key`);
    const controlKey = (await readFile(controlKeyPath, 'utf8')).trim();
    const original = Buffer.from('original image bytes');
    const masked = Buffer.from('masked image bytes');
    await serviceRequest(endpoint, { method: 'evidence_save_object', workspaceId: workspaceOne, evidenceId: 'transport-original', base64: original.toString('base64') });
    await serviceRequest(endpoint, { method: 'evidence_save_object', workspaceId: workspaceOne, evidenceId: 'transport-masked', base64: masked.toString('base64') });
    const payload: ReviewDraftPayload = {
      reviewId: 'transport-review',
      evidence: {
        evidenceId: 'transport-original',
        workspaceId: workspaceOne,
        revisionId: latestRevisionId,
        pageId: 'orders.detail',
        path: 'modules/orders/detail.html',
        screenshot: 'transport-masked',
        target: { kind: 'element', stonemarkId: 'submit' },
        viewport: { width: 1280, height: 720 },
        scroll: { x: 0, y: 0 },
        capturedAt: new Date().toISOString(),
      },
      fields: { expected: '可提交订单', actual: '提交失败', severity: 'normal', reproduction: '点击提交' },
      attachments: [],
    };
    await serviceRequest(endpoint, { method: 'review_draft_save', workspaceId: workspaceOne, draft: payload, expectedVersion: null });
    const batch = await serviceRequest(endpoint, {
      method: 'feedback_batch_create',
      workspaceId: workspaceOne,
      controlKey,
      input: { requestId: 'transport-publish', host: 'codex', items: [{ reviewId: payload.reviewId, version: 1 }] },
    }) as { batchId: string };

    const page = await serviceRequest(endpoint, { method: 'published_review_list', workspaceId: workspaceOne }) as { items: { reviewId: string }[] };
    assert.deepEqual(page.items.map(item => item.reviewId), [payload.reviewId]);
    const detail = await serviceRequest(endpoint, { method: 'published_review_get', workspaceId: workspaceOne, batchId: batch.batchId, reviewId: payload.reviewId }) as { item: { draft: ReviewDraftPayload } };
    assert.equal(detail.item.draft.evidence.evidenceId, 'transport-original');
    const evidence = await serviceRequest(endpoint, { method: 'published_evidence_get', workspaceId: workspaceOne, batchId: batch.batchId, evidenceId: 'transport-original' }) as { evidenceId: string; base64: string };
    assert.equal(evidence.evidenceId, 'transport-masked');
    assert.deepEqual(Buffer.from(evidence.base64, 'base64'), masked);
    await assert.rejects(serviceRequest(endpoint, { method: 'published_evidence_get', workspaceId: workspaceTwo, batchId: batch.batchId, evidenceId: 'transport-original' }), (error: { code?: string }) => error.code === 'WORKSPACE_MISMATCH');
    await assert.rejects(serviceRequest(endpoint, { method: 'published_batch_get', workspaceId: workspaceTwo, batchId: batch.batchId }), (error: { code?: string }) => error.code === 'WORKSPACE_MISMATCH');
    await assert.rejects(serviceRequest(endpoint, { method: 'published_review_list', workspaceId: workspaceOne, status: 'draft' }), (error: { code?: string }) => error.code === 'INVALID_PUBLISHED_QUERY');
    await assert.rejects(serviceRequest(endpoint, { method: 'published_review_list', workspaceId: workspaceOne, controlKey }), (error: { code?: string }) => error.code === 'INVALID_REQUEST');
  } finally {
    if (child) await stopService(child);
    cleanDirectory(directory);
    if (usesFallbackEndpoint) rmSync(dirname(endpoint), { recursive: true, force: true });
  }
});

async function createServiceProject(directory: string, projectId: string): Promise<void> {
  await import('node:fs/promises').then(({ mkdir }) => mkdir(join(directory, 'modules', 'orders'), { recursive: true }));
  const manifest = {
    schemaVersion: 1,
    projectId,
    name: 'D11 传输测试',
    entryPageId: 'orders.detail',
    modules: [{ id: 'orders', directory: 'modules/orders', pages: [{ id: 'orders.detail', path: 'detail.html', name: '订单详情' }] }],
  };
  await writeFile(join(directory, 'stonemark.project.json'), JSON.stringify(manifest));
  await writeFile(join(directory, 'modules', 'orders', 'detail.html'), '<html><body>传输测试</body></html>');
}

async function stopService(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    once(child, 'exit'),
    new Promise((_, reject) => setTimeout(() => reject(new Error('D11 工作区服务进程未退出')), 5000)),
  ]);
}

async function serviceRequest(endpoint: string, request: Record<string, unknown>, timeoutMs = 1500): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`工作区服务请求超时：${String(request.method)}`)), timeoutMs + 250);
  });
  try {
    return await Promise.race([requestWorkspaceTransport(endpoint, request, timeoutMs), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
