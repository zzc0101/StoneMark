import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync('src/desktop/handoff-panel.js','utf8');
const feedbackSource=readFileSync('src/desktop/feedback-panel.js','utf8');
const rendererSource=readFileSync('src/desktop/renderer.js','utf8');
const shell=readFileSync('src/desktop/shell.html','utf8');

class FeedbackElement{
  id='';value='';textContent='';className='';hidden=false;disabled=false;open=false;checked=false;children:FeedbackElement[]=[];dataset:Record<string,string>={};listeners=new Map<string,Function[]>();parentElement:FeedbackElement|null=null;style:any={};onclick:(()=>unknown)|null=null;
  constructor(id=''){this.id=id}
  addEventListener(type:string,fn:Function){this.listeners.set(type,[...(this.listeners.get(type)||[]),fn])}
  async fire(type:string){for(const fn of this.listeners.get(type)||[])await fn({target:this,preventDefault(){}})}
  append(...items:FeedbackElement[]){for(const item of items){item.parentElement=this;this.children.push(item)}}
  prepend(item:FeedbackElement){item.parentElement=this;this.children.unshift(item)}
  replaceChildren(...items:FeedbackElement[]){this.children=[];this.append(...items)}
  setAttribute(name:string,value:string){if(name==='class')this.className=value;if(name.startsWith('data-'))this.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=value}
  showModal(){this.open=true} close(){this.open=false}
  focus(){} get isConnected(){return true}
  matches(){return false}
  querySelector(selector:string):FeedbackElement|null{if(selector==='img')return this.children.find(c=>c.id===''&&c.tag==='img')||null;return null}
  tag='div';
}

function feedbackController(apiOverrides:Record<string,unknown>={}){
  const ids=[...shell.matchAll(/id="([^"]+)"/g)].map(match=>match[1]);const nodes=new Map(ids.map(id=>[id,new FeedbackElement(id)]));
  const tabs=[new FeedbackElement(),new FeedbackElement()];tabs[0].dataset.feedbackView='issues';tabs[1].dataset.feedbackView='batches';
  const document:any={activeElement:new FeedbackElement('focus'),querySelector:(s:string)=>nodes.get(s.slice(1))||null,querySelectorAll:(s:string)=>s==='[data-feedback-view]'?tabs:[],createElement:(tag:string)=>{const n=new FeedbackElement();n.tag=tag;return n}};
  const snapshot={reviewId:'review-a',batchId:'batch-old',status:'needsRelocation',targetRevisionId:'R2',draft:{reviewId:'review-a',version:2,fields:{expected:'旧批次期望',actual:'旧批次表现',severity:'high',reproduction:'步骤'},evidence:{path:'page.html',pageId:'home',revisionId:'R1',scenarioId:'scenario-old'},attachments:[]},report:{result:'blocked',reason:'旧批次原因'}};
  const calls:any[]=[];
  const api:any={listFeedbackBatches:async()=>({items:[{batchId:'batch-old',host:'codex',count:1,remaining:0,readyForReviewCount:0,createdAt:'2026-01-01'}],nextOffset:null}),getFeedbackBatch:async()=>({batchId:'batch-old',host:'codex',createdAt:'2026-01-01',items:[snapshot],attempt:null}),getFeedbackIssue:async()=>({item:{reviewId:'review-a',batchId:'batch-new',status:'readyForReview',reviewRevisionId:'R3',draft:{...snapshot.draft,fields:{...snapshot.draft.fields,expected:'新批次期望'}}},history:[{at:'2026-02-01',kind:'comment',message:'新批次评论'}]}),getReviewVerification:async(_id:string,batchId:string)=>{calls.push(['verification',_id,batchId]);return {batchId,item:snapshot,history:[{at:'2026-01-02',kind:'comment',message:'旧批次评论'}]}},getFeedbackEvidence:async()=> 'data:image/png;base64,AA',...apiOverrides};
  const window:any={stonemarkDesktop:api,stonemarkReviewCanvas:{suspend:async()=>{},restore:async()=>{}},stonemarkFlow:{isOpen:()=>false},stonemarkReview:{isOpen:()=>false,openDraft:async()=>calls.push('openDraft'),relocate:async()=>calls.push('relocate')},stonemarkVerification:{isOpen:()=>false,open:async(options:any)=>calls.push(['verification',options])},stonemarkHandoff:{openBatch:async(id:string)=>calls.push(['handoff',id])},stonemarkFlowContext:()=>({kind:'workspace',workspaceId:'ws-a'}),confirm:()=>true};
  runInNewContext(feedbackSource,{window,document,Map,Set,Promise,Date,String,Number,Boolean,Array,Object,clearInterval:()=>{},setInterval:()=>1,confirm:()=>true});
  return {window,nodes,tabs,calls,snapshot};
}

