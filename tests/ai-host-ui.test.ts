import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {prepareAppDirectory} from '../scripts/prepare-app-directory.mjs';

const source=readFileSync('src/desktop/ai-host-panel.js','utf8');
const shell=readFileSync('src/desktop/shell.html','utf8');
const packageScript=readFileSync('scripts/package-win.mjs','utf8');
const stagingScript=readFileSync('scripts/prepare-app-directory.mjs','utf8');

class FakeElement {
  id:string; value=''; textContent=''; hidden=false; disabled=false; className=''; classList={add:(_:string)=>{}};
  children:FakeElement[]=[]; listeners=new Map<string,Function[]>(); type=''; options:FakeElement[]=[]; dataset:Record<string,string>={};
  constructor(id=''){this.id=id}
  addEventListener(name:string,callback:Function){this.listeners.set(name,[...(this.listeners.get(name)||[]),callback])}
  async fire(name:string){for(const cb of this.listeners.get(name)||[]) await cb({target:this})}
  append(...items:FakeElement[]){this.children.push(...items);if(this.id==='ai-batch')this.options=this.children}
  replaceChildren(...items:FakeElement[]){this.children=[...items];if(this.id==='ai-batch')this.options=this.children}
  querySelectorAll(selector:string):FakeElement[]{return selector==='button'?this.children.flatMap(child=>child.type==='button'?[child]:child.querySelectorAll('button')):[]}
  setAttribute(){}
}
class FakeOption extends FakeElement { constructor(text:string,value:string){super();this.textContent=text;this.value=value} }

function createController(apiOverrides:Record<string,any>={}){
  const ids=[...shell.matchAll(/id="([^"]+)"/g)].map(match=>match[1]);
  const nodes=new Map(ids.map(id=>[id,new FakeElement(id)]));
  const context={workspaceId:'ws-a'};
  const stateListeners:Function[]=[];
  const api={
    onAIHostState:(listener:Function)=>{stateListeners.push(listener);return()=>{const i=stateListeners.indexOf(listener);if(i>=0)stateListeners.splice(i,1)}}, listFeedbackBatches:async(offset:number)=>({workspaceId:context.workspaceId,items:offset===0?[]:[],nextOffset:null}),
    getFeedbackBatch:async(batchId:string)=>({workspaceId:context.workspaceId,batchId,host:'dsh',items:[]}),
    getAIHostConfiguration:async(host:string)=>({workspaceId:context.workspaceId,configuration:{host,command:null,args:[],provider:'provider',model:'model',version:2},discovery:{available:true,command:'node',args:[]}}),
    saveAIHostConfiguration:async(input:any)=>({...input.configuration,version:3}),
    listAIHostRuns:async()=>({workspaceId:context.workspaceId,items:[],nextOffset:null}),
    getAIHostRun:async()=>null,startAIHostRun:async(input:any)=>({workspaceId:context.workspaceId,created:true,run:{runId:'run-new',workspaceId:context.workspaceId,batchId:input.batchId,host:'dsh',status:'running',sessionId:'session',version:1}}),
    stopAIHostRun:async()=>null,respondAIHostApproval:async()=>null,confirmUnknownAIHostRunExit:async()=>null,
    ...apiOverrides,
  };
  const windowListeners=new Map<string,Function[]>();
  const win:any={stonemarkDesktop:api,stonemarkFlowContext:()=>({kind:'workspace',workspaceId:context.workspaceId}),addEventListener:(name:string,callback:Function)=>windowListeners.set(name,[...(windowListeners.get(name)||[]),callback])};
  runInNewContext(source,{window:win,document:{getElementById:(id:string)=>nodes.get(id)||new FakeElement(id),createElement:()=>new FakeElement()},Option:FakeOption,crypto:{randomUUID:()=>`request-${Math.random()}`},setInterval:()=>1,clearInterval:()=>{},confirm:()=>true,Map,Set,Promise,console});
  return {window:win,nodes,api,context,emit:(event:any)=>stateListeners.forEach(listener=>listener(event)),listenerCount:()=>stateListeners.length,unload:()=>windowListeners.get('beforeunload')?.forEach(callback=>callback())};
}

