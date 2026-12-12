import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { readManagementKey } from '../src/workspace-service/management-key.js';
import { createHash } from 'node:crypto';

const root = process.cwd();
const artifacts = path.resolve(process.env.STONEMARK_VERIFY_ROOT ?? path.join(root, '.artifacts/d04'));
if (![path.resolve(root, '.artifacts/d04'), path.resolve(root, '.artifacts/d05/d04'), path.resolve(root, '.artifacts/d06/d04')].includes(artifacts)) throw new Error(`D04 证据目录仅允许独立 D04/D05/D06 子目录：${artifacts}`);
const packageRoot = path.join(path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(root, '.artifacts/d04/package')), 'StoneMark-win32-x64');
const app = path.join(packageRoot, 'StoneMark.exe');
const run = `${Date.now()}-${randomBytes(5).toString('hex')}`;
const project = path.join(artifacts, `中文 空格工作区 ${run}`);
const data = path.join(artifacts, 'service-data', run);
const cwd = path.join(artifacts, 'service-cwd', run);
const profile = path.join(artifacts, 'profile', run);
const pipe = `\\\\.\\pipe\\stonemark-d04-${run}`;
const debugPort = 20000 + randomBytes(2).readUInt16BE(0) % 30000;
const serviceCmd = path.join(packageRoot, 'StoneMark-Service.cmd');
const report: Record<string, unknown> = { run, status: 'failed', runtime: { platform: process.platform, arch: process.arch, node: process.version, electron: '45.3.3' }, artifacts, fixture: project, pipe, package: app, commands: [], checks: [], screenshots: [], evidence: [] };
const children = new Set<ChildProcess>();
let service: ChildProcess | undefined;
let desktop: ChildProcess | undefined;
let socket: WebSocket | undefined;
let sequence = 0;
const pending = new Map<number, (v: any) => void>();