function helper(name:string):string{
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=source.match(new RegExp(`^  (?:async )?function ${escaped}\\([^\\n]*\\) \\{[\\s\\S]*?^  \\}`, 'm'));
  assert.ok(match,`找不到交接 UI 函数 ${name}`);
  return match[0];
}

function loadHelpers(){
  const functions=['handoffRequestMatches','copyConfirmed'].map(helper).join('\n');
  const context:Record<string,unknown>={};
  runInNewContext(`${functions}\nglobalThis.result={handoffRequestMatches,copyConfirmed};`,context);
  return (context as typeof context & {result:Record<string,(...args:any[])=>any>}).result;
}

test('快速切宿主、切批次或换工作区后旧配置回包失效',()=>{
  const {handoffRequestMatches}=loadHelpers();
  const oldRequest={generation:4,workspaceId:'ws-a',batchId:'batch-a',host:'codex'};
  assert.equal(handoffRequestMatches(oldRequest,{...oldRequest}),true);
  assert.equal(handoffRequestMatches(oldRequest,{...oldRequest,generation:5}),false,'新请求代际应拒绝旧回包');
  assert.equal(handoffRequestMatches(oldRequest,{...oldRequest,host:'claude-code'}),false,'快速切换宿主应拒绝旧配置');
  assert.equal(handoffRequestMatches(oldRequest,{...oldRequest,batchId:'batch-b'}),false,'切换批次应拒绝旧指令');
  assert.equal(handoffRequestMatches(oldRequest,{...oldRequest,workspaceId:'ws-b'}),false,'换工作区应拒绝旧回包');
});

test('复制只有系统明确确认后才算成功',()=>{
  const {copyConfirmed}=loadHelpers();
  assert.equal(copyConfirmed({copied:true}),true);
  assert.equal(copyConfirmed({copied:false}),false);
  assert.equal(copyConfirmed(undefined),false);
});

