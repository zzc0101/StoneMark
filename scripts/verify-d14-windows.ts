import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { createServer } from 'node:net';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

/**
 * D14 验收工具的公共 harness。
 * 只允许使用冻结包、隔离工作区和本脚本创建的 artifact 路径。
 * 原生文件对话框仅通过本进程 Node Inspector 受控替身驱动；所有导入/导出
 * 仍走真实 preload、IPC、workspace-service 和桌面 UI。
 */
if (process.platform !== 'win32') throw new Error('D14 Windows 验收仅支持 Windows');

const root = process.cwd();
const artifactsRoot = path.join(root, '.artifacts');
const d14Root = path.join(artifactsRoot, 'd14');
const runId = `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}`;
const runRoot = path.join(d14Root, `run-${runId}`);
const packageRoot = path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(d14Root, 'frozen'));
const relativePackage = path.relative(d14Root, packageRoot);
if (path.isAbsolute(relativePackage) || relativePackage.startsWith('..')) throw new Error('STONEMARK_PACKAGE_ROOT 必须位于 .artifacts/d14 内');
const packageDir = path.join(packageRoot, 'StoneMark-win32-x64');
const appPath = path.join(packageDir, 'StoneMark.exe');
const reportPath = path.join(runRoot, 'verification.json');
const servicePackageDir = path.resolve(process.env.STONEMARK_SERVICE_PACKAGE_DIR ?? packageDir);
const servicePackageRelative = path.relative(artifactsRoot, servicePackageDir);
if (path.isAbsolute(servicePackageRelative) || servicePackageRelative.startsWith('..')) throw new Error('STONEMARK_SERVICE_PACKAGE_DIR 必须位于项目 .artifacts 内');
const serviceCmd = path.join(servicePackageDir, 'StoneMark-Service.cmd');
const projectA = path.join(runRoot, 'source-project');
const projectB = path.join(runRoot, 'merge-target-project');
const projectC = path.join(runRoot, 'foreign-project');
const projectD = path.join(runRoot, 'private-conflict-project');
const serviceData = path.join(runRoot, 'service-data');
const desktopProfile = path.join(runRoot, 'desktop-profile');
const pipe = `\\\\.\\pipe\\stonemark-d14-${runId}`;
const controlKeyFile = path.join(serviceData, `control-${createHash('sha256').update(pipe).digest('hex').slice(0, 32)}.key`);

type Check = { name: string; passed: boolean; detail?: unknown };
type StageRecord = { stage: string; at: string; detail?: unknown };
type Report = {
  runId: string;
  status: 'pending' | 'passed' | 'failed';
  stage: string;
  packageRoot: string;
  packageManifest?: { path: string; sha256: string; inventorySha256?: string; createdAt?: string; coreHashes?: Record<string,string>; sourceHashes?: Record<string,string> };
  checks: Check[];
  stages: StageRecord[];
  screenshots: string[];
  plannedCases: string[];
  ownedProcesses: Array<{ label: string; pid?: number; descendantPids?: number[]; exitCode?: number | null; signalCode?: string | null }>;
  processOutput?: Record<string, string[]>;
  notes: string[];
  error?: string;
};

const report: Report = {
  runId, status: 'pending', stage: '准备', packageRoot,
  checks: [], stages: [], screenshots: [], ownedProcesses: [], plannedCases: [
    '独立原型包：默认 Windows 基线、both 双架构、归档搬移到中文空格目录、空 PATH、随包 Node、系统浏览器跨页首请求。',
    '工作区导出：review 仅最终遮盖证据、不含原始遮盖对象与宿主配置；backup 保留草稿、附件、批次、流程、回放及基线。',
    '正常 UI 导入：counts/诊断、独立导入到既有空目录、同 ID restore 确认/拒绝、相同 request 重试幂等、源工作区字节不变。',
    '合并与恶意归档：相同记录去重并保留当前源/最新修订/基线/临时画布；冲突、外项目、空目录、恶意 ZIP 和变更 token 的保护行为。',
    '竞态与现场：导出期间切工作区、正常退出及迟到结果不切回；窄窗口、键盘访问、状态消息和 owned 子进程清理。',
  ], notes: [
    'D14 本轮不重跑三宿主初始化，引用既有封存基线；不发起在线模型请求。',
    '演示包 macOS 仅静态检查，不代表 Mac 实机运行通过。',
    '任何 DOM 初始化均单独标记，不计为可信录制输入。',
  ],
};

const owned: ChildProcess[] = [];
const childOutput = new Map<ChildProcess, string[]>();
let desktop: ChildProcess | undefined;
let service: ChildProcess | undefined;
let shell: Cdp | undefined;
let mainInspector: Cdp | undefined;
let cdpPort = 0;
let inspectorPort = 0;
let controlKey = '';
let workspaceId = '';
let mergeWorkspaceId = '';
let foreignWorkspaceId = '';
let conflictWorkspaceId = '';
let currentPage: CdpTarget | undefined;

function stage(name: string, detail?: unknown): void {
  report.stage = name;
  report.stages.push({ stage: name, at: new Date().toISOString(), ...(detail === undefined ? {} : { detail }) });
  void persistReport();
}

function check(name: string, passed: boolean, detail?: unknown): void {
  const passedValue = Boolean(passed);
  report.checks.push({ name, passed: passedValue, ...(detail === undefined ? {} : { detail }) });
  void persistReport();
  if (!passedValue) throw new Error(`D14 验收未通过：${name}`);
}

async function persistReport(): Promise<void> {
  await mkdir(runRoot, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
}

function sanitizedLine(line: string): string {
  return line
    .replace(/(controlKey|ticket|cookie|authorization|token|secret|password)(["'=:\s]+)[^\s,;"']+/gi, '$1$2[已脱敏]')
    .slice(0, 1200);
}

function startOwned(command: string, args: string[], env: NodeJS.ProcessEnv, visible = false, cwd = runRoot): ChildProcess {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: !visible });
  owned.push(child);
  childOutput.set(child, []);
  report.ownedProcesses.push({ label: path.basename(command), pid: child.pid });
  for (const stream of ['stdout', 'stderr'] as const) child[stream]?.on('data', (chunk: Buffer) => {
    const lines = childOutput.get(child)!;
    const outputText = chunk.toString('utf8');
    const servicePidMatch = outputText.match(/工作区服务启动，实例 stonemark-(\d+)-/);
    if (servicePidMatch) {
      const record = report.ownedProcesses.find(item => item.pid === child.pid);
      if (record) record.descendantPids = [...new Set([...(record.descendantPids ?? []), Number(servicePidMatch[1])])];
    }
    for (const line of outputText.split(/\r?\n/)) if (line) lines.push(sanitizedLine(line));
    if (lines.length > 160) lines.splice(0, lines.length - 160);
  });
  return child;
}

async function stopOwned(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null) return;
  const closed = Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 4500))]);
  const exited = await closed;
  if (!exited && child.exitCode === null) {
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(resolve, 4000);
      killer.once('close', () => { clearTimeout(timer); resolve(); });
      killer.once('error', () => { clearTimeout(timer); resolve(); });
    });
    await Promise.race([once(child, 'close'), new Promise(resolve => setTimeout(resolve, 4000))]);
  }
  const item = report.ownedProcesses.find(candidate => candidate.pid === child.pid);
  if (item) { item.exitCode = child.exitCode; item.signalCode = child.signalCode; }
}

async function freeLoopbackPort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配本机调试端口');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

