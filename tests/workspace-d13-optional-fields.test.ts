import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { managementKeyPath } from '../src/workspace-service/management-key.js';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

function createTestEndpoint(): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\stonemark-d13-optional-${process.pid}-${Date.now()}`;
  const dirName = `sm-d13-${process.pid}-${randomUUID().slice(0, 6)}`;
  const candidate = join(realpathSync(tmpdir()), dirName, 'w.sock');
  if (Buffer.byteLength(candidate) <= 96) return candidate;
  return join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', dirName, 'w.sock');
}

test('D13 service IPC 保留 revision_open_preview 与 D08 旧签名并支持可选字段', async t => {
  const endpoint = createTestEndpoint();
  const dataDir = mkdtempSync(join(realpathSync(tmpdir()), 'stonemark-d13-optional-'));
  const projectDir = join(dataDir, `项目-${randomUUID()}`);
  await mkdir(join(projectDir, 'modules', 'main'), { recursive: true });
  await writeFile(join(projectDir, 'modules', 'main', 'index.html'), '<h1>首页</h1>');
  await writeFile(join(projectDir, 'stonemark.project.json'), JSON.stringify({ schemaVersion: 1, projectId: `project-${randomUUID()}`, name: 'D13测试项目', entryPageId: 'home', modules: [{ id: 'main', directory: 'modules/main', pages: [{ id: 'home', path: 'index.html', name: '首页' }] }] }));
  process.env.STONEMARK_PIPE = endpoint;
  process.env.STONEMARK_DATA_DIR = dataDir;
  const service = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', '--workspace', projectDir], {
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: dataDir },
  });
  let diagnostic = '';
  service.stderr!.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
  t.after(async () => {
    if (service.exitCode === null) {
      service.kill();
      await Promise.race([once(service, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    rmSync(dataDir, { recursive: true, force: true });
    if (process.platform !== 'win32') rmSync(dirname(endpoint), { recursive: true, force: true });
  });
  const client = await import('../src/workspace-service/client.js');
  const startupDeadline = Date.now() + 10000;
  let controlKey = '';
  while (Date.now() < startupDeadline) {
    if (service.exitCode !== null) throw new Error(`service提前退出 ${service.exitCode}：${diagnostic.slice(-1000)}`);
    try {
      controlKey = (await readFile(managementKeyPath(endpoint), 'utf8')).trim();
      await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }, 500);
      break;
    } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.match(controlKey, /^[a-f0-9]{64}$/, `service启动超时：${diagnostic.slice(-1000)}`);
  const workspaces = await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }) as Array<{ workspaceId: string }>;
  const workspaceId = workspaces[0]?.workspaceId;
  assert.ok(workspaceId, '服务应登记测试工作区');
  const historyDeadline = Date.now() + 10000;
  let history = await client.requestRevisionHistory(workspaceId);
  while (history.revisions.length === 0 && Date.now() < historyDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    history = await client.requestRevisionHistory(workspaceId);
  }
  const revisionId = history.revisions[0]?.revisionId;
  assert.ok(revisionId, '工作区应至少包含一个冻结修订');
  const legacy = await client.openRevisionPreview(workspaceId, revisionId, null);
  const revisionInfo = await client.requestRevisionInfo(workspaceId, revisionId);
  const frozenHtml = revisionInfo.project.modules.flatMap(module => module.pages.map(page => `${module.directory}/${page.path}`))[0];
  assert.ok(frozenHtml);
  const pathPreview = await client.openRevisionPreview(workspaceId, revisionId, null, undefined, frozenHtml);
  assert.equal(legacy.revisionId, revisionId);
  assert.equal(pathPreview.revisionId, revisionId);
  await client.closeRevisionPreview(workspaceId, legacy.sessionId);
  await client.closeRevisionPreview(workspaceId, pathPreview.sessionId);
  await assert.rejects(client.openRevisionPreview(workspaceId, revisionId, null, undefined, '../outside.html'), /HTML页面路径无效/);

  const evidenceId = `evidence-${randomUUID()}`;
  await client.saveWorkspaceEvidenceObject(workspaceId, evidenceId, Buffer.from('small test evidence'));
  const reviewId = `review-${randomUUID()}`;
  const draft = await client.saveReviewDraft(workspaceId, {
    reviewId,
    evidence: {
      evidenceId,
      workspaceId,
      revisionId,
      path: frozenHtml,
      target: { kind: 'page' },
      screenshot: evidenceId,
      viewport: { width: 800, height: 600 },
      scroll: { x: 0, y: 0 },
      capturedAt: new Date().toISOString(),
    },
    fields: { expected: '页面正常显示', actual: '待复验', severity: 'normal', reproduction: '打开首页' },
    attachments: [],
  }, null);
  const batch = await client.createFeedbackBatch(workspaceId, { requestId: `request-${randomUUID()}`, host: 'codex', items: [{ reviewId, version: draft.version }] }) as { batchId: string };
  const attempt = await client.claimFeedbackBatch(workspaceId, batch.batchId, `claim-${randomUUID()}`) as { attemptId: string };
  await client.submitFeedbackFix(workspaceId, {
    workspaceId,
    batchId: batch.batchId,
    attemptId: attempt.attemptId,
    requestId: `report-${randomUUID()}`,
    items: [{ reviewId, result: 'noChange', note: '验证旧版 D08 路由', targetCheck: { checkedRevisionId: revisionId, evidenceRevisionId: revisionId, targetRevisionId: revisionId, outcome: 'manuallyConfirmed', rationale: '服务入口兼容性测试' }, retestMethod: '打开测试首页', checkedFiles: [] }],
  });
  await client.finishFeedbackAttempt(workspaceId, batch.batchId, attempt.attemptId);
  const decided = await client.decideFeedbackIssue(workspaceId, reviewId, revisionId, 'return', '旧版 D08 决策签名') as { status: string };
  assert.equal(decided.status, 'returned');
  const resolved = await client.resolveFeedbackRevision(workspaceId, reviewId, revisionId, '旧版 D08 关联签名') as { status: string };
  assert.equal(resolved.status, 'readyForReview');
  await assert.rejects(client.resolveFeedbackRevision(workspaceId, reviewId, revisionId, '错误批次 CAS', 'batch-not-found'), /问题已不属于所选批次/);
  await assert.rejects(client.decideFeedbackIssue(workspaceId, reviewId, revisionId, 'pass', '显式空批次 CAS', null), /问题已不属于所选批次/);
});
