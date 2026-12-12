import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

const root = process.cwd();
const artifacts = path.resolve(process.env.STONEMARK_VERIFY_ROOT ?? path.join(root, '.artifacts/d03'));
if (![path.resolve(root, '.artifacts/d03'), path.resolve(root, '.artifacts/d05/d03'), path.resolve(root, '.artifacts/d06/d03')].includes(artifacts)) throw new Error(`D03 证据目录仅允许独立 D03/D05/D06 子目录：${artifacts}`);
const run = `${Date.now()}-${randomBytes(4).toString('hex')}`;
const packageRoot = path.join(path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(root, '.artifacts/d03/package')), 'StoneMark-win32-x64');
const app = path.join(packageRoot, 'StoneMark.exe');
const userData = path.join(artifacts, 'user-data', run);
const profile = path.join(userData, 'profile');
const stonemarkData = path.join(userData, 'control-data');
const port = 19300 + Math.floor(Math.random() * 1000);
const pipe = `\\\\.\\pipe\\stonemark-d03-${run}`;
const rootHtml = path.join(artifacts, `普通 页面 ${run}`);
const importHtml = path.join(artifacts, `导入 空格 ${run}`);
const sample = path.join(root, 'samples', 'orders-r18');
const copyA = path.join(artifacts, `订单副本 甲 ${run}`);
const copyB = path.join(artifacts, `订单副本 乙 ${run}`);
const moved = path.join(artifacts, `重定位 中文 ${run}`);
const evidenceId = `d03-${run}`;
const evidenceBytes = Buffer.from(`D03 evidence ${run} 中文`, 'utf8');
const report: Record<string, unknown> = { run, status: 'failed', runtime: { platform: process.platform, arch: process.arch, node: process.version, electron: '45.3.3', package: app }, directories: {}, projects: [], commands: [], checks: [], screenshots: [] };
const children = new Set<ChildProcess>();
let desktop: ChildProcess | undefined;
let service: ChildProcess | undefined;
let sequence = 0;
let socket: WebSocket | undefined;
const pending = new Map<number, (value: any) => void>();
const runtimeErrors: string[] = [];