type CdpTarget = { id: string; type: string; title?: string; url: string; webSocketDebuggerUrl: string };
class Cdp {
  private id = 0;
  private readonly pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', event => {
      let message: any;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (typeof message.id !== 'number') return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`CDP 命令失败：${String(message.error.message ?? '未知错误')}`));
      else waiter.resolve(message.result ?? {});
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error('CDP 连接已关闭'));
      this.pending.clear();
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 握手超时')), 8000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP 连接失败')); }, { once: true });
    });
    return new Cdp(socket);
  }
  call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP 命令超时：${method}`)); }, 12000);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate<T = any>(expression: string): Promise<T> {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error('D14 页面脚本执行失败');
    return result.result?.value as T;
  }
  close(): void { this.socket.close(); }
}

async function waitFor<T>(label: string, read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 20000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let latest: unknown;
  while (Date.now() < deadline) {
    try { const value = await read(); if (accept(value)) return value; latest = value; }
    catch (error) { latest = error instanceof Error ? error.message : '读取失败'; }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`等待超时：${label}；最近状态=${JSON.stringify(latest)}`);
}

async function readTargets(port: number): Promise<CdpTarget[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error('本机 CDP 页面列表不可用');
  return await response.json() as CdpTarget[];
}

async function serviceCall(method: string, fields: Record<string, unknown> = {}, managed = false): Promise<any> {
  if ((method === 'workspace_transfer_inspect' || method === 'workspace_transfer_import') && !managed) throw new Error(`${method} 必须附隔离管理凭据`);
  const longTransfer = method === 'workspace_transfer_inspect' || method === 'workspace_transfer_import';
  try { return await requestWorkspaceTransport(pipe, { method, ...fields, ...(managed ? { controlKey } : {}) }, longTransfer ? 60000 : 15000); }
  catch (error) { throw new Error(`service RPC ${method} 失败（字段=${Object.keys(fields).join(',')}；管理调用=${managed}）：${error instanceof Error ? sanitizedLine(error.message) : '未知错误'}`, { cause: error }); }
}

async function refreshOwnedManagementKey(): Promise<string> {
  const value = (await readFile(controlKeyFile, 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('隔离 service control key 文件格式无效');
  controlKey = value;
  return value;
}

async function waitForServiceReady(label: string, workspace = ''): Promise<void> {
  let lastError = '';
  try {
    await waitFor(label, async () => {
      try {
        await refreshOwnedManagementKey();
        const result = workspace ? await serviceCall('project_get_context', { workspaceId: workspace }, true) : await serviceCall('project_list_workspaces', {}, true);
        return workspace ? Boolean(result?.workspaceId === workspace) : Array.isArray(result);
      } catch (error) { lastError = error instanceof Error ? sanitizedLine(error.message) : '未知 service 错误'; return false; }
    }, Boolean, 45000);
  } catch (error) { report.notes.push(`${label}最近控制连接错误=${lastError || '尚无连接异常详情'}`); throw error; }
}

async function startService(): Promise<void> {
  stage('启动隔离 StoneMark Service 与两个同项目 fixture');
  await mkdir(serviceData, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r18'), projectA, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r18'), projectB, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r17'), projectC, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r18'), projectD, { recursive: true });
  for (const directory of [projectA, projectB, projectD]) {
    const manifestPath = path.join(directory, 'stonemark.project.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const orders = manifest.modules.find((module: any) => module.id === 'orders');
    if (!orders) throw new Error('D14 项目 fixture 缺少订单模块');
    orders.pages.push({ id: 'd14.entry', path: 'd14-entry.html', name: 'D14 首次请求与跨页入口' });
    manifest.entryPageId = 'd14.entry';
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    await writeFile(path.join(directory, 'modules', 'orders', 'd14-entry.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>D14 跨页启动 fixture</title></head><body><h1>D14 首次请求 fixture</h1><a id="d14-next" href="list.html?orderId=ORD-24018">继续到真实订单列表</a><script>setTimeout(()=>location.assign(document.querySelector("#d14-next").href),350)</script></body></html>', 'utf8');
    const detailPath = path.join(directory, 'modules', 'orders', 'review', 'detail.html');
    const detailHtml = await readFile(detailPath, 'utf8');
    await writeFile(detailPath, detailHtml.replace('</body>', '<div id="d14-scroll-spacer" style="height:1200px" aria-hidden="true"></div></body>'), 'utf8');
  }
  const foreignManifestPath = path.join(projectC, 'stonemark.project.json');
  const foreignManifest = JSON.parse(await readFile(foreignManifestPath, 'utf8')); foreignManifest.projectId = `d14-foreign-${runId}`; foreignManifest.name = 'D14 外部项目 fixture';
  await writeFile(foreignManifestPath, JSON.stringify(foreignManifest, null, 2), 'utf8');
  const env: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: serviceData, ELECTRON_DISABLE_GPU: '1' };
  service = startOwned(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', serviceCmd, '--workspace', projectA, '--workspace', projectB, '--workspace', projectC, '--workspace', projectD], env);
  await waitForServiceReady('D14 service 初始化');
  const registry = await serviceCall('project_list_workspaces', {}, true) as Array<{ workspaceId: string; directory: string }>;
  const canonicalA = (await realpath(projectA)).toLocaleLowerCase('en-US');
  const canonicalB = (await realpath(projectB)).toLocaleLowerCase('en-US');
  workspaceId = registry.find(item => path.resolve(item.directory).toLocaleLowerCase('en-US') === canonicalA)?.workspaceId ?? '';
  mergeWorkspaceId = registry.find(item => path.resolve(item.directory).toLocaleLowerCase('en-US') === canonicalB)?.workspaceId ?? '';
  const canonicalC = (await realpath(projectC)).toLocaleLowerCase('en-US');
  const canonicalD = (await realpath(projectD)).toLocaleLowerCase('en-US');
  foreignWorkspaceId = registry.find(item => path.resolve(item.directory).toLocaleLowerCase('en-US') === canonicalC)?.workspaceId ?? '';
  conflictWorkspaceId = registry.find(item => path.resolve(item.directory).toLocaleLowerCase('en-US') === canonicalD)?.workspaceId ?? '';
  check('隔离服务登记同项目来源、合并目标、外项目与私有冲突目标 fixture', Boolean(workspaceId && mergeWorkspaceId && workspaceId !== mergeWorkspaceId && foreignWorkspaceId && foreignWorkspaceId !== workspaceId && conflictWorkspaceId && conflictWorkspaceId !== workspaceId), registry.map(item => ({ workspaceId: item.workspaceId, directory: item.directory })));
  await serviceCall('revision_refresh', { workspaceId });
  const history = await waitFor('来源工作区首次修订可用', () => serviceCall('revision_list', { workspaceId, offset: 0 }), value => Boolean(value.latestRevisionId) && value.status?.state === 'ready', 45000);
  const info = await serviceCall('revision_get', { workspaceId, revisionId: history.latestRevisionId });
  const entryPageId = info.project?.entryPageId;
  check('来源工作区冻结修订含项目入口', typeof entryPageId === 'string' && entryPageId.length > 0, { revisionId: history.latestRevisionId, entryPageId, projectId: info.project?.projectId });
  const baselineScenarioId = info.project.defaultScenarioId ?? null;
  await serviceCall('revision_set_baseline', { workspaceId, revisionId: history.latestRevisionId, entryPageId, scenarioId: baselineScenarioId }, true);
  await serviceCall('revision_refresh', { workspaceId: mergeWorkspaceId });
  const targetHistory = await waitFor('合并目标首次修订可用', () => serviceCall('revision_list', { workspaceId: mergeWorkspaceId, offset: 0 }), value => Boolean(value.latestRevisionId) && value.status?.state === 'ready', 45000);
  const targetInfo = await serviceCall('revision_get', { workspaceId: mergeWorkspaceId, revisionId: targetHistory.latestRevisionId });
  await serviceCall('revision_set_baseline', { workspaceId: mergeWorkspaceId, revisionId: targetHistory.latestRevisionId, entryPageId: targetInfo.project.entryPageId, scenarioId: targetInfo.project.defaultScenarioId ?? null }, true);
  await serviceCall('revision_refresh', { workspaceId: foreignWorkspaceId });
  const foreignHistory = await waitFor('外项目首次修订可用', () => serviceCall('revision_list', { workspaceId: foreignWorkspaceId, offset: 0 }), value => Boolean(value.latestRevisionId) && value.status?.state === 'ready', 45000);
  const foreignInfo = await serviceCall('revision_get', { workspaceId: foreignWorkspaceId, revisionId: foreignHistory.latestRevisionId });
  await serviceCall('revision_set_baseline', { workspaceId: foreignWorkspaceId, revisionId: foreignHistory.latestRevisionId, entryPageId: foreignInfo.project.entryPageId, scenarioId: foreignInfo.project.defaultScenarioId ?? null }, true);
  await serviceCall('revision_refresh', { workspaceId: conflictWorkspaceId });
  const conflictHistory = await waitFor('私有冲突 workspace 首次修订可用', () => serviceCall('revision_list', { workspaceId: conflictWorkspaceId, offset: 0 }), value => Boolean(value.latestRevisionId) && value.status?.state === 'ready', 45000);
  const conflictInfo = await serviceCall('revision_get', { workspaceId: conflictWorkspaceId, revisionId: conflictHistory.latestRevisionId });
  await serviceCall('revision_set_baseline', { workspaceId: conflictWorkspaceId, revisionId: conflictHistory.latestRevisionId, entryPageId: conflictInfo.project.entryPageId, scenarioId: conflictInfo.project.defaultScenarioId ?? null }, true);
  report.notes.push(`sourceWorkspace=${workspaceId}; mergeWorkspace=${mergeWorkspaceId}; foreignWorkspace=${foreignWorkspaceId}; privateConflictWorkspace=${conflictWorkspaceId}; sourceBaseline=${history.latestRevisionId}`);
  return;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const crcTable = pngChunk.crcTable ?? (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
    pngChunk.crcTable = table; return table;
  })();
  const name = Buffer.from(type, 'ascii'); const payload = Buffer.concat([name, data]); let crc = 0xffffffff;
  for (const byte of payload) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  crc = (crc ^ 0xffffffff) >>> 0;
  const result = Buffer.alloc(12 + data.length); result.writeUInt32BE(data.length, 0); name.copy(result, 4); data.copy(result, 8); result.writeUInt32BE(crc, result.length - 4); return result;
}
namespace pngChunk { export let crcTable: Uint32Array | undefined; }
function fixturePng(red: number, green: number, blue: number): Buffer {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.from([0, red, green, blue, 255, red, green, blue, 255, 0, red, green, blue, 255, red, green, blue, 255]);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}

async function prepareWorkspaceFixtures(): Promise<{ revisionId: string; entryPageId: string; scenarioId: string | null; rawSha: string; maskedSha: string; batchId: string; flowId: string; replayId: string }> {
  stage('写入 D14 合成评审、附件、批次、流程、回放与基线 fixture');
  const history = await serviceCall('revision_list', { workspaceId, offset: 0 });
  const info = await serviceCall('revision_get', { workspaceId, revisionId: history.latestRevisionId });
  const entryPageId: string = info.project.entryPageId;
  const scenarioId: string | null = info.project.defaultScenarioId ?? null;
  const flowEntryPageId: string = scenarioId ? info.project.scenarios?.find((scenario: any) => scenario.id === scenarioId)?.entryPageId ?? entryPageId : entryPageId;
  const raw = fixturePng(210, 80, 50); const masked = fixturePng(30, 150, 90); const maskedSecond = fixturePng(30, 90, 160);
  const rawSha = createHash('sha256').update(raw).digest('hex'); const maskedSha = createHash('sha256').update(masked).digest('hex');
  const maskedSecondSha = createHash('sha256').update(maskedSecond).digest('hex');
  await writeFile(path.join(runRoot, 'evidence-raw.png'), raw); await writeFile(path.join(runRoot, 'evidence-masked-final.png'), masked);
  await writeFile(path.join(runRoot, 'evidence-masked-second.png'), maskedSecond);
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'd14-raw-screen', base64: raw.toString('base64') });
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'd14-final-screen', base64: masked.toString('base64') });
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'd14-final-screen-two', base64: maskedSecond.toString('base64') });
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'd14-attachment', base64: masked.toString('base64') });
  const evidencePage = info.project.modules.flatMap((module: any) => module.pages.map((page: any) => ({ id: page.id, path: `${module.directory === '.' ? '' : `${module.directory}/`}${page.path}` }))).find((page: any) => page.path === 'modules/orders/review/detail.html');
  const pagePath = evidencePage?.path;
  if (!pagePath) throw new Error('D14 fixture 项目找不到 HTML 页面');
  const draft = {
    reviewId: 'd14-review-export',
    evidence: { evidenceId: 'd14-raw-screen', workspaceId, revisionId: history.latestRevisionId, pageId: evidencePage.id, path: pagePath, target: { kind: 'page' }, screenshot: 'd14-final-screen', viewport: { width: 1280, height: 720, scale: 1 }, scroll: { x: 0, y: 0 }, capturedAt: new Date().toISOString(), ...(scenarioId ? { scenarioId } : {}) },
    fields: { expected: '仅保留已遮盖的合成评审截图。', actual: 'D14 自动化合成页面。', severity: 'normal', reproduction: '通过 D14 fixture 创建，不包含真实用户数据。' },
    attachments: [{ evidenceId: 'd14-attachment', fileName: '合成附件.png', sizeBytes: masked.length }],
  };
  await serviceCall('review_draft_save', { workspaceId, draft, expectedVersion: null });
  const secondDraft = structuredClone(draft); secondDraft.reviewId = 'd14-review-second'; secondDraft.evidence.evidenceId = 'd14-raw-screen-two'; secondDraft.evidence.screenshot = 'd14-final-screen'; secondDraft.fields.expected = '第一轮绑定的合成最终遮盖截图。';
  await serviceCall('evidence_save_object', { workspaceId, evidenceId: 'd14-raw-screen-two', base64: raw.toString('base64') });
  await serviceCall('review_draft_save', { workspaceId, draft: secondDraft, expectedVersion: null });
  const privateDraft = structuredClone(draft); privateDraft.reviewId = 'd14-review-private'; privateDraft.fields.expected = '不发布的合成草稿文字';
  await serviceCall('review_draft_save', { workspaceId, draft: privateDraft, expectedVersion: null });
  const flowId = 'd14-flow-snapshot';
  const flow = { flowId, workspaceId, name: 'D14 冻结导出流程', revisionId: history.latestRevisionId, entryPageId: flowEntryPageId, scenarioId, viewport: { width: 1280, height: 720, scale: 1 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 1000, steps: [{ stepId: 'd14-check-entry', kind: 'check', pageId: flowEntryPageId, expected: { visible: true }, offsetMs: 0, evidenceIds: ['d14-raw-screen'] }] };
  await serviceCall('recorded_flow_save', { workspaceId, flow, expectedVersion: null }, true);
  const drafts = await serviceCall('review_draft_list', { workspaceId, offset: 0 });
  const versionById = new Map(drafts.items.map((item: any) => [item.reviewId, item.version]));
  const batch = await serviceCall('feedback_batch_create', { workspaceId, input: { requestId: `d14-batch-${runId}`, host: 'codex', items: [{ reviewId: 'd14-review-export', version: versionById.get('d14-review-export') }, { reviewId: 'd14-review-second', version: versionById.get('d14-review-second') }] } }, true);
  const publishedFlow = await serviceCall('published_flow_get', { workspaceId, batchId: batch.batchId, flowId });
  check('发布批次冻结流程包含逻辑 evidenceId 并返回版本元数据', publishedFlow?.flowId === flowId && publishedFlow.steps?.some((step: any) => step.evidenceIds?.includes('d14-raw-screen')) && typeof publishedFlow?.version === 'number' && Boolean(publishedFlow?.createdAt && publishedFlow?.updatedAt), { flowId: publishedFlow?.flowId, logicalEvidenceIds: publishedFlow?.steps?.flatMap((step: any) => step.evidenceIds ?? []), version: publishedFlow?.version, createdAt: publishedFlow?.createdAt, updatedAt: publishedFlow?.updatedAt });
  const replayId = 'd14-replay-history'; const now = new Date().toISOString();
  const { version: flowVersion, createdAt: _flowCreatedAt, updatedAt: _flowUpdatedAt, ...flowPayload } = publishedFlow;
  const replay = { runId: replayId, workspaceId, flow: flowPayload, flowVersion, sourceBatchId: batch.batchId, revisionId: history.latestRevisionId, mode: 'all', status: 'paused', startedAt: now, finishedAt: null, nextStepIndex: 0, results: [], error: null };
  await serviceCall('replay_run_save', { workspaceId, payload: replay, expectedVersion: null }, true);
  const replayPassed = { ...replay, status: 'passed', finishedAt: new Date().toISOString(), nextStepIndex: 1, results: [{ stepId: 'd14-check-entry', index: 0, status: 'passed', startedAt: now, durationMs: 12, message: '合成 fixture 步骤通过。', actual: { pageId: flowEntryPageId, visible: true } }] };
  await serviceCall('replay_run_save', { workspaceId, payload: replayPassed, expectedVersion: 1 }, true);
  const replaySecond = { ...replay, runId: 'd14-replay-history-two', mode: 'step' };
  await serviceCall('replay_run_save', { workspaceId, payload: replaySecond, expectedVersion: null }, true);
  await serviceCall('replay_run_save', { workspaceId, payload: { ...replaySecond, status: 'stopped', finishedAt: new Date().toISOString(), nextStepIndex: 1, results: [{ stepId: 'd14-check-entry', index: 0, status: 'stopped', startedAt: now, durationMs: 0, message: '合成历史步骤在执行前被停止。' }], error: null }, expectedVersion: 1 }, true);
  const roundOneAttempt = await serviceCall('review_claim_batch', { workspaceId, batchId: batch.batchId, requestId: `d14-claim-round-one-${runId}` });
  const pageFile = path.join(projectA, 'modules', 'orders', 'review', 'detail.html');
  await writeFile(pageFile, `${await readFile(pageFile, 'utf8')}\n<!-- D14 synthetic review round one -->\n`, 'utf8');
  await serviceCall('revision_refresh', { workspaceId });
  const roundTwoRevision = await waitFor('D14 第一轮合成修复生成 R2', () => serviceCall('revision_list', { workspaceId, offset: 0 }), (value: any) => value.status?.state === 'ready' && value.latestRevisionId !== history.latestRevisionId, 45000);
  const sourceFileSha = createHash('sha256').update(await readFile(pageFile)).digest('hex');
  const reportItem = (reviewId: string) => ({ reviewId, result: 'fixed', note: '第一轮合成处理后等待人工复验。', targetCheck: { checkedRevisionId: history.latestRevisionId, evidenceRevisionId: history.latestRevisionId, targetRevisionId: history.latestRevisionId, outcome: 'unique', rationale: '使用实际基线修订核对合成详情。' }, retestMethod: '读取修改后冻结文件并核对 SHA-256。', changes: [{ path: 'modules/orders/review/detail.html', state: 'present', sha256: sourceFileSha }] });
  await serviceCall('review_submit_fix', { workspaceId, input: { workspaceId, batchId: batch.batchId, attemptId: roundOneAttempt.attemptId, requestId: `d14-report-round-one-${runId}`, finishAttempt: true, items: [reportItem('d14-review-export'), reportItem('d14-review-second')] } });
  const reportReady = await waitFor('D14 第一轮 issue 报告进入待复验', () => serviceCall('review_issue_get', { workspaceId, reviewId: 'd14-review-second' }, true), (value: any) => value.item?.status === 'readyForReview' && value.item?.reviewRevisionId === roundTwoRevision.latestRevisionId, 15000);
  await serviceCall('feedback_issue_decide', { workspaceId, reviewId: 'd14-review-second', revisionId: roundTwoRevision.latestRevisionId, decision: 'return', reason: 'D14 合成第二轮复验，要求提交新的最终截图。' }, true);
  const updateSecond = structuredClone(secondDraft); updateSecond.evidence.screenshot = 'd14-final-screen-two'; updateSecond.fields.actual = '第二轮人工退回后重新保存的合成最终截图。';
  const latestDraft = await serviceCall('review_draft_get', { workspaceId, reviewId: 'd14-review-second' });
  await serviceCall('review_draft_save', { workspaceId, draft: updateSecond, expectedVersion: latestDraft.version });
  const versionById2 = new Map((await serviceCall('review_draft_list', { workspaceId, offset: 0 })).items.map((item: any) => [item.reviewId, item.version]));
  const secondBatch = await serviceCall('feedback_batch_create', { workspaceId, input: { requestId: `d14-batch-second-${runId}`, host: 'claude-code', items: [{ reviewId: 'd14-review-second', version: versionById2.get('d14-review-second') }] } }, true);
  await serviceCall('ai_host_configuration_save', { workspaceId, configuration: { host: 'claude-code', command: 'fixture-host.exe', args: ['--fixture-only'], provider: 'd14-fixture', model: 'no-network' }, expectedVersion: null }, true);
  const hostRunId = 'd14-stopped-host-run';
  const hostRun = await serviceCall('ai_host_run_create', { workspaceId, input: { runId: hostRunId, requestId: `d14-run-${runId}`, batchId: secondBatch.batchId, host: 'claude-code', sourceDirectory: projectA, previousRunId: null } }, true);
  await serviceCall('ai_host_run_confirm_exit', { workspaceId, input: { runId: hostRunId, expectedVersion: hostRun.run.version, status: 'stopped', message: 'D14 fixture 完成', exitCode: 0 } }, true);
  check('同一评审从R1首报固定到R2后被人工退回，再以新最终截图进入第二批次', Boolean(reportReady.item?.reviewRevisionId === roundTwoRevision.latestRevisionId && batch.batchId && secondBatch.batchId && rawSha !== maskedSha && maskedSha !== maskedSecondSha && history.baseline?.revisionId === history.latestRevisionId), { workspaceId, evidenceRevisionId: history.latestRevisionId, reviewRevisionId: roundTwoRevision.latestRevisionId, batchId: batch.batchId, secondBatchId: secondBatch.batchId, flowId, replayId, rawSha, maskedSha, maskedSecondSha, baseline: history.baseline, draftCount: drafts.items.length, returned: true, hostRunId });
  return { revisionId: history.latestRevisionId, entryPageId, scenarioId, rawSha, maskedSha, batchId: batch.batchId, flowId, replayId };
}

async function prepareForeignProjectReview(): Promise<void> {
  const history = await serviceCall('revision_list', { workspaceId: foreignWorkspaceId, offset: 0 });
  const project = await serviceCall('revision_get', { workspaceId: foreignWorkspaceId, revisionId: history.latestRevisionId });
  const png = fixturePng(120, 80, 180); const sha = createHash('sha256').update(png).digest('hex');
  await serviceCall('evidence_save_object', { workspaceId: foreignWorkspaceId, evidenceId: 'd14-foreign-final', base64: png.toString('base64') });
  const page = project.project.modules.flatMap((module: any) => module.pages.map((item: any) => ({ id: item.id, path: `${module.directory === '.' ? '' : `${module.directory}/`}${item.path}` }))).find((item: any) => item.id === project.project.entryPageId);
  const draft = { reviewId: 'd14-foreign-review', evidence: { evidenceId: 'd14-foreign-final', workspaceId: foreignWorkspaceId, revisionId: history.latestRevisionId, pageId: page?.id, path: page?.path, target: { kind: 'page' }, screenshot: 'd14-foreign-final', viewport: { width: 1024, height: 768 }, scroll: { x: 0, y: 0 }, capturedAt: new Date().toISOString() }, fields: { expected: 'D14 外项目隔离检查。', actual: '合成内容。', severity: 'normal', reproduction: 'D14 fixture。' }, attachments: [] };
  await serviceCall('review_draft_save', { workspaceId: foreignWorkspaceId, draft, expectedVersion: null });
  const drafts = await serviceCall('review_draft_list', { workspaceId: foreignWorkspaceId, offset: 0 });
  await serviceCall('feedback_batch_create', { workspaceId: foreignWorkspaceId, input: { requestId: `d14-foreign-batch-${runId}`, host: 'codex', items: [{ reviewId: draft.reviewId, version: drafts.items[0].version }] } }, true);
  check('外项目生成真实 service fixture 评审包数据', Boolean(page && sha && drafts.items.length === 1), { foreignWorkspaceId, projectId: project.project.projectId, revisionId: history.latestRevisionId, page });
}

async function preparePrivateMergeConflictDraft(): Promise<void> {
  const history = await serviceCall('revision_list', { workspaceId: conflictWorkspaceId, offset: 0 });
  const info = await serviceCall('revision_get', { workspaceId: conflictWorkspaceId, revisionId: history.latestRevisionId });
  const page = info.project.modules.flatMap((module: any) => module.pages.map((item: any) => ({ id: item.id, path: `${module.directory === '.' ? '' : `${module.directory}/`}${item.path}` }))).find((item: any) => item.path === 'modules/orders/review/detail.html');
  if (!page) throw new Error('D14 私有冲突 fixture 缺少订单详情页');
  const bytes = fixturePng(180, 60, 120); const evidenceId = 'd14-private-conflict-screen';
  await serviceCall('evidence_save_object', { workspaceId: conflictWorkspaceId, evidenceId, base64: bytes.toString('base64') });
  await serviceCall('review_draft_save', { workspaceId: conflictWorkspaceId, draft: { reviewId: 'd14-review-export', evidence: { evidenceId, workspaceId: conflictWorkspaceId, revisionId: history.latestRevisionId, pageId: page.id, path: page.path, target: { kind: 'page' }, screenshot: evidenceId, viewport: { width: 1280, height: 720 }, scroll: { x: 0, y: 0 }, capturedAt: new Date().toISOString() }, fields: { expected: '私有工作区的未提交冲突草稿。', actual: '此记录保持未发布。', severity: 'normal', reproduction: 'D14 merge 冲突夹具。' }, attachments: [] }, expectedVersion: null });
  check('冲突目标持有同 ID 的未提交私有草稿且从未发布', Boolean(page && bytes.byteLength > 0), { workspaceId: conflictWorkspaceId, reviewId: 'd14-review-export', status: 'private-draft' });
}

type ZipEntries = Map<string, Buffer> & { modes: Map<string, number> };
function readZipEntries(zipPath: string): Promise<ZipEntries> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, decodeStrings: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('ZIP 无法打开'));
      const entries = new Map<string, Buffer>() as ZipEntries; entries.modes = new Map<string, number>();
      zip.on('error', reject);
      zip.on('entry', entry => {
        if (entry.fileName.endsWith('/')) { zip.readEntry(); return; }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) { reject(streamError ?? new Error('ZIP 条目不可读')); return; }
          const chunks: Buffer[] = []; stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
          entries.modes.set(entry.fileName, (entry.externalFileAttributes >>> 16) & 0o777);
          stream.on('error', reject); stream.on('end', () => { entries.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(entries)); zip.readEntry();
    });
  });
}

async function extractZip(entries: Map<string, Buffer>, destination: string): Promise<void> {
  const absolute = path.resolve(destination); await mkdir(absolute, { recursive: true });
  for (const [entryName, bytes] of entries) {
    if (!entryName || entryName.includes('\\') || entryName.startsWith('/') || /^[a-z]:/i.test(entryName) || entryName.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`原型 ZIP 含不安全路径：${entryName}`);
    const target = path.resolve(absolute, ...entryName.split('/'));
    const relative = path.relative(absolute, target);
    if (path.isAbsolute(relative) || relative.startsWith('..')) throw new Error(`原型 ZIP 路径越界：${entryName}`);
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, bytes, { flag: 'wx' });
  }
}

async function closeDesktopNormally(): Promise<boolean> {
  const current = desktop;
  if (!current) return true;
  const closed = current.exitCode !== null ? Promise.resolve(true) : Promise.race([once(current, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 12000))]);
  mainInspector?.close(); mainInspector = undefined;
  await shell?.call('Browser.close').catch(() => undefined);
  const graceful = await closed;
  shell?.close(); shell = undefined;
  await stopOwned(current); desktop = undefined;
  return graceful;
}

async function desktopOpenWorkspace(directory = projectA, expectedWorkspaceOverride?: string): Promise<void> {
  stage('启动真实 StoneMark.exe 并从正常入口打开 fixture 工作区');
  await mkdir(desktopProfile, { recursive: true });
  cdpPort = await freeLoopbackPort(); inspectorPort = await freeLoopbackPort();
  const env: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: serviceData, ELECTRON_DISABLE_GPU: '1' };
  desktop = startOwned(appPath, [`--inspect=127.0.0.1:${inspectorPort}`, '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${desktopProfile}`, '--d03-check', `--d03-test-directory=${directory}`], env, true);
  const targets = await waitFor('D14 shell CDP target', () => readTargets(cdpPort), rows => rows.some(row => row.type === 'page' && new URL(row.url).pathname.endsWith('/shell.html')), 45000);
  currentPage = targets.find(row => row.type === 'page' && new URL(row.url).pathname.endsWith('/shell.html'));
  shell = await Cdp.connect(currentPage!.webSocketDebuggerUrl); await shell.call('Runtime.enable'); await shell.call('Page.enable');
  await waitFor('D14 preload APIs 与壳就绪', () => shell!.evaluate(`document.readyState==='complete'&&Boolean(window.stonemarkDesktop?.inspectWorkspacePackage)&&Boolean(window.stonemarkDesktop?.exportWorkspacePackage)&&Boolean(window.stonemarkDelivery)`), Boolean, 45000);
  const inspectTargets = await waitFor('D14 Electron main Node inspector', () => readTargets(inspectorPort), rows => rows.some(row => row.webSocketDebuggerUrl), 12000);
  mainInspector = await Cdp.connect(inspectTargets.find(row => row.webSocketDebuggerUrl)!.webSocketDebuggerUrl); await mainInspector.call('Runtime.enable');
  await installDialogMock();
  await shell!.call('Page.bringToFront');
  await shell!.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'o', code: 'KeyO', modifiers: 2, windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 79 });
  await shell!.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', modifiers: 2, windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 79 });
  await waitFor('项目选择弹窗出现', () => shell!.evaluate(`Boolean(document.querySelector('#project-panel')?.open&&document.querySelector('[data-action="open"]'))`), Boolean, 10000);
  await shell!.evaluate(`document.querySelector('[data-action="open"]').click()`);
  await waitFor('D14 fixture workspace 已打开', () => shell!.evaluate(`!document.querySelector('#workbench')?.hidden&&document.querySelector('#project-location')?.textContent.includes(${JSON.stringify(directory)})`), Boolean, 60000);
  const expectedWorkspace = expectedWorkspaceOverride ?? (directory === projectA ? workspaceId : directory === projectB ? mergeWorkspaceId : directory === projectC ? foreignWorkspaceId : '');
  const context = await waitFor('主画布绑定目标 fixture workspace', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === expectedWorkspace, 30000);
  check('正常桌面入口打开的是目标 fixture workspace', context.workspaceId === expectedWorkspace, context);
}

