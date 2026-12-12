import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

/** D16 installed-app验收器。默认只做输入预检和计划记录；只有显式传 --go 才进入隔离安装生命周期。 */
if (process.platform !== 'win32') throw new Error('D16 成品验收仅支持 Windows x64。');

const root = process.cwd();
const artifactsRoot = path.join(root, '.artifacts');
const d16Root = path.join(artifactsRoot, 'd16');
const runId = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${process.pid}-${randomUUID().slice(0, 8)}`;
const runRoot = path.join(d16Root, `run-${runId}`);
const reportPath = path.join(runRoot, 'verification.json');
const consoleLogPath = path.join(runRoot, 'verification-console.log');
const oldInstaller = readArgument('--old-installer');
const newInstaller = readArgument('--new-installer');
const oldUnpacked = readArgument('--old-unpacked') ?? path.join(d16Root, 'old-unpacked');
const newUnpacked = readArgument('--new-unpacked') ?? path.join(d16Root, 'new-unpacked');
const oldManifestSha = readArgument('--old-manifest-sha') ?? '0da6c6692e0ba3bc0fd8c3aa7d81f7f4cad20ef6b0a4b156f3b56d524cbbb027';
const expectedNewManifestSha = readArgument('--new-manifest-sha') ?? '37f60aedfd1f2c5ca6ec1100a17060322f447bb11aa23d81e4053821b63f2243';
const expectedSourceInventorySha = readArgument('--source-inventory-sha') ?? '5d934f18fc397e8324815926429244addaa3ed646434a16569da09f3864adf94';
const expectedOldInstallerSha = readArgument('--old-installer-sha') ?? '8fc5a6299c0b0817723bcf2588f8e1d6f05873b59af60506b83f48f327230c55';
const expectedOldExeSha = readArgument('--old-exe-sha') ?? 'dd63c6a4c6822485910e08eb46acfbffb73a9d4580faafa409942eaa256902c4';
const isolationRoot = path.join(runRoot, '隔离 安装目录');
const oldInstallDir = path.join(isolationRoot, '旧版本 StoneMark 0.1.0');
const newInstallDir = path.join(isolationRoot, '升级后 StoneMark 0.2.0');
const userData = path.join(runRoot, 'user data');
const serviceData = path.join(runRoot, 'service data');
const sourceA = path.join(runRoot, '项目 甲 中文');
const sourceB = path.join(runRoot, '项目 乙 中文');
const pipe = `\\\\.\\pipe\\stonemark-d16-${runId}`;
const servicePipe = pipe;
const hoverFixtureHtml = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>D16悬停快取证</title><style>body{font:16px sans-serif;padding:40px}.trigger{display:block}.menu{display:none;padding:20px;background:#e7f3ec}.trigger:hover+.menu{display:block}.row{padding:24px;background:#dce7df}</style><button class="trigger">悬停打开操作菜单</button><div class="menu" id="menu">菜单项：快捷取证目标</div><button class="row" id="target">需要重新定位的目标区域</button><label>恢复输入<input id="d16-recovery-input"></label></html>';
let activeWorkspaceSource = sourceA;

type Check = { name: string; status: 'passed' | 'failed' | 'pending'; detail?: unknown };
type Stage = { name: string; at: string; detail?: unknown };
const plannedCases = [
  '封存 0.1.0 installer/unpacked SHA、package manifest、appId 和版本核验。',
  '0.1.0 安装到本轮唯一中文空格隔离路径；导入两个项目并保存工作区资料，关闭 GUI 后确认 MCP service 仍 ready。',
  '0.2.0 原位升级；核验 installer idle-service maintenance helper、最终 exe/version、recent/workspace ID、默认值、证据、flow、baseline 和实际文件 hash。',
  '升级后 restart 与 uninstall；确认程序文件、HKCU 安装登记与本轮快捷方式移除，source/.stonemark、userData、serviceData 仍保留。',
  '运行中 MCP/活动 attempt 阻止安装；相邻前缀目录和非本轮 PID/instance/exe 保持存活。',
  'installed-app F01–F10：导入/导航/场景/视口/证据/重定位/反馈批次/可信录制与回放/修订与基线/MCP九工具/ZIP导入导出/设置和恢复。',
  '原生与 DOM 画布截图、740×520 键盘入口、性能时长、renderer crash/current-page/query/hash 恢复、finally 按 pipe+instance+pid+exe 清理。',
];
const report = {
  runId, status: 'pending' as 'pending' | 'passed' | 'failed', stage: '输入预检', reportPath, consoleLogPath,
  platform: process.platform, release: 'Windows x64', node: process.version,
  inputs: { oldInstaller, newInstaller, oldUnpacked, newUnpacked, oldManifestSha, expectedNewManifestSha, expectedSourceInventorySha, expectedOldInstallerSha, expectedOldExeSha } as Record<string, unknown>,
  isolation: { runRoot, oldInstallDir, newInstallDir, userData, serviceData, sourceA, sourceB, pipe },
  checks: [] as Check[], stages: [] as Stage[], screenshots: [] as string[], timings: [] as Array<Record<string, unknown>>, plannedCases,
  notes: [
    '本机实测只代表隔离 Windows 11 profile，不代表干净 OS；无 macOS 实机、签名或 VM。',
    '未通过installer、真实StoneMark安装、GUI、MCP或在线模型调用的case必须保持pending。',
    '宿主MCP配置使用隔离profile，只生成配置文本并校验实际路径；绝不编辑真实宿主配置。',
    'UI输入方式按阶段记录：项目首页、fixture滚动位置、文件选择准备及少数回放/恢复控件使用DOM自动化；悬停取证、快捷取证快捷键、恢复表单输入、录制跨页操作、重定位候选、设置选择/保存、merge和原型tuple选择使用trusted鼠标/键盘输入。DOM触发不计作可信录制或鼠标输入。',
    '原生文件选择器由本轮 main Inspector 注入的隔离路径队列驱动；不冒称操作了操作系统文件选择窗口。',
  ],
};

function readArgument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index >= 0) return process.argv[index + 1];
  const prefix = `${name}=`;
  return process.argv.find(value => value.startsWith(prefix))?.slice(prefix.length);
}
function recordStage(name: string, detail?: unknown): void {
  report.stage = name;
  report.stages.push({ name, at: new Date().toISOString(), ...(detail === undefined ? {} : { detail }) });
  const line = `[${new Date().toISOString()}] 阶段：${name}\n`;
  process.stdout.write(line);
  appendFileSync(consoleLogPath, line, 'utf8');
}
function addCheck(name: string, passed: boolean, detail?: unknown): void {
  recordCheck(name, passed, detail);
  if (!passed) throw new Error(`D16 预检失败：${name}`);
}
function recordCheck(name: string, passed: boolean, detail?: unknown): void {
  report.checks.push({ name, status: passed ? 'passed' : 'failed', ...(detail === undefined ? {} : { detail }) });
}
async function persist(): Promise<void> {
  await mkdir(runRoot, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
}
async function hashFile(file: string): Promise<string> {
  const bytes = await readFile(file);
  return createHash('sha256').update(bytes).digest('hex');
}
function within(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}
function powershellUtf8(script: string): string {
  return `$utf8 = New-Object System.Text.UTF8Encoding; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8; ${script}`;
}
async function verifyArtifact(input: string | undefined, label: string): Promise<{ path: string; sha256: string; size: number }> {
  if (!input) throw new Error(`缺少 ${label} 参数。`);
  const resolved = await realpath(path.resolve(input));
  if (!within(artifactsRoot, resolved)) throw new Error(`${label} 必须位于本项目 .artifacts 下：${resolved}`);
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error(`${label} 必须是文件：${resolved}`);
  return { path: resolved, sha256: await hashFile(resolved), size: info.size };
}
async function verifyUnpacked(directory: string, label: string): Promise<any> {
  const resolved = await realpath(path.resolve(directory));
  if (!within(d16Root, resolved)) throw new Error(`${label} unpacked 输入必须位于 .artifacts/d16 下：${resolved}`);
  const manifestCandidates = [resolved, path.dirname(resolved), path.dirname(path.dirname(resolved)), path.dirname(path.dirname(path.dirname(resolved)))].flatMap(parent => ['build-manifest.json', 'package-manifest.json', 'release-manifest.json'].map(name => path.join(parent, name)));
  let manifestPath = '';
  for (const candidate of manifestCandidates) {
    try { await stat(candidate); manifestPath = candidate; break; } catch { /* search only known ancestors */ }
  }
  if (!manifestPath) throw new Error(`${label} build-manifest.json 或 package-manifest.json 未在输入目录及其三层父目录中找到。`);
  const oldPayload = /^0\.1(?:\.|$)/u.test(label);
  const appCandidates = oldPayload
    ? [path.join(resolved, 'StoneMark.exe'), path.join(resolved, 'StoneMark-win32-x64', 'StoneMark.exe')]
    : [path.join(resolved, 'StoneMark.exe'), path.join(resolved, 'StoneMark-win32-x64', 'StoneMark.exe'), path.join(resolved, 'StoneMark.exe'), path.join(resolved, 'StoneMark-win32-x64', 'StoneMark.exe')];
  let appPath = '';
  for (const candidate of appCandidates) {
    try { await stat(candidate); appPath = candidate; break; } catch { /* try nested app directory */ }
  }
  if (!appPath) throw new Error(`${label} StoneMark.exe 或兼容的 StoneMark.exe 不在输入目录约定位置。`);
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const exe = await readFile(appPath);
  return {
    directory: resolved,
    manifestPath,
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    manifest,
    exePath: appPath,
    exeSha256: createHash('sha256').update(exe).digest('hex'),
    exeBytes: exe.byteLength,
    label,
  };
}
async function verifyInputs(): Promise<void> {
  recordStage('核验发行输入与固定旧版本');
  const harnessPath = path.join(root, 'scripts', 'verify-d16-windows.ts');
  const snapshotPath = path.join(root, 'scripts', 'd16-read-logical-snapshot.mjs');
  const harnessEvidence = {
    scriptPath: harnessPath,
    scriptSha256: await hashFile(harnessPath),
    logicalSnapshotHelperPath: snapshotPath,
    logicalSnapshotHelperSha256: await hashFile(snapshotPath),
  };
  const oldInstallerInfo = await verifyArtifact(oldInstaller, '旧版 0.1.0 installer');
  const newInstallerInfo = await verifyArtifact(newInstaller, '新版 0.2.0 installer');
  const old = await verifyUnpacked(oldUnpacked!, '0.1.0');
  const next = await verifyUnpacked(newUnpacked!, '0.2.0');
  const isReleaseManifest = path.basename(next.manifestPath).toLowerCase() === 'release-manifest.json';
  if (isReleaseManifest) addCheck('0.2 release-manifest SHA 与最终冻结清单一致', next.manifestSha256.toLowerCase() === expectedNewManifestSha.toLowerCase(), { expected: expectedNewManifestSha, actual: next.manifestSha256, manifestPath: next.manifestPath });
  addCheck('0.1 baseline build-manifest 匹配冻结 SHA', old.manifestSha256.toLowerCase() === oldManifestSha.toLowerCase(), { expected: oldManifestSha, actual: old.manifestSha256, manifestPath: old.manifestPath });
  addCheck('0.1 installer SHA 与builder记录一致', oldInstallerInfo.sha256.toLowerCase() === expectedOldInstallerSha.toLowerCase() && old.manifest.installer?.sha256?.toLowerCase() === expectedOldInstallerSha.toLowerCase(), { expected: expectedOldInstallerSha, actual: oldInstallerInfo.sha256, manifest: old.manifest.installer });
  addCheck('0.1 builder payload exe SHA 与已审核基线一致', old.exeSha256.toLowerCase() === expectedOldExeSha.toLowerCase() && old.manifest.payload?.stonemarkExeSha256?.toLowerCase() === expectedOldExeSha.toLowerCase(), { expected: expectedOldExeSha, actual: old.exeSha256, payload: old.manifest.payload });
  addCheck('0.1 build-manifest 引用冻结D15源manifest', old.manifest.sourceD15PackageManifestSha256 === '17c3324708192b948a0dd37c8c33d2df578d8c58ea57045a554b13949d55fd00', { sourceD15PackageManifestSha256: old.manifest.sourceD15PackageManifestSha256 });
  addCheck('0.1 build-manifest确认关键UI/runtime文件来自D15固定源码', old.manifest.allCriticalAppFilesMatchD15 === true && Array.isArray(old.manifest.criticalAppFiles) && old.manifest.criticalAppFiles.length >= 10 && old.manifest.criticalAppFiles.every((item: any) => item.matchesD15 === true), { allCriticalAppFilesMatchD15: old.manifest.allCriticalAppFilesMatchD15, criticalFileCount: old.manifest.criticalAppFiles?.length });
  const oldVersion = old.manifest.installer?.version ?? old.manifest.payload?.appVersion ?? old.manifest.version ?? old.manifest.packageVersion;
  const nextVersion = next.manifest.installer?.version ?? next.manifest.payload?.appVersion ?? next.manifest.version ?? next.manifest.packageVersion;
  const nextAppId = next.manifest.appId ?? next.manifest.build?.appId ?? next.manifest.installer?.appId;
  const expectedNextInstallerSha = next.manifest.installer?.sha256 ?? next.manifest.installerSha256;
  const expectedNextExeSha = next.manifest.payload?.stonemarkExeSha256 ?? next.manifest.builderPayloadExeSha256;
  addCheck('0.2 installer SHA 与最终清单一致', Boolean(expectedNextInstallerSha) && newInstallerInfo.sha256.toLowerCase() === String(expectedNextInstallerSha).toLowerCase(), { expected: expectedNextInstallerSha, actual: newInstallerInfo.sha256 });
  addCheck('0.2 builder payload exe SHA 与unpacked一致', Boolean(expectedNextExeSha) && next.exeSha256.toLowerCase() === String(expectedNextExeSha).toLowerCase(), { payload: expectedNextExeSha, unpacked: next.exeSha256 });
  if (isReleaseManifest) {
    const critical = next.manifest.criticalFiles;
    const settings = Array.isArray(critical) ? critical.find((item: any) => item.path === 'resources/app/src/desktop/settings-panel.js') : null;
    addCheck('0.2 最终清单critical文件均匹配且含预期settings-panel SHA', Array.isArray(critical) && critical.length >= 10 && critical.every((item: any) => item.matches === true && item.packageSha256 === item.builderSha256) && settings?.packageSha256 === 'dde7995729367a31eb16df30b02a787b716bb9567ca8ffcd142b21be3ed16a68', { criticalCount: critical?.length, settingsFile: settings });
    addCheck('0.2 最终清单版本、appId及源码inventory SHA正确', next.manifest.version === '0.2.0' && next.manifest.appId === 'com.stonemark.desktop' && next.manifest.sourceInventorySha256 === expectedSourceInventorySha, { version: next.manifest.version, appId: next.manifest.appId, sourceInventorySha256: next.manifest.sourceInventorySha256, expectedSourceInventorySha });
  } else {
    throw new Error('0.2必须提供已封存release-manifest.json；停止运行，避免跳过最终发行清单校验。');
  }
  addCheck('unpacked输入版本正确，installer appId 可在安装后复核', String(oldVersion) === '0.1.0' && String(nextVersion) === '0.2.0' && (!nextAppId || String(nextAppId) === 'com.stonemark.desktop'), { old: { version: oldVersion, sourcePackageManifestSha: old.manifest.sourceD15PackageManifestSha256 }, next: { version: nextVersion, appId: nextAppId ?? '需安装后核验HKCU登记' } });
  addCheck('两个installer不是同一内容', oldInstallerInfo.sha256 !== newInstallerInfo.sha256, { oldInstaller: oldInstallerInfo, newInstaller: newInstallerInfo });
  report.inputs = { ...report.inputs, harnessEvidence, oldInstallerInfo, newInstallerInfo, old, next };
}

type CdpTarget = { type: string; url: string; webSocketDebuggerUrl: string };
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
      if (message.error) waiter.reject(new Error(String(message.error.message || 'CDP命令失败')));
      else waiter.resolve(message.result || {});
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error('CDP连接关闭'));
      this.pending.clear();
    });
  }
  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP连接超时')), 10000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP连接失败')); }, { once: true });
    });
    return new Cdp(socket);
  }
  call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP超时：${method}`)); }, 15000);
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate<T = any>(expression: string): Promise<T> {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      const exception = result.exceptionDetails.exception;
      throw new Error(`页面执行失败：${result.exceptionDetails.text ?? ''}${exception?.description ? ` ${exception.description}` : ''}`.trim());
    }
    return result.result?.value as T;
  }
  close(): void { this.socket.close(); }
}

const ownedChildren: Array<{ label: string; process: ReturnType<typeof spawn> }> = [];
let desktop: ReturnType<typeof spawn> | undefined;
let desktopCdp: Cdp | undefined;
let inspectorCdp: Cdp | undefined;
let nativePreviewInfo: { webContentsId: number; url: string; bounds: { x: number; y: number; width: number; height: number }; visible: boolean } | undefined;
let cdpPort = 0;
let inspectorPort = 0;
let activeInstall = '';
let oldWorkspaceId = '';
let initialRevisionId = '';
let persistedBeforeUpgrade: unknown;
const ownedServiceInstances: Array<{ pid: number; instanceId: string; executablePath: string }> = [];
const ownedBrowsers: Array<{ pid: number; executablePath: string; profile: string }> = [];
const isolationEnv: NodeJS.ProcessEnv = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: serviceData };
let managementKey = '';
const controlKeyMethods = new Set([
  'project_list_workspaces', 'project_inspect_directory', 'project_open_directory', 'project_initialize_directory',
  'project_register_page', 'project_relocate_workspace', 'revision_set_baseline', 'review_issue_list',
  'review_issue_get', 'review_verification_get', 'feedback_batch_list', 'feedback_batch_get',
  'feedback_batch_create', 'feedback_batch_resume', 'feedback_comment_add', 'feedback_revision_resolve',
  'feedback_issue_decide', 'feedback_attempt_finish', 'recorded_flow_save', 'replay_run_list',
  'replay_run_get', 'replay_run_save', 'ai_host_configuration_get', 'ai_host_configuration_save',
  'ai_host_run_list', 'ai_host_run_get', 'ai_host_run_create', 'ai_host_run_update',
  'ai_host_run_confirm_exit', 'workspace_transfer_export', 'workspace_transfer_inspect',
  'workspace_transfer_import', 'workspace_transfer_materialize', 'workspace_materialization_status',
  'workspace_materialization_ack', 'workspace_settings_get', 'workspace_settings_save',
  'workspace_get_diagnostics',
]);

async function serviceCall(method: string, fields: Record<string, unknown> = {}, timeout = 15000): Promise<any> {
  const request = { method, ...fields } as Record<string, unknown>;
  if (controlKeyMethods.has(method)) {
    if (!managementKey) await loadManagementKey();
    request.controlKey = managementKey;
  }
  return requestWorkspaceTransport(servicePipe, request, timeout);
}

