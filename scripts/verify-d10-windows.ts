import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { cp, lstat, mkdir, realpath, stat, writeFile, copyFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { readManagementKey } from '../src/workspace-service/management-key.js';
import { recordedFlowPayloadSchema, type RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRunPayload } from '../src/contracts/replay-runs.js';

if (process.platform !== 'win32') throw new Error('D10 Windows 联合验收仅支持 Windows');

const root = process.cwd();
const artifacts = path.join(root, '.artifacts');
const d10Root = path.join(artifacts, 'd10');
const runId = `${Date.now()}-${process.pid}-${randomBytes(5).toString('hex')}`;
const runRoot = path.join(d10Root, `run-${runId}`);
const runRelative = path.relative(d10Root, runRoot);
if (path.isAbsolute(runRelative) || runRelative.startsWith('..')) throw new Error('D10 验收目录越出 .artifacts/d10');
const packageRoot = path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(d10Root, 'verified'));
const packageRelative = path.relative(d10Root, packageRoot);
if (path.isAbsolute(packageRelative) || packageRelative.startsWith('..')) throw new Error('STONEMARK_PACKAGE_ROOT 必须位于 .artifacts/d10');
const packageDir = path.join(packageRoot, 'StoneMark-win32-x64');
const app = path.join(packageDir, 'StoneMark.exe');
const serviceCmd = path.join(packageDir, 'StoneMark-Service.cmd');
const fixture = path.join(runRoot, 'workspace');
const profile = path.join(runRoot, 'profile');
const data = path.join(runRoot, 'service-data');
const pipe = `\\\\.\\pipe\\stonemark-d10-${runId}`;
let cdpPort = 0;
let controlKey = '';
let service: ChildProcess | undefined;
let desktop: ChildProcess | undefined;
let shell: Cdp | undefined;
let mainPreview: Cdp | undefined;
let lastReplayCanvas: Cdp | undefined;
let artifactReady = false;
let workspaceId = '';
let flowId = '';

type Target = { type: string; url: string; webSocketDebuggerUrl: string };
type FlowInput = RecordedFlowPayload;
type ReplayState = ReplayRunPayload & { version?: number; createdAt?: string; updatedAt?: string };
type Check = { name: string; passed: boolean; detail?: unknown };
const report: {
  runId: string;
  status: 'failed' | 'passed';
  platform: string;
  arch: string;
  workspaceId?: string;
  flowId?: string;
  runs: Array<{ runId: string; flowId: string; revisionId: string; status: string; results: number }>;
  checks: Check[];
  screenshots: string[];
  commands: string[];
  diagnostics?: unknown;
  error?: string;
  stage?: string;
  process?: { desktop?: { exitCode: number | null; signalCode: NodeJS.Signals | null; output: string[] }; service?: { exitCode: number | null; signalCode: NodeJS.Signals | null; output: string[] } };
  targetsAtFailure?: unknown;
  packageManifest?: string;
} = {
  runId,
  status: 'failed',
  platform: process.platform,
  arch: process.arch,
  runs: [],
  checks: [],
  screenshots: [],
  commands: [],
};

let stage = '初始化';
const processOutput = new Map<ChildProcess, string[]>();
function safeLine(value: string): string {
  return value.replace(/(ticket|controlKey|cookie|authorization|token|secret)(["'=:\s]+)[^\s,;"']+/gi, '$1$2[已脱敏]').slice(0, 1000);
}
function setStage(value: string): void { stage = value; report.stage = value; }
async function persistReport(): Promise<void> {
  if (!artifactReady) return;
  await writeFile(path.join(runRoot, 'verification.json'), JSON.stringify(report, null, 2), 'utf8');
}
async function writePackageManifest(): Promise<void> {
  const packaged = [
    'dist/desktop/main.js', 'dist/desktop/replay-runtime.js', 'dist/desktop/replay-desktop.js',
    'dist/workspace-service/database.js', 'dist/workspace-service/main.js', 'dist/workspace-service/client.js',
    'dist/contracts/replay-runs.js', 'src/desktop/preload.cjs', 'src/desktop/preview-input.cjs',
    'src/desktop/renderer.js', 'src/desktop/flow-panel.js', 'src/desktop/replay-panel.js', 'src/desktop/shell.html',
  ];
  const source = [
    'src/desktop/main.ts', 'src/desktop/replay-runtime.ts', 'src/desktop/replay-desktop.ts',
    'src/workspace-service/database.ts', 'src/workspace-service/main.ts', 'src/workspace-service/client.ts',
    'src/contracts/replay-runs.ts', 'src/desktop/preload.cjs', 'src/desktop/preview-input.cjs',
    'src/desktop/renderer.js', 'src/desktop/flow-panel.js', 'src/desktop/replay-panel.js', 'src/desktop/shell.html',
  ];
  const digest = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
  const manifest = {
    createdAt: new Date().toISOString(), packageRoot,
    packaged: Object.fromEntries(await Promise.all(packaged.map(async file => [file, await digest(path.join(packageDir, 'resources', 'app', file))]))),
    source: Object.fromEntries(await Promise.all(source.map(async file => [file, await digest(path.join(root, file))]))),
  };
  const output = path.join(packageRoot, 'package-manifest.json');
  await writeFile(output, JSON.stringify(manifest, null, 2), 'utf8');
  report.packageManifest = output;
}

function check(name: string, passed: boolean, detail?: unknown): void {
  report.checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
  if (!passed) throw new Error(`D10 验收未通过：${name}`);
}
function observe(name: string, passed: boolean, detail?: unknown): void {
  report.checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
}

function spawnLogged(command: string, args: string[], env: NodeJS.ProcessEnv, visible = false, verbatim = false): ChildProcess {
  const child = spawn(command, args, {
    cwd: runRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: !visible,
    windowsVerbatimArguments: verbatim,
  });
  const output: string[] = [];
  processOutput.set(child, output);
  const collect = (chunk: Buffer) => { for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) { output.push(safeLine(line)); if (output.length > 80) output.shift(); } };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  return child;
}

async function stopOwned(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null) return;
  await new Promise<void>(resolve => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(resolve, 5000);
    killer.once('close', () => { clearTimeout(timer); resolve(); });
    killer.once('error', () => { clearTimeout(timer); resolve(); });
  });
  await Promise.race([once(child, 'close'), new Promise(resolve => setTimeout(resolve, 5000))]);
}