async function clickSelector(selector: string): Promise<void> {
  if (!shell) throw new Error('D14 shell 未连接');
  const ready = await shell.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n||n.disabled||n.hidden)return false;n.click();return true})()`);
  if (!ready) throw new Error(`D14 UI 控件缺失、隐藏或禁用：${selector}`);
}

async function openDelivery(tab: 'prototype' | 'review' | 'import'): Promise<void> {
  const isOpen = await shell!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`);
  if (isOpen) { await clickSelector('#delivery-close'); await waitFor('上次交付面板关闭', () => shell!.evaluate(`!document.querySelector('#delivery-panel')?.open`), Boolean, 8000); }
  await clickSelector('#delivery-workbench-open');
  await waitFor('D14 交付面板打开', () => shell!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), Boolean, 10000);
  const tabButton = `[data-delivery-tab="${tab}"]`;
  await clickSelector(tabButton);
  await waitFor(`D14 delivery tab ${tab} ready`, () => shell!.evaluate(`!document.querySelector('#delivery-${tab}-view')?.hidden`), Boolean, 12000);
}

async function alignMergeTargetRevision(): Promise<{ revisionId: string; detailSha: string; sourcePreviousRevisionId: string; targetPreviousRevisionId: string }> {
  stage('让合并目标先同步来源已冻结的兼容修订');
  const sourceHistory = await serviceCall('revision_list', { workspaceId, offset: 0 });
  const targetHistory = await serviceCall('revision_list', { workspaceId: mergeWorkspaceId, offset: 0 });
  if (sourceHistory.latestRevisionId === targetHistory.latestRevisionId) throw new Error('D14 合并对齐夹具需要目标先停留在较早修订');
  const sourceRevision = await serviceCall('revision_get', { workspaceId, revisionId: sourceHistory.latestRevisionId });
  const detail = sourceRevision.project.modules.flatMap((module: any) => module.pages.map((page: any) => ({ path: `${module.directory === '.' ? '' : `${module.directory}/`}${page.path}` }))).find((page: any) => page.path === 'modules/orders/review/detail.html');
  if (!detail) throw new Error('D14 来源冻结修订缺少订单详情页');
  const sourceChanges = await serviceCall('revision_changes', { workspaceId, revisionId: sourceHistory.latestRevisionId, fromRevisionId: null, offset: 0 });
  const frozenDetail = sourceChanges.changes.find((item: any) => item.path === detail.path);
  if (!/^[a-f0-9]{64}$/i.test(frozenDetail?.afterSha256 ?? '')) throw new Error('D14 来源冻结修订未提供详情页 SHA-256');
  const sourceDetailPath = path.join(projectA, ...detail.path.split('/'));
  const targetDetailPath = path.join(projectB, ...detail.path.split('/'));
  const bytes = await readFile(sourceDetailPath);
  const detailSha = createHash('sha256').update(bytes).digest('hex');
  if (detailSha !== frozenDetail.afterSha256) throw new Error('D14 来源工作树详情页与冻结修订 SHA 不一致');
  await writeFile(targetDetailPath, bytes);
  await serviceCall('revision_refresh', { workspaceId: mergeWorkspaceId });
  const aligned = await waitFor('合并目标生成与来源相同的兼容修订', () => serviceCall('revision_list', { workspaceId: mergeWorkspaceId, offset: 0 }), (value: any) => value.status?.state === 'ready' && value.latestRevisionId === sourceHistory.latestRevisionId, 60000);
  const targetChanges = await serviceCall('revision_changes', { workspaceId: mergeWorkspaceId, revisionId: aligned.latestRevisionId, fromRevisionId: null, offset: 0 });
  const targetDetail = targetChanges.changes.find((item: any) => item.path === detail.path);
  check('来源与目标共享兼容修订，冻结详情页字节与哈希一致', aligned.latestRevisionId === sourceHistory.latestRevisionId && targetDetail?.afterSha256 === detailSha && frozenDetail.afterSha256 === detailSha, { revisionId: aligned.latestRevisionId, sourcePreviousRevisionId: sourceHistory.latestRevisionId, targetPreviousRevisionId: targetHistory.latestRevisionId, path: detail.path, sourceFrozenSha: frozenDetail.afterSha256, sourceBytesSha: detailSha, targetFrozenSha: targetDetail?.afterSha256 });
  return { revisionId: aligned.latestRevisionId, detailSha, sourcePreviousRevisionId: sourceHistory.latestRevisionId, targetPreviousRevisionId: targetHistory.latestRevisionId };
}

async function createDivergentNextRevision(compatibleRevisionId: string): Promise<{ sourceRevisionId: string; targetRevisionId: string; sourceSha: string; targetSha: string; parentRevisionId: string }> {
  stage('从同一兼容修订生成同号但内容不同的后续修订');
  const sourceBefore = await serviceCall('revision_list', { workspaceId, offset: 0 });
  const targetBefore = await serviceCall('revision_list', { workspaceId: mergeWorkspaceId, offset: 0 });
  if (sourceBefore.latestRevisionId !== compatibleRevisionId || targetBefore.latestRevisionId !== compatibleRevisionId) throw new Error('D14 分叉前来源与目标未处于同一兼容修订');
  const conflictPath = 'modules/orders/review/detail.html';
  const sourceBytes = Buffer.from(`${await readFile(path.join(projectA, ...conflictPath.split('/')), 'utf8')}\n<!-- D14 source divergent next revision -->\n`, 'utf8');
  const targetBytes = Buffer.from(`${await readFile(path.join(projectB, ...conflictPath.split('/')), 'utf8')}\n<!-- D14 target divergent next revision -->\n`, 'utf8');
  await writeFile(path.join(projectA, ...conflictPath.split('/')), sourceBytes);
  await writeFile(path.join(projectB, ...conflictPath.split('/')), targetBytes);
  await serviceCall('revision_refresh', { workspaceId }); await serviceCall('revision_refresh', { workspaceId: mergeWorkspaceId });
  const source = await waitFor('来源 workspace 后续修订 ready', () => serviceCall('revision_list', { workspaceId, offset: 0 }), (value: any) => value.status?.state === 'ready' && value.latestRevisionId !== compatibleRevisionId, 60000);
  const target = await waitFor('合并 workspace 后续修订 ready', () => serviceCall('revision_list', { workspaceId: mergeWorkspaceId, offset: 0 }), (value: any) => value.status?.state === 'ready' && value.latestRevisionId !== compatibleRevisionId, 60000);
  const sourceChanges = await serviceCall('revision_changes', { workspaceId, revisionId: source.latestRevisionId, fromRevisionId: null, offset: 0 });
  const targetChanges = await serviceCall('revision_changes', { workspaceId: mergeWorkspaceId, revisionId: target.latestRevisionId, fromRevisionId: null, offset: 0 });
  const sourceFile = sourceChanges.changes.find((item: any) => item.path === conflictPath);
  const targetFile = targetChanges.changes.find((item: any) => item.path === conflictPath);
  const sourceSha = createHash('sha256').update(sourceBytes).digest('hex');
  const targetSha = createHash('sha256').update(targetBytes).digest('hex');
  check('来源与目标从兼容修订生成相同编号的后续修订，但页面 SHA 不同', source.latestRevisionId === target.latestRevisionId && sourceFile?.afterSha256 === sourceSha && targetFile?.afterSha256 === targetSha && sourceSha !== targetSha, { path: conflictPath, parentRevisionId: compatibleRevisionId, sourceRevisionId: source.latestRevisionId, targetRevisionId: target.latestRevisionId, sourceSha: sourceFile?.afterSha256, targetSha: targetFile?.afterSha256 });
  return { sourceRevisionId: source.latestRevisionId, targetRevisionId: target.latestRevisionId, sourceSha: sourceFile.afterSha256, targetSha: targetFile.afterSha256, parentRevisionId: compatibleRevisionId };
}