function check(name: string, passed: boolean, detail?: unknown) { (report.checks as any[]).push({ name, passed, detail }); if (!passed) throw new Error(`${name} 失败：${JSON.stringify(detail)}`); }
function start(command: string, args: string[], cwdArg: string, env: NodeJS.ProcessEnv, verbatim = false, windowsHide = true) {
  const p = spawn(command, args, { cwd: cwdArg, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide, windowsVerbatimArguments: verbatim });
  children.add(p); p.once('close', () => children.delete(p)); return p;
}
async function fetchJson(url: string, timeout = 15000): Promise<any> { const until = Date.now() + timeout; let last: unknown; while (Date.now() < until) { try { const res = await fetch(url); if (res.ok) return await res.json(); } catch (e) { last = e; } await delay(150); } throw new Error(`CDP 请求超时 ${url}: ${String(last)}`); }
async function attachShell() {
  const until = Date.now() + 30000; let targets: any[] = []; let target: any;
  while (Date.now() < until) { targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`); target = targets.find(x => x.type === 'page' && new URL(x.url).pathname.endsWith('/shell.html')); if (target) break; await delay(150); }
  check('CDP 定位 shell.html target', !!target, targets.map(x => ({ type: x.type, url: x.url })));
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { socket!.onopen = () => resolve(); socket!.onerror = () => reject(new Error('CDP 连接失败')); });
  socket.onmessage = event => { const msg = JSON.parse(String(event.data)); if (msg.id) pending.get(msg.id)?.(msg); };
  await cdp('Page.enable'); await cdp('Runtime.enable');
}
function cdp(method: string, params: Record<string, unknown> = {}) { return new Promise<any>((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 超时 ${method}`)); }, 15000); pending.set(id, v => { clearTimeout(timer); pending.delete(id); v.error ? reject(new Error(v.error.message)) : resolve(v.result); }); socket!.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expr: string) { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value; }
async function waitFor(expr: string, label: string, timeout = 30000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await evaluate(expr)) return; await delay(150); } throw new Error(`等待超时 ${label}，状态 ${JSON.stringify(await evaluate("({status:document.querySelector('#status')?.textContent,message:document.querySelector('#message')?.textContent})"))}`); }
async function click(selector: string) { await waitFor(`!!document.querySelector(${JSON.stringify(selector)})&&!document.querySelector(${JSON.stringify(selector)}).disabled`, selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function setSelect(selector: string, value: string) { await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
async function targetFor(url: string) { const end = Date.now() + 20000; while (Date.now() < end) { const items = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`); const found = items.find((x: any) => x.type === 'page' && x.url.startsWith(url)); if (found) return found; await delay(150); } throw new Error(`未找到独立预览 target: ${url}`); }
async function openTarget(target: any) { const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise<void>((resolve,reject)=>{ws.onopen=()=>resolve();ws.onerror=()=>reject(new Error('预览 CDP 连接失败'));}); let id=0; const call=(method:string,params:Record<string,unknown>={})=>new Promise<any>((resolve,reject)=>{const n=++id;const timer=setTimeout(()=>reject(new Error(`预览 CDP 超时 ${method}`)),12000);const handler=(event:MessageEvent)=>{const m=JSON.parse(String(event.data));if(m.id===n){clearTimeout(timer);ws.removeEventListener('message',handler);m.error?reject(new Error(m.error.message)):resolve(m.result);}};ws.addEventListener('message',handler);ws.send(JSON.stringify({id:n,method,params}));}); const value=async(expr:string)=>{const r=await call('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result?.value;}; return {ws,call,value}; }
async function waitTarget(url: string, afterId?: string, expectedMarker?: string, expectedScenario?: string) { const end=Date.now()+20000; while(Date.now()<end){const items=await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);const candidates=items.filter((x:any)=>x.type==='page'&&x.url.startsWith(url)&&!new URL(x.url).pathname.endsWith('/shell.html')&&(!afterId||x.id!==afterId)&&(!expectedScenario||new URL(x.url).searchParams.get('stonemarkScenario')===expectedScenario));for(const found of candidates){if(expectedMarker){try{const cdp=await openTarget(found);const marker=await cdp.value('document.body.dataset.marker');cdp.ws.close();if(marker!==expectedMarker)continue;}catch{continue;}}return found;}await delay(150);} throw new Error('实际 WebContentsView 页面未出现或未加载目标 DOM'); }
async function waitValue(value:()=>Promise<any>,predicate:(v:any)=>boolean,label:string,timeout=15000){const end=Date.now()+timeout;let last:any;while(Date.now()<end){last=await value();if(predicate(last))return last;await delay(150);}throw new Error(`等待 ${label} 超时：${JSON.stringify(last)}`);}
async function stop(child: ChildProcess | undefined, name: string) { if (!child?.pid || child.exitCode !== null) return; const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); const code = await Promise.race([new Promise<number | null>(resolve => killer.once('close', resolve)), delay(8000).then(() => null)]); await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(8000)]); (report.commands as any[]).push({ name, command: `taskkill.exe /PID ${child.pid} /T /F`, exitCode: code }); }
async function makeFixture() {
  await mkdir(path.join(project, 'modules', '模块 一', 'pages'), { recursive: true }); await mkdir(path.join(project, 'shared'), { recursive: true }); await mkdir(path.join(project, 'fixtures'), { recursive: true });
  const manifest = { schemaVersion: 1, projectId: `d04-${run}`, name: 'D04 中文空格验收', entryPageId: 'demo.home', resourceRoots: ['shared', 'fixtures'], modules: [{ id: 'demo', directory: 'modules/模块 一', pages: [{ id: 'demo.home', path: 'index.html', name: '首页' }, { id: 'demo.second', path: 'pages/second.html', name: '第二页' }] }], scenarios: [{ id: 'case-one', name: '验收场景', entryPageId: 'demo.home', fixturePath: 'fixtures/data.json' }] };
  await writeFile(path.join(project, 'stonemark.project.json'), JSON.stringify(manifest, null, 2));
  await writeFile(path.join(project, 'fixtures', 'data.json'), JSON.stringify({ marker: 'JSON_R1' }));
  await writeFile(path.join(project, 'shared', 'site.css'), 'body{background:rgb(210, 230, 240)}');
  await writeFile(path.join(project, 'shared', 'site.js'), "fetch('/fixtures/data.json').then(r=>r.json()).then(x=>{document.body.dataset.js=x.marker;document.body.dataset.script='JS_R1';document.querySelector('#data').textContent=x.marker})");
  await writeFile(path.join(project, 'modules', '模块 一', 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="/shared/site.css"></head><body data-marker="HTML_R1"><h1>首页 R1</h1><a id="next" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/pages/second.html">第二页</a><div id="data"></div><script src="/shared/site.js"></script></body></html>');
  await writeFile(path.join(project, 'modules', '模块 一', 'pages', 'second.html'), '<!doctype html><html><head><link rel="stylesheet" href="/shared/site.css"></head><body><h1>跨页 R1</h1><a href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/index.html">返回</a><div id="data"></div><script src="/shared/site.js"></script></body></html>');
  return manifest;
}
function startService(env: NodeJS.ProcessEnv, args: string[]) { const suffix=args.length?` ${args.map(x=>`"${x}"`).join(' ')}`:''; const command=`call "${serviceCmd}"${suffix}`;const child=start('cmd.exe',['/d','/s','/c',command],cwd,env,true);service=child;let output='';child.stdout?.on('data',x=>output+=x.toString());child.stderr?.on('data',x=>output+=x.toString());return ()=>output; }
async function main() {
  check('Windows x64 环境', process.platform === 'win32' && process.arch === 'x64', { platform: process.platform, arch: process.arch });
  const artifactBase=path.join(root,'.artifacts');const baseInfo=await (await import('node:fs/promises')).lstat(artifactBase);check('.artifacts 是仓库内真实目录',baseInfo.isDirectory()&&!baseInfo.isSymbolicLink(),artifactBase);
  await mkdir(artifacts, { recursive: true });const artifactInfo=await (await import('node:fs/promises')).lstat(artifacts);const absRoot=await realpath(artifacts);const relativeRoot=path.relative(root,absRoot);check('D04 产物根为仓库内真实目录',artifactInfo.isDirectory()&&!artifactInfo.isSymbolicLink()&&!path.isAbsolute(relativeRoot)&&!relativeRoot.startsWith(`..${path.sep}`),absRoot);
  await mkdir(data, { recursive: true }); await mkdir(cwd, { recursive: true }); await mkdir(profile, { recursive: true });
  const manifest = await makeFixture();
  const env = { ...process.env, STONEMARK_DATA_DIR: data, STONEMARK_PIPE: pipe, ELECTRON_DISABLE_GPU: '1' };
  process.env.STONEMARK_DATA_DIR=data;
  const serviceLog = startService(env,['--workspace',project]);
  const end = Date.now() + 25000; let workspaceId = '';
  while (Date.now() < end) { try { const registry = JSON.parse(await readFile(path.join(data, 'workspaces.json'), 'utf8')); const entry = registry.entries?.find((x: any) => x.directory === project); if (entry) { workspaceId = entry.workspaceId; break; } } catch {} await delay(150); }
  check('打包服务按 --workspace 登记隔离目录', !!workspaceId, serviceLog().slice(-1000));
  let history: any;
  const readyEnd = Date.now() + 45000;
  while (Date.now() < readyEnd) { history = await requestWorkspaceTransport(pipe, { method: 'revision_list', workspaceId }).catch(() => undefined) as any; if (history?.status?.state === 'ready' && history.revisions?.length) break; await delay(200); }
  check('首次扫描 ready 且 R1 已发布', history?.status?.state === 'ready' && history?.revisions?.length > 0, history);
  const r1 = history.revisions[0].revisionId; (report as any).workspaceId = workspaceId; (report as any).r1 = r1;
  const controlKey=await readManagementKey(pipe);
  await requestWorkspaceTransport(pipe, { method: 'revision_set_baseline', workspaceId, revisionId: r1, entryPageId: manifest.entryPageId, scenarioId: 'case-one', controlKey });
  const baseline=await requestWorkspaceTransport(pipe,{method:'revision_list',workspaceId}) as any;
  check('R1 演示基线登记',baseline.baseline?.revisionId===r1,baseline.baseline);
  const debugArgs = [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`];
  desktop = start(app, debugArgs, cwd, { ...env, STONEMARK_WORKSPACE_ID: workspaceId }, false, false);
  let desktopLog = ''; desktop.stdout?.on('data', x => desktopLog += x.toString()); desktop.stderr?.on('data', x => desktopLog += x.toString());
  await attachShell();
  await waitFor("window.stonemarkDesktop&&document.querySelector('#status').textContent.includes('工作区')", 'shell 已连接工作区');
  await waitFor(`Array.from(document.querySelector('#revision').options).some(o=>o.value===${JSON.stringify(r1)})`, '修订下拉出现基线修订');
  const automaticTarget = await waitTarget('http://127.0.0.1:', undefined, 'HTML_R1');
  await setSelect('#revision', r1); await waitFor("Array.from(document.querySelector('#scenario').options).some(o=>o.value==='case-one')", '场景选项加载'); await setSelect('#scenario', 'case-one'); await click('#open');
  const pageTarget = await waitTarget('http://127.0.0.1:', automaticTarget.id, 'HTML_R1', 'case-one'); const preview = await openTarget(pageTarget);
  check('手动应用具名场景后出现独立的新预览 target', pageTarget.id !== automaticTarget.id && new URL(pageTarget.url).searchParams.get('stonemarkScenario') === 'case-one', { oldTarget: automaticTarget.id, newTarget: pageTarget.id, url: pageTarget.url });
  await waitValue(()=>preview.value("document.readyState==='complete'&&document.body?.dataset.js"),v=>v==='JSON_R1','R1 JS/JSON 标记');
  const r1State = await preview.value("({html:document.body.dataset.marker,js:document.body.dataset.js,script:document.body.dataset.script,text:document.querySelector('#data')?.textContent,background:getComputedStyle(document.body).backgroundColor,url:location.href})");
  check('R1 冻结页面实际 DOM/CSS/JS/JSON 与跨页链接', r1State.html==='HTML_R1'&&r1State.js==='JSON_R1'&&r1State.script==='JS_R1'&&r1State.background==='rgb(210, 230, 240)'&&r1State.url.includes('case-one'), r1State);
  const r1png=await preview.call('Page.captureScreenshot',{format:'png'}); await writeFile(path.join(artifacts, `r1-${run}.png`), Buffer.from(r1png.data,'base64')); (report.screenshots as any[]).push(path.join(artifacts,`r1-${run}.png`));
  (report.evidence as any[]).push({ stage: 'R1 实际 WebContentsView DOM', ...r1State });
  await preview.value("document.querySelector('#next').click()"); await delay(500);
  check('R1 内嵌导航跨越中文空格路径', (await preview.value("({title:document.querySelector('h1')?.textContent,js:document.body.dataset.js,background:getComputedStyle(document.body).backgroundColor})")).title==='跨页 R1');
  // 在短时间内连续更新 HTML、CSS、JS 和场景数据，触发真实目录观察及稳定快照。
  await writeFile(path.join(project, 'modules', '模块 一', 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="/shared/site.css"></head><body data-marker="HTML_R2"><h1>首页 R2</h1><a id="next" href="/modules/%E6%A8%A1%E5%9D%97%20%E4%B8%80/pages/second.html">第二页</a><div id="data"></div><script src="/shared/site.js"></script></body></html>');
  await writeFile(path.join(project, 'shared', 'site.css'), 'body{background:rgb(240, 220, 210)}');
  await writeFile(path.join(project, 'shared', 'site.js'), "fetch('/fixtures/data.json').then(r=>r.json()).then(x=>{document.body.dataset.js=x.marker;document.body.dataset.script='JS_R2';document.querySelector('#data').textContent=x.marker})");
  await writeFile(path.join(project, 'fixtures', 'data.json'), JSON.stringify({ marker: 'JSON_R2' }));
  let after: any; const scanEnd=Date.now()+45000; while(Date.now()<scanEnd){after=await requestWorkspaceTransport(pipe,{method:'revision_list',workspaceId}) as any;if(after.status?.state==='ready'&&after.revisions?.some((x:any)=>x.revisionId!==r1))break;await delay(200);}
  const r2=after?.revisions?.find((x:any)=>x.revisionId!==r1)?.revisionId;
  check('四次紧邻写入折叠为 R2 且历史恰有 R2/R1、R2 父修订为 R1、基线保留', !!r2&&after.revisions.length===2&&after.revisions[0].revisionId===r2&&after.revisions[0].parentRevisionId===r1&&after.revisions[1].revisionId===r1&&after.baseline?.revisionId===r1, {r1,r2,history:after});
  const expectedResourceHashes=new Map<string,{bytes:number;sha256:string}>();for(const relative of ['shared/site.css','shared/site.js','fixtures/data.json']){const bytes=await readFile(path.join(project,...relative.split('/')));expectedResourceHashes.set(relative,{bytes:bytes.byteLength,sha256:createHash('sha256').update(bytes).digest('hex')});}
  const changes=await requestWorkspaceTransport(pipe,{method:'revision_changes',workspaceId,revisionId:r2,fromRevisionId:r1}) as any;
  check('R1→R2 变更清单包含 HTML/CSS/JS/JSON', ['modules/模块 一/index.html','shared/site.css','shared/site.js','fixtures/data.json'].every(p=>changes.changes.some((x:any)=>x.path===p&&x.kind==='modified')), changes);
  const oldAfterWrite=await preview.value("({page:document.querySelector('h1')?.textContent,js:document.body.dataset.js,script:document.body.dataset.script,background:getComputedStyle(document.body).backgroundColor})");
  check('跨页中的 R1 预览保持旧 HTML/CSS/JS/JSON', oldAfterWrite.page==='跨页 R1'&&oldAfterWrite.js==='JSON_R1'&&oldAfterWrite.script==='JS_R1'&&oldAfterWrite.background==='rgb(210, 230, 240)', oldAfterWrite);
  const oldHomeTargetId=pageTarget.id; await preview.value("document.querySelector('a[href*=index]').click()"); await waitValue(()=>preview.value("document.readyState==='complete'&&document.body?.dataset.js"),v=>v==='JSON_R1','R1 返回旧入口确认旧 JS/JSON');
  const oldReturn=await preview.value("({html:document.body.dataset.marker,js:document.body.dataset.js,script:document.body.dataset.script,bg:getComputedStyle(document.body).backgroundColor})");check('R1 跨页返回仍取旧 HTML/CSS/JS/JSON',oldReturn.html==='HTML_R1'&&oldReturn.js==='JSON_R1'&&oldReturn.script==='JS_R1'&&oldReturn.bg==='rgb(210, 230, 240)',oldReturn);
  await waitFor(`Array.from(document.querySelector('#revision').options).some(o=>o.value===${JSON.stringify(r2)})`,'桌面刷新显示 R2');
  const beforeR2Apply=await preview.value("({title:document.querySelector('h1')?.textContent,marker:document.body.dataset.marker})");
  const activeR1State=await evaluate("window.stonemarkDesktop.previewState()");
  check('R2 后台更新不抢占当前 R1 页面与场景',beforeR2Apply.title==='首页 R1'&&beforeR2Apply.marker==='HTML_R1'&&activeR1State?.revisionId===r1&&activeR1State?.scenarioId==='case-one',{...beforeR2Apply,activeR1State});
  await setSelect('#revision',r2); await click('#show-project-details'); await waitFor("document.querySelector('#project-panel')?.open",'项目详情对话框打开'); await click('[data-action=revision-changes]');
  await waitFor(`(()=>{const t=document.querySelector('#project-details').textContent;return t.includes('R1 → R2')&&['modules/模块 一/index.html','shared/site.css','shared/site.js','fixtures/data.json'].every(p=>t.includes(p))})()`,'打开 R2 前项目详情 modal 显示父修订比较');
  const uiChanges=await evaluate("document.querySelector('#project-details').textContent");
  check('工作台项目详情 modal 在应用 R2 前显示 R1→R2 四项变更', ['R1 → R2','modules/模块 一/index.html','shared/site.css','shared/site.js','fixtures/data.json'].every(s=>uiChanges.includes(s)),uiChanges);
  await click('#close-project-panel'); await waitFor("!document.querySelector('#project-panel')?.open",'项目详情对话框关闭');
  await click('#open'); const current=await waitTarget('http://127.0.0.1:',oldHomeTargetId,'HTML_R2');
  const fresh=await openTarget(current); await delay(500);
  await waitValue(()=>fresh.value("document.readyState==='complete'&&document.body?.dataset.js"),v=>v==='JSON_R2','R2 新 JS/JSON 标记');
  const r2State=await fresh.value("({html:document.body.dataset.marker,js:document.body.dataset.js,script:document.body.dataset.script,text:document.querySelector('#data')?.textContent,background:getComputedStyle(document.body).backgroundColor})");
  check('从桌面重新打开 R2 得到完整新字节', r2State.html==='HTML_R2'&&r2State.js==='JSON_R2'&&r2State.script==='JS_R2'&&r2State.background==='rgb(240, 220, 210)',r2State);
  const png2=await fresh.call('Page.captureScreenshot',{format:'png'}); await writeFile(path.join(artifacts,`r2-${run}.png`),Buffer.from(png2.data,'base64'));(report.screenshots as any[]).push(path.join(artifacts,`r2-${run}.png`));
  await setSelect('#revision',r1); await waitFor("Array.from(document.querySelector('#scenario').options).some(o=>o.value==='case-one')&&!document.querySelector('#open').disabled",'返回 R1 的场景选项重新加载'); await setSelect('#scenario','case-one'); await click('#open'); const reopenedR1Target=await waitTarget('http://127.0.0.1:',current.id,'HTML_R1','case-one'); const reopenedR1=await openTarget(reopenedR1Target);
  const reopenedR1State=await reopenedR1.value("({html:document.body.dataset.marker,js:document.body.dataset.js,scenario:new URL(location.href).searchParams.get('stonemarkScenario')})");
  check('已应用 R2 后仍可手动返回 R1 历史预览',reopenedR1State.html==='HTML_R1'&&reopenedR1State.js==='JSON_R1'&&reopenedR1State.scenario==='case-one',reopenedR1State);
  (report.evidence as any[]).push({stage:'shell 工作台 modal 修订变更',text:uiChanges});
  reopenedR1.ws.close(); fresh.ws.close(); preview.ws.close();
  // 损坏 live manifest 与资源：monitor 必须保留最近稳定修订；服务重启时不再传 --workspace。
  await writeFile(path.join(project,'stonemark.project.json'),'{ broken'); await rm(path.join(project,'shared','site.js'));
  await requestWorkspaceTransport(pipe,{method:'revision_refresh',workspaceId});
  const stableEnd=Date.now()+15000;let brokenHistory:any;while(Date.now()<stableEnd){brokenHistory=await requestWorkspaceTransport(pipe,{method:'revision_list',workspaceId}) as any;if(brokenHistory.status?.state==='error')break;await delay(200);}
  check('live 清单损坏/资源删除时保留稳定 R2',brokenHistory?.status?.state==='error'&&brokenHistory.latestRevisionId===r2,brokenHistory);
  await stop(service,'停止本轮服务以验证重启恢复');
  const restartedLog=startService(env,[]);
  const recoveryEnd=Date.now()+20000;let recovered:any;while(Date.now()<recoveryEnd){recovered=await requestWorkspaceTransport(pipe,{method:'revision_list',workspaceId}).catch(()=>undefined) as any;if(recovered?.latestRevisionId===r2)break;await delay(200);}
  check('不传 --workspace 重启后从登记表恢复原 workspaceId/R2',recovered?.latestRevisionId===r2,{workspaceId,history:recovered,log:restartedLog().slice(-500)});
  const frozen=await requestWorkspaceTransport(pipe,{method:'revision_get',workspaceId,revisionId:r2}) as any;
  check('重启后修订元数据仍包含固定资源清单',frozen.revisionId===r2&&frozen.fileCount>=4,{revisionId:frozen.revisionId,fileCount:frozen.fileCount});
  const opened=await requestWorkspaceTransport(pipe,{method:'revision_open_preview',workspaceId,revisionId:r2,scenarioId:'case-one'}) as any;
  const first=await fetch(opened.url,{redirect:'manual'});const location=first.headers.get('location');const cookie=first.headers.get('set-cookie')?.split(';')[0];
  check('重启后可获取已冻结预览入口',first.status===302&&!!location&&!!cookie,{status:first.status});
  const origin=new URL(opened.url).origin;const entryPath=new URL(location!,origin).pathname;
  const html=await fetch(`${origin}${entryPath}`,{headers:{cookie:cookie!}});const htmlBytes=Buffer.from(await html.arrayBuffer());
  check('损坏 live 目录后服务仍返回 R2 原 HTML 字节',html.status===200&&htmlBytes.includes(Buffer.from('HTML_R2')),{status:html.status,bytes:htmlBytes.length,sha256:createHash('sha256').update(htmlBytes).digest('hex')});
  const resourcePaths=['shared/site.css','shared/site.js','fixtures/data.json'];
  for(const relative of resourcePaths){const response=await fetch(`${origin}/${relative.split('/').map(encodeURIComponent).join('/')}`,{headers:{cookie:cookie!}});const bytes=Buffer.from(await response.arrayBuffer());const expected=expectedResourceHashes.get(relative)!;const digest=createHash('sha256').update(bytes).digest('hex');check(`重启后原修订资源字节 ${relative}`,response.status===200&&bytes.byteLength===expected.bytes&&digest===expected.sha256,{status:response.status,bytes:bytes.byteLength,sha256:digest,expectedBytes:expected.bytes,expectedSha256:expected.sha256});}
  report.status='passed';
}
try { await main(); report.status = 'passed'; }
catch (error) { report.error = error instanceof Error ? error.stack ?? error.message : String(error); process.exitCode = 1; }
finally {
  if (socket?.readyState === WebSocket.OPEN) socket.close();
  await stop(desktop, '清理本轮桌面进程树'); await stop(service, '清理本轮服务进程树');
  for (const child of children) if (child.pid && child.exitCode === null) child.kill();
  await mkdir(artifacts, { recursive: true }); await writeFile(path.join(artifacts, `windows-verification-${run}.json`), JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