async function loadManagementKey(): Promise<void> {
  const keyPath = path.join(serviceData, `control-${createHash('sha256').update(pipe).digest('hex').slice(0, 32)}.key`);
  managementKey = (await readFile(keyPath, 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/iu.test(managementKey)) throw new Error('隔离 service 管理密钥格式异常。');
}

async function reservePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配本机端口');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function waitFor<T>(label: string, read: () => Promise<T>, accept: (value: T) => boolean, timeout = 30000): Promise<T> {
  const deadline = Date.now() + timeout;
  let latest: unknown;
  while (Date.now() < deadline) {
    try { const value = await read(); if (accept(value)) return value; latest = value; }
    catch (error) { latest = error instanceof Error ? error.message : '读取失败'; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`等待超时：${label}；最近状态=${JSON.stringify(latest)}`);
}
async function startOwned(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  label: string,
  options: { cwd?: string; stdin?: 'ignore' | 'pipe' } = {},
): Promise<ReturnType<typeof spawn>> {
  const cwd = path.resolve(options.cwd ?? runRoot);
  if (!within(runRoot, cwd)) throw new Error(`拒绝从本轮隔离目录之外启动子进程：${cwd}`);
  if (!await exists(cwd)) throw new Error(`本轮子进程工作目录不存在：${cwd}`);
  const child = spawn(command, args, { cwd, env, stdio: [options.stdin ?? 'ignore', 'pipe', 'pipe'], windowsHide: true });
  ownedChildren.push({ label, process: child });
  report.stages.push({ name: `启动owned进程 ${label}`, at: new Date().toISOString(), detail: { pid: child.pid, executable: command } });
  await new Promise<void>((resolve, reject) => { child.once('spawn', () => resolve()); child.once('error', reject); });
  return child;
}
async function startNsisOwned(executable: string, destination: string, label: string): Promise<ReturnType<typeof spawn>> {
  if (!within(runRoot, destination)) throw new Error('拒绝向本轮隔离根目录之外调用 NSIS。');
  const installerPath = path.resolve(executable);
  // NSIS 要求 /D= 是最后的原始命令行参数且不能加引号；以 verbatim 模式保留中文空格路径。
  const child = spawn(installerPath, ['/S', `/D=${destination}`], {
    cwd: runRoot,
    env: isolationEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  ownedChildren.push({ label, process: child });
  report.stages.push({ name: `启动隔离 NSIS ${label}`, at: new Date().toISOString(), detail: { pid: child.pid, executable: installerPath, destination, rawLastArgument: `/D=${destination}` } });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  return child;
}
async function waitInspector(port: number): Promise<Cdp> {
  const targets = await waitFor('本轮Electron main inspector', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!response.ok) throw new Error('inspector尚未响应');
    return await response.json() as CdpTarget[];
  }, rows => rows.some(row => row.webSocketDebuggerUrl), 30000);
  return Cdp.connect(targets.find(row => row.webSocketDebuggerUrl)!.webSocketDebuggerUrl);
}
async function waitShell(port: number): Promise<Cdp> {
  const targets = await waitFor('installed-app shell CDP target', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!response.ok) throw new Error('browser CDP尚未响应');
    return await response.json() as CdpTarget[];
  }, rows => rows.some(row => row.type === 'page' && row.url.includes('shell.html')), 45000);
  const cdp = await Cdp.connect(targets.find(row => row.type === 'page' && row.url.includes('shell.html'))!.webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');
  await cdp.call('Page.enable');
  return cdp;
}
async function serviceStatus(): Promise<any> {
  const status: any = await requestWorkspaceTransport(servicePipe, { method: 'service_get_status' }, 10000);
  if (status?.ready && Number.isSafeInteger(status.pid) && status.instanceId) {
    if (!ownedServiceInstances.some(item => item.pid === status.pid && item.instanceId === status.instanceId)) {
      const executablePath = await processExecutable(status.pid);
      ownedServiceInstances.push({ pid: status.pid, instanceId: status.instanceId, executablePath });
    }
  }
  return status;
}
async function processExecutable(pid: number): Promise<string> {
  const ps = `(Get-CimInstance Win32_Process -Filter \"ProcessId = ${pid}\").ExecutablePath`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellUtf8(ps)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const chunks: Buffer[] = [];
  child.stdout?.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const [code] = await once(child, 'close') as [number | null];
  if (code !== 0) throw new Error(`无法确认service PID ${pid} 的可执行路径。`);
  return Buffer.concat(chunks).toString('utf8').trim();
}
async function processMatches(pid: number, executablePath: string): Promise<boolean> {
  const ps = `$p=Get-CimInstance Win32_Process -Filter \"ProcessId = ${pid}\" -ErrorAction SilentlyContinue;if($p -and $p.ExecutablePath -ieq '${executablePath.replace(/'/gu, "''")}'){exit 0}else{exit 3}`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellUtf8(ps)], { cwd: runRoot, env: isolationEnv, windowsHide: true, stdio: 'ignore' });
  const [code] = await once(child, 'close') as [number | null];
  return code === 0;
}
async function stopOwnedChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || !child.pid) return;
  const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await once(killer, 'close');
  await waitFor('本轮启动的子进程退出', async () => child.exitCode, value => value !== null, 15000);
}
async function cleanupOwnedBrowsers(): Promise<void> {
  for (const browser of ownedBrowsers.splice(0)) {
    const script = `$expectedExe='${browser.executablePath.replace(/'/gu, "''")}';$profile='${browser.profile.replace(/'/gu, "''")}';$owned=Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -ieq $expectedExe -and $_.CommandLine -like ('*'+$profile+'*')};foreach($p in $owned){$again=Get-CimInstance Win32_Process -Filter \"ProcessId = $($p.ProcessId)\" -ErrorAction SilentlyContinue;if($again -and $again.ExecutablePath -ieq $expectedExe -and $again.CommandLine -like ('*'+$profile+'*')){Stop-Process -Id $again.ProcessId -Force}}`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellUtf8(script)], { cwd: runRoot, env: isolationEnv, windowsHide: true, stdio: 'ignore' });
    await once(child, 'close');
  }
}
async function stopOwnedService(expected: { pid: number; instanceId: string; executablePath: string }): Promise<void> {
  const current: any = await serviceStatus();
  if (current.pid !== expected.pid || current.instanceId !== expected.instanceId) throw new Error('拒绝停止身份已变化的 service。');
  const actualPath = await processExecutable(expected.pid);
  if (path.resolve(actualPath).toLowerCase() !== path.resolve(expected.executablePath).toLowerCase()) throw new Error('拒绝停止可执行文件路径不匹配的 service。');
  const killer = spawn('taskkill.exe', ['/PID', String(expected.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await once(killer, 'close');
  await waitFor<any>('按本轮 pipe/instance/PID/exe 验证后停止 service', async () => await requestWorkspaceTransport(servicePipe, { method: 'service_get_status' }, 1000).catch(() => null) as any, value => !value?.ready || value.pid !== expected.pid || value.instanceId !== expected.instanceId, 15000);
}
async function installSilently(installer: string, directory: string): Promise<void> {
  if (!within(runRoot, directory)) throw new Error('拒绝安装到本轮runRoot之外。');
  await mkdir(directory, { recursive: true });
  const child = await startNsisOwned(installer, directory, `installer:${path.basename(installer)}`);
  const exit = await waitFor(`installer退出：${path.basename(installer)}`, async () => child.exitCode, code => code !== null, 240000);
  addCheck(`installer成功完成：${path.basename(installer)}`, exit === 0, { exitCode: exit, target: directory });
}
async function launchInstalled(directory: string, version: string): Promise<any> {
  const executableName = version === '0.1.0' ? 'StoneMark.exe' : 'StoneMark.exe';
  const exe = path.join(directory, executableName);
  const exeInfo = await stat(exe);
  if (!exeInfo.isFile() || exeInfo.size < 1000000) throw new Error(`安装后程序文件缺失或异常：${exe}`);
  activeInstall = directory;
  cdpPort = await reservePort(); inspectorPort = await reservePort();
  const env = { ...process.env, STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: serviceData, ELECTRON_DISABLE_GPU: '1' };
  const startedAt = Date.now();
  desktop = await startOwned(exe, [`--inspect=127.0.0.1:${inspectorPort}`, '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${cdpPort}`, `--d01-user-data=${userData}`], env, `StoneMark ${version}`);
  inspectorCdp = await waitInspector(inspectorPort);
  const ownedWindow = await waitFor(`${version} 当前进程创建自己的shell窗口`, () => inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow,app}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));return w?{windowId:w.id,url:w.webContents.getURL(),exe:app.getPath('exe'),bounds:w.getBounds(),visible:w.isVisible(),minimized:w.isMinimized()}:null})()`), (value: any) => {
    if (!value || path.resolve(value.exe).toLowerCase() !== path.resolve(exe).toLowerCase()) return false;
    try { return new URL(value.url).protocol === 'file:' && value.url.toLowerCase().includes('shell.html'); } catch { return false; }
  }, 30000);
  const showResult = await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow,app}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.id===${ownedWindow.windowId});if(!w||w.webContents.isDestroyed()||!w.webContents.getURL().includes('shell.html')||app.getPath('exe').toLowerCase()!==${JSON.stringify(exe.toLowerCase())})throw Error('拒绝显示非本轮StoneMark shell窗口');if(w.isMinimized())w.restore();if(!w.isVisible())w.show();return {windowId:w.id,url:w.webContents.getURL(),exe:app.getPath('exe'),bounds:w.getBounds(),visible:w.isVisible(),minimized:w.isMinimized()}})()`);
  const visibleWindow = await waitFor(`${version} 本轮应用主窗口显示且未最小化`, () => inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow,app}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.id===${ownedWindow.windowId});return w?{windowId:w.id,url:w.webContents.getURL(),exe:app.getPath('exe'),bounds:w.getBounds(),visible:w.isVisible(),minimized:w.isMinimized()}:null})()`), (value: any) => value?.windowId === ownedWindow.windowId && path.resolve(value.exe).toLowerCase() === path.resolve(exe).toLowerCase() && value.url === ownedWindow.url && value.visible && !value.minimized && value.bounds?.width > 0 && value.bounds?.height > 0, 15000);
  const revealIdentityMatches = showResult.windowId === ownedWindow.windowId && showResult.url === ownedWindow.url && path.resolve(showResult.exe).toLowerCase() === path.resolve(exe).toLowerCase() && showResult.bounds?.width > 0 && showResult.bounds?.height > 0;
  const visibleWindowMatches = visibleWindow.windowId === ownedWindow.windowId && visibleWindow.url === ownedWindow.url && path.resolve(visibleWindow.exe).toLowerCase() === path.resolve(exe).toLowerCase() && visibleWindow.visible && !visibleWindow.minimized && visibleWindow.bounds?.width > 0 && visibleWindow.bounds?.height > 0;
  addCheck(`${version} main GUI主窗口属于本轮installed exe且可见未最小化`, Boolean(revealIdentityMatches && visibleWindowMatches), { before: ownedWindow, showResult, after: visibleWindow });
  report.stages.push({ name: `${version} 本轮shell窗口已显式显示并完成可见性复核`, at: new Date().toISOString(), detail: { before: ownedWindow, showResult, after: visibleWindow } });
  desktopCdp = await waitShell(cdpPort);
  await waitFor(`${version} shell和preload完全就绪`, () => desktopCdp!.evaluate(`({readyState:document.readyState,choose:typeof window.stonemarkDesktop?.chooseInspect,home:document.querySelector('#choose-project')!==null})`), value => value.readyState === 'complete' && value.choose === 'function' && value.home, 30000);
  const shellAt = Date.now();
  const ready = await waitFor(`${version} service ready`, () => desktopCdp!.evaluate('window.stonemarkDesktop.getServiceStatus()'), (value: any) => value?.ready === true, 90000);
  const runtimeEvidence = await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {app}=req('electron');return {electronVersion:process.versions.electron,nodeVersion:process.version,appVersion:app.getVersion()}})()`);
  report.timings.push({ version, coldStartToShellMs: shellAt - startedAt, coldStartToServiceReadyMs: Date.now() - startedAt, sampledAt: new Date().toISOString() });
  const info = await desktopCdp.evaluate(`({title:document.title,ready:document.readyState,home:!document.querySelector('#project-home')?.hidden,hasSettings:Boolean(window.stonemarkDesktop.getWorkspaceSettings),version:window.stonemarkDesktop.getServiceStatus&&${JSON.stringify(version)}})`);
  addCheck(`${version} installed app通过正常shell/preload启动并连接service`, Boolean(info.home && info.hasSettings && ready.ready), { info, service: ready, exe, pid: desktop.pid });
  addCheck(`${version} installed Electron/Node/app版本与service DTO匹配`, runtimeEvidence.appVersion === version && runtimeEvidence.electronVersion === '45.3.3' && String(ready.serviceVersion) === version, { runtimeEvidence, serviceVersion: ready.serviceVersion, expectedElectron: '45.3.3' });
  return { ready, info, exe };
}
async function closeInstalledGui(): Promise<void> {
  const cdp = desktopCdp;
  desktopCdp = undefined;
  if (cdp) {
    try { await cdp.call('Browser.close'); } catch { /* 正常退出时CDP可能先关闭 */ }
    cdp.close();
  }
  inspectorCdp?.close(); inspectorCdp = undefined;
  const child = desktop; desktop = undefined;
  if (child) await waitFor('owned StoneMark GUI退出', async () => child.exitCode, value => value !== null, 20000);
}
async function installChooserForProject(directory: string): Promise<void> {
  if (!inspectorCdp) throw new Error('main inspector 未连接，不能安装隔离文件选择器');
  await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {dialog}=req('electron');const root=${JSON.stringify(directory)};globalThis.__d16Dialogs={opens:[root],saves:[],audit:[]};dialog.showOpenDialog=async (...args)=>{const selected=globalThis.__d16Dialogs.opens.shift();globalThis.__d16Dialogs.audit.push({kind:'open',selected:Boolean(selected)});return selected?{canceled:false,filePaths:[selected]}:{canceled:true,filePaths:[]}};dialog.showSaveDialog=async (...args)=>{const selected=globalThis.__d16Dialogs.saves.shift();globalThis.__d16Dialogs.audit.push({kind:'save',selected:Boolean(selected)});return selected?{canceled:false,filePath:selected}:{canceled:true,filePath:''}};dialog.showMessageBox=async()=>({response:0});return true})()`);
}
async function openProjectThroughHome(directory: string): Promise<any> {
  if (!desktopCdp) throw new Error('shell CDP 未连接');
  await desktopCdp.evaluate(`(()=>{const button=document.querySelector('#home-button');if(button&&!document.querySelector('#workbench')?.hidden)button.click()})()`);
  await waitFor('项目首页可用', () => desktopCdp!.evaluate(`!document.querySelector('#project-home')?.hidden`), Boolean, 10000);
  await installChooserForProject(directory);
  await trustedClick('#choose-project');
  await waitFor('正常首页选择项目后识别项目', () => desktopCdp!.evaluate(`(()=>{const panel=document.querySelector('#project-panel');return {open:Boolean(panel?.open),actions:document.querySelector('#project-actions')?.textContent||'',home:!document.querySelector('#project-home')?.hidden,message:document.querySelector('#message')?.textContent||''}})()`), value => Boolean(value.open && value.actions.includes('打开此项目')), 15000);
  await desktopCdp.evaluate(`document.querySelector('#project-actions button[data-action="open"]').click()`);
  await waitFor('工作区通过首页进入工作台', () => desktopCdp!.evaluate(`!document.querySelector('#workbench')?.hidden&&Boolean(window.stonemarkFlowContext?.()?.workspaceId)`), Boolean, 30000);
  return desktopCdp.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
}
async function trustedClick(selector: string): Promise<void> {
  if (!desktopCdp) throw new Error('shell CDP 未连接');
  const action = await waitFor(`控件可见且可交互：${selector}`, () => desktopCdp!.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return {ready:false,reason:'missing'};e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect(),p={x:r.x+r.width/2,y:r.y+r.height/2},hit=document.elementFromPoint(p.x,p.y);const visible=!!e.getClientRects().length&&p.x>=0&&p.y>=0&&p.x<innerWidth&&p.y<innerHeight;const enabled=!e.disabled;const hitTarget=!!hit&&(hit===e||e.contains(hit));return {ready:visible&&enabled&&hitTarget,reason:!visible?'not-visible':!enabled?'disabled':!hitTarget?'covered':'ready',point:p,rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:hit?.id||hit?.tagName||null,disabled:!!e.disabled,hidden:e.hidden}})()`), value => value.ready === true, 10000);
  await trustedClickPoint(action.point);
}
async function trustedSelectValue(selector: string, value: string): Promise<void> {
  if (!desktopCdp) throw new Error('shell CDP 未连接');
  const cdp = desktopCdp;
  const targetIndex = await cdp.evaluate(`(()=>{const select=document.querySelector(${JSON.stringify(selector)});return [...(select?.options||[])].findIndex(option=>option.value===${JSON.stringify(value)})})()`);
  if (targetIndex < 0) throw new Error(`选择框中没有目标选项：${selector}=${value}`);
  await trustedClick(selector);
  const keys = ['Home', ...Array.from({ length: targetIndex }, () => 'ArrowDown'), 'Enter'];
  for (const key of keys) {
    const code = key;
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code });
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
  }
  await waitFor(`可信键盘选择${selector}=${value}`, () => cdp.evaluate(`document.querySelector(${JSON.stringify(selector)})?.value`), selected => selected === value, 10000);
}
async function trustedClickPoint(point: { x: number; y: number }): Promise<void> {
  if (!desktopCdp) throw new Error('shell CDP 未连接');
  await desktopCdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await desktopCdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await desktopCdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
}
async function trustedClickByText(containerSelector: string, text: string): Promise<void> {
  if (!desktopCdp) throw new Error('shell CDP 未连接');
  const point = await desktopCdp.evaluate(`(()=>{const root=document.querySelector(${JSON.stringify(containerSelector)});const e=[...(root?.querySelectorAll('button')||[])].find(item=>item.textContent.includes(${JSON.stringify(text)}));if(!e||e.disabled)return null;e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect();const p={x:r.x+r.width/2,y:r.y+r.height/2};return e.getClientRects().length&&p.x>=0&&p.y>=0&&p.x<innerWidth&&p.y<innerHeight?p:null})()`);
  if (!point) throw new Error(`找不到可点击按钮：${text}`);
  await trustedClickPoint(point);
}
async function captureScreenshots(label: string, expectedPagePath?: string, includeNative = true): Promise<void> {
  if (!desktopCdp || !inspectorCdp) return;
  const shellPath = path.join(runRoot, `${label}-shell.png`);
  const shellImage = await desktopCdp.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(shellPath, Buffer.from(shellImage.data, 'base64'));
  report.screenshots.push(shellPath);
  if (!includeNative) {
    addCheck(`${label}对话框打开时采集可见shell截图`, shellImage.data.length > 1000, { shellPath, nativeCapture: '此时主画布由对话框owner正常挂起，因此不声称采集可见native view截图。' });
    return;
  }
  const nativePath = path.join(runRoot, `${label}-native.png`);
  const expectedPathLiteral = JSON.stringify(expectedPagePath ?? '');
  const size = await waitFor(`${label}原生预览完成布局并可截图`, () => inspectorCdp!.evaluate(`(async()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(child=>child.webContents&&!child.webContents.isDestroyed()&&child.getVisible());if(!view)return {ready:false,reason:'没有可见预览'};const contents=view.webContents,url=contents.getURL(),expected=${expectedPathLiteral};let page;try{page=await contents.executeJavaScript('({readyState:document.readyState,width:innerWidth,height:innerHeight})')}catch(error){return {ready:false,url,error:String(error)}};if(expected&& !new URL(url).pathname.endsWith('/'+expected))return {ready:false,url,expected,page};if(contents.isLoading()||page.readyState!=='complete'||!page.width||!page.height)return {ready:false,url,loading:contents.isLoading(),page};try{const image=await contents.capturePage();const png=image.toPNG();if(png.length<1000)return {ready:false,url,page,bytes:png.length};process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(nativePath)},png);return {ready:true,url,webContentsId:contents.id,visible:view.getVisible(),bounds:view.getBounds(),width:image.getSize().width,height:image.getSize().height,bytes:png.length,page}}catch(error){return {ready:false,url,page,error:String(error)}}})()`), value => value.ready === true, 15000);
  report.screenshots.push(nativePath);
  addCheck(`${label}分别采集shell与原生WebContents截图`, Boolean(size?.ready && size.width > 0 && size.height > 0 && size.bytes > 1000), { shellPath, nativePath, nativeSize: size, capture: 'CDP Page.captureScreenshot + Electron WebContents.capturePage' });
  const service = await desktopCdp!.evaluate('window.stonemarkDesktop.getServiceStatus()');
  if (service?.serviceVersion === '0.2.0') assertDynamicLoopbackPort(`${label}原生画布`, size.url);
}
function recordDynamicLoopbackPort(label: string, rawUrl: string): boolean {
  const url = new URL(rawUrl);
  const port = Number(url.port);
  const safeHighPort = (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && Number.isInteger(port) && port >= 49152 && port <= 65535;
  recordCheck(`${label}使用真实loopback高位动态端口`, safeHighPort, { url: rawUrl, hostname: url.hostname, port, acceptedRange: [49152, 65535] });
  return safeHighPort;
}
function assertDynamicLoopbackPort(label: string, rawUrl: string): void {
  if (!recordDynamicLoopbackPort(label, rawUrl)) throw new Error(`${label}端口不在隔离动态高位范围：${rawUrl}`);
}
async function clickTreePath(relativePath: string): Promise<void> {
  if (!desktopCdp) throw new Error('shell CDP不可用');
  const point = await desktopCdp.evaluate(`(()=>{const button=[...document.querySelectorAll('#tree [data-path]')].find(node=>node.dataset.path===${JSON.stringify(relativePath)});if(!button)return null;const r=button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if (!point) throw new Error(`项目树不存在页面路径：${relativePath}`);
  await desktopCdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await desktopCdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await desktopCdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
}
async function verifyF01AndF02(): Promise<void> {
  recordStage('F01 正常首页导入/登记两个独立中文空格工作区');
  const first = await openProjectThroughHome(sourceA);
  const firstWorkspaceId = first.workspaceId;
  const second = await openProjectThroughHome(sourceB);
  const secondWorkspaceId = second.workspaceId;
  addCheck('F01 两个隔离项目通过首页选择路径建立不同workspace身份', Boolean(firstWorkspaceId && secondWorkspaceId && firstWorkspaceId !== secondWorkspaceId), { firstWorkspaceId, secondWorkspaceId, firstPath: sourceA, secondPath: sourceB });
  await trustedClick('#home-button');
  await waitFor('F01返回首页刷新最近项目列表', () => desktopCdp!.evaluate(`document.querySelectorAll('#recent-projects button').length`), count => count >= 2, 15000);
  const recent: string[] = await desktopCdp!.evaluate(`Array.from(document.querySelectorAll('#recent-projects button')).map(button=>button.textContent||'')`);
  addCheck('F01 最近项目列表同时保留两个项目', recent.length >= 2 && recent.some(text => text.includes(sourceA)) && recent.some(text => text.includes(sourceB)), { recent, sourceA, sourceB });
  const reopened = await openProjectThroughHome(sourceA);
  oldWorkspaceId = reopened.workspaceId;
  recordStage('F02 正常工作台入口、浏览、视口与视觉采集');
  await waitFor('F02 修订列表加载', () => desktopCdp!.evaluate(`(()=>{const select=document.querySelector('#revision'),open=document.querySelector('#open');return Boolean(select?.options.length>=1&&select.value&&open&&!open.disabled)})()`), Boolean, 45000);
  await trustedClick('#open');
  const canvasLoadStarted = Date.now();
  const preview = await waitFor('F02 初次预览真实加载', () => desktopCdp!.evaluate(`window.stonemarkDesktop.previewState()`), (value: any) => value?.workspaceId === oldWorkspaceId && Boolean(value.revisionId && value.pageId), 30000);
  report.timings.push({ phase: 'F02 native canvas first page', elapsedMs: Date.now() - canvasLoadStarted, revisionId: preview.revisionId, workspaceId: oldWorkspaceId });
  initialRevisionId = preview.revisionId;
  await trustedClick('#nav-forward').catch(() => undefined);
  await desktopCdp!.evaluate(`document.querySelector('#viewport-mode')?.focus()`);
  await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home' });
  await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home' });
  for (let i = 0; i < 2; i++) {
    await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown' });
    await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown' });
  }
  await waitFor('F02 移动视口应用', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewViewport()'), (value: any) => value?.mode === 'mobile');
  const nativePreview = await connectPreviewPage();
  const actualMobileViewport = await waitFor('F02 native preview compositor应用390×844视口', () => nativePreview.evaluate(`({width:innerWidth,height:innerHeight,devicePixelRatio,scale:visualViewport?.scale||1})`), (value: any) => value.width === 390 && value.height === 844, 15000);
  nativePreview.close();
  addCheck('F02 移动视口的原生页面CSS尺寸已实际应用', actualMobileViewport.width === 390 && actualMobileViewport.height === 844, actualMobileViewport);
  const image = await desktopCdp!.evaluate(`(()=>{const page=document.querySelector('#canvas-slot img');return page?{width:page.naturalWidth,height:page.naturalHeight}:null})()`);
  const tuple = await desktopCdp!.evaluate('window.stonemarkDesktop.previewState()');
  addCheck('F02 视口/场景/入口 tuple通过实际预览状态返回', Boolean(tuple.workspaceId === oldWorkspaceId && tuple.revisionId === preview.revisionId && tuple.scenarioId === preview.scenarioId), { preview: { workspaceId: tuple.workspaceId, revisionId: tuple.revisionId, pageId: tuple.pageId, scenarioId: tuple.scenarioId }, image });
  await captureScreenshots('F02-preview', tuple.pagePath);
}
async function connectPreviewPage(expectedPagePath?: string): Promise<Cdp> {
  if (!inspectorCdp) throw new Error('main inspector不可用');
  const state = await waitFor('当前main窗口的可见native预览恢复并稳定', () => inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(item=>item.webContents&&!item.webContents.isDestroyed()&&item.getVisible());const contents=view?.webContents;if(!contents)return null;const bounds=view.getBounds();return {id:contents.id,url:contents.getURL(),visible:view.getVisible(),bounds,windowVisible:w.isVisible(),windowMinimized:w.isMinimized(),windowFocused:w.isFocused()}})()`), (value: any) => {
    if (!value || !Number.isInteger(value.id) || !value.visible || !value.windowVisible || value.windowMinimized || value.bounds?.width <= 0 || value.bounds?.height <= 0) return false;
    try {
      const url = new URL(value.url);
      const loopbackHttp = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
      const actualPath = url.pathname.startsWith('/') ? url.pathname.slice(1) : url.pathname;
      const normalizedExpectedPath = expectedPagePath?.startsWith('/') ? expectedPagePath.slice(1) : expectedPagePath;
      const expectedPathMatches = !normalizedExpectedPath || actualPath === normalizedExpectedPath;
      return loopbackHttp && expectedPathMatches;
    } catch { return false; }
  }, 20000);
  nativePreviewInfo = { webContentsId: state.id, url: state.url, bounds: state.bounds, visible: state.visible };
  report.stages.push({ name: '连接当前shell可见native预览前已核验HTTP身份与有效边界', at: new Date().toISOString(), detail: { expectedPagePath: expectedPagePath ?? null, ...state } });
  const rows = await waitFor('F03 native preview CDP target', async () => {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
    return await response.json() as CdpTarget[];
  }, list => list.some(item => item.type === 'page' && item.url === state.url), 15000);
  const preview = await Cdp.connect(rows.find(item => item.type === 'page' && item.url === state.url)!.webSocketDebuggerUrl);
  await preview.call('Runtime.enable'); await preview.call('Page.enable');
  const afterConnect = await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {webContents,BrowserWindow}=req('electron');const contents=webContents.fromId(${state.id});const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(item=>item.webContents===contents);return contents&&view?{id:contents.id,url:contents.getURL(),visible:view.getVisible(),bounds:view.getBounds(),windowVisible:w.isVisible(),windowMinimized:w.isMinimized()}:null})()`);
  const sameNativePreview = afterConnect?.id === state.id && afterConnect.url === state.url && afterConnect.visible && afterConnect.windowVisible && !afterConnect.windowMinimized && afterConnect.bounds?.width > 0 && afterConnect.bounds?.height > 0;
  if (!sameNativePreview) {
    preview.close();
    addCheck('CDP连接仍指向同一个可见native WebContents', false, { beforeConnect: state, afterConnect });
    throw new Error(`native预览在CDP连接期间发生变化：${JSON.stringify({ beforeConnect: state, afterConnect })}`);
  }
  addCheck('CDP连接仍指向同一个可见native WebContents', true, { beforeConnect: state, afterConnect });
  return preview;
}
async function verifyF03HoverEvidenceAndRelocation(includeRelocationCases = true): Promise<string> {
  recordStage('F03通过真实hover快捷取证、保存草稿并复看原始证据');
  const sourceFile = path.join(sourceA, 'modules', 'orders', 'hover-menu.html');
  const canonicalFixture = hoverFixtureHtml;
  const previousRevision = await serviceCall('revision_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const previousHtml = await readFile(sourceFile, 'utf8');
  if (previousHtml !== canonicalFixture) {
    await writeFile(sourceFile, canonicalFixture, 'utf8');
    await desktopCdp!.evaluate(`window.stonemarkDesktop.refreshRevisions(${JSON.stringify(oldWorkspaceId)})`);
  }
  const fixtureRevision = await waitFor('F03重置单目标隔离fixture并冻结修订', () => serviceCall('revision_list', { workspaceId: oldWorkspaceId, offset: 0 }), (value: any) => value.status?.state === 'ready' && (previousHtml === canonicalFixture || value.latestRevisionId !== previousRevision.latestRevisionId), 45000);
  await desktopCdp!.evaluate(`window.stonemarkDesktop.openRevision(${JSON.stringify(oldWorkspaceId)},${JSON.stringify(fixtureRevision.latestRevisionId)},null,false,'orders.hover')`);
  await waitFor('F03当前演示使用单目标hover fixture修订', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.revisionId === fixtureRevision.latestRevisionId && value.pageId === 'orders.hover', 20000);
  await desktopCdp!.evaluate(`document.querySelector('#viewport-mode')?.focus()`);
  await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home' });
  await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home' });
  await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter' });
  await desktopCdp!.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' });
  await waitFor('F03将画布恢复到responsive以隔离设备仿真缩放因素', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewViewport()'), (value: any) => value?.mode === 'responsive', 15000);
  const preview = await connectPreviewPage();
  await waitFor('F03 fixture页面加载', () => preview.evaluate(`location.pathname.endsWith('/modules/orders/hover-menu.html')`), Boolean);
  const hoverBox = await inspectorCdp!.evaluate(`(async()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(item=>item.webContents?.id===${nativePreviewInfo!.webContentsId});if(!view||!view.getVisible()||view.webContents.getURL()!==${JSON.stringify(nativePreviewInfo!.url)})return null;return await view.webContents.executeJavaScript(${JSON.stringify("(()=>{window.__d16MouseEvents=[];document.addEventListener('mousemove',event=>window.__d16MouseEvents.push({x:event.clientX,y:event.clientY,target:(event.target&&event.target.className)||event.target?.tagName||'',trusted:event.isTrusted}),true);const r=document.querySelector('.trigger')?.getBoundingClientRect();return r?{x:r.x+r.width/2,y:r.y+r.height/2,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}:null})()")})})()`);
  if (!hoverBox) throw new Error('F03悬停触发器缺失');
  await preview.evaluate(`window.__d16MouseEvents=[];document.addEventListener('mousemove',event=>window.__d16MouseEvents.push({x:event.clientX,y:event.clientY,target:(event.target&&event.target.className)||event.target?.tagName||'',trusted:event.isTrusted}),true)`);
  let nativeMouseState: unknown = null;
  let cdpmouseState: any = null;
  let hoverVisible: any = null;
  const readNativeHover = async (move?: { x: number; y: number }): Promise<any> => inspectorCdp!.evaluate(`(async()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(item=>item.webContents?.id===${nativePreviewInfo!.webContentsId});if(!view||!view.getVisible()||view.webContents.getURL()!==${JSON.stringify(nativePreviewInfo!.url)})return {identity:false,webContentsId:view?.webContents?.id??null,url:view?.webContents?.getURL()??null,visible:view?.getVisible()??false};const contents=view.webContents;${move ? `contents.sendInputEvent({type:'mouseMove',x:${move.x},y:${move.y}});` : ''}await new Promise(resolve=>setTimeout(resolve,100));const state=await contents.executeJavaScript(${JSON.stringify("(()=>{const trigger=document.querySelector('.trigger'),menu=document.querySelector('#menu'),r=trigger?.getBoundingClientRect();return {hover:trigger?.matches(':hover'),display:getComputedStyle(menu).display,menuText:menu?.textContent?.trim()||'',events:window.__d16MouseEvents,box:r?{x:r.x,y:r.y,width:r.width,height:r.height}:null,element:document.elementFromPoint(" + hoverBox.x + ',' + hoverBox.y + ")?.outerHTML?.slice(0,140)||null,inner:{width:innerWidth,height:innerHeight}}})()")});return {identity:true,webContentsId:contents.id,url:contents.getURL(),visible:view.getVisible(),bounds:view.getBounds(),windowFocused:w.isFocused(),...state}})()`);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await readNativeHover({ x: 2, y: 2 });
    nativeMouseState = await readNativeHover(hoverBox);
    hoverVisible = await waitFor('F03真实hover菜单显示', () => readNativeHover(), value => value.identity === true && value.hover === true && value.display === 'block' && value.menuText.includes('菜单项：快捷取证目标'), 5000).catch(() => null);
    if (hoverVisible) break;
    cdpmouseState = await readNativeHover();
  }
  if (!hoverVisible) {
    await captureScreenshots('F03-hover-failed');
    report.stages.push({ name: 'F03 hover输入最终失败诊断', at: new Date().toISOString(), detail: { nativePreviewInfo, nativeMouseState, cdpmouseState, hoverBox } });
    throw new Error(`F03可信鼠标输入未使悬停菜单显示：${JSON.stringify({ nativePreviewInfo, nativeMouseState, cdpmouseState, hoverBox })}`);
  }
  const displayInfo = await inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {screen}=req('electron');return {scaleFactor:screen.getPrimaryDisplay().scaleFactor,preview:${JSON.stringify(nativePreviewInfo)},bounds:${JSON.stringify(nativePreviewInfo?.bounds)}}})()`);
  const hoverDiagnostics = { displayInfo, nativeMouseState, cdpmouseState, viewport: await desktopCdp!.evaluate('window.stonemarkDesktop.previewViewport()') };
  report.stages.push({ name: 'F03 hover输入坐标/原生WebContents诊断', at: new Date().toISOString(), detail: hoverDiagnostics });
  addCheck('F03 hover输入确实路由至当前可见原生WebContentsView', Boolean(nativePreviewInfo?.visible && (nativeMouseState as any)?.identity === true && (nativeMouseState as any)?.webContentsId === nativePreviewInfo.webContentsId), { ...hoverDiagnostics, hoverVisible });
  addCheck('F03 悬停来自真实可信鼠标事件', Boolean(hoverVisible.events?.some((event: any) => event.trusted === true && event.target === 'trigger')), { events: hoverVisible.events });
  await captureScreenshots('F03-hover-menu', 'modules/orders/hover-menu.html');
  const shortcutDispatch = await inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(!w||w.isDestroyed())return {sent:false};w.webContents.focus();w.webContents.sendInputEvent({type:'keyDown',keyCode:'K',modifiers:['control','shift']});w.webContents.sendInputEvent({type:'keyUp',keyCode:'K',modifiers:['control','shift']});return {sent:true,shellWebContentsId:w.webContents.id,windowFocused:w.isFocused(),shellFocused:w.webContents.isFocused()}})()`);
  report.stages.push({ name: 'F03 对shell发送可信Ctrl+Shift+K快捷键', at: new Date().toISOString(), detail: shortcutDispatch });
  await waitFor('F03快捷取证编辑器打开', () => desktopCdp!.evaluate(`({open:Boolean(document.querySelector('#review-editor')?.open),message:document.querySelector('#message')?.textContent||'',status:document.querySelector('#status')?.textContent||''})`), value => value.open, 15000);
  const evidenceImage = await desktopCdp!.evaluate(`(()=>{const image=document.querySelector('#review-image');return {src:image?.src||'',width:image?.naturalWidth||0,height:image?.naturalHeight||0}})()`);
  const evidenceMatch = /^data:image\/png;base64,/u.exec(evidenceImage.src);
  if (!evidenceMatch || !evidenceImage.width || !evidenceImage.height) throw new Error('F03快捷截图没有生成可复核的悬停证据图。');
  const hoverEvidencePath = path.join(runRoot, 'F03-hover-evidence.png');
  await writeFile(hoverEvidencePath, Buffer.from(evidenceImage.src.slice(evidenceMatch[0].length), 'base64'));
  report.screenshots.push(hoverEvidencePath);
  const menuState = { display: hoverVisible.display, text: hoverVisible.menuText, rectBeforeCapture: hoverVisible.box };
  addCheck('F03 快捷键在原生画布仍悬停时触发，保存的证据图含可见菜单状态', menuState.display === 'block' && menuState.text.includes('菜单项：快捷取证目标') && evidenceImage.width > 0 && evidenceImage.height > 0, { menuState, width: evidenceImage.width, height: evidenceImage.height, hoverEvidencePath, capture: '同一可见WebContents真实hover后发送可信Ctrl+Shift+K，保存实际问题证据PNG供目检' });
  await desktopCdp!.evaluate(`document.querySelector('#review-expected').focus()`);
  await desktopCdp!.call('Input.insertText', { text: '验证悬停菜单截图与定位保留' });
  const previousDrafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const previousDraftIds = new Set((previousDrafts.items ?? []).map((item: any) => item.reviewId));
  await trustedClick('#review-save');
  const saved = await waitFor('F03工作区问题草稿保存', async () => {
    const rows = await desktopCdp!.evaluate(`({count:document.querySelectorAll('#review-list .review-row').length,editorOpen:document.querySelector('#review-editor')?.open===true,text:document.querySelector('#message')?.textContent||''})`);
    const drafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
    return { ...rows, newDraftId: drafts.items?.find((item: any) => !previousDraftIds.has(item.reviewId))?.reviewId };
  }, value => Boolean(value.newDraftId && !value.editorOpen), 30000);
  const persistedDraft = await serviceCall('review_draft_get', { workspaceId: oldWorkspaceId, reviewId: saved.newDraftId });
  const evidence = await desktopCdp!.evaluate(`({rows:[...document.querySelectorAll('#review-list .review-row')].map(x=>x.textContent||'')})`);
  const readRestoredCanvas = async () => {
    const shellState = await desktopCdp!.evaluate(`(async()=>({editorOpen:document.querySelector('#review-editor')?.open===true,preview:await window.stonemarkDesktop.previewState()}))()`);
    const nativeState = await inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(item=>item.webContents?.id===${nativePreviewInfo?.webContentsId});return view?{webContentsId:view.webContents.id,url:view.webContents.getURL(),visible:view.getVisible(),bounds:view.getBounds()}:null})()`);
    return { shellState, nativeState };
  };
  const restoredCanvas = await waitFor('F03保存草稿后恢复同工作区、修订、页面的可见画布', readRestoredCanvas, value => !value.shellState.editorOpen && value.shellState.preview?.workspaceId === oldWorkspaceId && value.shellState.preview?.revisionId === fixtureRevision.latestRevisionId && value.shellState.preview?.pageId === 'orders.hover' && value.nativeState?.visible && value.nativeState?.url === nativePreviewInfo?.url, 10000).catch(async () => await readRestoredCanvas());
  const draftEvidenceValid = Boolean(saved.count && persistedDraft.evidence?.workspaceId === oldWorkspaceId && persistedDraft.evidence?.revisionId === fixtureRevision.latestRevisionId && persistedDraft.evidence?.pageId === 'orders.hover' && persistedDraft.evidence?.screenshot);
  addCheck('F03 hover trusted输入保存为草稿且有真实工作区证据', draftEvidenceValid, { hoverVisible, saved, persistedDraft: { reviewId: persistedDraft.reviewId, evidence: persistedDraft.evidence }, evidence });
  addCheck('F03 保存后恢复同工作区/修订/页面的可见画布', !restoredCanvas.shellState.editorOpen && restoredCanvas.shellState.preview?.workspaceId === oldWorkspaceId && restoredCanvas.shellState.preview?.revisionId === fixtureRevision.latestRevisionId && restoredCanvas.shellState.preview?.pageId === 'orders.hover' && restoredCanvas.nativeState?.visible && restoredCanvas.nativeState?.url === nativePreviewInfo?.url, { restoredCanvas });
  await trustedClick('#review-annotate');
  await waitFor('F03 元素证据标注器打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#review-editor')?.open&&document.querySelector('#review-candidates')?.children.length)`), Boolean, 15000);
  const candidatePoint = await desktopCdp!.evaluate(`(()=>{const button=[...document.querySelectorAll('#review-candidates button')].find(item=>item.textContent.includes('需要重新定位的目标区域'));if(!button)return null;const r=button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  if (!candidatePoint) throw new Error('F03 页面目标未进入可访问候选列表。');
  await trustedClickPoint(candidatePoint);
  await desktopCdp!.evaluate(`document.querySelector('#review-expected').focus()`);
  await desktopCdp!.call('Input.insertText', { text: '目标元素在冻结页面上的位置' });
  await trustedClick('#review-save');
  await waitFor('F03 元素目标问题草稿保存完成', () => desktopCdp!.evaluate(`!document.querySelector('#review-editor')?.open`), Boolean, 20000);
  const drafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const reviewId = drafts.items?.find((item: any) => !previousDraftIds.has(item.reviewId) && item.evidence?.path === 'modules/orders/hover-menu.html' && item.fields?.expected === '目标元素在冻结页面上的位置')?.reviewId;
  if (!reviewId) throw new Error('F03 保存后没有可复验的问题草稿。');
  const original = await serviceCall('review_draft_get', { workspaceId: oldWorkspaceId, reviewId });
  if (!includeRelocationCases) {
    addCheck('0.1基线保留悬停截图与第二条元素草稿，复杂重定位在升级后版本验收', Boolean(original.evidence.workspaceId === oldWorkspaceId && original.evidence.pageId === 'orders.hover' && original.evidence.screenshot), { reviewId, evidence: original.evidence, status: '0.1仅播种持久资料，F03缺失/歧义/重定位由0.2版本执行' });
    preview.close();
    return reviewId;
  }
  const originalEvidenceRevision = original.evidence.revisionId;
  const originalPath = original.evidence.path;
  const evidenceFile = path.join(sourceA, ...originalPath.split('/'));
  const beforeHtml = await readFile(evidenceFile, 'utf8');
  const missingHtml = beforeHtml.replace(/<button class="row" id="target">[^<]*<\/button>/u, '<div class="row">目标已从源页面移除</div>');
  await writeFile(evidenceFile, missingHtml, 'utf8');
  const revisionRefreshStarted = Date.now();
  await desktopCdp!.evaluate(`window.stonemarkDesktop.refreshRevisions(${JSON.stringify(oldWorkspaceId)})`);
  const missingRevision = await waitFor('F03 目标删除后生成缺失场景修订', () => serviceCall('revision_list', { workspaceId: oldWorkspaceId, offset: 0 }), (value: any) => value.latestRevisionId && value.latestRevisionId !== originalEvidenceRevision && value.status?.state === 'ready', 45000);
  report.timings.push({ phase: 'F03 source save to frozen revision', elapsedMs: Date.now() - revisionRefreshStarted, revisionId: missingRevision.latestRevisionId });
  if (original.evidence.pageId !== 'orders.hover') throw new Error(`F03证据页面身份不正确：${original.evidence.pageId}`);
  await desktopCdp!.evaluate(`window.stonemarkDesktop.openRevision(${JSON.stringify(oldWorkspaceId)},${JSON.stringify(missingRevision.latestRevisionId)},null,false,${JSON.stringify(original.evidence.pageId)})`);
  await waitFor('F03 打开目标缺失修订', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.revisionId === missingRevision.latestRevisionId && value.pageId === original.evidence.pageId, 20000);
  const missingPage = await connectPreviewPage();
  await waitFor('F03 缺失目标检查保持原 evidence pagePath', () => missingPage.evaluate('location.pathname'), value => value.endsWith('/modules/orders/hover-menu.html'), 15000);
  missingPage.close();
  const missingStatus = await desktopCdp!.evaluate(`window.stonemarkDesktop.locateReviewDraft(${JSON.stringify(reviewId)})`);
  addCheck('F03 原证据目标在新修订缺失时被识别，原证据仍指向旧修订', missingStatus.status === 'missing' && original.evidence.revisionId === originalEvidenceRevision, { missingStatus, evidenceRevisionId: original.evidence.revisionId, missingRevisionId: missingRevision.latestRevisionId });
  await writeFile(evidenceFile, beforeHtml.replace('id="target"', 'id="target-a"') + '\n<button class="row" id="target-b" data-stonemark-id="d16-relocation-target">需要重新定位的目标区域</button>', 'utf8');
  await desktopCdp!.evaluate(`window.stonemarkDesktop.refreshRevisions(${JSON.stringify(oldWorkspaceId)})`);
  const changedRevision = await waitFor('F03 生成目标歧义的后续修订', () => serviceCall('revision_list', { workspaceId: oldWorkspaceId, offset: 0 }), (value: any) => value.latestRevisionId && value.latestRevisionId !== missingRevision.latestRevisionId && value.status?.state === 'ready', 45000);
  await desktopCdp!.evaluate(`window.stonemarkDesktop.openRevision(${JSON.stringify(oldWorkspaceId)},${JSON.stringify(changedRevision.latestRevisionId)},null,false,${JSON.stringify(original.evidence.pageId)})`);
  await waitFor('F03 打开含重复目标的后续修订', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.revisionId === changedRevision.latestRevisionId && value.pageId === original.evidence.pageId, 20000);
  const ambiguousPage = await connectPreviewPage();
  await waitFor('F03 歧义检查保持原 evidence pagePath', () => ambiguousPage.evaluate('location.pathname'), value => value.endsWith('/modules/orders/hover-menu.html'), 15000);
  ambiguousPage.close();
  const locateStatus = await desktopCdp!.evaluate(`window.stonemarkDesktop.locateReviewDraft(${JSON.stringify(reviewId)})`);
  addCheck('F03 目标歧义被实际识别且问题仍关联原始证据修订', locateStatus.status === 'ambiguous' && original.evidence.revisionId === originalEvidenceRevision, { locateStatus, originalEvidenceRevision, currentRevisionId: changedRevision.latestRevisionId });
  await trustedClick('#review-list .review-row button:last-child');
  await waitFor('F03 UI 打开原证据并显示目标歧义反馈', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#review-editor')?.open&&document.querySelector('#review-image')?.naturalWidth>0)`), Boolean, 15000);
  const relocationNotice = await desktopCdp!.evaluate(`document.querySelector('#message')?.textContent||''`);
  addCheck('F03 UI 对歧义目标提示打开原证据并重新定位', /不唯一|重新定位/u.test(relocationNotice), { relocationNotice, originalEvidenceRevision, changedRevisionId: changedRevision.latestRevisionId });
  await captureScreenshots('F03-original-evidence-before-relocate', undefined, false);
  await trustedClick('#review-reposition');
  await waitFor('F03 UI 进入手动重新定位编辑器', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#review-editor')?.open&&document.querySelector('#review-candidates')?.children.length>=2)`), Boolean, 15000);
  const relocatePoint = await desktopCdp!.evaluate(`(()=>{const buttons=[...document.querySelectorAll('#review-candidates button')].filter(button=>button.textContent.includes('需要重新定位的目标区域')&&button.textContent.trim().endsWith('· 元素'));const button=buttons.at(-1);if(!button||button.hidden)return null;button.scrollIntoView({block:'nearest',inline:'nearest'});const r=button.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);return r.width>0&&r.height>0&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight?{x,y,label:button.textContent,visibleButtons:buttons.length,hitText:hit?.textContent||'',hitIsCandidate:Boolean(hit===button||button.contains(hit))}:null})()`);
  if (!relocatePoint) throw new Error('F03重定位候选项没有可见位置。');
  if (!relocatePoint.hitIsCandidate) throw new Error(`F03重定位点击点未命中目标元素候选：${JSON.stringify(relocatePoint)}`);
  const selectionCanvasBefore = await desktopCdp!.evaluate(`document.querySelector('#review-canvas')?.toDataURL()||''`);
  await trustedClickPoint(relocatePoint);
  const selectionCanvasAfter = await desktopCdp!.evaluate(`document.querySelector('#review-canvas')?.toDataURL()||''`);
  const selectionVisualChanged = Boolean(selectionCanvasBefore && selectionCanvasAfter && selectionCanvasBefore !== selectionCanvasAfter);
  const selectedRelocation = await desktopCdp!.evaluate(`({targetInfo:document.querySelector('#review-target-info')?.textContent||'',expected:document.querySelector('#review-expected')?.value||'',candidates:[...document.querySelectorAll('#review-candidates button')].map(button=>({text:button.textContent,hidden:button.hidden,rect:(()=>{const r=button.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}})()}))})`);
  report.stages.push({ name: 'F03人工重定位候选选择状态', at: new Date().toISOString(), detail: { relocatePoint, selectionVisualChanged, selectedRelocation, targetInfoMayBeStale: selectedRelocation.targetInfo } });
  addCheck('F03 可信候选点击在证据截图上绘制了本次选择边界', selectionVisualChanged, { relocatePoint, targetInfoMayBeStale: selectedRelocation.targetInfo });
  await desktopCdp!.evaluate(`document.querySelector('#review-expected').focus()`);
  await desktopCdp!.call('Input.insertText', { text: 'D16 已在后续修订中人工重新定位目标' });
  await trustedClick('#review-save');
  const relocationSave = await waitFor('F03 人工重新定位保存完成', () => desktopCdp!.evaluate(`({open:Boolean(document.querySelector('#review-editor')?.open),error:document.querySelector('#review-error')?.textContent||'',targetInfo:document.querySelector('#review-target-info')?.textContent||'',expected:document.querySelector('#review-expected')?.value||'',buttonDisabled:Boolean(document.querySelector('#review-save')?.disabled)})`), value => !value.open, 20000);
  const relocated = await serviceCall('review_draft_get', { workspaceId: oldWorkspaceId, reviewId });
  addCheck('F03 人工重定位选择指定目标且原始证据修订未被改写', relocated.evidence.revisionId === originalEvidenceRevision && relocated.relocation?.revisionId === changedRevision.latestRevisionId && relocated.relocation?.target?.stonemarkId === 'd16-relocation-target', { relocationSave, evidenceRevisionId: relocated.evidence.revisionId, relocation: relocated.relocation, selectedCandidate: relocatePoint.label, currentRevisionId: changedRevision.latestRevisionId });
  preview.close();
  return reviewId;
}
async function verifyF08McpStdio(): Promise<void> {
  recordStage('F08 通过安装路径exe启动隔离MCP stdio并验证initialize与tools');
  const cli = path.join(activeInstall, 'resources', 'app', 'dist', 'mcp-cli', 'main.js');
  if (!(await exists(cli))) throw new Error(`安装包MCP CLI缺失：${cli}`);
  await withInstalledMcp(async call => {
    const initialized = await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'StoneMark-D16-QA', version: '1.0' } });
    const tools = await call('tools/list', {});
    const toolRows = tools.result?.tools || [];
    addCheck('F08 installed exe MCP stdio完成initialize且提供9个工具', !initialized.error && toolRows.length === 9, { serverInfo: initialized.result?.serverInfo, protocolVersion: initialized.result?.protocolVersion, tools: toolRows.map((item: any) => item.name) });
    const requiredToolNames = ['review_claim_batch', 'evidence_get', 'review_submit_fix', 'review_finish_attempt'];
    addCheck('F08 MCP发布claim/readEvidence/report/finish生命周期工具', requiredToolNames.every(name => toolRows.some((item: any) => item.name === name)), { requiredToolNames, actual: toolRows.map((item: any) => item.name) });
  });
}
async function withInstalledMcp<T>(run: (call: (method: string, params?: unknown) => Promise<any>) => Promise<T>): Promise<T> {
  const exe = path.join(activeInstall, 'StoneMark.exe');
  const cli = path.join(activeInstall, 'resources', 'app', 'dist', 'mcp-cli', 'main.js');
  if (!(await exists(cli))) throw new Error(`安装包 MCP CLI 缺失：${cli}`);
  const env = { ...isolationEnv, ELECTRON_RUN_AS_NODE: '1' };
  const child = await startOwned(exe, [cli], env, 'installed-mcp-workflow', { stdin: 'pipe' });
  const lines = createInterface({ input: child.stdout! });
  let nextId = 0;
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  lines.on('line', line => {
    let message: any;
    try { message = JSON.parse(line); } catch { return; }
    if (typeof message.id !== 'number') return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(String(message.error.message || 'MCP请求失败')));
    else waiter.resolve(message);
  });
  const call = (method: string, params: unknown = {}): Promise<any> => {
    const id = ++nextId;
    const response = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP响应超时：${method}`)); }, 30000);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return response;
  };
  try {
    const initialized = await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'StoneMark-D16-QA', version: '1.0' } });
    if (initialized.error || !initialized.result?.serverInfo) throw new Error('installed MCP initialize 未返回 serverInfo。');
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return await run(call);
  } finally {
    child.stdin!.end();
    lines.close();
    await waitFor('installed MCP 工作流进程退出', async () => child.exitCode, value => value !== null, 15000);
  }
}
function mcpTextResult(response: any): any {
  const text = response?.result?.content?.find((item: any) => item.type === 'text')?.text;
  if (!text) throw new Error('MCP工具没有返回可读取的文本结果。');
  const parsed = JSON.parse(text);
  if (response.result?.isError) throw new Error(String(parsed?.error ?? 'MCP工具返回错误。'));
  return parsed;
}
async function verifyF04McpFeedbackLifecycle(reviewId: string): Promise<{ batchId: string; attemptId: string }> {
  recordStage('F04 installed MCP 对实际 UI 草稿执行批次领取、证据读取、回报与结束');
  const feedbackStarted = Date.now();
  await loadManagementKey();
  const operationId = randomUUID();
  const drafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const draft = drafts.items?.find((item: any) => item.reviewId === reviewId);
  if (!draft?.version) throw new Error(`F04 UI 草稿不存在或版本无效：${reviewId}`);
  const revisionHistory = await serviceCall('revision_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const expectedTargetRevision = draft.relocation?.revisionId ?? revisionHistory.latestRevisionId;
  const created = await serviceCall('feedback_batch_create', { workspaceId: oldWorkspaceId, input: { requestId: `d16-feedback-${runId}-${operationId}`, host: 'codex', items: [{ reviewId, version: draft.version }] } });
  if (!created?.batchId) throw new Error('F04 无法通过隔离 service 创建发布批次。');
  let attemptId = '';
  await withInstalledMcp(async call => {
    const tools = await call('tools/call', { name: 'review_claim_batch', arguments: { workspaceId: oldWorkspaceId, batchId: created.batchId, requestId: `d16-claim-${runId}-${operationId}` } });
    const attempt = mcpTextResult(tools);
    attemptId = attempt.attemptId;
    if (!attemptId) throw new Error('MCP claim 未返回 attemptId。');
    const evidenceId = draft.evidence?.evidenceId;
    const evidence = await call('tools/call', { name: 'evidence_get', arguments: { workspaceId: oldWorkspaceId, batchId: created.batchId, evidenceId } });
    const evidenceMeta = JSON.parse(evidence.result?.content?.find((item: any) => item.type === 'text')?.text ?? '{}');
    if (evidenceMeta.evidenceId !== evidenceId || !Number.isFinite(evidenceMeta.sizeBytes)) throw new Error('MCP evidence_get 未返回原草稿证据元数据。');
    const sourceFile = path.join(sourceA, 'modules', 'orders', 'hover-menu.html');
    const sourceBefore = await readFile(sourceFile, 'utf8');
    const changedForAttempt = sourceBefore.replace(/id="target(?:-a)?"/u, value => `${value} data-d16-mcp-retest="${operationId}"`);
    if (changedForAttempt === sourceBefore) throw new Error('F04领取后未找到隔离页面目标，拒绝提交未改变的文件哈希。');
    await writeFile(sourceFile, changedForAttempt, 'utf8');
    await desktopCdp!.evaluate(`window.stonemarkDesktop.refreshRevisions(${JSON.stringify(oldWorkspaceId)})`);
    const afterClaimRevision = await waitFor('F04 MCP领取后源代码变更形成后续修订', () => serviceCall('revision_list', { workspaceId: oldWorkspaceId, offset: 0 }), (value: any) => value.latestRevisionId && value.latestRevisionId !== revisionHistory.latestRevisionId && value.status?.state === 'ready', 45000);
    const changedSourceSha = await hashFile(sourceFile);
    const reportResult = await call('tools/call', { name: 'review_submit_fix', arguments: { workspaceId: oldWorkspaceId, batchId: created.batchId, attemptId, requestId: `d16-report-${runId}-${operationId}`, finishAttempt: false, items: [{ reviewId, result: 'fixed', note: 'D16 隔離工作流確認頁面變更並完成復核。', targetCheck: { checkedRevisionId: revisionHistory.latestRevisionId, evidenceRevisionId: draft.evidence.revisionId, targetRevisionId: expectedTargetRevision, outcome: 'unique', rationale: `MCP领取时以${revisionHistory.latestRevisionId}为起始修订，目标定位修订为${expectedTargetRevision}；领取后生成${afterClaimRevision.latestRevisionId}并报告真实变更。` }, retestMethod: '通过installed-app UI在领取后的后续冻结修订上人工复验。', changes: [{ path: 'modules/orders/hover-menu.html', state: 'present', sha256: changedSourceSha }] }] } });
    mcpTextResult(reportResult);
    mcpTextResult(await call('tools/call', { name: 'review_finish_attempt', arguments: { workspaceId: oldWorkspaceId, batchId: created.batchId, attemptId } }));
  });
  const ready = await waitFor('F04 service 状态进入待复验', () => serviceCall('review_issue_get', { workspaceId: oldWorkspaceId, reviewId }), (value: any) => value.item?.status === 'readyForReview', 20000);
  report.timings.push({ phase: 'F04 MCP report to readyForReview', elapsedMs: Date.now() - feedbackStarted, reviewId, batchId: created.batchId });
  await trustedClick('#feedback-issues-open');
  await waitFor('F04 安装应用问题管理面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#feedback-panel')?.open)`), Boolean, 15000);
  const issueButton = await waitFor('F04 UI 呈现待复验问题', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#feedback-items [data-review-id="${reviewId}"]'))`), Boolean, 15000);
  await trustedClick(`#feedback-items [data-review-id="${reviewId}"]`);
  await waitFor('F04 UI 复验详情加载原问题证据', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#feedback-detail')?.textContent.includes('待复验')&&document.querySelector('#feedback-detail img')?.getAttribute('src'))`), Boolean, 15000);
  await trustedClickByText('#feedback-detail', '问题复验与修订对比');
  await waitFor('F04 人工复验面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#verification-panel')?.open)`), Boolean, 15000);
  const verificationReady = await waitFor('F04复验详情/原始证据图/修订列表加载完成且关联按钮可用', () => desktopCdp!.evaluate(`(()=>{const revision=document.querySelector('#verification-revision'),image=document.querySelector('#verification-evidence'),link=document.querySelector('#verification-link');return {revision:revision?.value||'',image:{src:image?.getAttribute('src')||'',complete:Boolean(image?.complete),width:image?.naturalWidth||0},linkDisabled:Boolean(link?.disabled),message:document.querySelector('#verification-message')?.textContent||''}})()`), value => Boolean(value.revision && value.image.complete && value.image.width > 0 && !value.linkDisabled), 20000);
  const verificationRevision = verificationReady.revision;
  await desktopCdp!.evaluate(`document.querySelector('#verification-link-reason').focus()`);
  await desktopCdp!.call('Input.insertText', { text: 'D16 installed app 人工复验：已在目标页面核对原证据。' });
  await desktopCdp!.evaluate(`(()=>{const message=document.querySelector('#verification-message');window.__d16VerificationLinkSuccess='';new MutationObserver(records=>{for(const record of records){const values=[record.target?.textContent||'',...[...(record.addedNodes||[])].map(node=>node.textContent||'')];const success=values.find(value=>value.includes('处理结果已保存。'));if(success)window.__d16VerificationLinkSuccess=success}}).observe(message,{subtree:true,childList:true,characterData:true,characterDataOldValue:true})})()`);
  await trustedClick('#verification-link');
  const linked = await waitFor('F04 人工关联写入实际修订和服务状态', async () => {
    const message = await desktopCdp!.evaluate(`document.querySelector('#verification-message')?.textContent||''`);
    const successObserved = await desktopCdp!.evaluate(`window.__d16VerificationLinkSuccess||''`);
    const issue = await serviceCall('review_issue_get', { workspaceId: oldWorkspaceId, reviewId });
    return { message, successObserved, item: issue.item };
  }, value => value.successObserved.includes('处理结果已保存。') && value.item?.reviewRevisionId === verificationRevision, 20000);
  const verificationHistory = await serviceCall('review_verification_get', { workspaceId: oldWorkspaceId, reviewId, batchId: created.batchId });
  const linkedHistory = verificationHistory.history?.filter((entry: any) => entry.kind === 'revision-linked' && entry.revisionId === verificationRevision && entry.message.includes('D16 installed app 人工复验')) ?? [];
  const passEnabled = await waitFor('F04关联成功后人工通过按钮解锁', () => desktopCdp!.evaluate(`!document.querySelector('#verification-pass')?.disabled`), Boolean, 10000);
  await trustedClick('#verification-pass');
  const passed = await waitFor('F04 人工通过写入历史', () => serviceCall('review_issue_get', { workspaceId: oldWorkspaceId, reviewId }), (value: any) => value.item?.status === 'passed', 20000);
  await trustedClick('#verification-close');
  addCheck('F04 installed MCP claim/readEvidence/report/finish 后 UI 展示原证据并人工通过留历史', Boolean(ready.item.status === 'readyForReview' && issueButton && attemptId && linked.item?.reviewRevisionId === verificationRevision && linkedHistory.length > 0 && passEnabled && passed.item.status === 'passed'), { reviewId, batchId: created.batchId, attemptId, pendingStatus: ready.item.status, finalStatus: passed.item.status, verificationRevision, linkedMessage: linked.message, successObserved: linked.successObserved, reviewRevisionId: linked.item?.reviewRevisionId, linkedHistory });
  return { batchId: created.batchId, attemptId };
}
async function verifyF10ServiceAndRendererRecovery(): Promise<void> {
  recordStage('F10 隔离 service stop/retry 与 native renderer crash 的 dirty/query/hash 恢复');
  if (!desktopCdp || !inspectorCdp) throw new Error('F10 缺少桌面连接。');
  let preview = await connectPreviewPage();
  const initial = await desktopCdp.evaluate('window.stonemarkDesktop.previewState()');
  await desktopCdp.evaluate(`window.stonemarkDesktop.openPage(${JSON.stringify(oldWorkspaceId)},${JSON.stringify(initial.revisionId)},${JSON.stringify(initial.scenarioId ?? null)},'orders.hover')`);
  await waitFor('F10切换至包含输入框的隔离演示页面', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.pageId === 'orders.hover' && value.revisionId === initial.revisionId, 20000);
  preview.close();
  preview = await connectPreviewPage();
  const before = await desktopCdp.evaluate('window.stonemarkDesktop.previewState()');
  const serviceBefore: any = await serviceStatus();
  const dirtyUrl = await preview.evaluate(`(()=>{const u=new URL(location.href);u.searchParams.set('d16Fixture','dirty-retry');u.hash='保留-滚动-状态';history.replaceState({},'',u.href);return location.href})()`);
  const dirtyBefore = await preview.evaluate(`(()=>{document.body.style.minHeight='1800px';const input=document.querySelector('#d16-recovery-input');if(!input)throw Error('隔离恢复输入框缺失');window.__d16TrustedInput=false;input.addEventListener('input',event=>{window.__d16TrustedInput=event.isTrusted},{once:true});input.focus();return {url:location.href,scrollY,value:input.value}})()`);
  const dirtyTupleBefore = await desktopCdp.evaluate('window.stonemarkDesktop.previewState()');
  if (dirtyTupleBefore?.workspaceId !== oldWorkspaceId || dirtyTupleBefore.revisionId !== before.revisionId || dirtyTupleBefore.pageId !== before.pageId || new URL(dirtyTupleBefore.pagePath ? `http://fixture/${dirtyTupleBefore.pagePath}` : dirtyUrl).pathname !== new URL(dirtyUrl).pathname) throw new Error(`F10 service恢复准备时工作区tuple与原画布不符：${JSON.stringify({ before, dirtyTupleBefore, dirtyUrl })}`);
  report.stages.push({ name: 'F10 retry前冻结画布身份与敏感query/hash测试值', at: new Date().toISOString(), detail: { workspaceId: dirtyTupleBefore.workspaceId, revisionId: dirtyTupleBefore.revisionId, pageId: dirtyTupleBefore.pageId, entryPageId: dirtyTupleBefore.entryPageId, scenarioId: dirtyTupleBefore.scenarioId, url: dirtyBefore.url, scrollY: dirtyBefore.scrollY } });
  await preview.call('Input.insertText', { text: 'D16 service恢复可信输入' });
  const trustedInput = await waitFor('F10恢复输入通过可信CDP事件触发dirty状态', async () => ({
    input: await preview.evaluate(`({trusted:window.__d16TrustedInput===true,value:document.querySelector('#d16-recovery-input')?.value||''})`),
    state: await desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'),
  }), (value: any) => value.input.trusted && value.input.value === 'D16 service恢复可信输入' && value.state?.hasUnsavedInput === true, 10000);
  addCheck('F10 service重试前通过真实CDP输入生成dirty且isTrusted为true', trustedInput.input.trusted && trustedInput.input.value === 'D16 service恢复可信输入' && trustedInput.state.hasUnsavedInput === true, { ...trustedInput, before: dirtyTupleBefore });
  const fixtureScroll = await preview.evaluate(`(()=>{window.scrollTo(0,321);return {scrollY,innerHeight,documentHeight:document.documentElement.scrollHeight,devicePixelRatio}})()`);
  const fixtureScrollApplied = Number.isFinite(fixtureScroll.scrollY) && fixtureScroll.scrollY > 0 && Math.abs(fixtureScroll.scrollY - 321) <= 2;
  addCheck('F10 retry滚动值由隔离fixture布局准备并实际应用', fixtureScrollApplied, { ...fixtureScroll, requestedScrollY: 321, acceptedCssPixelRange: [319, 323], note: '按CSS像素记录，并保留devicePixelRatio用于解释浮点布局误差' });
  report.stages.push({ name: 'F10 trusted dirty输入与fixture滚动值已核验，准备停止本轮service', at: new Date().toISOString(), detail: { trustedInput: trustedInput.input, hasUnsavedInput: trustedInput.state.hasUnsavedInput, scroll: fixtureScroll, originalTuple: dirtyTupleBefore } });
  await stopOwnedService({ pid: serviceBefore.pid, instanceId: serviceBefore.instanceId, executablePath: await processExecutable(serviceBefore.pid) });
  report.stages.push({ name: 'F10 本轮service已按身份停止，开始UI retry', at: new Date().toISOString(), detail: { workspaceId: before.workspaceId, revisionId: before.revisionId, pageId: before.pageId, pagePath: before.pagePath, url: dirtyBefore.url, serviceBefore: { pid: serviceBefore.pid, instanceId: serviceBefore.instanceId } } });
  await trustedClick('#settings-open');
  await waitFor('F10 service诊断设置面板可见', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#settings-panel')?.open)`), Boolean, 10000);
  await trustedClick('#settings-retry');
  const serviceAfter: any = await waitFor('F10 desktop.retry 自动复用隔离 pipe 启动新 service', () => desktopCdp!.evaluate('window.stonemarkDesktop.getServiceStatus()'), (value: any) => value?.ready === true && value.instanceId !== serviceBefore.instanceId, 45000);
  report.stages.push({ name: 'F10 desktop.retry已返回新的ready service身份', at: new Date().toISOString(), detail: { serviceAfter: { pid: serviceAfter.pid, instanceId: serviceAfter.instanceId, ready: serviceAfter.ready }, previousInstanceId: serviceBefore.instanceId } });
  await trustedClick('#settings-close');
  const recoveryNotice = await waitFor('F10 service 重启真实恢复提示', () => desktopCdp!.evaluate(`(async()=>{const preview=await window.stonemarkDesktop.previewState();return {shown:!document.querySelector('#recovery-notice')?.hidden,reason:document.querySelector('#recovery-reason')?.textContent||'',workspaceId:preview?.workspaceId}})()`), value => value.shown && value.workspaceId === oldWorkspaceId, 15000);
  const requestRecovery = trustedClick('#recovery-page');
  const dirtyDialog = await waitFor('F10 dirty 预览恢复要求用户确认', () => desktopCdp!.evaluate(`({open:document.querySelector('#restart-preview-dialog')?.open===true,notice:!document.querySelector('#recovery-notice')?.hidden})`), value => value.open || !value.notice, 10000);
  report.stages.push({ name: 'F10 retry恢复通知及dirty确认状态已读取', at: new Date().toISOString(), detail: { recoveryNotice, dirtyDialog, recoveryPageVisible: await desktopCdp!.evaluate(`!!document.querySelector('#recovery-page')?.getClientRects().length`), originalTuple: dirtyTupleBefore } });
  if (dirtyDialog.open) await trustedClick('#confirm-preview-restart');
  await requestRecovery;
  preview.close();
  const retryCanvasReady = await waitFor('F10 retry确认后dialog关闭、恢复提示清理且原tuple保留', () => desktopCdp!.evaluate(`(async()=>{const state=await window.stonemarkDesktop.previewState();return {dialogOpen:document.querySelector('#restart-preview-dialog')?.open===true,recoveryNoticeVisible:!document.querySelector('#recovery-notice')?.hidden,state}})()`), (value: any) => !value.dialogOpen && !value.recoveryNoticeVisible && value.state?.workspaceId === dirtyTupleBefore.workspaceId && value.state?.revisionId === dirtyTupleBefore.revisionId && value.state?.pageId === dirtyTupleBefore.pageId && value.state?.entryPageId === dirtyTupleBefore.entryPageId && value.state?.scenarioId === dirtyTupleBefore.scenarioId, 20000);
  report.stages.push({ name: 'F10 retry确认后主画布tuple和modal状态完成恢复', at: new Date().toISOString(), detail: retryCanvasReady });
  preview = await connectPreviewPage(before.pagePath);
  const restoredDirty = await waitFor('F10 retry 后同一画布页恢复', () => preview.evaluate(`({url:location.href,scrollY,inputs:[...document.querySelectorAll('input,textarea')].map(x=>x.value)})`), value => new URL(value.url).pathname === new URL(dirtyUrl).pathname && new URL(value.url).search === new URL(dirtyUrl).search && new URL(value.url).hash === new URL(dirtyUrl).hash, 20000);
  const afterRetry = await desktopCdp.evaluate('window.stonemarkDesktop.previewState()');
  const retryTupleMatches = afterRetry?.workspaceId === dirtyTupleBefore.workspaceId && afterRetry.revisionId === dirtyTupleBefore.revisionId && afterRetry.pageId === dirtyTupleBefore.pageId && afterRetry.entryPageId === dirtyTupleBefore.entryPageId && afterRetry.scenarioId === dirtyTupleBefore.scenarioId;
  const retryRecoveryValid = Boolean(dirtyDialog.open && serviceAfter.ready && recoveryNotice.workspaceId === oldWorkspaceId && retryTupleMatches && new URL(restoredDirty.url).pathname === new URL(dirtyUrl).pathname && new URL(restoredDirty.url).search === new URL(dirtyUrl).search && new URL(restoredDirty.url).hash === new URL(dirtyUrl).hash);
  addCheck('F10 service retry 保持当前 workspace/revision/page/entry/scene/query/hash 且尊重 dirty 确认', retryRecoveryValid, { before: dirtyTupleBefore, serviceBefore: { pid: serviceBefore.pid, instanceId: serviceBefore.instanceId }, serviceAfter: { pid: serviceAfter.pid, instanceId: serviceAfter.instanceId }, recoveryNotice, dirtyDialog, dirtyBefore, restoredDirty, afterRetry, retryTupleMatches });
  if (!retryRecoveryValid) throw new Error(`F10 service retry 恢复元组、敏感地址或 dirty 确认不符合预期：${JSON.stringify({ dirtyDialog, serviceAfter, recoveryNotice, restoredDirty, afterRetry, retryTupleMatches })}`);
  await captureScreenshots('F10-service-retry-restored', before.pagePath);
  const crashPreview = await connectPreviewPage();
  const crashUrl = await crashPreview.evaluate('location.href');
  const nativeCrashTarget = await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));const view=w?.contentView?.children?.find(v=>v.webContents&&!v.webContents.isDestroyed()&&v.getVisible());return view?{id:view.webContents.id,url:view.webContents.getURL(),visible:view.getVisible(),bounds:view.getBounds(),windowBounds:w.getBounds()}:null})()`);
  if (!nativeCrashTarget?.visible || new URL(nativeCrashTarget.url).pathname !== new URL(crashUrl).pathname) throw new Error(`F10 renderer crash目标不是当前可见原生预览：${JSON.stringify({ nativeCrashTarget, crashUrl })}`);
  report.stages.push({ name: 'F10 renderer crash前精确native WebContents身份与当前URL已核验', at: new Date().toISOString(), detail: { nativeCrashTarget, crashUrl, tuple: await desktopCdp.evaluate('window.stonemarkDesktop.previewState()') } });
  await inspectorCdp.evaluate(`(()=>{const {webContents}=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))})('electron');const target=webContents.fromId(${nativeCrashTarget.id});if(!target||target.getURL()!==${JSON.stringify(nativeCrashTarget.url)})throw Error('核验后的native预览身份已变化');target.forcefullyCrashRenderer();return true})()`);
  preview.close();
  crashPreview.close();
  const crashNotice = await waitFor('F10 renderer crash 提示可操作', () => desktopCdp!.evaluate(`(async()=>{const preview=await window.stonemarkDesktop.previewState();return {shown:!document.querySelector('#recovery-notice')?.hidden,pageDisabled:document.querySelector('#recovery-page')?.disabled,workspaceId:preview?.workspaceId}})()`), value => value.shown && !value.pageDisabled && value.workspaceId === oldWorkspaceId, 20000);
  const recoveryClicked = trustedClick('#recovery-page');
  const crashOutcome = await waitFor('F10 renderer crash按应用实际行为完成恢复或弹出确认', () => desktopCdp!.evaluate(`({dialog:document.querySelector('#restart-preview-dialog')?.open===true,notice:!document.querySelector('#recovery-notice')?.hidden})`), value => value.dialog || !value.notice, 15000);
  if (crashOutcome.dialog) await trustedClick('#confirm-preview-restart');
  await recoveryClicked;
  const crashRestored = await waitFor('F10 renderer crash 后原修订页面重建', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === oldWorkspaceId && value.revisionId === before.revisionId && value.pageId === before.pageId, 30000);
  const crashCanvasReady = await waitFor('F10 crash恢复后dialog关闭、恢复提示清理且完整tuple保留', () => desktopCdp!.evaluate(`(async()=>{const state=await window.stonemarkDesktop.previewState();return {dialogOpen:document.querySelector('#restart-preview-dialog')?.open===true,recoveryNoticeVisible:!document.querySelector('#recovery-notice')?.hidden,state}})()`), (value: any) => !value.dialogOpen && !value.recoveryNoticeVisible && value.state?.workspaceId === oldWorkspaceId && value.state.revisionId === before.revisionId && value.state.pageId === before.pageId && value.state.entryPageId === before.entryPageId && value.state.scenarioId === before.scenarioId, 20000);
  report.stages.push({ name: 'F10 crash确认后主画布tuple和modal状态完成恢复', at: new Date().toISOString(), detail: crashCanvasReady });
  const crashPreviewRestored = await connectPreviewPage(before.pagePath);
  const afterCrashUrl = await waitFor('F10 renderer crash 页面地址恢复', () => crashPreviewRestored.evaluate('location.href'), value => new URL(value).pathname === new URL(crashUrl).pathname && new URL(value).search === new URL(crashUrl).search && new URL(value).hash === new URL(crashUrl).hash, 20000);
  const crashRecoveryValid = Boolean(crashNotice.shown && crashRestored.workspaceId === oldWorkspaceId && crashRestored.revisionId === before.revisionId && crashRestored.pageId === before.pageId && crashRestored.entryPageId === before.entryPageId && crashRestored.scenarioId === before.scenarioId && new URL(afterCrashUrl).pathname === new URL(crashUrl).pathname && new URL(afterCrashUrl).search === new URL(crashUrl).search && new URL(afterCrashUrl).hash === new URL(crashUrl).hash);
  addCheck('F10 renderer crash 后通过 UI 重开冻结当前页并保留原修订/query/hash', crashRecoveryValid, { crashNotice, crashOutcome, crashUrl, nativeCrashTarget, afterCrashUrl, restored: { workspaceId: crashRestored.workspaceId, revisionId: crashRestored.revisionId, pageId: crashRestored.pageId, entryPageId: crashRestored.entryPageId, scenarioId: crashRestored.scenarioId } });
  if (!crashRecoveryValid) throw new Error(`F10 renderer crash恢复未保留冻结画布元组与地址：${JSON.stringify({ crashNotice, crashOutcome, crashUrl, afterCrashUrl, crashRestored })}`);
  await captureScreenshots('F10-renderer-recovered', before.pagePath);
  crashPreviewRestored.close();
  preview.close();
}
async function verifyInstallerRefusesActiveAttempt(reviewId: string): Promise<void> {
  recordStage('升级安全负向用例：MCP 活动 attempt 时 installer 应拒绝且保留任务');
  await loadManagementKey();
  const operationId = randomUUID();
  const drafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const draft = drafts.items?.find((item: any) => item.reviewId === reviewId);
  if (!draft) throw new Error(`安装拒绝夹具问题草稿不存在：${reviewId}`);
  const created = await serviceCall('feedback_batch_create', { workspaceId: oldWorkspaceId, input: { requestId: `d16-refusal-${runId}-${operationId}`, host: 'codex', items: [{ reviewId, version: draft.version }] } });
  const batchId = created.batchId;
  let attemptId = '';
  await withInstalledMcp(async call => {
    const response = await call('tools/call', { name: 'review_claim_batch', arguments: { workspaceId: oldWorkspaceId, batchId, requestId: `d16-active-${runId}-${operationId}` } });
    attemptId = mcpTextResult(response).attemptId;
  });
  if (!attemptId) throw new Error('活动 attempt 夹具未能领取。');
  const serviceBefore: any = await serviceStatus();
  if (!serviceBefore?.ready || !serviceBefore.pid || !serviceBefore.instanceId) throw new Error('活动attempt安装拒绝用例缺少可核身份的本轮service。');
  const serviceExecutable = await processExecutable(serviceBefore.pid);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const installer = path.resolve(newInstaller!);
  if (!within(runRoot, activeInstall)) throw new Error('拒绝对隔离run目录之外执行活动attempt安装拒绝用例。');
  const refused = spawn(installer, ['/S', `/D=${activeInstall}`], { cwd: runRoot, env: isolationEnv, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] });
  ownedChildren.push({ label: 'active-attempt-upgrade-refusal', process: refused });
  refused.stdout?.on('data', data => stdout.push(Buffer.from(data)));
  refused.stderr?.on('data', data => stderr.push(Buffer.from(data)));
  const exit = await waitFor('installer 对活动 attempt 作出拒绝响应', async () => refused.exitCode, value => value !== null, 120000);
  const active = await serviceCall('feedback_batch_get', { workspaceId: oldWorkspaceId, batchId });
  const stdoutText = Buffer.concat(stdout).toString('utf8');
  const stderrText = Buffer.concat(stderr).toString('utf8');
  const localized = /正在写入或活动评审任务/u.test(stderrText);
  const activeBatch = active?.attempt ?? active?.batch?.attempt ?? null;
  const serviceAfter: any = await serviceStatus();
  const sameService = serviceAfter.ready === true && serviceAfter.pid === serviceBefore.pid && serviceAfter.instanceId === serviceBefore.instanceId;
  const sameExecutable = await processMatches(serviceBefore.pid, serviceExecutable);
  addCheck('活动attempt因中文忙碌诊断使installer非零拒绝，任务和service身份均保留', exit !== 0 && localized && activeBatch?.attemptId === attemptId && sameService && sameExecutable, { exitCode: exit, expectedDiagnostic: '正在写入或活动评审任务', stderr: stderrText.slice(0, 1200), stdout: stdoutText.slice(0, 1200), localized, attemptId, activeBatch, serviceBefore: { pid: serviceBefore.pid, instanceId: serviceBefore.instanceId, executable: serviceExecutable }, serviceAfter: { ready: serviceAfter.ready, pid: serviceAfter.pid, instanceId: serviceAfter.instanceId }, sameExecutable });
  await withInstalledMcp(async call => {
    const finish = await call('tools/call', { name: 'review_finish_attempt', arguments: { workspaceId: oldWorkspaceId, batchId, attemptId } });
    mcpTextResult(finish);
  });
}
async function verifyNarrowKeyboardAndTiming(): Promise<void> {
  if (!desktopCdp || !inspectorCdp) throw new Error('D16桌面CDP缺失');
  recordStage('F02/F10 740×520视口键盘访问与焦点可达性');
  const original = await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));return w?{width:w.getBounds().width,height:w.getBounds().height}:null})()`);
  try {
    await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(!w)throw Error('shell window missing');w.setSize(740,520)})()`);
    const size = await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow,screen}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));return {bounds:w.getBounds(),contentBounds:w.getContentBounds(),minimumSize:w.getMinimumSize(),scaleFactor:screen.getDisplayMatching(w.getBounds()).scaleFactor}})()`);
    await desktopCdp.evaluate(`document.querySelector('#settings-close').click()`);
    await desktopCdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab' });
    await desktopCdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab' });
    const focus = await desktopCdp.evaluate(`({id:document.activeElement?.id,label:document.activeElement?.getAttribute('aria-label')||document.activeElement?.textContent||'',visible:!!document.activeElement?.getClientRects().length})`);
    await trustedClick('#settings-open');
    const panel = await waitFor('窄窗设置入口通过按钮打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#settings-panel')?.open)`), Boolean);
    await captureScreenshots('D16-740x520-keyboard', undefined, false);
    const contentFits = size.contentBounds.width > 0 && size.contentBounds.height > 0 && size.contentBounds.width <= 740 && size.contentBounds.height <= 520;
    const frameWithinWindowsTolerance = size.bounds.width >= 740 && size.bounds.width <= 742 && size.bounds.height >= 520 && size.bounds.height <= 522;
    addCheck('740×520窄窗内容区域、有限外框和设置焦点可用', contentFits && frameWithinWindowsTolerance && size.minimumSize[0] >= 740 && size.minimumSize[1] >= 520 && focus.visible && panel, { requestedWindowSize: { width: 740, height: 520 }, actualWindowBounds: size.bounds, actualContentBounds: size.contentBounds, minimumSize: size.minimumSize, displayScaleFactor: size.scaleFactor, acceptedOuterFrameTolerance: { width: [740, 742], height: [520, 522] }, focus, panel });
    await desktopCdp.evaluate(`document.querySelector('#settings-close').click()`);
  } finally {
    if (original) await inspectorCdp.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');const w=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().includes('shell.html'));if(w)w.setSize(${original.width},${original.height})})()`);
  }
}
async function seedLegacyMigrationFixtures(): Promise<void> {
  recordStage('0.1通过installed preload/service API播种可验证的流程与baseline迁移资料');
  const workspaceId = oldWorkspaceId;
  const revisionId = initialRevisionId;
  const registeredPages = await desktopCdp!.evaluate(`(()=>[...document.querySelectorAll('#tree [data-page-id]')].map(item=>item.dataset.pageId))()`);
  if (!registeredPages.includes('orders.list')) throw new Error(`0.1迁移流程的canonical入口未在冻结项目中登记：${JSON.stringify(registeredPages)}`);
  const existing = await desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)');
  const flowId = `d16-seed-${randomUUID()}`;
  const stepId = `d16-seed-step-${randomUUID()}`;
  const flow = {
    flowId,
    workspaceId,
    name: 'D16 0.1升级迁移代表流程',
    revisionId,
    entryPageId: 'orders.list',
    scenarioId: null,
    viewport: { width: 390, height: 844, scale: 1 },
    startMode: 'entry',
    reconstructible: true,
    status: 'saved',
    durationMs: 0,
    steps: [{ kind: 'wait', pageId: 'orders.list', value: '0', stepId, offsetMs: 0, note: '旧版升级迁移资料夹具' }],
  };
  const saved = await desktopCdp!.evaluate(`window.stonemarkDesktop.saveRecordedFlow(${JSON.stringify(flow)},null)`);
  const persistedFlow = await desktopCdp!.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(flowId)})`);
  const seededBaseline = await desktopCdp!.evaluate(`window.stonemarkDesktop.setRevisionBaseline({workspaceId:${JSON.stringify(workspaceId)},revisionId:${JSON.stringify(revisionId)},entryPageId:'orders.list',scenarioId:'review-failure'})`);
  const history = await desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(workspaceId)})`);
  const flowIsPersisted = saved?.flowId === flowId && saved?.status === 'saved' && persistedFlow?.flowId === flowId && persistedFlow?.workspaceId === workspaceId && persistedFlow?.revisionId === revisionId && persistedFlow?.entryPageId === 'orders.list' && persistedFlow?.scenarioId === null && persistedFlow?.startMode === 'entry' && persistedFlow?.reconstructible === true && persistedFlow?.status === 'saved' && persistedFlow?.steps?.some((step: any) => step.kind === 'wait' && step.pageId === 'orders.list');
  const baselineIsPersisted = seededBaseline?.workspaceId === workspaceId && seededBaseline?.revisionId === revisionId && seededBaseline?.entryPageId === 'orders.list' && seededBaseline?.scenarioId === 'review-failure' && history?.baseline?.workspaceId === workspaceId && history.baseline.revisionId === revisionId && history.baseline.entryPageId === 'orders.list' && history.baseline.scenarioId === 'review-failure';
  addCheck('0.1仅以真实installed preload/service API保存canonical流程与baseline迁移夹具，不计旧版F05/F06/F07 GUI通过', flowIsPersisted && baselineIsPersisted, { flowId, existingFlowCount: existing.items?.length ?? null, saved: { flowId: saved?.flowId, status: saved?.status }, persistedFlow, baseline: seededBaseline, historyBaseline: history.baseline, scope: '旧0.1仅用于升级前逻辑数据；UI录制/回放/基线验收在0.2 current-full执行' });
  if (!flowIsPersisted || !baselineIsPersisted) throw new Error(`0.1迁移资料没有经installed API正确持久化：${JSON.stringify({ flowIsPersisted, baselineIsPersisted, saved, persistedFlow, seededBaseline, history: history.baseline })}`);
  report.notes.push('0.1.0迁移资料由已安装预加载API写入并回读，只用于升级保留数据核验，不计旧版F05/F06/F07 GUI通过；0.2.0的F05/F06/F07仍完整走正常UI。');
  await persist();
}

