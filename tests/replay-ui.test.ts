import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync('src/desktop/replay-panel.js','utf8');
const flowSource=readFileSync('src/desktop/flow-panel.js','utf8');
const shell=readFileSync('src/desktop/shell.html','utf8');

class ReplayElement {
  id:string;value='';textContent='';hidden=false;disabled=false;open=false;children:ReplayElement[]=[];listeners=new Map<string,Function[]>();dataset:Record<string,string>={};
  constructor(id=''){this.id=id}
  addEventListener(name:string,callback:Function){this.listeners.set(name,[...(this.listeners.get(name)||[]),callback])}
  async fire(name:string){for(const callback of this.listeners.get(name)||[])await callback({target:this})}
  append(...items:ReplayElement[]){this.children.push(...items)}
  replaceChildren(...items:ReplayElement[]){this.children=[...items]}
  setAttribute(name:string,value:string){this.dataset[name]=value}
  removeAttribute(name:string){delete this.dataset[name]}
  querySelectorAll(){return []}
  focus(){}
  scrollIntoView(){}
  showModal(){this.open=true}
  close(){this.open=false}
}

function replayController(){
  const ids=[...shell.matchAll(/id="([^"]+)"/g)].map(match=>match[1]);const nodes=new Map(ids.map(id=>[id,new ReplayElement(id)]));
  const calls:any[]=[];let flushCount=0;const context={workspaceId:'ws-a',revisionId:'R1'};
  const api:any={revisionHistory:async()=>({revisions:[{revisionId:'R1'},{revisionId:'R2'}],nextOffset:null}),listReplayRuns:async()=>({workspaceId:'ws-a',items:[],nextOffset:null}),getReplayRun:async()=>null,getReplayEvidence:async()=>null,startReplay:async(input:any)=>{calls.push(input);return {workspaceId:'ws-a',run:null}},stepReplay:async()=>null,runReplay:async()=>null,stopReplay:async()=>null,onReplayState:()=>()=>{},onReplayError:()=>()=>{}};
  const localFlow={flowId:'flow-local',workspaceId:'ws-a',name:'本地',version:2,revisionId:'R1',reconstructible:true,steps:[]};
  const win:any={stonemarkDesktop:api,stonemarkFlowContext:()=>context,stonemarkFlow:{flushForReplay:async()=>{flushCount++;return localFlow}},addEventListener:()=>{}};
  const document:any={querySelector:(s:string)=>nodes.get(s.slice(1))||null,querySelectorAll:()=>[],createElement:(tag:string)=>new ReplayElement(tag),activeElement:new ReplayElement('focus')};
  runInNewContext(source,{window:win,document,Map,Set,Promise,structuredClone,URL,console,setInterval:()=>1,clearInterval:()=>{},setTimeout,clearTimeout,Object,Array,String,Number,Boolean,Math});
  return {win,nodes,calls,get flushCount(){return flushCount}};
}

function flowReplayController(){
  const ids=[...shell.matchAll(/id="([^"]+)"/g)].map(match=>match[1]);const nodes=new Map(ids.map(id=>[id,new ReplayElement(id)]));
  const calls:any[]=[];let flushCount=0,saveCount=0;const context={workspaceId:'ws-a',revisionId:'R1'};
  const flow={flowId:'same-flow',workspaceId:'ws-a',name:'本地流程',version:3,revisionId:'R1',entryPageId:'home',scenarioId:null,viewport:{width:1280,height:800},startMode:'entry',reconstructible:true,status:'saved',steps:[]};
  const api:any={revisionHistory:async()=>({revisions:[{revisionId:'R1'},{revisionId:'R2'}],nextOffset:null}),listReplayRuns:async()=>({workspaceId:'ws-a',items:[],nextOffset:null}),getReplayRun:async()=>null,getReplayEvidence:async()=>null,startReplay:async(input:any)=>{calls.push(input);return {workspaceId:'ws-a',run:null}},stepReplay:async()=>null,runReplay:async()=>null,stopReplay:async()=>null,replayState:async()=>null,onReplayState:()=>()=>{},onReplayError:()=>()=>{},recordingState:async()=>({status:'idle'}),onRecordingState:()=>()=>{},listRecordedFlows:async()=>({items:[],nextOffset:null}),getRecordedFlow:async()=>flow,saveRecordedFlow:async(value:any,expected:number)=>{saveCount++;return {...value,version:(expected||0)+1}},listFeedbackIssues:async()=>({items:[]})};
  const win:any={stonemarkDesktop:api,stonemarkFlowContext:()=>context,stonemarkReviewCanvas:{suspend:async()=>{},restore:async()=>{}},stonemarkReviewMessage:()=>{},addEventListener:()=>{}};
  const document:any={querySelector:(s:string)=>nodes.get(s.slice(1))||null,querySelectorAll:()=>[],createElement:(tag:string)=>new ReplayElement(tag),activeElement:new ReplayElement('focus')};
  const contextVm={window:win,document,Map,Set,Promise,structuredClone,URL,console,setInterval:()=>1,clearInterval:()=>{},setTimeout,clearTimeout,Object,Array,String,Number,Boolean,Math,confirm:()=>true,Option:class extends ReplayElement{constructor(text:string,value:string){super();this.textContent=text;this.value=value}}};
  runInNewContext(source.replace(/\}\)\(\);\s*$/, 'window.__replayStateForTest = () => state;})();'),contextVm);runInNewContext(flowSource,contextVm);
  return {win,nodes,calls,flow,context,get flushCount(){return flushCount},get saveCount(){return saveCount}};
}