async function closeDesktopNormally(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null) throw new Error('D10 工作台进程在正常关闭前已退出');
  const closedPromise = Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15000))]);
  if (shell) await shell.call('Browser.close').catch(() => undefined);
  else await new Promise<void>((resolve, reject) => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T'], { stdio: 'ignore', windowsHide: true });
    killer.once('close', code => code === 0 ? resolve() : reject(new Error(`向本轮工作台发送正常关闭请求失败，退出码 ${String(code)}`)));
    killer.once('error', reject);
  });
  const closed = await closedPromise;
  check('工作台通过正常关闭请求退出', closed, { exitCode: child.exitCode, signalCode: child.signalCode });
}

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法选择本地 CDP 端口');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitFor<T>(label: string, read: () => Promise<T>, accept: (value: T) => boolean, timeout = 30000): Promise<T> {
  const until = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const value = await read();
      if (accept(value)) return value;
      last = value;
    } catch (cause) {
      last = cause instanceof Error ? cause.message : '读取失败';
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`等待超时：${label}；最近状态=${JSON.stringify(last)}`);
}

class Cdp {
  private readonly socket: WebSocket;
  private sequence = 0;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (cause: Error) => void }>();

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', event => {
      let message: Record<string, unknown>;
      try { message = JSON.parse(String(event.data)) as Record<string, unknown>; } catch { return; }
      if (typeof message.id !== 'number') return;
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      const error = message.error as { message?: string } | undefined;
      if (error) waiting.reject(new Error(error.message ?? 'CDP 请求失败'));
      else waiting.resolve(message.result as Record<string, unknown> ?? {});
    });
    socket.addEventListener('close', () => {
      for (const waiting of this.pending.values()) waiting.reject(new Error('CDP 连接关闭'));
      this.pending.clear();
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    return new Cdp(socket);
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 请求超时：${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: cause => { clearTimeout(timer); reject(cause); },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression: string): Promise<unknown> {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    const remote = result.result as { value?: unknown } | undefined;
    if (result.exceptionDetails) {
      const details = result.exceptionDetails as { exception?: { description?: string }; text?: string };
      throw new Error(`页面脚本异常：${String(details.exception?.description ?? details.text ?? '未知异常').slice(0, 1200)}`);
    }
    return remote?.value;
  }

  close(): void { this.socket.close(); }
}

async function targets(): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  if (!response.ok) throw new Error('无法读取 D10 CDP 页面列表');
  return await response.json() as Target[];
}

async function waitTarget(label: string, predicate: (target: Target) => boolean, timeout = 30000): Promise<Target> {
  const list = await waitFor(label, targets, items => items.some(predicate), timeout);
  return list.find(predicate)!;
}

async function attach(target: Target): Promise<Cdp> {
  const client = await Cdp.connect(target.webSocketDebuggerUrl);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  return client;
}

async function serviceCall(method: string, fields: Record<string, unknown> = {}, managed = false): Promise<unknown> {
  return await requestWorkspaceTransport(pipe, { method, ...fields, ...(managed ? { controlKey } : {}) });
}

async function screenshot(client: Cdp, name: string): Promise<void> {
  const result = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(runRoot, name);
  await writeFile(file, Buffer.from(String(result.data), 'base64'));
  report.screenshots.push(file);
  check(`已保存截图 ${name}`, (await stat(file)).size > 1000);
}

function makeFlow(id: string, revisionId: string, steps: RecordedFlowPayload['steps'], viewport = { width: 1280, height: 720, scale: 1 }): FlowInput {
  return recordedFlowPayloadSchema.parse({
    flowId: id,
    workspaceId,
    name: id,
    revisionId,
    entryPageId: 'orders.list',
    scenarioId: 'review-failure',
    viewport,
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 120000,
    steps,
  });
}

function mainCanvasExpression(): string {
  return `(()=>({url:location.pathname+location.search+location.hash,revision:document.body.dataset.revision,
    dialog:document.querySelector('#review-dialog')?.open??false,
    reason:document.querySelector('#reason')?.value??null,scroll:{x:scrollX,y:scrollY}}))()`;
}