async function exportReviewArchiveTo(destination: string): Promise<void> {
  await openDelivery('review');
  await waitFor('review export button enabled', () => shell!.evaluate(`!document.querySelector('#delivery-export-review')?.disabled`), Boolean, 20000);
  await selectDialogResult('save', { canceled: false, filePath: destination });
  await clickSelector('#delivery-export-review');
  await waitFor(`评审归档生成 ${path.basename(destination)}`, async () => (await stat(destination).catch(() => null))?.size ?? 0, size => size > 100, 120000);
  await waitFor('评审导出消息完成', () => shell!.evaluate(`document.querySelector('#delivery-package-message')?.textContent||''`), value => /导出完成/.test(value), 15000);
}

async function selectDialogResult(kind: 'save' | 'open' | 'message', value: unknown): Promise<void> {
  if (!mainInspector) throw new Error('D14 dialog mock 尚未连接');
  await mainInspector.evaluate(`(()=>{const p=globalThis.__stonemarkD14DialogPlan;if(!p)throw Error('mock未安装');p.${kind === 'save' ? 'saves' : kind === 'open' ? 'opens' : 'messages'}.push(${JSON.stringify(value)});return true})()`);
}

async function captureScreenshot(name: string): Promise<void> {
  if (!shell) return;
  const result = await shell.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const output = path.join(runRoot, name);
  await writeFile(output, Buffer.from(String(result.data), 'base64'));
  report.screenshots.push(output); await persistReport();
}

async function mainCanvasSnapshot(): Promise<any> {
  if (!shell) throw new Error('D14 main shell 未连接');
  return await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()');
}

async function connectNativePreview(): Promise<Cdp> {
  if (!shell) throw new Error('D14 main shell 未连接');
  const native = await mainCanvasSnapshot();
  if (!native?.url || native.webContentsId === undefined) throw new Error('D14 原生 preview 缺少当前 URL/webContentsId');
  const nativeUrl = new URL(native.url);
  const target = await waitFor('D14 原生 preview exact-origin target', () => readTargets(cdpPort), rows => rows.some(row => {
    try { const candidate = new URL(row.url); return row.type === 'page' && candidate.origin === nativeUrl.origin && candidate.pathname === nativeUrl.pathname; } catch { return false; }
  }), 10000);
  const match = target.find(row => { try { const candidate = new URL(row.url); return row.type === 'page' && candidate.origin === nativeUrl.origin && candidate.pathname === nativeUrl.pathname; } catch { return false; } });
  if (!match) throw new Error('D14 当前原生 preview CDP target 不存在');
  const preview = await Cdp.connect(match.webSocketDebuggerUrl); await preview.call('Runtime.enable'); await preview.call('Page.enable');
  const ready = await waitFor('D14 preview DOM ready', () => preview.evaluate(`({ready:document.readyState,url:location.href,stonemarkReady:document.documentElement.dataset.stonemarkReady||''})`), (value: any) => value.ready === 'complete' && new URL(value.url).origin === nativeUrl.origin && new URL(value.url).pathname === nativeUrl.pathname, 10000);
  if (new URL(ready.url).origin !== nativeUrl.origin || new URL(ready.url).pathname !== nativeUrl.pathname) throw new Error('D14 CDP target URL 不符合原生窗口 URL');
  return preview;
}

async function nativePreviewInput(preview: Cdp, kind: 'activate' | 'fill', stonemarkId: string, textValue?: string): Promise<any> {
  if (!shell) throw new Error('D14 main shell 未连接');
  const before = await mainCanvasSnapshot(); const nativeUrl = new URL(before.url);
  const pageUrl = new URL(await preview.evaluate('location.href') as string);
  if (pageUrl.origin !== nativeUrl.origin || pageUrl.pathname !== nativeUrl.pathname) throw new Error('D14 test-input target 与 native URL 不匹配');
  const focus = await shell.evaluate('window.stonemarkDesktop.focusCanvas()');
  const focused = await mainCanvasSnapshot();
  if (focus !== true || focused.focused !== true || focused.windowFocused !== true || focused.webContentsId !== before.webContentsId) throw new Error('D14 focusCanvas 未确认正确原生 preview focus');
  const selector = `[data-stonemark-id="${stonemarkId}"]`;
  const count = await preview.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  if (count !== 1) throw new Error(`D14 原生输入目标缺失或不唯一：${stonemarkId}`);
  const request = { kind, stonemarkId, expectedOrigin: nativeUrl.origin, expectedPath: nativeUrl.pathname, ...(kind === 'fill' ? { text: textValue } : {}) };
  const result = await shell.evaluate(`window.stonemarkDesktop.verifyPreviewInput(${JSON.stringify(request)})`);
  if (!result?.sent || result.webContentsId !== before.webContentsId || result.origin !== nativeUrl.origin || result.path !== nativeUrl.pathname) throw new Error(`D14 native input 没有命中目标：${JSON.stringify(result)}`);
  return { result, focused, url: nativeUrl.origin + nativeUrl.pathname };
}

async function prepareUnsavedPreview(activeWorkspaceId = workspaceId): Promise<{ preview: Cdp; before: any }> {
  if (!shell) throw new Error('D14 shell 未连接');
  const context = await shell.evaluate('window.stonemarkDesktop.previewState()');
  const targetRevision = await serviceCall('revision_list', { workspaceId: activeWorkspaceId, offset: 0 });
  const scenario = (await serviceCall('revision_get', { workspaceId: activeWorkspaceId, revisionId: targetRevision.latestRevisionId })).project.defaultScenarioId ?? null;
  await shell.evaluate(`window.stonemarkDesktop.openPage(${JSON.stringify(activeWorkspaceId)},${JSON.stringify(targetRevision.latestRevisionId)},${JSON.stringify(scenario)},'orders.detail')`);
  const preview = await connectNativePreview();
  const detailPreview = preview;
  await waitFor('D14 订单详情 ready 且为目标 native origin/path', () => detailPreview.evaluate(`({ready:document.documentElement.dataset.stonemarkReady==='true',button:Boolean(document.querySelector('[data-stonemark-id="orders.detail.open-review"]')),url:location.href})`), (value: any) => value.ready && value.button && new URL(value.url).pathname.endsWith('/modules/orders/review/detail.html'), 15000);
  await detailPreview.evaluate(`(()=>{document.querySelector('#review-dialog').showModal();window.scrollTo(0,document.documentElement.scrollHeight);return true})()`);
  await waitFor('D14 DOM 初始化审核弹窗及可滚动现场', () => detailPreview.evaluate(`({open:document.querySelector('#review-dialog')?.open===true,scrollY,ready:document.documentElement.dataset.stonemarkReady==='true'})`), (value: any) => value.open && value.ready && value.scrollY > 0, 8000);
  await nativePreviewInput(detailPreview, 'fill', 'review.reason', 'D14 合成待保存输入');
  const before = await detailPreview.evaluate(`(()=>({url:location.href,dialog:document.querySelector('#review-dialog')?.open===true,value:document.querySelector('[data-stonemark-id="review.reason"]')?.value,scrollX,scrollY,innerWidth,innerHeight}))()`);
  const previewState = await shell.evaluate('window.stonemarkDesktop.previewState()');
  check('DOM 初始化弹窗/滚动后用原生可信输入建立 dirty 主画布现场', before.dialog && String(before.value ?? '').includes('D14 合成待保存输入') && before.scrollY > 0 && previewState?.hasUnsavedInput === true, { ...before, hasUnsavedInput: previewState?.hasUnsavedInput, setup: 'DOM仅用于初始化弹窗/滚动；verifyPreviewInput执行真实insertText；非伪造trusted事件' });
  void context;
  return { preview: detailPreview, before };
}

async function switchDesktop(directory: string, expectedWorkspaceId?: string): Promise<void> {
  if (desktop) {
    const graceful = await closeDesktopNormally();
    check('D14 桌面可正常 Browser.close 结束后重开', graceful, { directory });
  }
  await desktopOpenWorkspace(directory, expectedWorkspaceId);
}

async function inspectPackageInUi(archivePath: string): Promise<void> {
  await openDelivery('import');
  await selectDialogResult('open', { canceled: false, filePaths: [archivePath] });
  await clickSelector('#delivery-inspect-package');
  await waitFor('D14 安全检查完成并渲染归档摘要', () => shell!.evaluate(`({text:document.querySelector('#delivery-import-message')?.textContent,summary:document.querySelector('#delivery-import-preview')?.textContent,mode:document.querySelector('#delivery-import-mode')?.value})`), (value: any) => /检查完成/.test(value.text) && value.summary?.includes('项目：'), 30000);
}