async function beginReplayWindowObservation(flowId: string): Promise<any> {
  if (!inspectorCdp) throw new Error('回放独立窗口观察缺少本轮main Inspector。');
  return inspectorCdp.evaluate(`(()=>{
    const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});
    const {app,BrowserWindow}=req('electron');
    const state={harnessRunId:${JSON.stringify(runId)},flowId:${JSON.stringify(flowId)},knownWindowIds:BrowserWindow.getAllWindows().map(window=>window.id),windows:[],listener:null};
    const record=(item,event,url)=>{if(typeof url==='string')item.urls.push({event,url,at:Date.now()})};
    state.listener=(_event,window)=>{
      if(state.knownWindowIds.includes(window.id)||!window.webContents||window.webContents.isDestroyed())return;
      const contents=window.webContents;
      const item={windowId:window.id,webContentsId:contents.id,createdTitle:window.getTitle(),currentTitle:window.getTitle(),createdAt:Date.now(),currentUrl:contents.getURL(),urls:[],windowRef:window,contentsRef:contents,windowDestroyed:false,contentsDestroyed:false};
      state.windows.push(item);
      record(item,'browser-window-created',contents.getURL());
      item.navigateListener=(_navigationEvent,url)=>record(item,'did-navigate',url);
      item.frameNavigateListener=(_navigationEvent,url,_code,_status,isMainFrame)=>{if(isMainFrame)record(item,'did-frame-navigate',url)};
      item.showListener=()=>{if(!item.windowDestroyed&&!item.contentsDestroyed){item.currentTitle=window.getTitle();item.currentUrl=contents.getURL();record(item,'show',item.currentUrl)}};
      item.titleListener=(_event,title)=>{item.currentTitle=title};
      item.contentsDestroyedListener=()=>{item.contentsDestroyed=true;record(item,'contents-destroyed','')};
      item.windowClosedListener=()=>{item.windowDestroyed=true};
      contents.on('did-navigate',item.navigateListener);
      contents.on('did-frame-navigate',item.frameNavigateListener);
      contents.once('destroyed',item.contentsDestroyedListener);
      window.on('show',item.showListener);
      contents.on('page-title-updated',item.titleListener);
      window.once('closed',item.windowClosedListener);
    };
    globalThis.__d16ReplayWindowObservation=state;
    app.on('browser-window-created',state.listener);
    return {harnessRunId:state.harnessRunId,flowId:state.flowId,knownWindowIds:state.knownWindowIds};
  })()`);
}