async function captureRunCanvas(targetsBefore: Set<string>, expectedRevision: string): Promise<{ client: Cdp; state: { url: string; width: number; height: number; bodyRevision: string } }> {
  const target = await waitTarget('回放独立页面', item => {
    if (item.type !== 'page' || targetsBefore.has(item.webSocketDebuggerUrl)) return false;
    try { return new URL(item.url).pathname.includes('/modules/orders/'); } catch { return false; }
  }, 20000);
  const client = await attach(target);
  const state = await waitFor('回放页面完成初始化且具备实际视口', () => client.evaluate(`({url:location.pathname,width:innerWidth,height:innerHeight,bodyRevision:document.body.dataset.revision||'',ready:document.readyState})`) as Promise<{ url: string; width: number; height: number; bodyRevision: string; ready: string }>, value => Boolean(value?.url && value.width > 0 && value.bodyRevision && value.ready === 'complete'), 15000);
  check('回放在独立页面运行且修订身份正确', state.bodyRevision === expectedRevision, state);
  return { client, state };
}

async function startReplay(input: { flowId: string; revisionId: string; mode: 'all' | 'step'; variables?: Record<string, string> }): Promise<ReplayState> {
  if (!shell) throw new Error('D10 shell 未连接');
  const before = new Set((await targets()).map(target => target.webSocketDebuggerUrl));
  const start = await shell.evaluate(`window.stonemarkDesktop.startReplay(${JSON.stringify(input)})`) as ReplayState | null;
  if (!start?.runId) throw new Error('D10 类型化 startReplay 没有返回运行身份');
  report.runs.push({ runId: start.runId, flowId: input.flowId, revisionId: input.revisionId, status: start.status, results: start.results.length });
  const expectedRevision = input.revisionId === 'R1' ? 'R17' : 'R18';
  const canvas = await captureRunCanvas(before, expectedRevision);
  const viewport = canvas.state;
  const flow = await shell.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(input.flowId)})`) as { viewport: { width: number; height: number } };
  observe('独立回放 CSS 视口与冻结流程视口一致', viewport.width === flow.viewport.width && viewport.height === flow.viewport.height, { actual: { width: viewport.width, height: viewport.height }, expected: flow.viewport });
  await screenshot(canvas.client, `replay-${input.flowId}-${input.revisionId}.png`);
  canvas.client.close();
  return start;
}

async function startReplayThroughUi(input: { flowId: string; revisionId: string; variables: Record<string, string> }): Promise<ReplayState> {
  if (!shell) throw new Error('D10 shell 未连接');
  setStage('从顶部回放入口选择已保存流程'); await persistReport();
  const open = await shell.evaluate(`(()=>{const b=document.querySelector('#replay');if(!b||b.disabled)return false;b.click();return true})()`);
  check('工作区顶部回放入口存在并已打开流程选择', open === true);
  await waitFor('流程选择面板已打开', () => shell!.evaluate(`Boolean(document.querySelector('#flow-panel')?.open)`), Boolean);
  await waitFor('顶部入口已读取已保存流程列表', () => shell!.evaluate(`Array.from(document.querySelectorAll('#flow-items .flow-row')).some(row=>row.textContent.includes(${JSON.stringify(input.flowId)}))`), Boolean);
  const selected = await shell.evaluate(`(()=>{const row=[...document.querySelectorAll('#flow-items .flow-row')].find(item=>item.textContent.includes(${JSON.stringify(input.flowId)}));if(!row)return false;row.click();return true})()`);
  check('顶部入口可选中已保存流程', selected === true);
  await waitFor('已加载目标流程编辑器', () => shell!.evaluate(`document.querySelector('#flow-name')?.value===${JSON.stringify(input.flowId)}`), Boolean);
  await shell.evaluate(`document.querySelector('#flow-replay-open')?.click()`);
  await waitFor('流程回放面板可见', () => shell!.evaluate(`!document.querySelector('#replay-panel')?.hidden`), Boolean);
  await waitFor('回放目标修订选项已加载', () => shell!.evaluate(`Array.from(document.querySelector('#replay-revision')?.options||[]).some(o=>o.value===${JSON.stringify(input.revisionId)})`), Boolean);
  await shell.evaluate(`(()=>{const select=document.querySelector('#replay-revision');select.value=${JSON.stringify(input.revisionId)};select.dispatchEvent(new Event('change',{bubbles:true}));for(const input of document.querySelectorAll('#replay-vars input')){const label=document.querySelector('label[for="'+input.id+'"]')?.textContent;input.value=${JSON.stringify(input.variables['reason'] ?? '')};input.dispatchEvent(new Event('input',{bubbles:true}));}return true})()`);
  const before = new Set((await targets()).map(target => target.webSocketDebuggerUrl));
  await shell.evaluate(`document.querySelector('#replay-start-all')?.click()`);
  setStage('真实UI已请求R2完整回放'); await persistReport();
  const runs = await waitFor('服务持久化UI回放记录', async () => await serviceCall('replay_run_list', { workspaceId, offset: 0 }, true) as Promise<{ items: ReplayState[] }>, page => page.items.some(item => item.flow.flowId === input.flowId && item.revisionId === input.revisionId), 15000);
  const run = runs.items.find(item => item.flow.flowId === input.flowId && item.revisionId === input.revisionId)!;
  report.runs.push({ runId: run.runId, flowId: input.flowId, revisionId: input.revisionId, status: run.status, results: run.results.length });
  report.diagnostics = { uiMessage: await shell.evaluate(`document.querySelector('#replay-live')?.textContent||''`), targetsBefore: [...before], runStatus: run.status };
  const runCanvas = await captureRunCanvas(before, input.revisionId === 'R1' ? 'R17' : 'R18');
  (lastReplayCanvas as Cdp | undefined)?.close();
  lastReplayCanvas = runCanvas.client;
  return run;
}

async function waitRun(runId: string, timeout = 45000): Promise<ReplayState> {
  if (!shell) throw new Error('D10 shell 未连接');
  return await waitFor(`回放 ${runId} 结束`, async () => await shell!.evaluate('window.stonemarkDesktop.replayState()') as Promise<ReplayState | null>, value => value?.runId === runId && ['passed', 'failed', 'stopped'].includes(value.status), timeout) as ReplayState;
}

async function waitServiceRun(runId: string, timeout = 45000): Promise<ReplayState> {
  return await waitFor(`服务端回放 ${runId} 结束`, async () => await serviceCall('replay_run_get', { workspaceId, runId }, true) as Promise<ReplayState>, value => ['passed', 'failed', 'stopped'].includes(value.status), timeout);
}

async function saveFlow(flow: FlowInput): Promise<void> {
  const saved = await serviceCall('recorded_flow_save', { workspaceId, flow, expectedVersion: null }, true) as { version: number; status: string };
  check(`流程 ${flow.flowId} 已保存供回放`, saved.version === 1 && saved.status === 'saved');
}

function commonSteps(): RecordedFlowPayload['steps'] {
  return [
    { stepId: 'navigate-detail', kind: 'navigate', pageId: 'orders.detail', value: '?orderId=ORD-24018#review', offsetMs: 100 },
    { stepId: 'open-review', kind: 'click', pageId: 'orders.detail', target: 'orders.detail.open-review', offsetMs: 200 },
    { stepId: 'fill-reason', kind: 'fill', pageId: 'orders.detail', target: 'review.reason', value: '{{reason}}', offsetMs: 300 },
    { stepId: 'submit-review', kind: 'click', pageId: 'orders.detail', target: 'review.submit', offsetMs: 400 },
    { stepId: 'dialog-remains-open', kind: 'check', pageId: 'orders.detail', target: 'review.dialog', locator: { kind: 'element', stonemarkId: 'review.dialog' }, expected: { visible: true }, offsetMs: 500 },
  ];
}

async function openWorkspaceFromHome(): Promise<void> {
  if (!shell) throw new Error('D10 shell 未连接');
  const current = await shell.evaluate('window.stonemarkDesktop.previewState()') as { workspaceId?: string } | null;
  if (current?.workspaceId === workspaceId) return;
  await shell.call('Page.bringToFront');
  await shell.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'o', code: 'KeyO', modifiers: 2, windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 79 });
  await shell.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', modifiers: 2, windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 79 });
  await waitFor('项目面板已打开', () => shell!.evaluate(`document.querySelector('#project-panel')?.open&&Boolean(document.querySelector('[data-action="open"]'))`), Boolean);
  const open = await shell.evaluate(`(()=>{const b=document.querySelector('[data-action="open"]');if(!b)return false;b.click();return true})()`);
  check('从真实项目面板打开隔离工作区', open === true);
  await waitFor('D10 隔离项目工作区已展示', () => shell!.evaluate(`!document.querySelector('#workbench')?.hidden&&document.querySelector('#project-location')?.textContent.includes(${JSON.stringify(fixture)})`), Boolean, 60000);
  await waitFor('隔离workspace已绑定到实际画布', () => shell!.evaluate('window.stonemarkDesktop.previewState()') as Promise<{ workspaceId?: string }>, state => Boolean(state?.workspaceId && (!workspaceId || state.workspaceId === workspaceId)), 30000);
}

async function installR18Revision(): Promise<void> {
  const source = path.join(root, 'samples', 'orders-r18');
  await cp(source, fixture, { recursive: true, filter: sourcePath => path.basename(sourcePath).toLowerCase() !== 'stonemark.project.json' });
  await copyFile(path.join(source, 'stonemark.project.json'), path.join(fixture, 'stonemark.project.json'));
  await serviceCall('revision_refresh', { workspaceId });
  const history = await waitFor('R18 文件发布为 R2', async () => await serviceCall('revision_list', { workspaceId, offset: 0 }) as { revisions: { revisionId: string }[] }, page => page.revisions.some(revision => revision.revisionId === 'R2'), 60000);
  check('样例项目 R18 发布为 R2', history.revisions.some(revision => revision.revisionId === 'R2'));
}

async function reconnectPinnedMainCanvas(): Promise<void> {
  if (!shell) throw new Error('工作台 shell 已关闭');
  const nativeState = await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()') as { url?: string };
  if (!nativeState.url) throw new Error('R2发布后无法读取主画布原生URL');
  const expected = new URL(nativeState.url);
  const target = await waitTarget('R1固定画布的精确origin CDP target', item => {
    try { const url = new URL(item.url); return item.type === 'page' && url.origin === expected.origin && url.pathname.endsWith('/modules/orders/detail.html'); } catch { return false; }
  }, 15000);
  if (mainPreview) mainPreview.close();
  mainPreview = await attach(target);
  await waitFor('R1固定画布DOM恢复', () => mainPreview!.evaluate(`({revision:document.body.dataset.revision,dialog:document.querySelector('#review-dialog')?.open,reason:document.querySelector('#reason')?.value})`) as Promise<{ revision?: string; dialog?: boolean; reason?: string }>, state => state.revision === 'R17');
}

async function main(): Promise<void> {
  setStage('初始化验收夹具'); await writePackageManifest(); await persistReport();
  check('Windows x64 环境', process.platform === 'win32' && process.arch === 'x64', { platform: process.platform, arch: process.arch });
  const artifactsStat = await lstat(artifacts).catch(() => null);
  if (artifactsStat && (!artifactsStat.isDirectory() || artifactsStat.isSymbolicLink())) throw new Error('.artifacts 必须是普通目录');
  if (!artifactsStat) await mkdir(artifacts);
  const d10Stat = await lstat(d10Root).catch(() => null);
  if (d10Stat && (!d10Stat.isDirectory() || d10Stat.isSymbolicLink())) throw new Error('.artifacts/d10 必须是普通目录');
  if (!d10Stat) await mkdir(d10Root);
  const realRoot = await realpath(d10Root);
  const realRelative = path.relative(artifacts, realRoot);
  if (path.isAbsolute(realRelative) || realRelative.startsWith('..')) throw new Error('D10 产物目录真实路径越界');
  await mkdir(runRoot);
  artifactReady = true;
  for (const directory of [profile, data]) await mkdir(directory);
  await cp(path.join(root, 'samples', 'orders-r17'), fixture, { recursive: true, errorOnExist: true });
  const fixtureStat = await lstat(fixture);
  if (!fixtureStat.isDirectory() || fixtureStat.isSymbolicLink()) throw new Error('D10 fixture 必须是普通目录');

  process.env.STONEMARK_DATA_DIR = data;
  const env = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: data, ELECTRON_DISABLE_GPU: '1' };
  service = spawnLogged(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `call "${serviceCmd}" --workspace "${fixture}"`], env, false, true);
  setStage('启动隔离服务'); await persistReport();
  report.commands.push('启动隔离 StoneMark 服务');
  await waitFor('隔离服务可读取项目上下文', () => serviceCall('project_get_context').then(() => true).catch(() => false), Boolean, 45000);
  controlKey = await readManagementKey(pipe);

  cdpPort = await freePort();
  desktop = spawnLogged(app, [
    `--remote-debugging-address=127.0.0.1`,
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    '--d03-check',
    `--d03-test-directory=${fixture}`,
  ], env, true, false);
  setStage('启动真实桌面并连接shell'); await persistReport();
  report.commands.push('启动真实 StoneMark.exe --d03-check');
  const shellTarget = await waitTarget('StoneMark shell 页面', item => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html'), 60000);
  shell = await attach(shellTarget);
  await shell.call('Page.bringToFront');
  await waitFor('D10 shell ready', () => shell!.evaluate(`document.readyState==='complete'&&Boolean(window.stonemarkDesktop?.startReplay)`), Boolean);
  await openWorkspaceFromHome();
  const canvas = await waitFor('D10 工作区 R1 画布', () => shell!.evaluate('window.stonemarkDesktop.previewState()') as Promise<{ workspaceId?: string; revisionId?: string; pageId?: string; scenarioId?: string }>, state => Boolean(state?.workspaceId && state.revisionId && state.pageId));
  workspaceId = String(canvas.workspaceId);
  report.workspaceId = workspaceId;
  check('真实工作区和 R1 订单列表场景已打开', canvas.revisionId === 'R1' && canvas.pageId === 'orders.list' && canvas.scenarioId === 'review-failure', canvas);
  const context = await serviceCall('project_get_context', { workspaceId }) as { workspaceId: string; kind: string };
  check('服务授权 workspace 与实际画布一致', context.workspaceId === workspaceId && context.kind === 'workspace');

  const mainTarget = await waitTarget('主画布订单列表页', item => item.type === 'page' && new URL(item.url).pathname.endsWith('/modules/orders/list.html'), 30000);
  mainPreview = await attach(mainTarget);
  setStage('准备固定R1主画布'); await persistReport();
  await shell.evaluate(`(()=>{const select=document.querySelector('#revision');if(!select)return false;select.value='R1';select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await waitFor('主画布固定到R1', () => shell!.evaluate('window.stonemarkDesktop.previewState()') as Promise<{ revisionId?: string }>, state => state?.revisionId === 'R1');
  const nativeState = await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()') as { url?: string; webContentsId?: number };
  if (!nativeState.url) throw new Error('无法确认主画布原生 URL，拒绝按路径绑定 CDP target');
  const mainOrigin = new URL(nativeState.url).origin;
  const checkedMainTarget = await waitTarget('与原生画布同 origin 的主页面', item => {
    try { return item.type === 'page' && new URL(item.url).origin === mainOrigin && new URL(item.url).pathname.endsWith('/modules/orders/list.html'); } catch { return false; }
  });
  if (checkedMainTarget.webSocketDebuggerUrl !== mainTarget.webSocketDebuggerUrl) {
    mainPreview.close(); mainPreview = await attach(checkedMainTarget);
  }
  await mainPreview.call('Page.navigate', { url: new URL('/modules/orders/detail.html?orderId=ORD-24018#review', checkedMainTarget.url).href });
  await waitFor('主画布显示订单详情R1且样例脚本初始化完毕', () => mainPreview!.evaluate(`location.pathname.endsWith('/modules/orders/detail.html')&&document.body.dataset.revision==='R17'&&document.readyState==='complete'&&document.documentElement.dataset.stonemarkReady==='true'&&Boolean(document.querySelector('button[data-stonemark-open-review]'))`), Boolean);
  const preparedCanvas = await mainPreview.evaluate(`(()=>{document.body.style.minHeight='140vh';const button=document.querySelector('button[data-stonemark-open-review]');button?.click();const input=document.querySelector('#reason');if(input){input.value='D10 主画布保留示例输入';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));}scrollTo(0,Math.min(80,document.documentElement.scrollHeight-innerHeight));return {ready:document.readyState,button:Boolean(button),dialog:document.querySelector('#review-dialog')?.open,value:input?.value,scrollY,revision:document.body.dataset.revision}})()`);
  check('D10 DOM夹具已打开主画布审核弹窗并设置输入滚动', Boolean((preparedCanvas as {dialog?:boolean;value?:string;scrollY?:number}).dialog && (preparedCanvas as {value?:string}).value === 'D10 主画布保留示例输入' && ((preparedCanvas as {scrollY?:number}).scrollY ?? 0) > 0), preparedCanvas);
  const canvasBefore = await mainPreview.evaluate(mainCanvasExpression()) as { url: string; revision: string; dialog: boolean; reason: string | null; scroll: { x: number; y: number } };
  check('主画布准备弹窗、示例输入和非零滚动位置', canvasBefore.dialog && canvasBefore.reason === 'D10 主画布保留示例输入' && canvasBefore.scroll.y > 0, canvasBefore);
  await screenshot(mainPreview, 'main-canvas-before.png');
  const flow = makeFlow('flow-d10-orders-review', 'R1', commonSteps());
  flowId = flow.flowId;
  report.flowId = flowId;
  await saveFlow(flow);
  setStage('更新fixture到R2并核对R1固定'); await persistReport();
  await installR18Revision();
  const pinned = await shell!.evaluate('window.stonemarkDesktop.previewState()') as { revisionId?: string };
  check('发布R2后主画布仍固定R1', pinned.revisionId === 'R1', pinned);
  await reconnectPinnedMainCanvas();

  setStage('启动R2回放'); await persistReport();
  const r2Start = await startReplayThroughUi({ flowId, revisionId: 'R2', variables: { reason: 'D10 可复用审核说明' } });
  const r2 = await waitServiceRun(r2Start.runId);
  report.runs[report.runs.length - 1] = { runId: r2.runId, flowId, revisionId: 'R2', status: r2.status, results: r2.results.length };
  const fillResult = r2.results.find(result => result.stepId === 'fill-reason');
  const actualInput = await lastReplayCanvas?.evaluate(`document.querySelector('#reason')?.value||null`);
  check('真实回放页面保留本次变量填写值', actualInput === 'D10 可复用审核说明', { actualInput, fillResult: fillResult?.actual });
  check('UI展示本次回放结果', await shell!.evaluate(`document.querySelector('#replay-results')?.textContent.includes('已通过')||false`) === true, await shell!.evaluate(`document.querySelector('#replay-results')?.textContent`));
  if (lastReplayCanvas) {
    const viewport = await lastReplayCanvas.evaluate('({width:innerWidth,height:innerHeight})') as { width: number; height: number };
    observe('小视口独立窗口尺寸精确匹配流程viewport', viewport.width === flow.viewport.width && viewport.height === flow.viewport.height, { actual: viewport, expected: flow.viewport });
  }
  check('同一 R1 冻结流程在 R2 通过', r2.status === 'passed' && r2.results.length === flow.steps.length, { status: r2.status, results: r2.results.map(result => result.status) });

  const r1Start = await startReplayThroughUi({ flowId, revisionId: 'R1', variables: { reason: 'D10 可复用审核说明' } });
  const r1 = await waitServiceRun(r1Start.runId);
  (lastReplayCanvas as Cdp | undefined)?.close(); lastReplayCanvas = undefined;
  report.runs[report.runs.length - 1] = { runId: r1.runId, flowId, revisionId: 'R1', status: r1.status, results: r1.results.length };
  check('R1失败在回放界面展示错误提示', await shell!.evaluate(`document.querySelector('#replay-live')?.textContent.includes('失败')||document.querySelector('#replay-results')?.textContent.includes('失败')||false`) === true, await shell!.evaluate(`({live:document.querySelector('#replay-live')?.textContent,results:document.querySelector('#replay-results')?.textContent})`));
  const r1Failure = r1.results.at(-1);
  check('R1 预期关闭审核弹窗并留下失败步骤和截图', r1.status === 'failed' && r1Failure?.status === 'failed' && Boolean(r1Failure.evidenceId), { status: r1.status, result: r1Failure });
  const evidence = await serviceCall('evidence_get_object', { workspaceId, evidenceId: r1Failure!.evidenceId }) as { base64: string };
  check('R1 失败截图证据已落盘', Buffer.from(evidence.base64, 'base64').byteLength > 1000);

  const missingFlow = makeFlow('flow-d10-missing-target', 'R1', [
    { stepId: 'missing-target', kind: 'click', pageId: 'orders.list', target: 'orders.list.target.missing', offsetMs: 0 },
  ]);
  await saveFlow(missingFlow);
  const missingStart = await startReplay({ flowId: missingFlow.flowId, revisionId: 'R2', mode: 'all' });
  const missing = await waitRun(missingStart.runId);
  report.runs[report.runs.length - 1] = { runId: missing.runId, flowId: missingFlow.flowId, revisionId: 'R2', status: missing.status, results: missing.results.length };
  check('缺失定位按步骤失败并保留结果', missing.status === 'failed' && missing.results[0]?.status === 'failed' && missing.results[0].message.includes('目标不存在'), { status: missing.status, message: missing.results[0]?.message });

  const ambiguousFlow = makeFlow('flow-d10-ambiguous-target', 'R1', [
    { stepId: 'open-detail', kind: 'navigate', pageId: 'orders.detail', value: '?orderId=ORD-24018#review', offsetMs: 0 },
    { stepId: 'ambiguous-button', kind: 'click', pageId: 'orders.detail', locator: { kind: 'element', role: 'button' }, offsetMs: 100 },
  ]);
  await saveFlow(ambiguousFlow);
  const ambiguousStart = await startReplay({ flowId: ambiguousFlow.flowId, revisionId: 'R2', mode: 'all' });
  const ambiguous = await waitRun(ambiguousStart.runId);
  report.runs[report.runs.length - 1] = { runId: ambiguous.runId, flowId: ambiguousFlow.flowId, revisionId: 'R2', status: ambiguous.status, results: ambiguous.results.length };
  check('歧义定位停止在对应步骤并保留失败结果', ambiguous.status === 'failed' && Boolean(ambiguous.results.at(-1)?.message.includes('目标不唯一')), { status: ambiguous.status, message: ambiguous.results.at(-1)?.message });

  const stepFlow = makeFlow('flow-d10-step-mode', 'R1', commonSteps());
  await saveFlow(stepFlow);
  const stepStart = await startReplay({ flowId: stepFlow.flowId, revisionId: 'R2', mode: 'step', variables: { reason: 'D10 单步变量' } });
  let stepState = stepStart;
  for (let index = 0; index < stepFlow.steps.length; index++) {
    if (!shell) throw new Error('D10 shell 已关闭');
    stepState = await shell.evaluate('window.stonemarkDesktop.stepReplay()') as ReplayState;
    stepState = await waitFor('下一单步结果已保存', async () => await shell!.evaluate('window.stonemarkDesktop.replayState()') as Promise<ReplayState>, state => state?.runId === stepStart.runId && state.nextStepIndex >= index + 1 && (index === stepFlow.steps.length - 1 ? state.status === 'passed' : state.status === 'paused'), 30000);
  }
  report.runs[report.runs.length - 1] = { runId: stepState.runId, flowId: stepFlow.flowId, revisionId: 'R2', status: stepState.status, results: stepState.results.length };
  check('单步执行逐条保存并可继续至结束', stepState.status === 'passed' && stepState.results.length === stepFlow.steps.length);

  const largeFlow = makeFlow('flow-d10-large-viewport', 'R1', [
    { stepId: 'large-wait', kind: 'wait', pageId: 'orders.list', value: '10000', offsetMs: 0 },
  ], { width: 1600, height: 1000, scale: 1 });
  await saveFlow(largeFlow);
  const beforeLarge = new Set((await targets()).map(target => target.webSocketDebuggerUrl));
  const largeStart = await shell!.evaluate(`window.stonemarkDesktop.startReplay(${JSON.stringify({ flowId: largeFlow.flowId, revisionId: 'R2', mode: 'step' })})`) as ReplayState;
  const largeTarget = await waitTarget('大视口独立回放页面', item => item.type === 'page' && !beforeLarge.has(item.webSocketDebuggerUrl) && new URL(item.url).pathname.endsWith('/modules/orders/list.html'), 20000);
  const largePreview = await attach(largeTarget);
  const largeViewport = await largePreview.evaluate('({width:innerWidth,height:innerHeight})') as { width: number; height: number };
  observe('大于工作区窗口的回放仍保留流程 CSS 视口', largeViewport.width === 1600 && largeViewport.height === 1000, largeViewport);
  const largeStop = await shell!.evaluate('window.stonemarkDesktop.stopReplay()') as ReplayState;
  check('大视口单步可停止并持久化', largeStop.status === 'stopped' && largeStop.results.at(-1)?.status === 'stopped');
  report.runs[report.runs.length - 1] = { runId: largeStart.runId, flowId: largeFlow.flowId, revisionId: 'R2', status: largeStop.status, results: largeStop.results.length };
  largePreview.close();

  const mainCanvasAfterRuns = await mainPreview!.evaluate(mainCanvasExpression()) as typeof canvasBefore;
  check('所有回放均未改变原预览的 URL、修订、弹窗、输入和滚动位置', JSON.stringify(mainCanvasAfterRuns) === JSON.stringify(canvasBefore), { before: canvasBefore, after: mainCanvasAfterRuns });

  const waitFlow = makeFlow('flow-d10-close-while-waiting', 'R1', [
    { stepId: 'long-wait', kind: 'wait', pageId: 'orders.list', value: '20000', offsetMs: 0 },
    { stepId: 'finish-check', kind: 'check', pageId: 'orders.list', target: 'orders.list.open-detail', expected: { visible: true }, offsetMs: 21000 },
  ]);
  await saveFlow(waitFlow);
  const closeStart = await shell!.evaluate(`window.stonemarkDesktop.startReplay(${JSON.stringify({ flowId: waitFlow.flowId, revisionId: 'R2', mode: 'all' })})`) as ReplayState;
  await waitFor('关闭前回放处于等待步骤', async () => await shell!.evaluate('window.stonemarkDesktop.replayState()') as Promise<ReplayState>, state => state?.runId === closeStart.runId && state.status === 'running', 10000);
  await new Promise(resolve => setTimeout(resolve, 1000));
  await closeDesktopNormally(desktop!);
  desktop = undefined;
  shell.close();
  shell = undefined;
  mainPreview?.close();
  (lastReplayCanvas as Cdp | undefined)?.close();
  mainPreview = undefined;
  const closeRun = await waitFor('正常关闭工作台后保存停止结果', async () => await serviceCall('replay_run_get', { workspaceId, runId: closeStart.runId }, true) as Promise<ReplayState>, value => value.status === 'stopped', 15000);
  report.runs[report.runs.length - 1] = { runId: closeRun.runId, flowId: waitFlow.flowId, revisionId: 'R2', status: closeRun.status, results: closeRun.results.length };
  check('关闭主窗口后服务仍可用且中断回放已停止留档', closeRun.results[0]?.status === 'stopped', { status: closeRun.status, results: closeRun.results.length });

  await stopOwned(service);
  service = undefined;
  service = spawnLogged(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `call "${serviceCmd}" --workspace "${fixture}"`], env, false, true);
  report.commands.push('重启隔离工作区服务');
  await waitFor('重启服务管道就绪', () => serviceCall('project_get_context').then(() => true).catch(() => false), Boolean, 45000);
  controlKey = await readManagementKey(pipe);
  await waitFor('重启服务仍可读取回放', () => serviceCall('replay_run_get', { workspaceId, runId: closeStart.runId }, true).then(value => Boolean(value)).catch(() => false), Boolean, 45000);

  desktop = spawnLogged(app, [
    `--remote-debugging-address=127.0.0.1`,
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    '--d03-check',
    `--d03-test-directory=${fixture}`,
  ], env, true, false);
  report.commands.push('重启真实 StoneMark.exe');
  const resumedShellTarget = await waitTarget('重启后的工作台 shell', item => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html'), 60000);
  shell = await attach(resumedShellTarget);
  await waitFor('重启工作台 ready', () => shell!.evaluate(`document.readyState==='complete'&&Boolean(window.stonemarkDesktop?.listReplayRuns)`), Boolean);
  await openWorkspaceFromHome();
  const history = await shell.evaluate(`window.stonemarkDesktop.listReplayRuns(null,0)`) as { items: { runId: string }[] };
  const reopenedRun = await shell.evaluate(`window.stonemarkDesktop.getReplayRun(${JSON.stringify(closeStart.runId)})`) as ReplayState | null;
  check('桌面重启后历史列表和详情可读', history.items.some(item => item.runId === closeStart.runId) && reopenedRun?.status === 'stopped', { items: history.items.length, status: reopenedRun?.status ?? null });
  const canvasAfter = await shell.evaluate('window.stonemarkDesktop.previewState()') as { workspaceId?: string; revisionId?: string; pageId?: string };
  check('重启后重新打开同一工作区的订单列表', canvasAfter.workspaceId === workspaceId && canvasAfter.pageId === 'orders.list' && ['R1', 'R2'].includes(String(canvasAfter.revisionId)), canvasAfter);
  report.status = 'passed';
}

try {
  await main();
} catch (cause) {
  report.status = 'failed';
  report.stage = stage;
  report.error = cause instanceof Error ? cause.stack ?? cause.message : 'D10 验收遇到未知错误';
  report.targetsAtFailure = await targets().then(items => items.map(item => ({ type: item.type, url: (() => { try { const u = new URL(item.url); return `${u.origin}${u.pathname}`; } catch { return '[无效URL]'; } })() }))).catch(error => String(error));
  report.process = {
    ...(desktop ? { desktop: { exitCode: desktop.exitCode, signalCode: desktop.signalCode, output: processOutput.get(desktop) ?? [] } } : {}),
    ...(service ? { service: { exitCode: service.exitCode, signalCode: service.signalCode, output: processOutput.get(service) ?? [] } } : {}),
  };
  const replayRuns = await serviceCall('replay_run_list', { workspaceId, offset: 0 }, true).catch(error => ({ error: error instanceof Error ? error.message : '服务历史读取失败' }));
  report.diagnostics = { stage, replayRuns };
  if (shell) report.diagnostics = { ...report.diagnostics as object, shell: await shell.evaluate(`({workspace:window.stonemarkDesktop?.previewState?.(),run:window.stonemarkDesktop?.replayState?.(),message:document.querySelector('#message')?.textContent})`).catch(error => error instanceof Error ? error.message : '工作台诊断读取失败') };
  process.exitCode = 1;
} finally {
  mainPreview?.close();
  shell?.close();
  await stopOwned(desktop);
  await stopOwned(service);
  if (artifactReady) {
    const output = path.join(runRoot, 'verification.json');
    await persistReport();
    process.stdout.write(`${JSON.stringify(report, null, 2)}\nD10 验收报告：${output}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}