function helper(name:string):string{
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=source.match(new RegExp(`^  function ${escaped}\\([^\\n]*\\) \\{[\\s\\S]*?^  \\}`, 'm'));
  assert.ok(match,`找不到回放 UI 函数 ${name}`);
  return match[0];
}

function loadHelpers(sample='demo-token'){
  const context={state:{variables:new Map([['token',sample]])}};
  const functions=[
    'safeOutput','formatActual','canInvokeReplayAction','replayActionTarget',
    'selectRunForDisplay','variableNames','variableInputId',
  ].map(helper).join('\n');
  runInNewContext(`${functions}\nglobalThis.result={safeOutput,formatActual,canInvokeReplayAction,replayActionTarget,selectRunForDisplay,variableNames,variableInputId};`,context);
  return (context as typeof context & {result:Record<string,(...args:any[])=>any>}).result;
}

test('回放执行等待期间仍可停止，并防止重复停止',()=>{
  const helpers=loadHelpers();
  const active={runId:'live-run',status:'running'};
  assert.equal(helpers.canInvokeReplayAction('run',true,false,active),false,'继续流程等待期间应保持防重入');
  assert.equal(helpers.canInvokeReplayAction('step',true,false,active),false,'单步等待期间应保持防重入');
  assert.equal(helpers.canInvokeReplayAction('stop',true,false,active),true,'run/next pending时停止门禁必须独立');
  assert.equal(helpers.canInvokeReplayAction('stop',true,true,active),false,'停止请求自身应防重复');
});

test('查看历史结果不会改变活动回放的控制目标',()=>{
  const helpers=loadHelpers();
  const live={runId:'live-run',status:'paused'};
  const history={runId:'history-run',status:'passed'};
  assert.equal(helpers.selectRunForDisplay('history',history,live).runId,'history-run');
  assert.equal(helpers.replayActionTarget('stop',live),'live-run');
  assert.equal(helpers.replayActionTarget('step',live),'live-run');
});

test('回放变量涵盖检查点字段、中文变量名可区分，实际表单值可显示',()=>{
  const helpers=loadHelpers();
  const names=Array.from(helpers.variableNames({steps:[
    {value:'填入 {{订单号}} 和 {{用户名}}',expected:{text:'{{order.id}}',value:'{{reason-1}}'}},
    {value:'重复 {{订单号}}，忽略非法 {{9starts}} {{有 空格}}'},
  ]}));
  assert.deepEqual(names,['order.id','reason-1','用户名','订单号']);
  assert.notEqual(helpers.variableInputId('订单号'),helpers.variableInputId('用户名'));
  assert.match(helpers.variableInputId('订单号'),/^replay-var-/);
  const actual=helpers.formatActual({pageId:'orders.form',visible:false,text:'验证失败',value:'field-42'});
  assert.match(actual,/表单值：field-42/);
  const redacted=helpers.formatActual({value:'demo-token'});
  assert.match(redacted,/表单值：〈示例值〉/);
});

test('真实回放控制器对批次冻结流程不flush保存并传递来源批次与目标修订，切回本地清除只读来源',async()=>{
  const h=replayController();
  const frozen={flowId:'flow-same',workspaceId:'ws-a',name:'批次冻结',version:7,revisionId:'R1',reconstructible:true,steps:[]};
  h.win.stonemarkReplay.setFlow(frozen,{sourceBatchId:'batch-a',targetRevisionId:'R2'});
  await new Promise(resolve=>setImmediate(resolve));
  await h.nodes.get('replay-start-all')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.flushCount,0,'冻结批次回放不能保存回本地草稿');
  assert.equal(h.calls[0].sourceBatchId,'batch-a');
  assert.equal(h.calls[0].revisionId,'R2');
  h.win.stonemarkReplay.setFlow({flowId:'flow-local',workspaceId:'ws-a',name:'本地',version:2,revisionId:'R1',reconstructible:true,steps:[]});
  await new Promise(resolve=>setImmediate(resolve));
  h.nodes.get('replay-revision')!.value='R2';
  await h.nodes.get('replay-start-all')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.flushCount,1,'切回本地流程后仍走已保存流程flush');
  assert.equal(Object.hasOwn(h.calls[1],'sourceBatchId'),false,'本地流程不得沿用历史批次来源');
});