async function finishReplayWindowObservation(replayRunId: string): Promise<any> {
  if (!inspectorCdp) throw new Error('回放独立窗口观察缺少本轮main Inspector。');
  return inspectorCdp.evaluate(`(()=>{
    const state=globalThis.__d16ReplayWindowObservation;
    if(!state)return null;
    const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});
    const {app,BrowserWindow}=req('electron');
    app.removeListener('browser-window-created',state.listener);
    for(const window of BrowserWindow.getAllWindows()){
      if(!state.knownWindowIds.includes(window.id)){
        const item=state.windows.find(candidate=>candidate.windowId===window.id);
        if(item&&!item.windowDestroyed&&!item.contentsDestroyed){item.currentTitle=window.getTitle();item.currentUrl=window.webContents.getURL();item.urls.push({event:'terminal-snapshot',url:item.currentUrl,at:Date.now()})}
      }
    }
    for(const item of state.windows){
      if(!item.contentsDestroyed){item.contentsRef.removeListener('did-navigate',item.navigateListener);item.contentsRef.removeListener('did-frame-navigate',item.frameNavigateListener);item.contentsRef.removeListener('page-title-updated',item.titleListener);item.contentsRef.removeListener('destroyed',item.contentsDestroyedListener)}
      if(!item.windowDestroyed){item.windowRef.removeListener('show',item.showListener);item.windowRef.removeListener('closed',item.windowClosedListener)}
    }
    const result={harnessRunId:state.harnessRunId,flowId:state.flowId,replayRunId:${JSON.stringify(replayRunId)},knownWindowIds:state.knownWindowIds,windows:state.windows.map(item=>({windowId:item.windowId,webContentsId:item.webContentsId,createdTitle:item.createdTitle,currentTitle:item.currentTitle,createdAt:item.createdAt,currentUrl:item.currentUrl,urls:item.urls.filter(entry=>entry.url)}))};
    delete globalThis.__d16ReplayWindowObservation;
    return result;
  })()`);
}

