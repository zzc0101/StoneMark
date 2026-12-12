import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

if (process.platform !== 'win32') throw new Error('D15 Windows 验收仅支持 Windows');
const root = process.cwd();
const artifacts = path.join(root, '.artifacts');
const d15Root = path.join(artifacts, 'd15');
const runId = `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}`;
const runRoot = path.join(d15Root, `run-${runId}`);
const packageRoot = path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(d15Root, 'frozen'));
const packageRelative = path.relative(d15Root, packageRoot);
if (path.isAbsolute(packageRelative) || packageRelative.startsWith('..')) throw new Error('D15 包必须位于 .artifacts/d15 内');
const packageDir = path.join(packageRoot, 'StoneMark-win32-x64');
const appPath = path.join(packageDir, 'StoneMark.exe');
const fixture = path.join(runRoot, 'orders fixture 中文');
const profile = path.join(runRoot, 'profile');
const dataDirectory = path.join(runRoot, 'service data');
const pipe = `\\\\.\\pipe\\stonemark-d15-${runId}`;
const controlKeyFile = path.join(dataDirectory, `control-${createHash('sha256').update(pipe).digest('hex').slice(0, 32)}.key`);
const reportPath = path.join(runRoot, 'verification.json');
const report: any = { runId, status: 'pending', packageRoot, reportPath, stages: [], checks: [], screenshots: [], processes: [], notes: [
  '测试只使用本脚本创建的 fixture、service pipe、data directory、profile 和固定 D15 包。',
  '浏览器 DOM 初始化仅用于建立合成业务状态，不计作可信录制；桌面交互经真实 preload/IPC。',
  '三宿主、Mac 实机与在线模型不在本轮范围。',
] };
const owned: ChildProcess[] = [];
const servers: Server[] = [];
const outputs = new Map<ChildProcess, string[]>();
let desktop: ChildProcess | undefined;
let shell: Cdp | undefined;
let inspector: Cdp | undefined;
let cdpPort = 0;
let inspectorPort = 0;
let servicePid: number | undefined;
let controlKey = '';
let workspaceId = '';
const ownedServiceInstances: Array<{ pipe: string; pid: number; instanceId: string; executablePath: string }> = [];

