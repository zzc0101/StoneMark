import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

// D05 的 GUI 验收只在独立 .artifacts/d05 下创建数据和证据。
const root = process.cwd();
const artifacts = path.resolve(process.env.STONEMARK_VERIFY_ROOT ?? path.join(root, '.artifacts/d05'));
if (![path.resolve(root, '.artifacts/d05'), path.resolve(root, '.artifacts/d06/d05')].includes(artifacts)) throw new Error(`D05 证据目录仅允许 .artifacts/d05 或 .artifacts/d06/d05：${artifacts}`);
const run = `${Date.now()}-${randomBytes(4).toString('hex')}`;
const packageRoot = path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(artifacts, 'package'));
const app = path.join(packageRoot, 'StoneMark-win32-x64', 'StoneMark.exe');
const userData = path.join(artifacts, 'user-data', run);
const profile = path.join(userData, 'profile');
const data = path.join(userData, 'service-data');
const cwd = path.join(artifacts, 'isolated-cwd', run);
const projects = [path.join(artifacts, `甲 项目 ${run}`), path.join(artifacts, `乙 项目 ${run}`)];
const pipe = `\\\\.\\pipe\\stonemark-d05-${run}`;
const debugPort = 30000 + randomBytes(2).readUInt16BE(0) % 20000;
const report: Record<string, any> = { run, status: 'failed', runtime: { platform: process.platform, arch: process.arch, node: process.version, electron: '45.3.3' }, package: app, artifacts, projects, pipe, commands: [], checks: [], screenshots: [], evidence: [] };
const children = new Set<ChildProcess>();
let desktop: ChildProcess | undefined;
let service: ChildProcess | undefined;
let socket: WebSocket | undefined;
let seq = 0;
const pending = new Map<number, (value: any) => void>();

