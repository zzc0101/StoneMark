import { spawn, type ChildProcessWithoutNullStreams, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';

const root = process.cwd();
const d02 = process.argv.includes('--d02');
const artifactRoot = path.resolve(process.env.STONEMARK_VERIFY_ROOT ?? path.join(root, '.artifacts', d02 ? 'd02' : 'd01'));
const artifactRelative = path.relative(path.join(root, '.artifacts'), artifactRoot);
const isRegression = d02 && ['d03', 'd04', 'd05', 'd06'].some(name => artifactRelative === path.join(name, 'regression'));
if (path.isAbsolute(artifactRelative) || (d02 ? artifactRelative !== 'd02' && !isRegression : artifactRelative !== 'd01')) throw new Error(`验证产物目录必须是 .artifacts/${d02 ? 'd02' : 'd01'} 或已登记的 D03/D04/D05 回归目录`);
const runId = `${process.pid}-${randomBytes(5).toString('hex')}`;
const pipe = `\\\\.\\pipe\\stonemark-d01-${runId}`;
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const packaged = path.join(path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(root, '.artifacts', d02 ? 'd02' : 'd01', 'package')), 'StoneMark-win32-x64', 'StoneMark.exe');
const mcpCli = path.join(root, 'dist', 'mcp-cli', 'main.js');
const serviceEntry = path.join(root, 'dist', 'workspace-service', 'main.js');
const evidence: Record<string, unknown> = { runId, pipe, commands: [], checks: [], screenshots: [] };
let service: ChildProcessByStdio<null, Readable, Readable> | undefined;