function stage(name: string, detail?: unknown): void { report.stage = name; report.stages.push({ name, at: new Date().toISOString(), ...(detail === undefined ? {} : { detail }) }); void persist(); }
function check(name: string, passed: unknown, detail?: unknown): void { const value = Boolean(passed); report.checks.push({ name, passed: value, ...(detail === undefined ? {} : { detail }) }); void persist(); if (!value) throw new Error(`D15 验收未通过：${name}`); }
async function persist(): Promise<void> { await mkdir(runRoot, { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8'); }
function scrub(value: string): string { return value.replace(/(controlKey|ticket|cookie|authorization|token|secret|password)(["'=:\s]+)[^\s,;"']+/gi, '$1$2[已脱敏]').slice(0, 1000); }
function startOwned(command: string, args: string[], env: NodeJS.ProcessEnv, visible = false): ChildProcess {
  const child = spawn(command, args, { cwd: runRoot, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: !visible });
  owned.push(child); outputs.set(child, []);
  const processRecord: any = { command: path.basename(command), pid: child.pid, status: 'running', cleanup: 'pending' };
  report.processes.push(processRecord);
  child.once('close', (code, signal) => {
    processRecord.exitCode = code;
    processRecord.signalCode = signal;
    processRecord.status = code === 0 ? 'exited' : 'closed';
  });
  for (const stream of ['stdout', 'stderr'] as const) child[stream]?.on('data', (chunk: Buffer) => {
    const lines = outputs.get(child)!; const text = chunk.toString('utf8');
    const match = text.match(/工作区服务启动，实例 stonemark-(\d+)-/); if (match) servicePid = Number(match[1]);
    for (const line of text.split(/\r?\n/)) if (line) lines.push(scrub(line)); if (lines.length > 120) lines.splice(0, lines.length - 120);
  });
  return child;
}
async function stopOwned(child?: ChildProcess): Promise<void> {
  if (!child?.pid) return;
  if (child.exitCode !== null) {
    const item = report.processes.find((entry: any) => entry.pid === child.pid);
    if (item) {
      item.exitCode = child.exitCode;
      item.signalCode = child.signalCode;
      item.status = child.exitCode === 0 ? 'exited' : 'closed';
      item.cleanup = item.cleanup === 'pending' ? 'process already exited' : item.cleanup;
    }
    return;
  }
  const closed = Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 5000))]);
  if (!await closed && child.exitCode === null) {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    await Promise.race([once(killer, 'close'), new Promise(resolve => setTimeout(resolve, 4000))]);
    await Promise.race([once(child, 'close'), new Promise(resolve => setTimeout(resolve, 4000))]);
  }
  const item = report.processes.find((entry: any) => entry.pid === child.pid);
  if (item) {
    item.exitCode = child.exitCode;
    item.signalCode = child.signalCode;
    item.status = child.exitCode === 0 ? 'exited' : 'closed';
    item.cleanup = child.exitCode !== null ? 'owned child exited' : 'cleanup timeout';
  }
}
async function reservePort(): Promise<number> {
  const server = await import('node:net').then(({ createServer }) => createServer()); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('无法分配调试端口');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return address.port;
}
type Target = { type: string; url: string; webSocketDebuggerUrl: string };
class Cdp {
  #id = 0; #pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  private constructor(private socket: WebSocket) {
    socket.addEventListener('message', event => { let msg: any; try { msg = JSON.parse(String(event.data)); } catch { return; } const item = this.#pending.get(msg.id); if (!item) return; this.#pending.delete(msg.id); msg.error ? item.reject(new Error(String(msg.error.message || 'CDP error'))) : item.resolve(msg.result || {}); });
    socket.addEventListener('close', () => { for (const item of this.#pending.values()) item.reject(new Error('CDP closed')); this.#pending.clear(); });
  }
  static async connect(url: string): Promise<Cdp> { const ws = new WebSocket(url); await new Promise<void>((resolve, reject) => { const timer = setTimeout(() => reject(new Error('CDP handshake timeout')), 8000); ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true }); ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connect failed')); }, { once: true }); }); return new Cdp(ws); }
  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 12000): Promise<any> { const id = ++this.#id; return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, timeoutMs); this.#pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject }); this.socket.send(JSON.stringify({ id, method, params })); }); }
  async evaluate<T = any>(expression: string): Promise<T> { const value = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (value.exceptionDetails) throw new Error('D15 页面脚本调用失败'); return value.result?.value as T; }
  close(): void { this.socket.close(); }
}
async function targets(port: number): Promise<Target[]> { const response = await fetch(`http://127.0.0.1:${port}/json/list`); if (!response.ok) throw new Error('本机 CDP target 列表不可用'); return response.json() as Promise<Target[]>; }
async function waitFor<T>(label: string, read: () => Promise<T>, accept: (value: T) => boolean, timeout = 20000): Promise<T> { const end = Date.now() + timeout; let last: unknown; while (Date.now() < end) { try { const value = await read(); if (accept(value)) return value; last = value; } catch (error) { last = error instanceof Error ? scrub(error.message) : '读取失败'; } await new Promise(resolve => setTimeout(resolve, 150)); } throw new Error(`等待超时：${label}；最近状态=${JSON.stringify(last)}`); }
async function serviceCall(method: string, fields: Record<string, unknown> = {}, timeout = 15000): Promise<any> { return requestWorkspaceTransport(pipe, { method, ...fields, ...(controlKey ? { controlKey } : {}) }, timeout); }
async function nativePreview(): Promise<{ cdp: Cdp; state: any }> {
  if (!shell) throw new Error('shell 未连接');
  const state = await nativeCanvasSnapshot();
  if (!state?.url || state.webContentsId === undefined) throw new Error('native preview 身份不完整');
  const expected = new URL(state.url);
  const deadline = Date.now() + 20000;
  let lastError = 'target unavailable';
  while (Date.now() < deadline) {
    const rows = await targets(cdpPort);
    const candidates = rows.filter(item => {
      try { const u = new URL(item.url); return item.type === 'page' && u.origin === expected.origin && u.pathname === expected.pathname; }
      catch { return false; }
    });
    for (const target of candidates) {
      let cdp: Cdp | undefined;
      try {
        cdp = await Cdp.connect(target.webSocketDebuggerUrl);
        await cdp.call('Runtime.enable', {}, 2500);
        await cdp.call('Page.enable', {}, 2500);
        const readyState = await cdp.evaluate('document.readyState');
        if (readyState === 'complete' || readyState === 'interactive') return { cdp, state };
        lastError = `document.readyState=${readyState}`;
      } catch (error) {
        lastError = error instanceof Error ? scrub(error.message) : 'CDP target unavailable';
      }
      cdp?.close();
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`native preview target 尚未可执行；${lastError}`);
}
async function nativeCanvasSnapshot(): Promise<any> {
  if (!inspector) throw new Error('main inspector 未连接');
  return nativeCanvasSnapshotFrom(inspector);
}
async function nativeCanvasSnapshotFrom(connection: Cdp): Promise<any> {
  return connection.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(!w)return null;const views=w.contentView?.children||[];const child=views.map(view=>view.webContents).find(contents=>contents&&!contents.isDestroyed());return {windowVisible:w.isVisible(),windowMinimized:w.isMinimized(),windowFocused:w.isFocused(),bounds:w.getBounds(),minimum:w.getMinimumSize(),webContentsId:child?.id??null,viewVisible:child?true:false,focused:child?.isFocused?.()??false,url:child?.getURL?.()??'',title:child?.getTitle?.()??'',boundsOfView:views.find(view=>view.webContents===child)?.getBounds?.()??null}})()`);
}
async function captureNativeScreenshot(name: string): Promise<{ path: string; width: number; height: number; bytes: number }> {
  const state = await nativeCanvasSnapshot();
  if (!inspector || !state?.webContentsId) throw new Error('native screenshot 缺少 view 身份');
  const output = path.join(runRoot, name);
  const result = await inspector.evaluate(`(async()=>{const {webContents}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const target=webContents.fromId(${state.webContentsId});if(!target)throw Error('native webContents missing');const image=await target.capturePage();const buffer=image.toPNG();process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(output)},buffer);return {width:image.getSize().width,height:image.getSize().height,bytes:buffer.length}})()`);
  report.screenshots.push(output);
  check(`原生 preview 截图生成 ${name}`, result.width > 0 && result.height > 0 && result.bytes > 1000, { ...result, path: output, capture: 'Electron WebContents.capturePage' });
  return { path: output, ...result };
}
async function saveSettings(settings: unknown, expectedVersion: number | null): Promise<any> {
  if (!shell) throw new Error('shell 未连接');
  return shell.evaluate(`window.stonemarkDesktop.saveWorkspaceSettings({settings:${JSON.stringify(settings)},expectedVersion:${JSON.stringify(expectedVersion)}},${JSON.stringify(workspaceId)})`);
}
async function serviceExecutablePath(pid: number): Promise<string> {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('service PID 非法');
  const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command',`(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").ExecutablePath`], { stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let stdout = '', stderr = ''; child.stdout?.on('data', (chunk: Buffer) => stdout += chunk.toString('utf8').slice(0, 4096)); child.stderr?.on('data', (chunk: Buffer) => stderr += chunk.toString('utf8').slice(0, 4096));
  const [code] = await once(child, 'close') as [number | null]; if (code !== 0) throw new Error(`读取owned service executable path失败：${scrub(stderr)}`); return stdout.trim();
}
async function stopOwnedServiceByVerifiedPath(pid: number): Promise<{ path: string; stopped: boolean }> {
  const executable = await serviceExecutablePath(pid); const expected = path.join(packageDir, 'StoneMark.exe');
  if (!executable || path.resolve(executable).toLocaleLowerCase('en-US') !== path.resolve(expected).toLocaleLowerCase('en-US')) throw new Error('拒绝停止路径不属于本轮固定包的 service PID');
  const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); const [code] = await once(killer, 'close') as [number | null];
  return { path: executable, stopped: code === 0 };
}
async function localFixtureServer(): Promise<{ server: Server; origin: string; requests: string[] }> {
  const requests: string[] = []; const server = createServer((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => { requests.push(`${req.method} ${new URL(req.url || '/', 'http://fixture.invalid').pathname}`); res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' }); res.end('D15 loopback allowed'); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); servers.push(server); const address = server.address(); if (!address || typeof address === 'string') throw new Error('loopback fixture 未监听'); return { server, origin: `http://127.0.0.1:${address.port}`, requests };
}
async function assertNormalDocument(cdp: Cdp): Promise<any> { return cdp.evaluate(`({url:location.href,title:document.title,readyState:document.readyState,body:document.body.innerText.slice(0,1800)})`); }
async function nativeDocument(webContentsId: number): Promise<any> {
  if (!inspector) throw new Error('main inspector 未连接');
  return inspector.evaluate(`(async()=>{const {webContents}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const target=webContents.fromId(${webContentsId});if(!target||target.isDestroyed())throw Error('native webContents unavailable');return await target.executeJavaScript('({url:location.href,title:document.title,readyState:document.readyState,body:document.body.innerText.slice(0,1800),innerWidth,innerHeight})')})()`);
}
async function exerciseSharedDesktopAndService(): Promise<void> {
  if (!shell || !desktop) throw new Error('D15 desktop 尚未启动');
  let previewBeforeRestart = await nativeCanvasSnapshot();
  stage('第二个 desktop 复用已运行 service instance');
  const secondProfile = path.join(runRoot, 'second desktop profile'); await mkdir(secondProfile, { recursive: true });
  const secondCdpPort = await reservePort(), secondInspectorPort = await reservePort();
  const child = startOwned(appPath, [`--inspect=127.0.0.1:${secondInspectorPort}`,'--remote-debugging-address=127.0.0.1',`--remote-debugging-port=${secondCdpPort}`,`--user-data-dir=${secondProfile}`], { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: dataDirectory, ELECTRON_DISABLE_GPU: '1' }, false);
  const pages = await waitFor('第二个 desktop shell 启动', () => targets(secondCdpPort), list => list.some(item => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html')), 45000);
  const second = await Cdp.connect(pages.find(item => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html'))!.webSocketDebuggerUrl); await second.call('Runtime.enable');
  const inspectorRows = await waitFor('第二个 desktop main inspector 启动', () => targets(secondInspectorPort), list => list.length > 0, 15000);
  const secondInspector = await Cdp.connect(inspectorRows[0].webSocketDebuggerUrl);
  await secondInspector.call('Runtime.enable');
  await secondInspector.evaluate(`(()=>{const {dialog}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(fixture)}]});return true})()`);
  const secondStatus = await waitFor('第二个 desktop 复用原 service ready', () => second.evaluate('window.stonemarkDesktop.getServiceStatus()'), (value: any) => value?.ready === true, 30000);
  check('第二个真实 desktop 复用同一 service instance', secondStatus.instanceId === report.bootstrap.instanceId && secondStatus.pid === report.bootstrap.pid, { first: report.bootstrap, second: secondStatus });
  await second.call('Page.enable');
  await second.call('Page.bringToFront');
  await second.call('Input.dispatchKeyEvent', { type:'rawKeyDown', key:'o', code:'KeyO', modifiers:2, windowsVirtualKeyCode:79, nativeVirtualKeyCode:79 });
  await second.call('Input.dispatchKeyEvent', { type:'keyUp', key:'o', code:'KeyO', modifiers:2, windowsVirtualKeyCode:79, nativeVirtualKeyCode:79 });
  await waitFor('第二个 desktop 正常项目选择入口', () => second.evaluate(`Boolean(document.querySelector('#project-panel')?.open&&document.querySelector('[data-action="open"]'))`), Boolean, 10000);
  await second.evaluate(`document.querySelector('[data-action="open"]').click()`);
  const secondPreview = await waitFor('第二个 desktop 正常入口打开同一 fixture', () => second.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === workspaceId && value?.revisionId && value?.pageId, 30000);
  const secondNative = await waitFor('第二个 desktop 建立 native preview', () => nativeCanvasSnapshotFrom(secondInspector), (value: any) => Boolean(value?.webContentsId && value.url), 20000);
  const secondTargets = await waitFor('第二个 native preview CDP target', () => targets(secondCdpPort), list => list.some(item => { try { const url = new URL(item.url); return item.type === 'page' && url.origin === new URL(secondNative.url).origin && url.pathname === new URL(secondNative.url).pathname; } catch { return false; } }), 12000);
  const secondTarget = secondTargets.find(item => { try { const url = new URL(item.url); return item.type === 'page' && url.origin === new URL(secondNative.url).origin && url.pathname === new URL(secondNative.url).pathname; } catch { return false; } });
  if (!secondTarget) throw new Error('第二个 native preview target 未找到');
  const secondPreviewCdp = await Cdp.connect(secondTarget.webSocketDebuggerUrl);
  await secondPreviewCdp.call('Runtime.enable');
  const secondDocument = await secondPreviewCdp.evaluate(`({innerWidth,innerHeight,devicePixelRatio,body:document.body.innerText.slice(0,300),title:document.title})`);
  const secondSettings = await second.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  const secondDefaults = await second.evaluate(`window.stonemarkDesktop.resolvePreviewDefaults({revisionId:${JSON.stringify(secondPreview.revisionId)}})`);
  check('第二个 desktop 正常打开同 workspace 后读取持久 settings 并应用默认场景/viewport', Boolean(secondPreview.workspaceId === workspaceId && secondSettings.workspaceId === workspaceId && secondSettings.settings.defaultScenarioId === 'review-success' && secondDefaults.scenarioId === 'review-success' && secondNative.webContentsId !== previewBeforeRestart.webContentsId && secondDocument.innerWidth === 1120 && secondDocument.innerHeight === 760), { preview: secondPreview, settings: secondSettings, defaults: secondDefaults, native: secondNative, document: secondDocument });
  secondPreviewCdp.close();
  const secondExit = Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15000))]);
  const secondClose = second.call('Browser.close').catch(() => undefined);
  second.close(); secondInspector.close();
  await Promise.race([secondClose, new Promise(resolve => setTimeout(resolve, 1000))]);
  const secondExited = await secondExit;
  const secondRecord = report.processes.find((entry: any) => entry.pid === child.pid);
  if (secondRecord) secondRecord.cleanup = secondExited ? '正常 Browser.close 退出第二 desktop' : 'Browser.close 未确认，待 finally 清理';
  const settingsForNewSession = await shell.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  const currentForDirty = await shell.evaluate('window.stonemarkDesktop.previewState()');
  await shell.evaluate(`window.stonemarkDesktop.openPage(${JSON.stringify(workspaceId)},${JSON.stringify(currentForDirty.revisionId)},${JSON.stringify(currentForDirty.scenarioId)},'orders.detail')`);
  previewBeforeRestart = await waitFor('为 service 中断测试打开冻结订单详情页', () => nativeCanvasSnapshot(), (value: any) => value?.url && new URL(value.url).pathname.endsWith('/modules/orders/review/detail.html'), 20000);
  const dirtyPreview = await nativePreview();
  await waitFor('订单详情 fixture 初始化完成', () => dirtyPreview.cdp.evaluate(`document.documentElement.dataset.stonemarkReady==='true'`), Boolean, 10000);
  await dirtyPreview.cdp.evaluate(`(()=>{
    const spacer=document.createElement('div');spacer.dataset.d15ScrollFixture='true';spacer.style.height='1800px';document.body.append(spacer);
    const dialog=document.querySelector('#review-dialog');if(!dialog.open)dialog.showModal();
    const input=document.querySelector('[data-stonemark-id="review.reason"]');
    if(!input)throw Error('review.reason fixture field missing');
    window.__d15InputAudit=[];
    input.addEventListener('input',event=>window.__d15InputAudit.push({trusted:event.isTrusted,value:input.value}));
    input.value='';input.focus();
    const url=new URL(location.href);url.searchParams.set('d15Fixture','dirty-recovery');url.hash='dirty-scroll';history.replaceState({},'',url.href);
    window.scrollTo(0,640);
  })()`);
  await dirtyPreview.cdp.call('Input.insertText', { text: 'D15 隔离输入保留校验' });
  const dirtySnapshot = await dirtyPreview.cdp.evaluate(`({dialogOpen:document.querySelector('#review-dialog')?.open===true,inputValue:document.querySelector('[data-stonemark-id="review.reason"]')?.value,scrollX,scrollY,innerWidth,innerHeight,url:location.href,inputAudit:window.__d15InputAudit||[]})`);
  const dirtyMainState = await shell.evaluate('window.stonemarkDesktop.previewState()');
  check('service 中断前原型现场含真实输入、modal、非零滚动与 dirty 状态', Boolean(dirtySnapshot.dialogOpen && dirtySnapshot.inputValue === 'D15 隔离输入保留校验' && dirtySnapshot.scrollY >= 500 && dirtySnapshot.innerWidth > 0 && dirtySnapshot.innerHeight > 0 && dirtySnapshot.inputAudit.some((event: any) => event.trusted) && dirtyMainState.hasUnsavedInput === true), { dirtySnapshot, dirtyMainState, native: previewBeforeRestart });
  stage('核验真实 service PID 后重启并验证设置恢复');
  const beforeService = await serviceCall('service_get_status');
  const executable = await serviceExecutablePath(beforeService.pid);
  if (path.resolve(executable).toLocaleLowerCase('en-US') !== path.resolve(appPath).toLocaleLowerCase('en-US')) throw new Error('service PID 路径与本轮固定包不符，拒绝停止');
  const stopped = await stopOwnedServiceByVerifiedPath(beforeService.pid);
  check('service 重启前已确认 PID 的真实 executable path', stopped.stopped && stopped.path === executable, { pid: beforeService.pid, executable });
  await shell.evaluate('window.stonemarkDesktop.retry()');
  const refreshed = await waitFor('通过 desktop.retry 重试后 bootstrap 新 service instance', () => shell!.evaluate('window.stonemarkDesktop.getServiceStatus()'), (value: any) => value?.ready === true && value.instanceId !== beforeService.instanceId, 30000);
  controlKey = (await readFile(controlKeyFile, 'utf8')).trim();
  ownedServiceInstances.push({ pipe, pid: refreshed.pid, instanceId: refreshed.instanceId, executablePath: await serviceExecutablePath(refreshed.pid) });
  const afterService = await waitFor('重启 service 管理 API ready', () => serviceCall('service_get_status'), (value: any) => value?.ready === true && value.instanceId === refreshed.instanceId, 20000);
  ownedServiceInstances.push({ pipe, pid: afterService.pid, instanceId: afterService.instanceId, executablePath: await serviceExecutablePath(afterService.pid) });
  const persistedSettings = await shell.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  const recoveryUi = await shell.evaluate(`({visible:!document.querySelector('#recovery-notice')?.hidden,title:document.querySelector('#recovery-title')?.textContent||'',reason:document.querySelector('#recovery-reason')?.textContent||''})`);
  check('service 重启后实例变化通知可见且设置仍持久', Boolean(afterService.instanceId !== beforeService.instanceId && persistedSettings.workspaceId === workspaceId && persistedSettings.settings.defaultEntryPageId === 'orders.list' && recoveryUi.visible), { beforeService: { instanceId: beforeService.instanceId, pid: beforeService.pid }, afterService: { instanceId: afterService.instanceId, pid: afterService.pid }, persistedSettings, recoveryUi });
  const retainedDirtySnapshot = await dirtyPreview.cdp.evaluate(`({dialogOpen:document.querySelector('#review-dialog')?.open===true,inputValue:document.querySelector('[data-stonemark-id="review.reason"]')?.value,scrollX,scrollY,innerWidth,innerHeight,url:location.href,inputAudit:window.__d15InputAudit||[]})`);
  const retainedMainState = await shell.evaluate('window.stonemarkDesktop.previewState()');
  const retainedNative = await nativeCanvasSnapshot();
  const retainedLocation = new URL(retainedDirtySnapshot.url);
  const dirtyLocation = new URL(dirtySnapshot.url);
  check('service retry 期间保留原 native WebContents/修订与 modal、可信输入、滚动和 dirty 状态', Boolean(retainedNative.webContentsId === previewBeforeRestart.webContentsId && retainedMainState.revisionId === dirtyMainState.revisionId && retainedMainState.hasUnsavedInput === true && retainedDirtySnapshot.dialogOpen === dirtySnapshot.dialogOpen && retainedDirtySnapshot.inputValue === dirtySnapshot.inputValue && retainedDirtySnapshot.scrollX === dirtySnapshot.scrollX && retainedDirtySnapshot.scrollY === dirtySnapshot.scrollY && retainedDirtySnapshot.innerWidth === dirtySnapshot.innerWidth && retainedDirtySnapshot.innerHeight === dirtySnapshot.innerHeight && retainedLocation.pathname === dirtyLocation.pathname && retainedLocation.search === dirtyLocation.search && retainedLocation.hash === dirtyLocation.hash && retainedDirtySnapshot.inputAudit.some((event: any) => event.trusted)), { before: dirtySnapshot, after: retainedDirtySnapshot, beforeState: dirtyMainState, afterState: retainedMainState, beforeNative: previewBeforeRestart, afterNative: retainedNative });
  await shell.evaluate(`document.querySelector('#recovery-page').click()`);
  const dirtyConfirm = await waitFor('恢复 dirty preview 前显示离开确认', () => shell!.evaluate(`({open:document.querySelector('#restart-preview-dialog')?.open===true,confirmDisabled:document.querySelector('#confirm-preview-restart')?.disabled,cancelDisabled:document.querySelector('#cancel-preview-restart')?.disabled})`), (value: any) => value.open && value.confirmDisabled === false && value.cancelDisabled === false, 12000);
  const dirtyBeforeConfirm = await dirtyPreview.cdp.evaluate(`({dialogOpen:document.querySelector('#review-dialog')?.open===true,inputValue:document.querySelector('[data-stonemark-id="review.reason"]')?.value,scrollY,location:location.href})`);
  await shell.evaluate(`document.querySelector('#confirm-preview-restart').click()`);
  const recovered = await waitFor('服务重启后通过“恢复此页面”重建原 native view', () => nativeCanvasSnapshot(), (value: any) => value?.webContentsId !== previewBeforeRestart.webContentsId && value?.url && new URL(value.url).pathname === new URL(previewBeforeRestart.url).pathname && value.url.includes('stonemarkScenario='), 20000);
  const recoveryAfter = await shell.evaluate(`({visible:!document.querySelector('#recovery-notice')?.hidden,reason:document.querySelector('#recovery-reason')?.textContent||''})`);
  check('service instance 更换后经 dirty 确认恢复同一 frozen page URL 并清除通知', Boolean(recovered.viewVisible && new URL(recovered.url).search === new URL(dirtySnapshot.url).search && new URL(recovered.url).hash === new URL(dirtySnapshot.url).hash && recoveryAfter.visible === false && !recoveryAfter.reason.includes('?') && !recoveryAfter.reason.includes('#')), { before: previewBeforeRestart, dirtyConfirm, dirtyBeforeConfirm, after: recovered, recoveryAfter });
  dirtyPreview.cdp.close();
}
async function exerciseNetworkPolicy(): Promise<void> {
  if (!shell) throw new Error('shell 未连接');
  stage('实测 preview CSP 默认阻断与 allowlist 后新 session 放行');
  const local = await localFixtureServer();
  const firstSettings = await shell.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  const current = await shell.evaluate('window.stonemarkDesktop.previewState()');
  const previewBefore = await nativePreview();
  const nativePath = new URL(previewBefore.state.url).pathname;
  const denied = await previewBefore.cdp.evaluate(`(async()=>{try{const r=await fetch(${JSON.stringify(local.origin + '/probe-denied')});return {resolved:true,status:r.status}}catch(error){return {resolved:false,error:String(error)}}})()`);
  await new Promise(resolve => setTimeout(resolve, 150));
  const deniedRequests = [...local.requests];
  check('真实 loopback fetch 默认被 preview CSP 阻止且服务器未收到请求', Boolean(!denied.resolved && deniedRequests.length === 0), { denied, requests: deniedRequests, origin: local.origin });
  const allowedSettings = { ...firstSettings.settings, network: { allowedOrigins: [local.origin] } };
  const saved = await saveSettings(allowedSettings, firstSettings.version);
  await shell.evaluate(`window.stonemarkDesktop.openPage(${JSON.stringify(workspaceId)},${JSON.stringify(current.revisionId)},${JSON.stringify(current.scenarioId)},${JSON.stringify(current.pageId)})`);
  await shell.evaluate(`window.stonemarkDesktop.openRevision(${JSON.stringify(workspaceId)},${JSON.stringify(current.revisionId)},${JSON.stringify(current.scenarioId)},false,${JSON.stringify(current.pageId)})`);
  const fresh = await waitFor('allowlist 保存后重新演示创建新 native preview session', () => nativeCanvasSnapshot(), (value: any) => value?.url && new URL(value.url).pathname === nativePath && value.webContentsId !== previewBefore.state.webContentsId, 20000);
  const previewAfter = await nativePreview();
  const allowed = await previewAfter.cdp.evaluate(`(async()=>{try{const r=await fetch(${JSON.stringify(local.origin + '/probe-allowed')});return {resolved:true,status:r.status,text:await r.text()}}catch(error){return {resolved:false,error:String(error)}}})()`);
  await new Promise(resolve => setTimeout(resolve, 150));
  check('允许 origin 后新的 native preview session 可完成真实 loopback 请求', Boolean(saved.workspaceId === workspaceId && allowed.resolved && allowed.status === 200 && local.requests.some(value => value.endsWith('/probe-allowed')) && fresh.webContentsId === previewAfter.state.webContentsId), { allowed, requests: [...local.requests], beforeWebContentsId: previewBefore.state.webContentsId, after: fresh, settingsVersion: saved.version });
  previewBefore.cdp.close(); previewAfter.cdp.close();
  await new Promise<void>(resolve => local.server.close(() => resolve()));
}
async function exercisePreviewCrashRecovery(): Promise<void> {
  if (!shell) throw new Error('shell 未连接');
  stage('真实 native renderer crash 与 recovery-page 恢复');
  const before = await shell.evaluate('window.stonemarkDesktop.previewState()');
  const native = await nativePreview();
  const nativeUrl = new URL(native.state.url);
  const taggedUrl = `${nativeUrl.origin}${nativeUrl.pathname}?stonemarkScenario=${encodeURIComponent(before.scenarioId || '')}&d15Fixture=crash#restore-check`;
  await native.cdp.call('Page.navigate', { url: taggedUrl });
  const loaded = await waitFor('crash fixture 页面查询与片段加载', () => native.cdp.evaluate('location.href'), value => String(value).includes('d15Fixture=crash#restore-check'), 10000);
  await waitFor('crash 录制 fixture 页面初始化', () => native.cdp.evaluate(`document.documentElement.dataset.stonemarkReady==='true'`), Boolean, 10000);
  await native.cdp.evaluate(`(()=>{const dialog=document.querySelector('#review-dialog');if(dialog&&!dialog.open)dialog.showModal();const input=document.querySelector('[data-stonemark-id="review.reason"]');if(!input)throw Error('crash recording fixture input missing');input.value='';input.focus();window.__d15CrashInputAudit=[];input.addEventListener('input',event=>window.__d15CrashInputAudit.push({trusted:event.isTrusted,value:input.value}));return true})()`);
  const recordingStarted = await shell.evaluate(`window.stonemarkDesktop.startRecording({startMode:'current'})`);
  await native.cdp.call('Input.insertText', { text: 'D15 renderer crash 后保留的录制草稿' });
  const recordedBeforeCrash = await waitFor('crash 前 recording payload 捕获可信输入步骤', () => shell!.evaluate('window.stonemarkDesktop.recordingState()'), (value: any) => value?.status === 'recording' && Array.isArray(value.flow?.steps) && value.flow.steps.length > 0, 10000);
  const crashInputAudit = await native.cdp.evaluate(`window.__d15CrashInputAudit||[]`);
  check('renderer crash 前 recording 捕获真实可信输入', Boolean(recordingStarted?.status === 'recording' && recordedBeforeCrash.flow.steps.length > 0 && crashInputAudit.some((event: any) => event.trusted)), { started: recordingStarted, recording: recordedBeforeCrash, inputAudit: crashInputAudit });
  await inspector!.evaluate(`(()=>{const {webContents}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const target=webContents.fromId(${native.state.webContentsId});if(!target)throw Error('native renderer webContents missing');target.forcefullyCrashRenderer();return true})()`);
  native.cdp.close();
  const notice = await waitFor('native renderer crash 后 recovery notice', () => shell!.evaluate(`({visible:!document.querySelector('#recovery-notice')?.hidden,title:document.querySelector('#recovery-title')?.textContent||'',reason:document.querySelector('#recovery-reason')?.textContent||'',pageDisabled:document.querySelector('#recovery-page')?.disabled})`), (value: any) => value.visible === true && value.pageDisabled === false, 15000);
  const savedRecording = await waitFor('crash 自动停止并保存 recorded flow 草稿', () => shell!.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(recordedBeforeCrash.flow.flowId)})`), (value: any) => value?.flowId === recordedBeforeCrash.flow.flowId && Array.isArray(value.steps) && value.steps.length > 0, 15000);
  const recordingAfterCrash = await shell.evaluate('window.stonemarkDesktop.recordingState()');
  check('renderer crash 后自动停止录制并保留可读取草稿步骤', Boolean(recordingAfterCrash.status === 'stopped' && recordingAfterCrash.flow?.flowId === recordedBeforeCrash.flow.flowId && recordingAfterCrash.flow.status === 'draft' && savedRecording.steps.length >= recordedBeforeCrash.flow.steps.length), { recordingAfterCrash, flowId: savedRecording.flowId, savedSteps: savedRecording.steps.length, capturedSteps: recordedBeforeCrash.flow.steps.length, recoveryReason: notice.reason });
  const sanitizedNotice = !notice.reason.includes('d15Fixture') && !notice.reason.includes('#restore-check') && !notice.reason.includes('?stonemarkScenario');
  const oldState = await nativeCanvasSnapshot();
  await shell.evaluate(`document.querySelector('#recovery-page').click()`);
  const crashDirtyConfirmation = await waitFor('crash recovery 必要时显示 dirty 离开确认', () => shell!.evaluate(`({noticeVisible:!document.querySelector('#recovery-notice')?.hidden,restartOpen:document.querySelector('#restart-preview-dialog')?.open===true,confirmDisabled:document.querySelector('#confirm-preview-restart')?.disabled})`), (value: any) => value.restartOpen || !value.noticeVisible, 10000);
  if (crashDirtyConfirmation.restartOpen) await shell.evaluate(`document.querySelector('#confirm-preview-restart').click()`);
  const recoveryUiAfter = await waitFor('D15 recovery-page 操作结束', () => shell!.evaluate(`({visible:!document.querySelector('#recovery-notice')?.hidden,reason:document.querySelector('#recovery-reason')?.textContent||''})`), (value: any) => value.visible === false || value.reason !== notice.reason, 20000);
  check('renderer crash 后 recovery-page 请求经 dirty 确认被 UI 接受', recoveryUiAfter.visible === false, { before: notice, confirmation: crashDirtyConfirmation, after: recoveryUiAfter });
  const recovered = await waitFor('D15 recovery-page 重建 preview', () => nativeCanvasSnapshot(), (value: any) => value?.viewVisible && value.webContentsId !== oldState.webContentsId && value.url?.includes('d15Fixture=crash') && value.url?.includes('#restore-check'), 20000);
  const recoveredContent = await waitFor('renderer crash 恢复页 DOM 完成', () => nativeDocument(recovered.webContentsId), (value: any) => value?.readyState === 'complete' && value.body?.length > 0, 20000);
  const loadedLocation = new URL(loaded);
  const recoveredLocation = new URL(recovered.url);
  check('renderer crash 后恢复同修订页面并保留 query/hash，notice 不泄露业务参数', Boolean(sanitizedNotice && recoveredLocation.pathname === loadedLocation.pathname && recoveredLocation.search === loadedLocation.search && recoveredLocation.hash === loadedLocation.hash && recoveredContent.readyState === 'complete' && recoveredContent.url === recovered.url), { notice, recoveredUrl: recovered.url, expectedUrl: loaded, restoredLocation: { pathname: recoveredLocation.pathname, search: recoveredLocation.search, hash: recoveredLocation.hash }, expectedLocation: { pathname: loadedLocation.pathname, search: loadedLocation.search, hash: loadedLocation.hash }, oldWebContentsId: oldState.webContentsId, recoveredWebContentsId: recovered.webContentsId, contentTitle: recoveredContent.title, contentBody: recoveredContent.body.slice(0, 400) });
  const shellCapture = await shell.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const shellCapturePath = path.join(runRoot, 'd15-shell-after-renderer-recovery.png');
  await writeFile(shellCapturePath, Buffer.from(shellCapture.data, 'base64'));
  report.screenshots.push(shellCapturePath);
  await captureNativeScreenshot('d15-native-after-renderer-recovery.png');
}
async function exerciseNullPageRecovery(): Promise<void> {
  if (!shell || !inspector) throw new Error('D15 desktop Inspector/CDP 未连接');
  stage('pageId=null 后使用 recovery-entry 回到冻结原型入口');
  const before = await shell.evaluate('window.stonemarkDesktop.previewState()');
  const native = await nativePreview();
  const unknownUrl = `${new URL(native.state.url).origin}/shared/d15-unregistered.html?stonemarkScenario=${encodeURIComponent(before.scenarioId || '')}#null-page`;
  await native.cdp.call('Page.navigate', { url: unknownUrl });
  const unknown = await waitFor('未登记 fixture 页面加载', () => native.cdp.evaluate(`({href:location.href,title:document.title,body:document.body.innerText})`), (value: any) => { try { const url = new URL(value.href); return url.pathname.endsWith('/shared/d15-unregistered.html') && url.hash === '#null-page'; } catch { return false; } }, 10000);
  const unknownState = await waitFor('未登记页面同步为 pageId=null', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === workspaceId && value.pageId === null && String(value.pagePath).endsWith('shared/d15-unregistered.html'), 10000);
  check('未登记本地 HTML 路由保留 workspace/revision 且 pageId 为 null', Boolean(unknownState.revisionId === before.revisionId && unknownState.entryPageId === 'orders.list' && unknownState.pageId === null && unknown.body.includes('D15 未登记测试页面')), { before, unknownState, document: unknown });
  await inspector.evaluate(`(()=>{const {webContents}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const target=webContents.fromId(${native.state.webContentsId});if(!target)throw Error('native renderer missing');target.forcefullyCrashRenderer();return true})()`);
  native.cdp.close();
  const notice = await waitFor('pageId=null crash recovery notice', () => shell!.evaluate(`({visible:!document.querySelector('#recovery-notice')?.hidden,pageDisabled:document.querySelector('#recovery-page')?.disabled,entryDisabled:document.querySelector('#recovery-entry')?.disabled})`), (value: any) => value.visible && value.entryDisabled === false, 15000);
  const recoveryState = await shell.evaluate('window.stonemarkDesktop.previewState()');
  check('pageId=null crash 后恢复入口保持可用且仍引用原 revision/entry', Boolean(notice.visible && recoveryState.revisionId === before.revisionId && recoveryState.entryPageId === 'orders.list'), { notice, recoveryState });
  await shell.evaluate(`document.querySelector('#recovery-entry').click()`);
  const recovered = await waitFor('pageId=null 时通过恢复入口重建冻结入口页', () => nativeCanvasSnapshot(), (value: any) => value?.webContentsId !== native.state.webContentsId && value?.url && new URL(value.url).pathname.endsWith('/modules/orders/list.html'), 20000);
  const content = await waitFor('pageId=null 恢复 entry DOM 完成', () => nativeDocument(recovered.webContentsId), (value: any) => value?.readyState === 'complete' && value.body?.length > 0, 20000);
  const stateAfter = await shell.evaluate('window.stonemarkDesktop.previewState()');
  check('pageId=null 恢复到原 orders.list entry 且页面正文实际加载', Boolean(stateAfter.workspaceId === workspaceId && stateAfter.revisionId === before.revisionId && stateAfter.pageId === 'orders.list' && stateAfter.entryPageId === 'orders.list' && content.readyState === 'complete' && /订单列表/.test(content.body)), { before: { revisionId: before.revisionId, entryPageId: before.entryPageId }, unknownState, recovered, after: stateAfter, title: content.title, body: content.body.slice(0, 400) });
}
async function exerciseNarrowKeyboardAndOwnedExport(): Promise<void> {
  if (!shell || !inspector) throw new Error('desktop Inspector/CDP 未连接');
  stage('最小窗口键盘可达、交付导出与原生预览保持');
  const before = await nativeCanvasSnapshot();
  const dimensions = await inspector.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const win=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const size=win.getSize();const min=win.getMinimumSize();win.setSize(...min);return {size,min,actual:win.getSize()}})()`);
  await waitFor('窗口达到产品最小尺寸', () => nativeCanvasSnapshot(), (value: any) => value.bounds.width >= dimensions.min[0] && value.bounds.height >= dimensions.min[1], 10000);
  await shell.evaluate(`document.querySelector('#settings-open').click()`);
  await waitFor('窄窗口 settings dialog 可操作', () => shell!.evaluate(`Boolean(document.querySelector('#settings-panel')?.open&&!document.querySelector('#settings-close')?.disabled)`), Boolean, 10000);
  await shell.evaluate(`document.querySelector('#settings-close').focus()`);
  await shell.call('Input.dispatchKeyEvent', { type:'rawKeyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9, nativeVirtualKeyCode:9 });
  const focus = await shell.evaluate(`({inside:document.querySelector('#settings-panel')?.contains(document.activeElement),tag:document.activeElement?.tagName,id:document.activeElement?.id,disabled:document.activeElement?.disabled})`);
  check('最小窗口下设置模态 Tab 焦点仍在可操作控件内', Boolean(focus.inside && !focus.disabled), { dimensions, focus });
  await shell.evaluate(`document.querySelector('#settings-close').click()`);
  await waitFor('窄窗口关闭设置 dialog', () => shell!.evaluate(`!document.querySelector('#settings-panel')?.open`), Boolean, 10000);
  await shell.evaluate(`document.querySelector('#delivery-workbench-open').click()`);
  await waitFor('交付面板打开', () => shell!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), Boolean, 10000);
  await shell.evaluate(`document.querySelector('[data-delivery-tab="review"]').click()`);
  await waitFor('备份导出按钮可操作', () => shell!.evaluate(`Boolean(!document.querySelector('#delivery-export-backup')?.disabled)`), Boolean, 10000);
  const exportPath = path.join(runRoot, 'D15 隔离备份.zip');
  await inspector.evaluate(`globalThis.__d15DialogPlan.saves.push({canceled:false,filePath:${JSON.stringify(exportPath)}})`);
  await shell.evaluate(`document.querySelector('#delivery-export-backup').click()`);
  const zipSize = await waitFor('D15 正常 UI backup 导出完成', async () => stat(exportPath).then(value => value.size, () => 0), value => value > 100, 120000);
  const zipHeader = await readFile(exportPath).then(value => value.subarray(0,4).toString('hex'));
  const exportMessage = await shell.evaluate(`document.querySelector('#delivery-package-message')?.textContent||''`);
  check('真实交付 UI 导出有效 ZIP 并完成冻结物化', Boolean(zipHeader.startsWith('504b') && /导出完成/.test(exportMessage)), { exportPath, zipSize, zipHeader, exportMessage, dialogAudit: await inspector.evaluate('globalThis.__d15DialogPlan.audit.slice(-1)') });
  await shell.evaluate(`document.querySelector('#delivery-close').click()`);
  await waitFor('备份导出后交付面板关闭', () => shell!.evaluate(`!document.querySelector('#delivery-panel')?.open`), Boolean, 10000);
  await shell.evaluate(`document.querySelector('#delivery-workbench-open').click()`);
  await waitFor('通过正常工作台入口重新打开原型导出面板', () => shell!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open&&!document.querySelector('#delivery-prototype-view')?.hidden)`), Boolean, 10000);
  await waitFor('原型选择项加载且预检按钮可用', () => shell!.evaluate(`({disabled:document.querySelector('#delivery-inspect-prototype')?.disabled,revision:document.querySelector('#delivery-revision')?.value,entry:document.querySelector('#delivery-entry')?.value,scenario:document.querySelector('#delivery-scenario')?.value})`), (value: any) => value.disabled === false && Boolean(value.revision && value.entry), 20000);
  await shell.evaluate(`document.querySelector('#delivery-platform').value='both';document.querySelector('#delivery-platform').dispatchEvent(new Event('change',{bubbles:true}))`);
  await waitFor('双平台选项更新结束后预检按钮重新可用', () => shell!.evaluate(`!document.querySelector('#delivery-inspect-prototype')?.disabled`), Boolean, 20000);
  await shell.evaluate(`document.querySelector('#delivery-inspect-prototype').click()`);
  const preflight = await waitFor('双平台原型依赖预检完成', () => shell!.evaluate(`({text:document.querySelector('#delivery-prototype-context')?.textContent||'',disabled:document.querySelector('#delivery-export-prototype')?.disabled,diagnostics:document.querySelector('#delivery-prototype-diagnostics')?.textContent||''})`), (value: any) => value.disabled === false || /预检发现/.test(value.text), 30000);
  const prototypePath = path.join(runRoot, 'D15 双平台原型.zip');
  if (preflight.disabled === false) {
    await inspector.evaluate(`globalThis.__d15DialogPlan.saves.push({canceled:false,filePath:${JSON.stringify(prototypePath)}})`);
    await shell.evaluate(`document.querySelector('#delivery-export-prototype').click()`);
    const prototypeSize = await waitFor('原型导出物 ZIP 落盘', () => stat(prototypePath).then(value => value.size, () => 0), value => value > 1024, 120000);
    const prototypeResult = await waitFor('原型导出 UI 显示完成', () => shell!.evaluate(`document.querySelector('#delivery-prototype-result')?.textContent||''`), value => /导出完成/.test(String(value)), 20000);
    const materializationDiagnostics = await serviceCall('workspace_get_diagnostics', { workspaceId });
    const journalState = await inspector.evaluate(`(()=>{const {app}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const fs=process.getBuiltinModule('node:fs');const paths=process.getBuiltinModule('node:path');const dir=app.getPath('userData');const prefix='owned-materializations.'+process.pid+'.';const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(name=>name.startsWith(prefix)&&name.endsWith('.json')):[];const entries=files.flatMap(name=>{try{return JSON.parse(fs.readFileSync(paths.join(dir,name),'utf8')).entries||[]}catch{return [{invalid:true}]}});return {ownerPid:process.pid,files,entryCount:entries.length,invalid:entries.some(entry=>entry.invalid),roots:entries.map(entry=>({root:entry.root,exists:fs.existsSync(entry.root)}))}})()`);
    check('正常原型导出 ZIP 完成且本 desktop PID 的 owned journal/暂存根已清空', Boolean(prototypeSize > 1024 && /导出完成/.test(prototypeResult) && journalState.ownerPid === desktop?.pid && journalState.entryCount === 0 && journalState.invalid === false && journalState.roots.every((item: any) => item.exists === false) && Array.isArray(materializationDiagnostics.diagnostics)), { prototypePath, prototypeSize, prototypeResult, journalState, diagnostics: materializationDiagnostics.diagnostics });
  } else {
    check('原型依赖预检通过后允许导出', false, preflight);
  }
  await shell.evaluate(`document.querySelector('#delivery-close').click()`);
  await waitFor('交付 modal 关闭', () => shell!.evaluate(`!document.querySelector('#delivery-panel')?.open`), Boolean, 10000);
  await inspector.evaluate(`(()=>{const {BrowserWindow}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root,'package.json'))})('electron');const win=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(win)win.setSize(...${JSON.stringify(dimensions.size)});return true})()`);
  const after = await nativeCanvasSnapshot();
  const previewState = await shell.evaluate('window.stonemarkDesktop.previewState()');
  const restoredBounds = await waitFor('恢复原窗口尺寸后 native bounds 稳定', () => nativeCanvasSnapshot(), (value: any) => value.bounds.width === dimensions.size[0] && value.bounds.height === dimensions.size[1] && value.boundsOfView?.width === before.boundsOfView?.width && value.boundsOfView?.height === before.boundsOfView?.height, 10000);
  check('设置与导出对话框收合且恢复窗口尺寸后保留 workspace 与 preview 页面现场', Boolean(previewState.workspaceId === workspaceId && restoredBounds.webContentsId === before.webContentsId && restoredBounds.url === before.url), { before, afterNarrow: after, restoredBounds, previewState });
}
async function exerciseNormalQuitKeepsService(): Promise<void> {
  if (!shell || !desktop) throw new Error('desktop 未运行');
  stage('正常关闭 desktop 后 service 继续可读并由 QA 精确清理');
  const before = await serviceCall('service_get_status');
  const child = desktop;
  const closed = Promise.race([once(child, 'close').then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15000))]);
  const closeRequest = shell.call('Browser.close').catch(() => undefined);
  shell.close(); shell = undefined;
  inspector?.close(); inspector = undefined;
  await Promise.race([closeRequest, new Promise(resolve => setTimeout(resolve, 1000))]);
  const exited = await closed;
  desktop = undefined;
  const processRecord = report.processes.find((entry: any) => entry.pid === child.pid);
  if (processRecord) processRecord.cleanup = child.exitCode === 0 ? '正常 Browser.close 退出' : 'close 等待结束';
  let after: any = null;
  try { after = await serviceCall('service_get_status'); } catch { after = null; }
  check('正常退出 desktop 后共享 service 仍能响应', Boolean((exited || child.exitCode === 0) && after?.ready && after.instanceId === before.instanceId && after.pid === before.pid), { closeEventObserved: exited, exitCode: child.exitCode, before: { instanceId: before.instanceId, pid: before.pid }, after: after && { instanceId: after.instanceId, pid: after.pid } });
}
async function cleanupOwnedServices(): Promise<void> {
  const results: any[] = [];
  const seen = new Set<string>();
  for (const ownedService of [...ownedServiceInstances].reverse()) {
    const key = `${ownedService.pipe}:${ownedService.instanceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let status: any;
    try {
      controlKey = (await readFile(controlKeyFile, 'utf8')).trim();
      if (!/^[a-f0-9]{64}$/i.test(controlKey)) throw new Error('本轮 service key 格式异常');
      status = await requestWorkspaceTransport(ownedService.pipe, { method: 'service_get_status' }, 5000);
    } catch (error) {
      let actualPath = '';
      try { actualPath = await serviceExecutablePath(ownedService.pid); } catch { /* PID 已退出 */ }
      if (actualPath && path.resolve(actualPath).toLocaleLowerCase('en-US') === path.resolve(ownedService.executablePath).toLocaleLowerCase('en-US') && path.resolve(actualPath).toLocaleLowerCase('en-US') === path.resolve(path.join(packageDir, 'StoneMark.exe')).toLocaleLowerCase('en-US')) {
        const stopped = await stopOwnedServiceByVerifiedPath(ownedService.pid);
        results.push({ endpoint: ownedService.pipe, instanceId: ownedService.instanceId, pid: ownedService.pid, executablePath: actualPath, result: stopped.stopped ? 'endpoint失联后按已登记PID和固定包路径清理本轮service' : 'endpoint失联，停止未确认' });
      } else {
        results.push({ endpoint: ownedService.pipe, instanceId: ownedService.instanceId, pid: ownedService.pid, executablePath: actualPath || null, result: actualPath ? '拒绝清理：当前PID路径不符' : '服务进程已退出', message: scrub(error instanceof Error ? error.message : '未知错误') });
      }
      continue;
    }
    if (status.instanceId !== ownedService.instanceId || status.pid !== ownedService.pid) {
      results.push({ endpoint: ownedService.pipe, instanceId: ownedService.instanceId, pid: ownedService.pid, result: '拒绝清理：当前 endpoint 实例身份不同', currentInstanceId: status.instanceId, currentPid: status.pid });
      continue;
    }
    const actualPath = await serviceExecutablePath(status.pid);
    const expectedPath = path.join(packageDir, 'StoneMark.exe');
    if (path.resolve(actualPath).toLocaleLowerCase('en-US') !== path.resolve(expectedPath).toLocaleLowerCase('en-US')) {
      results.push({ endpoint: ownedService.pipe, instanceId: status.instanceId, pid: status.pid, result: '拒绝清理：executable path 不匹配', actualPath });
      continue;
    }
    const stopped = await stopOwnedServiceByVerifiedPath(status.pid);
    results.push({ endpoint: ownedService.pipe, instanceId: status.instanceId, pid: status.pid, executablePath: actualPath, result: stopped.stopped ? '已停止本轮 owned service' : '停止命令未确认成功' });
  }
  report.serviceCleanup = results;
}
async function main(): Promise<void> {
  await mkdir(runRoot, { recursive: true }); await persist();
  if (process.argv.includes('--plan-only')) { report.notes.push('计划模式：未启动服务、桌面或 GUI；尚未宣称 D15 通过。'); await persist(); process.stdout.write(`D15 计划报告：${reportPath}\n`); return; }
  stage('验证固定包清单与静态 UI 资源');
  const rootReal = await realpath(packageRoot); const artifactsReal = await realpath(artifacts); const rel = path.relative(artifactsReal, rootReal);
  if (path.isAbsolute(rel) || rel.startsWith('..')) throw new Error('D15 packageRoot 实际路径越出 artifacts');
  const manifestPath = path.join(packageRoot, 'package-manifest.json'); const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const assets = ['StoneMark.exe','resources/app/src/desktop/shell.html','resources/app/src/desktop/renderer.js','resources/app/src/desktop/settings-panel.js','resources/app/src/desktop/preload.cjs','resources/app/dist/desktop/main.js','StoneMark-Service.cmd'];
  const assetHashes: Record<string,string> = {};
  for (const name of assets) { const data = await readFile(path.join(packageDir, name)); assetHashes[name] = createHash('sha256').update(data).digest('hex'); }
  check('D15 固定包具有设置 UI/preload/main/service 实际加载文件', assets.every(name => assetHashes[name]), { packageRoot, createdAt: manifest.createdAt, assetHashes });
  await cp(path.join(root, 'samples', 'orders-r18'), fixture, { recursive: true });
  await writeFile(path.join(fixture, 'shared', 'd15-unregistered.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>D15 未登记路由</title></head><body><h1>D15 未登记测试页面</h1></body></html>', 'utf8');
  await mkdir(profile, { recursive: true }); await mkdir(dataDirectory, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: dataDirectory, ELECTRON_DISABLE_GPU: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  cdpPort = await reservePort(); inspectorPort = await reservePort();
  stage('通过真实桌面正常入口启动并验证自动 service bootstrap');
  desktop = startOwned(appPath, [`--inspect=127.0.0.1:${inspectorPort}`, '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`], env, true);
  const rows = await waitFor('shell CDP target', () => targets(cdpPort), value => value.some(item => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html')), 45000);
  shell = await Cdp.connect(rows.find(item => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html'))!.webSocketDebuggerUrl); await shell.call('Runtime.enable'); await shell.call('Page.enable');
  await waitFor('D15 preload 正常就绪', () => shell!.evaluate(`document.readyState==='complete'&&Boolean(window.stonemarkDesktop?.getServiceStatus)&&Boolean(window.stonemarkDesktop?.getWorkspaceSettings)&&Boolean(window.stonemarkDesktop?.saveWorkspaceSettings)`), Boolean, 45000);
  const inspectRows = await waitFor('main inspector ready', () => targets(inspectorPort), value => value.length > 0, 15000); inspector = await Cdp.connect(inspectRows[0].webSocketDebuggerUrl); await inspector.call('Runtime.enable');
  const serviceStatus = await waitFor('桌面 bootstrap service ready', () => shell!.evaluate('window.stonemarkDesktop.getServiceStatus()'), (value: any) => value?.ready === true && Boolean(value.instanceId), 30000);
  const key = (await readFile(controlKeyFile, 'utf8')).trim(); if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('隔离 service management key 格式错误'); controlKey = key;
  const serviceReady = await waitFor('isolated service management handshake', () => serviceCall('service_get_status'), (value: any) => value?.ready === true, 20000);
  servicePid = serviceReady.pid;
  ownedServiceInstances.push({ pipe, pid: serviceReady.pid, instanceId: serviceReady.instanceId, executablePath: await serviceExecutablePath(serviceReady.pid) });
  report.bootstrap = { instanceId: serviceStatus.instanceId, pid: serviceReady.pid, protocolVersion: serviceReady.protocolVersion, serviceVersion: serviceReady.serviceVersion };
  check('无预置 service 时桌面自动启动并连接隔离实例', Boolean(serviceStatus.ready && serviceReady.ready && serviceStatus.instanceId === serviceReady.instanceId && serviceReady.protocolVersion === 1), { desktop: serviceStatus, service: { ...serviceReady, controlKey: undefined }, servicePid });
  const mainCtx = createHash('sha256').update(path.join(root, 'package.json')).digest('hex');
  await inspector.evaluate(`(()=>{
    const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});
    const {dialog,app}=req('electron');
    const state=globalThis.__d15DialogPlan={opens:[{canceled:false,filePaths:[${JSON.stringify(fixture)}]}],saves:[],audit:[]};
    dialog.showSaveDialog=async(...args)=>{const value=state.saves.shift();state.audit.push({kind:'save',title:args[1]?.title,selected:Boolean(value)});return value||{canceled:true,filePath:''}};
    dialog.showOpenDialog=async(...args)=>{const value=state.opens.shift();state.audit.push({kind:'open',title:args[1]?.title,selected:Boolean(value)});return value||{canceled:true,filePaths:[]}};
    return {appPath:app.getAppPath(),cwd:${JSON.stringify(mainCtx)},chooser:'受控返回本轮fixture目录'};
  })()`);
  stage('从正常项目入口打开 fixture 并检查默认设置和设置面板');
  await shell.call('Page.bringToFront'); await shell.call('Input.dispatchKeyEvent', { type:'rawKeyDown', key:'o', code:'KeyO', modifiers:2, windowsVirtualKeyCode:79, nativeVirtualKeyCode:79 }); await shell.call('Input.dispatchKeyEvent', { type:'keyUp', key:'o', code:'KeyO', modifiers:2, windowsVirtualKeyCode:79, nativeVirtualKeyCode:79 });
  await waitFor('项目选择对话框', () => shell!.evaluate(`Boolean(document.querySelector('#project-panel')?.open&&document.querySelector('[data-action="open"]'))`), Boolean, 10000); await shell.evaluate(`document.querySelector('[data-action="open"]').click()`);
  await waitFor('正常入口 fixture workbench', () => shell!.evaluate(`!document.querySelector('#workbench')?.hidden&&document.querySelector('#project-location')?.textContent.includes(${JSON.stringify(fixture)})`), Boolean, 45000);
  const preview = await waitFor('初始画布由当前默认策略加载', () => shell!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => Boolean(value?.workspaceId && value.revisionId && value.pageId), 30000); workspaceId = preview.workspaceId;
  const shellShot = await shell.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const shellShotPath = path.join(runRoot, 'd15-shell-workbench.png'); await writeFile(shellShotPath, Buffer.from(shellShot.data, 'base64')); report.screenshots.push(shellShotPath);
  await captureNativeScreenshot('d15-native-initial-preview.png');
  const settings = await shell.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  check('默认设置、当前预览与工作区归属一致', Boolean(settings.workspaceId === workspaceId && preview.workspaceId === workspaceId && settings.settings && settings.settings.network?.allowedOrigins?.length === 0), { preview, settings });
  await shell.evaluate(`document.querySelector('#settings-open').click()`);
  await waitFor('workbench 设置面板打开并加载', () => shell!.evaluate(`Boolean(document.querySelector('#settings-panel')?.open&&!document.querySelector('#settings-form')?.hidden&&!document.querySelector('#settings-save')?.disabled)`), Boolean, 15000);
  const initialSettingsUi = await shell.evaluate(`({open:document.querySelector('#settings-panel')?.open,entry:document.querySelector('#settings-entry')?.value,scenario:document.querySelector('#settings-scenario')?.value,viewport:document.querySelector('#settings-viewport')?.value,service:document.querySelector('#settings-service')?.textContent})`);
  check('工作区设置通过正常 UI 可达且显示 service 状态', Boolean(initialSettingsUi.open && initialSettingsUi.service?.includes('已就绪')), initialSettingsUi);
  stage('执行设置 CAS、默认继承/明确无场景、视口会话隔离');
  const baselineSettings = await shell.evaluate('window.stonemarkDesktop.getWorkspaceSettings()'); const beforeViewport = await nativeCanvasSnapshot();
  await shell.evaluate(`(()=>{document.querySelector('#settings-entry').value='orders.list';document.querySelector('#settings-scenario').value='__none__';document.querySelector('#settings-viewport').value='custom';document.querySelector('#settings-width').value='1120';document.querySelector('#settings-height').value='760';document.querySelector('#settings-zoom').value='100';document.querySelector('#settings-origins').value='';document.querySelector('#settings-save').click()})()`);
  const savedUi = await waitFor('设置保存完成', () => shell!.evaluate(`document.querySelector('#settings-status')?.textContent||''`), text => /已保存|保存成功/.test(String(text)), 15000).catch(async () => await shell!.evaluate(`({status:document.querySelector('#settings-status')?.textContent,entry:document.querySelector('#settings-entry')?.value,scenario:document.querySelector('#settings-scenario')?.value}`));
  const savedSettings = await waitFor('D15 persisted settings updated', () => shell!.evaluate('window.stonemarkDesktop.getWorkspaceSettings()'), (value: any) => value?.version > (baselineSettings.version ?? 0), 15000);
  const afterViewport = await nativeCanvasSnapshot();
  check('保存默认视口/入口/无场景配置不改变当前预览 bounds', Boolean(savedSettings.settings.defaultEntryPageId === 'orders.list' && savedSettings.settings.defaultScenarioId === null && savedSettings.settings.viewport.width === 1120 && beforeViewport.boundsOfView?.width === afterViewport.boundsOfView?.width && beforeViewport.boundsOfView?.height === afterViewport.boundsOfView?.height), { savedUi, savedSettings, beforeViewport, afterViewport });
  const casResult = await shell.evaluate(`(async()=>{try{await window.stonemarkDesktop.saveWorkspaceSettings({settings:${JSON.stringify(baselineSettings.settings)},expectedVersion:${baselineSettings.version}},${JSON.stringify(workspaceId)});return {accepted:true}}catch(error){return {accepted:false,message:String(error.message||error)}}})()`);
  check('过期 settings CAS 拒绝且 UI 可显式刷新后保留最新值', casResult.accepted === false, { casResult, expectedVersion: baselineSettings.version, latestVersion: savedSettings.version });
  const invalidOrigins = ['https://user:pass@example.test','https://example.test/path','https://example.test/?q=1','https://*.example.test'];
  const invalidOriginResults = [];
  for (const origin of invalidOrigins) {
    try {
      await saveSettings({ ...savedSettings.settings, network: { allowedOrigins: [origin] } }, savedSettings.version);
      invalidOriginResults.push({ origin, accepted: true });
    } catch (error) {
      invalidOriginResults.push({ origin, accepted: false, message: error instanceof Error ? error.message : '拒绝' });
    }
  }
  check('设置校验拒绝含凭据、路径、查询或通配符的 origin', invalidOriginResults.every((item: any) => item.accepted === false), invalidOriginResults);
  const resolvedDefaults = await shell.evaluate(`window.stonemarkDesktop.resolvePreviewDefaults({revisionId:${JSON.stringify(preview.revisionId)}})`);
  const explicitNoScenario = await shell.evaluate(`window.stonemarkDesktop.resolvePreviewDefaults({revisionId:${JSON.stringify(preview.revisionId)},entryPageId:null,scenarioId:null})`);
  check('普通默认解析采用保存的入口与无场景，明确 null 不被迟到默认值覆盖', Boolean(resolvedDefaults.workspaceId === workspaceId && resolvedDefaults.entryPageId === 'orders.list' && resolvedDefaults.scenarioId === null && explicitNoScenario.scenarioId === null && explicitNoScenario.entryPageId === 'orders.list'), { resolvedDefaults, explicitNoScenario });
  const inheritedSettings = { ...savedSettings.settings, defaultEntryPageId: undefined, defaultScenarioId: undefined };
  const inherited = await saveSettings(inheritedSettings, savedSettings.version);
  const inheritedDefaults = await shell.evaluate(`window.stonemarkDesktop.resolvePreviewDefaults({revisionId:${JSON.stringify(preview.revisionId)}})`);
  check('默认入口与场景的 inherit 会回落到当前冻结项目定义', Boolean(inherited.workspaceId === workspaceId && inherited.settings.defaultEntryPageId === undefined && inherited.settings.defaultScenarioId === undefined && inheritedDefaults.entryPageId === 'orders.list' && inheritedDefaults.scenarioId === 'review-failure'), { inherited, inheritedDefaults });
  const explicitScenarioSettings = { ...inherited.settings, defaultEntryPageId: 'orders.list', defaultScenarioId: 'review-success' };
  const explicitScenario = await saveSettings(explicitScenarioSettings, inherited.version);
  const resolvedScenario = await shell.evaluate(`window.stonemarkDesktop.resolvePreviewDefaults({revisionId:${JSON.stringify(preview.revisionId)}})`);
  check('有效场景 ID 可持久化并用于后续默认解析', Boolean(explicitScenario.settings.defaultScenarioId === 'review-success' && resolvedScenario.scenarioId === 'review-success'), { explicitScenario, resolvedScenario });
  await shell.evaluate(`document.querySelector('#settings-reload').click()`);
  await waitFor('显式 reload 后入口场景设置回填', () => shell!.evaluate(`({entry:document.querySelector('#settings-entry')?.value,scenario:document.querySelector('#settings-scenario')?.value,status:document.querySelector('#settings-status')?.textContent||''})`), (value: any) => value.entry === 'orders.list' && value.scenario === 'review-success', 12000);
  await shell.evaluate(`document.querySelector('#settings-close').click()`);
  await waitFor('设置对话框关闭', () => shell!.evaluate(`!document.querySelector('#settings-panel')?.open`), Boolean, 10000);
  await exerciseNarrowKeyboardAndOwnedExport();
  await exerciseNetworkPolicy();
  await exerciseSharedDesktopAndService();
  await exercisePreviewCrashRecovery();
  await exerciseNullPageRecovery();
  await exerciseNormalQuitKeepsService();
  const remaining = owned.filter(child => child.exitCode === null).map(child => ({ pid: child.pid, command: child.spawnfile }));
  check('本轮启动的 desktop 子进程全部退出', remaining.length === 0, { remaining });
  report.status = report.checks.every((item: any) => item.passed === true) ? 'passed' : 'failed';
  report.packageManifest = { path: path.join(packageRoot, 'package-manifest.json'), sha256: createHash('sha256').update(await readFile(path.join(packageRoot, 'package-manifest.json'))).digest('hex'), assets: assetHashes };
  await persist(); process.stdout.write(`D15 验收准备报告：${reportPath}\n`);
}

try {
  await main();
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.stack || error.message : '未知错误';
  process.exitCode = 1;
  await persist();
} finally {
  shell?.close();
  inspector?.close();
  for (const server of servers) await new Promise<void>(resolve => server.close(() => resolve()));
  for (const child of [...owned].reverse()) {
    try { await stopOwned(child); } catch { /* 仅停止本脚本拥有的桌面 */ }
  }
  try { await cleanupOwnedServices(); }
  catch (error) { report.serviceCleanupError = scrub(error instanceof Error ? error.message : '未知清理错误'); }
  report.outputs = Object.fromEntries(owned.map(child => [String(child.pid), outputs.get(child) || []]));
  await persist();
}
