import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const endpoint = `\\\\.\\pipe\\stonemark-d01-test-${process.pid}-${Date.now()}`;
process.env.STONEMARK_PIPE = endpoint;
const dataDir = mkdtempSync(join(tmpdir(), 'stonemark-workspace-test-'));
process.env.STONEMARK_DATA_DIR = dataDir;
const { requestWorkspaceContext, requestWorkspaceContract } = await import('../src/workspace-service/client.js');
let server: ReturnType<typeof spawn>;
test('Windows 服务进程、限定管道 ACL 与只读请求', async (t) => {
  if (process.platform !== 'win32') { t.skip('仅 Windows 环境执行命名管道集成测试'); return; }
  server = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, STONEMARK_DATA_DIR: dataDir, STONEMARK_PIPE: endpoint } });
  let diagnostic = '';
  server.stderr!.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
  t.after(() => server.kill());
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('服务启动超时')), 8000);
    server.stderr!.on('data', () => { if (diagnostic.includes('管道 ACL 实际读取')) { clearTimeout(timeout); resolve(); } });
    server.once('exit', code => { clearTimeout(timeout); reject(new Error(`服务提前退出 ${code}: ${diagnostic}`)); });
  });
  let a;
  let lastError: unknown;
  for (let i = 0; i < 30; i++) { try { a = await requestWorkspaceContext(); break; } catch (e) { lastError = e; await new Promise(r => setTimeout(r, 100)); } }
  assert.ok(a, `管道未就绪，最后错误 ${String(lastError)}：${diagnostic}`);
  const b = await requestWorkspaceContext();
  assert.equal(a.instanceId, b.instanceId);
  assert.equal(a.workspaceId, 'ws-orders-demo');
  assert.equal(a.revisionId, 'R18');
  assert.deepEqual(a.revisions.map(r => r.revisionId), ['R17', 'R18']);
  assert.equal((await requestWorkspaceContract()).schemaVersion, 1);
  await assert.rejects(requestWorkspaceContext('ws-else'), (e: any) => e.code === 'WORKSPACE_MISMATCH');
  assert.match(diagnostic, /当前用户完全控制=True，网络 SID 已拒绝=True/);
  assert.match(JSON.stringify(a.project), /订单验收样例/);
  assert.equal((b as any).storage.sequence, (a as any).storage.sequence);
});
