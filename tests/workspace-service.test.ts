import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function createTestEndpoint(): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\stonemark-d01-test-${process.pid}-${Date.now()}`;
  const dirName = `sm-d01-${process.pid}-${Date.now().toString(36)}`;
  const candidate = join(realpathSync(tmpdir()), dirName, 'w.sock');
  if (Buffer.byteLength(candidate) <= 96) return candidate;
  return join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', dirName, 'w.sock');
}

const endpoint = createTestEndpoint();
process.env.STONEMARK_PIPE = endpoint;
const dataDir = mkdtempSync(join(realpathSync(tmpdir()), 'stonemark-workspace-test-'));
process.env.STONEMARK_DATA_DIR = dataDir;
const { requestWorkspaceContext, requestWorkspaceContract } = await import('../src/workspace-service/client.js');
let server: ReturnType<typeof spawn>;
test('工作区服务进程、限定通信权限与只读请求', async (t) => {
  server = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, STONEMARK_DATA_DIR: dataDir, STONEMARK_PIPE: endpoint } });
  let diagnostic = '';
  server.stderr!.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill();
      await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    rmSync(dataDir, { recursive: true, force: true });
    if (process.platform !== 'win32') rmSync(dirname(endpoint), { recursive: true, force: true });
  });
  const readyMarker = process.platform === 'win32' ? '管道 ACL 实际读取' : '工作区服务启动';
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`服务启动超时：${diagnostic}`)), 10000);
    server.stderr!.on('data', () => { if (diagnostic.includes(readyMarker)) { clearTimeout(timeout); resolve(); } });
    server.once('exit', code => { clearTimeout(timeout); reject(new Error(`服务提前退出 ${code}: ${diagnostic}`)); });
  });
  let a;
  let lastError: unknown;
  for (let i = 0; i < 30; i++) { try { a = await requestWorkspaceContext(); break; } catch (e) { lastError = e; await new Promise(r => setTimeout(r, 100)); } }
  assert.ok(a, `通信端点未就绪，最后错误 ${String(lastError)}：${diagnostic}`);
  const b = await requestWorkspaceContext();
  assert.equal(a.instanceId, b.instanceId);
  assert.equal(a.workspaceId, 'ws-orders-demo');
  assert.equal(a.revisionId, 'R18');
  assert.deepEqual(a.revisions.map(r => r.revisionId), ['R17', 'R18']);
  assert.equal((await requestWorkspaceContract()).schemaVersion, 1);
  await assert.rejects(requestWorkspaceContext('ws-else'), (e: any) => e.code === 'WORKSPACE_MISMATCH');
  if (process.platform === 'win32') {
    assert.match(diagnostic, /当前用户完全控制=True，网络 SID 已拒绝=True/);
  } else {
    assert.equal(statSync(dirname(endpoint)).mode & 0o777, 0o700);
    assert.equal(statSync(endpoint).mode & 0o777, 0o600);
    assert.equal(statSync(dataDir).mode & 0o777, 0o700);
  }
  assert.match(JSON.stringify(a.project), /订单验收样例/);
  assert.equal((b as any).storage.sequence, (a as any).storage.sequence);
});
