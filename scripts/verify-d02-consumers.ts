import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

const root = process.cwd();
const artifacts = path.resolve(root, '.artifacts/d02');
const sample = path.join(root, 'samples/orders-r18');
const run = `${Date.now()}-${randomBytes(5).toString('hex')}`;
const workspace = path.join(artifacts, `consumer 根 ${run}`);
const cwd = path.join(artifacts, 'consumer-cwd', run);
const data = path.join(artifacts, 'consumer-data', run);
const pipe = `\\\\.\\pipe\\stonemark-d02-${run}`;
const node = process.execPath;
const serviceEntry = path.join(root, 'dist/workspace-service/main.js');
const packageRoot = path.join(artifacts, 'package/StoneMark-win32-x64');
const stonemark = path.join(packageRoot, 'StoneMark.exe');
const serviceCmd = path.join(packageRoot, 'StoneMark-Service.cmd');
const packagedMcp = path.join(packageRoot, 'resources/app/dist/mcp-cli/main.js');
const evidenceId = `consumer-${run}`;
const bytes = Buffer.alloc(1024 * 1024 + 137);
for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31 + (i >>> 8)) & 255;
const sha256 = createHash('sha256').update(bytes).digest('hex');
const report: Record<string, unknown> = { run, pipe, invocation: 'node --experimental-sqlite --import tsx scripts/verify-d02-consumers.ts', status: 'failed', commands: [], checks: [], workspace: path.basename(workspace), evidenceId, expectedBytes: bytes.length, expectedSha256: sha256 };
const children = new Set<ChildProcess>();
const processOutput = new WeakMap<ChildProcess, { stdout: string; stderr: string }>();
let service: ChildProcess | undefined;
let servicePid: number | undefined;
function check(name: string, passed: boolean, detail?: unknown) { (report.checks as unknown[]).push({ name, passed, detail }); if (!passed) throw new Error(`${name} 验收失败：${JSON.stringify(detail)}`); }
function record(name: string, command: string, code: number | null, stdout: string, stderr: string) { (report.commands as unknown[]).push({ name, command, exitCode: code, stdout: stdout.slice(-5000), stderr: stderr.slice(-5000) }); }
function launch(command: string, args: string[], env: NodeJS.ProcessEnv, cwdPath = cwd, verbatimArguments = false) {
  const child = spawn(command, args, { cwd: cwdPath, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: verbatimArguments }); children.add(child);
  const output = { stdout: '', stderr: '' }; processOutput.set(child, output);
  child.stdout?.on('data', chunk => { output.stdout += chunk.toString(); }); child.stderr?.on('data', chunk => { output.stderr += chunk.toString(); });
  child.once('close', () => children.delete(child)); return child;
}
async function finish(child: ChildProcess, ms = 10000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  let stdout = ''; let stderr = ''; child.stdout?.on('data', x => { stdout += x.toString(); }); child.stderr?.on('data', x => { stderr += x.toString(); });
  let timer: NodeJS.Timeout;
  const result = await Promise.race([new Promise<{ code: number | null }>(resolve => child.once('close', code => resolve({ code }))), new Promise<{ code: null }>(resolve => { timer = setTimeout(() => resolve({ code: null }), ms); })]);
  clearTimeout(timer!);
  if (result.code === null) { child.kill(); await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(2000)]); }
  return { code: result.code, stdout, stderr };
}
async function ready(child: ChildProcess, needle: string) {
  let output = ''; let settled = false;
  return await new Promise<string>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); child.stderr?.off('data', onData); child.stdout?.off('data', onData); child.off('exit', onExit); };
    const done = (error?: Error) => { if (settled) return; settled = true; cleanup(); error ? reject(error) : resolve(output); };
    const onData = (chunk: Buffer) => { output += chunk.toString(); if (output.includes(needle)) done(); };
    const onExit = (code: number | null) => done(new Error(`服务退出 ${code}: ${output}`));
    const timer = setTimeout(() => done(new Error(`等待服务标记超时 ${needle}: ${output}`)), 20000);
    child.stderr?.on('data', onData); child.stdout?.on('data', onData); child.once('exit', onExit);
    if (child.exitCode !== null) onExit(child.exitCode);
  });
}
const env = (workspaceId?: string) => {
  const value: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: data };
  delete value.STONEMARK_INSTANCE_ID;
  if (workspaceId) value.STONEMARK_WORKSPACE_ID = workspaceId;
  return value;
};
async function stopService() {
  if (!service) return; const child = service;
  if (child.pid && child.exitCode === null) {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let timer: NodeJS.Timeout;
    const killerExit = await Promise.race([new Promise<number | null>(resolve => killer.once('close', resolve)), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 5000); })]);
    clearTimeout(timer!);
    (report as any).serviceTermination = { cmdPid: child.pid, serviceInstancePid: servicePid, taskkillExitCode: killerExit };
  }
  servicePid = undefined;
  if (child.exitCode === null) { child.kill(); await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(10000)]); }
  const output = processOutput.get(child) ?? { stdout: '', stderr: '' };
  record('workspace service lifecycle', `${child.spawnfile} ${child.spawnargs.join(' ')}`, child.exitCode, output.stdout, output.stderr); service = undefined;
}
async function startMcp(workspaceId: string) {
  const mcp = launch(stonemark, [packagedMcp], { ...env(workspaceId), ELECTRON_RUN_AS_NODE: '1' });
  let stdout = ''; let stderr = ''; let buffer = ''; const replies = new Map<number, (x: any) => void>(); let n = 0;
  mcp.stdout!.on('data', chunk => { stdout += chunk.toString(); buffer += chunk.toString(); for (;;) { const i = buffer.indexOf('\n'); if (i < 0) break; const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); try { const m = JSON.parse(line); if (typeof m.id === 'number') replies.get(m.id)?.(m); } catch { /* 保留非法 stdout 以便验收失败报告 */ } } });
  mcp.stderr!.on('data', x => { stderr += x.toString(); });
  const req = (method: string, params: unknown) => new Promise<any>((resolve, reject) => { const id = ++n; const timer = setTimeout(() => reject(new Error(`MCP ${method} 超时`)), 12000); replies.set(id, x => { clearTimeout(timer); replies.delete(id); resolve(x); }); mcp.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  try {
    const init = await req('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'd02-consumer-check', version: '1' } });
    mcp.stdin!.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const list = await req('tools/list', {}); const names = list.result?.tools?.map((x: any) => x.name) ?? [];
    const context = await req('tools/call', { name: 'project_get_context', arguments: {} });
    const content = context.result?.content?.find((x: any) => x.type === 'text')?.text; const parsed = JSON.parse(content ?? '{}');
    check('MCP initialize/tools/list/context', !!init.result && names.includes('project_get_context') && parsed.workspaceId === workspaceId && parsed.kind === 'workspace' && parsed.storage?.evidenceCount === 1, { init: !!init.result, names, context: parsed });
    const denied = await req('tools/call', { name: 'project_get_context', arguments: { workspaceId: `unauthorized-${run}` } });
    check('MCP 拒绝未授权工作区', denied.result?.isError === true && String(denied.result?.content?.[0]?.text).includes('WORKSPACE_MISMATCH'), denied);
    check('MCP stdout 仅含 JSON-RPC', stdout.trim().split(/\r?\n/).every(line => { try { JSON.parse(line); return true; } catch { return false; } }), { stdout: stdout.slice(-1000), stderr: stderr.slice(-1000) });
    return parsed;
  } finally { mcp.stdin!.end(); await Promise.race([new Promise(resolve => mcp.once('close', resolve)), delay(5000)]); if (mcp.exitCode === null) mcp.kill(); record('MCP', `${stonemark} ${packagedMcp} (Electron Node mode)`, mcp.exitCode, stdout, stderr); }
}
async function main() {
  await mkdir(artifacts, { recursive: true }); await mkdir(cwd, { recursive: true }); await mkdir(data, { recursive: true });
  await cp(sample, workspace, { recursive: true });
  service = launch(node, ['--experimental-sqlite', serviceEntry, '--workspace', workspace], env(), cwd);
  const firstReady = await ready(service, '工作区服务启动');
  const registry = JSON.parse(await readFile(path.join(data, 'workspaces.json'), 'utf8')) as { entries: { workspaceId: string; directory: string }[] };
  const registered = registry.entries.find(entry => entry.directory === workspace);
  check('登记表含本次隔离副本', !!registered, registry.entries.map(entry => ({ workspaceId: entry.workspaceId, directory: path.basename(entry.directory) })));
  const workspaceId = registered!.workspaceId;
  const contextReply = await requestWorkspaceTransport(pipe, { method: 'project_get_context', workspaceId }) as any;
  check('本机服务登记副本工作区', Boolean(contextReply.kind === 'workspace' && contextReply.project?.projectId), { workspaceId, kind: contextReply.kind });
  const save = await requestWorkspaceTransport(pipe, { method: 'evidence_save_object', workspaceId, evidenceId, base64: bytes.toString('base64') }) as any;
  const actual = await requestWorkspaceTransport(pipe, { method: 'evidence_get_object', workspaceId, evidenceId }) as any;
  check('服务进程保存并读回证据对象', save.sha256 === sha256 && save.sizeBytes === bytes.length && Buffer.from(actual.base64, 'base64').equals(bytes), save);
  await stopService();
  const db = new DatabaseSync(path.join(workspace, '.stonemark', 'reviews.sqlite3'), { readOnly: true });
  const before = db.prepare('SELECT sequence, (SELECT COUNT(*) FROM evidence_objects) AS evidenceCount FROM workspace_meta').get() as any; db.close();
  check('SQLite 持久记录序列与证据计数', before.sequence === 1 && before.evidenceCount === 1, before);
  const restart = launch('cmd.exe', ['/d', '/s', '/c', `""${serviceCmd}""`], env(), cwd, true);
  service = restart;
  const secondReady = await ready(restart, '工作区服务启动');
  const serviceInstance = secondReady.match(/实例\s+stonemark-(\d+)-/);
  check('试包服务入口返回本轮实例身份', !!serviceInstance, secondReady.slice(-1000));
  servicePid = Number(serviceInstance![1]);
  const afterContext = await requestWorkspaceTransport(pipe, { method: 'project_get_context', workspaceId }) as any;
  const afterObject = await requestWorkspaceTransport(pipe, { method: 'evidence_get_object', workspaceId, evidenceId }) as any;
  check('打包服务免 --workspace 恢复登记及对象', afterContext.workspaceId === workspaceId && afterContext.instanceId !== contextReply.instanceId && afterContext.storage.sequence === before.sequence && afterContext.storage.evidenceCount === 1 && Buffer.from(afterObject.base64, 'base64').equals(bytes), { first: contextReply.instanceId, second: afterContext.instanceId, storage: afterContext.storage });
  report.serviceReady = [firstReady.slice(-1000), secondReady.slice(-1000)];
  const mcp = await startMcp(workspaceId);
  const desktop = await finish(launch(stonemark, ['--d02-check', `--d01-user-data=${path.join(artifacts, 'user-data', run)}`], { ...env(workspaceId), ELECTRON_DISABLE_GPU: '1' }, cwd), 90000);
  record('打包 Electron D02 check', `${stonemark} --d02-check --d01-user-data=<.artifacts/d02 isolation>`, desktop.code, desktop.stdout, desktop.stderr);
  const instanceMatch = desktop.stdout.match(/^instanceId=(.+)$/m); const wsMatch = desktop.stdout.match(/^workspaceId=(.+)$/m); const storageMatch = desktop.stdout.match(/^storage=(.+)$/m);
  const desktopStorage = storageMatch ? JSON.parse(storageMatch[1]!) : {};
  check('打包 Electron 消费重启后的真实工作区', desktop.code === 0 && desktop.stdout.includes('D02_CHECK_OK') && wsMatch?.[1] === workspaceId && instanceMatch?.[1] === afterContext.instanceId && desktopStorage.sequence === before.sequence && desktopStorage.evidenceCount === 1 && mcp.instanceId === afterContext.instanceId, { exitCode: desktop.code, stdout: desktop.stdout, stderr: desktop.stderr, mcpInstanceId: mcp.instanceId });
  report.finalWorkspaceId = workspaceId; report.instanceIds = [contextReply.instanceId, afterContext.instanceId]; report.sqlite = before;
}
try { await main(); report.status = 'passed'; }
catch (error) { report.error = String(error); process.exitCode = 1; }
finally {
  await stopService();
  for (const child of children) { child.kill(); }
  const output = path.join(artifacts, 'consumers-verification.json');
  await writeFile(output, JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n证据文件：${output}\n`);
}
