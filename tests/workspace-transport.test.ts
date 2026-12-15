import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { startWorkspaceTransport, requestWorkspaceTransport, workspaceEndpoint } from '../src/workspace-service/transport.js';
import { resolveWindowsPipeHelper } from '../src/workspace-service/windows-helper-path.js';

test('连接失败保留底层系统错误码供桌面判断端点是否明确不存在', async () => {
  const fallbackTmp = process.platform === 'darwin' ? '/private/tmp' : '/tmp';
  const absentName = `sm-absent-${Date.now()}.sock`;
  const candidate = path.join(await realpath(os.tmpdir()), absentName);
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\stonemark-absent-${Date.now()}`
    : (Buffer.byteLength(candidate) <= 96 ? candidate : path.join(fallbackTmp, absentName));
  await assert.rejects(requestWorkspaceTransport(endpoint, {}, 500), (error: Error & { code?: string; connectionCode?: string }) => {
    assert.equal(error.code, 'CONNECT_FAILED');
    assert.ok(['ENOENT', 'ECONNREFUSED'].includes(error.connectionCode ?? ''));
    return true;
  });
});

test('Unix 传输支持中文请求、私有权限、拒绝第二实例并关闭', { skip: process.platform === 'win32' }, async () => {
  await assert.rejects(requestWorkspaceTransport('relative.sock', {}), { code: 'INVALID_ENDPOINT' });
  await assert.rejects(requestWorkspaceTransport(path.join(os.tmpdir(), 'x'.repeat(120)), {}), { code: 'INVALID_ENDPOINT' });
  const savedPipe = process.env.STONEMARK_PIPE;
  try {
    delete process.env.STONEMARK_PIPE;
    const defaultEndpoint = workspaceEndpoint();
    assert.ok(Buffer.byteLength(defaultEndpoint) <= 96, `默认 Unix 端点路径过长：${defaultEndpoint}`);
    if (process.platform === 'darwin') {
      process.env.STONEMARK_PIPE = '/tmp/sm-custom/w.sock';
      assert.equal(workspaceEndpoint(), '/private/tmp/sm-custom/w.sock');
    }
  } finally {
    if (savedPipe === undefined) delete process.env.STONEMARK_PIPE;
    else process.env.STONEMARK_PIPE = savedPipe;
  }
  const canonicalTmp = await realpath(os.tmpdir());
  const baseTmp = Buffer.byteLength(path.join(canonicalTmp, 'sm-tr-xxxxxx', 'unsafe', 'bad.sock')) <= 96
    ? canonicalTmp
    : (process.platform === 'darwin' ? '/private/tmp' : '/tmp');
  const root = await mkdtemp(path.join(baseTmp, 'sm-tr-'));
  const endpoint = path.join(root, 'service.sock');
  let service: Awaited<ReturnType<typeof startWorkspaceTransport>> | undefined;
  try {
    const staleOwner = spawn(process.execPath, ['--input-type=module', '-e', `import net from 'node:net'; const s=net.createServer(); s.listen(${JSON.stringify(endpoint)},()=>process.stdout.write('ready\\n'));`], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((resolve, reject) => { staleOwner.stdout.setEncoding('utf8'); staleOwner.stdout.on('data', chunk => { if (String(chunk).includes('ready')) resolve(); }); staleOwner.once('error', reject); staleOwner.once('exit', code => { if (code) reject(new Error(`stale socket owner exited ${code}`)); }); });
    staleOwner.kill('SIGKILL'); await once(staleOwner, 'exit');
    service = await startWorkspaceTransport(endpoint, '', async request => ({ echo: request }));
    assert.equal((await stat(root)).mode & 0o777, 0o700);
    assert.equal((await stat(endpoint)).mode & 0o777, 0o600);
    await assert.rejects(startWorkspaceTransport(endpoint, '', () => null), { code: 'ENDPOINT_OCCUPIED' });
    const result = await requestWorkspaceTransport(endpoint, { title: '中文' }) as { echo: { title: string } };
    assert.equal(result.echo.title, '中文');
    await service.close(); service = undefined;
    const unsafe = path.join(root, 'unsafe');
    const { mkdir, chmod } = await import('node:fs/promises');
    await mkdir(unsafe, { mode: 0o755 }); await chmod(unsafe, 0o755);
    await assert.rejects(startWorkspaceTransport(path.join(unsafe, 'bad.sock'), '', () => null), { code: 'UNSAFE_DIRECTORY' });
  } finally { await service?.close(); await rm(root, { recursive: true, force: true }); }
});

test('Windows helper 传输真实连接、并发请求、单实例及重连', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(requestWorkspaceTransport('\\\\remote\\pipe\\stonemark', {}), { code: 'INVALID_ENDPOINT' });
  const savedPipe = process.env.STONEMARK_PIPE, savedUser = process.env.USERNAME, savedGenericUser = process.env.USER;
  delete process.env.STONEMARK_PIPE; delete process.env.USERNAME; delete process.env.USER;
  const identityEndpoint = workspaceEndpoint();
  if (savedPipe !== undefined) process.env.STONEMARK_PIPE = savedPipe;
  if (savedUser !== undefined) process.env.USERNAME = savedUser;
  if (savedGenericUser !== undefined) process.env.USER = savedGenericUser;
  assert.match(identityEndpoint, /^\\\\\.\\pipe\\stonemark-workspace-[a-f0-9]{24}$/);
  const endpoint = `\\\\.\\pipe\\stonemark-test-${process.pid}-${Date.now()}`;
  const helper = resolveWindowsPipeHelper(path.resolve('src/workspace-service'));
  const service = await startWorkspaceTransport(endpoint, helper, async req => ({ echo: req }));
  try {
    await assert.rejects(startWorkspaceTransport(endpoint, helper, () => null));
    const broken = net.createConnection(endpoint);
    await new Promise<void>((resolve, reject) => { broken.once('connect', resolve); broken.once('error', reject); });
    broken.destroy();
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => requestWorkspaceTransport(endpoint, { i, text: '中文' })));
    assert.equal(results.length, 5);
    for (let i=0;i<5;i++) assert.equal((results[i] as {echo:{i:number}}).echo.i,i);
  } finally { await service.close(); }
  const again = await startWorkspaceTransport(endpoint, helper, req => req);
  try { assert.deepEqual(await requestWorkspaceTransport(endpoint,{reconnected:true}),{reconnected:true}); } finally { await again.close(); }
});

test('Windows helper 返回稳定目录身份并拒绝文件和目录联接', { skip: process.platform !== 'win32' }, async () => {
  const { mkdir, writeFile, rename, symlink, rm } = await import('node:fs/promises');
  const root = await mkdtemp(path.join(os.tmpdir(), 'StoneMark 目录身份 中文 '));
  const helper = resolveWindowsPipeHelper(path.resolve('src/workspace-service'));
  const query = (target: string) => spawnSync(helper, ['--directory-identity', target], { encoding: 'utf8', windowsHide: true });
  try {
    const dir = path.join(root, '订单 原型'); const moved = path.join(root, '移动后');
    await mkdir(dir);
    const first = query(dir);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /^win32:[0-9a-f]{16}:[0-9a-f]{32}\r?\n$/);
    assert.equal(query(dir).stdout, first.stdout);
    await rename(dir, moved); await mkdir(dir);
    const replacement = query(dir);
    assert.equal(replacement.status, 0, replacement.stderr);
    assert.notEqual(replacement.stdout, first.stdout);
    const file = path.join(root, '普通文件'); await writeFile(file, 'x');
    assert.notEqual(query(file).status, 0);
    const junction = path.join(root, '目录联接'); await symlink(moved, junction, 'junction');
    assert.notEqual(query(junction).status, 0);
    const longDir = path.join(root, ...Array.from({ length: 14 }, (_, i) => `层级${String(i).padStart(2, '0')}-${'x'.repeat(15)}`));
    await mkdir(longDir, { recursive: true });
    assert.ok(longDir.length > 260, `测试路径长度应超过 MAX_PATH：${longDir.length}`);
    const longResult = query(longDir);
    assert.equal(longResult.status, 0, longResult.stderr);
    assert.match(longResult.stdout, /^win32:[0-9a-f]{16}:[0-9a-f]{32}\r?\n$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