function check(name: string, ok: boolean, detail?: unknown) { (report.checks as any[]).push({ name, passed: ok, detail }); if (!ok) throw new Error(`${name} 失败：${JSON.stringify(detail)}`); }
function record(name: string, command: string, code: number | null, detail?: unknown) { (report.commands as any[]).push({ name, command, exitCode: code, detail }); }
function start(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, verbatimArguments = false) { const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: verbatimArguments }); children.add(child); child.once('close', () => children.delete(child)); return child; }
async function fetchJson(url: string, timeout = 15000): Promise<any> { const until = Date.now() + timeout; let last: unknown; while (Date.now() < until) { try { const response = await fetch(url); if (response.ok) return await response.json(); } catch (error) { last = error; } await delay(200); } throw new Error(`等待 CDP 超时：${url}；${String(last)}`); }
async function attachShell() {
  const until = Date.now() + 30000; let targets: any[] = []; let target: any;
  while (Date.now() < until) { targets = await fetchJson(`http://127.0.0.1:${port}/json/list`); target = targets.find((item: any) => item.type === 'page' && new URL(item.url).pathname.endsWith('/shell.html')); if (target) break; await delay(200); }
  check('CDP 只附加 shell.html window', !!target, targets.map((x: any) => ({ type: x.type, url: x.url })));
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { socket!.onopen = () => resolve(); socket!.onerror = () => reject(new Error('CDP WebSocket 连接失败')); });
  socket.onmessage = (event) => { const value = JSON.parse(String(event.data)); if (value.id) pending.get(value.id)?.(value); };
  socket.addEventListener('message', (event) => { const value = JSON.parse(String(event.data)); if (value.method === 'Runtime.exceptionThrown') runtimeErrors.push(value.params?.exceptionDetails?.text || 'renderer exception'); });
}
function cdp(method: string, params: Record<string, unknown> = {}) { return new Promise<any>((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 请求超时：${method}`)); }, 15000); pending.set(id, (value) => { clearTimeout(timer); pending.delete(id); value.error ? reject(new Error(value.error.message)) : resolve(value.result); }); socket!.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expression: string) { const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.text); return result.result?.value; }
async function waitFor(expression: string, label: string) { const until = Date.now() + 20000; while (Date.now() < until) { if (await evaluate(expression)) return; await delay(150); } const state = await evaluate("({status:document.querySelector('#status')?.textContent,message:document.querySelector('#message')?.textContent,notice:document.querySelector('#project-notice')?.textContent,panel:document.querySelector('#project-panel')?.hidden,title:document.querySelector('#project-title')?.textContent,details:document.querySelector('#project-details')?.textContent})"); throw new Error(`等待 DOM 超时：${label}；状态=${JSON.stringify(state)}`); }
async function click(selector: string) { await waitFor(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&e.getClientRects().length>0&&(!e.closest('dialog')||e.closest('dialog').open)})()`, `可见按钮 ${selector}`); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function returnHome() { if (await evaluate("document.querySelector('#project-panel').open")) { await click('#close-project-panel'); await waitFor("!document.querySelector('#project-panel').open", '关闭项目详情'); } if (await evaluate("!document.querySelector('#workbench').hidden")) { await click('#home-button'); await waitFor("!document.querySelector('#project-home').hidden && document.querySelector('#workbench').hidden", '返回项目首页'); } }
async function openProjectDetails() { if (!await evaluate("document.querySelector('#project-panel').open")) await click('#show-project-details'); await waitFor("document.querySelector('#project-panel').open", '打开项目详情对话框'); }
async function setValue(selector: string, value: string) { await waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, selector); await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
async function waitText(selector: string, text: string) { await waitFor(`(document.querySelector(${JSON.stringify(selector)})?.textContent||'').includes(${JSON.stringify(text)})`, `${selector} 包含 ${text}`); }
async function waitFile(file: string) { const until = Date.now() + 20000; while (Date.now() < until) { try { await readFile(file); return; } catch { await delay(100); } } throw new Error(`等待文件生成超时：${file}`); }
async function moveDirectoryAfterStop(source: string, destination: string) { const until = Date.now() + 15000; let last: unknown; while (Date.now() < until) { try { await rename(source, destination); return; } catch (error) { last = error; await delay(300); } } throw new Error(`服务已停后移动工作区仍失败：${String(last)}`); }
async function screenshot(name: string) { const result = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const file = path.join(artifacts, `${name}-${run}.png`); await writeFile(file, Buffer.from(result.data, 'base64')); (report.screenshots as string[]).push(file); }
async function stopDesktop() { if (!desktop?.pid || desktop.exitCode !== null) return; const killer = spawn('taskkill.exe', ['/PID', String(desktop.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); await Promise.race([new Promise(resolve => killer.once('close', resolve)), delay(8000)]); await Promise.race([new Promise(resolve => desktop!.once('close', resolve)), delay(8000)]); record('停止本轮桌面进程树', `taskkill.exe /PID ${desktop.pid} /T /F`, killer.exitCode); }
async function stopService() { const child = service; if (!child?.pid || child.exitCode !== null) return; const pid = child.pid; const exited = new Promise(resolve => child.once('close', resolve)); const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); await Promise.race([new Promise(resolve => killer.once('close', resolve)), delay(8000)]); await Promise.race([exited, delay(8000)]); record('停止本轮服务进程树', `taskkill.exe /PID ${pid} /T /F`, killer.exitCode); }
async function startPackagedService(env: NodeJS.ProcessEnv) { const cmd = path.join(packageRoot, 'StoneMark-Service.cmd'); const child = start('cmd.exe', ['/d', '/s', '/c', `""${cmd}""`], env, path.join(artifacts, 'service-cwd', run), true); service = child; let output = ''; child.stdout?.on('data', x => output += x.toString()); child.stderr?.on('data', x => output += x.toString()); const until = Date.now() + 20000; while (Date.now() < until) { try { const ctx = await requestWorkspaceTransport(pipe, { method: 'project_get_context' }) as any; if (ctx) return { ctx, output }; } catch {} await delay(200); } throw new Error(`StoneMark-Service.cmd 未就绪：${output.slice(-1000)}`); }
async function main() {
  check('Windows x64', process.platform === 'win32' && process.arch === 'x64', { platform: process.platform, arch: process.arch });
  await mkdir(artifacts, { recursive: true }); await mkdir(userData, { recursive: true });
  await mkdir(path.join(artifacts, 'service-cwd', run), { recursive: true }); await mkdir(stonemarkData, { recursive: true });
  await mkdir(path.join(rootHtml, 'pages', 'nested'), { recursive: true });
  await writeFile(path.join(rootHtml, 'index.html'), '<!doctype html><title>中文根页</title><h1>中文根页</h1>');
  await writeFile(path.join(rootHtml, 'pages', 'nested', 'detail.html'), '<!doctype html><title>详情页</title><h1>详情页</h1>');
  await mkdir(importHtml, { recursive: true }); await writeFile(path.join(importHtml, 'home.html'), '<!doctype html><title>导入首页</title>');
  await cp(sample, copyA, { recursive: true }); await cp(sample, copyB, { recursive: true });
  (report.directories as any) = { ordinary: rootHtml, import: importHtml, copies: [copyA, copyB], moved };
  const env = { ...process.env, STONEMARK_DATA_DIR: stonemarkData, STONEMARK_PIPE: pipe, ELECTRON_DISABLE_GPU: '1' };
  const serviceReady = await startPackagedService(env);
  (report as any).service = { pid: service?.pid, pipe };
  desktop = start(app, ['--d03-check', `--d03-test-directory=${rootHtml}`, `--d03-test-directory=${rootHtml}`, `--d03-test-directory=${copyA}`, `--d03-test-directory=${copyB}`, `--d03-test-directory=${importHtml}`, `--d03-test-directory=${moved}`, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], env, artifacts);
  let output = ''; desktop.stdout?.on('data', x => { output += x.toString(); }); desktop.stderr?.on('data', x => { output += x.toString(); });
  await attachShell(); await cdp('Page.enable'); await cdp('Runtime.enable');
  await waitFor("document.readyState === 'complete' && !!window.stonemarkDesktop && !document.querySelector('#project-home').hidden", '首页 ready 与桌面桥接');
  // DOM 操作均由真实 shell 的点击、表单提交和输入事件触发。
  await click('#choose-project'); await waitFor("!document.querySelector('#choose-project').disabled && document.querySelector('#project-panel').open && document.querySelector('#project-details').textContent.includes('发现 2 个 HTML 页面')", '普通目录取消前导入表单');
  await click('[data-action=cancel]'); await waitFor("!document.querySelector('#project-panel').open", '取消导入关闭面板');
  check('取消普通目录初始化未写清单', await readFile(path.join(rootHtml, 'stonemark.project.json')).then(() => false, () => true));
  await click('#choose-project'); await waitFor("!document.querySelector('#choose-project').disabled && document.querySelector('#project-panel').open && document.querySelector('#project-details').textContent.includes('发现 2 个 HTML 页面')", '普通目录初始化表单');
  await setValue('#import-name', `中文普通项目 ${run}`);
  await evaluate("(()=>{const e=document.querySelector('#import-entry');e.value='pages/nested/detail.html';e.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await evaluate("(()=>{const e=[...document.querySelectorAll('select[data-path]')].find(x=>x.dataset.path==='pages/nested/detail.html');e.value='pages';e.dispatchEvent(new Event('change',{bubbles:true}))})()");
  const importState = await evaluate("({entry:document.querySelector('#import-entry').value,modules:[...document.querySelectorAll('select[data-path]')].map(x=>[x.dataset.path,x.value]),disabled:document.querySelector('[data-action=init]').disabled})");
  check('初始化表单具有入口及模块选择值', Boolean(importState.entry && importState.modules.length === 2 && !importState.disabled), importState);
  await click('[data-action=init]'); await waitFile(path.join(rootHtml, 'stonemark.project.json')); await openProjectDetails();
  await waitFor("document.querySelector('#tree').querySelector('[data-page-id]') !== null", '项目初始化后显示页面索引');
  check('初始化写入清单并显示嵌套入口', await evaluate("document.querySelector('#tree').textContent.includes('默认入口') && document.querySelector('#project-location').textContent.includes('普通 页面')"));
  await screenshot('d03-index');
  const ordinaryManifest = JSON.parse(await readFile(path.join(rootHtml, 'stonemark.project.json'), 'utf8'));
  check('普通目录清单 schema、入口及模块祖先', ordinaryManifest.schemaVersion === 1 && ordinaryManifest.modules.some((m: any) => m.directory === 'pages' && m.pages.some((p: any) => p.id === ordinaryManifest.entryPageId && p.path === 'nested/detail.html')), ordinaryManifest);
  for (const directory of [copyA, copyB]) {
    await returnHome();
    await waitFor("!document.querySelector('#choose-project').disabled", '打开目录按钮恢复');
    await click('#choose-project'); await waitFor("document.querySelector('#project-panel').open && !!document.querySelector('[data-action=open]') && document.querySelector('#project-title-dialog').textContent.includes('订单验收')", `识别副本 ${path.basename(directory)}`);
    const inspectedTitle = await evaluate("document.querySelector('#project-title-dialog').textContent");
    check(`副本检查结果名称 ${path.basename(directory)}`, inspectedTitle.includes('订单'), inspectedTitle);
    await click('[data-action=open]'); await waitFor("!document.querySelector('#project-panel').open && !document.querySelector('#workbench').hidden", `打开副本工作台 ${path.basename(directory)}`); await openProjectDetails(); await waitFor(`document.querySelector('#project-location').textContent.includes(${JSON.stringify(directory)}) && !document.querySelector('[data-action=open]') && document.querySelector('#tree').querySelector('[data-page-id]') !== null`, `打开副本 ${path.basename(directory)}`);
  }
  await setValue('#page-search-dialog', 'orders.detail');
  check('取消导入前保留当前副本搜索结果', await evaluate("document.querySelector('#tree-dialog').querySelector('[data-page-id=\"orders.detail\"]') !== null"));
  await returnHome(); await click('#choose-project'); await waitFor("!document.querySelector('#choose-project').disabled && document.querySelector('#project-panel').open && document.querySelector('#project-details').textContent.includes('发现 1 个 HTML 页面')", '另一个普通目录导入表单');
  await click('[data-action=cancel]');
  await click('#resume-workbench'); await openProjectDetails();
  await waitFor(`document.querySelector('#project-location').textContent.includes(${JSON.stringify(copyB)}) && document.querySelector('#tree').querySelector('[data-page-id=\"orders.detail\"]') !== null`, '取消导入后恢复原工作区和搜索结果');
  check('取消另一个目录导入后恢复原项目及搜索状态', await readFile(path.join(importHtml, 'stonemark.project.json')).then(() => false, () => true), { projectLocation: await evaluate("document.querySelector('#project-location').textContent"), search: await evaluate("document.querySelector('#page-search').value") });
  await setValue('#page-search', '');
  await returnHome(); await click('#show-workspaces'); await waitFor("document.querySelectorAll('[data-workspace-id]').length >= 3", '登记工作区列表');
  const entries = await evaluate("[...document.querySelectorAll('[data-workspace-id]')].map(e=>({id:e.dataset.workspaceId,text:e.textContent}))");
  const orders = entries.filter((e: any) => e.text.includes(copyA) || e.text.includes(copyB));
  check('同项目副本有不同工作区 ID 与路径', orders.length === 2 && orders[0].id !== orders[1].id && orders[0].text !== orders[1].text, orders);
  const primaryId = orders.find((entry: any) => entry.text.includes(copyA)).id;
  const secondaryId = orders.find((entry: any) => entry.text.includes(copyB)).id;
  await click(`[data-action=open-workspace][data-workspace-id="${primaryId}"]`);
  await waitFor("!document.querySelector('#project-panel').open && !document.querySelector('#workbench').hidden", '打开已登记工作区工作台');
  await openProjectDetails();
  await waitFor("document.querySelector('#project-details').textContent.includes('待登记页面')", 'R18 待登记候选');
  const contextReply = await requestWorkspaceTransport(pipe, { method: 'project_get_context', workspaceId: primaryId }) as any;
  const objectSaved = await requestWorkspaceTransport(pipe, { method: 'evidence_save_object', workspaceId: primaryId, evidenceId, base64: evidenceBytes.toString('base64') }) as any;
  check('R18 工作区及 D02 风格证据对象已创建', contextReply.project?.projectId === 'orders-demo' && objectSaved.sizeBytes === evidenceBytes.length, { workspaceId: primaryId, projectId: contextReply.project?.projectId, evidenceId, bytes: objectSaved.sizeBytes });
  await waitFor("!!document.querySelector('[data-action=registration]')", '登记待登记页面'); await click('[data-action=registration]');
  const registration = await evaluate("({name:document.querySelector('form[data-action=registration] input').value,module:[...document.querySelectorAll('form[data-action=registration] select option')].map(x=>x.value)})");
  check('登记表预填页面名称并提供祖先模块选择', registration.name && registration.module.includes('modules/orders'), registration);
  await setValue('form[data-action=registration] input', 'D03 新稳定页面');
  await evaluate("(()=>{const s=document.querySelector('form[data-action=registration] select');s.value='modules/orders';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await click('form[data-action=registration] [data-action=register]'); await waitFor("document.querySelector('#project-notice').textContent.includes('页面已登记')", '确认页面登记'); await openProjectDetails();
  const manifestPath = path.join(copyA, 'stonemark.project.json'); const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.modules[0].pages.push({ id: 'orders.d03-new', path: 'new.html', name: '外部新增页' });
  const detail = manifest.modules[0].pages.find((p: any) => p.id === 'orders.detail'); const oldPath = detail.path; detail.path = 'review/detail-moved.html';
  await mkdir(path.join(copyA, 'modules/orders/review'), { recursive: true }); await rename(path.join(copyA, 'modules/orders', oldPath), path.join(copyA, 'modules/orders/review/detail-moved.html'));
  await writeFile(path.join(copyA, 'modules/orders/new.html'), '<!doctype html><title>外部新增页</title>');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  await rm(path.join(copyA, 'fixtures/review-success.json'));
  await click('[data-action=refresh]'); await waitFor("document.querySelector('#tree-dialog').textContent.includes('外部新增页')", '索引刷新后出现新增页');
  await setValue('#page-search-dialog', 'orders.d03-new'); check('按稳定页面 ID 搜索', await evaluate("document.querySelector('#tree-dialog').querySelector('[data-page-id=\"orders.d03-new\"]') !== null"));
  await setValue('#page-search-dialog', 'review/detail-moved.html'); check('同 ID 移动后可按新路径搜索', await evaluate("document.querySelector('#tree-dialog').querySelector('[data-page-id=\"orders.detail\"]') !== null"));
  await setValue('#page-search-dialog', '');
  const refreshed = await evaluate("document.querySelector('#project-details').textContent");
  check('刷新显示缺失场景 fixture 状态', refreshed.includes('fixtures/review-success.json') && refreshed.includes('缺失'), refreshed);
  await screenshot('d03-index');
  const otherIndex = await requestWorkspaceTransport(pipe, { method: 'project_get_index', workspaceId: secondaryId }) as any;
  check('另一副本索引未被主副本编辑影响', !otherIndex.pages.some((p: any) => p.pageId === 'orders.d03-new') && otherIndex.pages.some((p: any) => p.pageId === 'orders.detail' && p.path.endsWith(oldPath)), { workspaceId: secondaryId, pages: otherIndex.pages.map((p: any) => ({ pageId: p.pageId, path: p.path })) });
  const beforeMoveObject = await requestWorkspaceTransport(pipe, { method: 'evidence_get_object', workspaceId: primaryId, evidenceId }) as any;
  check('重定位前证据字节可读', Buffer.from(beforeMoveObject.base64, 'base64').equals(evidenceBytes), { bytes: evidenceBytes.length });
  await stopService();
  let endpointClosed = false; try { await requestWorkspaceTransport(pipe, { method: 'project_get_context' }); } catch { endpointClosed = true; }
  check('工作区目录移动前本轮服务端点已关闭', endpointClosed);
  const realArtifacts = await realpath(artifacts); const realSource = await realpath(copyA); const realDestinationParent = await realpath(artifacts);
  check('移动源与目标父级均位于本轮隔离产物目录', realSource.startsWith(`${realArtifacts}${path.sep}`) && realDestinationParent === realArtifacts && !(await readFile(path.join(moved, 'stonemark.project.json')).then(() => true, () => false)), { source: realSource, artifacts: realArtifacts });
  await moveDirectoryAfterStop(copyA, moved); await startPackagedService(env);
  await returnHome(); await click('#show-workspaces'); await waitFor(`!!document.querySelector('[data-action=relocate][data-workspace-id="${primaryId}"]')`, '原路径工作区需要重新定位');
  await click(`[data-action=relocate][data-workspace-id="${primaryId}"]`);
  await waitFor("!document.querySelector('#project-panel').open && !document.querySelector('#workbench').hidden", '重定位后打开工作台');
  await openProjectDetails();
  await waitFor("document.querySelector('#project-location').textContent.includes('重定位')", '重新定位至新路径');
  const afterMove = await requestWorkspaceTransport(pipe, { method: 'project_get_context', workspaceId: primaryId }) as any;
  const afterObject = await requestWorkspaceTransport(pipe, { method: 'evidence_get_object', workspaceId: primaryId, evidenceId }) as any;
  const registry = JSON.parse(await readFile(path.join(stonemarkData, 'workspaces.json'), 'utf8')) as { entries: { workspaceId: string; directory: string }[] };
  const relocated = registry.entries.find(entry => entry.workspaceId === primaryId);
  const relocatedDomPath = await evaluate("document.querySelector('#project-location').textContent");
  check('重定位保留工作区 ID、新路径与原证据字节', afterMove.workspaceId === primaryId && relocated?.directory === moved && relocatedDomPath.includes(moved) && Buffer.from(afterObject.base64, 'base64').equals(evidenceBytes), { workspaceId: afterMove.workspaceId, directory: relocated?.directory, domPath: relocatedDomPath, evidenceId, bytes: evidenceBytes.length });
  await returnHome(); await click('#show-demo'); await waitFor("document.querySelector('#status').textContent.includes('R18')", '切回 R18 内置演示');
  check('内置演示保留 R17/R18 修订选项', await evaluate("[...document.querySelectorAll('#revision option')].map(x=>x.value).sort().join(',') === 'R17,R18'"));
  await screenshot('d03-final-index');
  report.projects = [{ workspaceId: primaryId, projectId: 'orders-demo', directory: moved, evidenceId }, { workspaceId: secondaryId, projectId: 'orders-demo', directory: copyB }];
  (report as any).startup = serviceReady.output.slice(-1000);
  check('D03 shell 启动输出无崩溃', desktop.exitCode === null && !/FATAL|D01_SMOKE_FAIL|D01 启动失败/i.test(output), output.slice(-1200));
  check('renderer 无未处理异常', runtimeErrors.length === 0, runtimeErrors);
  record('打包桌面 D03 GUI', `${app} --d03-check --remote-debugging-port=${port} --user-data-dir=<隔离目录>`, desktop.exitCode, '进程保持运行供 CDP 验收');
  report.status = 'passed';
}
try { await main(); }
catch (error) { report.error = String(error); process.exitCode = 1; }
finally { (report as any).rendererErrors = runtimeErrors; if (report.status !== 'passed' && socket?.readyState === WebSocket.OPEN) await screenshot('d03-failure').catch(() => {}); if (socket?.readyState === WebSocket.OPEN) socket.close(); await stopDesktop(); await stopService(); for (const child of children) if (child.pid && child.exitCode === null) child.kill(); await mkdir(artifacts, { recursive: true }); await writeFile(path.join(artifacts, 'windows-verification.json'), JSON.stringify(report, null, 2), 'utf8'); process.stdout.write(`${JSON.stringify(report, null, 2)}\n`); }
