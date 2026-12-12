import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile, lstat, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { readManagementKey } from '../src/workspace-service/management-key.js';

if(process.platform!=='win32')throw new Error('D08 Windows 联合验收仅支持 Windows');
const root=process.cwd(), artifacts=path.join(root,'.artifacts'), d08Root=path.join(artifacts,'d08');
const runId=`${Date.now()}-${process.pid}-${randomBytes(5).toString('hex')}`, runRoot=path.join(d08Root,runId);
const relative=path.relative(artifacts,runRoot);if(path.isAbsolute(relative)||relative.startsWith('..'))throw new Error('D08 验收目录越出 .artifacts');
const packageRoot=path.resolve(process.env.STONEMARK_PACKAGE_ROOT??path.join(d08Root,'deliverable'));
const packageRelative=path.relative(d08Root,packageRoot);if(path.isAbsolute(packageRelative)||packageRelative.startsWith('..'))throw new Error('STONEMARK_PACKAGE_ROOT 必须位于 .artifacts/d08');
const appExe=path.join(packageRoot,'StoneMark-win32-x64','StoneMark.exe'),serviceCmd=path.join(packageRoot,'StoneMark-win32-x64','StoneMark-Service.cmd');
const copiedProject=path.join(runRoot,'workspace');
const pipe=`\\\\.\\pipe\\stonemark-d08-${runId}`;
const dataDirectory=path.join(runRoot,'service-data'),profile=path.join(runRoot,'profile');
const evidence:any={runId,workspace:'',checks:[],commands:[],screenshots:[],status:'running'};
let service:ChildProcess|undefined,desktop:ChildProcess|undefined,cdp:Cdp|null=null;
let artifactPrepared=false;

function check(name:string,passed:boolean,detail?:unknown){evidence.checks.push({name,passed,detail});if(!passed)throw new Error(`验收失败：${name} ${detail===undefined?'':JSON.stringify(detail)}`)}
function spawnLogged(exe:string,args:string[],env:NodeJS.ProcessEnv,cwd=root,visible=false):ChildProcess{
  const child=spawn(exe,args,{cwd,env,stdio:['ignore','pipe','pipe'],windowsHide:!visible,windowsVerbatimArguments:process.platform==='win32'&&path.basename(exe).toLowerCase()==='cmd.exe'});let stdout='',stderr='';
  child.stdout?.on('data',chunk=>stdout+=chunk.toString());child.stderr?.on('data',chunk=>stderr+=chunk.toString());
  Object.assign(child,{captured:()=>({stdout:stdout.slice(-10000),stderr:stderr.slice(-10000)})});
  evidence.commands.push({exe,args,pid:child.pid});return child;
}
async function waitFor<T>(name:string,read:()=>Promise<T>,accept:(value:T)=>boolean,timeout=30000):Promise<T>{
  const until=Date.now()+timeout;let last:unknown;
  while(Date.now()<until){try{const value=await read();if(accept(value))return value;last=value;}catch(error){last=String(error)}await new Promise(resolve=>setTimeout(resolve,250));}
  throw new Error(`等待超时：${name}；最近结果=${JSON.stringify(last)}`);
}
async function freePort():Promise<number>{const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();if(!address||typeof address==='string')throw new Error('无法分配本地 CDP 端口');const port=address.port;await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port;}
class Cdp {
  private socket:WebSocket;private next=0;private pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>();
  private constructor(socket:WebSocket){this.socket=socket;socket.addEventListener('message',event=>{let message:any;try{message=JSON.parse(String(event.data))}catch{return}if(typeof message.id!=='number')return;const waiter=this.pending.get(message.id);if(!waiter)return;this.pending.delete(message.id);message.error?waiter.reject(new Error(message.error.message)):waiter.resolve(message.result)});socket.addEventListener('close',()=>{for(const waiter of this.pending.values())waiter.reject(new Error('CDP 连接关闭'));this.pending.clear()});}
  static async connect(url:string){const socket=new WebSocket(url);await new Promise<void>((resolve,reject)=>{socket.addEventListener('open',()=>resolve(),{once:true});socket.addEventListener('error',()=>reject(new Error('CDP WebSocket 连接失败')),{once:true})});return new Cdp(socket)}
  send(method:string,params:Record<string,unknown>={}){const id=++this.next;return new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`CDP ${method} 超时`))},15000);this.pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value)},reject:error=>{clearTimeout(timer);reject(error)}});this.socket.send(JSON.stringify({id,method,params}))})}
  async evaluate(expression:string){const result=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails){const details=result.exceptionDetails.exception?.description??result.exceptionDetails.text??'页面脚本执行失败';throw new Error(String(details).slice(0,2000))}return result.result?.value}
  close(){this.socket.close()}
}
async function cdpTarget(port:number){const targets=await fetch(`http://127.0.0.1:${port}/json`).then(response=>response.json()) as {type:string;url:string;webSocketDebuggerUrl:string}[];const page=targets.find(item=>item.type==='page'&&(item.url.startsWith('file:')||item.url.includes('shell')));if(!page)throw new Error('找不到 StoneMark 工作台 CDP 页面');return page;}
async function assertWorkspace(workspaceId:string){const context=await requestWorkspaceTransport(pipe,{method:'project_get_context',workspaceId}) as any;check('服务上下文仍是本次登记工作区',context.workspaceId===workspaceId,{workspaceId:context.workspaceId});return context;}
async function serviceCall(method:string,fields:Record<string,unknown>){return requestWorkspaceTransport(pipe,{method,...fields});}
async function stopOwned(child:ChildProcess|undefined){if(!child?.pid||child.exitCode!==null)return;await new Promise<void>(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});const timer=setTimeout(()=>resolve(),4000);killer.once('close',()=>{clearTimeout(timer);resolve()});killer.once('error',()=>{clearTimeout(timer);resolve()})});}

