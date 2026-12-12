import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

if (process.platform !== 'win32') throw new Error('D13 输入通道 A/B 仅支持 Windows');
const root=process.cwd(); const artifacts=path.join(root,'.artifacts'); const runId=`${Date.now()}-${process.pid}-${randomUUID().slice(0,8)}`;
const runRoot=path.join(artifacts,'d13','input-ab',`run-${runId}`); const sample=path.join(root,'samples','orders-r17');
const packageRoots=[
  path.join(artifacts,'d09','native-input-char-fix'),
  path.join(artifacts,'d11','verified-d12d13-loading-fix'),
];
const report:any={runId,status:'failed',phases:[],commands:[],packageRoots};
type Target={type:string;url:string;webSocketDebuggerUrl:string};
function parseTargetUrl(target:Target):URL|null{try{return new URL(target.url)}catch{return null}}
class Cdp {
  private socket:WebSocket; private id=0; private pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>();
  private constructor(socket:WebSocket){this.socket=socket;socket.addEventListener('message',event=>{try{const msg=JSON.parse(String(event.data));if(typeof msg.id!=='number')return;const item=this.pending.get(msg.id);if(!item)return;this.pending.delete(msg.id);msg.error?item.reject(new Error(msg.error.message||'CDP失败')):item.resolve(msg.result||{})}catch{}});socket.addEventListener('close',()=>{for(const p of this.pending.values())p.reject(new Error('CDP连接关闭'));this.pending.clear()})}
  static async connect(url:string):Promise<Cdp>{const socket=new WebSocket(url);await new Promise<void>((resolve,reject)=>{socket.addEventListener('open',()=>resolve(),{once:true});socket.addEventListener('error',()=>reject(new Error('CDP连接失败')),{once:true})});return new Cdp(socket)}
  call(method:string,params:Record<string,unknown>={}):Promise<any>{const id=++this.id;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`CDP超时：${method}`))},10000);this.pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value)},reject:error=>{clearTimeout(timer);reject(error)}});this.socket.send(JSON.stringify({id,method,params}))})}
  async evaluate(expression:string):Promise<any>{const result=await this.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw new Error('页面脚本求值失败');return result.result?.value}
  close():void{this.socket.close()}
}
function delay(ms:number):Promise<void>{return new Promise(resolve=>setTimeout(resolve,ms))}
async function waitFor<T>(label:string,read:()=>Promise<T>,accept:(value:T)=>boolean,timeout=15000):Promise<T>{const until=Date.now()+timeout;let last:unknown;while(Date.now()<until){try{const value=await read();if(accept(value))return value;last=value}catch(error){last=error instanceof Error?error.message:'读取失败'}await delay(120)}throw new Error(`等待超时：${label}；last=${JSON.stringify(last)}`)}
async function freePort():Promise<number>{const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();if(!address||typeof address==='string')throw new Error('分配端口失败');const port=address.port;await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port}
async function stopOwned(child:ChildProcess|undefined):Promise<void>{if(!child?.pid||child.exitCode!==null)return;await new Promise<void>(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T'],{windowsHide:true,stdio:'ignore'});killer.once('close',()=>resolve());killer.once('error',()=>resolve());setTimeout(resolve,5000)});await Promise.race([once(child,'close').then(()=>undefined),delay(5000)])}
async function closeDesktop(child:ChildProcess|undefined,client:Cdp|undefined):Promise<void>{if(!child?.pid||child.exitCode!==null)return;const closed=once(child,'close').then(()=>true).catch(()=>true);await client?.call('Browser.close').catch(()=>undefined);if(await Promise.race([closed,delay(5000).then(()=>false)]))return;await stopOwned(child)}
async function writeAuditFixture(project:string):Promise<void>{
  const file=path.join(project,'modules','orders','list.html');const source=await readFile(file,'utf8');
  const controls='<section id="d13-input-ab-controls"><button type="button" data-stonemark-id="d13.input-ab.button">A/B 测试按钮</button><label>输入<input type="text" data-stonemark-id="d13.input-ab.text" value=""></label></section>';
  if(!source.includes('</body>'))throw new Error('订单列表fixture缺少body结尾');
  await writeFile(file,source.replace('</body>',`${controls}\n</body>`),'utf8');
}
async function runPackage(packageRoot:string,index:number):Promise<void>{
  const label=index===0?'D09原生输入CharFix包':'D12D13 loading-fix包';const packageDir=path.join(packageRoot,'StoneMark-win32-x64');const app=path.join(packageDir,'StoneMark.exe');const serviceCmd=path.join(packageDir,'StoneMark-Service.cmd');
  const localRun=path.join(runRoot,index===0?'d09-package':'d12d13-package');const project=path.join(localRun,'workspace');const data=path.join(localRun,'service-data');const profile=path.join(localRun,'profile');
  await mkdir(localRun,{recursive:true});await cp(sample,project,{recursive:true});await writeAuditFixture(project);
  const pipe=`\\\\.\\pipe\\stonemark-d13-ab-${runId}-${index}`;const env:NodeJS.ProcessEnv={...process.env,STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:data,ELECTRON_DISABLE_GPU:'1'};
  let service:ChildProcess|undefined;let desktop:ChildProcess|undefined;let shell:Cdp|undefined;let preview:Cdp|undefined;
  const phaseResults:any[]=[];
  try{
    service=spawn(process.env.ComSpec??'cmd.exe',['/d','/s','/c',`call "${serviceCmd}" --workspace "${project}"`],{cwd:localRun,env,stdio:['ignore','pipe','pipe'],windowsHide:true,windowsVerbatimArguments:true});
    const context=await waitFor<any>(`${label}独立service启动`,()=>requestWorkspaceTransport(pipe,{method:'project_get_context'}).then(value=>value).catch(()=>null),value=>Boolean(value),30000);
    await writeFile(path.join(localRun,'service-workspace.json'),JSON.stringify({workspaceId:context.workspaceId,project},null,2),'utf8');
    const debugPort=await freePort();const desktopProfile=path.join(localRun,'desktop-profile');await mkdir(desktopProfile);
    desktop=spawn(app,[`--remote-debugging-address=127.0.0.1`,`--remote-debugging-port=${debugPort}`,`--user-data-dir=${desktopProfile}`,'--d03-check',`--d03-test-directory=${project}`],{cwd:localRun,env,stdio:['ignore','pipe','pipe'],windowsHide:false});
    report.commands.push(`${label}启动真实StoneMark.exe与隔离服务`);
    const target=await waitFor(`${label}shell target`,async()=>await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Target[],items=>items.some(item=>item.type==='page'&&parseTargetUrl(item)?.pathname.endsWith('/shell.html')),45000);
    const shellTarget=target.find(item=>item.type==='page'&&parseTargetUrl(item)?.pathname.endsWith('/shell.html'))!;shell=await Cdp.connect(shellTarget.webSocketDebuggerUrl);await shell.call('Runtime.enable');await shell.call('Page.enable');
    await waitFor(`${label}桌面API ready`,()=>shell!.evaluate(`document.readyState==='complete'&&Boolean(window.stonemarkDesktop?.verifyCanvasState)&&Boolean(window.stonemarkFeedback?.open)`),Boolean,30000);
    await shell.call('Page.bringToFront');await shell.call('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});await shell.call('Input.dispatchKeyEvent',{type:'keyUp',key:'o',code:'KeyO',modifiers:2,windowsVirtualKeyCode:79,nativeVirtualKeyCode:79});
    await waitFor(`${label}项目选择器`,()=>shell!.evaluate(`document.querySelector('#project-panel')?.open&&Boolean(document.querySelector('[data-action="open"]'))`),Boolean,10000);
    await shell.evaluate(`document.querySelector('[data-action="open"]').click()`);
    await waitFor(`${label}项目正常打开`,()=>shell!.evaluate(`!document.querySelector('#workbench')?.hidden&&document.querySelector('#project-location')?.textContent.includes(${JSON.stringify(project)})`),Boolean,30000);
    const initial=await waitFor(`${label}native canvas ready with exact URL`,()=>shell!.evaluate('window.stonemarkDesktop.verifyCanvasState()'),(value:any)=>typeof value?.url==='string'&&value.url.length>0,10000) as any;const currentUrl=new URL(initial.url);
    const targetPage=await waitFor(`${label}预览按native精确origin/path绑定`,async()=>await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as Target[],items=>items.some(item=>{try{const u=new URL(item.url);return item.type==='page'&&u.origin===currentUrl.origin&&u.pathname===currentUrl.pathname}catch{return false}}),20000);
    const previewTarget=targetPage.find(item=>{try{const u=new URL(item.url);return item.type==='page'&&u.origin===currentUrl.origin&&u.pathname===currentUrl.pathname}catch{return false}})!;preview=await Cdp.connect(previewTarget.webSocketDebuggerUrl);await preview.call('Runtime.enable');await preview.call('Page.enable');
    await waitFor(`${label}初始fixture ready`,()=>preview!.evaluate(`({ready:document.readyState,stonemarkReady:document.documentElement.dataset.stonemarkReady||'',url:location.href,button:document.querySelectorAll('[data-stonemark-id="d13.input-ab.button"]').length,input:document.querySelectorAll('[data-stonemark-id="d13.input-ab.text"]').length})`),(v:any)=>v.ready==='complete'&&v.stonemarkReady==='true'&&v.button===1&&v.input===1,10000);
    for(const phase of ['first-entry','after-feedback-modal'] as const){
      if(phase==='after-feedback-modal'){
        await shell.evaluate(`window.stonemarkFeedback.open('batches')`);
        await waitFor(`${label}feedback modal打开`,()=>shell!.evaluate(`document.querySelector('#feedback-panel')?.open===true`),Boolean,10000);
        await shell.evaluate(`document.querySelector('#feedback-close').click()`);
        await waitFor(`${label}feedback modal关闭`,()=>shell!.evaluate(`document.querySelector('#feedback-panel')?.open===false`),Boolean,10000);
      }
      const identity=await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()');const pageUrl=new URL(identity.url);
      if(pageUrl.origin!==currentUrl.origin||pageUrl.pathname!==currentUrl.pathname)throw new Error(`${label}/${phase} native URL身份变化：${identity.url}`);
      const pageReady=await preview!.evaluate(`({url:location.href,buttonCount:document.querySelectorAll('[data-stonemark-id="d13.input-ab.button"]').length,inputCount:document.querySelectorAll('[data-stonemark-id="d13.input-ab.text"]').length})`);
      if(new URL(pageReady.url).origin!==pageUrl.origin||new URL(pageReady.url).pathname!==pageUrl.pathname||pageReady.buttonCount!==1||pageReady.inputCount!==1)throw new Error(`${label}/${phase} preview target身份不符`);
      await preview!.evaluate(`(()=>{const input=document.querySelector('[data-stonemark-id="d13.input-ab.text"]');input.value='';window.__d13InputAB=[];for(const type of ['keydown','keypress','keyup','click','input','change'])document.addEventListener(type,event=>window.__d13InputAB.push({type:event.type,isTrusted:event.isTrusted,key:event.key,code:event.code,keyCode:event.keyCode,which:event.which,target:event.target?.getAttribute?.('data-stonemark-id')||event.target?.id||event.target?.tagName||null}),true)})()`);
      const hit=await preview!.evaluate(`(()=>{const selector='[data-stonemark-id="d13.input-ab.button"]',e=document.querySelector(selector);const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {count:document.querySelectorAll(selector).length,rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:document.elementFromPoint(x,y)?.getAttribute('data-stonemark-id')}})()`);
      await shell.call('Page.bringToFront');const focusResult=await shell.evaluate('window.stonemarkDesktop.focusCanvas()');const focusState=await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()');
      const mouseEvents=async()=>{await preview!.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:hit.rect.x+hit.rect.width/2,y:hit.rect.y+hit.rect.height/2});await preview!.call('Input.dispatchMouseEvent',{type:'mousePressed',x:hit.rect.x+hit.rect.width/2,y:hit.rect.y+hit.rect.height/2,button:'left',clickCount:1});await preview!.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:hit.rect.x+hit.rect.width/2,y:hit.rect.y+hit.rect.height/2,button:'left',clickCount:1})};
      if(focusResult!==true||focusState.focused!==true||focusState.windowFocused!==true||hit.count!==1||hit.hit!=='d13.input-ab.button'||hit.rect.width<=0||hit.rect.height<=0)throw new Error(`${label}/${phase} 输入前焦点或命中验证失败：${JSON.stringify({focusResult,focusState,hit})}`);
      await mouseEvents();const clickObserved=await waitFor(`${label}/${phase}真实click事件`,()=>preview!.evaluate('window.__d13InputAB||[]'),events=>events.some((event:any)=>event.type==='click'&&event.target==='d13.input-ab.button'),2500).catch(()=>null);
      await preview!.evaluate(`document.querySelector('[data-stonemark-id="d13.input-ab.text"]').focus()`);await preview!.call('Input.insertText',{text:`input-${phase}`});
      const audited=await waitFor(`${label}/${phase}真实input事件`,()=>preview!.evaluate(`({events:window.__d13InputAB||[],value:document.querySelector('[data-stonemark-id="d13.input-ab.text"]').value})`),(v:any)=>v.events.some((event:any)=>event.type==='input'&&event.target==='d13.input-ab.text')&&v.value===`input-${phase}`,2500).catch(async()=>await preview!.evaluate(`({events:window.__d13InputAB||[],value:document.querySelector('[data-stonemark-id="d13.input-ab.text"]').value})`));
      const nativeAfter=await shell.evaluate('window.stonemarkDesktop.verifyCanvasState()');
      const result={package:label,phase,packageRoot,webContentsId:identity.webContentsId,nativeBefore:{url:identity.url,focused:identity.focused,windowFocused:identity.windowFocused,visible:identity.viewVisible,bounds:identity.viewRect},nativeAfter:{url:nativeAfter.url,focused:nativeAfter.focused,windowFocused:nativeAfter.windowFocused,visible:nativeAfter.viewVisible,bounds:nativeAfter.viewRect},css:{url:pageReady.url,viewport:await preview!.evaluate(`({width:innerWidth,height:innerHeight})`),hit},focusResult,clickObserved:Boolean(clickObserved),events:audited.events,value:audited.value,trustedClick:audited.events.some((event:any)=>event.type==='click'&&event.isTrusted&&event.target==='d13.input-ab.button'),trustedInput:audited.events.some((event:any)=>event.type==='input'&&event.isTrusted&&event.target==='d13.input-ab.text')};
      phaseResults.push(result);report.phases.push(result);await writeFile(path.join(runRoot,'phase-results.json'),JSON.stringify(report,null,2),'utf8');
    }
  } finally {
    if(desktop?.pid&&desktop.exitCode===null)await closeDesktop(desktop,shell);
    preview?.close();preview=undefined;shell?.close();shell=undefined;
    await stopOwned(service);
  }
}
async function main():Promise<void>{
  await mkdir(runRoot,{recursive:true});
  for(let index=0;index<packageRoots.length;index++)await runPackage(packageRoots[index],index);
  report.status=report.phases.length===4&&report.phases.every((phase:any)=>phase.trustedClick&&phase.trustedInput)?'done':'failed';
}
try{await main()}catch(error){report.status='failed';report.error=error instanceof Error?error.stack??error.message:'未知错误'}finally{await writeFile(path.join(runRoot,'verification.json'),JSON.stringify(report,null,2),'utf8');process.stdout.write(JSON.stringify({status:report.status,runRoot,phaseCount:report.phases.length,error:report.error??null,phases:report.phases},null,2)+'\n')}