test('Flow与Replay联合控制器同ID从冻结视图切回本地版本后解锁编辑并清除来源批次',async()=>{
  const h=flowReplayController();
  const frozen={...h.flow,version:9,name:'批次冻结版本'};
  assert.equal(await h.win.stonemarkFlow.openPublishedForReplay({batchId:'batch-frozen',flow:frozen,targetRevisionId:'R2'}),true);
  assert.equal(h.nodes.get('flow-name')?.disabled,true,'冻结流程编辑字段只读');
  await h.win.stonemarkFlow.openFlow(h.flow.flowId);
  assert.equal(h.nodes.get('flow-name')?.disabled,false,'同ID切回本地流程恢复编辑');
  assert.equal(h.nodes.get('flow-name')?.value,'本地流程');
  h.nodes.get('replay-revision')!.value='R2';
  await h.nodes.get('replay-start-all')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.calls[0].flowId,h.flow.flowId);
  assert.equal(Object.hasOwn(h.calls[0],'sourceBatchId'),false,'本地流程回放不继承冻结批次来源');
});

test('本地流程脏改动经保存同步后第一次即可启动回放',async()=>{
  const h=flowReplayController();
  await h.win.stonemarkFlow.openFlow(h.flow.flowId);
  await new Promise(resolve=>setImmediate(resolve));
  const name=h.nodes.get('flow-name') as any;
  name.value='本地流程的新名称';
  name.listeners.get('input')?.forEach((listener:Function)=>listener());
  h.nodes.get('replay-revision')!.value='R2';
  assert.equal(h.nodes.get('replay-revision')!.value,'R2');
  await h.nodes.get('replay-start-all')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.saveCount,1,'首次启动前应完成真实的流程保存队列');
  assert.equal(h.calls.length,1,`syncFlow改变流程代际后仍应发出首次回放请求，提示：${h.nodes.get('replay-live')?.textContent} 状态：${JSON.stringify(h.win.__replayStateForTest())}`);
  assert.equal(h.calls[0].revisionId,'R2');
  assert.equal(h.calls[0].sourceBatchId,undefined);
});

test('冻结流程详情加载迟到时，旧操作不会关闭用户新开的本地编辑器',async()=>{
  const h=flowReplayController();
  let release:(value:any)=>void=()=>{};
  let issueLoads=0;
  h.win.stonemarkDesktop.listFeedbackIssues=async()=>{issueLoads++;if(issueLoads===1)return new Promise(resolve=>{release=resolve});return {items:[]}};
  const opening=h.win.stonemarkFlow.openPublishedForReplay({batchId:'batch-frozen',flow:{...h.flow,name:'冻结同ID'},targetRevisionId:'R2'});
  await new Promise(resolve=>setImmediate(resolve));
  await h.win.stonemarkFlow.openFlow(h.flow.flowId);
  assert.equal(h.nodes.get('flow-panel')?.open,true);
  assert.equal(h.nodes.get('flow-name')?.value,'本地流程');
  release({items:[]});
  await opening;
  assert.equal(h.nodes.get('flow-panel')?.open,true,'冻结请求旧回包不能关闭后来打开的流程编辑器');
  assert.equal(h.nodes.get('flow-name')?.value,'本地流程');
});

test('本地流程保存等待时切换同ID冻结批次会使旧启动失效',async()=>{
  const h=flowReplayController();
  await h.win.stonemarkFlow.openFlow(h.flow.flowId);
  await new Promise(resolve=>setImmediate(resolve));
  const name=h.nodes.get('flow-name') as any;
  name.value='等待保存期间的编辑';name.listeners.get('input')?.forEach((listener:Function)=>listener());
  h.nodes.get('replay-revision')!.value='R2';
  let release:(value:any)=>void=()=>{};
  h.win.stonemarkDesktop.saveRecordedFlow=(_value:any,expected:number)=>new Promise(resolve=>{release=(value)=>resolve(value)});
  h.nodes.get('replay-start-all')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  h.win.stonemarkReplay.setFlow({...h.flow,version:9,name:'同ID的新冻结流程'},{sourceBatchId:'batch-new',targetRevisionId:'R2'});
  release({...h.flow,status:'saved',version:4});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.calls.length,0,'切换来源批次后，旧保存回包不能启动新批次或覆盖版本');
});

test('预览切工作区会撤销等待中的本地回放并释放新上下文忙碌状态',async()=>{
  const h=flowReplayController();
  await h.win.stonemarkFlow.openFlow(h.flow.flowId);
  await new Promise(resolve=>setImmediate(resolve));
  const name=h.nodes.get('flow-name') as any;
  name.value='等待工作区切换';name.listeners.get('input')?.forEach((listener:Function)=>listener());
  h.nodes.get('replay-revision')!.value='R2';
  let release:(value:any)=>void=()=>{};
  h.win.stonemarkDesktop.saveRecordedFlow=(_value:any,_expected:number)=>new Promise(resolve=>{release=(value)=>resolve(value)});
  h.nodes.get('replay-start-all')!.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  h.context.workspaceId='ws-b';
  h.win.stonemarkReplay.preview({workspaceId:'ws-b'},'workspace');
  release({...h.flow,status:'saved',version:4});
  await new Promise(resolve=>setImmediate(resolve));
  const state=h.win.__replayStateForTest();
  assert.equal(h.calls.length,0);
  assert.equal(state.busy,false);
  assert.equal(state.flow,null);
});