async function main(){
  const artifactsStat=await lstat(artifacts);if(!artifactsStat.isDirectory()||artifactsStat.isSymbolicLink())throw new Error('.artifacts 必须是普通目录');
  const artifactReal=await realpath(artifacts),artifactRel=path.relative(root,artifactReal);if(path.isAbsolute(artifactRel)||artifactRel.startsWith('..'))throw new Error('.artifacts 真实路径越出仓库');
  const rootStat=await lstat(d08Root).catch(()=>null);if(rootStat&&(!rootStat.isDirectory()||rootStat.isSymbolicLink()))throw new Error('D08 产物目录不能是链接');if(!rootStat)await mkdir(d08Root);
  await mkdir(runRoot,{recursive:false});const runStat=await lstat(runRoot);if(!runStat.isDirectory()||runStat.isSymbolicLink())throw new Error('本轮 D08 目录不能是链接');artifactPrepared=true;
  const source=path.join(root,'samples','orders-r17');await cp(source,copiedProject,{recursive:true,errorOnExist:true});
  process.env.STONEMARK_PIPE=pipe;process.env.STONEMARK_DATA_DIR=dataDirectory;
  const env={...process.env,STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:dataDirectory};await mkdir(dataDirectory,{recursive:true});await mkdir(profile,{recursive:true});
  const serviceProcess=process.env.ComSpec??'cmd.exe';service=spawnLogged(serviceProcess,['/d','/s','/c',`call "${serviceCmd}"`],env);await waitFor('工作区服务启动',async()=>String((service as any).captured().stderr),(value)=>value.includes('工作区服务启动'),45000);
  let controlKey=await readManagementKey(pipe);
  const inspection=await serviceCall('project_inspect_directory',{directory:copiedProject,controlKey}) as any;
  if(inspection.kind!=='project')throw new Error(`复制的 R17 清单未识别为项目：${inspection.kind}`);
  const opened=await serviceCall('project_open_directory',{selectionToken:inspection.selectionToken,controlKey}) as any;
  const workspaceId=opened.workspaceId as string;evidence.workspace=workspaceId;check('复制的原型已登记',opened.kind==='workspace'&&workspaceId.startsWith('ws-'),{workspaceId,kind:opened.kind});
  const context=await waitFor('初始稳定修订',async()=>serviceCall('project_get_context',{workspaceId}) as Promise<any>,value=>value.kind==='workspace'&&!!value.revisionId,90000);
  const history=await serviceCall('revision_list',{workspaceId,offset:0}) as any;let revisionId=history.latestRevisionId as string;check('已生成真实工作区修订',/^R[1-9]\d*$/.test(revisionId),{revisionId});
  const manifest=JSON.parse(await readFile(path.join(copiedProject,'stonemark.project.json'),'utf8')) as any;
  const pages=manifest.modules.flatMap((module:any)=>module.pages.map((page:any)=>({id:page.id,path:module.directory==='.'?page.path:`${module.directory}/${page.path}`})));
  const page=pages[0];if(!page)throw new Error('复制原型没有登记页面');
  const originalPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=','base64');
  const ids=[`d08-${runId}-one`,`d08-${runId}-two`,`d08-${runId}-unselected`];
  for(let index=0;index<ids.length;index++){
    const reviewId=ids[index]!,evidenceId=`evidence-${reviewId}`;
    await serviceCall('evidence_save_object',{workspaceId,evidenceId,base64:originalPng.toString('base64')});
    const payload={reviewId,evidence:{evidenceId,workspaceId,revisionId,pageId:page.id,path:page.path,screenshot:evidenceId,target:{kind:'element',stonemarkId:'orders.detail.submit'},viewport:{width:1280,height:720,scale:1},scroll:{x:0,y:0},capturedAt:new Date().toISOString()},fields:{expected:`D08事务验收问题${index+1}`,actual:'按钮无响应',severity:'normal',reproduction:'打开订单详情并点击提交'},attachments:[]};
    await serviceCall('review_draft_save',{workspaceId,draft:payload,expectedVersion:null});
  }
  const controlKeyForPrivate=await readManagementKey(pipe),port=await freePort();
  desktop=spawnLogged(appExe,[`--remote-debugging-address=127.0.0.1`,`--remote-debugging-port=${port}`,`--user-data-dir=${profile}`,`--d01-user-data=${profile}`],env,runRoot,true);
  await waitFor('CDP 页面',async()=>fetch(`http://127.0.0.1:${port}/json`).then(response=>response.ok),Boolean,60000);
  const target=await cdpTarget(port);cdp=await Cdp.connect(target.webSocketDebuggerUrl);await cdp.send('Runtime.enable');await cdp.send('Page.enable');
  await waitFor('工作台 renderer 已就绪',()=>cdp!.evaluate(`({ready:document.readyState,bridge:Boolean(window.stonemarkDesktop),button:Boolean(document.querySelector('#show-workspaces')),url:location.href})`),value=>value?.ready==='complete'&&value.bridge&&value.button,30000);
  await cdp.evaluate(`(()=>{const b=document.querySelector('#show-workspaces');if(!b||b.disabled)throw Error('已登记工作区按钮不存在或被禁用');b.click();return true})()`);
  const workspaceEntrySelector=`[data-action="open-workspace"][data-workspace-id=${JSON.stringify(workspaceId)}]`;
  await waitFor('已登记工作区对话框',()=>cdp!.evaluate(`(()=>({dialog:document.querySelector('#project-panel')?.open,title:document.querySelector('#project-title-dialog')?.textContent,notice:document.querySelector('#project-notice')?.textContent,details:document.querySelector('#project-details')?.textContent,actions:document.querySelector('#project-actions')?.textContent,entry:Boolean(document.querySelector('#project-details')?.querySelector(${JSON.stringify(workspaceEntrySelector)}))}))()`),value=>value?.entry===true,15000);
  await cdp.evaluate(`document.querySelector('#project-details [data-action="open-workspace"][data-workspace-id=${JSON.stringify(workspaceId)}]').click()`);
  await waitFor('工作台预览',()=>cdp!.evaluate(`({id:document.querySelector('#feedback-issues-open')?.disabled,workbench:!document.querySelector('#workbench')?.hidden})`),value=>value?.workbench===true&&value.id===false,60000);
  await cdp.evaluate(`document.querySelector('#feedback-issues-open').click()`);
  await waitFor('问题对话框',()=>cdp!.evaluate(`document.querySelector('#feedback-panel')?.open===true`),Boolean);
  await waitFor('三条草稿呈现',()=>cdp!.evaluate(`document.querySelectorAll('#feedback-items input[type=checkbox][aria-label^="选择问题"]').length`),value=>value===3);
  const selection=await cdp.evaluate(`(()=>{const boxes=[...document.querySelectorAll('#feedback-items input[type=checkbox][aria-label^="选择问题"]')];boxes.slice(0,2).forEach(x=>{x.checked=true;x.dispatchEvent(new Event('change',{bubbles:true}))});return {count:boxes.length,selected:boxes.filter(x=>x.checked).length,ids:boxes.filter(x=>x.checked).map(x=>x.closest('.feedback-card')?.querySelector('[data-review-id]')?.dataset.reviewId)}})()`);
  check('工作台仅选中两条草稿',selection?.count===3&&selection?.selected===2,selection);
  const selectedReviewIds=selection.ids as string[],unselectedId=ids.find(id=>!selectedReviewIds.includes(id));
  await cdp.evaluate(`document.querySelector('#feedback-selection .feedback-primary').click()`);
  await waitFor('批次提交提示',()=>cdp!.evaluate(`document.querySelector('#feedback-message')?.textContent`),value=>String(value).includes('批次'));
  const privateList=await serviceCall('review_issue_list',{workspaceId,status:null,offset:0,controlKey:controlKeyForPrivate}) as any;
  const batchPage=await serviceCall('feedback_batch_list',{workspaceId,offset:0,controlKey:controlKeyForPrivate}) as any;
  check('只把两条已勾选草稿提交为批次',batchPage.items?.[0]?.count===2&&privateList.items.find((item:any)=>item.reviewId===unselectedId)?.status==='draft',{batch:batchPage.items?.[0],unselectedId});
  const batchId=batchPage.items[0].batchId,batch=await serviceCall('feedback_batch_get',{workspaceId,batchId,controlKey:controlKeyForPrivate}) as any;
  const selectedIssues=batch.items as any[],claimRequestA=`claim-a-${runId}`,claimRequestB=`claim-b-${runId}`;
  const claims=await Promise.allSettled([serviceCall('review_claim_batch',{workspaceId,batchId,requestId:claimRequestA}),serviceCall('review_claim_batch',{workspaceId,batchId,requestId:claimRequestB})]);
  const winners=claims.filter(result=>result.status==='fulfilled') as PromiseFulfilledResult<any>[];check('并发领取仅一个尝试成功',winners.length===1,claims.map(result=>result.status));
  const winnerIndex=claims.findIndex(result=>result.status==='fulfilled'),winnerRequest=winnerIndex===0?claimRequestA:claimRequestB,attempt=winners[0]!.value;
  const retried=await serviceCall('review_claim_batch',{workspaceId,batchId,requestId:winnerRequest}) as any;check('相同领取请求幂等返回同一尝试',retried.attemptId===attempt.attemptId,{attemptId:attempt.attemptId});
  const first=selectedIssues.find(item=>item.reviewId===selectedReviewIds[0])!,remainingId=selectedReviewIds[1],targetRevision=first.targetRevisionId;
  const htmlPath=path.join(copiedProject,...page.path.split('/')),before=await readFile(htmlPath),after=Buffer.concat([before,Buffer.from('\n<!-- D08 verified revision -->\n')]),afterHash=createHash('sha256').update(after).digest('hex');
  const submit={workspaceId,batchId,attemptId:attempt.attemptId,requestId:`report-${runId}`,items:[{reviewId:first.reviewId,result:'fixed',note:'修改了订单提交行为',targetCheck:{checkedRevisionId:attempt.baseRevisionId,evidenceRevisionId:first.draft.evidence.revisionId,targetRevisionId:targetRevision,outcome:'unique',rationale:'领取修订中唯一匹配稳定目标'},retestMethod:'重新提交订单表单并观察确认状态',changes:[{path:page.path,state:'present',sha256:afterHash}]}]};
  await serviceCall('review_submit_fix',{workspaceId,input:submit});
  await writeFile(htmlPath,after);
  await waitFor('修改产生新修订',async()=>{const page=await serviceCall('revision_list',{workspaceId,offset:0}) as any;return page},value=>value.latestRevisionId!==revisionId&&value.status?.state==='ready',90000);
  const updatedHistory=await serviceCall('revision_list',{workspaceId,offset:0}) as any;revisionId=updatedHistory.latestRevisionId;
  const issueAfterRevision=await serviceCall('review_issue_get',{workspaceId,reviewId:first.reviewId,controlKey:controlKeyForPrivate}) as any;
  check('真实文件变化匹配到新修订',issueAfterRevision.item.status==='readyForReview'&&issueAfterRevision.item.reviewRevisionId===revisionId,{status:issueAfterRevision.item.status,revisionId:issueAfterRevision.item.reviewRevisionId});
  const pngData=await cdp.evaluate(`window.stonemarkDesktop.getFeedbackEvidence(${JSON.stringify(first.reviewId)},${JSON.stringify(batchId)})`);
  check('工作台证据接口返回受限 PNG data URL',typeof pngData==='string'&&pngData.startsWith('data:image/png;base64,'),String(pngData).slice(0,40));
  await cdp.evaluate(`document.querySelector('[data-feedback-view="batches"]').click()`);
  await waitFor('批次列表',()=>cdp!.evaluate(`document.querySelectorAll('#feedback-items .feedback-card').length`),value=>value>=1);
  await cdp.evaluate(`document.querySelector('#feedback-items .feedback-card').click()`);
  await waitFor('批次详情',()=>cdp!.evaluate(`document.querySelector('#feedback-detail')?.textContent`),value=>String(value).includes(batchId));
  await cdp.evaluate(`window.confirm=()=>true;[...document.querySelectorAll('#feedback-detail button')].find(x=>x.textContent.includes('结束本次尝试'))?.click()`);
  await waitFor('结束原尝试',async()=>serviceCall('feedback_batch_get',{workspaceId,batchId,controlKey:controlKeyForPrivate}) as Promise<any>,value=>value.attempt===null);
  await cdp.evaluate(`(()=>{document.querySelector('#feedback-message').textContent='';document.querySelector('#feedback-detail button.feedback-primary')?.click()})()`);
  await waitFor('工作台已完成继续操作',()=>cdp!.evaluate(`document.querySelector('#feedback-message')?.textContent`),value=>value==='已保存。',20000);
  const nextAttempt=await serviceCall('review_claim_batch',{workspaceId,batchId,requestId:`claim-next-${runId}`}) as any;
  check('同批续领只包含剩余问题',nextAttempt.itemIds?.length===1&&nextAttempt.itemIds[0]===remainingId,nextAttempt.itemIds);
  const late={...submit,attemptId:attempt.attemptId,requestId:`late-${runId}`};
  try{await serviceCall('review_submit_fix',{workspaceId,input:late});throw new Error('迟到回报被错误接受')}catch(error:any){check('旧尝试迟到回报被拒绝',error.code==='ATTEMPT_NOT_FOUND'||error.code==='ATTEMPT_FINISHED',error.code)}
  await cdp.evaluate(`document.querySelector('[data-feedback-view="issues"]').click()`);
  await waitFor('已复验问题列表',()=>cdp!.evaluate(`Boolean([...document.querySelectorAll('#feedback-items button[data-review-id]')].some(b=>b.dataset.reviewId===${JSON.stringify(first.reviewId)}))`),Boolean);
  await cdp.evaluate(`(()=>{const item=[...document.querySelectorAll('#feedback-items button[data-review-id]')].find(b=>b.dataset.reviewId===${JSON.stringify(first.reviewId)});item?.click()})()`);
  await waitFor('待复验详情',()=>cdp!.evaluate(`document.querySelector('#feedback-detail')?.textContent`),value=>String(value).includes('匹配复验修订'));
  const detail=await cdp.evaluate(`(()=>({text:document.querySelector('#feedback-detail')?.textContent,image:document.querySelector('#feedback-detail img')?.src,status:document.querySelector('#feedback-detail')?.textContent?.includes('待复验')}))()`);
  check('待复验显示原修订、新修订与原截图',detail.status&&detail.text.includes('证据修订 R1')&&detail.text.includes(`匹配复验修订：${revisionId}`)&&detail.image?.startsWith('data:image/png;base64,'),detail);
  await cdp.evaluate(`(()=>{const box=document.querySelector('#feedback-detail textarea[aria-label="验收说明"]');if(box)box.value='人工确认修复有效';[...document.querySelectorAll('#feedback-detail button')].find(b=>b.textContent==='通过')?.click()})()`);
  const passed=await waitFor('人工通过结果',async()=>serviceCall('review_issue_get',{workspaceId,reviewId:first.reviewId,controlKey:controlKeyForPrivate}) as Promise<any>,value=>value.item.status==='passed');
  check('人工通过状态及理由持久化',passed.item.status==='passed'&&passed.history.some((event:any)=>event.message==='人工确认修复有效'),{status:passed.item.status,history:passed.history.at(-1)});
  const commentText='D08 联合验收评论已持久化';
  await cdp.evaluate(`(()=>{document.querySelector('#feedback-message').textContent='';const box=document.querySelector('#feedback-detail textarea[aria-label="问题评论"]');box.value=${JSON.stringify(commentText)};[...document.querySelectorAll('#feedback-detail button')].find(button=>button.textContent==='添加评论')?.click()})()`);
  await waitFor('评论保存完成',()=>cdp!.evaluate(`document.querySelector('#feedback-message')?.textContent`),value=>value==='已保存。');
  const commented=await serviceCall('review_issue_get',{workspaceId,reviewId:first.reviewId,controlKey:controlKeyForPrivate}) as any;
  check('工作台评论写入历史',commented.history.some((event:any)=>event.kind==='comment'&&event.message===commentText),commented.history.at(-1));
  await cdp.evaluate(`document.querySelector('#feedback-close').click()`);
  await waitFor('问题对话框关闭',()=>cdp!.evaluate(`document.querySelector('#feedback-panel')?.open===false`),Boolean);
  await cdp.evaluate(`document.querySelector('#feedback-issues-open').click()`);
  await waitFor('重新打开问题列表',()=>cdp!.evaluate(`document.querySelector('#feedback-panel')?.open===true`),Boolean);
  await waitFor('已通过问题重现',()=>cdp!.evaluate(`Boolean([...document.querySelectorAll('#feedback-items button[data-review-id]')].some(button=>button.dataset.reviewId===${JSON.stringify(first.reviewId)}))`),Boolean);
  await cdp.evaluate(`(()=>[...document.querySelectorAll('#feedback-items button[data-review-id]')].find(button=>button.dataset.reviewId===${JSON.stringify(first.reviewId)})?.click())()`);
  await waitFor('重新打开详情显示评论',()=>cdp!.evaluate(`document.querySelector('#feedback-detail')?.textContent`),value=>String(value).includes(commentText));
  check('关闭后重开仍显示通过问题与评论',true,first.reviewId);
  evidence.batchId=batchId;evidence.revisionId=revisionId;evidence.attemptId=attempt.attemptId;
  const screenshot=await cdp.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const screenshotPath=path.join(runRoot,'d08-workbench.png');await writeFile(screenshotPath,Buffer.from(screenshot.data,'base64'));evidence.screenshots.push(screenshotPath);
  check('工作台截图已保存',(await stat(screenshotPath)).size>1000,screenshotPath);
}

try{
  await main();evidence.status='passed';
}catch(error){evidence.status='failed';evidence.error=error instanceof Error?error.stack??error.message:String(error);evidence.desktopOutput=(desktop as any)?.captured?.();evidence.serviceOutput=(service as any)?.captured?.();process.exitCode=1;}
finally{
  const activeCdp=cdp as Cdp|null;if(activeCdp)activeCdp.close();await stopOwned(desktop);await stopOwned(service);
  if(artifactPrepared){const output=path.join(runRoot,'verification.json');await writeFile(output,JSON.stringify(evidence,null,2),'utf8');process.stdout.write(`${JSON.stringify(evidence,null,2)}\nD08 验收记录：${output}\n`);}else process.stdout.write(`${JSON.stringify(evidence,null,2)}\n`);
}