async function verifyF05F06RecordingReplayAndF07Baseline(): Promise<void> {
  recordStage('F05/F06 trusted录制跨页动作、保存流程并检查回放');
  const started = Date.now();
  const recordingAnchorBefore = await desktopCdp!.evaluate('window.stonemarkDesktop.previewState()');
  if (recordingAnchorBefore?.pageId !== 'orders.list' || recordingAnchorBefore?.scenarioId !== null) {
    await desktopCdp!.evaluate(`window.stonemarkDesktop.openRevision(${JSON.stringify(oldWorkspaceId)},${JSON.stringify(recordingAnchorBefore.revisionId)},null,false,'orders.list')`);
  }
  const recordingAnchor = await waitFor('F05从冻结修订的项目默认入口启动录制', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.pageId === 'orders.list' && value?.entryPageId === 'orders.list' && value?.scenarioId === null, 20000);
  const priorFlowPage = await desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)');
  const priorFlowIds = new Set((priorFlowPage.items || []).map((flow: any) => flow.flowId));
  const recordingBefore = await desktopCdp!.evaluate(`(async()=>({runtime:await window.stonemarkDesktop.recordingState(),button:(()=>{const e=document.querySelector('#record');const r=e.getBoundingClientRect();return {hidden:e.hidden,disabled:e.disabled,text:e.textContent,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}})()}))()`);
  await desktopCdp!.evaluate(`(()=>{window.__d16RecordClicks=[];const save=e=>window.__d16RecordClicks.push({type:e.type,isTrusted:e.isTrusted,target:e.target?.id||e.target?.closest?.('button')?.id||e.target?.tagName,x:e.clientX,y:e.clientY});document.addEventListener('pointerdown',save,true);document.addEventListener('click',save,true);window.__d16RecordListener=save})()`);
  await trustedClick('#record');
  const recordingStartState = await waitFor('录制操作进入录制中或暂停状态', () => desktopCdp!.evaluate(`(async()=>({runtime:await window.stonemarkDesktop.recordingState(),text:document.querySelector('#recording-status')?.textContent||'',state:document.querySelector('#recording-status')?.dataset.state||'',recordButton:{hidden:document.querySelector('#record')?.hidden,disabled:document.querySelector('#record')?.disabled},resumeButton:{hidden:document.querySelector('#record-resume')?.hidden,disabled:document.querySelector('#record-resume')?.disabled}}))()`), value => value.state === 'recording' || value.state === 'paused', 10000);
  const recordClickDiagnostics = await desktopCdp!.evaluate(`(()=>{document.removeEventListener('pointerdown',window.__d16RecordListener,true);document.removeEventListener('click',window.__d16RecordListener,true);const result=window.__d16RecordClicks||[];delete window.__d16RecordClicks;delete window.__d16RecordListener;return result})()`);
  const recordingStarted = recordingStartState.state === 'recording' && recordingStartState.runtime?.status === 'recording';
  addCheck('F05从项目默认入口开始录制后实际runtime进入recording', recordingStarted, { recordingAnchor, recordingBefore, recordingStartState, trustedClickEvents: recordClickDiagnostics });
  if (!recordingStarted) throw new Error(`F05录制未进入活动状态；已保存runtime及可信点击诊断：${JSON.stringify({ recordingAnchor, recordingBefore, recordingStartState, trustedClickEvents: recordClickDiagnostics })}`);
  const recordingFlowId = recordingStartState.runtime.flow.flowId;
  await clickTreePath('modules/orders/audit.html');
  await waitFor('录制导航落到审计页', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => /audit/u.test(String(value?.pageId || value?.pagePath)), 15000);
  await trustedClick('#record-stop');
  await waitFor('录制停止并保存流程状态', () => desktopCdp!.evaluate(`document.querySelector('#recording-status')?.textContent||''`), value => /已保存|已停止|未录制/u.test(String(value)), 15000);
  const editorOpenedByStop = await waitFor('停止录制自动打开流程编辑器', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#flow-panel')?.open)`), Boolean, 5000).catch(() => false);
  if (!editorOpenedByStop) {
    await trustedClick('#flows-open');
    await waitFor('已保存流程面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#flow-panel')?.open)`), Boolean, 10000);
  }
  const draftPage = await waitFor('本轮录制流程保存到服务', () => desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)'), (page: any) => page.items?.some((flow: any) => !priorFlowIds.has(flow.flowId) && flow.workspaceId === oldWorkspaceId), 20000);
  const newFlow = draftPage.items.find((flow: any) => flow.flowId === recordingFlowId && !priorFlowIds.has(flow.flowId) && flow.workspaceId === oldWorkspaceId);
  const newFlowId = newFlow?.flowId;
  if (!newFlowId) throw new Error('服务列表没有找到本轮新建流程。');
  const draftFlow = await desktopCdp!.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(newFlowId)})`);
  const recordedNavigation = draftFlow.steps?.some((step: any) => step.kind === 'navigate' && step.pageId === 'orders.audit');
  const draftAnchorValid = draftFlow.workspaceId === oldWorkspaceId && draftFlow.revisionId === recordingAnchor.revisionId && draftFlow.entryPageId === 'orders.list' && draftFlow.scenarioId === null && draftFlow.status === 'draft' && recordedNavigation;
  addCheck('F05服务保留本轮流程草稿、默认入口锚点和可信跨页导航步骤', draftAnchorValid, { flowId: newFlowId, status: draftFlow.status, workspaceId: draftFlow.workspaceId, revisionId: draftFlow.revisionId, entryPageId: draftFlow.entryPageId, scenarioId: draftFlow.scenarioId, steps: draftFlow.steps, recordedNavigation });
  if (!draftAnchorValid) throw new Error(`F05本轮草稿锚点或跨页导航步骤不符合预期：${JSON.stringify({ flowId: newFlowId, draftFlow })}`);
  let flowText = await desktopCdp!.evaluate(`document.querySelector('#flow-meta')?.textContent||document.querySelector('#flow-editor-empty')?.textContent||''`);
  if (!editorOpenedByStop) {
    if (draftPage.items?.[0]?.flowId !== newFlowId) throw new Error(`服务流程列表最新项不是本轮流程：${draftPage.items?.[0]?.flowId}`);
    await waitFor('流程列表已加载且包含本轮新流程行', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#flow-items button'))`), Boolean, 15000);
    await trustedClick('#flow-items button');
  }
  const editorState = await waitFor('已打开的流程编辑器锚点匹配本轮冻结流程', () => desktopCdp!.evaluate(`({hasSteps:Boolean(document.querySelector('#flow-steps')?.children.length),meta:document.querySelector('#flow-meta')?.textContent||'',name:document.querySelector('#flow-name')?.value||''})`), value => value.hasSteps && value.meta.includes(`修订 ${draftFlow.revisionId}`) && value.meta.includes(`入口 ${draftFlow.entryPageId}`), 15000);
  flowText = `${editorState.name} · ${editorState.meta}`;
  await trustedClick('#flow-replay-open');
  await waitFor('独立回放区域显示', () => desktopCdp!.evaluate(`document.querySelector('#replay-panel')?.hidden===false`), Boolean, 15000);
  await waitFor('F05目标修订选项加载并可选择本轮冻结修订', () => desktopCdp!.evaluate(`({value:document.querySelector('#replay-revision')?.value,has:[...document.querySelector('#replay-revision')?.options||[]].some(option=>option.value===${JSON.stringify(draftFlow.revisionId)})})`), value => value.has, 15000);
  await desktopCdp!.evaluate(`(()=>{const select=document.querySelector('#replay-revision');select.value=${JSON.stringify(draftFlow.revisionId)};select.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const replayObserverStart = await beginReplayWindowObservation(newFlowId);
  await trustedClick('#replay-start-all');
  const replayTerminal = await waitFor('独立回放实际运行并进入服务可保存的终态', () => desktopCdp!.evaluate('window.stonemarkDesktop.replayState()'), (run: any) => run?.flow?.flowId === newFlowId && ['passed', 'failed', 'stopped'].includes(run.status), 90000);
  const replayWindowObservation = await finishReplayWindowObservation(replayTerminal.runId);
  const replayPersisted = await waitFor('回放终态按本轮runId持久保存到工作区服务', () => desktopCdp!.evaluate(`window.stonemarkDesktop.getReplayRun(${JSON.stringify(replayTerminal.runId)})`), (run: any) => run?.runId === replayTerminal.runId && ['passed', 'failed', 'stopped'].includes(run.status), 20000);
  const savedFlow = await desktopCdp!.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(newFlowId)})`);
  const replayResults = await desktopCdp!.evaluate(`document.querySelector('#replay-results')?.textContent||''`);
  const replayWindow = replayWindowObservation?.windows?.find((window: any) => !replayWindowObservation.knownWindowIds.includes(window.windowId) && String(window.createdTitle).startsWith('StoneMark · 流程回放 ·') && window.webContentsId && window.urls?.length);
  const replayUrl = replayWindow?.urls?.map((item: any) => item.url).filter((url: string) => /^https?:\/\//u.test(url)).at(-1);
  const replaySurfaceIdentityValid = replayWindowObservation?.harnessRunId === runId && replayWindowObservation?.flowId === newFlowId && replayWindowObservation?.replayRunId === replayTerminal.runId && Boolean(replayWindow?.windowId && replayWindow.webContentsId && !replayWindowObservation.knownWindowIds.includes(replayWindow.windowId));
  recordCheck('F05/F06按本轮flow/run身份观察新建独立回放BrowserWindow.webContents', replaySurfaceIdentityValid && Boolean(replayUrl), { replayObserverStart, replayWindowObservation, replayTerminal: { runId: replayTerminal.runId, status: replayTerminal.status, flowId: replayTerminal.flow?.flowId }, replayWindow, replayUrl });
  const replayPortValid = replayUrl ? recordDynamicLoopbackPort('F05/F06实际独立回放BrowserWindow', replayUrl) : false;
  const replayPassed = replayPersisted.status === 'passed' && replayPersisted.nextStepIndex === replayPersisted.flow.steps.length && replayPersisted.results.length === replayPersisted.flow.steps.length && replayPersisted.results.every((result: any, index: number) => result.status === 'passed' && result.index === index) && replayPersisted.flow.flowId === newFlowId && replayPersisted.flow.workspaceId === oldWorkspaceId && replayPersisted.flow.entryPageId === 'orders.list' && replayPersisted.flow.revisionId === draftFlow.revisionId && replayPersisted.flow.status === 'saved' && savedFlow.status === 'saved' && savedFlow.flowId === newFlowId && savedFlow.steps.some((step: any) => step.kind === 'navigate' && step.pageId === 'orders.audit');
  addCheck('F05/F06 trusted跨页流程已保存且完整回放run终态全部通过', replayPassed, { elapsedMs: Date.now() - started, flowText, flowId: newFlowId, savedFlow, liveRun: replayTerminal, persistedRun: replayPersisted, replayWindowObservation, resultText: replayResults });
  recordCheck('F05/F06独立回放BrowserWindow.webContents使用动态高位loopback端口', replaySurfaceIdentityValid && replayPortValid, { replayObserverStart, replayWindowObservation, replayTerminalRunId: replayTerminal.runId, replayWindow, replayUrl, acceptedRange: [49152, 65535] });
  await trustedClick('#flow-close');
  await waitFor('关闭流程面板后回放区域同步收起', () => desktopCdp!.evaluate(`({dialog:document.querySelector('#flow-panel')?.open===true,replayHidden:document.querySelector('#replay-panel')?.hidden!==false})`), value => !value.dialog && value.replayHidden, 10000);
  const nullSceneDefaults = await saveWorkspaceDefaultsThroughUi('orders.detail', '__none__');
  const customNullState = await reopenWorkspaceUsingHome(sourceA);
  addCheck('F05工作区设置只影响新会话且默认自定义入口与明确null scene实际应用', customNullState.entryPageId === 'orders.detail' && customNullState.pageId === 'orders.detail' && customNullState.scenarioId === null && nullSceneDefaults.settings.settings.defaultEntryPageId === 'orders.detail' && nullSceneDefaults.settings.settings.defaultScenarioId === null, { settings: nullSceneDefaults.settings, state: customNullState });
  await verifyCustomEntryRecordingReplay('orders.detail', null, '自定义入口·明确无场景');
  const noncanonicalSceneDefaults = await saveWorkspaceDefaultsThroughUi('orders.detail', 'review-failure');
  const customScenarioState = await reopenWorkspaceUsingHome(sourceA);
  addCheck('F05非null场景保留显式自定义入口，且与冻结场景默认入口不同', customScenarioState.entryPageId === 'orders.detail' && customScenarioState.pageId === 'orders.detail' && customScenarioState.scenarioId === 'review-failure' && noncanonicalSceneDefaults.settings.settings.defaultEntryPageId === 'orders.detail' && noncanonicalSceneDefaults.settings.settings.defaultScenarioId === 'review-failure', { settings: noncanonicalSceneDefaults.settings, state: customScenarioState, sceneDefaultEntryPageId: 'orders.list', explicitEntryPageId: 'orders.detail' });
  await verifyCustomEntryRecordingReplay('orders.detail', 'review-failure', '场景入口·非null场景与显式不同入口');
  recordStage('F07设置旧修订baseline并通过原生演示入口验证revision tuple');
  await waitFor('F07修订列表含旧版固定R1', () => desktopCdp!.evaluate(`({enabled:!document.querySelector('#revision')?.disabled,has:[...document.querySelector('#revision')?.options||[]].some(option=>option.value===${JSON.stringify(initialRevisionId)})})`), value => value.enabled && value.has, 15000);
  await trustedSelectValue('#revision', initialRevisionId);
  await waitFor('F07修订场景选择器已从R1刷新', () => desktopCdp!.evaluate(`({enabled:!document.querySelector('#scenario')?.disabled,has:[...document.querySelector('#scenario')?.options||[]].some(option=>option.value==='review-failure')})`), value => value.enabled && value.has, 15000);
  await trustedSelectValue('#scenario', 'review-failure');
  await trustedClick('#set-baseline');
  await waitFor('基线确认框打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#set-baseline-dialog')?.open)`), Boolean, 10000);
  const selectedBaseline = await desktopCdp!.evaluate(`({workspaceId:document.querySelector('#set-baseline-dialog')?.dataset.workspaceId,revisionId:document.querySelector('#set-baseline-dialog')?.dataset.revisionId,entryPageId:document.querySelector('#set-baseline-dialog')?.dataset.entryPageId,scenarioId:document.querySelector('#set-baseline-dialog')?.dataset.scenarioId||null,summary:document.querySelector('#set-baseline-summary')?.textContent||''})`);
  if (selectedBaseline.workspaceId !== oldWorkspaceId || selectedBaseline.revisionId !== initialRevisionId || !selectedBaseline.entryPageId || selectedBaseline.scenarioId !== 'review-failure') throw new Error(`F07确认框tuple不符合当前UI选择：${JSON.stringify(selectedBaseline)}`);
  await trustedClick('#set-baseline-confirm');
  const baselineUi = await waitFor('本次baseline UI提交成功并关闭确认框或显示错误诊断', () => desktopCdp!.evaluate(`({open:Boolean(document.querySelector('#set-baseline-dialog')?.open),dialogMessage:document.querySelector('#set-baseline-message')?.textContent||'',shellMessage:document.querySelector('#message')?.textContent||'',status:document.querySelector('#status')?.textContent||''})`), value => !value.open || Boolean(value.dialogMessage), 12000);
  const baseline = await waitFor('本次baseline提交后服务history完整tuple与确认选择一致', () => desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(oldWorkspaceId)})`), (history: any) => history?.baseline?.workspaceId === selectedBaseline.workspaceId && history.baseline.revisionId === selectedBaseline.revisionId && history.baseline.entryPageId === selectedBaseline.entryPageId && history.baseline.scenarioId === selectedBaseline.scenarioId && !baselineUi.open, 15000).catch(async () => await desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(oldWorkspaceId)})`));
  const baselineUiPassed = !baselineUi.open && baselineUi.shellMessage.includes('设为演示基线') && baseline.baseline?.workspaceId === selectedBaseline.workspaceId && baseline.baseline?.revisionId === selectedBaseline.revisionId && baseline.baseline?.entryPageId === selectedBaseline.entryPageId && baseline.baseline?.scenarioId === selectedBaseline.scenarioId;
  if (baselineUi.open) {
    await trustedClick('#set-baseline-cancel');
    await waitFor('基线UI错误已记录后使用取消按钮正常关闭', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#set-baseline-dialog')?.open)`), value => !value, 10000);
  }
  addCheck('0.2 F07通过演示基线UI提交后成功提示并自动关闭', baselineUiPassed, { baseline, baselineUi });
  await trustedClick('#open-baseline');
  const state = await waitFor('从UI入口打开baseline整tuple', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (value: any) => value?.workspaceId === oldWorkspaceId && value?.revisionId === baseline.baseline?.revisionId && value?.entryPageId === baseline.baseline?.entryPageId && value?.scenarioId === baseline.baseline?.scenarioId, 20000);
  addCheck('F07打开的画布workspace/revision/entry/scene与保存baseline完整tuple一致', Boolean(state.workspaceId === oldWorkspaceId && state.revisionId === baseline.baseline.revisionId && state.entryPageId === baseline.baseline.entryPageId && state.scenarioId === baseline.baseline.scenarioId), { baseline: baseline.baseline, state });
}
async function saveWorkspaceDefaultsThroughUi(entryValue: string, scenarioValue: string, expectedWorkspaceId = oldWorkspaceId): Promise<any> {
  await trustedClick('#settings-open');
  await waitFor('自定义tuple设置面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#settings-panel')?.open&&document.querySelector('#settings-form')&&!document.querySelector('#settings-form').hidden)`), Boolean, 15000);
  const before = await waitFor('设置表单加载并归属预期工作区', () => desktopCdp!.evaluate(`(async()=>({settings:await window.stonemarkDesktop.getWorkspaceSettings(),entry:document.querySelector('#settings-entry')?.value||'',scenario:document.querySelector('#settings-scenario')?.value||'',saveDisabled:document.querySelector('#settings-save')?.disabled===true,status:document.querySelector('#settings-status')?.textContent||''}))()`), (value: any) => value.settings?.workspaceId === expectedWorkspaceId && !value.saveDisabled, 20000);
  addCheck('设置保存前表单归属捕获的工作区且控件已解锁', before.settings.workspaceId === expectedWorkspaceId && !before.saveDisabled, { expectedWorkspaceId, before });
  await waitFor('默认入口和场景选项来自当前冻结修订', () => desktopCdp!.evaluate(`({entry:[...document.querySelector('#settings-entry').options].some(option=>option.value===${JSON.stringify(entryValue)}),scenario:[...document.querySelector('#settings-scenario').options].some(option=>option.value===${JSON.stringify(scenarioValue)})})`), value => value.entry && value.scenario, 15000);
  await trustedSelectValue('#settings-entry', entryValue);
  await trustedSelectValue('#settings-scenario', scenarioValue);
  const submitted = await desktopCdp!.evaluate(`(()=>({workspaceId:document.querySelector('#settings-panel')?.dataset.workspaceId||'',entry:document.querySelector('#settings-entry')?.value||'',scenario:document.querySelector('#settings-scenario')?.value||'',saveDisabled:document.querySelector('#settings-save')?.disabled===true,status:document.querySelector('#settings-status')?.textContent||''}))()`);
  if (submitted.workspaceId !== expectedWorkspaceId || submitted.entry !== entryValue || submitted.scenario !== scenarioValue || submitted.saveDisabled) throw new Error(`设置提交前UI状态与预期不符：${JSON.stringify({ expectedWorkspaceId, entryValue, scenarioValue, submitted })}`);
  await trustedClick('#settings-save');
  const message = await waitFor('默认入口和场景设置通过UI保存', () => desktopCdp!.evaluate(`document.querySelector('#settings-status')?.textContent||''`), text => String(text).includes('设置已保存'), 20000);
  const settings = await desktopCdp!.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  await trustedClick('#settings-close');
  await waitFor('关闭设置面板后恢复画布', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#settings-panel')?.open)`), value => !value, 10000);
  const entryExpected = entryValue === '__inherit__' ? settings.settings.defaultEntryPageId === undefined : settings.settings.defaultEntryPageId === entryValue;
  const scenarioExpected = scenarioValue === '__inherit__' ? settings.settings.defaultScenarioId === undefined : scenarioValue === '__none__' ? settings.settings.defaultScenarioId === null : settings.settings.defaultScenarioId === scenarioValue;
  if (!entryExpected || !scenarioExpected || settings.workspaceId !== expectedWorkspaceId || settings.version === before.settings.version) throw new Error(`默认值保存结果不匹配：${JSON.stringify({ expectedWorkspaceId, entryValue, scenarioValue, before: before.settings, settings })}`);
  return { message, before: before.settings, submitted, settings };
}
async function reopenWorkspaceUsingHome(projectDirectory: string): Promise<any> {
  const away = projectDirectory.toLowerCase() === sourceA.toLowerCase() ? sourceB : sourceA;
  await openProjectThroughHome(away);
  await openProjectThroughHome(projectDirectory);
  return await waitFor('从首页重开工作区后读取新默认入口/场景tuple', () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (state: any) => state?.workspaceId === oldWorkspaceId, 20000);
}
async function verifyCustomEntryRecordingReplay(entryPageId: string, scenarioId: string | null, label: string): Promise<void> {
  const anchor = await waitFor(`${label}普通新会话从设置默认tuple启动`, () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (state: any) => state?.workspaceId === oldWorkspaceId && state.entryPageId === entryPageId && state.pageId === entryPageId && state.scenarioId === scenarioId, 20000);
  const previous = await desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)');
  const knownIds = new Set((previous.items || []).map((flow: any) => flow.flowId));
  await trustedClick('#record');
  const startState = await waitFor(`${label}录制实际进入recording`, () => desktopCdp!.evaluate(`(async()=>({state:await window.stonemarkDesktop.recordingState(),label:document.querySelector('#recording-status')?.textContent||''}))()`), value => ['recording', 'paused'].includes(value.state?.status), 12000);
  if (startState.state.status !== 'recording') throw new Error(`${label}录制暂停或失败：${JSON.stringify(startState)}`);
  const flowId = startState.state.flow.flowId;
  await clickTreePath('modules/orders/audit.html');
  const navigated = await waitFor(`${label}录制可信跨页导航写入画布`, () => desktopCdp!.evaluate('window.stonemarkDesktop.previewState()'), (state: any) => state?.pageId === 'orders.audit' && state.entryPageId === entryPageId && state.scenarioId === scenarioId, 20000);
  await trustedClick('#record-stop');
  await waitFor(`${label}停止录制后编辑器打开`, () => desktopCdp!.evaluate(`Boolean(document.querySelector('#flow-panel')?.open)`), Boolean, 10000);
  const storedDraft = await waitFor(`${label}服务保存本轮流程`, () => desktopCdp!.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(flowId)})`), (flow: any) => flow?.flowId === flowId && flow.workspaceId === oldWorkspaceId, 20000);
  const hasNavigation = storedDraft.steps?.some((step: any) => step.kind === 'navigate' && step.pageId === 'orders.audit');
  const flowAnchorMatches = !knownIds.has(flowId) && storedDraft.status === 'draft' && storedDraft.revisionId === anchor.revisionId && storedDraft.entryPageId === entryPageId && storedDraft.scenarioId === scenarioId && hasNavigation;
  addCheck(`${label}流程草稿持久化了完整workspace/revision/entry/scene与跨页步骤`, flowAnchorMatches, { flowId, anchor, navigated, storedDraft, hasNavigation });
  if (!flowAnchorMatches) throw new Error(`${label}录制草稿tuple或跨页步骤错误。`);
  await waitFor(`${label}自动打开的流程编辑器仍展示本次入口与修订`, () => desktopCdp!.evaluate(`({hasSteps:Boolean(document.querySelector('#flow-steps')?.children.length),meta:document.querySelector('#flow-meta')?.textContent||''})`), value => value.hasSteps && value.meta.includes(`修订 ${anchor.revisionId}`) && value.meta.includes(`入口 ${entryPageId}`), 15000);
  await trustedClick('#flow-save');
  const savedFlow = await waitFor(`${label}流程由UI保存为saved`, () => desktopCdp!.evaluate(`window.stonemarkDesktop.getRecordedFlow(${JSON.stringify(flowId)})`), (flow: any) => flow?.status === 'saved', 20000);
  await trustedClick('#flow-replay-open');
  await waitFor(`${label}独立回放区域显示`, () => desktopCdp!.evaluate(`document.querySelector('#replay-panel')?.hidden===false`), Boolean, 15000);
  await trustedSelectValue('#replay-revision', savedFlow.revisionId);
  await trustedClick('#replay-start-all');
  const terminal = await waitFor(`${label}回放进入实际终态`, () => desktopCdp!.evaluate('window.stonemarkDesktop.replayState()'), (run: any) => run?.flow?.flowId === flowId && ['passed', 'failed', 'stopped'].includes(run.status), 90000);
  const persistedRun = await waitFor(`${label}回放run终态持久化`, () => desktopCdp!.evaluate(`window.stonemarkDesktop.getReplayRun(${JSON.stringify(terminal.runId)})`), (run: any) => run?.runId === terminal.runId && ['passed', 'failed', 'stopped'].includes(run.status), 20000);
  const passed = persistedRun.status === 'passed' && persistedRun.nextStepIndex === savedFlow.steps.length && persistedRun.results.length === savedFlow.steps.length && persistedRun.results.every((result: any, index: number) => result.status === 'passed' && result.index === index) && persistedRun.flow.flowId === flowId && persistedRun.flow.workspaceId === oldWorkspaceId && persistedRun.flow.revisionId === anchor.revisionId && persistedRun.flow.entryPageId === entryPageId && persistedRun.flow.scenarioId === scenarioId && persistedRun.flow.status === 'saved';
  addCheck(`${label}流程已保存且回放所有步骤终态passed、tuple无变化`, passed, { flowId, savedFlow, terminal, persistedRun });
  await trustedClick('#flow-close');
  await waitFor(`${label}关闭编辑器后owner恢复且回放区隐藏`, () => desktopCdp!.evaluate(`({open:document.querySelector('#flow-panel')?.open===true,hidden:document.querySelector('#replay-panel')?.hidden!==false})`), value => !value.open && value.hidden, 10000);
}
async function verifyF09BackupExport(): Promise<void> {
  recordStage('F09通过安装应用交付UI导出完整备份ZIP');
  if (!desktopCdp || !inspectorCdp) throw new Error('F09 desktop尚未连接');
  const archive = path.join(runRoot, 'D16 隔离备份 中文.zip');
  await inspectorCdp.evaluate(`globalThis.__d16Dialogs.saves.push(${JSON.stringify(archive)})`);
  await trustedClick('#delivery-workbench-open');
  await waitFor('F09交付面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), Boolean);
  await trustedClick('[data-delivery-tab="review"]');
  await trustedClick('#delivery-export-backup');
  const exportReady = await waitFor('F09 backup ZIP导出提示完成且按钮解除忙碌', () => desktopCdp!.evaluate(`({message:document.querySelector('#delivery-package-message')?.textContent||'',disabled:document.querySelector('#delivery-export-backup')?.disabled})`), value => /导出完成|已导出/u.test(value.message) && !value.disabled, 120000);
  const size = await waitFor('F09 backup ZIP落盘且写入完成', async () => await exists(archive) ? (await stat(archive)).size : 0, value => value > 100, 120000);
  const bytes = await readFile(archive);
  addCheck('F09安装应用正常UI生成有效ZIP并含项目数据', bytes.subarray(0, 4).toString('hex') === '504b0304' && size > 100, { archive, size, exportReady, sha256: createHash('sha256').update(bytes).digest('hex') });
  const restoreTarget = path.join(runRoot, '备份恢复 目标 中文');
  await mkdir(restoreTarget, { recursive: true });
  await inspectorCdp.evaluate(`globalThis.__d16Dialogs.opens.push(${JSON.stringify(archive)},${JSON.stringify(restoreTarget)})`);
  await trustedClick('[data-delivery-tab="import"]');
  await trustedClick('#delivery-inspect-package');
  const preview = await waitFor('F09 backup导入预览就绪', () => desktopCdp!.evaluate(`({text:document.querySelector('#delivery-import-preview')?.textContent||'',disabled:document.querySelector('#delivery-import-commit')?.disabled})`), (value: any) => value.disabled === false && /备份|工作区|修订/u.test(value.text), 30000);
  await trustedSelectValue('#delivery-import-mode', 'restore');
  const restoreChoiceBeforeConfirm = await desktopCdp!.evaluate(`(()=>({mode:document.querySelector('#delivery-import-mode')?.value||'',confirm:document.querySelector('#delivery-confirm-rebind')?.checked===true,confirmVisible:!!document.querySelector('#delivery-confirm-rebind')?.getClientRects().length,commitDisabled:document.querySelector('#delivery-import-commit')?.disabled===true}))()`);
  if (restoreChoiceBeforeConfirm.mode !== 'restore' || !restoreChoiceBeforeConfirm.confirmVisible) throw new Error(`F09恢复方式或绑定确认控件不可用：${JSON.stringify(restoreChoiceBeforeConfirm)}`);
  if (!restoreChoiceBeforeConfirm.confirm) await trustedClick('#delivery-confirm-rebind');
  const restoreChoice = await desktopCdp!.evaluate(`(()=>({mode:document.querySelector('#delivery-import-mode')?.value||'',confirm:document.querySelector('#delivery-confirm-rebind')?.checked===true,commitDisabled:document.querySelector('#delivery-import-commit')?.disabled===true}))()`);
  if (restoreChoice.mode !== 'restore' || !restoreChoice.confirm || restoreChoice.commitDisabled) throw new Error(`F09恢复绑定确认后仍不能提交：${JSON.stringify(restoreChoice)}`);
  await trustedClick('#delivery-import-commit');
  const restoreCompletion = await waitFor('F09 backup恢复完成、工作区重新打开并自动关闭交付面板', () => desktopCdp!.evaluate(`(async()=>({message:document.querySelector('#delivery-import-message')?.textContent||'',open:Boolean(document.querySelector('#delivery-panel')?.open),settings:await window.stonemarkDesktop.getWorkspaceSettings(),preview:await window.stonemarkDesktop.previewState()}))()`), (value: any) => value.message.includes('项目已刷新并打开。') && !value.open && value.settings?.workspaceId === oldWorkspaceId && value.preview?.workspaceId === oldWorkspaceId, 120000);
  const imported = restoreCompletion.message;
  addCheck('F09 backup归档UI恢复完成且workspace关联可回读', Boolean(await exists(path.join(restoreTarget, '.stonemark')) && restoreCompletion.settings.workspaceId === oldWorkspaceId), { preview, imported, restoreCompletion, restoreTarget });
  if (!await exists(path.join(restoreTarget, '.stonemark', 'reviews.sqlite3'))) throw new Error('F09 restore结果没有可读取的workspace数据库。');
  activeWorkspaceSource = restoreTarget;
  await waitForDeliveryAutoClose('F09备份恢复后');
  await verifyF10MergePreservesTargetSettings(archive);
  await verifyF09PrototypeLauncher();
}
async function waitForDeliveryAutoClose(label: string): Promise<void> {
  if (!desktopCdp || !inspectorCdp) throw new Error(`${label}等待交付面板自动关闭缺少shell/main Inspector。`);
  const stillOpen = await waitFor(`${label}按import handler自动关闭delivery dialog`, () => desktopCdp!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), value => !value, 15000);
  await waitFor(`${label}自动关闭后原生画布owner恢复`, () => inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');return BrowserWindow.getAllWindows().some(window=>window.webContents.getURL().includes('shell.html')&&(window.contentView?.children||[]).some(view=>view.webContents&&!view.webContents.isDestroyed()&&view.getVisible()))})()`), Boolean, 15000);
  const closed = stillOpen === false;
  addCheck(`${label}delivery import handler自动关闭dialog并恢复原生canvas owner`, closed, { stillOpen, closed, behavior: 'restore/merge成功后importPackage await close()，不发送第二次关闭事件' });
}
async function closeDeliveryPanelManually(label: string): Promise<void> {
  if (!desktopCdp || !inspectorCdp) throw new Error(`${label}手动关闭交付面板缺少shell/main Inspector。`);
  const action = await waitFor(`${label}导出完成后delivery close按钮真实可用`, () => desktopCdp!.evaluate(`(()=>{const panel=document.querySelector('#delivery-panel'),button=document.querySelector('#delivery-close'),r=button?.getBoundingClientRect();return {open:Boolean(panel?.open),visible:Boolean(button?.getClientRects().length&&r?.width>0&&r?.height>0),disabled:button?.disabled===true,result:document.querySelector('#delivery-prototype-result')?.textContent||''}})()`), value => value.open && value.visible && !value.disabled, 12000);
  await trustedClick('#delivery-close');
  const stillOpen = await waitFor(`${label}手动关闭delivery dialog`, () => desktopCdp!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), value => !value, 15000);
  const closed = stillOpen === false;
  const canvas = await waitFor(`${label}手动关闭后原生画布owner恢复`, () => inspectorCdp!.evaluate(`(()=>{const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});const {BrowserWindow}=req('electron');return BrowserWindow.getAllWindows().some(window=>window.webContents.getURL().includes('shell.html')&&(window.contentView?.children||[]).some(view=>view.webContents&&!view.webContents.isDestroyed()&&view.getVisible()))})()`), Boolean, 15000);
  addCheck(`${label}交付导出后通过可信关闭并恢复canvas owner`, action.open && action.visible && closed === true && canvas === true, { action, closed, canvasVisible: canvas });
}
async function verifyF10MergePreservesTargetSettings(archive: string): Promise<void> {
  recordStage('F10 使用 installed UI 将备份合并到另一工作区并核对目标设置保留');
  const sourceHistory = await desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(oldWorkspaceId)})`);
  const sourceDrafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const sourceFlows = await desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)');
  if (!sourceHistory.revisions?.length || !sourceDrafts.items?.length || !sourceFlows.items?.length) throw new Error(`F10合并源缺少修订/问题/流程数据，无法验证落库：${JSON.stringify({ revisions: sourceHistory.revisions?.length, drafts: sourceDrafts.items?.length, flows: sourceFlows.items?.length })}`);
  const targetProject = await openProjectThroughHome(sourceB);
  if (!targetProject.workspaceId || targetProject.workspaceId === oldWorkspaceId) throw new Error(`F10合并目标不是独立工作区：${JSON.stringify({ sourceA: oldWorkspaceId, targetProject })}`);
  const targetHistoryBefore = await desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(targetProject.workspaceId)})`);
  const targetDraftsBefore = await serviceCall('review_draft_list', { workspaceId: targetProject.workspaceId, offset: 0 });
  const targetFlowsBefore = await desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)');
  const targetSaved = await saveWorkspaceDefaultsThroughUi('orders.detail', '__none__', targetProject.workspaceId);
  const targetSettings = targetSaved.settings;
  addCheck('F10 backup merge前通过设置UI保存目标入口及明确无场景', targetSettings.workspaceId === targetProject.workspaceId && targetSettings.settings.defaultEntryPageId === 'orders.detail' && targetSettings.settings.defaultScenarioId === null, { targetProject, targetSaved });
  await trustedClick('#delivery-workbench-open');
  await waitFor('F10 merge 目标工作区交付面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), Boolean, 15000);
  await trustedClick('[data-delivery-tab="import"]');
  await inspectorCdp!.evaluate(`globalThis.__d16Dialogs.opens.push(${JSON.stringify(archive)})`);
  await trustedClick('#delivery-inspect-package');
  const preview = await waitFor('F10 backup merge 预检', () => desktopCdp!.evaluate(`({mergeDisabled:document.querySelector('#delivery-import-mode option[value="merge"]')?.disabled,summary:document.querySelector('#delivery-import-preview')?.textContent||''})`), value => /备份/u.test(value.summary), 30000);
  if (preview.mergeDisabled) throw new Error('F10 当前应用判定同项目备份不能合并到隔离目标工作区。');
  await trustedSelectValue('#delivery-import-mode', 'merge');
  const selectedMode = await desktopCdp!.evaluate(`(()=>({value:document.querySelector('#delivery-import-mode')?.value||'',disabled:document.querySelector('#delivery-import-mode')?.disabled===true,commitDisabled:document.querySelector('#delivery-import-commit')?.disabled===true}))()`);
  addCheck('F10 merge通过可信键盘选择且提交控件已启用', selectedMode.value === 'merge' && !selectedMode.disabled && !selectedMode.commitDisabled, { selectedMode });
  if (selectedMode.value !== 'merge' || selectedMode.disabled || selectedMode.commitDisabled) throw new Error(`F10 UI merge选择状态不可提交：${JSON.stringify(selectedMode)}`);
  await trustedClick('#delivery-import-commit');
  const mergeResult = await waitFor('F10 UI完成备份合并并刷新修订，随后自动关闭', () => desktopCdp!.evaluate(`(async()=>({message:document.querySelector('#delivery-import-message')?.textContent||'',open:Boolean(document.querySelector('#delivery-panel')?.open),settings:await window.stonemarkDesktop.getWorkspaceSettings()}))()`), (value: any) => value.message.includes('当前工作区修订列表已刷新。') && !value.open && value.settings?.workspaceId === targetSettings.workspaceId, 120000);
  await waitForDeliveryAutoClose('F10备份merge后');
  const after = await waitFor('F10 merge后读取且保持目标工作区完整设置', () => desktopCdp!.evaluate('window.stonemarkDesktop.getWorkspaceSettings()'), (value: any) => value?.workspaceId === targetSettings.workspaceId && value.version === targetSettings.version && value.settings?.defaultEntryPageId === targetSettings.settings.defaultEntryPageId && value.settings?.defaultScenarioId === targetSettings.settings.defaultScenarioId, 20000);
  const mergedData = await waitFor('F10服务持久化合并的修订/问题/流程记录', async () => ({
    history: await desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(targetSettings.workspaceId)})`),
    drafts: await serviceCall('review_draft_list', { workspaceId: targetSettings.workspaceId, offset: 0 }),
    flows: await desktopCdp!.evaluate('window.stonemarkDesktop.listRecordedFlows(0)'),
  }), (value: any) => sourceHistory.revisions.every((revision: any) => value.history?.revisions?.some((item: any) => item.revisionId === revision.revisionId)) && sourceDrafts.items.every((draft: any) => value.drafts?.items?.some((item: any) => item.reviewId === draft.reviewId)) && sourceFlows.items.every((flow: any) => value.flows?.items?.some((item: any) => item.flowId === flow.flowId)), 30000);
  const targetBeforeDraftIds = new Set((targetDraftsBefore.items ?? []).map((item: any) => item.reviewId));
  const targetBeforeFlowIds = new Set((targetFlowsBefore.items ?? []).map((item: any) => item.flowId));
  const importedDraftIds = sourceDrafts.items.filter((draft: any) => !targetBeforeDraftIds.has(draft.reviewId) && mergedData.drafts.items.some((item: any) => item.reviewId === draft.reviewId)).map((item: any) => item.reviewId);
  const importedFlowIds = sourceFlows.items.filter((flow: any) => !targetBeforeFlowIds.has(flow.flowId) && mergedData.flows.items.some((item: any) => item.flowId === flow.flowId)).map((item: any) => item.flowId);
  const mergeDataValid = sourceHistory.revisions.every((revision: any) => mergedData.history.revisions.some((item: any) => item.revisionId === revision.revisionId)) && sourceDrafts.items.every((draft: any) => mergedData.drafts.items.some((item: any) => item.reviewId === draft.reviewId)) && sourceFlows.items.every((flow: any) => mergedData.flows.items.some((item: any) => item.flowId === flow.flowId)) && importedDraftIds.length > 0 && importedFlowIds.length > 0;
  addCheck('F10 backup merge后源修订/问题/流程均可从目标workspace服务读回，且新增问题与流程实际导入', mergeDataValid, { source: { revisions: sourceHistory.revisions.map((item: any) => item.revisionId), drafts: sourceDrafts.items.map((item: any) => item.reviewId), flows: sourceFlows.items.map((item: any) => item.flowId) }, targetBefore: { revisions: targetHistoryBefore.revisions?.map((item: any) => item.revisionId), drafts: targetDraftsBefore.items?.map((item: any) => item.reviewId), flows: targetFlowsBefore.items?.map((item: any) => item.flowId) }, targetAfter: { revisions: mergedData.history.revisions?.map((item: any) => item.revisionId), drafts: mergedData.drafts.items?.map((item: any) => item.reviewId), flows: mergedData.flows.items?.map((item: any) => item.flowId) }, importedDraftIds, importedFlowIds });
  if (!mergeDataValid) throw new Error(`F10 merge目标未读到所有源数据或新问题/流程：${JSON.stringify({ importedDraftIds, importedFlowIds })}`);
  addCheck('F10 备份合并报告刷新并自动关闭，且保留目标工作区入口/场景/版本设置', !mergeResult.open && after.workspaceId === targetSettings.workspaceId && after.version === targetSettings.version && after.settings.defaultEntryPageId === targetSettings.settings.defaultEntryPageId && after.settings.defaultScenarioId === targetSettings.settings.defaultScenarioId, { preview, mergeResult, before: targetSettings, after });
  await openProjectThroughHome(activeWorkspaceSource);
}
async function verifyF09PrototypeLauncher(): Promise<void> {
  recordStage('F09 installed UI 导出当前原型 ZIP，并在中文空格搬运目录以 Edge 访问');
  if (!desktopCdp || !inspectorCdp) throw new Error('F09 原型导出缺少桌面连接。');
  const startupCanvas = await waitFor('F09普通工作区会话的默认预览与所选修订完成加载', () => desktopCdp!.evaluate(`(async()=>{const preview=await window.stonemarkDesktop.previewState(),settings=await window.stonemarkDesktop.getWorkspaceSettings(),revision=document.querySelector('#revision'),open=document.querySelector('#open');return {preview,settings,selectedRevision:revision?.value||'',revisionCount:revision?.options.length||0,openDisabled:open?.disabled!==false,canvasVisible:!!document.querySelector('#canvas-slot')&&getComputedStyle(document.querySelector('#canvas-slot')).display!=='none'}})()`), (value: any) => value.preview?.workspaceId === oldWorkspaceId && value.settings?.workspaceId === oldWorkspaceId && Boolean(value.preview.revisionId && value.preview.entryPageId && value.preview.pageId) && value.selectedRevision === value.preview.revisionId && value.revisionCount > 0 && value.canvasVisible, 30000);
  const state = startupCanvas.preview;
  addCheck('F09原型导出前已等到当前workspace真实预览、settings和所选修订一致', startupCanvas.preview.workspaceId === oldWorkspaceId && startupCanvas.selectedRevision === startupCanvas.preview.revisionId, startupCanvas);
  const history = await desktopCdp.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(oldWorkspaceId)})`);
  const revisionId = state.revisionId ?? history.latestRevisionId;
  const archive = path.join(runRoot, '原型交付 中文 空格.zip');
  await inspectorCdp.evaluate(`globalThis.__d16Dialogs.saves.push(${JSON.stringify(archive)})`);
  await trustedClick('#delivery-workbench-open');
  await waitFor('F09 原型导出面板打开', () => desktopCdp!.evaluate(`Boolean(document.querySelector('#delivery-panel')?.open)`), Boolean, 15000);
  await trustedClick('[data-delivery-tab="prototype"]');
  const initialContext = await waitFor('F09 原型面板初始修订与上下文加载', () => desktopCdp!.evaluate(`(()=>({revision:document.querySelector('#delivery-revision')?.value||'',revisionCount:document.querySelector('#delivery-revision')?.options.length||0,entryCount:document.querySelector('#delivery-entry')?.options.length||0,context:document.querySelector('#delivery-prototype-context')?.textContent||''}))()`), value => value.revisionCount > 0 && value.entryCount > 0 && !value.context.includes('正在读取'), 30000);
  await trustedSelectValue('#delivery-revision', revisionId);
  const revisionContext = await waitFor(`F09 原型修订${revisionId}项目上下文和选项加载`, () => desktopCdp!.evaluate(`(()=>({revision:document.querySelector('#delivery-revision')?.value||'',scenarioCount:document.querySelector('#delivery-scenario')?.options.length||0,entryCount:document.querySelector('#delivery-entry')?.options.length||0,context:document.querySelector('#delivery-prototype-context')?.textContent||''}))()`), value => value.revision === revisionId && value.scenarioCount > 0 && value.entryCount > 0 && value.context.includes(`修订 ${revisionId}`) && !value.context.includes('正在读取'), 30000);
  const expectedScenario = state.scenarioId ?? '';
  const expectedEntry = state.entryPageId;
  await trustedSelectValue('#delivery-scenario', expectedScenario);
  await trustedSelectValue('#delivery-entry', expectedEntry);
  await trustedSelectValue('#delivery-platform', 'windows');
  const selectedTuple = await desktopCdp.evaluate(`(()=>({revisionId:document.querySelector('#delivery-revision')?.value||'',entryPageId:document.querySelector('#delivery-entry')?.value||'',scenarioId:document.querySelector('#delivery-scenario')?.value||null,platform:document.querySelector('#delivery-platform')?.value||''}))()`);
  const expectedTuple = { revisionId, entryPageId: expectedEntry, scenarioId: expectedScenario || null, platform: 'windows' };
  const tupleMatches = JSON.stringify(selectedTuple) === JSON.stringify(expectedTuple);
  addCheck('F09 原型预检前可信选择与画布修订/入口/场景及平台完全一致', tupleMatches, { initialContext, revisionContext, expectedTuple, selectedTuple });
  if (!tupleMatches) throw new Error(`F09 原型选择与预期不一致：${JSON.stringify({ expectedTuple, selectedTuple })}`);
  await trustedClick('#delivery-inspect-prototype');
  const inspection = await waitFor('F09 原型预检完成', () => desktopCdp!.evaluate(`({text:document.querySelector('#delivery-prototype-context')?.textContent||'',disabled:document.querySelector('#delivery-export-prototype')?.disabled})`), value => value.disabled === false, 45000);
  const tupleAfterInspection = await desktopCdp.evaluate(`(()=>({revisionId:document.querySelector('#delivery-revision')?.value||'',entryPageId:document.querySelector('#delivery-entry')?.value||'',scenarioId:document.querySelector('#delivery-scenario')?.value||null,platform:document.querySelector('#delivery-platform')?.value||''}))()`);
  const inspectionSelectionMatches = JSON.stringify(tupleAfterInspection) === JSON.stringify(expectedTuple);
  addCheck('F09 原型预检完成后所选完整tuple保持不变', inspectionSelectionMatches, { expectedTuple, tupleAfterInspection, inspection });
  if (!inspectionSelectionMatches) throw new Error(`F09 原型预检期间选择发生变化：${JSON.stringify(tupleAfterInspection)}`);
  const exportStarted = Date.now();
  await trustedClick('#delivery-export-prototype');
  const exportReady = await waitFor('F09 原型ZIP导出提示完成且按钮解除忙碌', () => desktopCdp!.evaluate(`({message:document.querySelector('#delivery-prototype-result')?.textContent||'',disabled:document.querySelector('#delivery-export-prototype')?.disabled})`), value => /导出完成|已导出/u.test(value.message) && !value.disabled, 120000);
  const size = await waitFor('F09 原型 ZIP 实际生成并写入完成', async () => await exists(archive) ? (await stat(archive)).size : 0, value => value > 1024, 120000);
  report.timings.push({ phase: 'F09 prototype export to ZIP', elapsedMs: Date.now() - exportStarted, bytes: size, revisionId });
  const standalone = path.join(runRoot, '原型搬运目标 中文 空格');
  await mkdir(standalone, { recursive: true });
  const expand = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellUtf8(`Expand-Archive -LiteralPath '${archive}' -DestinationPath '${standalone}' -Force`)], { cwd: runRoot, env: isolationEnv, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  ownedChildren.push({ label: 'prototype-zip-extract', process: expand });
  const expanded = await waitFor('F09 Windows Expand-Archive 完成', async () => expand.exitCode, value => value !== null, 60000);
  addCheck('F09 原型 ZIP 已从安装应用导出并解压到中文空格目录', expanded === 0 && size > 1024 && await exists(path.join(standalone, '启动演示.cmd')), { archive, size, exportReady, standalone, inspection, exitCode: expanded });
  const selectionPath = path.join(standalone, 'runtime', 'selection.json');
  const exportedSelection = JSON.parse(await readFile(selectionPath, 'utf8'));
  const exportedTuple = { revisionId: exportedSelection.revisionId, entryPageId: exportedSelection.entryPageId, scenarioId: exportedSelection.scenarioId ?? null, platform: exportedSelection.platforms?.length === 1 && exportedSelection.platforms[0] === 'win-x64' ? 'windows' : 'other' };
  const archiveSelectionMatches = JSON.stringify(exportedTuple) === JSON.stringify(expectedTuple);
  addCheck('F09 ZIP runtime/selection.json实际tuple与预检确认选择一致', archiveSelectionMatches, { selectionPath, expectedTuple, exportedTuple, platforms: exportedSelection.platforms });
  if (!archiveSelectionMatches) throw new Error(`F09 ZIP内selection.json tuple不符：${JSON.stringify({ expectedTuple, exportedTuple })}`);
  const requestLog = path.join(runRoot, 'prototype-edge-requests.jsonl');
  const browserLaunchLog = path.join(runRoot, 'prototype-edge-launch.json');
  const hookPath = path.join(runRoot, 'prototype-edge-observer.cjs');
  const edgeCandidates = [path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')];
  let edgeExe: string | undefined;
  for (const candidate of edgeCandidates) if (await exists(candidate)) { edgeExe = candidate; break; }
  if (!edgeExe) throw new Error('F09 找不到已安装 Edge；不修改系统默认浏览器设置。');
  const edgeProfile = path.join(runRoot, 'Edge 隔离用户资料');
  const hook = `const http=require('node:http'),fs=require('node:fs'),cp=require('node:child_process'),mod=require('node:module');const originalSpawn=cp.spawn;cp.spawn=function(command,args=[],options={}){if(String(command).toLowerCase().includes('rundll32.exe')){const url=args[1];const child=originalSpawn(process.env.STONEMARK_D16_EDGE,['--user-data-dir='+process.env.STONEMARK_D16_EDGE_PROFILE,'--no-first-run','--disable-background-mode',url],{...options,detached:false,windowsHide:true});fs.writeFileSync(process.env.STONEMARK_D16_EDGE_LAUNCH,JSON.stringify({pid:child.pid,executablePath:process.env.STONEMARK_D16_EDGE,profile:process.env.STONEMARK_D16_EDGE_PROFILE,url}));return child}return originalSpawn.call(this,command,args,options)};mod.syncBuiltinESMExports();const old=http.Server.prototype.emit;http.Server.prototype.emit=function(event,...args){if(event==='request'){const req=args[0];try{const u=new URL(String(req.url||'/'),'http://127.0.0.1');fs.appendFileSync(process.env.STONEMARK_D16_HTTP_LOG,JSON.stringify({pathname:u.pathname,userAgent:String(req.headers?.['user-agent']||'')})+'\\n')}catch{}}return old.call(this,event,...args)};`;
  await writeFile(hookPath, hook, 'utf8');
  const command = process.env.ComSpec ?? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const env: NodeJS.ProcessEnv = { ...isolationEnv, NODE_OPTIONS: `--require="${hookPath.replace(/\\/gu, '/') }"`, STONEMARK_D16_HTTP_LOG: requestLog, STONEMARK_D16_EDGE: edgeExe, STONEMARK_D16_EDGE_PROFILE: edgeProfile, STONEMARK_D16_EDGE_LAUNCH: browserLaunchLog };
  const launcher = await startOwned(command, ['/d', '/c', '启动演示.cmd'], env, 'prototype-edge-launcher', { cwd: standalone });
  const launchedEdgeText = await waitFor('F09 隔离 Edge 启动身份记录', () => readFile(browserLaunchLog, 'utf8').catch(() => ''), value => value.length > 0, 15000);
  const launchedEdge = JSON.parse(launchedEdgeText);
  ownedBrowsers.push({ pid: launchedEdge.pid, executablePath: launchedEdge.executablePath, profile: launchedEdge.profile });
  const expectedEntryPath = `/${String(exportedSelection.entryPath).replace(/^\/+/, '')}`;
  const requests = await waitFor('F09 Edge请求包含本轮UA和实际选定入口页', async () => (await readFile(requestLog, 'utf8').catch(() => '')).split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line)), rows => rows.some((row: any) => /Edg\//iu.test(row.userAgent) && decodeURIComponent(String(row.pathname)) === expectedEntryPath), 30000);
  assertDynamicLoopbackPort('F09 prototype launcher与Edge请求入口', launchedEdge.url);
  addCheck('F09 正常 Windows launcher 启动本轮隔离 Edge 并实际请求选定入口页', launchedEdge.executablePath === edgeExe && requests.some((row: any) => /Edg\//iu.test(row.userAgent) && decodeURIComponent(String(row.pathname)) === expectedEntryPath), { launcher: path.join(standalone, '启动演示.cmd'), edge: launchedEdge, expectedEntryPath, requests: requests.slice(0, 10) });
  await waitFor('F09 launcher 子进程在超时后可控退出', async () => launcher.exitCode, value => value !== null, 15000).catch(async () => { if (launcher.pid) await stopOwnedChild(launcher); });
  await cleanupOwnedBrowsers();
  await closeDeliveryPanelManually('F09原型导出后');
}
async function hashTree(directory: string): Promise<string> {
  const entries: string[] = [];
  async function walk(folder: string): Promise<void> {
    for (const name of await (await import('node:fs/promises')).readdir(folder)) {
      const entry = path.join(folder, name);
      const info = await stat(entry);
      if (info.isDirectory()) await walk(entry);
      else entries.push(`${path.relative(directory, entry)}:${await hashFile(entry)}`);
    }
  }
  await walk(directory);
  entries.sort();
  return createHash('sha256').update(entries.join('\n')).digest('hex');
}
async function hashSelectedFiles(directory: string, extensions: Set<string>): Promise<Record<string, string>> {
  const output: Record<string, string> = {};
  async function walk(folder: string): Promise<void> {
    for (const name of await (await import('node:fs/promises')).readdir(folder)) {
      const file = path.join(folder, name);
      const info = await stat(file);
      if (info.isDirectory() && name !== '.stonemark') await walk(file);
      else if (extensions.has(path.extname(name).toLowerCase())) output[path.relative(directory, file)] = await hashFile(file);
    }
  }
  await walk(directory);
  return Object.fromEntries(Object.entries(output).sort(([a], [b]) => a.localeCompare(b)));
}
async function logicalWorkspaceSnapshot(): Promise<any> {
  const storage = path.join(activeWorkspaceSource, '.stonemark');
  if (!await exists(path.join(storage, 'reviews.sqlite3'))) throw new Error('隔离 workspace SQLite 不存在，无法核对持久逻辑数据。');
  const snapshotHelper = path.join(root, 'scripts', 'd16-read-logical-snapshot.mjs');
  const reader = spawn(process.execPath, ['--experimental-sqlite', snapshotHelper], { cwd: runRoot, env: { ...isolationEnv, STONEMARK_D16_DB: path.join(storage, 'reviews.sqlite3'), STONEMARK_D16_WORKSPACE: oldWorkspaceId }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const output: Buffer[] = [], errors: Buffer[] = [];
  reader.stdout?.on('data', value => output.push(Buffer.from(value)));
  reader.stderr?.on('data', value => errors.push(Buffer.from(value)));
  const [exitCode] = await once(reader, 'close') as [number | null];
  if (exitCode !== 0) throw new Error(`隔离sqlite逻辑快照读取失败：${Buffer.concat(errors).toString('utf8').slice(0, 1000)}`);
  return { ...JSON.parse(Buffer.concat(output).toString('utf8')), projectSource: await hashSelectedFiles(activeWorkspaceSource, new Set(['.html', '.css', '.js', '.json'])) };
}
async function verifyUpgradeLifecycle(): Promise<void> {
  let baselineRevisionBeforeUpgrade = '';
  recordStage('执行0.1.0安装、GUI初始化、正常退出并保留idle service');
  await installSilently(oldInstaller!, oldInstallDir);
  const oldRegistration = await queryOwnedInstallState(oldInstallDir);
  addCheck('旧版安装在隔离目录注册0.1.0并创建本轮快捷方式', oldRegistration.registrations.some(row => String(row.version) === '0.1.0') && oldRegistration.shortcutCount > 0, oldRegistration);
  const old = await launchInstalled(oldInstallDir, '0.1.0');
  await verifyF01AndF02();
  baselineRevisionBeforeUpgrade = initialRevisionId;
  const oldReviewId = await verifyF03HoverEvidenceAndRelocation(false);
  await verifyF04McpFeedbackLifecycle(oldReviewId);
  const initialDrafts = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const refusalReview = initialDrafts.items?.find((item: any) => item.reviewId !== oldReviewId)?.reviewId;
  if (!refusalReview) throw new Error('没有独立草稿可用于活动 attempt 安装拒绝测试。');
  await verifyInstallerRefusesActiveAttempt(refusalReview);
  await verifyNarrowKeyboardAndTiming();
  await seedLegacyMigrationFixtures();
  const identity = await desktopCdp!.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  oldWorkspaceId = identity.workspaceId || oldWorkspaceId;
  addCheck('旧版首次打开隔离中文空格路径并登记工作区', Boolean(oldWorkspaceId && identity.settings), { identity, sourceA });
  const oldSettings = await desktopCdp!.evaluate('window.stonemarkDesktop.getWorkspaceSettings()');
  const saveStarted = Date.now();
  const settingsInput = {
    settings: {
      defaultEntryPageId: 'orders.list',
      defaultScenarioId: null,
      viewport: { mode: 'desktop', zoom: 'fit' },
      network: { allowedOrigins: oldSettings.settings.network?.allowedOrigins ?? [] },
    },
    expectedVersion: oldSettings.version,
  };
  const saveResult = await desktopCdp!.evaluate(`window.stonemarkDesktop.saveWorkspaceSettings(${JSON.stringify(settingsInput)},${JSON.stringify(oldWorkspaceId)})`);
  const persisted = await waitFor('旧版工作区设置保存', () => desktopCdp!.evaluate('window.stonemarkDesktop.getWorkspaceSettings()'), (value: any) => value?.workspaceId === oldWorkspaceId && value?.version > (oldSettings.version ?? 0));
  report.timings.push({ phase: '0.1 settings migration seed through installed preload API', elapsedMs: Date.now() - saveStarted, version: persisted.version });
  const settingsSeedValid = saveResult?.workspaceId === oldWorkspaceId && persisted.settings.defaultEntryPageId === 'orders.list' && persisted.settings.defaultScenarioId === null && persisted.settings.viewport?.mode === 'desktop';
  addCheck('0.1默认入口/无场景/桌面视口设置经installed preload/service API保存并回读，仅作迁移资料', settingsSeedValid, { saved: saveResult, persisted, scope: '旧版设置界面不计D16 GUI通过；0.2新版设置UI另行严格验收' });
  if (!settingsSeedValid) throw new Error(`0.1设置迁移资料未能持久保存：${JSON.stringify({ saveResult, persisted })}`);
  await closeInstalledGui();
  const idle = await serviceStatus();
  addCheck('关闭0.1.0 GUI后本轮service仍ready', Boolean(idle.ready && idle.pid === old.ready.pid), { service: idle, launchedService: old.ready });
  const idleServiceExe = await processExecutable(idle.pid);
  persistedBeforeUpgrade = await logicalWorkspaceSnapshot();
  recordStage('执行0.2.0原位升级，由installer自带idle-service维护逻辑处理service');
  const neighborDirectory = `${oldInstallDir}-邻接目录`;
  await mkdir(neighborDirectory, { recursive: true });
  const neighborSourceExe = path.join(oldUnpacked, 'resources', 'app', 'assets', 'runtimes', 'v24.22.3', 'win-x64', 'node.exe');
  const neighborExe = path.join(neighborDirectory, 'StoneMark.exe');
  await copyFile(neighborSourceExe, neighborExe);
  const neighborRuntimeHashMatches = await hashFile(neighborExe) === await hashFile(neighborSourceExe);
  addCheck('升级负向夹具StoneMark.exe相邻副本与本轮旧包Node runtime字节一致', neighborRuntimeHashMatches, { neighborExe, neighborSourceExe, sha256: await hashFile(neighborExe) });
  const neighbor = spawn(neighborExe, ['-e', 'setInterval(()=>{},1000)'], { cwd: neighborDirectory, env: isolationEnv, windowsHide: true, stdio: 'ignore' });
  ownedChildren.push({ label: 'owned-neighbor-prefix-keepalive', process: neighbor });
  await waitFor('隔离相邻安装前缀的StoneMark.exe夹具启动', async () => neighbor.exitCode, value => value === null, 5000);
  const neighborProcessExe = await processExecutable(neighbor.pid!);
  addCheck('同名前缀隔离StoneMark.exe进程位于相邻目录', path.resolve(neighborProcessExe).toLowerCase() === path.resolve(neighborExe).toLowerCase(), { pid: neighbor.pid, executablePath: neighborProcessExe, neighborExe, neighborDirectory });
  await installSilently(newInstaller!, oldInstallDir);
  const maintenanceExited = await waitFor('0.2 installer maintenance helper 退出旧 idle service', () => processMatches(idle.pid, idleServiceExe), value => !value, 30000);
  addCheck('升级installer等待并关闭隔离旧service进程', maintenanceExited === false, { oldPid: idle.pid, oldInstanceId: idle.instanceId, executablePath: idleServiceExe, maintenance: '仅由installer内嵌维护client执行，不由QA预先终止' });
  addCheck('同名前缀相邻目录中的隔离StoneMark.exe进程未被升级维护误停', neighbor.exitCode === null && await processMatches(neighbor.pid!, neighborExe), { pid: neighbor.pid, executablePath: neighborProcessExe, neighborExe, neighborDirectory });
  await stopOwnedChild(neighbor);
  const newExe = path.join(oldInstallDir, 'StoneMark.exe');
  const builderPayloadExe = (report.inputs as any).next.exePath;
  addCheck('升级后installed exe与本次0.2.0 builder unpacked payload一致', await hashFile(newExe) === await hashFile(builderPayloadExe), { newExe, builderPayloadExe, expectedSha256: await hashFile(builderPayloadExe), actualSha256: await hashFile(newExe), note: 'builder unpacked payload用于逐字节比对；冻结旧manifest用于证明真实0.1旧包来源。' });
  await verifyInstalledCriticalFiles(oldInstallDir);
  const fresh = await launchInstalled(oldInstallDir, '0.2.0');
  let activeServiceForUninstall: any = fresh.ready;
  addCheck('升级后0.2 service由新installed app自动启动且实例已更新', fresh.ready.ready === true && fresh.ready.instanceId !== idle.instanceId, { old: { pid: idle.pid, instanceId: idle.instanceId }, current: { pid: fresh.ready.pid, instanceId: fresh.ready.instanceId } });
  const newRegistration = await queryOwnedInstallState(oldInstallDir);
  addCheck('0.2升级后HKCU登记版本与隔离安装路径正确', newRegistration.registrations.some(row => String(row.version) === '0.2.0' && path.resolve(row.uninstallerPath).toLowerCase() === path.resolve(oldInstallDir).toLowerCase()), newRegistration);
  const restored = await openProjectThroughHome(sourceA);
  addCheck('升级后原workspaceId及默认入口/无场景仍可从隔离profile恢复', Boolean(restored.workspaceId === oldWorkspaceId && restored.settings.defaultEntryPageId === 'orders.list' && restored.settings.defaultScenarioId === null), { before: oldWorkspaceId, after: restored, service: fresh.ready });
  const newSession = await waitFor('升级后新工作区会话应用默认tuple和viewport', () => desktopCdp!.evaluate(`(async()=>({preview:await window.stonemarkDesktop.previewState(),viewport:await window.stonemarkDesktop.previewViewport()}))()`), (value: any) => value.preview?.workspaceId === oldWorkspaceId && Boolean(value.preview.revisionId && value.preview.pageId), 20000);
  const latest = await desktopCdp!.evaluate(`window.stonemarkDesktop.revisionHistory(${JSON.stringify(oldWorkspaceId)})`);
  addCheck('F10 普通新会话仍从latest与设置entry/null scene/默认桌面视口启动', newSession.preview.revisionId === latest.latestRevisionId && newSession.preview.pageId === 'orders.list' && newSession.preview.scenarioId === null && newSession.viewport.mode === 'desktop', { defaults: restored.settings, latestRevisionId: latest.latestRevisionId, session: newSession });
  const logicalAfterUpgrade = await logicalWorkspaceSnapshot();
  addCheck('升级完成后立即核验指定持久资料和源代码SHA未丢失', JSON.stringify(persistedBeforeUpgrade) === JSON.stringify(logicalAfterUpgrade), { before: persistedBeforeUpgrade, immediatelyAfterUpgrade: logicalAfterUpgrade });
  await verifyF01AndF02();
  const newReviewId = await verifyF03HoverEvidenceAndRelocation();
  await verifyF04McpFeedbackLifecycle(newReviewId);
  const newDraftPage = await serviceCall('review_draft_list', { workspaceId: oldWorkspaceId, offset: 0 });
  const refusalReviewId = newDraftPage.items?.find((item: any) => item.reviewId !== newReviewId)?.reviewId;
  if (!refusalReviewId) throw new Error('0.2.0没有独立问题草稿可用于活动attempt安装拒绝测试。');
  await verifyInstallerRefusesActiveAttempt(refusalReviewId);
  await verifyNarrowKeyboardAndTiming();
  initialRevisionId = baselineRevisionBeforeUpgrade;
  await verifyF05F06RecordingReplayAndF07Baseline();
  await verifyF09BackupExport();
  await verifyF08McpStdio();
  await verifyF10ServiceAndRendererRecovery();
  activeServiceForUninstall = await serviceStatus();
  await closeInstalledGui();
  recordStage('重启0.2.0后验证数据并卸载保留用户资料');
  const restarted = await launchInstalled(oldInstallDir, '0.2.0');
  activeServiceForUninstall = restarted.ready;
  const afterRestart = await openProjectThroughHome(activeWorkspaceSource);
  addCheck('0.2.0 restart仍保留工作区身份', afterRestart.workspaceId === oldWorkspaceId, { workspaceId: afterRestart.workspaceId });
  await closeInstalledGui();
  const beforeUninstall = await queryOwnedInstallState(oldInstallDir);
  addCheck('卸载前存在本轮 HKCU 安装登记及指向隔离安装目录的快捷方式', beforeUninstall.registrationCount > 0 && beforeUninstall.shortcutCount > 0, beforeUninstall);
  activeServiceForUninstall = await serviceStatus();
  const uninstallServiceExe = await processExecutable(activeServiceForUninstall.pid);
  const finalLogical = await logicalWorkspaceSnapshot();
  const uninstallCandidates = ['unins000.exe', 'Uninstall StoneMark.exe', 'Uninstall StoneMark.exe'].map(name => path.join(oldInstallDir, name));
  const uninstall = await waitFor('卸载程序文件', async () => { for (const candidate of uninstallCandidates) { try { await stat(candidate); return candidate; } catch { /* next expected filename */ } } return ''; }, Boolean, 10000);
  await uninstallSilently(uninstall, oldInstallDir);
  const afterUninstall = await queryOwnedInstallState(oldInstallDir);
  const serviceAfterUninstall: any = await requestWorkspaceTransport(servicePipe, { method: 'service_get_status' }, 3000).catch(() => null);
  const serviceStopped = await waitFor('卸载后本轮服务进程退出', () => processMatches(activeServiceForUninstall.pid, uninstallServiceExe), value => !value, 30000);
  addCheck('卸载移除程序文件/HKCU安装登记/快捷方式并停止服务进程', !await exists(path.join(oldInstallDir, 'StoneMark.exe')) && afterUninstall.registrationCount === 0 && afterUninstall.shortcutCount === 0 && !serviceAfterUninstall?.ready && serviceStopped === false, { beforeUninstall, afterUninstall, serviceStopped, lastServiceStatus: serviceAfterUninstall });
  const userDataFiles = await countFiles(userData);
  const serviceDataFiles = await countFiles(serviceData);
  addCheck('卸载后userData/serviceData/source/.stonemark均有实际持久文件', userDataFiles > 0 && serviceDataFiles > 0 && await exists(path.join(sourceA, '.stonemark', 'reviews.sqlite3')) && await exists(path.join(activeWorkspaceSource, '.stonemark', 'reviews.sqlite3')) && await exists(sourceA) && await exists(activeWorkspaceSource), { userDataFiles, serviceDataFiles, sourceA, activeWorkspaceSource });
  const logicalAfterUninstall = await logicalWorkspaceSnapshot();
  addCheck('卸载前后数据库逻辑设置/修订/问题证据/流程/基线与源文件均可读取', JSON.stringify(finalLogical) === JSON.stringify(logicalAfterUninstall), { before: finalLogical, after: logicalAfterUninstall });
}
async function verifyInstalledCriticalFiles(installDirectory: string): Promise<void> {
  const next = (report.inputs as any).next;
  const criticalFiles = next?.manifest?.criticalFiles;
  if (!Array.isArray(criticalFiles) || criticalFiles.length !== 16) throw new Error('R4 release-manifest没有预期的16项criticalFiles。');
  const inspected: any[] = [];
  for (const item of criticalFiles) {
    const relativePath = String(item.path ?? '');
    const unpackedPath = path.resolve(newUnpacked!, relativePath);
    const installedPath = path.resolve(installDirectory, relativePath);
    if (!relativePath || !within(newUnpacked!, unpackedPath) || !within(installDirectory, installedPath)) throw new Error(`拒绝越界的R4 critical file路径：${relativePath}`);
    const [unpackedInfo, installedInfo] = await Promise.all([stat(unpackedPath), stat(installedPath)]);
    const [unpackedSha256, installedSha256] = await Promise.all([hashFile(unpackedPath), hashFile(installedPath)]);
    inspected.push({ path: relativePath, installedPath, installedSizeBytes: installedInfo.size, builderSizeBytes: unpackedInfo.size, installedSha256, builderSha256: item.builderSha256, packageSha256: item.packageSha256, sizeMatches: installedInfo.size === unpackedInfo.size, shaMatchesBuilder: installedSha256 === item.builderSha256, shaMatchesPackage: installedSha256 === item.packageSha256 });
  }
  const allMatch = inspected.every(item => item.sizeMatches && item.shaMatchesBuilder && item.shaMatchesPackage);
  const outputPath = path.join(runRoot, 'installed-critical-files.json');
  await writeFile(outputPath, `${JSON.stringify({ version: '0.2.0', installDirectory, manifestPath: next.manifestPath, count: inspected.length, allMatch, files: inspected }, null, 2)}\n`, 'utf8');
  addCheck('原位升级后R4 installed 16项criticalFiles逐项与manifest/builder SHA和大小一致', inspected.length === 16 && allMatch, { count: inspected.length, allMatch, evidencePath: outputPath, files: inspected });
  report.notes.push(`0.2安装后的16项critical files实际大小和SHA清单见 ${outputPath}`);
  if (!allMatch) throw new Error(`R4 installed critical files与封存payload不一致：${outputPath}`);
}
async function exists(file: string): Promise<boolean> { try { await stat(file); return true; } catch { return false; } }
async function countFiles(directory: string): Promise<number> {
  let count = 0;
  async function walk(folder: string): Promise<void> {
    for (const name of await (await import('node:fs/promises')).readdir(folder)) {
      const file = path.join(folder, name);
      const info = await stat(file);
      if (info.isDirectory()) await walk(file);
      else if (info.isFile()) count++;
    }
  }
  await walk(directory);
  return count;
}
async function uninstallSilently(uninstaller: string, installDirectory: string): Promise<void> {
  if (!within(runRoot, uninstaller) || !within(runRoot, installDirectory)) throw new Error('拒绝调用本轮隔离目录之外的卸载程序。');
  const registration = await queryOwnedInstallState(installDirectory);
  const registered = registration.registrations.find(row => row.uninstallerPath && path.resolve(row.uninstallerPath).toLowerCase() === path.resolve(installDirectory).toLowerCase());
  const command = registered?.uninstallString ? parseUninstallCommand(registered.uninstallString) : null;
  if (!command || path.resolve(command.executable).toLowerCase() !== path.resolve(uninstaller).toLowerCase() || path.resolve(path.dirname(command.executable)).toLowerCase() !== path.resolve(installDirectory).toLowerCase()) {
    throw new Error('HKCU本轮安装登记没有指向待执行的正常卸载器入口。');
  }
  if (command.arguments.some(argument => !/^\/(currentuser|allusers)$/iu.test(argument))) throw new Error('HKCU卸载命令包含未审核参数，停止自动卸载。');
  const child = spawn(uninstaller, ['/S', ...command.arguments], { cwd: installDirectory, env: isolationEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  ownedChildren.push({ label: 'uninstaller:StoneMark', process: child });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  const exit = await waitFor('本轮StoneMark卸载退出', async () => child.exitCode, value => value !== null, 180000);
  const removal = await waitFor('正常卸载清除程序文件、卸载器、HKCU登记和快捷方式', async () => {
    const state = await queryOwnedInstallState(installDirectory);
    return { app: await exists(path.join(installDirectory, 'StoneMark.exe')) || await exists(path.join(installDirectory, 'StoneMark.exe')), uninstaller: await exists(uninstaller), registrationCount: state.registrationCount, shortcutCount: state.shortcutCount };
  }, value => !value.app && !value.uninstaller && value.registrationCount === 0 && value.shortcutCount === 0, 60000);
  addCheck('从HKCU正常卸载入口完成卸载且实物移除', exit === 0 && !removal.app && !removal.uninstaller && removal.registrationCount === 0 && removal.shortcutCount === 0, { exitCode: exit, removal, registeredPath: registered.uninstallString, arguments: command.arguments });
}
function parseUninstallCommand(value: string): { executable: string; arguments: string[] } | null {
  const match = /^\s*"([^"]+)"(.*)$/u.exec(value) ?? /^\s*([^\s]+)(.*)$/u.exec(value);
  if (!match?.[1]) return null;
  return { executable: match[1], arguments: (match[2] ?? '').trim().split(/\s+/u).filter(Boolean) };
}
async function cleanupFailedInstall(): Promise<void> {
  if (!process.argv.includes('--go') || !activeInstall || !within(runRoot, activeInstall)) return;
  if (!await exists(path.join(activeInstall, 'StoneMark.exe')) && !await exists(path.join(activeInstall, 'StoneMark.exe'))) return;
  try {
    const before = await queryOwnedInstallState(activeInstall);
    const ownedRegistration = before.registrations.some(row => row.uninstallerPath && path.resolve(row.uninstallerPath).toLowerCase() === path.resolve(activeInstall).toLowerCase());
    if (!ownedRegistration) {
      report.notes.push('失败清理未调用卸载程序：当前HKCU登记未能证明安装归本轮run所有。');
      return;
    }
    const candidates = ['unins000.exe', 'Uninstall StoneMark.exe', 'Uninstall StoneMark.exe'].map(name => path.join(activeInstall, name));
    let uninstaller = '';
    for (const candidate of candidates) {
      if (await exists(candidate)) { uninstaller = candidate; break; }
    }
    if (!uninstaller) {
      report.notes.push('失败清理未找到本轮隔离安装的正常卸载程序，已保留现场供root诊断。');
      return;
    }
    const registeredPath = before.registrations.find(row => row.uninstallerPath && path.resolve(row.uninstallerPath).toLowerCase() === path.resolve(activeInstall).toLowerCase())?.uninstallString;
    const command = registeredPath ? parseUninstallCommand(registeredPath) : null;
    if (!command || path.resolve(command.executable).toLowerCase() !== path.resolve(uninstaller).toLowerCase() || path.resolve(path.dirname(command.executable)).toLowerCase() !== path.resolve(activeInstall).toLowerCase() || command.arguments.some(argument => !/^\/(currentuser|allusers)$/iu.test(argument))) {
      report.notes.push('失败清理未调用卸载器：HKCU正常卸载入口与本轮安装目录内uninstaller不一致。');
      return;
    }
    const child = spawn(uninstaller, ['/S', ...command.arguments], {
      cwd: activeInstall,
      env: isolationEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    ownedChildren.push({ label: 'failure-cleanup-owned-uninstaller', process: child });
    const code = await waitFor('失败后的本轮隔离安装正常卸载', async () => child.exitCode, value => value !== null, 180000);
    const removal = await waitFor('失败后的正常卸载清理本轮程序和登记', async () => {
      const after = await queryOwnedInstallState(activeInstall);
      return { app: await exists(path.join(activeInstall, 'StoneMark.exe')) || await exists(path.join(activeInstall, 'StoneMark.exe')), uninstaller: await exists(uninstaller), ...after };
    }, value => !value.app && !value.uninstaller && value.registrationCount === 0 && value.shortcutCount === 0, 60000);
    const retainedData = await exists(sourceA) && await exists(serviceData) && await exists(userData);
    const removed = code === 0 && !removal.app && !removal.uninstaller && removal.registrationCount === 0 && removal.shortcutCount === 0 && retainedData;
    report.notes.push(removed
      ? '失败路径已用本轮登记的正常卸载入口清除隔离app文件、卸载器、HKCU登记与快捷方式；source/userData/serviceData保留。'
      : `失败路径正常卸载未完全清理：exit=${code}, registrations=${removal.registrationCount}, shortcuts=${removal.shortcutCount}, retainedData=${retainedData}。`);
  } catch (error) {
    report.notes.push(`失败路径的本轮正常卸载清理异常：${error instanceof Error ? error.message : '未知错误'}。`);
  }
}
async function queryOwnedInstallState(installDirectory: string): Promise<{ registrations: any[]; shortcuts: any[]; registrationCount: number; shortcutCount: number }> {
  const target = installDirectory.replace(/'/gu, "''");
  const script = `$ErrorActionPreference='SilentlyContinue';$target=[IO.Path]::GetFullPath('${target}').TrimEnd('\\');$targetPrefix=$target+'\\';$regs=@();$roots=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');foreach($root in $roots){$items=@(Get-ItemProperty $root);foreach($item in $items){$us=[string]$item.UninstallString;$exe=$null;if($us -match '^\\s*"([^"]+)"'){$exe=$Matches[1]}elseif($us -match '^\\s*([^\\s]+)'){$exe=$Matches[1]};$uninstallerPath=if($exe){[IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($exe))}else{$null};$locationMatches=(-not $item.InstallLocation)-or([IO.Path]::GetFullPath($item.InstallLocation).TrimEnd('\\') -ieq $target);if($uninstallerPath -and $uninstallerPath.TrimEnd('\\') -ieq $target -and $locationMatches){$regs+=@{key=$item.PSPath;name=$item.DisplayName;version=$item.DisplayVersion;location=$item.InstallLocation;uninstallerPath=$uninstallerPath;uninstallString=$us}}}};$links=@();$folders=@([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('CommonPrograms'),[Environment]::GetFolderPath('CommonDesktopDirectory'))|Where-Object{$_};$shell=New-Object -ComObject WScript.Shell;foreach($folder in $folders){Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {$link=$shell.CreateShortcut($_.FullName);if($link.TargetPath){$resolved=[IO.Path]::GetFullPath($link.TargetPath);if($resolved.Equals($target,[StringComparison]::OrdinalIgnoreCase)-or $resolved.StartsWith($targetPrefix,[StringComparison]::OrdinalIgnoreCase)){$links+=@{path=$_.FullName;target=$link.TargetPath}}}}};@{registrations=@($regs);shortcuts=@($links)}|ConvertTo-Json -Compress -Depth 4`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellUtf8(script)], { cwd: runRoot, env: isolationEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  child.stdout?.on('data', data => chunks.push(Buffer.from(data)));
  const [code] = await once(child, 'close') as [number | null];
  if (code !== 0) throw new Error('无法只读检查本轮 HKCU 安装登记与快捷方式。');
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  const registrations = Array.isArray(value.registrations) ? value.registrations : value.registrations ? [value.registrations] : [];
  const shortcuts = Array.isArray(value.shortcuts) ? value.shortcuts : value.shortcuts ? [value.shortcuts] : [];
  return { registrations, shortcuts, registrationCount: registrations.length, shortcutCount: shortcuts.length };
}
async function inspectExistingInstalls(): Promise<void> {
  recordStage('检查 appId、注册安装路径和快捷方式冲突');
  const script = `$ErrorActionPreference='SilentlyContinue';$keys=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');$rows=@();foreach($key in $keys){$matches=@(Get-ItemProperty $key|Where-Object{$_.DisplayName -match '^StoneMark($| )'-or $_.Publisher -match 'StoneMark'});if($matches.Count -gt 0){$rows+=@($matches|Select-Object DisplayName,DisplayVersion,Publisher,InstallLocation,UninstallString)}};$folders=@([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('CommonPrograms'),[Environment]::GetFolderPath('CommonDesktopDirectory'))|Where-Object{$_};$links=@();foreach($folder in $folders){$matches=@(Get-ChildItem -LiteralPath $folder -Filter '*StoneMark*.lnk' -Recurse -ErrorAction SilentlyContinue);if($matches.Count -gt 0){$links+=@($matches|Select-Object -ExpandProperty FullName)}};@{installs=@($rows);shortcuts=@($links)}|ConvertTo-Json -Compress -Depth 4`;
  const query = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellUtf8(script)], { cwd: runRoot, env: isolationEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  query.stdout?.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const [code] = await new Promise<[number | null]>((resolve, reject) => { query.once('error', reject); query.once('close', exitCode => resolve([exitCode])); });
  if (code !== 0) throw new Error('无法只读检查 Windows StoneMark 安装登记。');
  const text = Buffer.concat(chunks).toString('utf8').trim();
  const discovered = text ? JSON.parse(text) : {};
  const entries: any[] = discovered.installs ? (Array.isArray(discovered.installs) ? discovered.installs : [discovered.installs]) : [];
  const shortcuts: string[] = Array.isArray(discovered.shortcuts) ? discovered.shortcuts : discovered.shortcuts ? [discovered.shortcuts] : [];
  addCheck('未发现需保护的既有StoneMark安装登记或快捷方式', entries.length === 0 && shortcuts.length === 0, { discoveredStoneMarkInstalls: entries, shortcuts });
  report.notes.push(`只读发现 ${entries.length} 条 StoneMark 卸载登记、${shortcuts.length} 个快捷方式；遇到任一项即停，不覆盖/卸载既有应用。`);
}
async function prepareRun(): Promise<void> {
  await mkdir(runRoot, { recursive: true });
  for (const directory of [oldInstallDir, newInstallDir, userData, serviceData, sourceA, sourceB]) {
    if (!within(runRoot, directory)) throw new Error(`隔离目录越界：${directory}`);
  }
  addCheck('所有本轮profile/项目/安装目录互相隔离且位于唯一runRoot', new Set([oldInstallDir, newInstallDir, userData, serviceData, sourceA, sourceB]).size === 6 && [oldInstallDir, newInstallDir, userData, serviceData, sourceA, sourceB].every(directory => within(runRoot, directory)), { runRoot });
  for (const directory of [userData, serviceData]) await mkdir(directory, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r18'), sourceA, { recursive: true });
  await cp(path.join(root, 'samples', 'orders-r18'), sourceB, { recursive: true });
  for (const projectDirectory of [sourceA, sourceB]) {
    await writeFile(path.join(projectDirectory, 'modules', 'orders', 'hover-menu.html'), hoverFixtureHtml, 'utf8');
    const projectFile = path.join(projectDirectory, 'stonemark.project.json');
    const project = JSON.parse(await readFile(projectFile, 'utf8'));
    const ordersModule = project.modules.find((item: any) => item.id === 'orders');
    if (!ordersModule) throw new Error('隔离fixture中缺少orders模块。');
    ordersModule.pages.push({ id: 'orders.hover', path: 'hover-menu.html', name: '悬停与重定位验收' });
    if (!project.scenarios?.some((item: any) => item.id === 'review-failure' && item.entryPageId === 'orders.list') || !ordersModule.pages.some((page: any) => page.id === 'orders.detail')) throw new Error('隔离fixture缺少场景默认入口与自定义入口对照页面。');
    await writeFile(projectFile, `${JSON.stringify(project, null, 2)}\n`, 'utf8');
  }
  await persist();
}
async function main(): Promise<void> {
  await prepareRun();
  await persist();
  if (process.argv.includes('--plan-only') && (!oldInstaller || !newInstaller)) {
    report.notes.push('仅输出D16执行计划；未运行installer、GUI、MCP或真实产品步骤，所有成品验收项保持pending。');
    await persist();
    process.stdout.write(`D16计划报告（未执行产品操作）：${reportPath}\n`);
    return;
  }
  if (!process.argv.includes('--plan-only') && !process.argv.includes('--go')) {
    throw new Error('默认只执行计划预检；请显式传 --go 执行隔离安装/GUI验收。');
  }
  await verifyInputs();
  await inspectExistingInstalls();
  if (process.argv.includes('--plan-only')) {
    report.notes.push('计划预检结束：未启动installer、installed app、service、MCP或GUI；全部plannedCases保持pending。');
    await persist();
    process.stdout.write(`D16 计划预检完成（未执行安装）：${reportPath}\n`);
  appendFileSync(consoleLogPath, `D16 计划预检完成（未执行安装）：${reportPath}\n`, 'utf8');
    return;
  }
  if (!process.argv.includes('--go')) throw new Error('真实执行未授权。');
  await verifyUpgradeLifecycle();
  if (report.checks.some(item => item.status !== 'passed')) throw new Error('D16存在未通过或未执行的验收项，不能标记完成。');
  report.status = 'passed';
  report.stage = 'D16隔离安装/升级/卸载与F01–F10验收完成';
  report.plannedCases.splice(0);
  report.notes.push('本轮已执行0.1安装→installed GUI→idle service→0.2 installer原位升级→数据逻辑快照→重启→卸载和保留校验，以及F01–F10代表流程。结果只适用于本隔离Windows profile。');
  report.notes.push('F03/F04/F09/F10均通过已安装应用入口、真实隔离service/MCP、原生画布和本轮Edge profile执行；性能记录仅表示本机基线，不代表产品阈值。');
  await persist();
  process.stdout.write(`D16 installed-app验收通过：${reportPath}\n`);
  appendFileSync(consoleLogPath, `D16 installed-app验收通过：${reportPath}\n`, 'utf8');
}

try {
  await main();
} catch (error) {
  report.status = 'failed';
  report.checks.push({ name: '脚本执行', status: 'failed', detail: error instanceof Error ? error.message : '未知错误' });
  await persist();
  process.stderr.write(`D16 验收脚本失败：${error instanceof Error ? error.message : '未知错误'}\n报告：${reportPath}\n`);
  appendFileSync(consoleLogPath, `D16 验收脚本失败：${error instanceof Error ? error.message : '未知错误'}\n报告：${reportPath}\n`, 'utf8');
  process.exitCode = 1;
} finally {
  desktopCdp?.close();
  if (inspectorCdp) {
    await inspectorCdp.evaluate(`(()=>{const state=globalThis.__d16ReplayWindowObservation;if(!state)return false;const req=process.getBuiltinModule('module').createRequire(${JSON.stringify(path.join(root, 'package.json'))});req('electron').app.removeListener('browser-window-created',state.listener);for(const item of state.windows){if(!item.contentsDestroyed){item.contentsRef.removeListener('did-navigate',item.navigateListener);item.contentsRef.removeListener('did-frame-navigate',item.frameNavigateListener);item.contentsRef.removeListener('page-title-updated',item.titleListener);item.contentsRef.removeListener('destroyed',item.contentsDestroyedListener)}if(!item.windowDestroyed){item.windowRef.removeListener('show',item.showListener);item.windowRef.removeListener('closed',item.windowClosedListener)}}delete globalThis.__d16ReplayWindowObservation;return true})()`).catch(() => false);
  }
  inspectorCdp?.close();
  for (const ownedChild of [...ownedChildren].reverse()) {
    const child = ownedChild.process;
    if (child.exitCode === null && child.pid) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('close', () => resolve()); killer.once('error', () => resolve());
        }, 5000);
        child.once('close', () => { clearTimeout(timer); resolve(); });
      });
    }
  }
  await cleanupOwnedBrowsers();
  for (const instance of ownedServiceInstances) {
    try {
      const current: any = await requestWorkspaceTransport(servicePipe, { method: 'service_get_status' }, 3000);
      if (current.pid !== instance.pid || current.instanceId !== instance.instanceId) continue;
      const actual = await processExecutable(instance.pid);
      if (path.resolve(actual).toLowerCase() !== path.resolve(instance.executablePath).toLowerCase()) continue;
      const kill = spawn('taskkill.exe', ['/PID', String(instance.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      await once(kill, 'close');
    } catch { /* endpoint消失或身份不符时不触碰进程 */ }
  }
  await cleanupFailedInstall();
  await persist();
}
