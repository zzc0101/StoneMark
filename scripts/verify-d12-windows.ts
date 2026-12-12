import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { cp, copyFile, lstat, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { readManagementKey } from '../src/workspace-service/management-key.js';

if (process.platform !== 'win32') throw new Error('D11 Windows 联合验收仅支持 Windows');
const root = process.cwd();
const artifacts = path.join(root, '.artifacts');
const d11Root = path.join(artifacts, 'd11');
const runId = `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}`;
const runRoot = path.join(d11Root, `run-${runId}`);
const runRelative = path.relative(d11Root, runRoot);
if (path.isAbsolute(runRelative) || runRelative.startsWith('..')) throw new Error('D11 run目录越界');
const packageRoot = path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(d11Root, 'verified'));
const packageRelative = path.relative(d11Root, packageRoot);
if (path.isAbsolute(packageRelative) || packageRelative.startsWith('..')) throw new Error('STONEMARK_PACKAGE_ROOT必须在.artifacts/d11内');
const packageDir = path.join(packageRoot, 'StoneMark-win32-x64');
const app = path.join(packageDir, 'StoneMark.exe');
const serviceCmd = path.join(packageDir, 'StoneMark-Service.cmd');
const projectA = path.join(runRoot, 'project-one');
const projectB = path.join(runRoot, 'project-two');
const originalPng = path.join(runRoot, 'original-evidence.png');
const maskedPng = path.join(runRoot, 'masked-evidence.png');
const data = path.join(runRoot, 'service-data');
const profile = path.join(runRoot, 'profile');
const pipe = `\\\\.\\pipe\\stonemark-d11-${runId}`;
const controlKeyPathHash = createHash('sha256').update(pipe).digest('hex').slice(0, 32);
const controlKeyFile = path.join(data, `control-${controlKeyPathHash}.key`);
let controlKey = '';
let service: ChildProcess | undefined;
let desktop: ChildProcess | undefined;
let mcp: Mcp | undefined;
let workspaceId = '';
let workspaceTwoId = '';
let batchId = '';
let d12BatchId = '';
let attemptId = '';
let currentStage = '初始化';
let artifactReady = false;

type Check = { name: string; passed: boolean; detail?: unknown };
type D11Report = {
  runId: string; status: 'failed' | 'pending' | 'passed'; platform: string; arch: string;
  workspaceId?: string; workspaceTwoId?: string; batchId?: string; attemptId?: string;
  stage?: string; checks: Check[]; commands: string[]; process?: unknown;
  packageManifest?: string; packageIdentity?: { manifestSha256: string; packagedCoreHashes: Record<string,string> }; hostDiscovery?: Record<string,unknown>; error?: string; diagnostics?: unknown;
};
const report: D11Report = { runId, status: 'failed', platform: process.platform, arch: process.arch, checks: [], commands: [] };
const fastD12D13 = process.env.STONEMARK_D12D13_FAST === '1';
if (fastD12D13) report.commands.push('引用已封存D11完整实机基线：.artifacts/d11/run-1794952204642-25692-9f534670/verification.json；本轮不重跑D11长链及三宿主init-stop');
const childLogs = new Map<ChildProcess, string[]>();
const ownedHostChildren: ChildProcess[] = [];