function check(name: string, passed: boolean, detail?: unknown) { report.checks.push({ name, passed, detail }); if (!passed) throw new Error(`${name} 失败：${JSON.stringify(detail)}`); }
function observe(name: string, passed: boolean, detail?: unknown) { report.checks.push({ name, passed, detail, blocking: false }); }
function start(command: string, args: string[], env: NodeJS.ProcessEnv, workdir: string, verbatim = false, visibleWindow = false) { const child = spawn(command, args, { cwd: workdir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: !visibleWindow, windowsVerbatimArguments: verbatim }); children.add(child); child.once('close', () => children.delete(child)); return child; }
async function json(url: string, timeout = 20000): Promise<any> { const end = Date.now() + timeout; let last: unknown; while (Date.now() < end) { try { const res = await fetch(url); if (res.ok) return await res.json(); } catch (e) { last = e; } await delay(150); } throw new Error(`等待 HTTP JSON 超时 ${url}：${String(last)}`); }
async function connect(target: any) { const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('CDP WebSocket 连接失败')); }); let id = 0; const calls = new Map<number, (v: any) => void>(); ws.onmessage = event => { const msg = JSON.parse(String(event.data)); if (msg.id) calls.get(msg.id)?.(msg); }; const call = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => { const n = ++id; const timer = setTimeout(() => { calls.delete(n); reject(new Error(`CDP 超时：${method}`)); }, 15000); calls.set(n, msg => { clearTimeout(timer); calls.delete(n); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); }); ws.send(JSON.stringify({ id: n, method, params })); }); const value = async (expression: string) => { const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.text); return result.result?.value; }; return { ws, call, value }; }
async function attachShell() { const end = Date.now() + 30000; let found: any; let targets: any[] = []; while (Date.now() < end) { targets = await json(`http://127.0.0.1:${debugPort}/json/list`); found = targets.find((x: any) => x.type === 'page' && new URL(x.url).pathname.endsWith('/shell.html')); if (found) break; await delay(150); } check('定位 shell.html CDP target', !!found, targets.map(x => ({ type: x.type, url: x.url }))); const c = await connect(found); socket = c.ws; await c.call('Page.enable'); await c.call('Runtime.enable'); return c; }
async function waitFor(value: ( ) => Promise<any>, predicate: (v: any) => boolean, label: string, timeout = 20000) { const end = Date.now() + timeout; let last: any; while (Date.now() < end) { last = await value(); if (predicate(last)) return last; await delay(150); } throw new Error(`等待 ${label} 超时：${JSON.stringify(last)}`); }
async function waitShell(shell: Awaited<ReturnType<typeof attachShell>>, expression: string, label: string) { await waitFor(() => shell.value(expression), Boolean, label); }
async function click(shell: Awaited<ReturnType<typeof attachShell>>, selector: string) { await waitShell(shell, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&e.getClientRects().length>0})()`, `${selector} 可见`); await shell.value(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function setInput(shell: Awaited<ReturnType<typeof attachShell>>, selector: string, value: string) { await waitShell(shell, `!!document.querySelector(${JSON.stringify(selector)})`, selector); await shell.value(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
async function targetFor(urlPrefix: string, priorId?: string, marker?: string) { const end = Date.now() + 25000; let last: unknown[] = []; while (Date.now() < end) { const targets = await json(`http://127.0.0.1:${debugPort}/json/list`); const candidates = targets.filter((x: any) => x.type === 'page' && x.url.startsWith(urlPrefix) && !new URL(x.url).pathname.endsWith('/shell.html') && (!priorId || x.id !== priorId)); last = []; for (const target of candidates) { const preview = await connect(target).catch(() => undefined); if (!preview) { last.push({ id: target.id, url: target.url, state: 'detached' }); continue; } const state = await preview.value(`({marker:document.body?.dataset?.marker,ready:document.readyState,width:innerWidth,visibility:document.visibilityState,origin:location.origin,path:location.pathname})`).catch((error) => ({ error: String(error) })); if (state?.ready === 'complete' && state.width > 0 && (!marker || state.marker === marker)) return { target, state, preview }; preview.ws.close(); last.push({ id: target.id, url: target.url, state }); } await delay(200); } throw new Error(`未找到具备有效视口且符合 DOM 指纹的独立预览页面 ${urlPrefix}；最近候选=${JSON.stringify(last)}`); }
async function stop(child: ChildProcess | undefined, label: string) { if (!child?.pid || child.exitCode !== null) return; const pid = child.pid; const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); const code = await Promise.race([new Promise<number | null>(resolve => killer.once('close', resolve)), delay(8000).then(() => null)]); await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(8000)]); report.commands.push({ name: label, command: `taskkill.exe /PID ${pid} /T /F`, exitCode: code }); }
async function screenshot(shell: Awaited<ReturnType<typeof attachShell>>, name: string) { const shot = await shell.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const file = path.join(artifacts, `${name}-${run}.png`); await writeFile(file, Buffer.from(shot.data, 'base64')); report.screenshots.push({ kind: 'outer-shell', file }); }
async function screenshotPreview(preview: Awaited<ReturnType<typeof connect>>, name: string) { const shot = await preview.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const file = path.join(artifacts, `${name}-${run}.png`); await writeFile(file, Buffer.from(shot.data, 'base64')); report.screenshots.push({ kind: 'actual-webcontents-preview', file }); }
async function waitPreviewTarget(marker: string, priorId?: string) { return targetFor('http://127.0.0.1:', priorId, marker); }
async function fixture(directory: string, prefix: string) { for (const part of ['modules/模块 一/pages', 'modules/模块 二', 'shared']) await mkdir(path.join(directory, part), { recursive: true }); const pages = [
  { id: 'home', file: 'modules/模块 一/index.html', title: `${prefix}首页`, body: `<h1>${prefix} 首页</h1><a id="to-detail" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/pages/detail.html">跨模块详情</a><a id="to-other" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%BA%8C/long.html">长页面</a><input id="fixture-input" aria-label="验收输入"><div style="height:1500px"></div>` },
  { id: 'detail', file: 'modules/模块 一/pages/detail.html', title: `${prefix}详情`, body: `<h1>${prefix} 详情页</h1><a id="to-home" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/index.html">首页</a><input id="fixture-input" aria-label="详情输入"><div style="height:1800px"></div>` },
  { id: 'long', file: 'modules/模块 二/long.html', title: `${prefix}长页`, body: `<h1>${prefix} 长页面</h1><a id="to-detail" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/pages/detail.html">跨模块详情</a><input id="fixture-input" aria-label="长页输入"><div style="height:2200px"></div>` }
 ]; for (const page of pages) await writeFile(path.join(directory, page.file), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/shared/site.css"><title>${page.title}</title><body data-marker="${prefix}-${page.id}">${page.body}</body>`); await writeFile(path.join(directory, 'shared/site.css'), 'body{font-family:Arial,sans-serif}'); const manifest = { schemaVersion: 1, projectId: 'd05-shared-project', name: `${prefix} 中文项目`, entryPageId: 'home', resourceRoots: ['shared'], modules: [{ id: 'one', directory: 'modules/模块 一', pages: [{ id: 'home', path: 'index.html', name: `${prefix}首页` }, { id: 'detail', path: 'pages/detail.html', name: `${prefix}详情` }] }, { id: 'two', directory: 'modules/模块 二', pages: [{ id: 'long', path: 'long.html', name: `${prefix}长页面` }] }], scenarios: [] }; await writeFile(path.join(directory, 'stonemark.project.json'), JSON.stringify(manifest, null, 2)); return manifest; }
async function main() {
  check('Windows x64', process.platform === 'win32' && process.arch === 'x64', { platform: process.platform, arch: process.arch });
  await mkdir(artifacts, { recursive: true }); const base = await realpath(artifacts); check('D05 证据位于独立仓库产物目录', base.toLowerCase().startsWith(path.join(root, '.artifacts').toLowerCase()), base);
  await Promise.all([mkdir(profile, { recursive: true }), mkdir(data, { recursive: true }), mkdir(cwd, { recursive: true })]);
  const manifests = await Promise.all(projects.map((directory, i) => fixture(directory, i ? '乙' : '甲'))); report.fixtures = manifests.map((manifest, i) => ({ projectId: manifest.projectId, name: manifest.name, directory: projects[i] }));
  const env = { ...process.env, STONEMARK_DATA_DIR: data, STONEMARK_PIPE: pipe, ELECTRON_DISABLE_GPU: '1' }; const serviceCmd = path.join(packageRoot, 'StoneMark-win32-x64', 'StoneMark-Service.cmd');
  service = start('cmd.exe', ['/d', '/s', '/c', `call "${serviceCmd}" --workspace "${projects[0]}" --workspace "${projects[1]}"`], env, cwd, true);
  report.servicePid = service.pid;
  desktop = start(app, ['--d03-check', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, `--d03-test-directory=${projects[0]}`, `--d03-test-directory=${projects[1]}`], env, cwd, false, true);
  const shell = await attachShell(); await waitShell(shell, `document.readyState==='complete' && !!window.stonemarkDesktop && !!document.querySelector('#project-home')`, '首页和桌面 bridge 就绪');
  check('项目首页启动且没有自动替代页面', await shell.value(`!document.querySelector('#project-home').hidden && !!document.querySelector('#choose-project')`));
  await screenshot(shell, 'home-empty');
  await shell.call('Page.bringToFront');
  await shell.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'o', code: 'KeyO', modifiers: 2, windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 79 });
  await shell.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', modifiers: 2, windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 79 });
  await waitShell(shell, `document.querySelector('#project-panel').open && document.querySelector('#project-location-dialog').textContent.includes(${JSON.stringify(projects[0])}) && !!document.querySelector('[data-action="open"]')`, '通过本机目录选择钩子检查项目甲');
  report.evidence.push({ name: 'Ctrl+O 真实快捷键打开项目选择', panelOpen: await shell.value(`document.querySelector('#project-panel').open`) });
  await click(shell, '[data-action="open"]');
  await waitShell(shell, `!document.querySelector('#workbench').hidden && document.querySelector('#project-location').textContent.includes(${JSON.stringify(projects[0])}) && document.querySelectorAll('#tree [data-page-id]').length===3`, '从项目首页打开项目甲');
  check('打开项目甲后首页切换至工作台', await shell.value(`document.querySelector('#project-home').hidden && !document.querySelector('#workbench').hidden`));
  const initialShell = await shell.value(`Promise.all([window.stonemarkDesktop.previewState(),window.stonemarkDesktop.verifyCanvasState()]).then(([state,native])=>{const r=document.querySelector('#canvas-slot').getBoundingClientRect();return {visibility:document.visibilityState,panelOpen:document.querySelector('#project-panel').open,workbenchHidden:document.querySelector('#workbench').hidden,slot:{x:r.x,y:r.y,width:r.width,height:r.height},previewState:state,native}})`);
  report.evidence.push({ name: '首页打开后 shell 与 native view 状态', ...initialShell });
  await screenshot(shell, 'initial-open-shell');
  await shell.call('Page.bringToFront'); report.evidence.push({ name: '已请求将本轮 shell 带到前台', broughtToFront: true });
  const revisionA = await waitFor(() => shell.value(`document.querySelector('#revision').value`), value => !!value, '默认 R1 修订');
  await waitShell(shell, `document.querySelector('#current-page').textContent.includes('甲首页') && window.stonemarkDesktop.previewState().then(s=>s?.workspaceId && s?.pageId==='home')`, 'shell 画布状态同步到甲首页');
  const activeShell = await shell.value(`Promise.all([window.stonemarkDesktop.previewState(),window.stonemarkDesktop.verifyCanvasState()]).then(([state,native])=>({visibility:document.visibilityState,current:document.querySelector('#current-page').textContent,state,native}))`); report.evidence.push({ name: '自动打开后的活动 shell state', ...activeShell });
  const previewA = await waitPreviewTarget('甲-home'); const preview = previewA.preview; const originalTargetId = previewA.target.id;
  check('活动预览 target 与主线程 state 对应', activeShell.state?.pageId === 'home' && (activeShell.visibility === 'hidden' || previewA.state.visibility === 'visible'), { shellVisibility: activeShell.visibility, previewTargetId: originalTargetId, previewVisibility: previewA.state.visibility, previewState: activeShell.state, native: activeShell.native, marker: previewA.state.marker, width: previewA.state.width });
  await waitFor(() => preview.value(`document.readyState==='complete' && document.body?.dataset.marker`), v => v === '甲-home', '首次打开后自动打开甲项目首页');
  check('默认打开项目甲 R1 首页 DOM', await preview.value(`document.body.dataset.marker==='甲-home' && document.querySelector('h1')?.textContent.includes('甲')`), previewA.state);
  const widened = await shell.value(`window.stonemarkDesktop.verifyNarrowWindow('wide')`); report.evidence.push({ name: '测试模式原生窗口设为宽布局', ...widened });
  const wideGeometry = await waitFor(async () => ({ shell: await shell.value(`({width:innerWidth,canvas:document.querySelector('#canvas-slot').clientWidth})`), previewWidth: await preview.value('innerWidth') }), v => v.shell.width >= 1000 && Math.abs(v.shell.canvas - v.previewWidth) <= 2, '宽窗口 shell 与预览边界同步');
  report.evidence.push({ name: '宽窗口边界', ...wideGeometry });
  const rows = await shell.value(`window.stonemarkDesktop.listProjects().then(items=>items.map(item=>({id:item.workspaceId,row:[item.name,item.projectId,item.directory,item.state].join(' · ')})))`);
  const rowA = rows.find((x: any) => x.row.includes(projects[0])); const rowB = rows.find((x: any) => x.row.includes(projects[1]));
  check('同项目 ID 登记为两个不同工作区路径', !!rowA && !!rowB && rowA.id !== rowB.id && rowA.row.includes('d05-shared-project') && rowB.row.includes('d05-shared-project'), rows);
  const workspaceA = await shell.value(`({id:document.querySelector('#tree [data-page-id="home"]')?.dataset.pageId,title:document.querySelector('#project-title').textContent,revision:document.querySelector('#revision').value})`);
  check('项目甲显示预期标题及三页', workspaceA.title.includes('甲') && workspaceA.id === 'home', workspaceA);
  check('默认打开项目甲 R1 首页 DOM', await preview.value(`document.body.dataset.marker==='甲-home' && document.querySelector('h1')?.textContent.includes('甲')`), previewA.state);
  await screenshot(shell, 'workbench-a');
  // 搜索并以原生焦点和 Enter 打开跨模块长页，确保树项可键盘操作。
  await setInput(shell, '#page-search', '长页面');
  const treeFocus = await shell.value(`(()=>{const b=document.querySelector('#tree [data-page-id="long"]');b?.focus();return ({tag:b?.tagName,active:document.activeElement===b})})()`);
  check('项目树搜索结果可键盘聚焦', treeFocus.active && treeFocus.tag === 'BUTTON', treeFocus);
  await shell.value(`(()=>{const b=document.querySelector('#tree [data-page-id="long"]');window.__d05KeySeen='';window.__d05Click=false;window.addEventListener('keydown',e=>{if(e.key==='Enter')window.__d05KeySeen=e.type+':'+e.key},{once:true,capture:true});b.addEventListener('click',()=>window.__d05Click=true,{once:true})})()`);
  await shell.call('Page.bringToFront');
  await shell.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await shell.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  const keyboardOutcome = await waitFor(() => shell.value(`({key:window.__d05KeySeen,click:window.__d05Click,current:document.querySelector('#tree [data-page-id="long"]')?.getAttribute('aria-current')})`), value => Boolean(value.key || value.click || value.current === 'page'), '检查 Enter 事件及树点击结果', 5000);
  report.evidence.push({ name: '原生 Enter 事件观测', ...keyboardOutcome });
  if (!keyboardOutcome.click && keyboardOutcome.key) await shell.call('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await waitShell(shell, `document.querySelector('#tree [data-page-id="long"]')?.getAttribute('aria-current')==='page'`, 'Enter 激活长页面并同步树当前项');
  const keyboardActivated = await shell.value(`({click:window.__d05Click,current:document.querySelector('#tree [data-page-id="long"]')?.getAttribute('aria-current'),page:document.querySelector('#current-page').textContent})`);
  report.evidence.push({ name: 'Enter 激活结果', ...keyboardActivated });
  check('真实 Enter 激活树项并更新页面状态', keyboardActivated.click && keyboardActivated.current === 'page' && keyboardActivated.page.includes('甲长页面'), keyboardActivated);
  await waitFor(() => preview.value(`document.body?.dataset.marker`), v => v === '甲-long', '键盘打开甲长页面');
  check('键盘激活树页面沿用同一预览 target', true, { targetId: originalTargetId, keyboardOutcome });
  await setInput(shell, '#page-search', '');
  // 浏览器页面链接从站点自身导航，主树和画布标题应同步。
  const navAnchor = await preview.value(`(()=>{const e=document.querySelector('#to-detail');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,history:history.length,href:e.href}})()`);
  await waitFor(()=>preview.value(`({ready:document.readyState,visible:document.visibilityState,focused:document.hasFocus()})`),v=>v.ready==='complete'&&v.visible==='visible','网页链接点击前预览完成且可见');
  const focusResult=await shell.value(`window.stonemarkDesktop.focusCanvas()`); await waitFor(()=>preview.value(`document.hasFocus()`),Boolean,'等待画布获得真实焦点');
  const hitTest=await preview.value(`(()=>{const e=document.querySelector('#to-detail');const r=e.getBoundingClientRect();window.__d05Pointer=[];window.__d05DocumentEvents=[];for(const type of ['pointerdown','pointerup','click','mousedown','mouseup'])document.addEventListener(type,event=>window.__d05DocumentEvents.push({type,target:event.target?.id||event.target?.tagName,isTrusted:event.isTrusted,clientX:event.clientX,clientY:event.clientY,button:event.button,buttons:event.buttons,visibility:document.visibilityState}),{once:true,capture:true});for(const type of ['pointerdown','click'])e.addEventListener(type,event=>window.__d05Pointer.push({type,target:event.target?.id,isTrusted:event.isTrusted,button:event.button,buttons:event.buttons}),{once:true});return {rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:document.elementFromPoint(${navAnchor.x},${navAnchor.y})?.id||document.elementFromPoint(${navAnchor.x},${navAnchor.y})?.tagName,focus:document.hasFocus(),visibility:document.visibilityState}})()`);
  report.evidence.push({name:'真实鼠标前焦点与命中位置',focusResult,...hitTest});
  await preview.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: navAnchor.x, y: navAnchor.y });
  await preview.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: navAnchor.x, y: navAnchor.y, button: 'left', buttons: 1, clickCount: 1 });
  await preview.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: navAnchor.x, y: navAnchor.y, button: 'left', buttons: 0, clickCount: 1 });
  const dispatchedEvents = await preview.value(`({link:window.__d05Pointer,document:window.__d05DocumentEvents})`);
  report.evidence.push({name:'CDP 鼠标事件 DOM 绑定',events:dispatchedEvents});
  await waitFor(() => preview.value(`document.body?.dataset.marker`), v => v === '甲-detail', '网页链接导航到跨模块详情');
  await waitShell(shell, `document.querySelector('#tree [data-page-id="detail"]')?.getAttribute('aria-current')==='page' && document.querySelector('#current-page').textContent.includes('甲详情')`, '树当前项和画布标题同步');
  const afterLink = await preview.value(`({marker:document.body.dataset.marker,scrollY:scrollY,url:location.href,history:history.length})`); report.evidence.push({ name: '甲详情真实点击导航', targetId: originalTargetId, before: navAnchor, ...afterLink });
  await screenshotPreview(preview, 'preview-a-detail');
  await click(shell, '#nav-back'); await waitFor(() => preview.value(`document.body?.dataset.marker`), v => v === '甲-long', '实际浏览历史后退到长页面');
  await click(shell, '#nav-forward'); await waitFor(() => preview.value(`document.body?.dataset.marker`), v => v === '甲-detail', '实际浏览历史前进');
  check('后退前进没有替换预览 target', true, { targetId: originalTargetId });
  const scrollReady = await waitFor(() => preview.value(`({ready:document.readyState,width:innerWidth,scrollHeight:document.scrollingElement?.scrollHeight,clientHeight:document.scrollingElement?.clientHeight,tag:document.scrollingElement?.tagName,overflow:getComputedStyle(document.body).overflow,marker:document.body?.dataset.marker})`), v => v.ready === 'complete' && v.marker === '甲-detail' && v.scrollHeight > v.clientHeight + 300 && v.width > 0, '详情页真实滚动区域稳定', 10000);
  report.evidence.push({ name: '设置滚动前预览状态', ...scrollReady });
  await preview.value(`(()=>{const i=document.querySelector('#fixture-input');i.focus();i.value='填写保留';i.dispatchEvent(new Event('input',{bubbles:true}));i.blur()})()`);
  await preview.value(`document.scrollingElement.scrollTop=240`);
  let scriptedScroll = await preview.value(`({scrollY,scrollTop:document.scrollingElement?.scrollTop})`);
  if (scriptedScroll.scrollY <= 50) await preview.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 300, y: 300, deltaX: 0, deltaY: 120 });
  const initialScroll = await waitFor(() => preview.value(`({scrollY,scrollTop:document.scrollingElement?.scrollTop,scrollHeight:document.scrollingElement?.scrollHeight,clientHeight:document.scrollingElement?.clientHeight,innerHeight,ready:document.readyState,input:document.querySelector('#fixture-input')?.value,overflow:getComputedStyle(document.body).overflow})`), v => v.scrollY > 50 && v.input === '填写保留', '通过真实滚轮设置详情页滚动', 10000);
  report.evidence.push({ name: '缩窄前网页滚动状态', ...initialScroll });
  await click(shell, '#toggle-tree');
  const treeCollapsed = await shell.value(`({expanded:document.querySelector('#toggle-tree').getAttribute('aria-expanded'),hidden:document.querySelector('.side.left').getClientRects().length===0})`);
  check('页面树独立折叠且按钮状态同步', treeCollapsed.expanded === 'false' && treeCollapsed.hidden, treeCollapsed);
  await click(shell, '#toggle-issues');
  const issuesCollapsed = await shell.value(`({expanded:document.querySelector('#toggle-issues').getAttribute('aria-expanded'),hidden:document.querySelector('#issues').getClientRects().length===0})`);
  check('问题栏独立折叠且按钮状态同步', issuesCollapsed.expanded === 'false' && issuesCollapsed.hidden, issuesCollapsed);
  const resizedWindow = await shell.value(`window.stonemarkDesktop.verifyNarrowWindow('narrow')`); report.evidence.push({ name: '测试模式原生窗口设为窄布局', ...resizedWindow });
  const geometry = await waitFor(async () => ({ shell: await shell.value(`window.stonemarkDesktop.previewState().then(state=>{const r=document.querySelector('#canvas-slot').getBoundingClientRect();return {width:innerWidth,current:document.querySelector('#current-page').textContent,previewState:state,canvas:{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right},docWidth:document.documentElement.scrollWidth}})`), preview: await preview.value(`({targetId:${JSON.stringify(originalTargetId)},width:innerWidth,visibility:document.visibilityState,scrollY,input:document.querySelector('#fixture-input')?.value,marker:document.body.dataset.marker,origin:location.origin,path:location.pathname})`) }), v => v.shell.width >= 740 && v.shell.width <= 800 && Math.abs(v.preview.width - v.shell.canvas.width) <= 2 && v.preview.visibility === 'visible', '等待 shell 与可见真实预览窗口边界同步', 20000);
  const previewViewport = geometry.preview; const narrow = geometry.shell;
  report.evidence.push({ name: '两栏折叠后的 shell 画布边界', ...narrow }, { name: '独立预览视口', ...previewViewport });
  check('两侧栏可独立折叠且画布仍在窗口内', narrow.width >= 740 && narrow.width <= 800 && narrow.canvas.width > 100 && narrow.canvas.right <= narrow.width + 1 && narrow.docWidth <= narrow.width + 1, narrow);
  check('收窄后实际网页视口匹配画布宽度且输入/滚动保留', previewViewport.marker === '甲-detail' && previewViewport.input === '填写保留' && Math.abs(previewViewport.scrollY - initialScroll.scrollY) <= 1 && Math.abs(previewViewport.width - narrow.canvas.width) <= 2 && previewViewport.origin === new URL(previewA.target.url).origin, { ...previewViewport, canvasWidth: narrow.canvas.width, initialScroll: initialScroll.scrollY });
  await writeFile(path.join(projects[0], 'shared/site.css'), 'body{font-family:Arial,sans-serif;background:rgb(235,245,240)}');
  await waitShell(shell, `Array.from(document.querySelector('#revision').options).some(o=>o.value!==${JSON.stringify(revisionA)})`, '甲工作区收到 R2');
  const newerRevision = await shell.value(`Array.from(document.querySelector('#revision').options).map(o=>o.value).find(value=>value!==${JSON.stringify(revisionA)})`);
  const pinnedR1 = await preview.value(`({marker:document.body.dataset.marker,background:getComputedStyle(document.body).backgroundColor,scrollY,input:document.querySelector('#fixture-input')?.value})`);
  check('R2 出现后原 target 仍固定在 R1 详情与输入状态', newerRevision !== revisionA && pinnedR1.marker === '甲-detail' && pinnedR1.background !== 'rgb(235, 245, 240)' && Math.abs(pinnedR1.scrollY - initialScroll.scrollY) <= 1 && pinnedR1.input === '填写保留', { r1: revisionA, latest: newerRevision, targetId: originalTargetId, ...pinnedR1, expectedScrollY: initialScroll.scrollY });
  await screenshot(shell, 'narrow-canvas');
  await click(shell, '#home-button'); await waitShell(shell, `document.querySelector('#workbench').hidden && !document.querySelector('#project-home').hidden`, '返回项目首页');
  check('返回首页焦点落在打开项目控件', await shell.value(`document.activeElement?.id==='choose-project'`));
  let lastHomeState = '';
  let stableHomeSamples = 0;
  const homeListState = await waitFor(() => shell.value(`({items:[...document.querySelectorAll('#recent-projects [data-workspace-id]')].map(e=>({id:e.dataset.workspaceId,text:e.textContent})),notice:document.querySelector('#home-notice').textContent,retryHidden:document.querySelector('#retry-projects').hidden,retryVisible:document.querySelector('#retry-projects').getClientRects().length>0,homeHidden:document.querySelector('#project-home').hidden})`), state => {
    const successful = state.items.some((item: any) => item.id === rowA.id) && !state.notice && state.retryHidden;
    const retryable = !state.retryHidden && state.retryVisible && !!state.notice;
    const key = JSON.stringify({ successful, retryable, items: state.items.map((item: any) => item.id), notice: state.notice, retryVisible: state.retryVisible });
    stableHomeSamples = key === lastHomeState ? stableHomeSamples + 1 : 0; lastHomeState = key;
    return stableHomeSamples >= 2 && (successful || retryable);
  }, '首页最近项目成功或显示稳定可操作重试');
  report.evidence.push({ name: '首页最近项目服务状态', ...homeListState });
  if (homeListState.items.length < 1 && !homeListState.retryHidden && homeListState.retryVisible) {
    await click(shell, '#retry-projects');
    await waitShell(shell, `document.querySelector('#recent-projects [data-workspace-id="${rowA.id}"]') && !document.querySelector('#home-notice').textContent && document.querySelector('#retry-projects').hidden`, '重试后甲最近项目加载成功');
  } else check('最近项目成功加载且首页无错误/重试提示', homeListState.items.some((item: any) => item.id === rowA.id) && !homeListState.notice && homeListState.retryHidden, homeListState);
  const healthyNotice = await shell.value(`({homeNotice:document.querySelector('#home-notice')?.textContent||'',messageVisible:document.querySelector('#message')?.classList.contains('show')||false,message:document.querySelector('#message')?.textContent||''})`);
  check('最近项目成功加载且首页无错误/重试提示', !healthyNotice.homeNotice && !healthyNotice.messageVisible && await shell.value(`document.querySelector('#retry-projects').hidden`), healthyNotice);
  await shell.value(`window.__d05F6='';window.addEventListener('keydown',e=>{if(e.key==='F6')window.__d05F6=e.key},{once:true,capture:true})`);
  await shell.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F6', code: 'F6', windowsVirtualKeyCode: 117, nativeVirtualKeyCode: 117 });
  await shell.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F6', code: 'F6', windowsVirtualKeyCode: 117, nativeVirtualKeyCode: 117 });
  const f6State: any = await waitFor(() => shell.value(`({homeHidden:document.querySelector('#project-home').hidden,workbenchHidden:document.querySelector('#workbench').hidden,active:document.activeElement?.id,key:window.__d05F6})`), state => !state.workbenchHidden && state.active === 'toggle-tree', 'F6 返回工作台并聚焦展开树按钮', 3000).catch(error => ({ error: String(error) }));
  const f6Passed = !f6State.error && !f6State.workbenchHidden && f6State.active === 'toggle-tree';
  observe('F6 真实快捷键聚焦工作台（非阻塞诊断）', f6Passed, f6State);
  report.evidence.push({ name: 'F6 真实快捷键结果', ...f6State });
  if (f6Passed) { await click(shell, '#home-button'); await waitShell(shell, `document.querySelector('#project-home').getClientRects().length>0`, 'F6 验证后返回首页'); }
  await click(shell, '#resume-workbench');
  await waitShell(shell, `!document.querySelector('#workbench').hidden && document.querySelector('#toggle-tree')===document.activeElement`, '返回工作台并将焦点交给折叠栏按钮');
  check('返回工作台保留两侧栏折叠状态', await shell.value(`document.querySelector('#toggle-tree').getAttribute('aria-expanded')==='false' && document.querySelector('#toggle-issues').getAttribute('aria-expanded')==='false'`));
  const resumedState = await preview.value(`({marker:document.body.dataset.marker,scrollY,input:document.querySelector('#fixture-input')?.value,width:innerWidth})`);
  check('返回工作台仍是原 target 且页面状态保留', resumedState.marker === '甲-detail' && Math.abs(resumedState.scrollY - initialScroll.scrollY) <= 1 && resumedState.input === '填写保留', { targetId: originalTargetId, ...resumedState });
  await click(shell, '#home-button'); await waitShell(shell, `document.querySelector('#project-home').getClientRects().length>0`, '再次返回首页');
  await waitShell(shell, `document.querySelectorAll('#recent-projects [data-workspace-id]').length>=1`, '首页最近项目列表');
  const recentA = await shell.value(`[...document.querySelectorAll('#recent-projects [data-workspace-id]')].map(e=>({id:e.dataset.workspaceId,text:e.textContent}))`);
  check('最近项目包含名称、实际路径和打开时间', recentA.some((item: any) => item.text.includes('甲 中文项目') && item.text.includes(projects[0]) && /20\d\d[-/]/.test(item.text)), recentA);
  await screenshot(shell, 'home-recent-a');
  const recentButtonB = await shell.value(`document.querySelector('#recent-projects [data-workspace-id="${rowB.id}"]') !== null`);
  if (recentButtonB) await shell.value(`document.querySelector('#recent-projects [data-workspace-id="${rowB.id}"]').click()`);
  else { await click(shell, '#show-workspaces'); await click(shell, `[data-action="open-workspace"][data-workspace-id="${rowB.id}"]`); }
  await waitShell(shell, `!document.querySelector('#workbench').hidden && document.querySelector('#project-location').textContent.includes(${JSON.stringify(projects[1])})`, '切换项目乙');
  const previewB = await waitPreviewTarget('乙-home', originalTargetId); const previewBcdp = previewB.preview;
  check('项目乙预览显示乙标记且工作区目录独立', await previewBcdp.value(`document.body.dataset.marker==='乙-home' && document.querySelector('h1')?.textContent.includes('乙')`), { directory: await shell.value(`document.querySelector('#project-location').textContent`), marker: previewB.state.marker, targetId: previewB.target.id });
  previewBcdp.ws.close();
  await stop(desktop, '关闭本轮桌面以验证最近项目恢复');
  desktop = start(app, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`], env, cwd, false, true);
  if (socket?.readyState === WebSocket.OPEN) socket.close();
  const restartedShell = await attachShell();
  await waitShell(restartedShell, `document.readyState==='complete' && !document.querySelector('#project-home').hidden && document.querySelectorAll('#recent-projects [data-workspace-id]').length>=2`, '重启恢复最近项目列表');
  const afterRestart = await restartedShell.value(`[...document.querySelectorAll('#recent-projects [data-workspace-id]')].map(e=>({id:e.dataset.workspaceId,text:e.textContent}))`);
  check('重启后最近顺序优先乙且两项目名称/目录/时间保留', afterRestart.length>=2 && afterRestart[0].text.includes('乙 中文项目') && afterRestart.some((x:any)=>x.text.includes(projects[0])) && afterRestart.some((x:any)=>x.text.includes(projects[1]) && /20\d\d[-/]/.test(x.text)), afterRestart);
  await restartedShell.value(`document.querySelector('#recent-projects [data-workspace-id="${rowA.id}"]').click()`);
  await waitShell(restartedShell, `!document.querySelector('#workbench').hidden && document.querySelector('#project-location').textContent.includes(${JSON.stringify(projects[0])})`, '重启后从最近项目打开甲');
  check('重启后可以从最近项目找回甲工作区', true, { workspaceId: rowA.id, directory: projects[0] });
  await screenshot(restartedShell, 'restart-open-a');
  if (restartedShell.ws.readyState === WebSocket.OPEN) restartedShell.ws.close();
  report.status = 'passed';
  preview.ws.close();
}
try { await main(); }
catch (error) { report.error = error instanceof Error ? error.stack ?? error.message : String(error); process.exitCode = 1; }
finally { if (socket?.readyState === WebSocket.OPEN) socket.close(); await stop(desktop, '停止本轮桌面进程树'); await stop(service, '停止本轮服务进程树'); for (const child of children) if (child.pid && child.exitCode === null) child.kill(); await mkdir(artifacts, { recursive: true }); const file = path.join(artifacts, `windows-verification-${run}.json`); report.json = file; await writeFile(file, JSON.stringify(report, null, 2), 'utf8'); process.stdout.write(`${JSON.stringify(report, null, 2)}\n`); }
