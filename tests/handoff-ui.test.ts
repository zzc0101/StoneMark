import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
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

class HandoffDomNode {
  nodeType = 1;
  tagName: string;
  parentNode: HandoffDomNode | null = null;
  childNodes: HandoffDomNode[] = [];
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
  hidden = false;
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

  get children(): HandoffDomNode[] { return this.childNodes.filter((n) => n.nodeType === 1); }
  get isConnected(): boolean {
    let cur: HandoffDomNode | null = this;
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
  append(...items: Array<HandoffDomNode | string | null | undefined>) {
    for (const item of items) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'string') {
        const txt = new HandoffDomNode('#TEXT', 3);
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
  replaceChildren(...items: Array<HandoffDomNode | string | null | undefined>) {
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
  querySelectorAll(selector: string): HandoffDomNode[] {
    const out: HandoffDomNode[] = [];
    const visit = (node: HandoffDomNode) => {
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
  querySelector(selector: string): HandoffDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

function installHandoffDomEnv() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLoc = globalThis.location;
  const prevHist = globalThis.history;
  const prevStorage = globalThis.localStorage;
  const prevHTML = globalThis.HTMLElement;
  const prevNode = globalThis.Node;

  const html = new HandoffDomNode('html');
  const body = new HandoffDomNode('body');
  const ui = new HandoffDomNode('div');
  ui.className = 'c-ui';
  const root = new HandoffDomNode('div');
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
  const locationObj = { hash: '#/handoff', pathname: '/shell.html', search: '' };
  const updateLocationFromUrl = (url?: unknown) => {
    if (typeof url === 'string') {
      const hashIdx = url.indexOf('#');
      if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
    }
  };
  const historyObj = {
    state: {},
    length: 1,
    pushState(_state?: unknown, _title?: unknown, url?: unknown) { updateLocationFromUrl(url); },
    replaceState(_state?: unknown, _title?: unknown, url?: unknown) { updateLocationFromUrl(url); },
    back() {},
  };

  const doc: any = {
    documentElement: html,
    body,
    activeElement: null,
    createElement: (tag: string) => new HandoffDomNode(tag),
    createElementNS: (_ns: string, tag: string) => new HandoffDomNode(tag),
    createTextNode: (text: string) => { const n = new HandoffDomNode('#TEXT', 3); n._text = text; return n; },
    createDocumentFragment: () => new HandoffDomNode('#FRAGMENT'),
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
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
    stonemarkFlowContext: () => ({ kind: 'workspace', workspaceId: 'ws-handoff' }),
    stonemarkDesktop: {},
  };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = locationObj as any;
  globalThis.history = historyObj as any;
  globalThis.localStorage = storage as any;
  globalThis.HTMLElement = HandoffDomNode as any;
  globalThis.Node = HandoffDomNode as any;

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

const waitTicks = (n = 6) => new Promise<void>((resolve) => {
  let left = n;
  const step = () => { if (--left <= 0) resolve(); else setTimeout(step, 0); };
  step();
});

test('交接页启动 AI 宿主前会兜底同步本机预配，同步失败也不阻塞启动', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    env.storageMap.set('stonemark.aiHostPreconfig.dsh', JSON.stringify({
      host: 'dsh',
      command: '/opt/dsh/bin/dsh',
      args: ['--fast'],
      provider: 'deepseek',
      model: 'deepseek-chat',
    }));
    const order: string[] = [];
    const savedInputs: any[] = [];
    const startedInputs: any[] = [];
    let failSave = false;

    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => ({
        items: [{ batchId: 'batch-pre', host: 'dsh', count: 1, remaining: 1, readyForReviewCount: 0, createdAt: '2026-12-24T00:00:00.000Z' }],
        nextOffset: null,
      }),
      getFeedbackBatch: async () => ({
        batchId: 'batch-pre',
        host: 'dsh',
        createdAt: '2026-12-24T00:00:00.000Z',
        items: [{ reviewId: 'r-1', status: 'queued', title: '调整按钮对齐' }],
      }),
      handoffBatch: async () => ({ instruction: '请修复按钮对齐' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true, resolvedPath: '/opt/dsh/bin/dsh' },
      }),
      saveAIHostConfiguration: async (input: any) => {
        order.push('save');
        savedInputs.push(input);
        if (failSave) throw new Error('模拟保存失败');
        return { ...input.configuration, version: 1 };
      },
      listAIHostRuns: async () => ({ items: [], nextOffset: null }),
      startAIHostRun: async (input: any) => {
        order.push('start');
        startedInputs.push(input);
        return { run: { runId: 'run-1', batchId: input.batchId, host: 'dsh', status: 'running' } };
      },
      onAIHostState: () => () => {},
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    const startBtn = env.root.querySelector('[data-handoff-start-host]')!;
    assert.ok(startBtn, '应渲染启动 AI 宿主按钮');
    startBtn.click();
    await waitTicks(8);

    assert.deepEqual(order, ['save', 'start'], '启动前应先兜底保存本机预配再调用 startAIHostRun');
    assert.deepEqual(savedInputs[0], {
      configuration: {
        host: 'dsh',
        command: '/opt/dsh/bin/dsh',
        args: ['--fast'],
        provider: 'deepseek',
        model: 'deepseek-chat',
      },
      expectedVersion: null,
    });
    assert.equal(startedInputs[0].previousRunId, null);

    // 模拟兜底保存抛错时，仍应放行 startAIHostRun
    failSave = true;
    order.length = 0;
    env.root.querySelector('[data-handoff-start-host]')!.click();
    await waitTicks(8);
    assert.deepEqual(order, ['save', 'start']);
    assert.equal(startedInputs.length, 2);
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页存在可续接历史运行时展示「续接上次会话」按钮并传入最新 previousRunId', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    const startCalls: any[] = [];
    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => ({
        items: [{ batchId: 'batch-res', host: 'codex', count: 1, remaining: 1, readyForReviewCount: 0, createdAt: '2026-12-24T00:00:00.000Z' }],
        nextOffset: null,
      }),
      getFeedbackBatch: async () => ({
        batchId: 'batch-res',
        host: 'codex',
        createdAt: '2026-12-24T00:00:00.000Z',
        items: [{ reviewId: 'r-1', status: 'queued', title: '修复表格滚动' }],
      }),
      handoffBatch: async () => ({ instruction: '请修复表格滚动' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: '/usr/local/bin/codex', args: [], provider: null, model: null, version: 1 },
        discovery: { available: true, resolvedPath: '/usr/local/bin/codex' },
      }),
      listAIHostRuns: async () => ({
        items: [
          // 无 sessionId 的最新失败运行不可续接
          { runId: 'run-no-session', batchId: 'batch-res', host: 'codex', status: 'failed', sessionId: null, finishedAt: '2026-12-24T08:30:00.000Z' },
          // 不同宿主的运行不可续接
          { runId: 'run-other-host', batchId: 'batch-res', host: 'dsh', status: 'stopped', sessionId: 'sess-dsh', finishedAt: '2026-12-24T08:25:00.000Z' },
          // 最新可续接运行
          { runId: 'run-latest-ok', batchId: 'batch-res', host: 'codex', status: 'stopped', sessionId: 'sess-2', finishedAt: '2026-12-24T08:20:00.000Z' },
          // 较早可续接运行
          { runId: 'run-older-ok', batchId: 'batch-res', host: 'codex', status: 'succeeded', sessionId: 'sess-1', finishedAt: '2026-12-24T08:10:00.000Z' },
        ],
        nextOffset: null,
      }),
      startAIHostRun: async (input: any) => {
        startCalls.push(input);
        return { run: { runId: `started-${startCalls.length}`, batchId: input.batchId, host: 'codex', status: 'running' } };
      },
      onAIHostState: () => () => {},
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    const startBtn = env.root.querySelector('[data-handoff-start-host]')!;
    const resumeBtn = env.root.querySelector('[data-handoff-resume-session]')!;
    assert.ok(startBtn, '应保留开新会话的启动/重新启动 AI 宿主按钮');
    assert.ok(resumeBtn, '应展示「续接上次会话」按钮');
    assert.equal(resumeBtn.dataset.handoffResumeSession, 'run-latest-ok');
    assert.match(resumeBtn.textContent, /续接上次会话/u);

    resumeBtn.click();
    await waitTicks(8);
    assert.equal(startCalls.length, 1);
    assert.equal(startCalls[0].batchId, 'batch-res');
    assert.equal(startCalls[0].previousRunId, 'run-latest-ok');

    // 点击「重新启动 AI 宿主」仍应以 previousRunId: null 开启新会话
    env.root.querySelector('[data-handoff-start-host]')!.click();
    await waitTicks(8);
    assert.equal(startCalls.length, 2);
    assert.equal(startCalls[1].previousRunId, null);
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页存在非 owned 的 unknown 运行时提供「确认外部宿主已结束」按钮并解除状态', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    let runState: any = { runId: 'run-orphan', batchId: 'batch-unk', host: 'codex', status: 'unknown', sessionId: 'sess-unk', version: 2 };
    let ownedState = false;
    const confirmedIds: string[] = [];
    let listBatchCalls = 0;

    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => {
        listBatchCalls += 1;
        return {
          items: [{ batchId: 'batch-unk', host: 'codex', count: 1, remaining: 1, readyForReviewCount: 0, createdAt: '2026-12-24T00:00:00.000Z' }],
          nextOffset: null,
        };
      },
      getFeedbackBatch: async () => ({
        batchId: 'batch-unk',
        host: 'codex',
        createdAt: '2026-12-24T00:00:00.000Z',
        items: [{ reviewId: 'r-1', status: 'queued', title: '排查状态卡死' }],
      }),
      handoffBatch: async () => ({ instruction: '请排查' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true, resolvedPath: '/usr/local/bin/codex' },
      }),
      listAIHostRuns: async () => ({ items: [runState], nextOffset: null }),
      getAIHostRun: async () => ({ run: runState, owned: ownedState, approval: null }),
      confirmUnknownAIHostRunExit: async (runId: string) => {
        confirmedIds.push(runId);
        runState = { ...runState, status: 'failed', version: 3, message: '用户已确认外部宿主结束' };
        return { run: runState, owned: false, approval: null };
      },
      onAIHostState: () => () => {},
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    const confirmBtn = env.root.querySelector('[data-handoff-confirm-exit]')!;
    assert.ok(confirmBtn, '非 owned 的 unknown 状态应渲染「确认外部 Agent 已结束」按钮');
    assert.match(confirmBtn.textContent, /确认外部 Agent 已结束/u);
    assert.equal(confirmBtn.dataset.handoffConfirmExit, 'run-orphan');

    const prevListBatchCalls = listBatchCalls;
    confirmBtn.click();
    await waitTicks(10);

    assert.deepEqual(confirmedIds, ['run-orphan']);
    assert.ok(listBatchCalls > prevListBatchCalls, '确认结束后应刷新批次列表');
    assert.equal(env.root.querySelector('[data-handoff-confirm-exit]'), null, '解除 unknown 状态后确认按钮应消失');
    assert.ok(env.root.querySelector('[data-handoff-resume-session="run-orphan"]'), '解除后该会话可作为可续接历史运行');

    // 验证 owned === true 的 unknown 不显示「确认外部宿主已结束」按钮
    runState = { runId: 'run-owned-unk', batchId: 'batch-unk', host: 'codex', status: 'unknown', sessionId: 'sess-owned', version: 1 };
    ownedState = true;
    env.root.querySelector('[data-handoff-refresh]')!.click();
    await waitTicks(8);
    assert.equal(env.root.querySelector('[data-handoff-confirm-exit]'), null, 'owned=true 的 unknown 不应展示外部结束确认按钮');
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页点击「继续剩余问题」后刷新批次列表与详情，并在无活跃 run 时给出启动/续接提示', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    let interrupted = true;
    let resumeBatchCalls = 0;
    let listBatchCalls = 0;

    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => {
        listBatchCalls += 1;
        return {
          items: [{ batchId: 'batch-cont', host: 'codex', count: 2, remaining: 1, readyForReviewCount: 0, createdAt: '2026-12-24T00:00:00.000Z' }],
          nextOffset: null,
        };
      },
      getFeedbackBatch: async () => ({
        batchId: 'batch-cont',
        host: 'codex',
        interrupted,
        createdAt: '2026-12-24T00:00:00.000Z',
        items: [{ reviewId: 'r-2', status: interrupted ? 'continuable' : 'queued', title: '继续处理剩余项' }],
      }),
      handoffBatch: async () => ({ instruction: '请继续处理剩余项' }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true, resolvedPath: '/usr/local/bin/codex' },
      }),
      listAIHostRuns: async () => ({
        items: [{ runId: 'run-prev', batchId: 'batch-cont', host: 'codex', status: 'stopped', sessionId: 'sess-prev', finishedAt: '2026-12-24T07:00:00.000Z' }],
        nextOffset: null,
      }),
      resumeFeedbackBatch: async (batchId: string) => {
        assert.equal(batchId, 'batch-cont');
        resumeBatchCalls += 1;
        interrupted = false;
        return { batchId };
      },
      onAIHostState: () => () => {},
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    const continueBtn = env.root.querySelector('[data-handoff-continue-batch]')!;
    assert.ok(continueBtn, 'interrupted 状态下应展示「继续剩余问题」按钮');
    const beforeListCalls = listBatchCalls;
    continueBtn.click();
    await waitTicks(10);

    assert.equal(resumeBatchCalls, 1);
    assert.ok(listBatchCalls > beforeListCalls, '继续剩余问题后应刷新批次列表');
    const msg = env.root.querySelector('.c-handoff-message')!.textContent;
    assert.match(msg, /已准备继续剩余问题/u);
    assert.match(msg, /启动 Agent/u);
    assert.match(msg, /续接上次会话/u);
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页启动 Agent 前未检测到任何本机 Agent 时拦截执行并提醒前往设置手动同步', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    let startCalled = 0;
    env.win.stonemarkFlowContext = () => ({ workspaceId: 'ws-1' });
    env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: 'ws-1' }) };
    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => ({
        items: [{ batchId: 'batch-no-agent', host: 'codex', count: 1, remaining: 1, createdAt: '2026-12-20T08:00:00.000Z' }],
      }),
      getFeedbackBatch: async () => ({
        batchId: 'batch-no-agent',
        host: 'codex',
        items: [{ reviewId: 'r-1', title: '按钮间距调整', status: 'unclaimed' }],
      }),
      listAIHostRuns: async () => ({ items: [] }),
      handoffBatch: async () => ({ instruction: '请处理 batch-no-agent' }),
      getAIHostConfiguration: async () => ({
        configuration: { host: 'codex', command: null, args: [], provider: null, model: null, version: 1 },
        discovery: { available: false, command: null, args: [], message: '未找到 codex' },
      }),
      checkAgentLaunchReadiness: async () => ({
        anyInstalled: false,
        anyExecutable: false,
        anyBound: false,
        targetAgent: null,
        needsReminder: 'no_agent_found',
        reminderTitle: '未检测到本机可用的 Agent',
        reminderMessage: '当前电脑上尚未检测到受支持的 Agent，请前往「设置 → Agent 接入」手动同步。',
      }),
      startAIHostRun: async () => { startCalled += 1; return { run: { runId: 'run-x', status: 'running' } }; },
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, { batchId: 'batch-no-agent' }, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    const startBtn = env.root.querySelector('[data-handoff-start-host]');
    assert.ok(startBtn, '应渲染启动 Agent 按钮');
    startBtn.click();
    await waitTicks(8);

    assert.equal(startCalled, 0, '未检测到本机任何 Agent 时不得直接启动执行');
    const alertBox = env.root.querySelector('[data-handoff-agent-alert="no_agent_found"]');
    assert.ok(alertBox, '应渲染未检测到本机 Agent 的提醒卡片');
    assert.match(alertBox.textContent, /未检测到本机可用的 Agent/u);

    const goSettingsBtn = env.root.querySelector('[data-handoff-open-agent-settings]');
    assert.ok(goSettingsBtn, '应提供前往设置手动同步的按钮');
    goSettingsBtn.click();
    await waitTicks(4);
    assert.equal(env.win.location.hash, '#/settings?tab=ai');
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页启动 Agent 前发现目标 Agent 未绑定时支持一键同步并继续启动', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  try {
    const bindCalls: string[] = [];
    let startCalled = 0;
    env.win.stonemarkFlowContext = () => ({ workspaceId: 'ws-1' });
    env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: 'ws-1' }) };
    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => ({
        items: [{ batchId: 'batch-unbound-agent', host: 'claude-code', count: 1, remaining: 1, createdAt: '2026-12-20T08:00:00.000Z' }],
      }),
      getFeedbackBatch: async () => ({
        batchId: 'batch-unbound-agent',
        host: 'claude-code',
        items: [{ reviewId: 'r-2', title: '导航栏高度调整', status: 'unclaimed' }],
      }),
      listAIHostRuns: async () => ({ items: [] }),
      handoffBatch: async () => ({ instruction: '请处理 batch-unbound-agent' }),
      getAIHostConfiguration: async () => ({
        configuration: { host: 'claude-code', command: null, args: [], provider: null, model: null, version: 1 },
        discovery: { available: true, command: '/usr/local/bin/claude', args: [], message: '已找到' },
      }),
      checkAgentLaunchReadiness: async () => ({
        anyInstalled: true,
        anyExecutable: true,
        anyBound: false,
        targetAgent: { agent: 'claude-code', label: 'Claude Code', status: 'unbound' },
        needsReminder: 'target_not_bound',
        reminderTitle: 'Claude Code 尚未绑定 StoneMark',
        reminderMessage: '可点击下方「同步并继续启动」，或前往设置手动同步。',
      }),
      bindAgent: async (agent: string) => {
        bindCalls.push(agent);
        return { agent, ok: true, changed: true };
      },
      startAIHostRun: async () => { startCalled += 1; return { run: { runId: 'run-bound-1', status: 'running' } }; },
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, { batchId: 'batch-unbound-agent' }, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    env.root.querySelector('[data-handoff-start-host]')!.click();
    await waitTicks(8);
    assert.equal(startCalled, 0, '未绑定时应先弹出提醒');
    const syncAndStartBtn = env.root.querySelector('[data-handoff-sync-and-start]');
    assert.ok(syncAndStartBtn, '应提供同步并继续启动按钮');
    syncAndStartBtn.click();
    await waitTicks(10);

    assert.deepEqual(bindCalls, ['claude-code']);
    assert.equal(startCalled, 1, '同步完成后应继续启动 Agent 执行');
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页支持全局按项目维度与 AI 工具维度筛选，并自动切换批次所属工作区', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  let activeWorkspaceId: string | null = 'ws-alpha';
  const openedWorkspaces: string[] = [];
  try {
    env.win.stonemarkFlowContext = () => ({ workspaceId: activeWorkspaceId });
    env.win.stonemarkViewBridge = { snapshot: () => ({ workspaceId: activeWorkspaceId }) };
    env.win.stonemarkDesktop = {
      openRegistered: async (wid: string) => {
        openedWorkspaces.push(wid);
        activeWorkspaceId = wid;
        return { workspaceId: wid };
      },
      listGlobalHandoffs: async () => ({
        projects: [
          { workspaceId: 'ws-alpha', projectName: 'Alpha 原型' },
          { workspaceId: 'ws-beta', projectName: 'Beta 原型' },
        ],
        items: [
          { batchId: 'b-alpha-agy', workspaceId: 'ws-alpha', projectName: 'Alpha 原型', host: 'antigravity', count: 2, remaining: 2, readyForReviewCount: 0, createdAt: '2026-12-24T10:00:00.000Z' },
          { batchId: 'b-beta-codex', workspaceId: 'ws-beta', projectName: 'Beta 原型', host: 'codex', count: 1, remaining: 1, readyForReviewCount: 0, createdAt: '2026-12-24T09:00:00.000Z' },
        ],
      }),
      getFeedbackBatch: async (batchId: string) => ({
        batchId,
        host: batchId.includes('codex') ? 'codex' : 'antigravity',
        createdAt: '2026-12-24T10:00:00.000Z',
        items: [{ reviewId: `r-${batchId}`, status: 'queued', title: `问题 ${batchId}` }],
      }),
      handoffBatch: async (batchId: string) => ({ instruction: `指令 ${batchId}` }),
      getAIHostConfiguration: async (host: string) => ({
        configuration: { host, command: null, args: [], provider: null, model: null },
        discovery: { available: true },
      }),
      listAIHostRuns: async () => ({ items: [], nextOffset: null }),
      onAIHostState: () => () => {},
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, {}, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(10);

    const toolbar = env.root.querySelector('[data-handoff-toolbar]')!;
    assert.equal(toolbar.hidden, false, '应显示项目与 AI 工具双维度筛选栏');
    assert.equal(env.root.querySelectorAll('[data-batch-item]').length, 2, '默认全部项目+全部工具应显示 2 个批次');

    // 按 AI 工具维度筛选 Codex -> 自动切到 ws-beta 并仅展示 Codex 批次
    const codexTab = env.root.querySelector('[data-handoff-host-tab="codex"]')!;
    assert.ok(codexTab, '应包含 Codex 工具维度筛选按钮');
    codexTab.click();
    await waitTicks(10);
    assert.equal(env.root.querySelectorAll('[data-batch-item]').length, 1);
    assert.ok(env.root.querySelector('[data-batch-item="b-beta-codex"]'));
    assert.ok(openedWorkspaces.includes('ws-beta'), '选中另一项目的批次时应自动切换工作区');

    // 切回全部工具并按项目维度筛选 Alpha
    env.root.querySelector('[data-handoff-host-tab="all"]')!.click();
    await waitTicks(10);
    const projectSelect = env.root.querySelector('[data-handoff-project-filter]')!;
    projectSelect.value = 'ws-alpha';
    projectSelect.dispatchEvent({ type: 'change' });
    await waitTicks(10);
    assert.equal(env.root.querySelectorAll('[data-batch-item]').length, 1);
    assert.ok(env.root.querySelector('[data-batch-item="b-alpha-agy"]'));
    assert.equal(activeWorkspaceId, 'ws-alpha');
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('交接页对 blocked/continuable 问题提供原地补充说明、保存并续接 AI 与退回待提交完整闭环', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];
  const comments: Array<{ reviewId: string; text: string }> = [];
  const startedRuns: Array<Record<string, unknown>> = [];
  const returnedCalls: Array<{ reviewId: string; reason: string; batchId?: string }> = [];
  let blockedStatus = 'continuable';

  try {
    env.win.stonemarkDesktop = {
      listFeedbackBatches: async () => ({
        items: [{ batchId: 'b-clarify', host: 'antigravity', count: 3, remaining: 2, readyForReviewCount: 1, createdAt: '2026-12-30T06:34:00.000Z' }],
        nextOffset: null,
      }),
      getFeedbackBatch: async () => ({
        batchId: 'b-clarify',
        host: 'antigravity',
        createdAt: '2026-12-30T06:34:00.000Z',
        items: [
          { reviewId: 'r-ok', status: 'readyForReview', reviewRevisionId: 'R27', title: '去掉冗余筛选框', report: { result: 'fixed', note: '已移除筛选框' } },
          {
            reviewId: 'r-blocked',
            status: blockedStatus,
            targetRevisionId: 'R26',
            title: '这个地方调整一下',
            report: { result: 'blocked', reason: '未说明具体意图', note: '请补充具体修改要求后再处理。' },
          },
          {
            reviewId: 'r-reloc',
            status: 'needsRelocation',
            targetRevisionId: 'R26',
            title: '按钮文案对齐',
            report: { result: 'needsRelocation', reason: 'missing', note: '原目标元素缺失' },
          },
        ],
      }),
      handoffBatch: async () => ({ instruction: '请处理批次 b-clarify' }),
      getAIHostConfiguration: async () => ({
        configuration: { host: 'antigravity', command: 'agy', args: [], provider: null, model: null },
        discovery: { available: true },
      }),
      listAIHostRuns: async () => ({
        items: [{
          runId: 'run-prev-99',
          batchId: 'b-clarify',
          host: 'antigravity',
          status: 'succeeded',
          sessionId: 'sess-agy-99',
          finishedAt: '2026-12-30T06:43:00.000Z',
        }],
        nextOffset: null,
      }),
      commentFeedbackIssue: async (reviewId: string, text: string) => {
        comments.push({ reviewId, text });
        return { item: { reviewId }, history: [] };
      },
      startAIHostRun: async (input: Record<string, unknown>) => {
        startedRuns.push(input);
        return { run: { runId: 'run-resumed-100', status: 'starting' } };
      },
      returnUnfinishedIssue: async (reviewId: string, reason: string, batchId?: string) => {
        returnedCalls.push({ reviewId, reason, batchId });
        blockedStatus = 'returned';
        return { reviewId, status: 'returned' };
      },
      onAIHostState: () => () => {},
    };

    const { mountHandoff } = await import(pathToFileURL(path.resolve('src/desktop/views/handoff.js')).href);
    await mountHandoff(env.root, { batchId: 'b-clarify' }, {
      isCurrent: () => true,
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(10);

    // 1. 进度条细分显示「待验收 1 · 需补充 1 · 需重定位 1」
    const progressLabel = env.root.querySelector('.c-handoff-progress-label')!.textContent;
    assert.match(progressLabel, /待验收 1/u);
    assert.match(progressLabel, /需补充 1/u);
    assert.match(progressLabel, /需重定位 1/u);

    // 2. blocked 行不再显示笼统的「待处理」，而是「需补充说明」并提供「补充说明」与「查看详情」按钮；needsRelocation 提供「去重新定位」
    const blockedRow = env.root.querySelector('[data-handoff-item="r-blocked"]')!;
    assert.match(blockedRow.querySelector('.c-handoff-row-status')!.textContent, /需补充说明/u);
    const clarifyBtn = blockedRow.querySelector('[data-clarify-issue="r-blocked"]')!;
    assert.ok(clarifyBtn, '阻塞项应渲染「补充说明」主操作按钮');
    assert.ok(blockedRow.querySelector('[data-detail-issue="r-blocked"]'), '阻塞项应提供「查看详情」按钮');
    assert.ok(env.root.querySelector('[data-relocate-issue="r-reloc"]'), '待重定位项应提供「去重新定位」按钮');

    // 3. 点击「补充说明」原地展开回复框，填写后点击「保存并续接 AI」-> 写评论并自动续接上次会话
    clarifyBtn.click();
    await waitTicks(4);
    const input = blockedRow.querySelector('[data-clarify-input="r-blocked"]')!;
    assert.ok(input, '点击补充说明应原地展开回复输入框');
    input.value = '去掉主审人标签，仅保留发布确认按钮';
    input.dispatchEvent({ type: 'input' });
    blockedRow.querySelector('[data-clarify-save-resume="r-blocked"]')!.click();
    await waitTicks(10);

    assert.deepEqual(comments, [{ reviewId: 'r-blocked', text: '去掉主审人标签，仅保留发布确认按钮' }]);
    assert.equal(startedRuns.length, 1);
    assert.equal(startedRuns[0]?.batchId, 'b-clarify');
    assert.equal(startedRuns[0]?.previousRunId, 'run-prev-99', '保存并续接应优先复用最近可续接会话');
    assert.match(blockedRow.querySelector('.c-handoff-row-status')!.textContent, /已补充 · 待续接/u);

    // 4. 再次展开点击「退回待提交（重编/删除）」-> 调用 returnUnfinishedIssue 并切换为「已退回待提交」
    blockedRow.querySelector('[data-clarify-issue="r-blocked"]')!.click();
    await waitTicks(4);
    blockedRow.querySelector('[data-return-unfinished="r-blocked"]')!.click();
    await waitTicks(10);

    assert.equal(returnedCalls.length, 1);
    assert.equal(returnedCalls[0]?.reviewId, 'r-blocked');
    assert.equal(returnedCalls[0]?.batchId, 'b-clarify');
    assert.match(blockedRow.querySelector('.c-handoff-row-status')!.textContent, /已退回待提交/u);
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});

test('问题详情页在各状态下均不渲染评论与补充说明卡片，但保留 blocked 反馈高亮与退回待提交操作', async () => {
  const env = installHandoffDomEnv();
  const cleanups: Array<() => void> = [];

  try {
    env.win.stonemarkDesktop = {
      getReviewVerification: async () => ({
        workspaceId: 'ws-1',
        reviewId: 'r-blocked-detail',
        batchId: 'b-clarify-88',
        targetRevisionId: 'R26',
        reviewRevisionId: null,
        item: {
          reviewId: 'r-blocked-detail',
          status: 'continuable',
          batchId: 'b-clarify-88',
          targetRevisionId: 'R26',
          report: { result: 'blocked', reason: '描述不清', note: '请补充具体修改要求后再处理。' },
          draft: {
            reviewId: 'r-blocked-detail',
            version: 1,
            fields: { expected: '这个地方调整一下', actual: '', reproduction: '', severity: 'normal' },
            evidence: { evidenceId: 'ev-1', revisionId: 'R26', path: 'proposal.html', viewport: { width: 1440, height: 900 } },
            attachments: [],
          },
        },
        sourceDraft: {
          reviewId: 'r-blocked-detail',
          version: 1,
          fields: { expected: '这个地方调整一下', actual: '', reproduction: '', severity: 'normal' },
          evidence: { evidenceId: 'ev-1', revisionId: 'R26', path: 'proposal.html', viewport: { width: 1440, height: 900 } },
          attachments: [],
        },
        history: [
          { sequence: 1, at: '2026-12-30T06:40:00.000Z', kind: 'report-blocked', message: '请补充具体修改要求后再处理。' },
        ],
      }),
      getFeedbackEvidence: async () => null,
      returnUnfinishedIssue: async () => ({ reviewId: 'r-blocked-detail', status: 'returned' }),
    };

    const { mountIssue } = await import(pathToFileURL(path.resolve('src/desktop/views/issue.js')).href);
    await mountIssue(env.root, { id: 'r-blocked-detail' }, {
      isCurrent: () => true,
      search: new URLSearchParams(),
      signal: { aborted: false },
      cleanup: (fn: () => void) => cleanups.push(fn),
    });
    await waitTicks(8);

    assert.equal(env.root.querySelector('[data-issue-comment-input]'), null, '问题详情页不应再渲染评论输入框');
    assert.equal(env.root.querySelector('[data-issue-comment-submit]'), null, '问题详情页不应再渲染发布评论按钮');
    assert.doesNotMatch(env.root.textContent, /评论与补充说明/u, '问题详情页不应再包含评论与补充说明卡片');
    assert.match(env.root.textContent, /AI 反馈（需补充说明）/u, '应保留 blocked 态的 AI 反馈高亮卡片');
    assert.ok(env.root.querySelector('[data-issue-return-unfinished="r-blocked-detail"]'), '应保留退回待提交操作按钮');
  } finally {
    for (const fn of cleanups) fn();
    env.restore();
  }
});