function loadHelpers(){
  const names=['aiRequestIdentity','aiStateIsCurrent','aiMayConfirmExit','aiStopTarget','aiMayReplaceConfiguration','aiConfigurationRequestMatches'];
  const helpers=names.map(name=>{
    const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const match=source.match(new RegExp(`^function ${escaped}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm'));
    assert.ok(match,`未找到真实 UI 辅助函数 ${name}`);
    return match[0];
  }).join('\n');
  const context:Record<string,unknown>={};
  runInNewContext(`${helpers}\nglobalThis.result={${names.join(',')}};`,context);
  return (context as typeof context & {result:Record<string,(...args:any[])=>any>}).result;
}

test('未收到启动回包时同一批次与续接请求复用幂等身份',()=>{
  const {aiRequestIdentity}=loadHelpers();
  const pending=aiRequestIdentity('ws-a','batch-a','codex',undefined);
  assert.equal(pending,aiRequestIdentity('ws-a','batch-a','codex',undefined));
  assert.notEqual(pending,aiRequestIdentity('ws-a','batch-b','codex',undefined));
  assert.notEqual(pending,aiRequestIdentity('ws-a','batch-a','dsh',undefined));
  assert.notEqual(pending,aiRequestIdentity('ws-a','batch-a','codex','run-old'));
});

test('旧工作区、旧 run 版本和旧宿主配置回包不能覆盖当前状态',()=>{
  const {aiStateIsCurrent,aiConfigurationRequestMatches}=loadHelpers();
  const event={workspaceId:'ws-a',run:{workspaceId:'ws-a',runId:'run-a',version:3}};
  assert.equal(aiStateIsCurrent(event,{workspaceId:'ws-a',runId:'run-a',version:2}),true);
  assert.equal(aiStateIsCurrent(event,{workspaceId:'ws-b'}),false);
  assert.equal(aiStateIsCurrent(event,{workspaceId:'ws-a',runId:'run-b'}),false);
  assert.equal(aiStateIsCurrent({...event,run:{...event.run,version:1}},{workspaceId:'ws-a',runId:'run-a',version:2}),false);
  assert.equal(aiConfigurationRequestMatches({generation:4,workspaceId:'ws-a',host:'codex'},{generation:4,workspaceId:'ws-a',host:'codex'}),true);
  assert.equal(aiConfigurationRequestMatches({generation:4,workspaceId:'ws-a',host:'codex'},{generation:5,workspaceId:'ws-a',host:'codex'}),false);
  assert.equal(aiConfigurationRequestMatches({generation:4,workspaceId:'ws-a',host:'codex'},{generation:4,workspaceId:'ws-a',host:'dsh'}),false);
});

test('未知且非owned任务必须显式确认；CAS失败时保留脏配置',()=>{
  const {aiMayConfirmExit,aiMayReplaceConfiguration}=loadHelpers();
  assert.equal(aiMayConfirmExit({status:'unknown'},false),true);
  assert.equal(aiMayConfirmExit({status:'unknown'},true),false);
  assert.equal(aiMayConfirmExit({status:'running'},false),true);
  assert.equal(aiMayReplaceConfiguration(true),false);
  assert.equal(aiMayReplaceConfiguration(false),true);
  assert.match(source,/保存失败：\$\{error\.message\}。输入仍保留/);
});

test('查看历史不改变停止目标，starting任务也能停止',()=>{
  const {aiStopTarget}=loadHelpers();
  const active={runId:'run-live',status:'starting'};
  const viewedHistory={runId:'run-old',status:'failed'};
  assert.equal(viewedHistory.runId,'run-old');
  assert.equal(aiStopTarget(active,true),'run-live');
  assert.equal(aiStopTarget({runId:'run-unknown',status:'unknown'},true),'run-unknown');
  assert.equal(aiStopTarget(active,false),null);
});

test('D12控件均有唯一DOM节点，脚本在DOM后只加载一次并纳入Windows包',async()=>{
  for (const [,id] of source.matchAll(/\$\('([^']+)'\)/g)) {
    assert.equal((shell.match(new RegExp(`id="${id}"`,'g'))||[]).length,1,`DOM ID ${id} 应唯一存在`);
  }
  assert.equal((shell.match(/<script src="\.\/ai-host-panel\.js"><\/script>/g)||[]).length,1);
  assert.ok(shell.indexOf('id="ai-run-more"')<shell.indexOf('<script src="./ai-host-panel.js"></script>'));
  assert.ok(shell.indexOf('<script src="./ai-host-panel.js"></script>')<shell.indexOf('<script src="./renderer.js"></script>'));
  assert.match(packageScript,/prepareAppDirectory\(root,\s*appDir\)/);
  assert.match(packageScript,/prepare-app-directory\.mjs/);
  const listMatch=stagingScript.match(/const desktopAssets = \[([\s\S]*?)\];/);
  assert.ok(listMatch,'共享应用暂存器应声明桌面资源清单');
  const assets=[...listMatch[1].matchAll(/'([^']+)'/g)].map(match=>match[1]);
  assert.ok(assets.includes('ai-host-panel.js'),'共享桌面资源清单应包含AI宿主管理脚本');

  const root=await mkdtemp(path.join(os.tmpdir(),'stonemark-ai-host-staging-'));
  const appDirectory=path.join(root,'output','resources','app');
  try {
    for(const file of assets){
      const source=path.join(root,'src','desktop',file);
      await mkdir(path.dirname(source),{recursive:true});
      await writeFile(source,`fixture:${file}`);
    }
    for(const file of ['styles/app.css','styles/workbench.css','ui/dom.js','ui/components.js','ui/icons.js',
      'views/workbench.js','views/annotate.js','views/present.js','views/states.js']){
      const source=path.join(root,'src','desktop',file);
      await mkdir(path.dirname(source),{recursive:true});
      await writeFile(source,`fixture:${file}`);
    }
    for(const directory of ['dist','samples/orders-r17','samples/orders-r18','assets/branding','assets/runtimes',
      'node_modules/@modelcontextprotocol','node_modules/zod','node_modules/yauzl','node_modules/yazl',
      'node_modules/buffer-crc32','node_modules/pend']){
      const source=path.join(root,directory);
      await mkdir(source,{recursive:true});
      await writeFile(path.join(source,'fixture.txt'),directory);
    }
    await writeFile(path.join(root,'package.json'),JSON.stringify({name:'stonemark-desktop',productName:'StoneMark',version:'0.2.0',dependencies:{}}));
    await prepareAppDirectory(root,appDirectory);
    assert.equal(await readFile(path.join(appDirectory,'src','desktop','ai-host-panel.js'),'utf8'),'fixture:ai-host-panel.js');
    for(const file of assets) assert.equal(await readFile(path.join(appDirectory,'src','desktop',file),'utf8'),`fixture:${file}`);
    for(const file of ['styles/app.css','styles/workbench.css','ui/dom.js','ui/components.js','ui/icons.js',
      'views/workbench.js','views/annotate.js','views/present.js','views/states.js']) assert.equal(await readFile(path.join(appDirectory,'src','desktop',file),'utf8'),`fixture:${file}`);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});

test('真实控制器打开第51个批次时采用批次DSH宿主配置并向同批次启动',async()=>{
  const calls:any={configs:[],starts:[],batchLookups:[]};
  const harness=createController({
    listFeedbackBatches:async(offset:number)=>({workspaceId:'ws-a',items:offset===0?Array.from({length:50},(_,i)=>({batchId:`batch-${i}`,host:'codex',count:1})):offset===50?[{batchId:'batch-50',host:'claude-code',count:2}]:[],nextOffset:offset===0?50:null}),
    getFeedbackBatch:async(batchId:string)=>{calls.batchLookups.push(batchId);return {workspaceId:'ws-a',batchId,host:'dsh',items:[]}},
    getAIHostConfiguration:async(host:string)=>{calls.configs.push(host);return {workspaceId:'ws-a',configuration:{host,command:null,args:[],provider:'p',model:'m',version:1},discovery:{available:true}}},
    startAIHostRun:async(input:any)=>{calls.starts.push(input);return {workspaceId:'ws-a',created:true,run:{runId:'run-1',workspaceId:'ws-a',batchId:input.batchId,host:'dsh',status:'running',sessionId:'s1',version:1}}},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-51'});
  assert.equal(harness.nodes.get('ai-batch')?.value,'batch-51');
  assert.equal(harness.nodes.get('ai-host')?.value,'dsh');
  assert.deepEqual(calls.configs,['dsh']);
  await harness.nodes.get('ai-start')?.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.starts[0].batchId,'batch-51');
  assert.ok(calls.starts[0].requestId);
  await harness.nodes.get('ai-batch-more')?.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-batch')?.options.length,53);
});

test('真实控制器按工作区隔离未完成配置并在保存回包后保留新编辑',async()=>{
  let finishSave:(value:any)=>void=()=>{};
  let harness:any;
  harness=createController({
    saveAIHostConfiguration:()=>new Promise(resolve=>{finishSave=resolve}),
    getAIHostConfiguration:async(host:string)=>({workspaceId:harness?.context.workspaceId,configuration:{host,command:`server-${harness?.context.workspaceId}`,args:[],provider:'p',model:'m',version:2},discovery:{available:true}}),
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a'});
  const args=harness.nodes.get('ai-args')!;
  args.value='['; await args.fire('input');
  harness.nodes.get('ai-host')!.value='claude-code'; await harness.nodes.get('ai-host')!.fire('change');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-provider')?.hidden,true);
  assert.match(harness.nodes.get('ai-provider-note')?.textContent||'',/沿用 Claude Code 设置/);
  assert.notEqual(harness.nodes.get('ai-args')?.value,'[');
  harness.nodes.get('ai-host')!.value='codex'; await harness.nodes.get('ai-host')!.fire('change');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-args')?.value,'[','未完成JSON应按宿主缓存原始输入');
  harness.context.workspaceId='ws-b';
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-b'});
  assert.ok(harness.nodes.get('ai-command')?.value.includes('ws-b'));
  harness.context.workspaceId='ws-a';
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a'});
  harness.nodes.get('ai-args')!.value='[]'; await harness.nodes.get('ai-args')!.fire('input');
  harness.nodes.get('ai-command')!.value='saved-snapshot'; await harness.nodes.get('ai-config-save')!.fire('click');
  await Promise.resolve();
  harness.nodes.get('ai-command')!.value='newer-edit'; await harness.nodes.get('ai-command')!.fire('input');
  finishSave({version:3}); await new Promise(resolve=>setImmediate(resolve));
  assert.match(harness.nodes.get('ai-config-message')?.textContent||'',/后续修改仍未保存/);
  await harness.nodes.get('ai-config-reload')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-command')?.value,'server-ws-a','明确刷新应清掉草稿并采用服务端配置');
});

test('查看历史不改变真实活动任务的审批与停止目标',async()=>{
  const calls:any={approval:null,stop:null,list:0};
  const live={runId:'live',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',sessionId:'s-live',version:2};
  const old={runId:'old',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'failed',sessionId:'s-old',version:4};
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async()=>{calls.list++;return {workspaceId:'ws-a',items:[live,old],nextOffset:null}},
    getAIHostRun:async(id:string)=>id==='live'?{workspaceId:'ws-a',run:live,owned:true,approval:{approvalId:'approval-live',runId:'live',title:'一次性授权',detail:'读取页面',canAllow:true}}:{workspaceId:'ws-a',run:old,owned:false,approval:null},
    respondAIHostApproval:async(input:any)=>{calls.approval=input;return {workspaceId:'ws-a',run:live,owned:true,approval:null}},
    stopAIHostRun:async(id:string)=>{calls.stop=id;return {workspaceId:'ws-a',run:{...live,status:'stopping',version:3},owned:true,approval:null}},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  assert.equal(harness.nodes.get('ai-stop')?.hidden,false);
  assert.equal(harness.nodes.get('ai-approval')?.hidden,false);
  assert.equal(calls.list,2);
  assert.equal(harness.nodes.get('ai-run-history')?.children.length,2,`history length; list calls=${calls.list}; message=${harness.nodes.get('ai-run-message')?.textContent}`);
  await harness.nodes.get('ai-run-history')!.children[1].fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(harness.nodes.get('ai-run-view')?.children[0]?.textContent||'',/失败/);
  await harness.nodes.get('ai-approval')!.children[2].children[0].fire('click');
  assert.equal(calls.approval.runId,'live');
  await harness.nodes.get('ai-stop')!.fire('click');
  assert.equal(calls.stop,'live');
});

test('真实启动请求切批次后旧回包不会覆盖新任务或重新卡住忙碌状态',async()=>{
  const pending:Array<{input:any,finish:(value:any)=>void}>=[];
  const harness=createController({
    listFeedbackBatches:async(offset:number)=>({workspaceId:'ws-a',items:offset===0?[{batchId:'batch-a',host:'dsh',count:1},{batchId:'batch-b',host:'codex',count:1}]:[],nextOffset:null}),
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:batchId==='batch-a'?'dsh':'codex',items:[]}),
    listAIHostRuns:async()=>({workspaceId:'ws-a',items:[],nextOffset:null}),
    startAIHostRun:(input:any)=>new Promise(resolve=>pending.push({input,finish:resolve})),
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  await harness.nodes.get('ai-start')!.fire('click');
  harness.nodes.get('ai-batch')!.value='batch-b'; await harness.nodes.get('ai-batch')!.fire('change');
  await harness.nodes.get('ai-start')!.fire('click');
  assert.equal(pending.length,2);
  pending[0].finish({workspaceId:'ws-a',created:true,run:{runId:'old-run',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:1}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-start')?.disabled,true,'旧finally不得解除新操作忙碌态');
  pending[1].finish({workspaceId:'ws-a',created:true,run:{runId:'new-run',workspaceId:'ws-a',batchId:'batch-b',host:'codex',status:'running',version:1}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(harness.nodes.get('ai-current-run')?.children[0]?.textContent||'',/batch-b/);
  assert.equal(harness.nodes.get('ai-start')?.disabled,true,'活动任务期间启动仍受控');
});

test('真实控制器恢复非owned数据库运行态并要求显式确认；历史可追加分页',async()=>{
  const calls:any={confirm:[],offsets:[]};
  const unknown={runId:'orphan',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:1,sessionId:'old-session'};
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async(input:any)=>{calls.offsets.push(input.offset);return {workspaceId:'ws-a',items:input.offset===0?[unknown]:[{...unknown,runId:'older',status:'failed'}],nextOffset:input.offset===0?50:null}},
    getAIHostRun:async()=>({workspaceId:'ws-a',run:unknown,owned:false,approval:null}),
    confirmUnknownAIHostRunExit:async(id:string)=>{calls.confirm.push(id);return {workspaceId:'ws-a',run:{...unknown,status:'stopped',version:2},owned:false,approval:null}},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  assert.equal(harness.nodes.get('ai-confirm-exit')?.hidden,false);
  assert.equal(harness.nodes.get('ai-current-run')?.children[0]?.textContent.includes('状态未知'),true);
  await harness.nodes.get('ai-run-more')!.fire('click'); await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.offsets,[0,0,0,50]);
  await harness.nodes.get('ai-confirm-exit')!.fire('click');
  assert.deepEqual(calls.confirm,['orphan']);
  harness.window.stonemarkAIHost.close();
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  assert.equal(harness.nodes.get('ai-confirm-exit')?.hidden,false,'重开后应重新核对并恢复未受控任务');
});

test('历史请求失效后切工作区会清loading并允许新列表加载',async()=>{
  let releaseOld:(value:any)=>void=()=>{}; let calls=0;
  const harness=createController({
    listAIHostRuns:()=>{calls++;if(calls===1)return new Promise(resolve=>{releaseOld=resolve});return Promise.resolve({workspaceId:harness.context.workspaceId,items:[],nextOffset:null})},
    getAIHostConfiguration:async(host:string)=>({workspaceId:harness.context.workspaceId,configuration:{host,command:null,args:[],provider:null,model:null,version:1},discovery:{available:false}}),
  });
  const openingOld=harness.window.stonemarkAIHost.open({workspaceId:'ws-a'});
  await new Promise(resolve=>setImmediate(resolve));
  harness.window.stonemarkAIHost.close(); harness.context.workspaceId='ws-b';
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-b'});
  assert.ok(calls>=2,'新工作区必须可以发起新的列表请求');
  releaseOld({workspaceId:'ws-a',items:[{runId:'old'}],nextOffset:null});
  await openingOld; await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-run-history')?.children.length,0,'旧工作区回包不能回写新列表');
});

test('workspace级活动任务跨批次筛选仍显示并控制正确任务',async()=>{
  const calls:any={stop:null};
  const active={runId:'active-a',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:2,sessionId:'s'};
  const harness=createController({
    listFeedbackBatches:async()=>({workspaceId:'ws-a',items:[{batchId:'batch-a',host:'dsh',count:1},{batchId:'batch-b',host:'codex',count:1}],nextOffset:null}),
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'codex',items:[]}),
    listAIHostRuns:async(input:any)=>({workspaceId:'ws-a',items:input.batchId==='batch-b'?[]:[active],nextOffset:null}),
    getAIHostRun:async()=>({workspaceId:'ws-a',run:active,owned:true,approval:null}),
    stopAIHostRun:async(id:string)=>{calls.stop=id;return {workspaceId:'ws-a',run:{...active,status:'stopping',version:3},owned:true,approval:null}},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-b'});
  assert.match(harness.nodes.get('ai-current-run')?.children[0]?.textContent||'',/batch-a/);
  await harness.nodes.get('ai-stop')!.fire('click');
  assert.equal(calls.stop,'active-a');
});

test('真实控制器unknown owned仍可停止，非owned unknown只提供显式确认',async()=>{
  const calls:string[]=[];
  const unknown={runId:'owned-unknown',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'unknown',version:2,sessionId:'s-live'};
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async()=>({workspaceId:'ws-a',items:[unknown],nextOffset:null}),
    getAIHostRun:async()=>({workspaceId:'ws-a',run:unknown,owned:true,approval:null}),
    stopAIHostRun:async(id:string)=>{calls.push(id);return {workspaceId:'ws-a',run:{...unknown,status:'stopping',version:3},owned:true,approval:null}},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  assert.equal(harness.nodes.get('ai-stop')?.hidden,false);
  assert.equal(harness.nodes.get('ai-confirm-exit')?.hidden,true);
  await harness.nodes.get('ai-stop')!.fire('click');
  assert.deepEqual(calls,['owned-unknown']);
});

test('旧活动任务终态后控制器接管列表中的新活动任务',async()=>{
  const old={runId:'old-live',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:2,sessionId:'s-old'};
  const newer={runId:'new-live',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:1,sessionId:'s-new'};
  let phase=0;
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async()=>({workspaceId:'ws-a',items:phase===0?[old]:[{...old,status:'failed'},newer],nextOffset:null}),
    getAIHostRun:async(id:string)=>id==='old-live'?{workspaceId:'ws-a',run:phase===0?old:{...old,status:'failed'},owned:true,approval:null}:{workspaceId:'ws-a',run:newer,owned:true,approval:null},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  assert.match(harness.nodes.get('ai-current-run')?.children[1]?.textContent||'',/old-live/);
  phase=1;
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  assert.match(harness.nodes.get('ai-current-run')?.children[1]?.textContent||'',/new-live/);
  assert.equal(harness.nodes.get('ai-stop')?.hidden,false);
});

test('真实配置控制器忽略切宿主前的延迟回包',async()=>{
  let finishOld:(value:any)=>void=()=>{};
  const harness=createController({
    getAIHostConfiguration:(host:string)=>host==='codex'?new Promise(resolve=>{finishOld=resolve}):Promise.resolve({workspaceId:'ws-a',configuration:{host,command:'claude-path',args:['--stdio'],provider:'p',model:'m',version:4},discovery:{available:true}}),
  });
  const opening=harness.window.stonemarkAIHost.open({workspaceId:'ws-a'});
  await new Promise(resolve=>setImmediate(resolve));
  harness.nodes.get('ai-host')!.value='claude-code'; await harness.nodes.get('ai-host')!.fire('change');
  assert.equal(harness.nodes.get('ai-command')?.value,'','切换宿主后应立即清空旧宿主字段');
  await new Promise(resolve=>setImmediate(resolve));
  finishOld({workspaceId:'ws-a',configuration:{host:'codex',command:'stale-path',args:[],version:2},discovery:{available:true}});
  await opening; await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-command')?.value,'claude-path');
});

test('启动失败重试沿用原requestId',async()=>{
  const ids:string[]=[]; let attempt=0;
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    startAIHostRun:(input:any)=>{ids.push(input.requestId);attempt++;return attempt===1?Promise.reject(new Error('暂时失败')):Promise.resolve({workspaceId:'ws-a',created:true,run:{runId:'retry-run',workspaceId:'ws-a',batchId:input.batchId,host:'dsh',status:'running',sessionId:'s',version:1}})},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  await harness.nodes.get('ai-start')!.fire('click'); await new Promise(resolve=>setImmediate(resolve));
  await harness.nodes.get('ai-start')!.fire('click'); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ids.length,2); assert.equal(ids[0],ids[1]);
});

test('created=false启动回包通过get确认owned状态且不会显示停止按钮',async()=>{
  let stopCalls=0,confirmCalls=0;
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    startAIHostRun:async(input:any)=>({workspaceId:'ws-a',created:false,run:{runId:'existing',workspaceId:'ws-a',batchId:input.batchId,host:'dsh',status:'running',version:2,sessionId:'s'}}),
    getAIHostRun:async()=>({workspaceId:'ws-a',run:{runId:'existing',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:2,sessionId:'s'},owned:false,approval:null}),
    stopAIHostRun:async()=>{stopCalls++;return null},confirmUnknownAIHostRunExit:async()=>{confirmCalls++;return {workspaceId:'ws-a',run:{runId:'existing',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'stopped',version:3,sessionId:'s'},owned:false,approval:null}},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  await harness.nodes.get('ai-start')!.fire('click'); await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-stop')?.hidden,true);
  assert.equal(harness.nodes.get('ai-confirm-exit')?.hidden,false);
  assert.match(harness.nodes.get('ai-current-run')?.children[0]?.textContent||'',/状态未知/);
  await harness.nodes.get('ai-confirm-exit')!.fire('click');
  assert.equal(confirmCalls,1); assert.equal(stopCalls,0);
});

test('延迟start旧版本不能覆盖较新waitingApproval或复活terminal run',async()=>{
  const runId='deferred-run'; let release:(value:any)=>void=()=>{};
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async()=>({workspaceId:'ws-a',items:[],nextOffset:null}),
    getAIHostRun:async()=>({workspaceId:'ws-a',run:{runId,workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'waitingApproval',version:5,sessionId:'s'},owned:true,approval:{runId,approvalId:'approval-new',title:'授权',detail:'详情',canAllow:true}}),
    startAIHostRun:async()=>new Promise(resolve=>{release=resolve}),
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  await harness.nodes.get('ai-start')!.fire('click');
  harness.emit({workspaceId:'ws-a',run:{runId,workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'waitingApproval',version:5,sessionId:'s'},owned:true,approval:{runId,approvalId:'approval-new',title:'授权',detail:'详情',canAllow:true}});
  release({workspaceId:'ws-a',created:true,run:{runId,workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'running',version:3,sessionId:'s'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(harness.nodes.get('ai-current-run')?.children[0]?.textContent||'',/等待授权/);
  assert.equal(harness.nodes.get('ai-approval')?.hidden,false);
  harness.emit({workspaceId:'ws-a',run:{runId,workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'succeeded',version:6,sessionId:'s'},owned:true,approval:null});
  assert.equal(harness.nodes.get('ai-stop')?.hidden,true);
  assert.match(harness.nodes.get('ai-current-run')?.textContent||'',/暂无任务/);
});

test('终态推送先于旧start回包和旧列表轮询时不会复活已结束任务',async()=>{
  const runId='terminal-ledger-run'; let release:(value:any)=>void=()=>{}; let listCalls=0;
  const terminalRun={runId,workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'succeeded',version:5,sessionId:'s'};
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async()=>{
      listCalls++;
      return {workspaceId:'ws-a',items:listCalls===1?[]:[{...terminalRun,status:'running',version:2}],nextOffset:null};
    },
    getAIHostRun:async()=>({workspaceId:'ws-a',run:{...terminalRun,status:'running',version:2},owned:true,approval:{runId,approvalId:'stale-approval',title:'旧请求',detail:'旧详情',canAllow:true}}),
    startAIHostRun:async()=>new Promise(resolve=>{release=resolve}),
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  await harness.nodes.get('ai-start')!.fire('click');
  harness.emit({workspaceId:'ws-a',run:terminalRun,owned:true,approval:null});
  release({workspaceId:'ws-a',created:true,run:{...terminalRun,status:'running',version:1}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(harness.nodes.get('ai-stop')?.hidden,true,'终态后stop不可恢复');
  assert.equal(harness.nodes.get('ai-approval')?.hidden,true,'终态后审批不可恢复');
  assert.match(harness.nodes.get('ai-current-run')?.textContent||'',/暂无任务/);
});

test('旧审批按钮不能回应新审批，busy解除会更新原按钮禁用态且保留焦点节点',async()=>{
  let releaseApproval:(value:any)=>void=()=>{}; const calls:any[]=[];
  const run={runId:'approval-run',workspaceId:'ws-a',batchId:'batch-a',host:'dsh',status:'waitingApproval',version:2,sessionId:'s'};
  const approval1={runId:run.runId,approvalId:'approval-1',title:'读取文件',detail:'一次请求',canAllow:true};
  const approval2={runId:run.runId,approvalId:'approval-2',title:'写入文件',detail:'新请求',canAllow:true};
  const harness=createController({
    getFeedbackBatch:async(batchId:string)=>({workspaceId:'ws-a',batchId,host:'dsh',items:[]}),
    listAIHostRuns:async()=>({workspaceId:'ws-a',items:[run],nextOffset:null}),
    getAIHostRun:async()=>({workspaceId:'ws-a',run,owned:true,approval:approval1}),
    respondAIHostApproval:(input:any)=>{calls.push(input);return new Promise(resolve=>{releaseApproval=resolve})},
  });
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a',batchId:'batch-a'});
  const oldButton=harness.nodes.get('ai-approval')!.children[2].children[0];
  harness.emit({workspaceId:'ws-a',run:{...run,version:3},owned:true,approval:approval2});
  await oldButton.fire('click');
  assert.equal(calls.length,0,'旧审批引用不能回应新请求');
  const activeButton=harness.nodes.get('ai-approval')!.children[2].children[0];
  await activeButton.fire('click');
  assert.equal(calls[0].approvalId,'approval-2');
  assert.equal(activeButton.disabled,true);
  releaseApproval({workspaceId:'ws-a',run:{...run,version:3},owned:true,approval:approval2});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(activeButton.disabled,false,'busy解除后原按钮应恢复可用而非被重绘替换');
});

test('面板关闭与重开只保留一份状态订阅，页面销毁时解除订阅',async()=>{
  const harness=createController();
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a'});
  harness.window.stonemarkAIHost.close();
  await harness.window.stonemarkAIHost.open({workspaceId:'ws-a'});
  assert.equal(harness.listenerCount(),1);
  harness.unload();
  assert.equal(harness.listenerCount(),0);
});

class SettingsDomNode {
  nodeType = 1;
  tagName: string;
  parentNode: SettingsDomNode | null = null;
  childNodes: SettingsDomNode[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _text = '';
  id = '';
  name = '';
  type = '';
  value = '';
  title = '';
  placeholder = '';
  disabled = false;
  checked = false;
  selected = false;
  hidden = false;
  open = false;
  rows = 0;
  dataset: Record<string, string>;

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
      set: (_target, prop: string, val: string) => {
        this.attrs.set(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(val));
        return true;
      },
      deleteProperty: (_target, prop: string) => {
        this.attrs.delete(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });
  }

  get children(): SettingsDomNode[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean {
    let cur: SettingsDomNode | null = this;
    while (cur) { if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true; cur = cur.parentNode; }
    return false;
  }
  get className(): string { return this.attrs.get('class') || ''; }
  set className(value: string) { this.attrs.set('class', String(value || '')); }
  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      add: (...names: string[]) => { const s = getSet(); for (const n of names) if (n) s.add(n); this.className = [...s].join(' '); },
      remove: (...names: string[]) => { const s = getSet(); for (const n of names) s.delete(n); this.className = [...s].join(' '); },
      contains: (name: string) => getSet().has(name),
      toggle: (name: string, force?: boolean) => {
        const s = getSet();
        const next = force === undefined ? !s.has(name) : Boolean(force);
        if (next) s.add(name); else s.delete(name);
        this.className = [...s].join(' ');
        return next;
      },
    };
  }
  get textContent(): string {
    if (this.nodeType === 3) return this._text;
    if (!this.childNodes.length) return this._text;
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this._text = String(value ?? '');
    if (this.nodeType !== 3) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
    }
  }
  setAttribute(name: string, value: string) {
    const val = String(value);
    this.attrs.set(name, val);
    if (name === 'id') this.id = val;
    if (name === 'name') this.name = val;
    if (name === 'type') this.type = val;
    if (name === 'title') this.title = val;
  }
  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id;
    if (name === 'class') return this.className || null;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }
  removeAttribute(name: string) { this.attrs.delete(name); }
  append(...items: Array<SettingsDomNode | string | null | undefined>) {
    for (const item of items) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'string') {
        const txt = new SettingsDomNode('#TEXT', 3);
        txt._text = item;
        txt.parentNode = this;
        this.childNodes.push(txt);
      } else if (item.tagName === '#FRAGMENT') {
        for (const c of [...item.childNodes]) { c.parentNode = this; this.childNodes.push(c); }
        item.childNodes = [];
      } else {
        item.remove();
        item.parentNode = this;
        this.childNodes.push(item);
      }
    }
  }
  replaceChildren(...items: Array<SettingsDomNode | string | null | undefined>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.append(...items);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  addEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: any) => void) {
    const list = this.listeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: any) {
    const event = { type: ev?.type || '', target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    const propHandler = (this as any)[`on${event.type}`];
    if (typeof propHandler === 'function') propHandler(event);
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return true;
  }
  click() { if (!this.disabled) this.dispatchEvent({ type: 'click' }); }
  focus() {}
  matches(selector: string): boolean {
    for (const part of selector.split(',').map((s) => s.trim()).filter(Boolean)) {
      let rest = part;
      const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/);
      if (tagMatch) { if (this.tagName !== tagMatch[1].toUpperCase()) continue; rest = rest.slice(tagMatch[0].length); }
      const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
      if (idMatch) { if (this.id !== idMatch[1]) continue; rest = rest.replace(idMatch[0], ''); }
      let ok = true;
      for (const m of rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
        const val = this.getAttribute(m[1]);
        if (m[2] === undefined ? val === null : val !== m[2]) { ok = false; break; }
        rest = rest.replace(m[0], '');
      }
      if (!ok) continue;
      for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
        if (!this.classList.contains(m[1])) { ok = false; break; }
      }
      if (ok) return true;
    }
    return false;
  }
  querySelectorAll(selector: string): SettingsDomNode[] {
    const out: SettingsDomNode[] = [];
    const visit = (node: SettingsDomNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): SettingsDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

function installSettingsDomEnv() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLoc = globalThis.location;
  const prevHist = globalThis.history;
  const prevStorage = globalThis.localStorage;
  const prevHTML = globalThis.HTMLElement;
  const prevNode = globalThis.Node;

  const html = new SettingsDomNode('html');
  const body = new SettingsDomNode('body');
  const ui = new SettingsDomNode('div');
  ui.className = 'c-ui';
  const root = new SettingsDomNode('div');
  ui.append(root);
  body.append(ui);
  html.append(body);

  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, String(v)); },
    removeItem: (k: string) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };
  const winListeners = new Map<string, Array<(ev: any) => void>>();
  const locationObj = { hash: '#/settings?tab=ai', pathname: '/shell.html', search: '' };
  const historyObj = { state: {}, length: 1, pushState() {}, replaceState() {}, back() {} };

  const doc: any = {
    documentElement: html,
    body,
    createElement: (tag: string) => new SettingsDomNode(tag),
    createElementNS: (_ns: string, tag: string) => new SettingsDomNode(tag),
    createTextNode: (text: string) => { const n = new SettingsDomNode('#TEXT', 3); n._text = text; return n; },
    createDocumentFragment: () => new SettingsDomNode('#FRAGMENT'),
    querySelector: (sel: string) => html.querySelector(sel),
    querySelectorAll: (sel: string) => html.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win: any = {
    document: doc,
    location: locationObj,
    history: historyObj,
    localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (ev: any) => void) => {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      const list = winListeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent: (ev: any) => {
      for (const fn of [...(winListeners.get(ev?.type) || [])]) fn(ev);
      return true;
    },
    stonemarkDesktop: { platform: 'darwin' },
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = locationObj as any;
  globalThis.history = historyObj as any;
  globalThis.localStorage = storage as any;
  globalThis.HTMLElement = SettingsDomNode as any;
  globalThis.Node = SettingsDomNode as any;

  return {
    root,
    win,
    storageMap,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.location = prevLoc;
      globalThis.history = prevHist;
      globalThis.localStorage = prevStorage;
      globalThis.HTMLElement = prevHTML;
      globalThis.Node = prevNode;
    },
  };
}

const flushUi = (n = 6) => new Promise<void>((resolve) => {
  let left = n;
  const step = () => { if (--left <= 0) resolve(); else setTimeout(step, 0); };
  step();
});

test('设置页 AI 接入：Antigravity 路径提示更正为 ~/.gemini/config/mcp_config.json 并说明自动同步', async () => {
  const env = installSettingsDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'workspace', workspaceId: 'ws-agy' }, workspaceId: 'ws-agy' }),
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      getAppPreferences: async () => ({ defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: 'antigravity', startupPage: 'home', defaultExportDir: null }),
      handoffSetup: async () => ({ content: '{"mcpServers":{"stonemark":{}}}' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true, resolvedPath: '/usr/local/bin/agy' },
      }),
    };

    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    await mountSettings(env.root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams('tab=ai'),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await flushUi(8);

    const text = env.root.textContent;
    assert.match(text, /~\/\.gemini\/config\/mcp_config\.json/u);
    assert.doesNotMatch(text, /~\/\.gemini\/antigravity\/mcp_config\.json/u);
    assert.match(text, /自动同步/u);
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('设置页 AI 接入：工作区配置为空时自动将 localStorage 本机预配同步到项目数据库并更新版本', async () => {
  const env = installSettingsDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    env.storageMap.set('stonemark.aiHostPreconfig.dsh', JSON.stringify({
      host: 'dsh',
      command: '/usr/local/bin/dsh',
      args: ['--profile', 'work'],
      provider: 'deepseek',
      model: 'deepseek-reasoner',
    }));
    const saveCalls: any[] = [];
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'workspace', workspaceId: 'ws-sync' }, workspaceId: 'ws-sync' }),
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      getAppPreferences: async () => ({ defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: 'dsh', startupPage: 'home', defaultExportDir: null }),
      handoffSetup: async () => ({ content: '[]' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true, resolvedPath: '/usr/local/bin/dsh' },
      }),
      saveAIHostConfiguration: async (input: any) => {
        saveCalls.push(input);
        return { ...input.configuration, version: saveCalls.length === 1 ? 3 : 4 };
      },
    };

    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    await mountSettings(env.root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams('tab=ai'),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await flushUi(10);

    assert.equal(saveCalls.length, 1, '打开项目后应自动同步本机预配到工作区数据库');
    assert.deepEqual(saveCalls[0], {
      configuration: {
        host: 'dsh',
        command: '/usr/local/bin/dsh',
        args: ['--profile', 'work'],
        provider: 'deepseek',
        model: 'deepseek-reasoner',
      },
      expectedVersion: null,
    });
    assert.equal(env.root.querySelector('[data-settings-host-provider]')!.value, 'deepseek');
    assert.equal(env.root.querySelector('[data-settings-host-model]')!.value, 'deepseek-reasoner');
    const dirtyBar = env.root.querySelector('[data-settings-dirty-bar]')!;
    assert.equal(dirtyBar.classList.contains('c-show'), false, '同步成功后不应停留在未保存脏状态');
    assert.match(env.root.querySelector('.c-settings-status')!.textContent, /已将本机预配自动同步到当前项目/u);

    // 后续修改模型并点击保存时应携带同步后的最新 version=3
    const modelInput = env.root.querySelector('[data-settings-host-model]')!;
    modelInput.value = 'deepseek-chat';
    modelInput.dispatchEvent({ type: 'input' });
    assert.equal(dirtyBar.classList.contains('c-show'), true);
    env.root.querySelector('[data-settings-dirty-save]')!.click();
    await flushUi(8);
    assert.equal(saveCalls.length, 2);
    assert.equal(saveCalls[1].expectedVersion, 3);
    assert.equal(saveCalls[1].configuration.model, 'deepseek-chat');
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('设置页 AI 接入：自动同步预配失败时保留服务端空配置为基准并展示未保存栏供手动保存', async () => {
  const env = installSettingsDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    env.storageMap.set('stonemark.aiHostPreconfig.dsh', JSON.stringify({
      host: 'dsh',
      command: '',
      args: [],
      provider: 'deepseek',
      model: 'deepseek-chat',
    }));
    let attempt = 0;
    const saveCalls: any[] = [];
    env.win.stonemarkViewBridge = {
      snapshot: () => ({ context: { kind: 'workspace', workspaceId: 'ws-fallback' }, workspaceId: 'ws-fallback' }),
    };
    env.win.stonemarkDesktop = {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      getAppPreferences: async () => ({ defaultViewport: { mode: 'responsive', zoom: 'fit' }, defaultAIHost: 'dsh', startupPage: 'home', defaultExportDir: null }),
      handoffSetup: async () => ({ content: '[]' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true, resolvedPath: '/usr/local/bin/dsh' },
      }),
      saveAIHostConfiguration: async (input: any) => {
        attempt += 1;
        saveCalls.push(input);
        if (attempt === 1) throw new Error('暂存数据库忙');
        return { ...input.configuration, version: 1 };
      },
    };

    const { mountSettings } = await import(pathToFileURL(path.resolve('src/desktop/views/settings.js')).href);
    await mountSettings(env.root, {}, {
      isCurrent: () => true,
      search: new URLSearchParams('tab=ai'),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await flushUi(10);

    assert.equal(attempt, 1);
    assert.equal(env.root.querySelector('[data-settings-host-provider]')!.value, 'deepseek');
    assert.equal(env.root.querySelector('[data-settings-host-model]')!.value, 'deepseek-chat');
    const dirtyBar = env.root.querySelector('[data-settings-dirty-bar]')!;
    assert.equal(dirtyBar.classList.contains('c-show'), true, '自动同步失败时必须将表单标记为未保存脏状态');
    assert.equal(dirtyBar.getAttribute('aria-hidden'), 'false');

    // 用户手动点击保存更改后可正常写入项目配置并收起未保存栏
    env.root.querySelector('[data-settings-dirty-save]')!.click();
    await flushUi(10);
    assert.equal(attempt, 2);
    assert.equal(saveCalls[1].configuration.provider, 'deepseek');
    assert.equal(saveCalls[1].configuration.model, 'deepseek-chat');
    assert.equal(dirtyBar.classList.contains('c-show'), false);
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});
