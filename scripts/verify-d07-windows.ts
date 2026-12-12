import {spawn,type ChildProcess} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {requestWorkspaceTransport} from '../src/workspace-service/transport.js';

const root=process.cwd();
const run=`${Date.now()}-${randomBytes(4).toString('hex')}`;
const artifacts=path.join(root,'.artifacts','d07');
const deliverable=path.resolve(process.env.STONEMARK_PACKAGE_ROOT??path.join(artifacts,'deliverable'));
const packageDir=path.join(deliverable,'StoneMark-win32-x64');
const app=path.join(packageDir,'StoneMark.exe');
const serviceCmd=path.join(packageDir,'StoneMark-Service.cmd');
const fixture=path.join(artifacts,'fixtures',`orders-r17-${run}`);
const isolated=path.join(artifacts,'runtime',run);
const profile=path.join(isolated,'profile');
const data=path.join(isolated,'service-data');
const cwd=path.join(isolated,'cwd');
const pipe=`\\\\.\\pipe\\stonemark-d07-${run}`;
const cdpPort=31000+randomBytes(2).readUInt16BE(0)%20000;
const report:any={run,status:'failed',platform:process.platform,arch:process.arch,fixture,packageDir,pipe,cdpPort,commands:[],checks:[],screenshots:[],evidence:[]};
const children=new Set<ChildProcess>();const sockets:WebSocket[]=[];let service:ChildProcess|undefined,desktop:ChildProcess|undefined,socket:WebSocket|undefined;
let sequence=0;const pending=new Map<number,(message:any)=>void>();
function check(name:string,passed:boolean,detail?:unknown){report.checks.push({name,passed,detail});if(!passed)throw new Error(`${name} 未通过`);}
function start(command:string,args:string[],env:NodeJS.ProcessEnv,visible=false,verbatim=false){const child=spawn(command,args,{cwd,env,stdio:['ignore','pipe','pipe'],windowsHide:!visible,windowsVerbatimArguments:verbatim});children.add(child);child.once('close',()=>children.delete(child));return child;}
async function stop(child:ChildProcess|undefined,name:string){if(!child?.pid||child.exitCode!==null)return;const pid=child.pid;const killer=spawn('taskkill.exe',['/PID',String(pid),'/T','/F'],{stdio:'ignore',windowsHide:true});const code=await Promise.race([new Promise<number|null>(resolve=>killer.once('close',resolve)),delay(8000).then(()=>null)]);await Promise.race([new Promise(resolve=>child.once('close',resolve)),delay(8000)]);report.commands.push({name,command:`taskkill.exe /PID ${pid} /T /F`,exitCode:code});}
async function targets(){const until=Date.now()+30000;while(Date.now()<until){try{const r=await fetch(`http://127.0.0.1:${cdpPort}/json/list`);if(r.ok)return await r.json() as any[]}catch{}await delay(150);}throw Error('等待 CDP target 超时');}
async function waitTarget(predicate:(target:any)=>boolean,label:string){const until=Date.now()+30000;let last:any[]=[];while(Date.now()<until){last=await targets();const target=last.find(predicate);if(target)return target;await delay(150);}throw Error(`等待 CDP target 超时：${label}；候选数=${last.length}`);}
async function attach(target:any){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise<void>((resolve,reject)=>{ws.onopen=()=>resolve();ws.onerror=()=>reject(Error('CDP WebSocket 连接失败'));});ws.onmessage=e=>{const m=JSON.parse(String(e.data));if(m.id)pending.get(m.id)?.(m);};socket=ws;sockets.push(ws);const call=(method:string,params:Record<string,unknown>={})=>new Promise<any>((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error(`CDP 超时：${method}`));},15000);pending.set(id,m=>{clearTimeout(timer);pending.delete(id);m.error?reject(Error(m.error.message)):resolve(m.result)});ws.send(JSON.stringify({id,method,params}));});const value=async(expression:string)=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result?.value;};await call('Page.enable');await call('Runtime.enable');return {ws,call,value};}
async function waitValue(shell:Awaited<ReturnType<typeof attach>>,expression:string,label:string){const until=Date.now()+20000;while(Date.now()<until){const v=await shell.value(expression).catch(()=>undefined);if(v)return v;await delay(150);}throw Error(`等待 UI 条件超时：${label}`);}
async function click(shell:Awaited<ReturnType<typeof attach>>,selector:string){await waitValue(shell,`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&e.getClientRects().length>0})()`,selector);await shell.value(`document.querySelector(${JSON.stringify(selector)}).click()`);}
async function screenshot(shell:Awaited<ReturnType<typeof attach>>,name:string){const result=await shell.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const file=path.join(artifacts,`${name}-${run}.png`);await writeFile(file,Buffer.from(result.data,'base64'));report.screenshots.push(file);}
async function startService(env:NodeJS.ProcessEnv,workspaceId?:string){
  service=start('cmd.exe',['/d','/s','/c',`call "${serviceCmd}" --workspace "${fixture}"`],env,false,true);
  const until=Date.now()+30000;let context:any;
  while(Date.now()<until){try{context=await requestWorkspaceTransport(pipe,{method:'project_get_context'}) as any;if(context?.workspaceId)break;}catch{}await delay(150);}
  if(!context?.workspaceId)throw Error('重启后的工作区服务未就绪');
  if(workspaceId)context=await requestWorkspaceTransport(pipe,{method:'project_get_context',workspaceId}) as any;
  return context;
}
async function main(){
  check('Windows x64 运行环境',process.platform==='win32'&&process.arch==='x64',{platform:process.platform,arch:process.arch});
  await mkdir(artifacts,{recursive:true});await Promise.all([mkdir(profile,{recursive:true}),mkdir(data,{recursive:true}),mkdir(cwd,{recursive:true}),mkdir(path.dirname(fixture),{recursive:true})]);
  await cp(path.join(root,'samples','orders-r17'),fixture,{recursive:true});
  const env={...process.env,STONEMARK_DATA_DIR:data,STONEMARK_PIPE:pipe,ELECTRON_DISABLE_GPU:'1'};
  service=start('cmd.exe',['/d','/s','/c',`call "${serviceCmd}" --workspace "${fixture}"`],env,false,true);
  report.commands.push({name:'启动打包工作区服务',command:'StoneMark-Service.cmd --workspace <D07 隔离样例>',pid:service.pid});
  const until=Date.now()+30000;let context:any;while(Date.now()<until){try{context=await requestWorkspaceTransport(pipe,{method:'project_get_context'}) as any;if(context?.workspaceId)break;}catch{}await delay(150);}check('真实 StoneMark-Service.cmd 授权隔离工作区',!!context?.workspaceId,{workspaceId:context?.workspaceId,revisionId:context?.revisionId});
  desktop=start(app,['--d03-check',`--remote-debugging-port=${cdpPort}`,`--user-data-dir=${profile}`,`--d03-test-directory=${fixture}`],env,true,false);
  report.commands.push({name:'启动打包工作台',command:'StoneMark.exe --d03-check --d03-test-directory=<D07 隔离样例>',pid:desktop.pid});
  const shellTarget=await waitTarget(t=>t.type==='page'&&new URL(t.url).pathname.endsWith('/shell.html'),'工作台 shell.html');check('找到工作台 shell CDP target',!!shellTarget,new URL(shellTarget.url).pathname);const shell=await attach(shellTarget);
  await waitValue(shell,"document.readyState==='complete'&&!!window.stonemarkDesktop&&!document.querySelector('#project-home').hidden",'项目首页完成初始化');
  await shell.call('Page.bringToFront');await shell.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});await shell.call('Input.dispatchKeyEvent',{type:'keyUp',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});
  await waitValue(shell,`document.querySelector('#project-panel').open&&document.querySelector('#project-location-dialog').textContent.includes(${JSON.stringify(fixture)})&&!!document.querySelector('[data-action="open"]')`,'Ctrl+O 打开真实目录选择');await click(shell,'[data-action="open"]');
  await waitValue(shell,`!document.querySelector('#workbench').hidden&&document.querySelector('#project-location').textContent.includes(${JSON.stringify(fixture)})`,'通过目录选择器打开 D07 样例');
  const workspaceId=await waitValue(shell,"window.stonemarkDesktop.previewState().then(s=>s?.workspaceId)",'获取真实预览工作区');context=await requestWorkspaceTransport(pipe,{method:'project_get_context',workspaceId}) as any;check('工作区服务与预览绑定同一工作区',context.workspaceId===workspaceId,{workspaceId,revisionId:context.revisionId});
  await waitValue(shell,"!!document.querySelector('#tree [data-page-id=\"orders.detail\"]')",'页面树包含 orders.detail');await shell.value("document.querySelector('#tree [data-page-id=\"orders.detail\"]').click()");
  await waitValue(shell,"document.querySelector('#current-page').textContent.includes('订单详情')",'通过项目树打开订单详情');
  const pageTarget=(await targets()).find(t=>t.type==='page'&&new URL(t.url).pathname.endsWith('/modules/orders/detail.html'));check('找到 R1 orders.detail 实际预览 target',!!pageTarget,pageTarget?.url);const preview=await attach(pageTarget);
  await preview.value("document.querySelector('[data-stonemark-open-review]').click()");await waitValue(preview,"document.querySelector('#review-dialog').open",'打开原型已有审核弹窗');
  await preview.value("(()=>{const e=document.querySelector('#reason');e.focus();e.value='验收输入保留';e.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await screenshot(shell,'detail-before-annotation');
  const state=await shell.value('window.stonemarkDesktop.previewState()');check('详情预览上下文属于隔离工作区',state?.workspaceId===context.workspaceId&&state?.pageId==='orders.detail',{workspaceId:state?.workspaceId,revisionId:state?.revisionId,pageId:state?.pageId,pagePath:state?.pagePath});
  await preview.value("window.__d07Keys=[];window.addEventListener('keydown',e=>window.__d07Keys.push({key:e.key,ctrl:e.ctrlKey,shift:e.shiftKey,target:e.target?.id}),true);document.querySelector('#reason').focus()");await preview.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'k',code:'KeyK',modifiers:10,windowsVirtualKeyCode:75,nativeVirtualKeyCode:75});await preview.call('Input.dispatchKeyEvent',{type:'keyUp',key:'k',code:'KeyK',modifiers:10,windowsVirtualKeyCode:75,nativeVirtualKeyCode:75});
  await delay(1200);let quickOpened=await shell.value("document.querySelector('#review-editor').open");const shortcutDiagnostics={keys:await preview.value('window.__d07Keys'),toast:await shell.value("document.querySelector('#message')?.textContent"),focused:await preview.value("({id:document.activeElement?.id,tag:document.activeElement?.tagName})")};report.checks.push({name:'Ctrl+Shift+K 快捷键打开快捷取证',passed:!!quickOpened,blocking:false,detail:shortcutDiagnostics});
  if(!quickOpened){await click(shell,'#review-quick');quickOpened=await waitValue(shell,"document.querySelector('#review-editor').open",'快捷取证工具栏打开编辑器');check('快捷取证工具栏可打开同一截图编辑器',!!quickOpened,shortcutDiagnostics);}
  const quickImage=await shell.value("(()=>{const i=document.querySelector('#review-image');return {ready:i.complete&&i.naturalWidth>0,width:i.naturalWidth,height:i.naturalHeight}})()");check('快捷取证图片含有可解码像素',quickImage.ready&&quickImage.width>0&&quickImage.height>0,quickImage);await screenshot(shell,'quick-capture-visible-preview');await click(shell,'#review-cancel');
  await click(shell,'#review-annotate');await waitValue(shell,"document.querySelector('#review-editor').open",'打开标注编辑器');
  await waitValue(shell,"Array.from(document.querySelectorAll('#review-candidates button')).some(b=>b.textContent.includes('提交审核'))",'候选目标包含提交审核');
  await shell.value("Array.from(document.querySelectorAll('#review-candidates button')).find(b=>b.textContent.trim()==='提交审核 · 元素').click()");
  await shell.value("(()=>{const e=document.querySelector('#review-expected');e.value='提交后保留审核弹窗与已填内容';e.dispatchEvent(new Event('input',{bubbles:true}));const a=document.querySelector('#review-actual');a.value='审核弹窗意外关闭';a.dispatchEvent(new Event('input',{bubbles:true}))})()");
  await click(shell,'[data-tool="redact"]');const redaction=await shell.value("(()=>{const c=document.querySelector('#review-canvas'),r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,blank:c.toDataURL()}})()");
  const x1=redaction.x+redaction.width*.15,y1=redaction.y+redaction.height*.15,x2=x1+Math.max(18,redaction.width*.035),y2=y1+Math.max(14,redaction.height*.025);
  await shell.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:x1,y:y1});await shell.call('Input.dispatchMouseEvent',{type:'mousePressed',x:x1,y:y1,button:'left',clickCount:1});await shell.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:x2,y:y2,button:'left'});await shell.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:x2,y:y2,button:'left',clickCount:1});
  const redactedCanvas=await shell.value("document.querySelector('#review-canvas').toDataURL()");check('遮盖标注已绘入原截图画布',redactedCanvas!==redaction.blank);
  const imageState=await shell.value("(()=>{const i=document.querySelector('#review-image'),c=document.querySelector('#review-canvas');return {loaded:i.complete&&i.naturalWidth>0,width:i.naturalWidth,height:i.naturalHeight,canvas:{width:c.width,height:c.height},candidate:document.querySelector('#review-target-info').textContent}})()");check('标注编辑器装载真实截图像素及目标',imageState.loaded&&imageState.width>0&&imageState.height>0&&imageState.candidate.includes('提交审核'),imageState);
  await screenshot(shell,'review-editor-evidence');await click(shell,'#review-save');
  await delay(1500);const saveState=await shell.value("({open:document.querySelector('#review-editor').open,error:document.querySelector('#review-error').textContent,message:document.querySelector('#message').textContent,expected:document.querySelector('#review-expected').value})");report.evidence.push({name:'保存草稿后 UI 状态',...saveState});
  if(saveState.open)throw Error(`保存后编辑器仍打开：${JSON.stringify(saveState)}`);
  const drafts=await requestWorkspaceTransport(pipe,{method:'review_draft_list',workspaceId:context.workspaceId,offset:0}) as any;
  const draft=drafts.items?.[0];check('服务端已持久化本工作区草稿',!!draft&&draft.evidence.workspaceId===context.workspaceId&&draft.evidence.pageId==='orders.detail'&&draft.evidence.revisionId===context.revisionId,{workspaceId:draft?.evidence?.workspaceId,pageId:draft?.evidence?.pageId,revisionId:draft?.evidence?.revisionId,version:draft?.version});
  check('原始截图引用与选中目标定位已保存',draft?.evidence.screenshot===draft?.evidence.evidenceId&&draft?.evidence.target?.stonemarkId==='review.submit',{evidenceId:draft?.evidence.evidenceId,screenshot:draft?.evidence.screenshot,target:draft?.evidence.target,viewport:draft?.evidence.viewport,scroll:draft?.evidence.scroll});
  report.evidence.push({name:'D07 草稿服务端持久化摘要',reviewId:draft?.reviewId,workspaceId:draft?.evidence?.workspaceId,pageId:draft?.evidence?.pageId,revisionId:draft?.evidence?.revisionId,hasScreenshot:!!draft?.evidence?.screenshot});
  check('保存后原预览修订、审核弹窗和输入仍在',await preview.value("document.querySelector('#review-dialog').open&&document.querySelector('#reason').value==='验收输入保留'")===true,{revisionId:state?.revisionId,pageId:state?.pageId});
  await stop(desktop,'保存草稿后关闭工作台');desktop=undefined;await stop(service,'保存草稿后关闭工作区服务');service=undefined;
  const recovered=await startService(env,context.workspaceId);const recoveredDrafts=await requestWorkspaceTransport(pipe,{method:'review_draft_list',workspaceId:context.workspaceId,offset:0}) as any;
  check('服务进程重启后恢复同一草稿和工作区',recovered.workspaceId===context.workspaceId&&recoveredDrafts.items?.some((item:any)=>item.reviewId===draft.reviewId),{workspaceId:recovered.workspaceId,reviewId:draft.reviewId});
  desktop=start(app,['--d03-check',`--remote-debugging-port=${cdpPort}`,`--user-data-dir=${profile}`,`--d03-test-directory=${fixture}`],env,true,false);
  const afterRestart=await waitTarget(t=>t.type==='page'&&new URL(t.url).pathname.endsWith('/shell.html'),'重启后的 shell.html');const restartedShell=await attach(afterRestart);
  await waitValue(restartedShell,"document.readyState==='complete'&&!!window.stonemarkDesktop",'重启后工作台 shell ready');
  if(await restartedShell.value("document.querySelector('#workbench').hidden")===true){await restartedShell.call('Page.bringToFront');await restartedShell.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});await restartedShell.call('Input.dispatchKeyEvent',{type:'keyUp',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});await waitValue(restartedShell,`document.querySelector('#project-panel').open&&document.querySelector('#project-location-dialog').textContent.includes(${JSON.stringify(fixture)})&&!!document.querySelector('[data-action="open"]')`,'重启后重新选择 D07 工作区');await click(restartedShell,'[data-action="open"]');}
  await waitValue(restartedShell,"!document.querySelector('#workbench').hidden",'重启后打开工作区工作台');
  await waitValue(restartedShell,"document.querySelector('#review-list').textContent.includes('提交后保留审核弹窗与已填内容')",'重启后问题栏读取已保存草稿');
  await restartedShell.value("document.querySelector('#review-list .review-row button').click()");await waitValue(restartedShell,"document.querySelector('#review-editor').open",'重启后打开并编辑已保存草稿');
  await screenshot(restartedShell,'restarted-review-draft-editable');check('重启后草稿可再次编辑',await restartedShell.value("document.querySelector('#review-expected').value==='提交后保留审核弹窗与已填内容'")===true);
  report.status='passed';
}
try{await main();}catch(cause){report.error=cause instanceof Error?cause.stack??cause.message:'未知错误';process.exitCode=1;}finally{for(const ws of sockets)if(ws.readyState===WebSocket.OPEN)ws.close();await stop(desktop,'停止工作台进程树');await stop(service,'停止服务进程树');for(const child of children)if(child.pid&&child.exitCode===null)child.kill();await mkdir(artifacts,{recursive:true});const file=path.join(artifacts,`windows-verification-${run}.json`);report.report=file;await writeFile(file,JSON.stringify(report,null,2),'utf8');process.stdout.write(`${JSON.stringify(report,null,2)}\n`);}