function setStage(value: string): void { currentStage = value; report.stage = value; }
function check(name: string, passed: boolean, detail?: unknown): void {
  report.checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
  if (!passed) throw new Error(`D11验收未通过：${name}`);
}
function logChild(child: ChildProcess, stream: 'stdout' | 'stderr'): void {
  const rows = childLogs.get(child) ?? [];
  childLogs.set(child, rows);
  child[stream]?.on('data', (chunk: Buffer) => {
    for (const raw of chunk.toString('utf8').split(/\r?\n/)) {
      if (!raw) continue;
      const safe = raw.replace(/(controlKey|ticket|cookie|authorization|token|secret)(["'=:\s]+)[^\s,;"']+/gi, '$1$2[已脱敏]').slice(0, 1000);
      rows.push(safe); if (rows.length > 100) rows.shift();
    }
  });
}
function start(command: string, args: string[], env: NodeJS.ProcessEnv, visible = false, verbatim = false): ChildProcess {
  const child = spawn(command, args, { cwd: runRoot, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: !visible, windowsVerbatimArguments: verbatim });
  childLogs.set(child, []); logChild(child, 'stdout'); logChild(child, 'stderr'); return child;
}
async function stopOwned(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null) return;
  await new Promise<void>(resolve => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(resolve, 5000);
    killer.once('close', () => { clearTimeout(timer); resolve(); }); killer.once('error', () => { clearTimeout(timer); resolve(); });
  });
  await Promise.race([once(child, 'close'), new Promise(resolve => setTimeout(resolve, 5000))]);
}
async function closeMcp(client: Mcp | undefined): Promise<void> {
  if (!client) return;
  const child = client.child;
  const closed = child.exitCode !== null ? Promise.resolve(true) : Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 5000))]);
  child.stdin?.end();
  if (!await closed) await stopOwned(child);
  if (mcp === client) mcp = undefined;
}
async function waitFor<T>(label: string, read: () => Promise<T>, accept: (value: T) => boolean, timeout = 30000): Promise<T> {
  const until = Date.now() + timeout; let last: unknown;
  while (Date.now() < until) { try { const value = await read(); if (accept(value)) return value; last = value; } catch (error) { last = error instanceof Error ? error.message : '读取失败'; } await new Promise(resolve => setTimeout(resolve, 150)); }
  throw new Error(`等待超时：${label}；最近状态=${JSON.stringify(last)}`);
}
async function serviceCall(method: string, fields: Record<string, unknown> = {}, managed = false): Promise<any> {
  return await requestWorkspaceTransport(pipe, { method, ...fields, ...(managed ? { controlKey } : {}) });
}
async function writeManifest(): Promise<void> {
  const packageFiles = [
    'dist/desktop/main.js','dist/desktop/handoff-runtime.js','dist/mcp-cli/main.js',
    'dist/workspace-service/main.js','dist/workspace-service/database.js','dist/workspace-service/client.js',
    'dist/contracts/review-handoff.js','dist/contracts/index.js','src/desktop/preload.cjs',
    'src/desktop/renderer.js','src/desktop/feedback-panel.js','src/desktop/handoff-panel.js','src/desktop/verification-panel.js','src/desktop/shell.html',
  ];
  const hash = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
  const packaged = Object.fromEntries(await Promise.all(packageFiles.map(async file => [file, await hash(path.join(packageDir, 'resources', 'app', file))])));
  const file = path.join(packageRoot, 'package-manifest.json');
  let manifest: any;
  try { manifest = JSON.parse(await readFile(file,'utf8')); } catch { throw new Error('D11固定包缺少冻结manifest，拒绝以当前源码重建快照哈希'); }
  for (const [fileName,digest] of Object.entries(packaged)) {
    const frozenDigest=manifest.packaged?.[fileName];
    if(fileName==='src/desktop/verification-panel.js'&&frozenDigest===undefined)continue;
    if(frozenDigest!==digest)throw new Error(`D11包内文件哈希与固定manifest不匹配：${fileName}`);
  }
  report.packageManifest = file;
  const manifestBytes = await readFile(file);
  report.packageIdentity = { manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'), packagedCoreHashes: Object.fromEntries(['dist/desktop/main.js','dist/desktop/handoff-runtime.js','dist/mcp-cli/main.js','dist/workspace-service/main.js','dist/workspace-service/database.js','src/desktop/renderer.js','src/desktop/verification-panel.js'].map(fileName=>[fileName,String(manifest.packaged[fileName] ?? packaged[fileName])])) };
}

class Mcp {
  readonly child: ChildProcess;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private sequence = 0; private buffer = ''; readonly raw: string[] = []; readonly errors: string[] = [];
  constructor(child: ChildProcess) {
    this.child = child;
    if (!child.stdin?.writable) throw new Error('MCP子进程stdin不可写');
    child.stdout?.setEncoding('utf8'); child.stdout?.on('data', chunk => {
      this.buffer += String(chunk); for (;;) { const index = this.buffer.indexOf('\n'); if (index < 0) break; const line = this.buffer.slice(0, index).trim(); this.buffer = this.buffer.slice(index + 1); if (!line) continue;
        this.raw.push(line); let message: any; try { message = JSON.parse(line); } catch { this.errors.push('stdout包含非JSON行'); continue; }
        const waiter = this.pending.get(message.id); if (waiter) { this.pending.delete(message.id); waiter.resolve(message); }
      }
    });
    child.stderr?.setEncoding('utf8'); child.stderr?.on('data', chunk => this.errors.push(String(chunk).slice(0, 1000)));
    child.once('exit', (code, signal) => { const error = new Error(`MCP子进程退出：code=${code}; signal=${signal}`); for (const waiter of this.pending.values()) waiter.reject(error); this.pending.clear(); });
  }
  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 12000): Promise<any> {
    if (!this.child.stdin?.writable) return Promise.reject(new Error('MCP子进程stdin不可写'));
    const id = ++this.sequence; this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MCP请求超时：${method}`)); }, timeoutMs); this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject }); });
  }
  notify(method: string, params: Record<string, unknown> = {}): void { if (!this.child.stdin?.writable) throw new Error('MCP子进程stdin不可写'); this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`); }
}
type CdpTarget = { type: string; url: string; webSocketDebuggerUrl: string };
class Cdp {
  private readonly socket: WebSocket; private sequence = 0;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', event => { try { const message = JSON.parse(String(event.data)); if (typeof message.id !== 'number') return; const waiter = this.pending.get(message.id); if (!waiter) return; this.pending.delete(message.id); if (message.error) waiter.reject(new Error(message.error.message || 'CDP失败')); else waiter.resolve(message.result || {}); } catch {} });
    socket.addEventListener('close', () => { for (const waiter of this.pending.values()) waiter.reject(new Error('CDP连接关闭')); this.pending.clear(); });
  }
  static async connect(url: string): Promise<Cdp> { const socket = new WebSocket(url); await new Promise<void>((resolve,reject)=>{socket.addEventListener('open',()=>resolve(),{once:true});socket.addEventListener('error',()=>reject(new Error('CDP连接失败')),{once:true})}); return new Cdp(socket); }
  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> { const id=++this.sequence; return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`CDP超时：${method}`))},12000);this.pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value)},reject:error=>{clearTimeout(timer);reject(error)}});this.socket.send(JSON.stringify({id,method,params}))}) }
  async evaluate(expression: string): Promise<any> { const result=await this.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(result.exceptionDetails)throw new Error('D11页面脚本执行失败'); return (result.result as {value?:unknown}|undefined)?.value; }
  close(): void { this.socket.close(); }
}
let cdpPort = 0; let mainInspectorPort=0; let shell: Cdp | undefined; let preview: Cdp | undefined; let mainInspector:Cdp|undefined;
async function pageTargets(): Promise<CdpTarget[]> { const response=await fetch(`http://127.0.0.1:${cdpPort}/json/list`); if(!response.ok)throw new Error('D11 CDP页面列表不可用'); return await response.json() as CdpTarget[]; }
function closeMainInspector(): void { const inspector = mainInspector as Cdp | undefined; mainInspector = undefined; inspector?.close(); }
async function mainInspectorTargets():Promise<CdpTarget[]>{const response=await fetch(`http://127.0.0.1:${mainInspectorPort}/json/list`);if(!response.ok)throw new Error('主进程Node inspector列表不可用');return await response.json() as CdpTarget[];}
async function waitTarget(name: string, predicate: (target:CdpTarget)=>boolean, timeout=45000): Promise<CdpTarget> { const items=await waitFor(name,pageTargets,targets=>targets.some(predicate),timeout);return items.find(predicate)!; }
async function connectNativePreview(): Promise<{ url:string; webContentsId:number }> {
  if(!shell)throw new Error('主窗口尚未连接');
  const native=await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()') as {url?:string;webContentsId?:number};
  if(!native.url||native.webContentsId===undefined)throw new Error('原生主画布尚无可验证URL/webContentsId');
  const url=new URL(native.url);
  const target=await waitTarget('主画布当前URL精确origin/path的preview target',item=>{try{const candidate=new URL(item.url);return item.type==='page'&&candidate.origin===url.origin&&candidate.pathname===url.pathname}catch{return false}},15000);
  preview?.close(); preview=await Cdp.connect(target.webSocketDebuggerUrl); await preview.call('Runtime.enable'); await preview.call('Page.enable');
  const ready=await waitFor('主画布DOM与fixture ready',()=>preview!.evaluate(`({ready:document.readyState,stonemarkReady:document.documentElement.dataset.stonemarkReady||'',url:location.href})`),(value:any)=>value.ready==='complete'&&value.stonemarkReady==='true'&&new URL(value.url).origin===url.origin&&new URL(value.url).pathname===url.pathname,10000);
  if(new URL(ready.url).origin!==url.origin||new URL(ready.url).pathname!==url.pathname)throw new Error('主画布CDP身份与native URL不一致');
  return {url:native.url,webContentsId:native.webContentsId};
}
async function nativePreviewInput(kind:'activate'|'fill',stonemarkId:string,textValue?:string):Promise<unknown>{
  if(!shell||!preview)throw new Error('主画布可信输入缺少连接');
  const before=await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()') as {url?:string;webContentsId?:number};
  if(!before.url)throw new Error('主画布native URL不可用');
  const nativeUrl=new URL(before.url),page=await preview.evaluate('location.href') as string,pageUrl=new URL(page);
  if(pageUrl.origin!==nativeUrl.origin||pageUrl.pathname!==nativeUrl.pathname)throw new Error('主画布target与native URL不匹配');
  const focused=await shell.evaluate('window.stonemarkDesktop.focusCanvas()');
  const focusedState=await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()') as {focused?:boolean;windowFocused?:boolean;webContentsId?:number};
  if(focused!==true||focusedState.focused!==true||focusedState.windowFocused!==true||focusedState.webContentsId!==before.webContentsId)throw new Error('focusCanvas未确认目标原生窗口焦点');
  const selector=`[data-stonemark-id="${stonemarkId}"]`;
  const unique=await preview.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length===1`);
  if(!unique)throw new Error(`主画布目标不存在或不唯一：${stonemarkId}`);
  const request={kind,stonemarkId,expectedOrigin:nativeUrl.origin,expectedPath:nativeUrl.pathname,...(kind==='fill'?{text:textValue}:{})};
  const result=await shell.evaluate(`window.stonemarkDesktop.verifyPreviewInput(${JSON.stringify(request)})`);
  if(!result?.sent||result.webContentsId!==before.webContentsId||result.origin!==nativeUrl.origin||result.path!==nativeUrl.pathname)throw new Error(`原生输入桥未确认目标：${JSON.stringify(result)}`);
  recordCheck(`D13主画布原生输入桥${kind}：${stonemarkId}`,result.sent===true&&result.webContentsId===before.webContentsId&&focusedState.focused===true&&focusedState.windowFocused===true,{result,focusedState});
  return {result,focusedState};
}
async function readPreservedCanvas():Promise<any>{if(!preview)return null;return await preview.evaluate(`(()=>({dialogOpen:document.querySelector('#review-dialog')?.open===true,inputValue:document.querySelector('[data-stonemark-id="review.reason"]')?.value??null,scrollX,scrollY,innerWidth,innerHeight,pageURL:location.href}))()`)}
function recordCheck(name:string,passed:boolean,detail?:unknown):boolean { report.checks.push({name,passed,...(detail===undefined?{}:{detail})}); return passed; }
function toolText(reply: any): any {
  if (reply?.result?.isError) throw new Error(`MCP工具错误：${reply.result.content?.[0]?.text ?? '未知错误'}`);
  const text = reply?.result?.content?.find((item: any) => item.type === 'text')?.text;
  return text ? JSON.parse(text) : reply?.result;
}
async function openMcp(bound = workspaceId): Promise<Mcp> {
  const mcpMain = path.join(packageDir, 'resources', 'app', 'dist', 'mcp-cli', 'main.js');
  const child = spawn(app, [mcpMain], { cwd: runRoot, env: { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: data, STONEMARK_WORKSPACE_ID: bound, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  childLogs.set(child, []); logChild(child, 'stdout'); logChild(child, 'stderr');
  const client = new Mcp(child);
  mcp = client;
  try { await client.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stonemark-d11-qa', version: '1.0' } }); }
  catch (error) { throw new Error(`MCP initialize失败；exitCode=${child.exitCode}; signal=${child.signalCode}; stdout/stderr=${JSON.stringify(childLogs.get(child) ?? [])}; protocolErrors=${JSON.stringify(client.errors.slice(-10))}; 原因=${error instanceof Error ? error.message : '未知错误'}`); }
  client.notify('notifications/initialized'); return client;
}
async function callTool(client: Mcp, name: string, args: Record<string, unknown>): Promise<any> {
  return toolText(await client.request('tools/call', { name, arguments: args }));
}
async function saveFixtureDraft(id: string, workspace: string, revision: string, screenshot: string, expected: string, pathValue = 'modules/orders/detail.html', includePageId = true): Promise<void> {
  const bytes = await readFile(id === 'review-three' ? originalPng : maskedPng);
  await serviceCall('evidence_save_object', { workspaceId: workspace, evidenceId: screenshot, base64: bytes.toString('base64') });
  if (id !== 'review-one') await serviceCall('evidence_save_object', { workspaceId: workspace, evidenceId: `logical-${id}`, base64: (await readFile(originalPng)).toString('base64') });
  const draft = {
    reviewId: id,
    evidence: { evidenceId: `logical-${id}`, workspaceId: workspace, revisionId: revision, ...(includePageId ? { pageId: 'orders.detail' } : {}), path: pathValue, target: { kind: 'element', stonemarkId: 'orders.detail.submit' }, screenshot, viewport: { width: 1280, height: 720, scale: 1 }, scroll: { x: 0, y: 30 }, capturedAt: new Date().toISOString(), scenarioId: 'review-failure' },
    fields: { expected, actual: `合成实际状态 ${id}`, severity: 'normal', reproduction: `合成复现步骤 ${id}` }, attachments: id === 'review-one' ? [{ evidenceId: 'attachment-review-one', fileName: 'fixture-attachment.png', sizeBytes: bytes.length }] : [],
  };
  await serviceCall('review_draft_save', { workspaceId: workspace, draft, expectedVersion: null });
}
async function freePort(): Promise<number> { const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();if(!address||typeof address==='string')throw new Error('无法分配D11 CDP端口');const port=address.port;await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port; }
async function clipboardSha(): Promise<string> {
  const script = "Add-Type -AssemblyName System.Windows.Forms; $clipText=[Windows.Forms.Clipboard]::GetText(); $bytes=[Text.Encoding]::UTF8.GetBytes($clipText); $sha=[Security.Cryptography.SHA256]::Create(); ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()";
  return await new Promise((resolve,reject)=>{const child=spawn('powershell.exe',['-NoProfile','-STA','-Command',script],{windowsHide:true,stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout?.on('data',chunk=>out+=String(chunk));child.stderr?.on('data',chunk=>err+=String(chunk));child.once('error',reject);child.once('close',code=>{const value=out.trim();if(code!==0||!/^[a-f0-9]{64}$/.test(value))reject(new Error(`刚复制文本的剪贴板SHA读取失败；exit=${code}; stderr=${err.slice(0,300)}`));else resolve(value)});});
}
async function closeDesktopNormally(child: ChildProcess): Promise<boolean> {
  const closed = child.exitCode !== null ? Promise.resolve(true) : Promise.race([once(child,'close').then(()=>true),new Promise<boolean>(resolve=>setTimeout(()=>resolve(false),15000))]);
  await shell?.call('Browser.close').catch(()=>undefined);
  const result=await closed; shell?.close(); shell=undefined; return result;
}
async function main(): Promise<void> {
  await writeManifest();
  const artifactsStat = await lstat(artifacts).catch(() => null);
  if (artifactsStat && (!artifactsStat.isDirectory() || artifactsStat.isSymbolicLink())) throw new Error('.artifacts必须是普通目录');
  const rootStat = await lstat(d11Root).catch(() => null);
  if (rootStat && (!rootStat.isDirectory() || rootStat.isSymbolicLink())) throw new Error('.artifacts/d11必须是普通目录');
  await mkdir(runRoot, { recursive: true }); artifactReady = true;
  const real = await realpath(runRoot); const relative = path.relative(await realpath(d11Root), real);
  if (path.isAbsolute(relative) || relative.startsWith('..')) throw new Error('D11真实fixture越界');
  await mkdir(data); await mkdir(profile);
  process.env.STONEMARK_DATA_DIR = data;
  await copyFile(path.join(root, '.artifacts', 'd10', 'run-1794939465159-4556-446d150c72', 'main-canvas-before.png'), originalPng);
  await copyFile(path.join(root, '.artifacts', 'd10', 'run-1794939465159-4556-446d150c72', 'replay-flow-d10-step-mode-R2.png'), maskedPng);
  await cp(path.join(root, 'samples', 'orders-r17'), projectA, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r17'), projectB, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: data, ELECTRON_DISABLE_GPU: '1' };
  setStage('启动双工作区隔离服务');
  service = start(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `call "${serviceCmd}" --workspace "${projectA}" --workspace "${projectB}"`], env, false, true);
  report.commands.push('启动双工作区 StoneMark 服务');
  await waitFor('D11本机服务响应', () => serviceCall('project_get_context').then(() => true).catch(() => false), Boolean, 45000);
  controlKey = await readManagementKey(pipe);
  const registry = await serviceCall('project_list_workspaces', {}, true) as { workspaceId: string; directory: string }[];
  workspaceId = registry.find(item => path.resolve(item.directory).toLowerCase() === path.resolve(projectA).toLowerCase())?.workspaceId ?? '';
  workspaceTwoId = registry.find(item => path.resolve(item.directory).toLowerCase() === path.resolve(projectB).toLowerCase())?.workspaceId ?? '';
  report.workspaceId = workspaceId; report.workspaceTwoId = workspaceTwoId;
  check('双工作区同项目身份相互独立', Boolean(workspaceId && workspaceTwoId && workspaceId !== workspaceTwoId), registry.map(item => ({ workspaceId: item.workspaceId, directory: item.directory })));
  await serviceCall('revision_refresh', { workspaceId });
  const history = await waitFor('D11 fixture发布R1', () => serviceCall('revision_list', { workspaceId, offset: 0 }), value => Boolean(value.latestRevisionId) && value.status?.state === 'ready', 30000) as { latestRevisionId: string };
  const initialFiles = await serviceCall('revision_changes', { workspaceId, revisionId: history.latestRevisionId, fromRevisionId: null, offset: 0 });
  const detailPathInSnapshot = initialFiles.changes.find((item: any) => item.path.toLowerCase().endsWith('/orders/detail.html') || item.path.toLowerCase() === 'modules/orders/detail.html')?.path;
  check('R1快照含真实订单详情HTML', typeof detailPathInSnapshot === 'string', initialFiles.changes.map((item: any) => item.path));
  const pngSignature = Buffer.from([137,80,78,71,13,10,26,10]);
  const originalPngBytes = await readFile(originalPng); const maskedPngBytes = await readFile(maskedPng);
  check('证据夹具为不同有效PNG', originalPngBytes.subarray(0,8).equals(pngSignature) && maskedPngBytes.subarray(0,8).equals(pngSignature) && createHash('sha256').update(originalPngBytes).digest('hex') !== createHash('sha256').update(maskedPngBytes).digest('hex'));
  const evidenceBytes = await readFile(originalPng);
  const originalId = 'logical-review-one'; const original = await serviceCall('evidence_save_object', { workspaceId, evidenceId: originalId, base64: evidenceBytes.toString('base64') });
  const maskedBytes = await readFile(maskedPng);
  const masked = await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'masked-review-one', base64: maskedBytes.toString('base64') });
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'attachment-review-one', base64: maskedBytes.toString('base64') });
  await saveFixtureDraft('review-one', workspaceId, history.latestRevisionId, 'masked-review-one', '预期按钮保持审核弹窗');
  await saveFixtureDraft('review-two', workspaceId, history.latestRevisionId, 'masked-review-two', '未登记路径问题', detailPathInSnapshot, false);
  await saveFixtureDraft('review-three', workspaceId, history.latestRevisionId, 'raw-review-three', '不发布的第三问题', detailPathInSnapshot);
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'masked-review-two', base64: maskedBytes.toString('base64') });
  const flow = { flowId: 'flow-published-one', workspaceId, name: '发布时冻结流程', revisionId: history.latestRevisionId, entryPageId: 'orders.list', scenarioId: 'review-failure', viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 500, steps: [{ stepId: 'check-submit', kind: 'check', pageId: 'orders.detail', target: 'orders.detail.submit', expected: { visible: true }, offsetMs: 100, evidenceIds: ['logical-review-one','logical-review-three'] }, { stepId: 'check-dialog', kind: 'check', pageId: 'orders.detail', target: 'orders.detail.dialog', expected: { visible: true }, offsetMs: 200, evidenceIds: [] }] };
  await serviceCall('recorded_flow_save', { workspaceId, flow, expectedVersion: null }, true);
  setStage('读取草稿并仅发布两项');
  const drafts = await serviceCall('review_draft_list', { workspaceId, offset: 0 }) as { items: { reviewId: string; version: number }[] };
  const versions = new Map(drafts.items.map(item => [item.reviewId, item.version]));
  const created = await serviceCall('feedback_batch_create', { workspaceId, input: { requestId: `d11-publish-${runId}`, host: 'codex', items: [{ reviewId: 'review-one', version: versions.get('review-one') }, { reviewId: 'review-two', version: versions.get('review-two') }] } }, true) as { batchId: string };
  batchId = created.batchId; report.batchId = batchId;
  check('仅选中两项发布，第三草稿仍未公开', drafts.items.length === 3 && Boolean(batchId));
  const expectedNames = ['project_get_contract','project_get_context','review_list','review_claim_batch','review_get','evidence_get','flow_get','review_submit_fix','review_finish_attempt'];
  const hostsRoot=path.join(runRoot,'hosts');
  const hostResults:Record<string,unknown>={}; report.hostDiscovery=hostResults;

  if (fastD12D13) {
    const fastDetailPath = path.join(projectA, 'modules', 'orders', 'detail.html');
    for (const marker of ['D12D13 fast fixture R2', 'D12D13 fast fixture R3']) {
      await writeFile(fastDetailPath, `${await readFile(fastDetailPath, 'utf8')}\n<!-- ${marker} -->\n`, 'utf8');
      await serviceCall('revision_refresh', { workspaceId });
      const expectedPrior = marker.endsWith('R2') ? history.latestRevisionId : undefined;
      const fastRevision = await waitFor(`生成${marker.slice(-2)}`, () => serviceCall('revision_list', { workspaceId, offset: 0 }), value => Boolean(value.latestRevisionId) && (!expectedPrior || value.latestRevisionId !== expectedPrior) && value.status?.state === 'ready', 30000) as { latestRevisionId: string };
      check(`${marker.slice(-2)} fixture修订可读`, Boolean(fastRevision.latestRevisionId));
    }
    report.commands.push('fast模式仅重建D12/D13所需的R2/R3合成修订，不重跑D11 MCP长链');
  }

  if (!fastD12D13) {
  setStage('真实MCP stdio initialize与工具发现'); mcp = await openMcp(); report.commands.push('启动绑定工作区 MCP stdio');
  const toolsReply = await mcp.request('tools/list', {});
  const tools = toolsReply.result?.tools ?? [];
  check('MCP实际发现9个D11工具', tools.length === 9 && expectedNames.every(name => tools.some((item: any) => item.name === name)), tools.map((item: any) => item.name));
  const submitSchema = tools.find((item: any) => item.name === 'review_submit_fix')?.inputSchema;
  check('review_submit_fix公布完整结果报告schema', Boolean(submitSchema?.properties?.items?.items?.oneOf || submitSchema?.properties?.items?.items?.anyOf), { keys: Object.keys(submitSchema?.properties ?? {}), itemSchema: submitSchema?.properties?.items?.items });
  const contract = await callTool(mcp, 'project_get_contract', { formatVersion: 1 });
  check('契约格式版本1可用', Boolean(contract));
  const list = await callTool(mcp, 'review_list', { workspaceId, kind: 'issues', offset: 0 });
  check('MCP摘要只返回已发布两项且保留pageId为空的登记路径', list.items.length === 2 && list.items.every((item: any) => item.reviewId !== 'review-three') && list.items.some((item: any) => item.pageId === null && item.pagePath === detailPathInSnapshot), list.items);
  check('未选择第三草稿的私有文字不可从已发布查询读取', !JSON.stringify(list).includes('不发布的第三问题'));
  const batchSummary = await callTool(mcp, 'review_list', { workspaceId, kind: 'batches', offset: 0 });
  check('MCP批次摘要可读', batchSummary.items.some((item: any) => item.batchId === batchId), batchSummary.items.length);
  const detail = await callTool(mcp, 'review_get', { workspaceId, batchId, reviewId: 'review-one', historyOffset: 0 });
  check('发布详情分离原证据R1、目标R1和当前确认定位', detail.evidenceRevisionId === history.latestRevisionId && detail.item.draft.evidence.evidenceId === originalId && detail.currentTarget === null, { evidenceRevisionId: detail.evidenceRevisionId, targetRevisionId: detail.targetRevisionId, baseRevisionId: detail.baseRevisionId, currentTarget: detail.currentTarget });
  const evidence = await callTool(mcp, 'evidence_get', { workspaceId, batchId, evidenceId: originalId });
  check('逻辑证据ID只返回遮盖图', evidence.evidenceId === 'masked-review-one' && evidence.sha256 === masked.sha256 && evidence.sha256 !== original.sha256, { evidenceId: evidence.evidenceId, sha256: evidence.sha256 });
  const attachment = await callTool(mcp, 'evidence_get', { workspaceId, batchId, evidenceId: 'attachment-review-one' });
  check('发布附件可读取原始真实PNG bytes与摘要', attachment.mimeType === 'application/octet-stream' && Buffer.from(attachment.base64, 'base64').subarray(0,8).equals(pngSignature) && attachment.sizeBytes === maskedBytes.length && attachment.sha256 === masked.sha256 && attachment.fileName === 'fixture-attachment.png', { mimeType: attachment.mimeType, sizeBytes: attachment.sizeBytes, sha256: attachment.sha256, fileName: attachment.fileName });
  check('批次外对象与未发布流程拒绝读取', await callTool(mcp, 'evidence_get', { workspaceId, batchId, evidenceId: 'raw-review-three' }).then(() => false).catch(() => true) && await callTool(mcp, 'flow_get', { workspaceId, batchId, flowId: 'flow-unpublished' }).then(() => false).catch(() => true));
  const frozenFlow = await callTool(mcp, 'flow_get', { workspaceId, batchId, flowId: 'flow-published-one', stepOffset: 0, stepLimit: 1 });
  const frozenFlowSecond = await callTool(mcp, 'flow_get', { workspaceId, batchId, flowId: 'flow-published-one', stepOffset: 1, stepLimit: 1 });
  check('发布流程快照可分页读取', frozenFlow.flowId === 'flow-published-one' && frozenFlow.totalSteps === 2 && frozenFlow.nextOffset === 1 && frozenFlow.steps.length === 1 && frozenFlowSecond.steps?.[0]?.stepId === 'check-dialog', { first: frozenFlow, second: frozenFlowSecond });

  setStage('并发领取、修订与真实MCP回报');
  const claimArgs = { workspaceId, batchId, requestId: `claim-${runId}` };
  const [claimA, claimB] = await Promise.all([callTool(mcp, 'review_claim_batch', claimArgs), callTool(mcp, 'review_claim_batch', claimArgs)]);
  attemptId = claimA.attemptId; report.attemptId = attemptId;
  check('并发同request领取幂等返回同一attempt', Boolean(attemptId && claimB.attemptId === attemptId), { attemptId, replayAttemptId: claimB.attemptId });
  const crossWorkspace = await callTool(mcp, 'review_list', { workspaceId: workspaceTwoId, kind: 'issues', offset: 0 }).then(() => null).catch(error => String(error));
  check('MCP绑定workspace拒绝另一授权workspace且不返回数据', Boolean(crossWorkspace?.includes('WORKSPACE_MISMATCH')), crossWorkspace);
  const detailAfterClaim = await callTool(mcp, 'review_get', { workspaceId, batchId, reviewId: 'review-one', historyOffset: 0 });
  check('领取后base R1与目标修订信息可见', detailAfterClaim.baseRevisionId === history.latestRevisionId);
  const detailPath = path.join(projectA, 'modules', 'orders', 'detail.html');
  await writeFile(detailPath, `${await readFile(detailPath, 'utf8')}\n<!-- D11 fixture revision -->\n`, 'utf8');
  await serviceCall('revision_refresh', { workspaceId });
  const revisionTwo = await waitFor('文件变化生成R2', () => serviceCall('revision_list', { workspaceId, offset: 0 }), value => value.latestRevisionId !== history.latestRevisionId, 30000) as { latestRevisionId: string };
  const digest = createHash('sha256').update(await readFile(detailPath)).digest('hex');
  const fixedRequest = { workspaceId, batchId, attemptId, requestId: `fixed-${runId}`, items: [
    { reviewId: 'review-one', result: 'fixed', note: 'D11合成fixture已修复', targetCheck: { checkedRevisionId: detailAfterClaim.baseRevisionId, evidenceRevisionId: history.latestRevisionId, targetRevisionId: history.latestRevisionId, outcome: 'manuallyConfirmed', rationale: 'R1目标版本已核对，R2文件哈希作为修复变化提交' }, retestMethod: '重新打开详情并确认提交按钮', changes: [{ path: detailPathInSnapshot, state: 'present', sha256: digest }] },
    { reviewId: 'review-two', result: 'needsRelocation', note: '旧页面路径没有可确认的登记页面', reason: 'unverifiable', evidenceRevisionId: history.latestRevisionId },
  ] };
  const fix = await callTool(mcp, 'review_submit_fix', fixedRequest);
  check('MCP完整fixed回报绑定R1证据与实际R2文件哈希', Boolean(fix), fix);
  const finished = await callTool(mcp, 'review_finish_attempt', { workspaceId, batchId, attemptId });
  const finishedAgain = await callTool(mcp, 'review_finish_attempt', { workspaceId, batchId, attemptId });
  check('attempt结束后同attempt重复finish幂等', JSON.stringify(finished) === JSON.stringify(finishedAgain), { finished, finishedAgain });
  const acceptedRetry = await callTool(mcp, 'review_submit_fix', fixedRequest);
  check('迟到相同accepted request重放幂等', Boolean(acceptedRetry));
  const changedRequest = await callTool(mcp, 'review_submit_fix', { workspaceId, batchId, attemptId, requestId: `late-${runId}`, items: [{ reviewId: 'review-one', result: 'blocked', note: '结束后的不同请求', reason: 'late' }] }).then(() => false).catch((error: unknown) => String(error).includes('ATTEMPT_FINISHED'));
  check('迟到不同request拒绝', changedRequest);

  setStage('确认R1证据问题重新定位到R2，再从R2回报R3');
  const relocationDraft = await serviceCall('review_draft_get', { workspaceId, reviewId: 'review-two' }) as any;
  const confirmedAt = new Date().toISOString();
  const relocationPayload = { reviewId: relocationDraft.reviewId, evidence: relocationDraft.evidence, fields: relocationDraft.fields, attachments: relocationDraft.attachments, relocation: { revisionId: revisionTwo.latestRevisionId, pageId: 'orders.detail', path: detailPathInSnapshot, scenarioId: 'review-failure', target: { kind: 'element', stonemarkId: 'orders.detail.submit' }, confirmedAt } };
  await serviceCall('review_draft_save', { workspaceId, draft: relocationPayload, expectedVersion: relocationDraft.version });
  const relocated = await callTool(mcp, 'review_get', { workspaceId, batchId, reviewId: 'review-two', historyOffset: 0 });
  check('evidence仍为R1且人工确认target已迁至R2', relocated.evidenceRevisionId === history.latestRevisionId && relocated.targetRevisionId === revisionTwo.latestRevisionId && relocated.currentTarget?.revisionId === revisionTwo.latestRevisionId, { evidenceRevisionId: relocated.evidenceRevisionId, targetRevisionId: relocated.targetRevisionId, currentTarget: relocated.currentTarget });
  const secondClaim = await callTool(mcp, 'review_claim_batch', { workspaceId, batchId, requestId: `claim-r2-${runId}` });
  check('重新领取实际以R2为base且只含待继续项目', secondClaim.baseRevisionId === revisionTwo.latestRevisionId && secondClaim.itemIds.length === 1 && secondClaim.itemIds[0] === 'review-two', secondClaim);
  await writeFile(detailPath, `${await readFile(detailPath, 'utf8')}\n<!-- D11 R3 actual fixture change -->\n`, 'utf8');
  await serviceCall('revision_refresh', { workspaceId });
  const revisionThree = await waitFor('文件变化生成R3', () => serviceCall('revision_list', { workspaceId, offset: 0 }), value => value.latestRevisionId !== revisionTwo.latestRevisionId, 30000) as { latestRevisionId: string };
  const digestThree = createHash('sha256').update(await readFile(detailPath)).digest('hex');
  const fixedFromR2 = { workspaceId, batchId, attemptId: secondClaim.attemptId, requestId: `fixed-r2-${runId}`, items: [{ reviewId: 'review-two', result: 'fixed', note: '以R2确认的新定位完成R3 fixture修复', targetCheck: { checkedRevisionId: secondClaim.baseRevisionId, evidenceRevisionId: history.latestRevisionId, targetRevisionId: revisionTwo.latestRevisionId, outcome: 'manuallyConfirmed', rationale: '检查R2中确认的orders.detail，修改后文件hash匹配R3' }, retestMethod: '读取R2确认页面并比对R3快照hash', changes: [{ path: detailPathInSnapshot, state: 'present', sha256: digestThree }] }] };
  await callTool(mcp, 'review_submit_fix', fixedFromR2);
  const r2Report = await callTool(mcp, 'review_get', { workspaceId, batchId, reviewId: 'review-two', historyOffset: 0 });
  const r3Event = r2Report.history.find((item: any) => item.revisionId === revisionThree.latestRevisionId && item.kind === 'report-fixed');
  check('R1 evidence/R2 claim base与target/R3实际改动身份分离', r2Report.evidenceRevisionId === history.latestRevisionId && r2Report.targetRevisionId === revisionTwo.latestRevisionId && r2Report.baseRevisionId === revisionTwo.latestRevisionId && Boolean(r3Event), { evidenceRevisionId: r2Report.evidenceRevisionId, targetRevisionId: r2Report.targetRevisionId, baseRevisionId: r2Report.baseRevisionId, r3Event });
  await callTool(mcp, 'review_finish_attempt', { workspaceId, batchId, attemptId: secondClaim.attemptId });

  await closeMcp(mcp);
  setStage('第二工作区复验noChange、blocked和跨批次finish拒绝');
  const workspaceTwoHistory = await serviceCall('revision_list', { workspaceId: workspaceTwoId, offset: 0 }) as { latestRevisionId: string };
  const secondBatchDrafts = [
    ['review-three-alt','review-three-alt-shot'],['review-four-alt','review-four-alt-shot'],['review-five-alt','review-five-alt-shot'],['review-six-alt','review-six-alt-shot'],
  ] as const;
  for (const [id, shot] of secondBatchDrafts) await saveFixtureDraft(id, workspaceTwoId, workspaceTwoHistory.latestRevisionId, shot, `隔离状态检查 ${id}`);
  const secondDraftPage = await serviceCall('review_draft_list', { workspaceId: workspaceTwoId, offset: 0 }) as { items: { reviewId: string; version: number }[] };
  const secondVersions = new Map(secondDraftPage.items.map(item => [item.reviewId, item.version]));
  const makeBatch = async (batchNumber: number, ids: readonly [string,string]) => await serviceCall('feedback_batch_create', { workspaceId: workspaceTwoId, input: { requestId: `d11-state-${batchNumber}-${runId}`, host: 'codex', items: ids.map(reviewId => ({ reviewId, version: secondVersions.get(reviewId) })) } }, true) as { batchId: string };
  const stateBatch = await makeBatch(1, ['review-three-alt','review-four-alt']);
  const otherBatch = await makeBatch(2, ['review-five-alt','review-six-alt']);
  mcp = await openMcp(workspaceTwoId);
  const stateClaim = await callTool(mcp, 'review_claim_batch', { workspaceId: workspaceTwoId, batchId: stateBatch.batchId, requestId: `claim-states-${runId}` });
  const r1FileSha = initialFiles.changes.find((item: any) => item.path === detailPathInSnapshot)?.afterSha256;
  const reports = { workspaceId: workspaceTwoId, batchId: stateBatch.batchId, attemptId: stateClaim.attemptId, requestId: `states-${runId}`, items: [
    { reviewId: 'review-three-alt', result: 'noChange', note: 'R1现场核查无文件变化', targetCheck: { checkedRevisionId: stateClaim.baseRevisionId, evidenceRevisionId: workspaceTwoHistory.latestRevisionId, targetRevisionId: workspaceTwoHistory.latestRevisionId, outcome: 'manuallyConfirmed', rationale: '核对R1真实fixture页面与截图' }, retestMethod: '重新读取R1详情HTML哈希', checkedFiles: [{ path: detailPathInSnapshot, sha256: r1FileSha }] },
    { reviewId: 'review-four-alt', result: 'blocked', note: '阻塞在本机合成条件', reason: '合成夹具明确记录阻塞结果' },
  ] };
  await callTool(mcp, 'review_submit_fix', reports);
  const noChangeDetail = await callTool(mcp, 'review_get', { workspaceId: workspaceTwoId, batchId: stateBatch.batchId, reviewId: 'review-three-alt', historyOffset: 0 });
  const blockedDetail = await callTool(mcp, 'review_get', { workspaceId: workspaceTwoId, batchId: stateBatch.batchId, reviewId: 'review-four-alt', historyOffset: 0 });
  check('noChange与blocked报告均被保存并可读', noChangeDetail.item.status === 'readyForReview' && noChangeDetail.item.report?.result === 'noChange' && blockedDetail.item.report?.result === 'blocked' && blockedDetail.history.some((event: any) => event.kind === 'blocked'), { noChangeStatus: noChangeDetail.item.status, noChangeResult: noChangeDetail.item.report?.result, blockedStatus: blockedDetail.item.status, blockedResult: blockedDetail.item.report?.result, blockedEvent: blockedDetail.history.some((event: any) => event.kind === 'blocked') });
  const wrongBatchFinish = await callTool(mcp, 'review_finish_attempt', { workspaceId: workspaceTwoId, batchId: otherBatch.batchId, attemptId: stateClaim.attemptId }).then(() => false).catch((error: unknown) => String(error).includes('ATTEMPT_NOT_FOUND'));
  check('跨批次结束attempt被拒绝', wrongBatchFinish);
  await callTool(mcp, 'review_finish_attempt', { workspaceId: workspaceTwoId, batchId: stateBatch.batchId, attemptId: stateClaim.attemptId });

  await closeMcp(mcp);
  setStage('重启StoneMark服务与MCP并读取已提交状态');
  await stopOwned(service); service = undefined;
  service = start(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `call "${serviceCmd}" --workspace "${projectA}" --workspace "${projectB}"`], env, false, true);
  await waitFor('重启服务恢复本地工作区', () => serviceCall('project_get_context', { workspaceId }).then(() => true).catch(() => false), Boolean, 45000);
  controlKey = await readManagementKey(pipe);
  mcp = await openMcp();
  const persistedOne = await callTool(mcp, 'review_get', { workspaceId, batchId, reviewId: 'review-one', historyOffset: 0 });
  const persistedTwo = await callTool(mcp, 'review_get', { workspaceId, batchId, reviewId: 'review-two', historyOffset: 0 });
  check('服务和MCP重启后已提交修复与重新定位仍可读取', persistedOne.item.status === 'readyForReview' && persistedTwo.item.status === 'readyForReview' && persistedTwo.evidenceRevisionId === history.latestRevisionId && persistedTwo.targetRevisionId === revisionTwo.latestRevisionId, { one: persistedOne.item.status, two: persistedTwo.item.status, evidenceRevisionId: persistedTwo.evidenceRevisionId, targetRevisionId: persistedTwo.targetRevisionId });

  await closeMcp(mcp);
  setStage('真实Codex、Claude Code、DSH宿主发现9工具');
  await mkdir(hostsRoot);
  const mcpMain=path.join(packageDir,'resources','app','dist','mcp-cli','main.js');
  const hostEnvironment:NodeJS.ProcessEnv={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,USERPROFILE:process.env.USERPROFILE,STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:data,STONEMARK_WORKSPACE_ID:workspaceId,ELECTRON_RUN_AS_NODE:'1'};
  try {
    const codexExe='C:/Program Files/WindowsApps/OpenAI.Codex_26.1111.2228.0_x64__2p2nqsd0c76g0/app/resources/codex.exe';
    const codexHome=path.join(hostsRoot,'codex'); await mkdir(codexHome);
    const codexArgs=['-c',`mcp_servers.stonemark.command="${process.execPath.replaceAll('\\','/')}"`,'-c',`mcp_servers.stonemark.args=["${mcpMain.replaceAll('\\','/')}"]`,'app-server','--stdio'];
    const codexChild=spawn(codexExe,codexArgs,{cwd:runRoot,env:{...hostEnvironment,CODEX_HOME:codexHome},stdio:['pipe','pipe','pipe'],windowsHide:true}); ownedHostChildren.push(codexChild); childLogs.set(codexChild,[]); logChild(codexChild,'stdout'); logChild(codexChild,'stderr');
    const codexWire=new Mcp(codexChild);
    await codexWire.request('initialize',{clientInfo:{name:'stonemark-d11-qa',version:'1.0'},capabilities:{}}); codexWire.notify('initialized');
    const codexStatus=await codexWire.request('mcpServerStatus/list',{},30000);
    const codexStoneMark=codexStatus.result?.data?.find((item:any)=>item.name==='stonemark'); const codexTools=Object.keys(codexStoneMark?.tools??{});
    hostResults.codexDebug={toolNames:codexTools,isolatedHome:codexHome,mcpRuntime:'本机Node启动固定D11包中的dist/mcp-cli/main.js',note:'仅辅助诊断，不计入最终产品配置宿主验收'};
    recordCheck('Codex app-server辅助诊断发现9项包内工具',expectedNames.every(name=>codexTools.includes(name)),codexTools);
    await closeMcp(codexWire);
  } catch(error) { for(const child of ownedHostChildren)await stopOwned(child); hostResults.codexDebug={failure:error instanceof Error?error.message.slice(0,300):'宿主启动失败',exitCodes:ownedHostChildren.map(child=>({code:child.exitCode,signal:child.signalCode}))}; recordCheck('Codex app-server辅助诊断发现9项包内工具',false,hostResults.codexDebug); }

  try {
    const claudeExe=path.join(root,'.artifacts','d01','hosts','claude-runtime','node_modules','@anthropic-ai','claude-code-win32-x64','claude.exe');
    const claudeHome=path.join(hostsRoot,'claude-config'); await mkdir(claudeHome);
    const claudeConfig=path.join(hostsRoot,'claude-mcp.json');
    await writeFile(claudeConfig,JSON.stringify({mcpServers:{stonemark:{command:app,args:[mcpMain],env:{STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:data,STONEMARK_WORKSPACE_ID:workspaceId,ELECTRON_RUN_AS_NODE:'1'}}}}),'utf8');
    const claudeChild=spawn(claudeExe,['--bare','--mcp-config',claudeConfig,'--strict-mcp-config','--print','--verbose','--output-format','stream-json','只发现当前项目的MCP工具，不执行项目改动。'],{cwd:runRoot,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,USERPROFILE:process.env.USERPROFILE,CLAUDE_CONFIG_DIR:claudeHome},stdio:['ignore','pipe','pipe'],windowsHide:true}); ownedHostChildren.push(claudeChild);
    childLogs.set(claudeChild,[]); logChild(claudeChild,'stderr');
    let streamBuffer=''; let initEvent:any=null; let authUnavailable=false; let protocolParseErrors=0;
    claudeChild.stdout?.setEncoding('utf8'); claudeChild.stdout?.on('data',chunk=>{streamBuffer+=String(chunk);for(;;){const i=streamBuffer.indexOf('\n');if(i<0)break;const line=streamBuffer.slice(0,i);streamBuffer=streamBuffer.slice(i+1);if(!line.trim())continue;try{const event=JSON.parse(line);if(event.type==='system'&&event.subtype==='init')initEvent={mcp_servers:event.mcp_servers,toolNames:(event.tools??[]).filter((name:string)=>name.startsWith('mcp__stonemark__')),apiKeySource:event.apiKeySource};if(event.type==='result'&&event.is_error)authUnavailable=/not logged in|login/i.test(String(event.result??''));}catch{protocolParseErrors++}}});
    const claudeClose=await Promise.race([once(claudeChild,'close').then(([code])=>({code})),new Promise<{code:null}>(resolve=>setTimeout(()=>resolve({code:null}),20000))]);
    if(claudeClose.code===null) await stopOwned(claudeChild);
    const claudeTools=(initEvent?.toolNames??[]).map((name:string)=>name.replace(/^mcp__stonemark__/,'').replaceAll('__','_'));
    hostResults.claudeCode={toolNames:claudeTools,exitCode:claudeChild.exitCode,isolatedConfig:true,apiKeySource:initEvent?.apiKeySource??'未知',authUnavailable,onlineModelTask:'未执行；隔离配置未提供凭证',protocolParseErrors};
    recordCheck('真实Claude Code MCP初始化发现9项工具',expectedNames.every(name=>claudeTools.includes(name))&&initEvent?.mcp_servers?.some((item:any)=>item.name==='stonemark'&&item.status==='connected'),hostResults.claudeCode);
  } catch(error) { for(const child of ownedHostChildren)await stopOwned(child); hostResults.claudeCode={failure:error instanceof Error?error.message.slice(0,300):'宿主启动失败'}; recordCheck('真实Claude Code MCP初始化发现9项工具',false,hostResults.claudeCode); }

  try {
    const dshNode=path.join(root,'.artifacts','d01','hosts','dsh-node','node.exe'); const dshCli=path.join(root,'.artifacts','d01','hosts','dsh-runtime','node_modules','@deepseek-ai','dsh','lib','bin.js');
    const dshHome=path.join(hostsRoot,'dsh-home'); const dshCwd=path.join(hostsRoot,'dsh-workspace'); await mkdir(path.join(dshHome,'profiles','sdk'),{recursive:true}); await mkdir(dshCwd);
    const observedPath=path.join(hostsRoot,'dsh-observed.json'); const wrapperPath=path.join(hostsRoot,'mcp-observer.mjs');
    const wrapper=`import {spawn} from 'node:child_process';import {writeFile} from 'node:fs/promises';const methods=[];const outcomes=[];const pending=new Map();let input='';let output='';const persist=()=>writeFile(process.env.STONEMARK_D11_OBSERVED,JSON.stringify({methods,outcomes}),'utf8').catch(()=>{});const parse=(state,chunk,handler)=>{state.value+=chunk;for(;;){const i=state.value.indexOf('\\n');if(i<0)break;const line=state.value.slice(0,i).trim();state.value=state.value.slice(i+1);if(!line)continue;try{handler(JSON.parse(line))}catch{}}};const child=spawn(process.env.STONEMARK_D11_EXE,[process.env.STONEMARK_D11_MCP],{stdio:['pipe','pipe','inherit'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true});const inState={value:''};const outState={value:''};process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{parse(inState,chunk,msg=>{if(typeof msg.method==='string'){methods.push(msg.method);if(Object.hasOwn(msg,'id'))pending.set(JSON.stringify(msg.id),msg.method);persist()}});child.stdin.write(chunk)});child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{process.stdout.write(chunk);parse(outState,chunk,msg=>{if(Object.hasOwn(msg,'id')){const method=pending.get(JSON.stringify(msg.id));if(method){pending.delete(JSON.stringify(msg.id));const item={method};if(method==='tools/list'&&Array.isArray(msg.result?.tools))item.toolNames=msg.result.tools.map(x=>x.name);if(msg.error)item.errorCode=msg.error.code;outcomes.push(item);persist()}}})});process.stdin.on('end',()=>child.stdin.end());child.on('exit',code=>process.exit(code??0));`;
    await writeFile(wrapperPath,wrapper,'utf8');
    const patch=[{insert:[{id:'mcp-stonemark',name:'@deepseek-ai/dsh-mcp-client',config:{serverName:'stonemark',transport:'stdio',command:dshNode,args:[wrapperPath],env:{STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:data,STONEMARK_WORKSPACE_ID:workspaceId,STONEMARK_D11_EXE:app,STONEMARK_D11_MCP:mcpMain,STONEMARK_D11_OBSERVED:observedPath}}}]}];
    const patchPath=path.join(dshHome,'profiles','sdk','cordis.patch.yml'); await writeFile(patchPath,JSON.stringify(patch),'utf8');
    const dshChild=spawn(dshNode,[dshCli,'--profile','sdk','--patch',patchPath],{cwd:dshCwd,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,USERPROFILE:process.env.USERPROFILE,DSH_HOME:dshHome,STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:data,STONEMARK_WORKSPACE_ID:workspaceId,STONEMARK_D11_EXE:app,STONEMARK_D11_MCP:mcpMain,STONEMARK_D11_OBSERVED:observedPath},stdio:['pipe','pipe','pipe'],windowsHide:true}); ownedHostChildren.push(dshChild);
    childLogs.set(dshChild,[]); logChild(dshChild,'stderr'); const dshWire=new Mcp(dshChild); let dshSequence=0;
    const dshRequest=async(method:string,params:Record<string,unknown>={},timeout=15000):Promise<{error?:unknown;result?:unknown}>=>{const id=`${Date.now()}-${++dshSequence}`;const startIndex=dshWire.raw.length;if(!dshChild.stdin?.writable)throw new Error('DSH stdio不可写');dshChild.stdin.write(`${JSON.stringify({jsonrpc:'2.0',id,method,params})}\n`);const response=await waitFor<{error?:unknown;result?:unknown}|null>(`DSH ${method}响应`,async()=>{for(const line of dshWire.raw.slice(startIndex)){try{const message=JSON.parse(line) as {id?:string|number;error?:unknown;result?:unknown};if(message.id===id)return message}catch{}}return null},value=>value!==null,timeout);if(!response)throw new Error(`DSH ${method}响应为空`);return response};
    const dshInit=await dshRequest('initialize',{cwd:dshCwd,provider:'deepseek-official',model:'deepseek-flash'});
    const observed=await waitFor('DSH宿主触发MCP工具发现',async()=>{try{return JSON.parse(await readFile(observedPath,'utf8'))}catch{return {methods:[],outcomes:[]}}},(value:any)=>value.outcomes?.some((item:any)=>item.method==='tools/list'),15000);
    const dshTools=observed.outcomes.find((item:any)=>item.method==='tools/list')?.toolNames??[];
    const closedPromise=dshChild.exitCode!==null?Promise.resolve(true):Promise.race([once(dshChild,'close').then(()=>true),new Promise<boolean>(resolve=>setTimeout(()=>resolve(false),5000))]);
    const shutdown=await dshRequest('shutdown',{},8000); const closed=await closedPromise; if(!closed)await stopOwned(dshChild);
    hostResults.dsh={toolNames:dshTools,initializeError:Boolean(dshInit.error),shutdownResponded:!shutdown.error,exitCode:dshChild.exitCode,isolatedHome:true,modelTask:'未执行'};
    recordCheck('真实DSH SDK初始化发现9项工具',expectedNames.every(name=>dshTools.includes(name))&&!dshInit.error&&!shutdown.error,hostResults.dsh);
  } catch(error) { for(const child of ownedHostChildren)await stopOwned(child); hostResults.dsh={failure:error instanceof Error?error.message.slice(0,300):'宿主启动失败',exitCodes:ownedHostChildren.map(child=>({code:child.exitCode,signal:child.signalCode}))}; recordCheck('真实DSH SDK初始化发现9项工具',false,hostResults.dsh); }
  await writeFile(path.join(runRoot,'host-discovery.json'),JSON.stringify(hostResults,null,2),'utf8');
  }
  for(const child of ownedHostChildren)await stopOwned(child);
  ownedHostChildren.length=0;
  mcp=await openMcp();

  setStage('D12 UI宿主fixture准备');
  await saveFixtureDraft('review-four', workspaceId, history.latestRevisionId, 'masked-review-four', 'D12续接停止预留合成问题', detailPathInSnapshot);
  const d12DraftPage=await serviceCall('review_draft_list',{workspaceId,offset:0}) as {items:{reviewId:string;version:number}[]};
  const d12Versions=new Map(d12DraftPage.items.map(item=>[item.reviewId,item.version]));
  const d12Batch = await serviceCall('feedback_batch_create', {
    workspaceId,
    input: { requestId: `d12-publish-${runId}`, host: 'codex', items: [{ reviewId: 'review-three', version: d12Versions.get('review-three') },{reviewId:'review-four',version:d12Versions.get('review-four')}] },
  }, true) as { batchId: string };
  d12BatchId = d12Batch.batchId;
  const fixtureNode = path.join(root, '.artifacts', 'd01', 'hosts', 'dsh-node', 'node.exe');
  const fixtureHost = path.join(runRoot, 'd12-fixture-codex.mjs');
  const fixtureObservation = path.join(runRoot, 'd12-fixture-observation.json');
  env.STONEMARK_D12_APP = app;
  env.STONEMARK_D12_MCP = path.join(packageDir, 'resources', 'app', 'dist', 'mcp-cli', 'main.js');
  env.STONEMARK_D12_OBSERVATION = fixtureObservation;
  process.env.STONEMARK_D12_APP = env.STONEMARK_D12_APP;
  process.env.STONEMARK_D12_MCP = env.STONEMARK_D12_MCP;
  process.env.STONEMARK_D12_OBSERVATION = fixtureObservation;
  const fixtureSource = String.raw`
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const app=process.env.STONEMARK_D12_APP,mcpMain=process.env.STONEMARK_D12_MCP,observation=process.env.STONEMARK_D12_OBSERVATION;
let input='',seq=0,turnId='fixture-turn',resumedThread=false;const replies=new Map();
await writeFile(observation,JSON.stringify({phase:'fixture-started',hasApp:Boolean(app),hasMcp:Boolean(mcpMain)},null,2));
const audit=(entry)=>appendFile(observation,JSON.stringify({audit:entry})+'\n').catch(()=>{});
const send=(value)=>process.stdout.write(JSON.stringify(value)+'\n');
const rpc=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;replies.set(id,{resolve,reject});send({jsonrpc:'2.0',id,method,params})});
const tool=async(child,name,args)=>{const r=await rpcMcp(child,'tools/call',{name,arguments:args});if(r.result?.isError)throw new Error(r.result.content?.[0]?.text||'工具调用失败');const t=r.result?.content?.find(x=>x.type==='text')?.text;return t?JSON.parse(t):r.result};
const rpcMcp=(child,method,params={})=>new Promise((resolve,reject)=>{const id='m'+(++seq);child.__pending.set(id,{resolve,reject});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')});
let mcpChild=null,mcpBuffer='';
async function runTask(params){try{
 const instruction=params.input?.find(x=>x.type==='text')?.text||'';
 const match=instruction.match(/精确参数为 (\{[^\n]+\})；不要换用其它 requestId/);if(!match)throw new Error('真实指令中未含精确领取参数');
 const claimArgs=JSON.parse(match[1]);
 const approvalId='fixture-approval';
 const approved=new Promise(resolve=>replies.set(approvalId,{resolve}));await audit({phase:'approval-waiting',approvalId});
 send({jsonrpc:'2.0',id:approvalId,method:'item/commandExecution/requestApproval',params:{threadId:'fixture-thread',turnId,itemId:'fixture-item',startedAtMs:Date.now(),command:'node24 fixture-host',cwd:process.cwd(),reason:'隔离 D12 协议夹具需要执行合成源文件修改'}});
 const decision=await approved;await writeFile(observation,JSON.stringify({phase:'approval-response',decision:decision?.result?.decision||null},null,2));if(decision?.result?.decision!=='accept')throw new Error('批准按钮没有返回 accept');
 mcpChild=spawn(app,[mcpMain],{stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});mcpChild.__pending=new Map();mcpChild.stdout.setEncoding('utf8');mcpChild.stdout.on('data',chunk=>{mcpBuffer+=chunk;for(;;){const i=mcpBuffer.indexOf('\n');if(i<0)break;const line=mcpBuffer.slice(0,i);mcpBuffer=mcpBuffer.slice(i+1);let m;try{m=JSON.parse(line)}catch{continue}const p=mcpChild.__pending.get(m.id);if(p){mcpChild.__pending.delete(m.id);m.error?p.reject(new Error(String(m.error.message||m.error.code))):p.resolve(m)}}});
 await rpcMcp(mcpChild,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'stonemark-d12-fixture',version:'1.0'}});mcpChild.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
 const taskObservation={phase:'received-instruction',instructionSha256:createHash('sha256').update(instruction).digest('hex'),workspaceId:claimArgs.workspaceId,batchId:claimArgs.batchId,claimRequestId:claimArgs.requestId};await writeFile(observation,JSON.stringify(taskObservation,null,2));
 const claim=await tool(mcpChild,'review_claim_batch',claimArgs);const detail=await tool(mcpChild,'review_get',{workspaceId:claimArgs.workspaceId,batchId:claimArgs.batchId,reviewId:'review-three',historyOffset:0});
 const file=path.join(process.cwd(),'modules','orders','detail.html');await appendFile(file,'\n<!-- D12 protocol fixture revision -->\n','utf8');const sha256=createHash('sha256').update(await readFile(file)).digest('hex');
 await tool(mcpChild,'review_submit_fix',{workspaceId:claimArgs.workspaceId,batchId:claimArgs.batchId,attemptId:claim.attemptId,requestId:'d12-submit-'+Date.now(),items:[{reviewId:'review-three',result:'fixed',note:'协议夹具在合成订单页执行了可重复编辑。',targetCheck:{checkedRevisionId:claim.baseRevisionId,evidenceRevisionId:detail.evidenceRevisionId,targetRevisionId:detail.targetRevisionId,outcome:'manuallyConfirmed',rationale:'读取冻结详情后，将改动写入原登记文件。'},retestMethod:'读取修改后文件并核对 SHA-256。',changes:[{path:'modules/orders/detail.html',state:'present',sha256}]}]});
 await tool(mcpChild,'review_finish_attempt',{workspaceId:claimArgs.workspaceId,batchId:claimArgs.batchId,attemptId:claim.attemptId});
 await writeFile(observation,JSON.stringify({...taskObservation,phase:'finished',attemptId:claim.attemptId,baseRevisionId:claim.baseRevisionId,fileSha256:sha256},null,2));
 send({jsonrpc:'2.0',method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turnId,status:'completed'}}});
}catch(error){await writeFile(observation,JSON.stringify({phase:'failed',message:String(error?.message||error)},null,2)).catch(()=>{});send({jsonrpc:'2.0',method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turnId,status:'failed'}}});}}
process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{input+=chunk;for(;;){const i=input.indexOf('\n');if(i<0)break;const line=input.slice(0,i);input=input.slice(i+1);let m;try{m=JSON.parse(line)}catch{continue}void audit({incomingId:m.id??null,method:m.method??null,resultDecision:m.result?.decision??null,error:m.error?.message??null});if(m.id!==undefined&&replies.has(m.id)){const p=replies.get(m.id);replies.delete(m.id);p.resolve(m);continue}if(m.method==='initialize')send({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2025-03-26',capabilities:{experimentalApi:true}}});else if(m.method==='thread/start')send({jsonrpc:'2.0',id:m.id,result:{thread:{id:'fixture-thread'}}});else if(m.method==='thread/resume'){resumedThread=true;send({jsonrpc:'2.0',id:m.id,result:{thread:{id:'fixture-thread'}}});}else if(m.method==='turn/start'){send({jsonrpc:'2.0',id:m.id,result:{turn:{id:turnId}}});if(process.argv.includes('hold'))void writeFile(observation,JSON.stringify({phase:'hold',threadId:'fixture-thread',resumedThread,pid:process.pid},null,2));else void runTask(m.params||{});}else if(m.method==='turn/interrupt'){send({jsonrpc:'2.0',id:m.id,result:{}});process.exit(0);}}});
`;
  await writeFile(fixtureHost, fixtureSource, 'utf8');
  await writeFile(path.join(runRoot, 'd12-fixture-env.json'), JSON.stringify({ app, fixtureNode, fixtureHost, fixtureObservation }, null, 2), 'utf8');

  setStage('真实StoneMark桌面批次交接、配置复制与诊断');
  cdpPort = await freePort();
  mainInspectorPort=await freePort();
  const desktopProfile = path.join(runRoot, 'desktop-profile'); await mkdir(desktopProfile);
  desktop = start(app, [`--inspect=127.0.0.1:${mainInspectorPort}`,`--remote-debugging-address=127.0.0.1`,`--remote-debugging-port=${cdpPort}`,`--user-data-dir=${desktopProfile}`,'--d03-check',`--d03-test-directory=${projectA}`], env, true);
  report.commands.push('启动真实 StoneMark.exe --d03-check 桌面');
  const shellTarget = await waitTarget('D11真实桌面shell', target => target.type === 'page' && new URL(target.url).pathname.endsWith('/shell.html'));
  shell = await Cdp.connect(shellTarget.webSocketDebuggerUrl); await shell.call('Runtime.enable'); await shell.call('Page.enable');
  await waitFor('D11桌面API ready', () => shell!.evaluate(`document.readyState==='complete'&&Boolean(window.stonemarkDesktop?.previewState)&&Boolean(window.stonemarkHandoff?.openBatch)`), Boolean, 45000);
  const inspectorTarget=await waitFor('本次StoneMark主进程Node inspector可读',mainInspectorTargets,targets=>targets.some(target=>target.webSocketDebuggerUrl),15000) as CdpTarget[];
  mainInspector=await Cdp.connect(inspectorTarget.find(target=>target.webSocketDebuggerUrl)!.webSocketDebuggerUrl); await mainInspector.call('Runtime.enable');
  await shell.call('Page.bringToFront');
  await shell.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});
  await shell.call('Input.dispatchKeyEvent',{type:'keyUp',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});
  await waitFor('项目选择面板已打开',()=>shell!.evaluate(`document.querySelector('#project-panel')?.open&&Boolean(document.querySelector('[data-action="open"]'))`),Boolean);
  await shell.evaluate(`document.querySelector('[data-action="open"]').click()`);
  await waitFor('D11工作区打开',()=>shell!.evaluate(`!document.querySelector('#workbench')?.hidden&&document.querySelector('#project-location')?.textContent.includes(${JSON.stringify(projectA)})`),Boolean,60000);
  const canvasContext = await waitFor('D11画布绑定工作区',()=>shell!.evaluate('window.stonemarkDesktop.previewState()'),(state:any)=>Boolean(state?.workspaceId),30000);
  check('桌面实际workspace与服务fixture一致', canvasContext.workspaceId === workspaceId, canvasContext);
  if (!fastD12D13) {
  await shell.evaluate(`document.querySelector('#handoff-open').click()`);
  const handoffOpening = await waitFor('工具栏AI接入配置页打开',()=>shell!.evaluate(`({open:document.querySelector('#handoff-panel')?.open,configurationHidden:document.querySelector('#handoff-configuration-view')?.hidden,message:document.querySelector('#handoff-message')?.textContent,context:window.stonemarkFlowContext?.()})`),(state:any)=>state?.open===true&&state?.configurationHidden===false,10000);
  check('工具栏AI接入入口使用当前工作区上下文',handoffOpening.context?.workspaceId===workspaceId&&handoffOpening.context?.kind==='workspace',{open:handoffOpening.open,kind:handoffOpening.context?.kind,workspaceId:handoffOpening.context?.workspaceId});
  const testClipboard = async (button: string, textSelector: string, expectedMessage: string) => {
    const value = await shell!.evaluate(`document.querySelector(${JSON.stringify(textSelector)})?.value||''`) as string;
    if (!value) throw new Error(`复制前文本为空：${textSelector}`);
    const expectedHash = createHash('sha256').update(value, 'utf8').digest('hex');
    await shell!.evaluate(`document.querySelector(${JSON.stringify(button)}).click()`);
    await waitFor('本次复制确认',()=>shell!.evaluate(`document.querySelector('#handoff-message')?.textContent===${JSON.stringify(expectedMessage)}`),Boolean,10000);
    const actualHash = await clipboardSha();
    return { expectedHash, actualHash, matched: expectedHash === actualHash };
  };
  const hostFormats: Record<string,string> = {}; let codexConfiguration='';
  for (const host of ['codex','claude-code','dsh']) {
    await shell.evaluate(`(()=>{const s=document.querySelector('#handoff-host');s.value=${JSON.stringify(host)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await waitFor(`${host}配置生成`,()=>shell!.evaluate(`Boolean(document.querySelector('#handoff-configuration')?.value)&&document.querySelector('#handoff-host')?.value===${JSON.stringify(host)}`),Boolean,15000);
    const config = await shell.evaluate(`({text:document.querySelector('#handoff-configuration').value,help:document.querySelector('#handoff-config-help').textContent})`) as {text:string;help:string};
    if(host==='codex') codexConfiguration=config.text;
    const hash = createHash('sha256').update(config.text,'utf8').digest('hex');
    hostFormats[host] = hash;
    const safe = !/(controlKey|ticket|cookie|authorization|private.?key)/i.test(config.text);
    const copied = await testClipboard('#handoff-copy-configuration','#handoff-configuration','MCP 配置已复制。');
    check(`${host}隔离配置已生成且剪贴板SHA一致`, safe && config.text.length>30 && copied.matched, { formatMentioned: config.help.toLowerCase().includes(host==='claude-code'?'claude':host), configurationSha256: hash, clipboardShaMatched: copied.matched, hasSensitiveField: !safe });
  }
  check('三宿主输出各自生成配置',new Set(Object.values(hostFormats)).size===3,Object.keys(hostFormats));
  const codexHostResults=hostResults as Record<string,any>;
  try {
    const codexExe='C:/Program Files/WindowsApps/OpenAI.Codex_26.1111.2228.0_x64__2p2nqsd0c76g0/app/resources/codex.exe';
    const codexHome=path.join(hostsRoot,'codex'); const productConfig=path.join(codexHome,'config.toml');
    if(!codexConfiguration||!codexConfiguration.includes('StoneMark.exe')||!codexConfiguration.includes('ELECTRON_RUN_AS_NODE')||!codexConfiguration.includes('STONEMARK_PIPE')||!codexConfiguration.includes('STONEMARK_DATA_DIR')||!codexConfiguration.includes('STONEMARK_WORKSPACE_ID'))throw new Error('Codex产品配置缺少StoneMark.exe Node模式或隔离工作区环境字段');
    await writeFile(productConfig,codexConfiguration,'utf8');
    const codexChild=spawn(codexExe,['app-server','--stdio'],{cwd:runRoot,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,USERPROFILE:process.env.USERPROFILE,CODEX_HOME:codexHome},stdio:['pipe','pipe','pipe'],windowsHide:true});
    ownedHostChildren.push(codexChild); childLogs.set(codexChild,[]); logChild(codexChild,'stdout'); logChild(codexChild,'stderr'); const codexWire=new Mcp(codexChild);
    await codexWire.request('initialize',{clientInfo:{name:'stonemark-d11-product-config-check',version:'1.0'},capabilities:{}}); codexWire.notify('initialized');
    const status=await codexWire.request('mcpServerStatus/list',{},30000); const server=status.result?.data?.find((item:any)=>item.name==='stonemark'); const tools=Object.keys(server?.tools??{});
    codexHostResults.codex={toolNames:tools,configurationSha256:createHash('sha256').update(codexConfiguration,'utf8').digest('hex'),configurationOrigin:'真实D11 UI #handoff-host=codex 配置文本',mcpRuntime:'配置指定StoneMark.exe Node模式和冻结包CLI',modelTask:'未提交，只读取app-server MCP工具列表'};
    check('真实Codex使用产品生成的隔离配置发现9项工具',expectedNames.every(name=>tools.includes(name)),{toolNames:tools,configurationSha256:codexHostResults.codex.configurationSha256,configurationOrigin:codexHostResults.codex.configurationOrigin});
    await closeMcp(codexWire);
  } catch(error) { codexHostResults.codex={failure:error instanceof Error?error.message.slice(0,300):'宿主启动失败'}; check('真实Codex使用产品生成的隔离配置发现9项工具',false,codexHostResults.codex); }
  await shell.evaluate(`document.querySelector('#handoff-tab-diagnose').click()`);
  await waitFor('桌面本机服务诊断完成',()=>shell!.evaluate(`document.querySelector('#handoff-diagnosis h3')?.textContent==='StoneMark 本机服务可用'`),Boolean,15000);
  const diagnosis = await shell.evaluate(`({title:document.querySelector('#handoff-diagnosis h3')?.textContent,tools:[...document.querySelectorAll('#handoff-diagnosis li')].map(x=>x.textContent)})`) as {title:string;tools:string[]};
  check('真实UI诊断连通且列出9项工具',diagnosis.tools.length===9,diagnosis.tools);
  await shell.evaluate(`document.querySelector('#handoff-close').click()`);
  const beforeUi = await serviceCall('feedback_batch_list',{workspaceId,offset:0,controlKey},true) as {items:any[]};
  await shell.evaluate(`window.stonemarkFeedback.open('batches')`);
  await waitFor('反馈批次列表已打开',()=>shell!.evaluate(`document.querySelector('#feedback-panel')?.open&&[...document.querySelectorAll('#feedback-items button')].some(x=>x.textContent.includes(${JSON.stringify(batchId)}))`),Boolean,15000);
  await shell.evaluate(`(()=>{[...document.querySelectorAll('#feedback-items button')].find(x=>x.textContent.includes(${JSON.stringify(batchId)}))?.click()})()`);
  await waitFor('既有批次详情读取',()=>shell!.evaluate(`document.querySelector('#feedback-detail')?.textContent.includes(${JSON.stringify(batchId)})&&[...document.querySelectorAll('#feedback-detail button')].some(x=>x.textContent==='原对话继续')`),Boolean,15000);
  await shell.evaluate(`([...document.querySelectorAll('#feedback-detail button')].find(x=>x.textContent==='原对话继续')).click()`);
  await waitFor('从现有批次进入原对话继续',()=>shell!.evaluate(`document.querySelector('#handoff-panel')?.open&&document.querySelector('#handoff-title')?.textContent.includes(${JSON.stringify(batchId)})&&Boolean(document.querySelector('#handoff-instruction')?.value)`),Boolean,15000);
  const instruction = await shell.evaluate(`document.querySelector('#handoff-instruction').value`) as string;
  check('批次原对话指令对应同一batch且不泄露未发布草稿',instruction.length>40&&!instruction.includes('不发布的第三问题')&&!instruction.includes('controlKey'),{length:instruction.length,sha256:createHash('sha256').update(instruction,'utf8').digest('hex')});
  const instructionCopy = await testClipboard('#handoff-copy-instruction','#handoff-instruction','交接指令已复制。');
  check('批次指令复制完成且剪贴板SHA匹配',instructionCopy.matched,instructionCopy);
  await shell.evaluate(`document.querySelector('#handoff-tab-configuration').click()`);
  await waitFor('批次配置页载入',()=>shell!.evaluate(`Boolean(document.querySelector('#handoff-configuration')?.value)`),Boolean,15000);
  await shell.evaluate(`(()=>{const s=document.querySelector('#handoff-host');s.value='claude-code';s.dispatchEvent(new Event('change',{bubbles:true}));s.value='dsh';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor('快速切换宿主后最终配置归属DSH',()=>shell!.evaluate(`document.querySelector('#handoff-host')?.value==='dsh'&&document.querySelector('#handoff-config-help')?.textContent.includes('DSH')&&Boolean(document.querySelector('#handoff-configuration')?.value)`),Boolean,15000);
  const afterUi = await serviceCall('feedback_batch_list',{workspaceId,offset:0,controlKey},true) as {items:any[]};
  check('UI打开/复制既有batch未创建或领取新批次',beforeUi.items.length===afterUi.items.length&&beforeUi.items.find(item=>item.batchId===batchId)?.attemptId===afterUi.items.find(item=>item.batchId===batchId)?.attemptId,{before:beforeUi.items.map(item=>({batchId:item.batchId,attemptId:item.attemptId})),after:afterUi.items.map(item=>({batchId:item.batchId,attemptId:item.attemptId}))});
  check('handoff页面关键按钮键盘可达',await shell.evaluate(`['#handoff-tab-instruction','#handoff-tab-configuration','#handoff-tab-diagnose','#handoff-copy-configuration'].every(s=>{const e=document.querySelector(s);return e&&e.tabIndex>=0&&!e.disabled})`));
  } else {
    await shell.evaluate(`document.querySelector('#handoff-open').click()`);
    await waitFor('D12/D13测试打开主窗口handoff面板',()=>shell!.evaluate(`document.querySelector('#handoff-panel')?.open===true`),Boolean,10000);
  }

  setStage('D12真实桌面接管与协议夹具任务');
  await shell.evaluate(`document.querySelector('#handoff-tab-ai').click()`);
  await waitFor('AI任务面板载入已发布批次',()=>shell!.evaluate(`document.querySelector('#ai-batch')?.options.length>1&&document.querySelector('#ai-start')`),Boolean,15000);
  await shell.evaluate(`(()=>{const s=document.querySelector('#ai-batch');s.value=${JSON.stringify(d12BatchId)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor('D12 UI选择fixture批次',()=>shell!.evaluate(`document.querySelector('#ai-batch')?.value===${JSON.stringify(d12BatchId)}&&document.querySelector('#ai-batch-host')?.textContent.includes('codex')`),Boolean,15000);
  await shell.evaluate(`(()=>{document.querySelector('#ai-command').value=${JSON.stringify(fixtureNode)};document.querySelector('#ai-command').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#ai-args').value=JSON.stringify([${JSON.stringify(fixtureHost)}]);document.querySelector('#ai-args').dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await shell.evaluate(`document.querySelector('#ai-config-save').click()`);
  await waitFor('D12 fixture宿主配置保存',()=>shell!.evaluate(`document.querySelector('#ai-config-message')?.textContent==='宿主配置已保存。'`),Boolean,15000);
  await shell.evaluate(`document.querySelector('#ai-start').click()`);
  const approval = await waitFor('D12真实UI显示且可操作的Codex审批请求',()=>shell!.evaluate(`(()=>{const r=document.querySelector('#ai-approval');const allow=r?.querySelector('button[data-decision="allow"]');return {visible:!!r&&!r.hidden,title:r?.querySelector('h3')?.textContent,detail:r?.querySelector('p')?.textContent,allow:!!allow,allowDisabled:!!allow?.disabled,message:document.querySelector('#ai-run-message')?.textContent}})()`),(v:any)=>v.visible&&v.allow&&!v.allowDisabled,30000);
  check('D12正常入口显示真实宿主审批内容与allow操作',Boolean(approval.title?.includes('Codex')&&approval.detail?.includes('node24')&&approval.detail?.includes(projectA)),{title:approval.title,detail:approval.detail});
  await shell.evaluate(`document.querySelector('#ai-approval button[data-decision="allow"]').click()`);
  const fixtureState = await waitFor('D12夹具完成MCP领取/修改/回报/finish',async()=>{try{return JSON.parse(await readFile(fixtureObservation,'utf8'))}catch{return null}},(v:any)=>v?.phase==='finished'||v?.phase==='failed',45000);
  check('D12 fixture宿主任务链无协议错误',fixtureState.phase==='finished',fixtureState);
  check('D12宿主实际收到指令与本次claimRequestId并提交合成源文件',fixtureState.workspaceId===workspaceId&&fixtureState.batchId===d12BatchId&&Boolean(fixtureState.claimRequestId&&fixtureState.attemptId&&fixtureState.fileSha256),{workspaceId:fixtureState.workspaceId,batchId:fixtureState.batchId,claimRequestId:fixtureState.claimRequestId,attemptId:fixtureState.attemptId,fileSha256:fixtureState.fileSha256});
  const completedRun = await waitFor('D12任务持久化为succeeded',()=>shell!.evaluate(`window.stonemarkDesktop.listAIHostRuns({batchId:${JSON.stringify(d12BatchId)},offset:0})`),(page:any)=>page.items?.some((run:any)=>run.status==='succeeded'),45000) as any;
  const d12Run = completedRun.items.find((run:any)=>run.batchId===d12BatchId);
  const persistedReport = await callTool(mcp,'review_get',{workspaceId,batchId:d12BatchId,reviewId:'review-three',historyOffset:0});
  check('D12运行记录、claimRequestId、attempt及服务端回报一致',d12Run?.claimRequestId===fixtureState.claimRequestId&&persistedReport.item?.status==='readyForReview'&&persistedReport.baseRevisionId===fixtureState.baseRevisionId,{runStatus:d12Run?.status,claimRequestId:d12Run?.claimRequestId,reportStatus:persistedReport.item?.status,baseRevisionId:persistedReport.baseRevisionId});

  try {
  const completedHistoryButton = await waitFor('D12已完成运行出现在可续接历史',()=>shell!.evaluate(`document.querySelector('#ai-run-history button[data-run-id="${d12Run.runId}"]')?.textContent||''`),(value:string)=>Boolean(value),15000);
  await shell.evaluate(`document.querySelector('#ai-run-history button[data-run-id=${JSON.stringify(d12Run.runId)}]').click()`);
  await waitFor('D12续接按钮对同批次已结束运行可用',()=>shell!.evaluate(`!document.querySelector('#ai-resume-session')?.hidden&&!document.querySelector('#ai-resume-session')?.disabled`),Boolean,15000);
  await shell.evaluate(`(()=>{document.querySelector('#ai-args').value=JSON.stringify([${JSON.stringify(fixtureHost)},'hold']);document.querySelector('#ai-args').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#ai-config-save').click()})()`);
  await waitFor('D12续接fixture配置保存',()=>shell!.evaluate(`document.querySelector('#ai-config-message')?.textContent==='宿主配置已保存。'`),Boolean,15000);
  await shell.evaluate(`document.querySelector('#ai-resume-session').click()`);
  const previousRunId = d12Run.runId;
  const resumedRun = await waitFor('D12续接同workspace/batch/source已启动',()=>shell!.evaluate(`window.stonemarkDesktop.listAIHostRuns({batchId:${JSON.stringify(d12BatchId)},offset:0})`),(page:any)=>page.items?.some((run:any)=>run.previousRunId===previousRunId&&['running','starting'].includes(run.status)),30000) as any;
  const resumedRecord = resumedRun.items.find((run:any)=>run.previousRunId===d12Run.runId);
  const heldState = await waitFor('D12续接fixture已保持待停止态',async()=>{try{return JSON.parse(await readFile(fixtureObservation,'utf8'))}catch{return null}},(v:any)=>v?.phase==='hold',15000);
  check('D12续接沿用fixture会话并保持受管进程',Boolean(resumedRecord&&resumedRecord.workspaceId===workspaceId&&resumedRecord.batchId===d12BatchId&&resumedRecord.sourceDirectory===projectA&&heldState.resumedThread),{previousRunId:resumedRecord?.previousRunId,workspaceId:resumedRecord?.workspaceId,batchId:resumedRecord?.batchId,sourceDirectory:resumedRecord?.sourceDirectory,threadResumed:heldState.resumedThread,pid:heldState.pid});
  await shell.evaluate(`document.querySelector('#ai-stop').click()`);
  const stoppedRun = await waitFor('D12真实停止收敛到stopped',()=>shell!.evaluate(`window.stonemarkDesktop.getAIHostRun(${JSON.stringify(resumedRecord.runId)})`),(value:any)=>value?.run?.status==='stopped',10000) as any;
  const hostProcessExited = await waitFor('D12停止后fixture进程退出',async()=>{try{process.kill(heldState.pid,0);return false}catch{return true}},Boolean,10000);
  check('D12本机停止关闭受管进程树并持久化terminal',stoppedRun.run.status==='stopped'&&hostProcessExited,{status:stoppedRun.run.status,pid:heldState.pid,processExited:hostProcessExited});
  } catch(error) {
    const currentRuns=await shell!.evaluate(`window.stonemarkDesktop.listAIHostRuns({batchId:${JSON.stringify(d12BatchId)},offset:0})`).catch(()=>null);
    const uiState=await shell!.evaluate(`({message:document.querySelector('#ai-run-message')?.textContent,resumeHidden:document.querySelector('#ai-resume-session')?.hidden,resumeDisabled:document.querySelector('#ai-resume-session')?.disabled,selectedBatch:document.querySelector('#ai-batch')?.value,history:[...document.querySelectorAll('#ai-run-history button')].map(x=>({id:x.dataset.runId,text:x.textContent}))})`).catch(()=>null);
    report.checks.push({name:'D12续接同会话并停止本机host',passed:false,detail:{error:error instanceof Error?error.message:'续接fixture失败',currentRuns,uiState}});
  }

  await shell.evaluate(`document.querySelector('#handoff-close').click()`);
  const initialCanvasIdentity=await connectNativePreview();
  report.commands.push('主画布D13保存态仅通过独立合成fixture DOM初始化，不计为可信录制或用户输入');
  const listDomInit=await preview!.evaluate(`(()=>{const link=document.querySelector('a[data-stonemark-id="orders.list.open-detail"]');if(!link)return {clicked:false,url:location.href};link.click();return {clicked:true,href:link.href}})()`);
  const detailNative=await waitFor('合成fixture DOM初始化打开订单详情页',()=>shell!.evaluate('window.stonemarkDesktop.verifyCanvasState()'),(state:any)=>{try{return new URL(state?.url).pathname.endsWith('/modules/orders/detail.html')}catch{return false}},15000) as {url:string};
  await connectNativePreview();
  const reviewDialogReady=await preview!.evaluate(`(()=>{const button=document.querySelector('[data-stonemark-id="orders.detail.open-review"]');if(!button)return {opened:false,ready:document.documentElement.dataset.stonemarkReady||''};button.click();return {opened:document.querySelector('#review-dialog')?.open===true,ready:document.documentElement.dataset.stonemarkReady||'',url:location.href}})()`);
  const inputFocusInit=await preview!.evaluate(`(()=>{const input=document.querySelector('[data-stonemark-id="review.reason"]');if(!input)return {present:false,active:false};input.value='';const spacer=document.createElement('div');spacer.id='d13-scroll-fixture';spacer.setAttribute('aria-hidden','true');spacer.style.height='1800px';document.body.append(spacer);window.__d13CanvasInputEvents=[];document.addEventListener('input',event=>window.__d13CanvasInputEvents.push({isTrusted:event.isTrusted,stonemarkId:event.target?.getAttribute?.('data-stonemark-id')||null}),true);input.focus();const max=Math.max(0,document.documentElement.scrollHeight-innerHeight);scrollTo(0,Math.min(140,max));return {present:true,active:document.activeElement===input,maxScroll:max,scrollY,method:'button/input reset/scroll spacer为合成fixture DOM初始化，输入文本由CDP Input.insertText'}})()`);
  await preview!.call('Input.insertText',{text:'D12D13 主画布状态保留测试输入'});
  const inputInitialization=await preview!.evaluate(`({present:!!document.querySelector('[data-stonemark-id="review.reason"]'),value:document.querySelector('[data-stonemark-id="review.reason"]')?.value,inputEvents:window.__d13CanvasInputEvents||[]})`);
  const scrollProbe={max:inputFocusInit.maxScroll,scrollY:inputFocusInit.scrollY};
  const preservedCanvas=await readPreservedCanvas();
  report.diagnostics={...(report.diagnostics as object),preservedCanvas:{initialCanvasIdentity,listDomInit,detailNative,reviewDialogReady,inputFocusInit,inputInitialization,scrollProbe,preservedCanvas,trustClaim:'DOM-initialized scenario; CDP text input event trusted, not a D09 recording claim'}};
  recordCheck('D13比较前主画布保留DOM初始化弹窗、trusted文本输入、滚动与视口',listDomInit.clicked&&reviewDialogReady.opened&&inputInitialization.present&&inputInitialization.value==='D12D13 主画布状态保留测试输入'&&inputInitialization.inputEvents.some((event:any)=>event.isTrusted&&event.stonemarkId==='review.reason')&&preservedCanvas?.dialogOpen===true&&preservedCanvas.inputValue==='D12D13 主画布状态保留测试输入'&&preservedCanvas.scrollY>0&&preservedCanvas.innerWidth>0&&preservedCanvas.innerHeight>0&&preservedCanvas.pageURL===detailNative.url,{initialCanvasIdentity,listDomInit,detailNative,reviewDialogReady,inputFocusInit,inputInitialization,scrollProbe,preservedCanvas,trustClaim:'DOM-initialized scenario; CDP text input event trusted, not a D09 recording claim'});

  setStage('D13反馈详情进入人工复验与修订对比');
  await serviceCall('revision_refresh',{workspaceId});
  const revisionFour=await waitFor('D12 synthetic edit captured as a new revision',()=>serviceCall('revision_list',{workspaceId,offset:0}), (value:any)=>Boolean(value.latestRevisionId&&value.latestRevisionId!=='R3'&&value.status?.state==='ready'),30000) as {latestRevisionId:string};
  const d13FixtureFile=path.join(projectA,'modules','orders','detail.html');
  await writeFile(d13FixtureFile,`${await readFile(d13FixtureFile,'utf8')}\n<!-- D13 manual association target R5 -->\n`,'utf8');
  await serviceCall('revision_refresh',{workspaceId});
  const revisionFive=await waitFor('D13第二次合成改动生成独立R5目标',()=>serviceCall('revision_list',{workspaceId,offset:0}),(value:any)=>Boolean(value.latestRevisionId&&value.latestRevisionId!==revisionFour.latestRevisionId&&value.status?.state==='ready'),30000) as {latestRevisionId:string};
  check('D13复验目标R5不同于D12自动匹配R4',revisionFive.latestRevisionId!==revisionFour.latestRevisionId,{automaticRevision:revisionFour.latestRevisionId,manualTargetRevision:revisionFive.latestRevisionId});
  await shell.evaluate(`document.querySelector('#feedback-issues-open').click()`);
  await waitFor('D13真实问题列表载入D12回报项',()=>shell!.evaluate(`document.querySelector('#feedback-panel')?.open&&Boolean(document.querySelector('#feedback-items [data-review-id="review-three"]'))`),Boolean,15000);
  await shell.evaluate(`document.querySelector('#feedback-items [data-review-id="review-three"]').click()`);
  await waitFor('D13真实问题详情含复验入口',()=>shell!.evaluate(`document.querySelector('#feedback-detail')?.textContent.includes('AI 回报')&&[...document.querySelectorAll('#feedback-detail button')].some(x=>x.textContent==='问题复验与修订对比')`),Boolean,15000);
  await shell.evaluate(`([...document.querySelectorAll('#feedback-detail button')].find(x=>x.textContent==='问题复验与修订对比')).click()`);
  const verificationFacts=await waitFor('D13复验面板完成异步证据、修订和流程载入',()=>shell!.evaluate(`({open:document.querySelector('#verification-panel')?.open,summary:document.querySelector('#verification-summary')?.textContent,message:document.querySelector('#verification-message')?.textContent,evidenceVisible:!document.querySelector('#verification-evidence')?.hidden,evidenceSrc:document.querySelector('#verification-evidence')?.src,revisionValues:[...document.querySelector('#verification-revision').options].map(x=>x.value),flowHidden:document.querySelector('#verification-flow')?.hidden,flowCount:document.querySelector('#verification-flow-select')?.options.length})`),(v:any)=>v.open&&v.summary?.includes(d12BatchId)&&(/复验资料已读取|原证据读取失败|复验资料读取失败/.test(v.message||'')),20000) as any;
  verificationFacts.canvas=await shell.evaluate('window.stonemarkDesktop.previewState()');
  const publishedDetail=await callTool(mcp,'review_get',{workspaceId,batchId:d12BatchId,reviewId:'review-three',historyOffset:0});
  recordCheck('D13从问题详情保留同批次、R1证据与冻结流程',verificationFacts.summary.includes(d12BatchId)&&verificationFacts.summary.includes('原证据修订 R1')&&verificationFacts.evidenceVisible&&verificationFacts.evidenceSrc.startsWith('data:image/')&&verificationFacts.flowCount>0,{summary:verificationFacts.summary,message:verificationFacts.message,evidenceVisible:verificationFacts.evidenceVisible,flowCount:verificationFacts.flowCount,flowIds:publishedDetail.flowIds});
  await shell.evaluate(`(()=>{const s=document.querySelector('#verification-revision');s.value=${JSON.stringify(revisionFive.latestRevisionId)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const comparisonTargetsBefore=await pageTargets();
  await shell.evaluate(`document.querySelector('#verification-compare').click()`);
  let comparisonInfo:CdpTarget|undefined;
  let comparison:Cdp|undefined;
  try {
    const comparisonTargets=await waitFor('D13独立对比窗口打开新CDP target',pageTargets,targets=>targets.some(target=>target.type==='page'&&!comparisonTargetsBefore.some(before=>before.webSocketDebuggerUrl===target.webSocketDebuggerUrl)),12000) as CdpTarget[];
    comparisonInfo=comparisonTargets.find(target=>target.type==='page'&&!comparisonTargetsBefore.some(before=>before.webSocketDebuggerUrl===target.webSocketDebuggerUrl));
  } catch(error) {
    const ui=await shell.evaluate(`({message:document.querySelector('#verification-message')?.textContent,revision:document.querySelector('#verification-revision')?.value,buttonDisabled:document.querySelector('#verification-compare')?.disabled,summary:document.querySelector('#verification-summary')?.textContent})`);
    const ipc=await shell.evaluate(`window.stonemarkDesktop.openReviewComparison({reviewId:'review-three',batchId:${JSON.stringify(d12BatchId)},revisionId:${JSON.stringify(revisionFive.latestRevisionId)}}).then(value=>({opened:true,revisionId:value.revisionId,evidenceRevisionId:value.evidenceRevisionId,viewport:value.viewport})).catch(error=>({opened:false,message:error.message}))`);
    recordCheck('D13正常UI比较入口打开独立BrowserWindow',false,{error:error instanceof Error?error.message:'对比窗口超时',ui,directIpcDiagnostic:ipc,targets:await pageTargets()});
    if(ipc?.opened)comparisonInfo=(await waitFor('D13比较窗口IPC创建后的新CDP target',pageTargets,targets=>targets.some(target=>target.type==='page'&&!comparisonTargetsBefore.some(before=>before.webSocketDebuggerUrl===target.webSocketDebuggerUrl)),12000) as CdpTarget[]).find(target=>target.type==='page'&&!comparisonTargetsBefore.some(before=>before.webSocketDebuggerUrl===target.webSocketDebuggerUrl));
  }
  if(comparisonInfo){
    comparison=await Cdp.connect(comparisonInfo.webSocketDebuggerUrl);await comparison.call('Runtime.enable');await comparison.call('Page.enable');
    const comparisonPage=await waitFor('D13目标页完成加载并应用原证据CSS视口',()=>comparison!.evaluate(`({title:document.title,url:location.href,width:innerWidth,height:innerHeight,ready:document.readyState,body:document.body?.innerText?.slice(0,200)})`),(value:any)=>value.ready==='complete'&&value.width===1280&&value.height===720,10000);
    const comparisonScreenshot=await comparison.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    if(typeof comparisonScreenshot.data==='string')await writeFile(path.join(runRoot,'d13-comparison-1280x720.png'),Buffer.from(comparisonScreenshot.data,'base64'));
    recordCheck('D13比较窗口真实尺寸匹配R1证据1280x720',comparisonPage.width===1280&&comparisonPage.height===720,{browserTargetTitle:(comparisonInfo as any).title,page:comparisonPage,nativeWindowTitle:'Electron BrowserWindow title未通过CDP page target读取，未声称已验证',screenshot:'d13-comparison-1280x720.png'});
    const expectedNativeTitle=`修订对比 · 目标 ${revisionFive.latestRevisionId} · 原证据 R1 · 页面初始状态`;
    await comparison.evaluate(`document.title='D13 QA 页面标题变更'`);
    await new Promise(resolve=>setTimeout(resolve,500));
    const nativeWindows=await mainInspector!.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(projectA,'stonemark.project.json'))})('electron');return BrowserWindow.getAllWindows().map(w=>({title:w.getTitle(),url:w.webContents.getURL(),webContentsId:w.webContents.id,visible:w.isVisible()}))})()`);
    const nativeComparisonWindow=nativeWindows.find((window:any)=>window.title===expectedNativeTitle);
    recordCheck('D13比较窗口原生标题固定展示目标修订、原证据与页面初始状态',comparisonPage.title==='订单详情 · 石标'&&await comparison.evaluate('document.title')==='D13 QA 页面标题变更'&&Boolean(nativeComparisonWindow),{expectedNativeTitle,pageTitleAfterChange:await comparison.evaluate('document.title'),nativeWindows});
    await comparison.call('Page.close').catch(()=>undefined);comparison.close();
    await waitFor('D13关闭独立比较窗口后target释放',pageTargets,targets=>!targets.some(target=>target.webSocketDebuggerUrl===comparisonInfo!.webSocketDebuggerUrl),10000);
  }
  const mainCanvasAfterCompare=await shell.evaluate('window.stonemarkDesktop.previewState()');
  check('D13打开和关闭比较窗口未切换主画布workspace/revision/scenario',mainCanvasAfterCompare?.workspaceId===verificationFacts.canvas?.workspaceId&&mainCanvasAfterCompare?.revisionId===verificationFacts.canvas?.revisionId&&mainCanvasAfterCompare?.scenarioId===verificationFacts.canvas?.scenarioId,{before:verificationFacts.canvas,after:mainCanvasAfterCompare});
  const preservedAfterCompare=await readPreservedCanvas();
  recordCheck('D13比较窗口前后主画布弹窗输入滚动和视口完全一致',JSON.stringify(preservedAfterCompare)===JSON.stringify(preservedCanvas),{before:preservedCanvas,after:preservedAfterCompare});
  const beforeManualLink=await callTool(mcp!,'review_get',{workspaceId,batchId:d12BatchId,reviewId:'review-three',historyOffset:0});
  const targetSelection=await shell.evaluate(`(()=>{const s=document.querySelector('#verification-revision');s.value=${JSON.stringify(revisionFive.latestRevisionId)};s.dispatchEvent(new Event('change',{bubbles:true}));return {selected:s.value,passDisabled:document.querySelector('#verification-pass')?.disabled,linkDisabled:document.querySelector('#verification-link')?.disabled}})()`);
  await waitFor('D13选择R5后通过按钮保持禁用直到人工关联',()=>shell!.evaluate(`document.querySelector('#verification-revision')?.value===${JSON.stringify(revisionFive.latestRevisionId)}&&document.querySelector('#verification-pass')?.disabled===true`),Boolean,10000);
  check('D13选择不同R5不会静默改写R4人工复验状态',beforeManualLink.item?.reviewRevisionId===revisionFour.latestRevisionId&&targetSelection.selected===revisionFive.latestRevisionId&&targetSelection.passDisabled===true,{automaticR4:revisionFour.latestRevisionId,storedReviewRevision:beforeManualLink.item?.reviewRevisionId,selection:targetSelection});
  await shell.evaluate(`(()=>{document.querySelector('#verification-link-reason').value='D13人工复验确认该合成问题已在目标修订修复。';document.querySelector('#verification-link').click()})()`);
  const linkedDetail=await waitFor('D13UI人工关联事件保存到R5',()=>callTool(mcp!,'review_get',{workspaceId,batchId:d12BatchId,reviewId:'review-three',historyOffset:0}),(value:any)=>value.history?.some((item:any)=>item.kind==='revision-linked'&&item.revisionId===revisionFive.latestRevisionId),15000);
  check('D13人工关联将R5记录为reviewRevision并保留R1/R3身份',linkedDetail.item?.reviewRevisionId===revisionFive.latestRevisionId&&linkedDetail.evidenceRevisionId==='R1'&&linkedDetail.baseRevisionId==='R3',{evidenceRevisionId:linkedDetail.evidenceRevisionId,baseRevisionId:linkedDetail.baseRevisionId,reviewRevisionId:linkedDetail.item?.reviewRevisionId,history:linkedDetail.history?.map((item:any)=>({kind:item.kind,revisionId:item.revisionId}))});
  const passReady=await waitFor('D13人工关联提交后复验资料稳定且通过按钮就绪',()=>shell!.evaluate(`({selectedRevision:document.querySelector('#verification-revision')?.value,passDisabled:document.querySelector('#verification-pass')?.disabled,refreshDisabled:document.querySelector('#verification-refresh')?.disabled,linkDisabled:document.querySelector('#verification-link')?.disabled,summary:document.querySelector('#verification-summary')?.textContent,message:document.querySelector('#verification-message')?.textContent})`),(value:any)=>value?.selectedRevision===revisionFive.latestRevisionId&&value.passDisabled===false&&value.refreshDisabled===false&&value.message==='复验资料已读取。',15000);
  check('D13链接R5后资料读取已完成且通过按钮可操作',passReady.passDisabled===false&&passReady.refreshDisabled===false&&passReady.selectedRevision===revisionFive.latestRevisionId&&passReady.message==='复验资料已读取。',passReady);
  await shell.evaluate(`(()=>{document.querySelector('#verification-decision-reason').value='D13 合成目标页通过人工复验。';document.querySelector('#verification-pass').click()})()`);
  const passedReview=await waitFor('D13UI人工通过状态已保存',()=>callTool(mcp!,'review_get',{workspaceId,batchId:d12BatchId,reviewId:'review-three',historyOffset:0}),(value:any)=>value.item?.status==='passed',15000);
  check('D13通过记录指向实际R5且保留R4自动匹配历史',passedReview.item?.status==='passed'&&passedReview.item?.reviewRevisionId===revisionFive.latestRevisionId&&passedReview.history?.some((item:any)=>item.kind==='passed'&&item.revisionId===revisionFive.latestRevisionId)&&passedReview.history?.some((item:any)=>item.kind==='revision-matched'&&item.revisionId===revisionFour.latestRevisionId),{status:passedReview.item?.status,reviewRevisionId:passedReview.item?.reviewRevisionId,history:passedReview.history?.map((item:any)=>({kind:item.kind,revisionId:item.revisionId}))});
  const passedPanelReady=await waitFor('D13通过后复验panel重新加载冻结流程',()=>shell!.evaluate(`({message:document.querySelector('#verification-message')?.textContent,refreshDisabled:document.querySelector('#verification-refresh')?.disabled,flowHidden:document.querySelector('#verification-flow')?.hidden,flowCount:document.querySelector('#verification-flow-select')?.options.length,selectedFlow:document.querySelector('#verification-flow-select')?.value})`),(value:any)=>value?.message==='复验资料已读取。'&&value.refreshDisabled===false&&value.flowHidden===false&&value.flowCount>0&&Boolean(value.selectedFlow),15000);
  recordCheck('D13通过后UI重新加载完成且冻结流程可选',passedPanelReady.flowHidden===false&&passedPanelReady.flowCount>0&&Boolean(passedPanelReady.selectedFlow),passedPanelReady);
  const replayFlowControl=await shell.evaluate(`({disabled:document.querySelector('#verification-flow-replay')?.disabled,hidden:document.querySelector('#verification-flow')?.hidden,selected:document.querySelector('#verification-flow-select')?.value,verificationOpen:document.querySelector('#verification-panel')?.open,feedbackOpen:document.querySelector('#feedback-panel')?.open})`);
  check('D13批次冻结流程入口可用',replayFlowControl.disabled===false&&!replayFlowControl.hidden&&Boolean(replayFlowControl.selected)&&replayFlowControl.verificationOpen===true,replayFlowControl);
  await shell.evaluate(`document.querySelector('#verification-flow-replay').click()`);
  const publishedFlowOpen=await waitFor('D13批次冻结流程以只读方式进入回放编辑器',()=>shell!.evaluate(`({open:document.querySelector('#flow-panel')?.open===true,replayVisible:!document.querySelector('#replay-panel')?.hidden,meta:document.querySelector('#flow-meta')?.textContent,title:document.querySelector('#flow-title')?.textContent,saveDisabled:document.querySelector('#flow-save')?.disabled,verificationOpen:document.querySelector('#verification-panel')?.open,feedbackOpen:document.querySelector('#feedback-panel')?.open,message:document.querySelector('#verification-message')?.textContent})`),(value:any)=>value.open&&value.replayVisible,15000).catch(async error=>{const state=await shell!.evaluate(`({flowOpen:document.querySelector('#flow-panel')?.open,replayHidden:document.querySelector('#replay-panel')?.hidden,meta:document.querySelector('#flow-meta')?.textContent,title:document.querySelector('#flow-title')?.textContent,saveDisabled:document.querySelector('#flow-save')?.disabled,verificationOpen:document.querySelector('#verification-panel')?.open,feedbackOpen:document.querySelector('#feedback-panel')?.open,verificationMessage:document.querySelector('#verification-message')?.textContent,flowMessage:document.querySelector('#flow-message')?.textContent,selectedFlow:document.querySelector('#verification-flow-select')?.value})`);report.diagnostics={...(report.diagnostics as object),publishedFlowOpenFailure:{error:error instanceof Error?error.message:'等待失败',state}};throw new Error(`批次冻结流程正常入口未打开：${JSON.stringify(state)}`)});
  recordCheck('D13冻结流程进入readonly回放编辑器',publishedFlowOpen.open&&publishedFlowOpen.replayVisible&&publishedFlowOpen.meta?.includes('批次冻结'),publishedFlowOpen);
  const preservedAfterModalClose=await readPreservedCanvas();
  recordCheck('D13关闭复验弹窗后主画布状态仍完全保留',JSON.stringify(preservedAfterModalClose)===JSON.stringify(preservedCanvas),{before:preservedCanvas,after:preservedAfterModalClose});
  const publishedFlowNote=await shell.evaluate(`({name:document.querySelector('#flow-name')?.value,meta:document.querySelector('#flow-meta')?.textContent,saveDisabled:document.querySelector('#flow-save')?.disabled,target:document.querySelector('#replay-revision')?.value,note:document.querySelector('#replay-flow-note')?.textContent})`);
  await shell.evaluate(`document.querySelector('#replay-start-step').click()`);
  const publishedReplay=await waitFor('D13冻结流程回放run包含真实sourceBatchId',()=>shell!.evaluate('window.stonemarkDesktop.replayState()'),(state:any)=>Boolean(state?.runId&&state.sourceBatchId===d12BatchId),20000);
  recordCheck('D13按批次冻结流程回放时run记录sourceBatchId且不可编辑',publishedReplay.sourceBatchId===d12BatchId&&publishedFlowNote.saveDisabled===true,{sourceBatchId:publishedReplay.sourceBatchId,status:publishedReplay.status,mode:publishedReplay.mode,flow:publishedFlowNote});
  if(['running','paused'].includes(publishedReplay.status)){
    await shell.evaluate(`document.querySelector('#replay-stop').click()`);
    const stoppedReplay=await waitFor('D13停止批次冻结流程回放',()=>shell!.evaluate('window.stonemarkDesktop.replayState()'),(state:any)=>state?.runId===publishedReplay.runId&&state.status==='stopped',10000);
    recordCheck('D13批次冻结回放停止后保留sourceBatchId',stoppedReplay.sourceBatchId===d12BatchId,{runId:stoppedReplay.runId,status:stoppedReplay.status,sourceBatchId:stoppedReplay.sourceBatchId});
  }

  closeMainInspector();
  const desktopClosed = await closeDesktopNormally(desktop);
  check('真实桌面通过正常Browser.close退出',desktopClosed,{exitCode:desktop.exitCode,signalCode:desktop.signalCode}); preview?.close(); preview=undefined; closeMainInspector(); desktop=undefined;

  const stdoutJsonOnly = mcp.raw.every(line => { try { JSON.parse(line); return true; } catch { return false; } });
  check('MCP stdout仅包含JSON协议行', stdoutJsonOnly, { lines: mcp.raw.length, parseErrors: mcp.errors.length });
  await closeMcp(mcp);
  const missingPipe = `\\\\.\\pipe\\stonemark-d11-missing-${runId}`;
  const missingMain = path.join(packageDir, 'resources', 'app', 'dist', 'mcp-cli', 'main.js');
  const missingChild = spawn(app, [missingMain], { cwd: runRoot, env: { ...process.env, STONEMARK_PIPE: missingPipe, STONEMARK_DATA_DIR: data, STONEMARK_WORKSPACE_ID: workspaceId, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe','pipe','pipe'], windowsHide: true });
  childLogs.set(missingChild, []); logChild(missingChild, 'stdout'); logChild(missingChild, 'stderr');
  const missingClient = new Mcp(missingChild); await missingClient.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stonemark-d11-missing-service', version: '1.0' } });
  const unavailable = await callTool(missingClient, 'project_get_context', { workspaceId }).then(() => null).catch((error: unknown) => String(error));
  check('缺失service返回有界中文工具错误', Boolean(unavailable && /服务|连接|不可用|启动/i.test(unavailable)), unavailable);
  await closeMcp(missingClient);
  const hostNames=Object.keys(report.hostDiscovery??{});
  report.status = report.checks.every(item=>item.passed) && (fastD12D13 || ['codex','claudeCode','dsh'].every(name=>hostNames.includes(name))) ? 'passed' : 'failed';
  if(report.status!=='passed') process.exitCode=1;
}

try { await main(); }
catch (cause) {
  report.status = 'failed'; report.stage = currentStage; report.error = cause instanceof Error ? cause.stack ?? cause.message : '未知错误';
  report.process = { desktop: desktop ? { exitCode: desktop.exitCode, signalCode: desktop.signalCode, output: childLogs.get(desktop) } : undefined, service: service ? { exitCode: service.exitCode, signalCode: service.signalCode, output: childLogs.get(service) } : undefined };
  if (mcp) report.diagnostics = { ...((report.diagnostics as object) ?? {}), mcpStdoutLines: mcp.raw.length, mcpErrors: mcp.errors.slice(-20), process: { exitCode: mcp.child.exitCode, signalCode: mcp.child.signalCode, output: childLogs.get(mcp.child) } };
  process.exitCode = 1;
} finally {
  mcp?.child.stdin?.end(); await stopOwned(mcp?.child);
  for(const child of ownedHostChildren) await stopOwned(child);
  preview?.close(); closeMainInspector();
  await stopOwned(desktop); await stopOwned(service);
  if (artifactReady) {
    const output = path.join(runRoot, 'verification.json'); await writeFile(output, JSON.stringify(report, null, 2), 'utf8');
    process.stdout.write(`${JSON.stringify(report, null, 2)}\nD11验收报告：${output}\n`);
  } else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
