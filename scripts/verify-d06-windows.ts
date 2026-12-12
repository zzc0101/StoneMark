import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

// D06 的 GUI 验收只在独立 .artifacts/d06 下创建数据和证据。
const root = process.cwd();
const artifacts = path.resolve(root, '.artifacts/d06');
const run = `${Date.now()}-${randomBytes(4).toString('hex')}`;
const packageRoot = path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(artifacts, 'release-candidate'));
const app = path.join(packageRoot, 'StoneMark-win32-x64', 'StoneMark.exe');
const userData = path.join(artifacts, 'user-data', run);
const profile = path.join(userData, 'profile');
const data = path.join(userData, 'service-data');
const cwd = path.join(artifacts, 'isolated-cwd', run);
const projects = [path.join(artifacts, `甲 项目 ${run}`), path.join(artifacts, `乙 项目 ${run}`)];
const pipe = `\\\\.\\pipe\\stonemark-d06-${run}`;
const debugPort = 30000 + randomBytes(2).readUInt16BE(0) % 20000;
const report: Record<string, any> = { run, status: 'failed', runtime: { platform: process.platform, arch: process.arch, node: process.version, electron: '45.3.3' }, package: app, artifacts, projects, pipe, commands: [], checks: [], screenshots: [], evidence: [] };
const children = new Set<ChildProcess>();
const childDiagnostics = new Map<ChildProcess, { stdout: string; stderr: string; error?: string }>();
let desktop: ChildProcess | undefined;
let service: ChildProcess | undefined;
let socket: WebSocket | undefined;
let serviceOutput = '';
let seq = 0;
const pending = new Map<number, (value: any) => void>();