test('DSH 插件导出仅对当前 DSH 工作区可用并拒绝过期回包',async()=>{
  assert.match(shell,/<button id="handoff-export-dsh-plugin" type="button" hidden>导出 DSH 插件<\/button>/);
  assert.match(source,/\$\('#handoff-export-dsh-plugin'\)\.addEventListener\('click',[^\n]*exportDshPlugin/);
  const text=helper('exportDshPlugin');
  const cancelText=helper('cancelDshPluginExport');
  const syncText=helper('syncDshPluginButton');
  const button={disabled:false,hidden:false};const result={textContent:''};let messageText='';let apiCalls=0;
  const state:any={workspaceId:'ws-a',generation:3,batchId:null,host:'dsh',view:'configuration',exportingPlugin:false,pluginExportSequence:0,configurationReady:true};
  let finishExport:(value:any)=>void=()=>{};
  const api:any={exportDshPlugin:async(_workspaceId:string)=>{apiCalls++;if(apiCalls===1)return await new Promise(resolve=>{finishExport=resolve});return {cancelled:false,workspaceId:'ws-a',directory:'C:\\中文 目录\\StoneMark-DSH-ab12',packageName:'stonemark-dsh-connector',version:'0.2.0'}}};
  const context:any={state,dialog:{open:true},api,owns:()=>true,$:(id:string)=>id==='#handoff-export-dsh-plugin'?button:result,message:(value:string)=>{messageText=value},Promise};
  const run=runInNewContext(`${text}\nexportDshPlugin()`,context) as Promise<void>;
  assert.equal(button.disabled,true,'导出期间按钮应锁定');
  assert.equal(state.exportingPlugin,true);
  runInNewContext(`${syncText}\n${cancelText}\ncancelDshPluginExport()`,context);
  assert.equal(button.hidden,true,'切换标签或关闭时应隐藏旧导出状态');
  assert.equal(state.exportingPlugin,true,'系统目录选择器未返回前不能放开互斥锁');
  await runInNewContext(`${text}\nexportDshPlugin()`,context);
  assert.equal(apiCalls,1,'旧目录选择器未结束前不能并行开启第二次导出');
  finishExport({cancelled:false,workspaceId:'ws-a',directory:'C:\\旧目录',packageName:'stonemark-dsh-connector',version:'0.2.0'});
  await run;
  assert.equal(state.exportingPlugin,false,'取消的旧请求不能留下忙状态');
  state.view='configuration';button.hidden=false;button.disabled=false;
  await runInNewContext(`${text}\nexportDshPlugin()`,context);
  assert.equal(apiCalls,2);
  assert.equal(button.disabled,false);
  assert.match(result.textContent,/stonemark-dsh-connector 0\.2\.0/);
  assert.ok(result.textContent.includes('C:\\中文 目录'));
  assert.match(messageText,/已导出/);
  state.host='codex';
  await runInNewContext(`${text}\nexportDshPlugin()`,context);
  assert.equal(apiCalls,2,'其他宿主不得触发 DSH 导出');
  state.host='dsh';context.owns=()=>false;
  await runInNewContext(`${text}\nexportDshPlugin()`,context);
  assert.equal(apiCalls,2,'旧工作区不得发起导出');
});

test('已有批次详情和问题快照可继续同一批次的原对话交接',()=>{
  assert.match(feedbackSource,/button\(root,'原对话继续',\(\)=>void window\.stonemarkHandoff\?\.openBatch\(b\.batchId\)/);
  assert.match(feedbackSource,/button\(actions,'返回本批次交接',\(\)=>void window\.stonemarkHandoff\?\.openBatch\(batchId\)/);
  assert.match(feedbackSource,/if\(batchId\)await window\.stonemarkHandoff\?\.openAI\(batchId\)/,'新建批次后直接进入同批次交给 AI 页');
  assert.match(feedbackSource,/button\(root,'原对话继续',\(\)=>void window\.stonemarkHandoff\?\.openBatch\(b\.batchId\)/,'原对话交接入口仍可单独使用');
});

test('工作区上下文向 AI 接入传递真实 kind',()=>{
  assert.match(rendererSource,/stonemarkFlowContext\s*=\s*\(\)\s*=>\s*\(\{\s*kind:\s*context\?\.kind\s*\|\|\s*null/);
});

test('反馈面板成功关闭会返回true并恢复画布与焦点',async()=>{
  const match=feedbackSource.match(/async function close\(\)\{[^\n]*\}/);
  assert.ok(match,'应提取实际 feedback close 控制器');
  let restored=0,focused=0;
  const context:any={panel:{open:true,close(){this.open=false}},pollTimer:null,clearInterval:()=>{},focusReturn:{isConnected:true,focus(){focused++}},window:{stonemarkReviewCanvas:{restore:async()=>{restored++}}}};
  const close=runInNewContext(`(${match[0]})`,context) as ()=>Promise<boolean>;
  assert.equal(await close(),true);
  assert.equal(restored,1); assert.equal(focused,1);
  assert.equal(await close(),true,'已关闭时也应表示互斥关闭成功');
});

test('历史批次问题详情展示冻结历史并隐藏当前草稿编辑、重定位和评论入口',async()=>{
  const h=feedbackController();
  h.window.stonemarkFeedback.preview({workspaceId:'ws-a',revisionId:'R2'},'workspace');
  await h.window.stonemarkFeedback.open('batches');
  const batchRow=h.nodes.get('feedback-items')!.children[0];
  await batchRow.fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  const issueRow=h.nodes.get('feedback-detail')!.children.find(child=>child.tag==='article')!;
  await issueRow.children[0].fire('click');
  await new Promise(resolve=>setImmediate(resolve));
  const detail=h.nodes.get('feedback-detail')!;
  const collect=(node:FeedbackElement):string=>`${node.textContent} ${node.children.map(collect).join(' ')}`;
  const text=collect(detail);
  assert.match(text,/旧批次期望/);
  assert.match(text,/旧批次评论/);
  assert.doesNotMatch(text,/新批次评论|新批次期望/);
  const buttons=detail.children.flatMap(child=>[child,...child.children]).filter(child=>child.tag==='button').map(child=>child.textContent);
  assert.ok(buttons.includes('查看此批次复验资料'));
  assert.ok(!buttons.includes('打开原证据'));
  assert.ok(!buttons.includes('重新定位'));
  assert.ok(!buttons.includes('打开待复验修订'));
  assert.ok(!buttons.includes('添加评论'));
  await detail.children.find(child=>child.tag==='div'&&child.className==='feedback-actions')!.children.find(child=>child.textContent==='查看此批次复验资料')!.fire('click');
  await new Promise(resolve=>setTimeout(resolve,10));
  const verificationCall=h.calls.find(call=>Array.isArray(call)&&call[0]==='verification'&&call.length===2);
  assert.equal(verificationCall?.[1]?.reviewId,'review-a');
  assert.equal(verificationCall?.[1]?.batchId,'batch-old');
  assert.equal(h.calls.includes('openDraft'),false);
  assert.equal(h.calls.includes('relocate'),false);
});