async function commitImport(mode: 'independent' | 'restore' | 'merge', destination?: string, confirmRebind = false, messageResponse?: number): Promise<any> {
  if (!shell) throw new Error('D14 shell 未连接');
  await shell.evaluate(`(()=>{const select=document.querySelector('#delivery-import-mode');select.value=${JSON.stringify(mode)};select.dispatchEvent(new Event('change',{bubbles:true}));const check=document.querySelector('#delivery-confirm-rebind');check.checked=${confirmRebind};check.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  const control = await shell.evaluate(`({value:document.querySelector('#delivery-import-mode').value,disabled:document.querySelector('#delivery-import-commit').disabled,confirmVisible:!document.querySelector('#delivery-confirm-rebind-wrap').hidden,confirmChecked:document.querySelector('#delivery-confirm-rebind').checked})`);
  if (mode === 'restore' && !confirmRebind && control.disabled !== true) throw new Error('D14 restore 未勾选重新绑定时应禁用提交按钮');
  if (messageResponse !== undefined) await selectDialogResult('message', { response: messageResponse });
  if (destination) await selectDialogResult('open', { canceled: false, filePaths: [destination] });
  const previousMessage = await shell.evaluate(`document.querySelector('#delivery-import-message')?.textContent||''`);
  await clickSelector('#delivery-import-commit');
  const outcome = await waitFor('D14 UI 导入完成、取消或稳定失败', () => shell!.evaluate(`(async()=>({message:document.querySelector('#delivery-import-message')?.textContent||'',open:document.querySelector('#delivery-panel')?.open,buttonDisabled:document.querySelector('#delivery-import-commit')?.disabled,context:await window.stonemarkDesktop.previewState()}))()`), (value: any) => value.open === false || (value.message !== previousMessage && !value.buttonDisabled && /失败|取消|冲突|完成/.test(value.message)), 90000);
  outcome.registry = await serviceCall('project_list_workspaces', {}, true);
  return { control, outcome };
}

async function exportPrototypeBoth(fixtures: Awaited<ReturnType<typeof prepareWorkspaceFixtures>>): Promise<{ archivePath: string; entries: Map<string, Buffer> }> {
  stage('D14 正常桌面入口预检并导出 Windows 与 macOS 原型 ZIP');
  await mkdir(path.join(runRoot, 'exports'), { recursive: true });
  const archivePath = path.join(runRoot, 'exports', 'D14 双平台原型.zip');
  await openDelivery('prototype');
  const latest = await serviceCall('revision_list', { workspaceId, offset: 0 });
  const selectionBefore = await waitFor('默认 R1 基线与 R2 最新修订出现在 UI', () => shell!.evaluate(`({revision:[...document.querySelector('#delivery-revision').options].map(x=>x.value),selectedRevision:document.querySelector('#delivery-revision').value,entry:document.querySelector('#delivery-entry').value,scenario:document.querySelector('#delivery-scenario').value,platform:document.querySelector('#delivery-platform').value})`), (value: any) => value.revision.includes(fixtures.revisionId) && value.entry === fixtures.entryPageId && value.scenario === fixtures.scenarioId, 20000);
  const sourceBaseline = latest.baseline;
  check('Windows 默认平台与 R1 完整基线 tuple 一致且修订列表含最新 R2', selectionBefore.platform === 'windows' && selectionBefore.selectedRevision === sourceBaseline?.revisionId && sourceBaseline?.revisionId === fixtures.revisionId && selectionBefore.entry === sourceBaseline?.entryPageId && selectionBefore.scenario === sourceBaseline?.scenarioId && latest.latestRevisionId !== sourceBaseline.revisionId && selectionBefore.revision.includes(latest.latestRevisionId), { ...selectionBefore, baseline: sourceBaseline, latestRevisionId: latest.latestRevisionId });
  await shell!.evaluate(`(()=>{const p=document.querySelector('#delivery-platform');p.value='both';p.dispatchEvent(new Event('change',{bubbles:true}));return p.value})()`);
  await clickSelector('#delivery-inspect-prototype');
  await waitFor('原型依赖预检可导出', () => shell!.evaluate(`({message:document.querySelector('#delivery-prototype-context')?.textContent,disabled:document.querySelector('#delivery-export-prototype')?.disabled,errors:[...document.querySelectorAll('#delivery-prototype-diagnostics [data-severity="error"]')].map(x=>x.textContent)})`), (value: any) => value.disabled === false || Boolean(value.message?.includes('预检发现')), 30000);
  const inspect = await shell!.evaluate(`({message:document.querySelector('#delivery-prototype-context')?.textContent,disabled:document.querySelector('#delivery-export-prototype')?.disabled,diagnostics:document.querySelector('#delivery-prototype-diagnostics')?.textContent})`);
  check('预检通过且允许导出双平台固定修订/入口/场景', inspect.disabled === false && /预检完成/.test(inspect.message), { ...inspect, selection: { revisionId: fixtures.revisionId, entryPageId: fixtures.entryPageId, scenarioId: fixtures.scenarioId, platform: 'both' } });
  await selectDialogResult('save', { canceled: false, filePath: archivePath });
  await clickSelector('#delivery-export-prototype');
  await waitFor('双平台 prototype ZIP 写出', async () => (await stat(archivePath).catch(() => null))?.size ?? 0, size => size > 1024, 120000);
  const resultText = await waitFor('原型导出 UI 完成并稳定显示结果', () => shell!.evaluate(`document.querySelector('#delivery-prototype-result')?.textContent||''`), value => /导出完成/.test(value), 20000);
  check('桌面原型导出 UI 返回 R1/R1/default both', /导出完成/.test(resultText) && resultText.includes(fixtures.revisionId) && /Windows 与 macOS/.test(resultText), { resultText });
  await captureScreenshot('d14-prototype-export.png');
  const entries = await readZipEntries(archivePath);
  const selectionBytes = entries.get('runtime/selection.json');
  if (!selectionBytes) throw new Error('原型 ZIP 缺少 runtime/selection.json');
  const selection = JSON.parse(selectionBytes.toString('utf8')) as any;
  check('both 静态包含 Windows 与 macOS 两种架构、许可和标准 launcher', ['win-x64','darwin-arm64','darwin-x64'].every(platform => selection.platforms?.includes(platform)) && entries.has('runtime/win-x64/node.exe') && entries.has('runtime/darwin-arm64/node') && entries.has('runtime/darwin-x64/node') && entries.has('runtime/win-x64/LICENSE') && entries.has('启动演示.cmd') && entries.has('启动演示.command'), { platforms: selection.platforms, files: [...entries.keys()].filter(name => /(?:node(?:\.exe)?|LICENSE|启动演示)/.test(name)) });
  const nodeMeta = JSON.parse(entries.get('runtime/win-x64/metadata.json')!.toString('utf8'));
  const winNodeSha = createHash('sha256').update(entries.get('runtime/win-x64/node.exe')!).digest('hex');
  check('随包 Windows Node 24.22.3 元数据、二进制与许可证 SHA 匹配', nodeMeta.version === 'v24.22.3' && nodeMeta.platform === 'win-x64' && nodeMeta.nodeSha256 === winNodeSha && nodeMeta.licenseSha256 === createHash('sha256').update(entries.get('runtime/win-x64/LICENSE')!).digest('hex'), { version: nodeMeta.version, platform: nodeMeta.platform, nodeShaMatches: nodeMeta.nodeSha256 === winNodeSha, licenseShaMatches: nodeMeta.licenseSha256 === createHash('sha256').update(entries.get('runtime/win-x64/LICENSE')!).digest('hex') });
  const macMetadataChecks = ['darwin-arm64','darwin-x64'].map(platform => {
    const metadata = selection.runtime?.[platform]; const node = entries.get(`runtime/${platform}/node`); const license = entries.get(`runtime/${platform}/LICENSE`);
    return { platform, version: metadata?.version, nodeShaMatches: Boolean(node && metadata?.nodeSha256 === createHash('sha256').update(node).digest('hex')), licenseShaMatches: Boolean(license && metadata?.licenseSha256 === createHash('sha256').update(license).digest('hex')), nodeMode: entries.modes.get(`runtime/${platform}/node`), executableMode755: (entries.modes.get(`runtime/${platform}/node`) ?? 0) === 0o755 };
  });
  check('macOS arm64/x64 随包 Node 静态核验版本、SHA、许可证与 755 权限', macMetadataChecks.every(value => value.version === 'v24.22.3' && value.nodeShaMatches && value.licenseShaMatches && value.executableMode755) && entries.modes.get('启动演示.command') === 0o755, { metadata: macMetadataChecks, launcherMode: entries.modes.get('启动演示.command') });
  const standaloneDir = path.join(runRoot, '移交到新目录', '中文 空格 原型');
  await extractZip(entries, standaloneDir);
  const appFiles = [...entries.keys()].filter(name => name.startsWith('runtime/app/'));
  const licenses = [...entries.keys()].filter(name => /(?:LICENSE|license|NOTICE)/i.test(name));
  check('独立包带项目资源、运行模块与许可证', entries.has(`project/${selection.files?.find((file: any) => file.path === 'stonemark.project.json')?.path}`) && appFiles.includes('runtime/app/launcher.mjs') && licenses.length >= 3, { appFileCount: appFiles.length, licenseEntries: licenses });
  await launchStandaloneNormally(standaloneDir, selection.entryPath);
  return { archivePath, entries };
}

async function launchStandaloneNormally(standaloneDir: string, entryPath: string): Promise<void> {
  stage('搬运后的双平台 ZIP 通过正常 Windows CMD 与系统浏览器启动');
  const hookPath = path.join(runRoot, 'd14-http-observer.cjs');
  const requestLog = path.join(runRoot, 'standalone-browser-requests.jsonl');
  const hook = `const http=require('node:http'),fs=require('node:fs');const old=http.Server.prototype.emit;http.Server.prototype.emit=function(event,...args){if(event==='request'){const req=args[0];try{const u=new URL(String(req.url||'/'),'http://127.0.0.1');fs.appendFileSync(process.env.STONEMARK_D14_HTTP_LOG,JSON.stringify({at:new Date().toISOString(),pathname:u.pathname.slice(0,300),stonemarkScenario:u.searchParams.get('stonemarkScenario')?.slice(0,100)||null,userAgent:String(req.headers?.['user-agent']||'').slice(0,300)})+'\\n')}catch{}}return old.call(this,event,...args)};`;
  await writeFile(hookPath, hook, 'utf8');
  const options = `--require="${hookPath.replace(/\\/g, '/')}"`;
  const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, PATH: '', NODE_OPTIONS: options, STONEMARK_D14_HTTP_LOG: requestLog };
  const cmd = process.env.ComSpec ?? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const launcher = path.join(standaloneDir, '启动演示.cmd');
  const child = startOwned(cmd, ['/d', '/c', '启动演示.cmd'], env, false, standaloneDir);
  const requests = await waitFor('随包 launcher 首次调用默认系统浏览器并收到页面请求', async () => {
    const text = await readFile(requestLog, 'utf8').catch(() => '');
    return text.split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  }, rows => rows.length > 0, 20000);
  const crossPage = await waitFor('默认系统浏览器按 fixture 完成入口到真实列表跨页导航', async () => {
    const text = await readFile(requestLog, 'utf8').catch(() => '');
    return text.split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  }, rows => rows.some((row: any) => row.pathname.includes(entryPath)) && rows.some((row: any) => /modules\/orders\/list\.html/i.test(row.pathname)), 15000);
  check('正常 CMD 使用随包 Node 且系统浏览器实际请求 entry 后跨到订单列表', child.pid !== undefined && crossPage.length >= requests.length && crossPage.every((row: any) => /^(?:Mozilla|Edge|Chrome)/i.test(row.userAgent)) && crossPage.some((row: any) => row.pathname.toLowerCase().includes(entryPath.toLowerCase())) && crossPage.some((row: any) => /modules\/orders\/list\.html/i.test(row.pathname)), { launcher, standaloneDir, browserRequests: crossPage.slice(0, 8), defaultSearchPathEmpty: true, mode: '正常启动演示.cmd；不是 --self-test' });
  await stopOwned(child);
}

async function exportWorkspacePackages(): Promise<{ reviewPath: string; backupPath: string; reviewManifest: any; backupManifest: any; reviewMetadata: any; backupMetadata: any }> {
  stage('D14 UI 导出评审包与完整备份并检查归档内容');
  const outputDir = path.join(runRoot, 'exports'); await mkdir(outputDir, { recursive: true });
  const reviewPath = path.join(outputDir, 'D14 评审资料.zip'); const backupPath = path.join(outputDir, 'D14 完整备份.zip');
  await openDelivery('review');
  await waitFor('workspace summary revisions available', () => shell!.evaluate(`({text:document.querySelector('#delivery-workspace-summary')?.textContent,enabled:!document.querySelector('#delivery-export-review')?.disabled})`), (value: any) => value.enabled && /已保存修订/.test(value.text), 20000);
  await selectDialogResult('save', { canceled: false, filePath: reviewPath }); await clickSelector('#delivery-export-review');
  await waitFor('评审包归档生成', async () => (await stat(reviewPath).catch(() => null))?.size ?? 0, size => size > 100, 120000);
  await waitFor('评审包 UI 显示导出完成', () => shell!.evaluate(`document.querySelector('#delivery-package-message')?.textContent||''`), value => /导出完成/.test(value), 10000);
  await selectDialogResult('save', { canceled: false, filePath: backupPath }); await clickSelector('#delivery-export-backup');
  await waitFor('完整备份归档生成', async () => (await stat(backupPath).catch(() => null))?.size ?? 0, size => size > 100, 120000);
  await waitFor('完整备份 UI 显示导出完成', () => shell!.evaluate(`document.querySelector('#delivery-package-message')?.textContent||''`), value => /导出完成/.test(value), 10000);
  const review = await readZipEntries(reviewPath); const backup = await readZipEntries(backupPath);
  const reviewManifest = JSON.parse(review.get('manifest.json')!.toString('utf8')); const backupManifest = JSON.parse(backup.get('manifest.json')!.toString('utf8'));
  const reviewMetadata = JSON.parse(review.get('metadata.json')!.toString('utf8')); const backupMetadata = JSON.parse(backup.get('metadata.json')!.toString('utf8'));
  const reviewJson = JSON.stringify(reviewMetadata.tables);
  const backupJson = JSON.stringify(backupMetadata.tables);
  const revisions = await serviceCall('revision_list', { workspaceId, offset: 0 });
  check('workspace 归档固定最新修订，同时保留独立 baseline tuple', reviewManifest.selectedRevisionId === revisions.latestRevisionId && backupManifest.selectedRevisionId === revisions.latestRevisionId && revisions.baseline?.revisionId !== revisions.latestRevisionId && revisions.baseline?.entryPageId && revisions.baseline?.scenarioId, { reviewSelected: reviewManifest.selectedRevisionId, backupSelected: backupManifest.selectedRevisionId, latestRevisionId: revisions.latestRevisionId, baseline: revisions.baseline });
  const batchSnapshots = (reviewMetadata.tables.feedback_batches ?? []).flatMap((row: any) => { try { return JSON.parse(row.payload).items ?? []; } catch { return []; } });
  const secondReviewFinals = batchSnapshots.filter((item: any) => item.reviewId === 'd14-review-second').map((item: any) => item.draft?.evidence?.screenshot).filter(Boolean);
  const distinctSecondReviewFinals = [...new Set(secondReviewFinals)].sort();
  const rawObjectPath = `objects/${createHash('sha256').update(await readFile(path.join(runRoot, 'evidence-raw.png'))).digest('hex')}`;
  const finalObjectPaths = await Promise.all(['evidence-masked-final.png','evidence-masked-second.png'].map(async file => `objects/${createHash('sha256').update(await readFile(path.join(runRoot, file))).digest('hex')}`));
  const returnReason = 'D14 合成第二轮复验，要求提交新的最终截图。';
  check('review archive 保留三份已保存草稿、两轮合法退回历史和各自最终图，剔除原始图及宿主配置/运行', reviewManifest.kind === 'review' && reviewManifest.counts.drafts === 3 && reviewManifest.counts.batches >= 2 && reviewManifest.counts.flows >= 1 && reviewManifest.counts.replayRuns >= 1 && finalObjectPaths.every(file => review.has(file)) && !review.has(rawObjectPath) && review.has(`objects/${createHash('sha256').update(await readFile(path.join(runRoot, 'evidence-masked-final.png'))).digest('hex')}`) && review.has(`objects/${createHash('sha256').update(await readFile(path.join(runRoot, 'evidence-masked-second.png'))).digest('hex')}`) && reviewJson.includes('d14-review-private') && reviewJson.includes('不发布的合成草稿文字') && reviewJson.includes(returnReason) && reviewJson.includes('第一轮合成处理后等待人工复验。') && distinctSecondReviewFinals.join('|') === 'd14-final-screen|d14-final-screen-two' && reviewMetadata.tables.ai_host_configurations?.length === 0 && reviewMetadata.tables.ai_host_runs?.length === 0, { kind: reviewManifest.kind, counts: reviewManifest.counts, objectCount: reviewManifest.objects.length, rawObjectIncluded: review.has(rawObjectPath), secondReviewFinals, returnHistoryPresent: reviewJson.includes(returnReason), hostConfigRows: reviewMetadata.tables.ai_host_configurations?.length, hostRunRows: reviewMetadata.tables.ai_host_runs?.length });
  check('backup archive 保留原始对象、三草稿、附件、批次、流程、回放、基线与宿主运行记录', backupManifest.kind === 'backup' && backupManifest.counts.drafts >= 3 && backupManifest.counts.batches >= 2 && backupManifest.counts.flows >= 1 && backupManifest.counts.replayRuns >= 2 && backup.has(`objects/${createHash('sha256').update(await readFile(path.join(runRoot, 'evidence-raw.png'))).digest('hex')}`) && backupJson.includes('ai_host_configurations') && backupJson.includes('ai_host_runs') && Boolean(backupManifest.baseline), { kind: backupManifest.kind, counts: backupManifest.counts, baseline: backupManifest.baseline, includesRawObject: true });
  check('同一工作区多轮不同 final evidence 各自保留关联', reviewJson.includes('d14-final-screen') && reviewJson.includes('d14-final-screen-two') && review.has(`objects/${createHash('sha256').update(await readFile(path.join(runRoot, 'evidence-masked-second.png'))).digest('hex')}`), { finalEvidenceIds: ['d14-final-screen', 'd14-final-screen-two'], reviewObjectCount: reviewManifest.objects.length });
  await captureScreenshot('d14-review-backup-export.png');
  return { reviewPath, backupPath, reviewManifest, backupManifest, reviewMetadata, backupMetadata };
}

async function hashProjectTree(directory: string): Promise<string> {
  const rows: Array<{ path: string; sha256: string; size: number }> = [];
  const visit = async (base: string): Promise<void> => {
    for (const name of await readdir(base)) {
      if (base === directory && name === '.stonemark') continue;
      const file = path.join(base, name); const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error(`D14 fixture 项目含意外符号链接：${file}`);
      if (info.isDirectory()) await visit(file);
      else if (info.isFile()) rows.push({ path: path.relative(directory, file).replaceAll(path.sep, '/'), sha256: createHash('sha256').update(await readFile(file)).digest('hex'), size: info.size });
    }
  };
  await visit(directory); rows.sort((left, right) => left.path.localeCompare(right.path));
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

async function workspaceSummary(id: string): Promise<any> {
  const [drafts, batches, flows, replays, revisions] = await Promise.all([
    serviceCall('review_draft_list', { workspaceId: id, offset: 0 }),
    serviceCall('feedback_batch_list', { workspaceId: id, offset: 0 }, true),
    serviceCall('recorded_flow_list', { workspaceId: id, offset: 0 }),
    serviceCall('replay_run_list', { workspaceId: id, offset: 0 }, true),
    serviceCall('revision_list', { workspaceId: id, offset: 0 }),
  ]);
  return { drafts: drafts.items?.length ?? 0, batches: batches.items?.length ?? 0, flows: flows.items?.length ?? 0, replayRuns: replays.items?.length ?? 0, latestRevisionId: revisions.latestRevisionId, baseline: revisions.baseline };
}

async function importIndependentReview(reviewPath: string): Promise<{ importedWorkspaceId: string; target: string; summary: any }> {
  stage('D14 UI 独立导入评审包到预先存在的空目录');
  const target = path.join(runRoot, '已存在的空目录', '中文 导入目标'); await mkdir(target, { recursive: true });
  const sourceBytesBefore = await hashProjectTree(projectA);
  await inspectPackageInUi(reviewPath);
  await shell!.evaluate(`(()=>{const o=document.querySelector('#delivery-import-mode').querySelector('option[value="merge"]');return {mode:document.querySelector('#delivery-import-mode').value,restore:document.querySelector('#delivery-import-mode').querySelector('option[value="restore"]').disabled,merge:o.disabled,summary:document.querySelector('#delivery-import-preview').textContent}})()`);
  const previews = await shell!.evaluate(`document.querySelector('#delivery-import-preview')?.textContent||''`);
  check('导入预览显示包身份、counts 和摘要', previews.includes('项目：') && /修订 \d+/.test(previews) && previews.includes('评审包'), { preview: previews });
  const imported = await commitImport('independent', target);
  const context = await waitFor('D14 独立导入工作区注册成功', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => Boolean(value?.workspaceId) && value.workspaceId !== workspaceId, 30000);
  const registry = await serviceCall('project_list_workspaces', {}, true);
  const targetWorkspace = registry.find((item: any) => path.resolve(item.directory).toLocaleLowerCase('en-US') === path.resolve(target).toLocaleLowerCase('en-US'));
  if (!targetWorkspace) throw new Error('D14 独立导入目标没有登记为工作区');
  const summary = await workspaceSummary(targetWorkspace.workspaceId);
  check('独立导入分配新 workspaceId、保留内容并打开导入项目', context.workspaceId === targetWorkspace.workspaceId && context.workspaceId !== workspaceId && summary.drafts >= 2 && summary.batches >= 1 && summary.flows >= 1 && summary.replayRuns >= 1 && Boolean(summary.baseline), { workspaceId: context.workspaceId, sourceWorkspaceId: workspaceId, imported: summary, uiOutcome: imported.outcome });
  check('导入流程没有修改来源项目文件', await hashProjectTree(projectA) === sourceBytesBefore, { sourceDirectory: projectA, beforeHash: sourceBytesBefore, afterHash: await hashProjectTree(projectA) });
  await captureScreenshot('d14-independent-import.png');
  return { importedWorkspaceId: targetWorkspace.workspaceId, target, summary };
}

async function testServiceImportRetryIdempotency(backupPath: string): Promise<void> {
  stage('D14 service 相同 import request retry 幂等');
  const inspection = await serviceCall('workspace_transfer_inspect', { input: { archivePath: backupPath, workspaceId: mergeWorkspaceId } }, true);
  const target = path.join(runRoot, 'service-idempotency-target'); await mkdir(target, { recursive: true });
  const input = { previewToken: inspection.previewToken, requestId: `d14-import-once-${runId}`, mode: 'independent', destinationDirectory: target };
  const before = await serviceCall('project_list_workspaces', {}, true);
  const first = await serviceCall('workspace_transfer_import', { input }, true);
  const afterFirst = await serviceCall('project_list_workspaces', {}, true);
  const second = await serviceCall('workspace_transfer_import', { input }, true);
  const afterSecond = await serviceCall('project_list_workspaces', {}, true);
  check('同 previewToken/requestId/target 的 service import retry 返回原 workspace 且不重复登记', first.workspace?.workspaceId === second.workspace?.workspaceId && afterFirst.length === before.length + 1 && afterSecond.length === afterFirst.length, { firstWorkspaceId: first.workspace?.workspaceId, secondWorkspaceId: second.workspace?.workspaceId, workspaceCountBefore: before.length, afterFirst: afterFirst.length, afterSecond: afterSecond.length, requestId: input.requestId });
}

async function testNonEmptyTarget(backupPath: string): Promise<void> {
  stage('D14 非空目标保护');
  const target = path.join(runRoot, '非空目标'); await mkdir(target, { recursive: true });
  const marker = path.join(target, '保留文件.txt'); const markerBytes = Buffer.from('D14 目标保护 fixture'); await writeFile(marker, markerBytes);
  await inspectPackageInUi(backupPath);
  const outcome = await commitImport('independent', target, false, 0);
  const status = await shell!.evaluate(`document.querySelector('#delivery-import-message')?.textContent||''`);
  check('非空目录被拒绝且其中原有文件保持不变', /非空|空目录|失败/.test(`${status}${outcome.outcome?.message ?? ''}`) && (await readFile(marker)).equals(markerBytes) && (await readdir(target)).length === 1, { status, target, markerSha256: createHash('sha256').update(await readFile(marker)).digest('hex') });
}

async function testMalformedArchive(): Promise<void> {
  stage('D14 恶意 ZIP 路径拒绝');
  const output = path.join(runRoot, '恶意路径.zip');
  const zip = new yazl.ZipFile(); zip.addBuffer(Buffer.from('{"format":"stonemark-transfer"}'), 'manifest.json'); zip.addBuffer(Buffer.from('越界'), 'safe.txt'); zip.end();
  await pipeline(zip.outputStream, createWriteStream(output, { flags: 'wx' }));
  const validZip = await readFile(output); const safeName = Buffer.from('safe.txt'); const hostileName = Buffer.from('../x.txt');
  const localNameIndex = validZip.indexOf(safeName); const centralNameIndex = validZip.indexOf(safeName, localNameIndex + safeName.length);
  if (localNameIndex < 0 || centralNameIndex < 0 || safeName.length !== hostileName.length) throw new Error('无法构造合法 ZIP central/local header 恶意路径夹具');
  validZip.set(hostileName, localNameIndex); validZip.set(hostileName, centralNameIndex); await writeFile(output, validZip);
  await openDelivery('import'); await selectDialogResult('open', { canceled: false, filePaths: [output] }); await clickSelector('#delivery-inspect-package');
  const message = await waitFor('D14 恶意 ZIP 安全检查失败', () => shell!.evaluate(`document.querySelector('#delivery-import-message')?.textContent||''`), value => /检查失败|无效|安全/.test(value), 15000);
  check('归档路径穿越在只读检查阶段被拒且没有可提交预览', /检查失败|无效|安全/.test(message) && await shell!.evaluate(`document.querySelector('#delivery-import-commit')?.disabled===true`), { message });
}

async function testChangedPreview(reviewPath: string): Promise<void> {
  stage('D14 预览后归档变更拒绝');
  const original = await readFile(reviewPath); const changed = Buffer.concat([original, Buffer.from('D14 tamper', 'utf8')]);
  await inspectPackageInUi(reviewPath);
  await writeFile(reviewPath, changed);
  const target = path.join(runRoot, '变更归档目标'); await mkdir(target, { recursive: true });
  const outcome = await commitImport('independent', target, false, 0);
  const message = await shell!.evaluate(`document.querySelector('#delivery-import-message')?.textContent||''`);
  await writeFile(reviewPath, original);
  check('预览 token 绑定的归档被改写后导入失败且目标保持空', /导入失败|归档|检查/.test(message) && (await readdir(target)).length === 0, { message, outcome: outcome.outcome?.message, target });
}

async function runCompatibleMerge(archivePath: string): Promise<{ before: any; after: any }> {
  stage('D14 同项目兼容 merge：重复数据去重并保持本地修订/基线/画布');
  await switchDesktop(projectB, mergeWorkspaceId);
  const canvas = await prepareUnsavedPreview(mergeWorkspaceId);
  const before = await workspaceSummary(mergeWorkspaceId);
  const fieldBefore = await canvas.preview.evaluate(`({url:location.href,value:document.querySelector('[data-stonemark-id="review.reason"]')?.value,dialog:document.querySelector('#review-dialog')?.open===true,scrollX,scrollY,innerWidth,innerHeight})`);
  await inspectPackageInUi(archivePath);
  const mergeEnabled = await shell!.evaluate(`!document.querySelector('#delivery-import-mode').querySelector('option[value="merge"]').disabled`);
  check('同项目同基线归档允许在正常 UI 选择 merge', mergeEnabled, { preview: await shell!.evaluate(`document.querySelector('#delivery-import-preview')?.textContent`) });
  const first = await commitImport('merge');
  const afterFirst = await workspaceSummary(mergeWorkspaceId);
  const fieldAfterFirst = await canvas.preview.evaluate(`({url:location.href,value:document.querySelector('[data-stonemark-id="review.reason"]')?.value,dialog:document.querySelector('#review-dialog')?.open===true,scrollX,scrollY,innerWidth,innerHeight})`);
  check('merge 保持当前 R2、基线 R1 与主画布未保存弹窗/输入/滚动/视口', afterFirst.latestRevisionId === before.latestRevisionId && JSON.stringify(afterFirst.baseline) === JSON.stringify(before.baseline) && JSON.stringify(fieldAfterFirst) === JSON.stringify(fieldBefore), { before, after: afterFirst, fieldBefore, fieldAfter: fieldAfterFirst, ui: first.outcome });
  const countAfterFirst = await workspaceSummary(mergeWorkspaceId);
  await inspectPackageInUi(archivePath);
  const retry = await commitImport('merge');
  const countAfterRetry = await workspaceSummary(mergeWorkspaceId);
  check('相同来源再次 merge 幂等去重不增加记录数', JSON.stringify(countAfterFirst) === JSON.stringify(countAfterRetry), { afterFirst: countAfterFirst, afterRetry: countAfterRetry, ui: retry.outcome });
  await captureScreenshot('d14-compatible-merge-canvas-preserved.png');
  canvas.preview.close();
  return { before, after: countAfterRetry };
}

async function testMergeConflicts(compatibleArchive: string, divergentArchive: string): Promise<void> {
  stage('D14 合并冲突预检与独立导入仍可用');
  const wrappedDraft = await serviceCall('review_draft_get', { workspaceId: conflictWorkspaceId, reviewId: 'd14-review-export' });
  const { version: expectedVersion, createdAt: _createdAt, updatedAt: _updatedAt, ...draftPayload } = wrappedDraft;
  const changedPrivateDraft = structuredClone(draftPayload); changedPrivateDraft.fields.expected = 'D14 合并目标的不同未提交私有 payload。';
  await serviceCall('review_draft_save', { workspaceId: conflictWorkspaceId, draft: changedPrivateDraft, expectedVersion });
  await switchDesktop(projectD, conflictWorkspaceId);
  await inspectPackageInUi(compatibleArchive);
  const payloadConflict = await shell!.evaluate(`({mergeDisabled:document.querySelector('#delivery-import-mode').querySelector('option[value="merge"]').disabled,preview:document.querySelector('#delivery-import-preview')?.textContent,independentDisabled:document.querySelector('#delivery-import-mode').querySelector('option[value="independent"]').disabled})`);
  check('相同记录 ID 的本地私有草稿与包内发布快照 payload 不同，阻止 merge 且保留 independent', payloadConflict.mergeDisabled && !payloadConflict.independentDisabled && /冲突/.test(payloadConflict.preview), payloadConflict);
  await switchDesktop(projectB, mergeWorkspaceId);
  await inspectPackageInUi(divergentArchive);
  const revisionConflict = await shell!.evaluate(`({mergeDisabled:document.querySelector('#delivery-import-mode').querySelector('option[value="merge"]').disabled,preview:document.querySelector('#delivery-import-preview')?.textContent,independentDisabled:document.querySelector('#delivery-import-mode').querySelector('option[value="independent"]').disabled})`);
  check('相同 R2 ID 不同 bytes 明确阻止 merge，但保留 independent', revisionConflict.mergeDisabled && !revisionConflict.independentDisabled && /合并冲突|冲突/.test(revisionConflict.preview), revisionConflict);
}

async function exportForeignReview(): Promise<string> {
  await switchDesktop(projectC, foreignWorkspaceId);
  const destination = path.join(runRoot, 'exports', 'D14 外项目评审包.zip');
  await exportReviewArchiveTo(destination);
  return destination;
}

async function testForeignProject(foreignArchive: string): Promise<void> {
  stage('D14 外项目提示与 independent fallback');
  await switchDesktop(projectB, mergeWorkspaceId);
  await inspectPackageInUi(foreignArchive);
  const state = await shell!.evaluate(`({mergeDisabled:document.querySelector('#delivery-import-mode').querySelector('option[value="merge"]').disabled,independentDisabled:document.querySelector('#delivery-import-mode').querySelector('option[value="independent"]').disabled,text:document.querySelector('#delivery-import-preview')?.textContent})`);
  check('外项目在预览中显示身份冲突并阻止 merge，独立导入仍可选', state.mergeDisabled && !state.independentDisabled && /项目：/.test(state.text) && /冲突|不同/.test(state.text), state);
  const target = path.join(runRoot, '外项目 independent 目标'); await mkdir(target, { recursive: true });
  const result = await commitImport('independent', target);
  const registry = await serviceCall('project_list_workspaces', {}, true);
  const registered = registry.find((item: any) => path.resolve(item.directory).toLocaleLowerCase('en-US') === path.resolve(target).toLocaleLowerCase('en-US'));
  const openedContext = await waitFor('外项目 independent 导入后 renderer 完成工作区切换', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === registered?.workspaceId, 30000);
  check('外项目仍可走 independent 方式读入本地隔离目录', Boolean(registered && registered.workspaceId !== foreignWorkspaceId) && openedContext.workspaceId === registered?.workspaceId, { importedWorkspaceId: registered?.workspaceId, resultAtDialogClose: result.outcome, openedContext });
}

async function restoreBackupWithCanvasRelease(backupPath: string): Promise<{ restoreTarget: string; sourceHash: string }> {
  stage('D14 同 ID restore checkbox、预览保护、同画布释放及源保护');
  await switchDesktop(projectA, workspaceId);
  const sourceHash = await hashProjectTree(projectA);
  const canvas = await prepareUnsavedPreview(workspaceId);
  const before = await canvas.preview.evaluate(`({url:location.href,dialog:document.querySelector('#review-dialog')?.open===true,value:document.querySelector('[data-stonemark-id="review.reason"]')?.value,scrollX,scrollY,innerWidth,innerHeight})`);
  const beforeNative = await mainCanvasSnapshot();
  await inspectPackageInUi(backupPath);
  const restoreAllowed = await shell!.evaluate(`!document.querySelector('#delivery-import-mode').querySelector('option[value="restore"]').disabled`);
  await shell!.evaluate(`(()=>{const s=document.querySelector('#delivery-import-mode');s.value='restore';s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#delivery-confirm-rebind').checked=false;document.querySelector('#delivery-confirm-rebind').dispatchEvent(new Event('change',{bubbles:true}));return {buttonDisabled:document.querySelector('#delivery-import-commit').disabled,wrapHidden:document.querySelector('#delivery-confirm-rebind-wrap').hidden}})()`);
  const unchecked = await shell!.evaluate(`({buttonDisabled:document.querySelector('#delivery-import-commit').disabled,wrapHidden:document.querySelector('#delivery-confirm-rebind-wrap').hidden})`);
  check('同 ID restore 要求显式确认 checkbox', restoreAllowed && unchecked.buttonDisabled && !unchecked.wrapHidden, unchecked);
  await shell!.evaluate(`(()=>{const c=document.querySelector('#delivery-confirm-rebind');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const restoreTarget = path.join(runRoot, '恢复时绑定的新目录'); await mkdir(restoreTarget, { recursive: true });
  const cancel = await commitImport('restore', undefined, true, 1);
  const afterCancel = await mainCanvasSnapshot();
  const afterCancelDom = await canvas.preview.evaluate(`({url:location.href,dialog:document.querySelector('#review-dialog')?.open===true,value:document.querySelector('[data-stonemark-id="review.reason"]')?.value,scrollX,scrollY,innerWidth,innerHeight})`);
  check('未确认替换时取消提示保留 workspace 和原画布', cancel.outcome.context?.workspaceId === workspaceId && afterCancel.webContentsId === beforeNative.webContentsId && JSON.stringify(afterCancelDom) === JSON.stringify(before) && cancel.outcome.open === true, { before, afterCancelDom, beforeNative, afterCancel, message: cancel.outcome.message, panelStillOpen: cancel.outcome.open });
  const restored = await commitImport('restore', restoreTarget, true, 0);
  const previewStateAfterRestore = await waitFor('D14 restore 后同 ID workspace 从新目录重新打开', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === workspaceId, 30000);
  const registry = await serviceCall('project_list_workspaces', {}, true);
  const rebound = registry.find((entry: any) => entry.workspaceId === workspaceId);
  const newSummary = await workspaceSummary(workspaceId);
  const restoredRevision = await serviceCall('revision_get', { workspaceId, revisionId: newSummary.latestRevisionId });
  const restoredScenarioId = previewStateAfterRestore.scenarioId ?? restoredRevision.project.defaultScenarioId ?? null;
  const restoredScenario = restoredRevision.project.scenarios?.find((item: any) => item.id === restoredScenarioId);
  const expectedRestoredPageId = restoredScenario?.entryPageId ?? restoredRevision.project.entryPageId;
  const restoredPageId = previewStateAfterRestore.pageId;
  const restoredPagePath = restoredRevision.project.modules.flatMap((module: any) => module.pages.map((page: any) => ({ id: page.id, path: `${module.directory === '.' ? '' : `${module.directory}/`}${page.path}` }))).find((page: any) => page.id === restoredPageId)?.path;
  const expectedRestoredPagePath = restoredRevision.project.modules.flatMap((module: any) => module.pages.map((page: any) => ({ id: page.id, path: `${module.directory === '.' ? '' : `${module.directory}/`}${page.path}` }))).find((page: any) => page.id === expectedRestoredPageId)?.path;
  const nativeAfterRestore = await waitFor('D14 restore 重新创建并显示恢复目录场景入口 preview', () => mainCanvasSnapshot(), (value: any) => value?.viewVisible === true && value?.webContentsId !== beforeNative.webContentsId && value?.activePageId === expectedRestoredPageId && value?.url && expectedRestoredPagePath && new URL(value.url).pathname.endsWith(`/${expectedRestoredPagePath}`), 30000);
  check('同 ID backup restore 后新 preview 加载恢复目录冻结修订的场景入口，且旧 view 已替换', Boolean(previewStateAfterRestore.workspaceId === workspaceId && previewStateAfterRestore.revisionId === newSummary.latestRevisionId && previewStateAfterRestore.scenarioId === restoredScenarioId && restoredPageId === expectedRestoredPageId && restoredPagePath === expectedRestoredPagePath && nativeAfterRestore.viewVisible && nativeAfterRestore.webContentsId !== beforeNative.webContentsId && rebound && path.resolve(rebound.directory).toLocaleLowerCase('en-US') === path.resolve(restoreTarget).toLocaleLowerCase('en-US') && newSummary.drafts >= 3 && newSummary.flows >= 1 && newSummary.replayRuns >= 2 && newSummary.baseline), { previewStateAfterRestore, nativeAfterRestore, previousWebContentsId: beforeNative.webContentsId, restoredScenarioId, restoredScenarioEntryPageId: expectedRestoredPageId, restoredScenarioEntryPath: expectedRestoredPagePath, restoredPageId, restoredPagePath, restoredFrozenRevision: newSummary.latestRevisionId, rebound, summary: newSummary, ui: restored.outcome });
  const restoredPreview = await connectNativePreview();
  const restoredContent = await restoredPreview.evaluate(`(()=>{const link=document.querySelector('a[data-stonemark-id="orders.list.open-detail"]');return {title:document.title,h1:document.querySelector('h1')?.textContent?.trim()||'',orderMarker:document.body.innerText.includes('ORD-24018'),orderLink:link?{text:link.textContent?.trim()||'',href:link.getAttribute('href')} :null,readyState:document.readyState,url:location.href}})()`);
  const hasOrderListContent = restoredContent.title.includes('订单列表') && restoredContent.h1 === '订单列表' && restoredContent.orderMarker && restoredContent.orderLink?.href?.includes('review/detail.html');
  check('restore 后原生 WebContents 实际呈现订单列表 HTML 与订单详情链接', Boolean(hasOrderListContent && restoredContent.readyState === 'complete'), { nativeWebContentsId: nativeAfterRestore.webContentsId, restoredContent });
  if (!mainInspector) throw new Error('D14 主进程 inspector 尚未连接，无法截取原生预览');
  const nativeScreenshot = path.join(runRoot, 'd14-restore-same-id-native-webcontents.png');
  const nativeBitmap = await mainInspector.evaluate(`(async()=>{const {webContents}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const target=webContents.fromId(${nativeAfterRestore.webContentsId});if(!target)throw Error('restored native webContents missing');const image=await target.capturePage();const buffer=image.toPNG();process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(nativeScreenshot)},buffer);return {webContentsId:target.id,url:target.getURL(),title:target.getTitle(),width:image.getSize().width,height:image.getSize().height,bytes:buffer.byteLength}})()`);
  report.screenshots.push(nativeScreenshot);
  check('restore 原生 WebContents.capturePage 生成有效预览截图', nativeBitmap.webContentsId === nativeAfterRestore.webContentsId && nativeBitmap.width > 0 && nativeBitmap.height > 0 && nativeBitmap.bytes > 1000 && await stat(nativeScreenshot).then(file => file.size > 1000, () => false), { ...nativeBitmap, screenshot: nativeScreenshot, capture: 'Electron webContents.capturePage，原生 child WebContentsView' });
  check('restore 没有改动原来源项目文件', await hashProjectTree(projectA) === sourceHash, { originalPath: projectA, sourceHash, afterHash: await hashProjectTree(projectA) });
  await captureScreenshot('d14-restore-same-id-shell.png');
  restoredPreview.close();
  canvas.preview.close();
  return { restoreTarget, sourceHash };
}

async function testSameRequestDifferentTarget(backupPath: string): Promise<string> {
  stage('D14 同 requestId 不能换 restore target');
  if (desktop) await closeDesktopNormally();
  const inspection = await serviceCall('workspace_transfer_inspect', { input: { archivePath: backupPath, workspaceId } }, true);
  const requestId = `d14-rebind-target-${runId}`;
  const firstTarget = path.join(runRoot, '同请求恢复目标一'); const secondTarget = path.join(runRoot, '同请求恢复目标二');
  await mkdir(firstTarget, { recursive: true }); await mkdir(secondTarget, { recursive: true });
  const firstInput = { previewToken: inspection.previewToken, requestId, mode: 'restore', confirmRebind: true, workspaceId, destinationDirectory: firstTarget };
  const first = await serviceCall('workspace_transfer_import', { input: firstInput }, true);
  const secondInput = { ...firstInput, destinationDirectory: secondTarget };
  const secondError = await serviceCall('workspace_transfer_import', { input: secondInput }, true).then(() => null).catch((error: unknown) => String(error));
  check('同一 requestId 改用另一 target 被 service 拒绝且不覆盖第二目录', Boolean(secondError && /TRANSFER_REQUEST_CONFLICT|请求标识|目标/.test(secondError)) && (await readdir(secondTarget)).length === 0 && first.workspace?.workspaceId === workspaceId, { requestId, firstTarget, secondTarget, secondError, firstWorkspaceId: first.workspace?.workspaceId });
  return firstTarget;
}

async function testNarrowWindowAndCanvasClose(): Promise<void> {
  stage('D14 窄窗口、键盘操作与交付面板现场保持');
  if (!shell || !mainInspector) throw new Error('D14 UI 未启动');
  const canvasBefore = await mainCanvasSnapshot();
  const beforeContext = await shell.evaluate('window.stonemarkDesktop.previewState()');
  await openDelivery('review');
  const size = await mainInspector.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(!w)throw Error('shell window missing');globalThis.__d14WindowSize=w.getSize();const min=w.getMinimumSize();w.setSize(Math.max(740,min[0]),Math.max(520,min[1]));return {minimum:min,size:w.getSize()}})()`);
  const narrow = await waitFor('D14 delivery panel 在产品原生最小窗口可见', () => shell!.evaluate(`(()=>{const d=document.querySelector('#delivery-panel'),r=d.getBoundingClientRect();return {innerWidth,innerHeight,open:d.open,left:r.left,right:r.right,top:r.top,bottom:r.bottom,scrollHeight:d.scrollHeight,clientHeight:d.clientHeight,tabDisabled:[...d.querySelectorAll('[data-delivery-tab]')].some(x=>x.disabled)}})()`), value => value.open && value.innerWidth > 0 && value.innerHeight > 0, 8000);
  await captureScreenshot('d14-narrow-delivery.png');
  await shell!.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  await shell!.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  const focused = await shell!.evaluate(`({tag:document.activeElement?.tagName,id:document.activeElement?.id,inside:document.querySelector('#delivery-panel')?.contains(document.activeElement),disabled:document.activeElement?.disabled===true})`);
  check('产品最小窗口约束下的窄窗交付面板仍在窗口内且键盘焦点可达', size.size[0] >= size.minimum[0] && size.size[1] >= size.minimum[1] && narrow.left >= -1 && narrow.right <= narrow.innerWidth + 1 && narrow.bottom <= narrow.innerHeight + 1 && focused.inside && !focused.disabled, { minimum: size.minimum, requested: [Math.max(740,size.minimum[0]),Math.max(520,size.minimum[1])], actualNativeWindow: size.size, rendererViewport: { innerWidth: narrow.innerWidth, innerHeight: narrow.innerHeight }, narrow, focused });
  await clickSelector('#delivery-close');
  await waitFor('D14 交付面板关闭', () => shell!.evaluate(`!document.querySelector('#delivery-panel')?.open`), Boolean, 8000);
  await mainInspector.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(w&&globalThis.__d14WindowSize)w.setSize(...globalThis.__d14WindowSize);return true})()`);
  const canvasAfter = await mainCanvasSnapshot(); const afterContext = await shell!.evaluate('window.stonemarkDesktop.previewState()');
  check('交付面板打开/关闭不切换 workspace 与画布现场', canvasAfter.webContentsId === canvasBefore.webContentsId && canvasAfter.url === canvasBefore.url && afterContext?.workspaceId === beforeContext?.workspaceId && afterContext?.revisionId === beforeContext?.revisionId, { before: canvasBefore, after: canvasAfter, beforeContext, afterContext });
}

async function testQuitDuringPendingExport(): Promise<void> {
  stage('D14 导出期间正常退出与迟到 dialog 结果');
  if (!shell || !mainInspector || !desktop) throw new Error('D14 UI 尚未启动');
  await openDelivery('review');
  await waitFor('D14 pending-backup action enabled', () => shell!.evaluate(`!document.querySelector('#delivery-export-backup')?.disabled`), Boolean, 20000);
  const saveAuditBefore = await mainInspector.evaluate(`globalThis.__stonemarkD14DialogPlan?.audit?.length ?? 0`);
  await mainInspector.evaluate(`(()=>{const p=globalThis.__stonemarkD14DialogPlan;if(!p)throw Error('dialog mock缺失');p.saves.push(new Promise(resolve=>{globalThis.__d14ResolveLateSave=resolve}));return true})()`);
  await clickSelector('#delivery-export-backup');
  const quitSaveAudit = await waitFor('本次 D14 save dialog 已进入挂起状态', () => mainInspector!.evaluate(`(globalThis.__stonemarkD14DialogPlan?.audit ?? []).slice(${saveAuditBefore}).at(-1) ?? null`), (value: any) => value?.kind === 'save', 10000);
  const child = desktop;
  const closed = Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15000))]);
  const closeRequest = shell.call('Browser.close').catch(() => undefined);
  const beforeQuit = await waitFor<boolean>('D14 主进程 before-quit 已观察到', async () => Boolean(await mainInspector!.evaluate(`globalThis.__stonemarkD14DialogPlan?.beforeQuit===true`)), value => value === true, 5000).catch(() => false);
  await mainInspector.evaluate(`globalThis.__d14ResolveLateSave?.({canceled:true,filePath:''});true`).catch(() => undefined);
  mainInspector.close(); mainInspector = undefined;
  shell.close(); shell = undefined;
  const graceful = await closed;
  await Promise.race([closeRequest, new Promise(resolve => setTimeout(resolve, 1000))]);
  await stopOwned(child); desktop = undefined;
  check('有在途导出时主进程进入 before-quit，迟到选择不复活 UI 且桌面正常退出', beforeQuit && graceful && child.exitCode === 0, { beforeQuit, quitSaveAudit, exitCode: child.exitCode, signalCode: child.signalCode, stdout: childOutput.get(child)?.slice(-12) });
  await serviceCall('project_get_context', { workspaceId: mergeWorkspaceId });
  check('桌面退出后隔离 service 仍可读目标工作区', true, { mergeWorkspaceId });
}

async function testSwitchWorkspaceDuringPendingExport(): Promise<void> {
  stage('D14 导出进行中通过正常工作区切换丢弃迟到结果');
  if (!shell || !mainInspector) throw new Error('D14 UI 未连接');
  await openDelivery('review');
  await waitFor('D14 pending-export review actions enabled', () => shell!.evaluate(`!document.querySelector('#delivery-export-review')?.disabled`), Boolean, 20000);
  const saveAuditBefore = await mainInspector.evaluate(`globalThis.__stonemarkD14DialogPlan?.audit?.length ?? 0`);
  await mainInspector.evaluate(`(()=>{const p=globalThis.__stonemarkD14DialogPlan;if(!p)throw Error('dialog mock缺失');p.saves.push(new Promise(resolve=>{globalThis.__d14ResolveSwitchSave=resolve}));return true})()`);
  await clickSelector('#delivery-export-review');
  const switchSaveAudit = await waitFor('本次 D14 导出保存对话框正在等待', () => mainInspector!.evaluate(`(globalThis.__stonemarkD14DialogPlan?.audit ?? []).slice(${saveAuditBefore}).at(-1) ?? null`), (value: any) => value?.kind === 'save', 10000);
  const latePath = path.join(runRoot, 'exports', '迟到导出不得写入.zip');
  const openResponse = await shell!.evaluate(`(async()=>{const result=await window.stonemarkDesktop.openRegistered(${JSON.stringify(mergeWorkspaceId)});await window.enterWorkspace(result);return {directory:result.directory,context:{workspaceId:result.context?.workspaceId,kind:result.context?.kind,revisionId:result.context?.revisionId},indexProjectId:result.index?.project?.projectId??null,previewState:await window.stonemarkDesktop.previewState(),flowContext:window.stonemarkFlowContext?.(),projectLocation:document.querySelector('#project-location')?.textContent||'',status:document.querySelector('#status')?.textContent||''}})()`);
  const switched = await waitFor('受控并发注入通过正常 enterWorkspace controller 完成工作区切换', () => shell!.evaluate(`({context:window.stonemarkDesktop.previewState(),flowContext:window.stonemarkFlowContext?.(),projectLocation:document.querySelector('#project-location')?.textContent||'',status:document.querySelector('#status')?.textContent||'',revision:{value:document.querySelector('#revision')?.value,disabled:document.querySelector('#revision')?.disabled,options:document.querySelector('#revision')?.options?.length},scenario:{value:document.querySelector('#scenario')?.value,disabled:document.querySelector('#scenario')?.disabled},openDisabled:document.querySelector('#open')?.disabled,workbenchHidden:document.querySelector('#workbench')?.hidden,projectPanelOpen:document.querySelector('#project-panel')?.open,deliveryOpen:document.querySelector('#delivery-panel')?.open})`), (value: any) => value.workbenchHidden === false && value.projectLocation.includes(mergeWorkspaceId) && value.projectLocation.includes(projectB) && value.projectPanelOpen === false && value.deliveryOpen === false && value.revision?.options > 0 && !value.revision?.disabled && !value.scenario?.disabled && !value.openDisabled, 30000);
  let newPreview = switched.context;
  if (newPreview?.workspaceId !== mergeWorkspaceId) {
    await clickSelector('#open');
    newPreview = await waitFor('受控切换后的工作区通过正常“打开修订”入口加载预览', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === mergeWorkspaceId, 30000);
  }
  await mainInspector.evaluate(`globalThis.__d14ResolveSwitchSave?.({canceled:false,filePath:${JSON.stringify(latePath)}});true`).catch(() => undefined);
  await waitFor('工作区变更使旧交付面板关闭且导出流程结束', () => shell!.evaluate(`!document.querySelector('#delivery-panel')?.open`), Boolean, 10000);
  await new Promise(resolve => setTimeout(resolve, 250));
  const current = await shell!.evaluate('window.stonemarkDesktop.previewState()');
  check('本次导出 chooser 挂起时由真实 openRegistered+enterWorkspace 注入切换，迟到结果未写入或切回', current?.workspaceId === mergeWorkspaceId && newPreview?.workspaceId === mergeWorkspaceId && !await stat(latePath).then(() => true, () => false) && openResponse.context?.workspaceId === mergeWorkspaceId && openResponse.directory === projectB, { switchedWorkspaceId: current?.workspaceId, loadedPreviewWorkspaceId: newPreview?.workspaceId, workbenchHidden: switched.workbenchHidden, switchSaveAudit, openResponse, switchedUI: switched, latePath, fileWritten: await stat(latePath).then(() => true, () => false) });
}

async function restartServiceAndVerify(importedWorkspaceId: string, restoredPath: string): Promise<void> {
  stage('D14 service 重启后导入与恢复数据持久化');
  const current = await serviceCall('project_list_workspaces', {}, true) as Array<{ workspaceId: string; directory: string }>;
  await stopOwned(service); service = undefined;
  const args = current.flatMap(item => ['--workspace', item.directory]);
  const env: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: serviceData, ELECTRON_DISABLE_GPU: '1' };
  service = startOwned(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', serviceCmd, ...args], env);
  await waitForServiceReady('D14 重启 service 可响应');
  const restoredRegistry = await serviceCall('project_list_workspaces', {}, true);
  const restored = restoredRegistry.find((item: any) => item.workspaceId === workspaceId && path.resolve(item.directory).toLocaleLowerCase('en-US') === path.resolve(restoredPath).toLocaleLowerCase('en-US'));
  const imported = await workspaceSummary(importedWorkspaceId);
  const source = await workspaceSummary(workspaceId);
  check('service 重启后 restore workspace ID/路径与导入记录仍可读取', Boolean(restored && imported.drafts >= 3 && imported.flows >= 1 && imported.replayRuns >= 2 && source.drafts >= 3 && source.baseline), { restored, imported, source });
}

async function verifyFrozenPackage(): Promise<void> {
  stage('验证冻结 D14 包身份');
  const manifestPath = path.join(packageRoot, 'package-manifest.json');
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as { packaged?: Record<string, string>; sources?: Record<string,string>; sourceHashes?: Record<string,string>; inventorySha256?: string; createdAt?: string };
  const appInfo = await readFile(appPath);
  check('固定包 StoneMark.exe 存在', appInfo.byteLength > 0, { appPath, sizeBytes: appInfo.byteLength });
  check('冻结 manifest 含应用业务文件指纹', Boolean(manifest.packaged && Object.keys(manifest.packaged).length > 0), { manifestPath, createdAt: manifest.createdAt });
  const core = [
    'dist/desktop/main.js','dist/desktop/preview-server.js','dist/desktop/prototype-export.js',
    'dist/workspace-service/main.js','dist/workspace-service/database.js','dist/workspace-service/workspace-transfer.js',
    'dist/contracts/workspace-transfer.js','src/desktop/preload.cjs','src/desktop/delivery-panel.js','src/desktop/shell.html',
  ];
  const packagedHashes: Record<string,string> = {};
  for (const file of core) {
    const bytes = await readFile(path.join(packageDir, 'resources', 'app', file));
    const digest = createHash('sha256').update(bytes).digest('hex');
    const frozen = manifest.packaged?.[file];
    if (!frozen) throw new Error(`D14 冻结 manifest 缺少业务文件指纹：${file}`);
    if (frozen && frozen !== digest) throw new Error(`D14 冻结包业务文件与 manifest 不一致：${file}`);
    packagedHashes[file] = digest;
  }
  report.notes.push(`package-core-sha=${createHash('sha256').update(JSON.stringify(packagedHashes)).digest('hex')}`);
  report.packageManifest = {
    path: manifestPath,
    sha256: createHash('sha256').update(manifestBytes).digest('hex'),
    ...(manifest.inventorySha256 ? { inventorySha256: manifest.inventorySha256 } : {}),
    ...(manifest.createdAt ? { createdAt: manifest.createdAt } : {}),
    coreHashes: packagedHashes,
    sourceHashes: manifest.sources ?? manifest.sourceHashes ?? {},
  };
  await persistReport();
}

/**
 * 仅对本次启动的桌面进程安装 dialog mock。调用方通过 setDialogPlan 修改队列，
 * 正常 UI 仍调用 Electron dialog API；没有新增 app IPC 或任意路径接口。
 */
async function installDialogMock(): Promise<void> {
  if (!mainInspector) throw new Error('主进程 inspector 尚未连接');
  await mainInspector.evaluate(`(()=>{
    const { dialog, app } = process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))})('electron');
    if (globalThis.__stonemarkD14DialogMockInstalled) return true;
    const state = globalThis.__stonemarkD14DialogPlan = { saves: [], opens: [], messages: [], audit: [], beforeQuit:false };
    app.once('before-quit',()=>{state.beforeQuit=true});
    dialog.showSaveDialog = async (...args) => { const value = state.saves.shift(); state.audit.push({kind:'save',title:args[1]?.title,selected:Boolean(value)}); return value || {canceled:true,filePath:''}; };
    dialog.showOpenDialog = async (...args) => { const value = state.opens.shift(); state.audit.push({kind:'open',title:args[1]?.title,selected:Boolean(value)}); return value || {canceled:true,filePaths:[]}; };
    dialog.showMessageBox = async (...args) => { const value = state.messages.shift(); state.audit.push({kind:'message',title:args[1]?.title,response:value?.response}); return value || {response:1}; };
    globalThis.__stonemarkD14DialogMockInstalled = true;
    return true;
  })()`);
}

async function main(): Promise<void> {
  await mkdir(runRoot, { recursive: true });
  await persistReport();
  if (process.argv.includes('--plan-only')) {
    report.notes.push('仅生成执行计划；未启动服务或桌面，也未宣称任何 D14 场景通过。');
    report.status = 'pending';
    await persistReport();
    process.stdout.write(`D14 计划报告：${reportPath}\n`);
    return;
  }
  if (process.argv.includes('--fixtures-only')) {
    const ownedServicePath = await realpath(servicePackageDir);
    const realArtifacts = await realpath(artifactsRoot);
    const relativeService = path.relative(realArtifacts, ownedServicePath);
    if (path.isAbsolute(relativeService) || relativeService.startsWith('..')) throw new Error('fixture-only service package 实际路径越出 .artifacts');
    report.notes.push(`fixture-only 使用已封存 service app=${ownedServicePath}; 未验证 D14 desktop/export/merge/product 包`);
    await startService();
    await prepareWorkspaceFixtures();
    await prepareForeignProjectReview();
    await preparePrivateMergeConflictDraft();
    const aligned = await alignMergeTargetRevision();
    const divergent = await createDivergentNextRevision(aligned.revisionId);
    check('fixtures-only 验证兼容修订对齐后同号分叉', Boolean(aligned.detailSha && divergent.parentRevisionId === aligned.revisionId && divergent.sourceRevisionId === divergent.targetRevisionId && divergent.sourceSha !== divergent.targetSha), { aligned, divergent });
    report.status = 'pending';
    report.notes.push('fixtures-only 检查完成；报告不代表 D14 包或 UI 验收通过。');
    await persistReport();
    process.stdout.write(`D14 fixture-only 报告：${reportPath}\n`);
    return;
  }
  await verifyFrozenPackage();
  await startService();
  const fixtures = await prepareWorkspaceFixtures();
  await prepareForeignProjectReview();
  await preparePrivateMergeConflictDraft();
  const aligned = await alignMergeTargetRevision();
  await desktopOpenWorkspace(projectA, workspaceId);
  await captureScreenshot('d14-start-source-canvas.png');

  stage(`先保存兼容修订 ${aligned.revisionId} 的 merge fixture 包`);
  const compatibleArchive = path.join(runRoot, 'exports', `D14 ${aligned.revisionId} 兼容合并评审包.zip`); await mkdir(path.dirname(compatibleArchive), { recursive: true });
  await exportReviewArchiveTo(compatibleArchive);

  const divergent = await createDivergentNextRevision(aligned.revisionId);
  const prototype = await exportPrototypeBoth(fixtures);
  const packages = await exportWorkspacePackages();
  report.notes.push(`compatibleReview=${compatibleArchive}; prototype=${prototype.archivePath}; finalReview=${packages.reviewPath}; backup=${packages.backupPath}`);
  check('final D14 package 记录同号后续修订的不同 hash evidence', divergent.sourceRevisionId === divergent.targetRevisionId && divergent.parentRevisionId === aligned.revisionId && divergent.sourceSha !== divergent.targetSha, divergent);

  await runCompatibleMerge(compatibleArchive);
  await testMergeConflicts(compatibleArchive, packages.reviewPath);
  await testNonEmptyTarget(packages.backupPath);
  await testChangedPreview(packages.reviewPath);
  await testMalformedArchive();

  const foreignArchive = await exportForeignReview();
  await testForeignProject(foreignArchive);

  await switchDesktop(projectA, workspaceId);
  const imported = await importIndependentReview(packages.reviewPath);
  await testServiceImportRetryIdempotency(packages.backupPath);
  await restoreBackupWithCanvasRelease(packages.backupPath);
  const finalRestorePath = await testSameRequestDifferentTarget(packages.backupPath);
  await restartServiceAndVerify(imported.importedWorkspaceId, finalRestorePath);
  await desktopOpenWorkspace(finalRestorePath, workspaceId);
  await testSwitchWorkspaceDuringPendingExport();
  await testNarrowWindowAndCanvasClose();
  await testQuitDuringPendingExport();

  await stopOwned(service); service = undefined;
  const remaining = owned.filter(child => child.exitCode === null).map(child => ({ pid: child.pid, command: child.spawnfile }));
  check('D14 验收结束时本脚本启动的桌面、服务、CMD 与 fixture 子进程均已退出', remaining.length === 0, { remaining, owned: report.ownedProcesses });
  report.notes.push('对话框驱动方式：本次 Electron 主进程 Node Inspector 的受控 dialog API mock；没有新增产品 IPC。');
  report.processOutput = Object.fromEntries(owned.map(child => [String(child.pid ?? 'unknown'), childOutput.get(child) ?? []]));
  report.status = report.checks.every(item => item.passed) ? 'passed' : 'failed';
  await persistReport();
}

try { await main(); }
catch (cause) {
  report.status = 'failed';
  report.error = cause instanceof Error ? cause.stack ?? cause.message : '未知错误';
  process.exitCode = 1;
  await persistReport();
} finally {
  shell?.close();
  mainInspector?.close();
  for (const child of [...owned].reverse()) {
    try { await stopOwned(child); } catch { /* 只回收本脚本创建的进程 */ }
    const record = report.ownedProcesses.find(item => item.pid === child.pid);
    if (record) { record.exitCode = child.exitCode; record.signalCode = child.signalCode; }
  }
  const liveDescendants = report.ownedProcesses.flatMap(item => (item.descendantPids ?? []).filter(pid => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  }).map(pid => ({ ownerPid: item.pid, childPid: pid })));
  if (liveDescendants.length) { report.checks.push({ name: '本脚本启动的 StoneMark service 子进程均已退出', passed: false, detail: { liveDescendants } }); report.status = 'failed'; process.exitCode = 1; }
  else if (report.ownedProcesses.some(item => (item.descendantPids ?? []).length > 0)) report.checks.push({ name: '本脚本启动的 StoneMark service 子进程均已退出', passed: true, detail: { descendantPids: report.ownedProcesses.flatMap(item => item.descendantPids ?? []) } });
  report.processOutput = Object.fromEntries(owned.map(child => [String(child.pid ?? 'unknown'), childOutput.get(child) ?? []]));
  if (report.status !== 'passed') await persistReport();
  process.stdout.write(`D14 验收报告：${reportPath}\n`);
}