function log(name: string, command: string, exitCode: number | null, stdout = '', stderr = '') {
  (evidence.commands as unknown[]).push({ name, command, exitCode, stdout: stdout.slice(-8000), stderr: stderr.slice(-8000) });
}
function pushCheck(name: string, passed: boolean, detail?: unknown) {
  (evidence.checks as unknown[]).push({ name, passed, detail });
}
function spawnCaptured(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd ?? root, env: options.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    let stdout = ''; let stderr = ''; let finished = false; let timedOut = false;
    const timer = setTimeout(() => { if (!finished) { timedOut = true; child.kill(); } }, options.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.once('error', (error) => { clearTimeout(timer); if (!finished) { finished = true; reject(error); } });
    child.once('close', (code) => { finished = true; clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  });
}
function waitForText(child: ChildProcessByStdio<null, Readable, Readable>, needle: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { cleanup(); reject(new Error(`等待服务就绪超时：${needle}；输出=${output}`)); }, timeoutMs);
    const onData = (chunk: Buffer) => { output += chunk.toString(); if (output.includes(needle)) { cleanup(); resolve(); } };
    const onExit = (code: number | null) => { cleanup(); reject(new Error(`服务提前退出（${code}）：${output}`)); };
    const cleanup = () => { clearTimeout(timer); child.stderr.off('data', onData); child.stdout.off('data', onData); child.off('exit', onExit); };
    child.stderr.on('data', onData); child.stdout.on('data', onData); child.once('exit', onExit);
  });
}
async function runMcp(): Promise<{ instanceId: string; workspaceId: string }> {
  const child = spawn(process.execPath, [mcpCli], { cwd: root, env: { ...process.env, STONEMARK_PIPE: pipe }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = ''; let stderr = ''; let nextId = 0;
  const pending = new Map<number, (value: Record<string, unknown>) => void>();
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    for (;;) {
      const index = buffer.indexOf('\n'); if (index < 0) break;
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      try { const message = JSON.parse(line) as Record<string, unknown>; if (typeof message.id === 'number') pending.get(message.id)?.(message); } catch { /* MCP stdout must be JSON-RPC; malformed diagnostics are retained below. */ }
    }
  });
  const request = (method: string, params: unknown, timeoutMs = 10000) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = ++nextId; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP 请求超时：${method}`)); }, timeoutMs);
    pending.set(id, (value) => { clearTimeout(timer); pending.delete(id); resolve(value); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  try {
    const initialized = await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stonemark-d01-verifier', version: '0.1.0' } });
    pushCheck('MCP initialize', !!initialized.result);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const listing = await request('tools/list', {});
    const tools = ((listing.result as { tools?: { name: string }[] })?.tools ?? []).map((tool) => tool.name);
    pushCheck('MCP tools/list', tools.includes('project_get_contract') && tools.includes('project_get_context'), tools);
    const contract = await request('tools/call', { name: 'project_get_contract', arguments: {} });
    pushCheck('MCP project_get_contract', !!contract.result);
    const contextReply = await request('tools/call', { name: 'project_get_context', arguments: {} });
    const content = (contextReply.result as { content?: { text?: string }[] })?.content?.[0]?.text;
    if (!content) throw new Error('MCP project_get_context 未返回文本');
    const context = JSON.parse(content) as { instanceId: string; workspaceId: string; revisionId: string };
    pushCheck('MCP project_get_context', context.workspaceId === 'ws-orders-demo' && context.revisionId === 'R18', context);
    log('MCP stdio', `node ${mcpCli} (NDJSON initialize/tools/list/tools/call)`, 0, JSON.stringify(context), stderr);
    return context;
  } finally {
    child.stdin.end();
    child.kill();
    await Promise.race([once(child, 'close'), new Promise((resolve) => setTimeout(resolve, 1500))]);
  }
}
function parseSmoke(stdout: string) {
  if (!stdout.includes('D01_SMOKE_OK')) throw new Error(`Smoke 未成功标记：${stdout.slice(-3000)}`);
  const instanceId = stdout.match(/^instanceId=(.+)$/m)?.[1];
  const workspaceId = stdout.match(/^workspaceId=(.+)$/m)?.[1];
  if (!instanceId || !workspaceId) throw new Error('Smoke 输出缺少服务身份');
  return { instanceId, workspaceId, output: stdout.slice(-5000) };
}

async function main() {
  if (isRegression) {
    const artifactsPath = path.join(root, '.artifacts');
    const regressionParent = path.dirname(artifactRoot);
    for (const directory of [artifactsPath, regressionParent]) {
      const details = await lstat(directory);
      if (!details.isDirectory() || details.isSymbolicLink()) throw new Error(`验证产物目录不能是符号链接或联接点：${directory}`);
      const actual = await realpath(directory);
      const relative = path.relative(root, actual);
      if (path.isAbsolute(relative) || relative.startsWith(`..${path.sep}`)) throw new Error(`验证产物目录必须位于仓库内：${directory}`);
    }
    await mkdir(artifactRoot, { recursive: true });
    const details = await lstat(artifactRoot);
    if (!details.isDirectory() || details.isSymbolicLink()) throw new Error(`验证产物目录不能是符号链接或联接点：${artifactRoot}`);
    const actual = await realpath(artifactRoot);
    const relative = path.relative(root, actual);
    if (path.isAbsolute(relative) || relative.startsWith(`..${path.sep}`)) throw new Error(`验证产物目录必须位于仓库内：${artifactRoot}`);
  } else {
    await mkdir(artifactRoot, { recursive: true });
  }
  const cwdRoot = path.join(artifactRoot, 'cwd', runId);
  const profileRoot = path.join(artifactRoot, 'profiles', runId);
  await mkdir(cwdRoot, { recursive: true });
  await mkdir(profileRoot, { recursive: true });

  service = spawn(process.execPath, ['--experimental-sqlite', serviceEntry], { cwd: root, env: { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: path.join(artifactRoot, 'service-data', runId) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  await waitForText(service, '工作区服务启动', 15000);
  log('workspace service', `node ${serviceEntry}`, 0, '', 'ready marker observed');
  const context = await runMcp();

  const commonEnv = { ...process.env, STONEMARK_PIPE: pipe };
  const devShot = path.join(artifactRoot, `dev-${runId}.png`);
  let devResult: ReturnType<typeof parseSmoke> | undefined;
  try {
    const dev = await spawnCaptured(electron, [root, '--d01-smoke', `--d01-user-data=${path.join(profileRoot, 'dev')}`], { cwd: cwdRoot, env: { ...commonEnv, STONEMARK_D01_SCREENSHOT: devShot }, timeoutMs: 90000 });
    log('development Electron smoke', `${electron} ${root} --d01-smoke`, dev.code, dev.stdout, dev.stderr);
    if (dev.timedOut) throw new Error(`开发版 Electron smoke 超时。stdout=${dev.stdout.slice(-2000)} stderr=${dev.stderr.slice(-2000)}`);
    if (dev.code !== 0) throw new Error(`开发版 Electron 退出 ${dev.code}：${dev.stderr.slice(-2500)}`);
    devResult = parseSmoke(dev.stdout);
    pushCheck('开发版桌面服务身份与 MCP 一致', devResult.instanceId === context.instanceId && devResult.workspaceId === context.workspaceId, { desktop: devResult, mcp: context });
    pushCheck('开发版截图已生成', (await stat(devShot)).size > 1000);
    (evidence.screenshots as string[]).push(devShot);
  } catch (error) {
    pushCheck('开发版桌面 smoke', false, String(error));
  }

  const packageShot = path.join(artifactRoot, `package-${runId}.png`);
  let packagedResult: ReturnType<typeof parseSmoke> | undefined;
  try {
    const packagedRun = await spawnCaptured(packaged, ['--d01-smoke', `--d01-user-data=${path.join(profileRoot, 'packaged')}`], { cwd: cwdRoot, env: { ...commonEnv, STONEMARK_D01_SCREENSHOT: packageShot }, timeoutMs: 90000 });
    log('packaged Electron smoke', `${packaged} --d01-smoke (cwd isolated)`, packagedRun.code, packagedRun.stdout, packagedRun.stderr);
    if (packagedRun.timedOut) throw new Error(`打包版 Electron smoke 超时。stdout=${packagedRun.stdout.slice(-2000)} stderr=${packagedRun.stderr.slice(-2000)}`);
    if (packagedRun.code !== 0) throw new Error(`打包版 StoneMark.exe 退出 ${packagedRun.code}：${packagedRun.stderr.slice(-2500)}`);
    packagedResult = parseSmoke(packagedRun.stdout);
    pushCheck('打包版桌面服务身份与 MCP 一致', packagedResult.instanceId === context.instanceId && packagedResult.workspaceId === context.workspaceId, { desktop: packagedResult, mcp: context });
    pushCheck('打包版截图已生成', (await stat(packageShot)).size > 1000);
    (evidence.screenshots as string[]).push(packageShot);
  } catch (error) {
    pushCheck('打包版桌面 smoke', false, String(error));
  }
  (evidence as Record<string, unknown>).mcpContext = context;
  (evidence as Record<string, unknown>).developmentSmoke = devResult;
  (evidence as Record<string, unknown>).packagedSmoke = packagedResult;
  const failed = (evidence.checks as { passed: boolean; name: string }[]).filter((check) => !check.passed);
  if (failed.length) throw new Error(`有 ${failed.length} 项验收失败：${failed.map((check) => check.name).join('、')}`);
}

try {
  await main();
  (evidence as Record<string, unknown>).status = 'passed';
} catch (error) {
  (evidence as Record<string, unknown>).status = 'failed';
  (evidence as Record<string, unknown>).error = String(error);
  process.exitCode = 1;
} finally {
  if (service && !service.killed) {
    service.kill();
    await Promise.race([once(service, 'close'), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  const output = path.join(artifactRoot, 'windows-verification.json');
  await writeFile(output, JSON.stringify(evidence, null, 2), 'utf8');
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n证据文件：${output}\n`);
}