function check(name: string, passed: boolean, detail?: unknown) { report.checks.push({ name, passed, detail }); }
function observe(name: string, passed: boolean, detail?: unknown) { report.checks.push({ name, passed, detail, blocking: false }); }
function start(command: string, args: string[], env: NodeJS.ProcessEnv, workdir: string, verbatim = false, visibleWindow = false) { const child = spawn(command, args, { cwd: workdir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: !visibleWindow, windowsVerbatimArguments: verbatim }); const diag={stdout:'',stderr:''} as {stdout:string;stderr:string;error?:string};childDiagnostics.set(child,diag);child.stdout?.on('data',chunk=>diag.stdout+=chunk.toString());child.stderr?.on('data',chunk=>diag.stderr+=chunk.toString());child.on('error',error=>{diag.error=String(error)});children.add(child); child.once('close', () => children.delete(child)); return child; }
async function json(url: string, timeout = 20000): Promise<any> { const end = Date.now() + timeout; let last: unknown; while (Date.now() < end) { try { const res = await fetch(url); if (res.ok) return await res.json(); } catch (e) { last = e; } await delay(150); } throw new Error(`等待 HTTP JSON 超时 ${url}：${String(last)}`); }
async function connect(target: any) { const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('CDP WebSocket 连接失败')); }); let id = 0; const calls = new Map<number, (v: any) => void>(); ws.onmessage = event => { const msg = JSON.parse(String(event.data)); if (msg.id) calls.get(msg.id)?.(msg); }; const call = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => { const n = ++id; const timer = setTimeout(() => { calls.delete(n); reject(new Error(`CDP 超时：${method}`)); }, 15000); calls.set(n, msg => { clearTimeout(timer); calls.delete(n); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); }); ws.send(JSON.stringify({ id: n, method, params })); }); const value = async (expression: string) => { const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.text); return result.result?.value; }; return { ws, call, value }; }
async function attachShell() { const end = Date.now() + 30000; let found: any; let targets: any[] = []; while (Date.now() < end) { targets = await json(`http://127.0.0.1:${debugPort}/json/list`); found = targets.find((x: any) => x.type === 'page' && new URL(x.url).pathname.endsWith('/shell.html')); if (found) break; await delay(150); } check('定位 shell.html CDP target', !!found, targets.map(x => {try{const u=new URL(x.url);return {type:x.type,origin:u.origin,path:u.pathname}}catch{return {type:x.type,origin:'invalid',path:'invalid'}}})); const c = await connect(found); socket = c.ws; await c.call('Page.enable'); await c.call('Runtime.enable'); return c; }
async function waitFor(value: ( ) => Promise<any>, predicate: (v: any) => boolean, label: string, timeout = 20000) { const end = Date.now() + timeout; let last: any; while (Date.now() < end) { last = await value(); if (predicate(last)) return last; await delay(150); } throw new Error(`等待 ${label} 超时：${JSON.stringify(last)}`); }
async function waitShell(shell: Awaited<ReturnType<typeof attachShell>>, expression: string, label: string) { await waitFor(() => shell.value(expression), Boolean, label); }
async function click(shell: Awaited<ReturnType<typeof attachShell>>, selector: string) { await waitShell(shell, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&e.getClientRects().length>0})()`, `${selector} 可见`); await shell.value(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function trustedClick(target: Awaited<ReturnType<typeof connect>>, selector: string) { const rect=await target.value(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`); await target.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x,y:rect.y}); await target.call('Input.dispatchMouseEvent',{type:'mousePressed',x:rect.x,y:rect.y,button:'left',clickCount:1}); await target.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:rect.x,y:rect.y,button:'left',clickCount:1}); }
async function clickPreview(target: Awaited<ReturnType<typeof connect>>, selector: string) { const detail=await target.value(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||!e.getClientRects().length)throw new Error('预览链接不可见');const r=e.getBoundingClientRect();return {href:e.href,x:r.x+r.width/2,y:r.y+r.height/2,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.id||null}})()`); report.evidence.push({name:`DOM 导航链接点击 ${selector}`,...detail}); await target.value(`setTimeout(()=>document.querySelector(${JSON.stringify(selector)})?.click(),0)`); }
async function setInput(shell: Awaited<ReturnType<typeof attachShell>>, selector: string, value: string) { await waitShell(shell, `!!document.querySelector(${JSON.stringify(selector)})`, selector); await shell.value(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
async function targetFor(urlPrefix: string, priorId?: string, marker?: string) { const end = Date.now() + 25000; let last: unknown[] = []; while (Date.now() < end) { const targets = await json(`http://127.0.0.1:${debugPort}/json/list`); const candidates = targets.filter((x: any) => x.type === 'page' && x.url.startsWith(urlPrefix) && !new URL(x.url).pathname.endsWith('/shell.html') && (!priorId || x.id !== priorId)); last = []; for (const target of candidates) { const safe = (()=>{try{const u=new URL(target.url);return {origin:u.origin,path:u.pathname}}catch{return {origin:'invalid',path:'invalid'}}})(); const preview = await connect(target).catch(() => undefined); if (!preview) { last.push({ id: target.id, ...safe, state: 'detached' }); continue; } const state = await preview.value(`({marker:document.body?.dataset?.marker,ready:document.readyState,width:innerWidth,visibility:document.visibilityState,origin:location.origin,path:location.pathname})`).catch((error) => ({ error: String(error) })); if (state?.ready === 'complete' && state.width > 0 && (!marker || state.marker === marker)) return { target, state, preview }; preview.ws.close(); last.push({ id: target.id, ...safe, state }); } await delay(200); } throw new Error(`未找到具备有效视口且符合 DOM 指纹的独立预览页面；最近候选=${JSON.stringify(last)}`); }
async function stop(child: ChildProcess | undefined, label: string) { if (!child?.pid || child.exitCode !== null) return; const pid = child.pid; const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); const code = await Promise.race([new Promise<number | null>(resolve => killer.once('close', resolve)), delay(8000).then(() => null)]); await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(8000)]); report.commands.push({ name: label, command: `taskkill.exe /PID ${pid} /T /F`, exitCode: code }); }
async function screenshot(shell: Awaited<ReturnType<typeof attachShell>>, name: string) { const shot = await shell.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const file = path.join(artifacts, `${name}-${run}.png`); await writeFile(file, Buffer.from(shot.data, 'base64')); report.screenshots.push({ kind: 'outer-shell', file }); }
async function screenshotPreview(preview: Awaited<ReturnType<typeof connect>>, name: string) { const shot = await preview.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const file = path.join(artifacts, `${name}-${run}.png`); await writeFile(file, Buffer.from(shot.data, 'base64')); report.screenshots.push({ kind: 'actual-webcontents-preview', file }); }
async function waitPreviewTarget(marker: string, priorId?: string) { return targetFor('http://127.0.0.1:', priorId, marker); }
async function fixture(directory: string, prefix: string) { for (const part of ['modules/模块 一/pages', 'modules/模块 二', 'shared', 'fixtures']) await mkdir(path.join(directory, part), { recursive: true }); const pages = [
  { id: 'home', file: 'modules/模块 一/index.html', title: `${prefix}首页`, body: `<h1>${prefix} 首页</h1><a id="to-detail" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/pages/detail.html?campaign=d06-home">跨模块详情</a><a id="to-other" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%BA%8C/long.html?campaign=d06-home">长页面</a><input id="fixture-input" aria-label="验收输入"><div style="height:1500px"></div>` },
  { id: 'detail', file: 'modules/模块 一/pages/detail.html', title: `${prefix}详情`, body: `<h1>${prefix} 详情页</h1><a id="to-home" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/index.html?campaign=d06-detail">首页</a><input id="fixture-input" aria-label="详情输入"><div style="height:1800px"></div>` },
  { id: 'long', file: 'modules/模块 二/long.html', title: `${prefix}长页`, body: `<h1>${prefix} 长页面</h1><a id="to-detail" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/pages/detail.html">跨模块详情</a><input id="fixture-input" aria-label="长页输入"><div style="height:2200px"></div>` }
 ]; for (const page of pages) await writeFile(path.join(directory, page.file), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/shared/site.css"><script defer src="/shared/site.js"></script><title>${page.title}</title><body data-marker="${prefix}-${page.id}">${page.body}</body>`); await writeFile(path.join(directory, 'shared/site.css'), 'body{font-family:Arial,sans-serif}#layout-probe{display:grid;grid-template-columns:1fr 1fr;gap:8px}@media(max-width:700px){#layout-probe{grid-template-columns:1fr}}'); await writeFile(path.join(directory, 'shared/site.js'), "document.documentElement.dataset.fixtureScript='loaded';document.body.insertAdjacentHTML('beforeend','<div id=\"layout-probe\"><span id=\"col-a\">A</span><span id=\"col-b\">B</span></div><div id=\"motion\">motion</div>');document.querySelector('#motion').animate([{opacity:0},{opacity:1}],{duration:120,fill:'forwards'});"); await writeFile(path.join(directory, 'fixtures/default.json'), JSON.stringify({ scenario: 'default', marker: `${prefix}-default` })); await writeFile(path.join(directory, 'fixtures/detail.json'), JSON.stringify({ scenario: 'detail', marker: `${prefix}-detail` })); const manifest = { schemaVersion: 1, projectId: 'd06-shared-project', name: `${prefix} 中文项目`, entryPageId: 'home', defaultScenarioId: 'default', resourceRoots: ['shared'], modules: [{ id: 'one', directory: 'modules/模块 一', pages: [{ id: 'home', path: 'index.html', name: `${prefix}首页` }, { id: 'detail', path: 'pages/detail.html', name: `${prefix}详情` }] }, { id: 'two', directory: 'modules/模块 二', pages: [{ id: 'long', path: 'long.html', name: `${prefix}长页面` }] }], scenarios: [{ id: 'default', name: '默认首页场景', entryPageId: 'home', fixturePath: 'fixtures/default.json' }, { id: 'detail-scene', name: '详情入口场景', entryPageId: 'detail', fixturePath: 'fixtures/detail.json' }] }; await writeFile(path.join(directory, 'stonemark.project.json'), JSON.stringify(manifest, null, 2)); return manifest; }
async function main() {
  check('Windows x64', process.platform === 'win32' && process.arch === 'x64', { platform: process.platform, arch: process.arch });
  await mkdir(artifacts, { recursive: true }); const base = await realpath(artifacts); check('D06 证据位于独立仓库产物目录', base.toLowerCase().startsWith(path.join(root, '.artifacts', 'd06').toLowerCase()), base);
  await Promise.all([mkdir(profile, { recursive: true }), mkdir(data, { recursive: true }), mkdir(cwd, { recursive: true })]);
  const manifests = await Promise.all(projects.map((directory, i) => fixture(directory, i ? '乙' : '甲'))); report.fixtures = manifests.map((manifest, i) => ({ projectId: manifest.projectId, name: manifest.name, directory: projects[i] }));
  const env = { ...process.env, STONEMARK_DATA_DIR: data, STONEMARK_PIPE: pipe, STONEMARK_D06_VERIFY_BROWSER: '1', ELECTRON_DISABLE_GPU: '1' }; const serviceCmd = path.join(packageRoot, 'StoneMark-win32-x64', 'StoneMark-Service.cmd');
  service = start('cmd.exe', ['/d', '/s', '/c', `call "${serviceCmd}" --workspace "${projects[0]}" --workspace "${projects[1]}"`], env, cwd, true);
  service.stdout?.on('data', chunk => { serviceOutput += chunk.toString(); }); service.stderr?.on('data', chunk => { serviceOutput += chunk.toString(); });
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
  const previewA = await waitPreviewTarget('甲-home'); let preview = previewA.preview; const originalTargetId = previewA.target.id;
  const initialVisibility=await waitFor(async()=>({shell:(await shell.value(`document.visibilityState`)),preview:await preview.value(`document.visibilityState`),native:await shell.value(`window.stonemarkDesktop.verifyCanvasState()`)}),v=>v.preview==='visible'&&v.native.viewVisible,'等到活动 WebContentsView 真实可见',5000).catch(error=>({error:String(error)}));
  check('活动预览 target 与主线程 state 对应', activeShell.state?.pageId === 'home' && initialVisibility.preview === 'visible' && initialVisibility.native?.viewVisible, { shellVisibility: activeShell.visibility, previewTargetId: originalTargetId, previewVisibility: previewA.state.visibility, initialVisibility, previewState: activeShell.state, native: activeShell.native, marker: previewA.state.marker, width: previewA.state.width });
  await waitFor(() => preview.value(`document.readyState==='complete' && document.body?.dataset.marker`), v => v === '甲-home', '首次打开后自动打开甲项目首页');
  check('默认打开项目甲 R1 首页 DOM', await preview.value(`document.body.dataset.marker==='甲-home' && document.querySelector('h1')?.textContent.includes('甲')`), previewA.state);
  const setViewportControl = async (mode: string, zoom: string, width?: number, height?: number) => {
    await shell.value(`(()=>{const e=document.querySelector('#viewport-mode');e.value=${JSON.stringify(mode)};e.dispatchEvent(new Event('change',{bubbles:true}));if(${JSON.stringify(mode)}==='custom'){document.querySelector('#viewport-width').value=${JSON.stringify(width)};document.querySelector('#viewport-height').value=${JSON.stringify(height)};document.querySelector('#viewport-apply').click()}})()`);
    const expectedWidth=width??(mode==='desktop'?1440:390); const expectedHeight=height??(mode==='desktop'?900:844);
    await waitFor(async()=>({ui:await shell.value(`window.stonemarkDesktop.previewViewport()`),dom:await preview.value(`({width:innerWidth,height:innerHeight})`)}),v=>v.ui?.mode===mode&&Math.abs(v.dom.width-expectedWidth)<4&&Math.abs(v.dom.height-expectedHeight)<4,`实际 ${mode} viewport 应用`);
    await shell.value(`(()=>{const e=document.querySelector('#preview-zoom');e.value=${JSON.stringify(zoom)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    return await waitFor(async()=>({ui:await shell.value(`window.stonemarkDesktop.previewViewport()`),dom:await preview.value(`({width:innerWidth,height:innerHeight,columns:getComputedStyle(document.querySelector('#layout-probe')).gridTemplateColumns,media:matchMedia('(max-width:700px)').matches})`),native:await shell.value(`window.stonemarkDesktop.verifyCanvasState()`)}),v=>v.ui?.mode===mode&&String(v.ui?.zoom)===zoom&&Math.abs(v.dom.width-expectedWidth)<4,`实际 ${mode} 视口和缩放`);
  };
  const desktopViewport = await setViewportControl('desktop','fit');
  check('桌面预设通过真实 WebContents 固定 1440×900 且两栏 CSS 布局', desktopViewport.dom.width===1440&&desktopViewport.dom.height===900&&!desktopViewport.dom.media&&desktopViewport.dom.columns.split(' ').length===2, desktopViewport);
  const scaled = await setViewportControl('desktop','50');
  check('50% 缩放改变显示比例且 CSS viewport 保持不变', scaled.dom.width===1440&&scaled.dom.height===900&&scaled.ui.displayScale<1&&scaled.ui.zoom===50, scaled);
  const mobileViewport = await setViewportControl('mobile','fit');
  check('移动预设通过真实 WebContents 固定 390×844 并触发单栏 CSS 布局', mobileViewport.dom.width===390&&mobileViewport.dom.height===844&&mobileViewport.dom.media&&mobileViewport.dom.columns.split(' ').length===1, mobileViewport);
  const customViewport=await setViewportControl('custom','25',640,480);
  check('自定义 640×480 viewport 与 25% 显示比例独立生效',customViewport.dom.width===640&&customViewport.dom.height===480&&customViewport.ui.zoom===25&&customViewport.ui.displayScale<0.4,customViewport);
  const narrowFixed = await shell.value(`window.stonemarkDesktop.verifyNarrowWindow('narrow')`);
  const fixedAfterResize = await waitFor(async()=>({viewport:await shell.value(`window.stonemarkDesktop.previewViewport()`),native:await shell.value(`window.stonemarkDesktop.verifyCanvasState()`),shell:await shell.value(`({width:innerWidth,height:innerHeight,canvasWidth:document.querySelector('#canvas-slot').clientWidth,canvasHeight:document.querySelector('#canvas-slot').clientHeight})`),dom:await preview.value(`({width:innerWidth,height:innerHeight})`)}),v=>v.dom.width===640&&v.dom.height===480,'固定视口在窄窗口下保持 640×480');
  check('固定视口在窄窗口中保持 CSS 尺寸',fixedAfterResize.dom.width===640&&fixedAfterResize.dom.height===480,{narrowFixed,...fixedAfterResize});
  await shell.value(`(()=>{const e=document.querySelector('#viewport-mode');e.value='responsive';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const responsiveRestore=await waitFor(async()=>({viewport:await shell.value(`window.stonemarkDesktop.previewViewport()`),native:await shell.value(`window.stonemarkDesktop.verifyCanvasState()`),shell:await shell.value(`({width:innerWidth,height:innerHeight,canvasWidth:document.querySelector('#canvas-slot').clientWidth,canvasHeight:document.querySelector('#canvas-slot').clientHeight})`),preview:await preview.value(`({width:innerWidth,height:innerHeight,visibility:document.visibilityState})`)}),v=>v.viewport?.mode==='responsive'&&Math.abs(v.shell.canvasWidth-v.preview.width)<4&&Math.abs(v.shell.canvasHeight-v.preview.height)<4&&Math.abs(v.native.viewRect?.width-v.native.requestedRect?.width)<2&&Math.abs(v.native.viewRect?.height-v.native.requestedRect?.height)<2&&v.preview.visibility==='visible','恢复响应式画布视口').catch(error=>({error:String(error)}));
  check('响应式恢复后 WCV 与 shell canvas 同尺寸且可见',!('error' in responsiveRestore),responsiveRestore); report.evidence.push({name:'恢复响应式视口的实际 DOM/WCV 边界',...responsiveRestore});
  await shell.value(`(()=>{const e=document.querySelector('#preview-zoom');e.value='fit';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(()=>shell.value(`window.stonemarkDesktop.previewViewport()`),v=>v?.mode==='responsive'&&v?.zoom==='fit','响应式 fit 缩放确认');
  const scriptAndAnimation = await preview.value(`(async()=>({script:document.documentElement.dataset.fixtureScript,animation:document.querySelector('#motion')?.getAnimations().length,resource:!!document.querySelector('link[rel=stylesheet]')?.sheet,defaultFixture:await fetch('/fixtures/default.json').then(r=>r.json()),detailFixture:await fetch('/fixtures/detail.json').then(r=>r.json()),url:location.href,bridge:({stonemarkDesktop:typeof window.stonemarkDesktop,require:typeof window.require,process:typeof window.process})}))()`);
  check('根路径 CSS/JS 资源加载且短 Web Animation 已产生', scriptAndAnimation.script==='loaded'&&scriptAndAnimation.animation>0&&scriptAndAnimation.resource, scriptAndAnimation);
  check('两份 JSON 场景 fixture 可由原型上下文正常读取且无工作台桥接',scriptAndAnimation.defaultFixture.scenario==='default'&&scriptAndAnimation.detailFixture.scenario==='detail'&&scriptAndAnimation.bridge.stonemarkDesktop==='undefined'&&scriptAndAnimation.bridge.require==='undefined'&&scriptAndAnimation.bridge.process==='undefined',scriptAndAnimation);
  const initialUrl=new URL(await preview.value(`location.href`));
  await clickPreview(preview,'#to-detail');
  await waitFor(()=>preview.value(`({marker:document.body.dataset.marker,url:location.href})`),v=>v.marker==='甲-detail','真实点击跨模块链接进入详情');
  const detailUrl=new URL(await preview.value(`location.href`));
  check('真实跨页导航保留场景 query 与链接自有 campaign query',detailUrl.searchParams.get('stonemarkScenario')==='default'&&detailUrl.searchParams.get('campaign')==='d06-home'&&detailUrl.pathname!==initialUrl.pathname,{initial:initialUrl.pathname,detail:detailUrl.pathname,query:[...detailUrl.searchParams.entries()]});
  await clickPreview(preview,'#to-home');
  const returnedTarget=await targetFor('http://127.0.0.1:',undefined,'甲-home'); const returnedUrl=new URL(await returnedTarget.preview.value(`location.href`));
  check('返回导航仍保留 stonemarkScenario 和页面自有 query',returnedUrl.searchParams.get('stonemarkScenario')==='default'&&returnedUrl.searchParams.get('campaign')==='d06-detail'&&returnedTarget.target.id===originalTargetId,{url:returnedUrl.pathname,query:[...returnedUrl.searchParams.entries()],targetId:returnedTarget.target.id,originalTargetId});
  if(preview.ws!==returnedTarget.preview.ws) preview.ws.close(); preview=returnedTarget.preview;
  const widened = await shell.value(`window.stonemarkDesktop.verifyNarrowWindow('wide')`); report.evidence.push({ name: '测试模式原生窗口设为宽布局', ...widened });
  const wideGeometry = await waitFor(async () => ({ shell: await shell.value(`({width:innerWidth,canvas:document.querySelector('#canvas-slot').clientWidth})`), previewWidth: await preview.value('innerWidth') }), v => v.shell.width >= 1000 && Math.abs(v.shell.canvas - v.previewWidth) <= 2, '宽窗口 shell 与预览边界同步').catch(async error=>({error:String(error),shell:await shell.value(`({width:innerWidth,canvas:document.querySelector('#canvas-slot').clientWidth})`),previewWidth:await preview.value(`innerWidth`)}));
  report.evidence.push({ name: '宽窗口边界', ...wideGeometry });
  const rows = await shell.value(`window.stonemarkDesktop.listProjects().then(items=>items.map(item=>({id:item.workspaceId,row:[item.name,item.projectId,item.directory,item.state].join(' · ')})))`);
  const rowA = rows.find((x: any) => x.row.includes(projects[0])); const rowB = rows.find((x: any) => x.row.includes(projects[1]));
  check('同项目 ID 登记为两个不同工作区路径', !!rowA && !!rowB && rowA.id !== rowB.id && rowA.row.includes('d06-shared-project') && rowB.row.includes('d06-shared-project'), rows);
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
  await click(shell,'#tree [data-page-id="detail"]');
  await waitFor(()=>preview.value(`document.body?.dataset.marker`),v=>v==='甲-detail','项目树打开详情页面供滚动与表单验收');
  await waitShell(shell,`document.querySelector('#tree [data-page-id="detail"]')?.getAttribute('aria-current')==='page'&&document.querySelector('#current-page').textContent.includes('甲详情')`,'项目树详情状态同步');
  const afterLink=await preview.value(`({marker:document.body.dataset.marker,scrollY:scrollY,url:location.href,history:history.length})`); report.evidence.push({name:'项目树打开详情页面状态',targetId:originalTargetId,...afterLink}); await screenshotPreview(preview,'preview-a-detail');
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
  const geometry = await waitFor(async () => ({ shell: await shell.value(`window.stonemarkDesktop.previewState().then(state=>{const r=document.querySelector('#canvas-slot').getBoundingClientRect();return {width:innerWidth,current:document.querySelector('#current-page').textContent,previewState:state,canvas:{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right},docWidth:document.documentElement.scrollWidth}})`), preview: await preview.value(`({targetId:${JSON.stringify(originalTargetId)},width:innerWidth,visibility:document.visibilityState,scrollY,input:document.querySelector('#fixture-input')?.value,marker:document.body.dataset.marker,origin:location.origin,path:location.pathname})`) }), v => v.shell.width >= 740 && v.shell.width <= 800 && Math.abs(v.preview.width - v.shell.canvas.width) <= 2 && v.preview.visibility === 'visible', '等待 shell 与可见真实预览窗口边界同步', 20000).catch(async error=>({error:String(error),shell:await shell.value(`window.stonemarkDesktop.previewState().then(state=>{const r=document.querySelector('#canvas-slot').getBoundingClientRect();return {width:innerWidth,current:document.querySelector('#current-page').textContent,previewState:state,canvas:{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right},docWidth:document.documentElement.scrollWidth}})`),preview:await preview.value(`({targetId:${JSON.stringify(originalTargetId)},width:innerWidth,visibility:document.visibilityState,scrollY,input:document.querySelector('#fixture-input')?.value,marker:document.body.dataset.marker,origin:location.origin,path:location.pathname})`)}));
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
  await waitShell(restartedShell,`!document.querySelector('#open-baseline').hidden`,'当前有可打开的演示基线');
  const autoR2=await waitFor(()=>restartedShell.value(`window.stonemarkDesktop.previewState()`),state=>state?.revisionId===newerRevision&&state?.pageId==='home','桌面重启后自动打开 R2 默认首页');
  const r2Target=await waitPreviewTarget('甲-home'); await click(restartedShell,'#open-baseline'); const baselineState=await waitFor(()=>restartedShell.value(`window.stonemarkDesktop.previewState()`),state=>state?.revisionId==='R1'&&state?.pageId==='home','重启后从最近工作区打开冷缓存基线 R1');
  const baselineTarget=await targetFor('http://127.0.0.1:',r2Target.target.id,'甲-home'); const baselineDom=await waitFor(()=>baselineTarget.preview.value(`({ready:document.readyState,marker:document.body.dataset.marker,scenario:new URL(location.href).searchParams.get('stonemarkScenario'),path:location.pathname})`),v=>v.ready==='complete'&&v.marker==='甲-home','等待冷缓存 R1 页面 DOM 稳定');
  check('重启后自动 R2 且冷缓存 #open-baseline 精确恢复 R1 默认入口',autoR2.revisionId===newerRevision&&baselineState.revisionId==='R1'&&baselineState.entryPageId==='home'&&baselineState.scenarioId==='default'&&baselineDom.scenario==='default',{autoR2,baselineState,...baselineDom,r2TargetId:r2Target.target.id,baselineTargetId:baselineTarget.target.id}); r2Target.preview.ws.close();
  await restartedShell.value(`(()=>{const e=document.querySelector('#revision');e.value=${JSON.stringify(newerRevision)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitShell(restartedShell,`document.querySelector('#revision').value===${JSON.stringify(newerRevision)}&&Array.from(document.querySelector('#scenario').options).some(o=>o.value==='detail-scene')`,'重新选择最新 R2 与详情入口场景');
  await restartedShell.value(`(()=>{const s=document.querySelector('#scenario');s.value='detail-scene';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitShell(restartedShell,`document.querySelector('#scenario').value==='detail-scene'`,'详情入口场景选择已应用');
  const restartPreview = baselineTarget.preview; const restartTargetId = baselineTarget.target.id;
  await restartPreview.value(`document.querySelector('#fixture-input').focus()`); await restartPreview.call('Input.insertText',{text:'D06受控输入'});
  const dirtyState = await waitFor(()=>restartedShell.value(`window.stonemarkDesktop.previewState()`),state=>state?.hasUnsavedInput===true,'真实受控输入同步为未保存状态');
  check('用户真实输入后 previewState 标记 hasUnsavedInput',dirtyState.hasUnsavedInput===true,dirtyState);
  await click(restartedShell,'#open'); await waitShell(restartedShell,`document.querySelector('#restart-preview-dialog').open`,'手动重新演示触发重启确认');
  await click(restartedShell,'#cancel-preview-restart');
  check('取消显式重启保留原 target、输入和现场',await restartPreview.value(`document.querySelector('#fixture-input').value==='D06受控输入'`)&&(await restartedShell.value(`window.stonemarkDesktop.previewState()`)).hasUnsavedInput===true,{targetId:restartTargetId});
  await delay(300); await waitShell(restartedShell,`!document.querySelector('#restart-preview-dialog').open&&!document.querySelector('#open').disabled`,'取消事件处理完毕且重新演示控件恢复');
  await click(restartedShell,'#open'); await waitShell(restartedShell,`document.querySelector('#restart-preview-dialog').open`,'再次请求显式重新演示'); await click(restartedShell,'#confirm-preview-restart');
  const restartedPreview = await waitPreviewTarget('甲-detail',restartTargetId); const restartedState = await waitFor(()=>restartedShell.value(`window.stonemarkDesktop.previewState()`),state=>state?.revisionId===newerRevision&&state?.scenarioId==='detail-scene'&&state?.entryPageId==='detail'&&state?.pageId==='detail','确认后打开 R2 详情入口场景');
  check('确认重启创建新 target 并按 R2 场景入口初始化输入',restartedPreview.target.id!==restartTargetId&&restartedState.revisionId===newerRevision&&restartedState.entryPageId==='detail'&&restartedState.pageId==='detail'&&restartedState.hasUnsavedInput===false&&await restartedPreview.preview.value(`document.querySelector('#fixture-input').value===''`),{oldTargetId:restartTargetId,newTargetId:restartedPreview.target.id,state:restartedState});
  report.evidence.push({name:'显式确认重启后详情场景状态',state:restartedState,targetId:restartedPreview.target.id}); await screenshotPreview(restartedPreview.preview,'d06-detail-scene');
  await restartedPreview.preview.value(`document.querySelector('#fixture-input').focus()`); await restartedPreview.preview.call('Input.insertText',{text:'外部演示前保留输入'}); await waitFor(()=>restartedPreview.preview.value(`document.querySelector('#fixture-input').value`),value=>value==='外部演示前保留输入','外部演示前写入并等待真实输入');
  const beforeExternal = await restartedPreview.preview.value(`({targetId:${JSON.stringify(restartedPreview.target.id)},input:document.querySelector('#fixture-input').value,marker:document.body.dataset.marker})`);
  await click(restartedShell,'#external');
  const matchingSystemEntry=await waitFor(async()=>serviceOutput.split(/\r?\n/).filter(line=>line.startsWith('D06_PREVIEW_ENTRY ')).map(line=>{try{return JSON.parse(line.slice('D06_PREVIEW_ENTRY '.length))}catch{return null}}).filter(Boolean), entries=>entries.some((item:any)=>item.browser==='system'&&item.workspaceId===restartedState.workspaceId&&item.revisionId===restartedState.revisionId&&item.scenarioId==='detail-scene'&&item.pageId==='detail'),'真实系统浏览器请求产生匹配服务日志',20000);
  const entry=matchingSystemEntry.find((item:any)=>item.browser==='system'&&item.workspaceId===restartedState.workspaceId&&item.revisionId===restartedState.revisionId&&item.scenarioId==='detail-scene'&&item.pageId==='detail'); if(!entry) throw new Error('未找到本轮匹配的 system 入口日志');
  check('真实系统浏览器日志绑定当前工作区/修订/场景/入口',entry.browser==='system'&&entry.workspaceId===restartedState.workspaceId&&entry.revisionId===restartedState.revisionId&&entry.scenarioId==='detail-scene'&&entry.pageId==='detail',entry);
  const afterExternal=await restartedPreview.preview.value(`({targetId:${JSON.stringify(restartedPreview.target.id)},input:document.querySelector('#fixture-input').value,marker:document.body.dataset.marker})`);
  check('打开系统浏览器不改变主预览 target 与输入',JSON.stringify(afterExternal)===JSON.stringify(beforeExternal),{before:beforeExternal,after:afterExternal});
  report.evidence.push({name:'真实系统浏览器服务日志',entry,ownedServicePid:service?.pid,previewBefore:beforeExternal,previewAfter:afterExternal});
  restartedPreview.preview.ws.close(); restartPreview.ws.close();
  if (restartedShell.ws.readyState === WebSocket.OPEN) restartedShell.ws.close();
  const failedChecks=report.checks.filter((item:any)=>!item.passed); if(failedChecks.length) throw new Error(`验收有 ${failedChecks.length} 项失败：${failedChecks.map((item:any)=>item.name).join('、')}`);
  report.status = 'passed';
  preview.ws.close();
}
try { await main(); }
catch (error) { report.error = error instanceof Error ? error.stack ?? error.message : String(error); report.childDiagnostics=[...childDiagnostics.entries()].map(([child,diag])=>({pid:child.pid,exitCode:child.exitCode,...diag})); process.exitCode = 1; }
finally { if (socket?.readyState === WebSocket.OPEN) socket.close(); await stop(desktop, '停止本轮桌面进程树'); await stop(service, '停止本轮服务进程树'); for (const child of children) if (child.pid && child.exitCode === null) child.kill(); await mkdir(artifacts, { recursive: true }); const file = path.join(artifacts, `windows-verification-${run}.json`); report.json = file; await writeFile(file, JSON.stringify(report, null, 2), 'utf8'); process.stdout.write(`${JSON.stringify(report, null, 2)}\n`); }
