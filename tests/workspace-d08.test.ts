import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceDatabase} from '../src/workspace-service/database.js';
import type {BatchAttempt,FixReport,ReviewSubmit} from '../src/contracts/index.js';

const root=resolve('.artifacts/d08');
const project={schemaVersion:1 as const,projectId:'d08-project',name:'D08 样例',entryPageId:'detail',modules:[{id:'orders',directory:'订单 模块',pages:[{id:'detail',path:'detail.html',name:'订单详情'}]}]};
function dir(){mkdirSync(root,{recursive:true});return mkdtempSync(join(root,'case-'));}
function clean(path:string){const abs=realpathSync(path),rel=relative(realpathSync(root),abs);if(!rel||rel==='..'||rel.startsWith(`..${process.platform==='win32'?'\\':'/'}`)||isAbsolute(rel))throw Error('拒绝清理 D08 目录之外的路径');rmSync(abs,{recursive:true,force:true});}
function draft(id:string){return {reviewId:id,evidence:{evidenceId:`ev-${id}`,workspaceId:'ws-d08',revisionId:'R1',pageId:'detail',path:'订单 模块/detail.html',screenshot:`ev-${id}`,target:{kind:'element' as const,stonemarkId:`submit-${id}`},viewport:{width:1280,height:720},scroll:{x:0,y:0},capturedAt:new Date().toISOString()},fields:{expected:'保存后显示结果',actual:'结果没有显示',severity:'normal' as const,reproduction:'点击提交'},attachments:[]};}
function setup(db:WorkspaceDatabase){db!.publishRevision({project,contentSha256:'1'.repeat(64),files:[{path:'订单 模块/detail.html',sha256:'a'.repeat(64),sizeBytes:10},{path:'另一页.html',sha256:'b'.repeat(64),sizeBytes:11}]});for(const id of ['ev-review-1','ev-review-2','ev-review-3'])db!.referenceObject(id,{sha256:id.endsWith('1')?'c'.repeat(64):id.endsWith('2')?'d'.repeat(64):'e'.repeat(64),sizeBytes:20});}
function save(db:WorkspaceDatabase,id:string){const value=draft(id);db!.referenceObject(value.evidence.evidenceId,{sha256:id==='one'?'c'.repeat(64):id==='two'?'d'.repeat(64):'e'.repeat(64),sizeBytes:20});return db!.saveReviewDraft(value,null);}
function fixed(issueId:string,attempt:BatchAttempt,changes:Extract<FixReport,{result:'fixed'}>['changes'],requestId='report-1'):ReviewSubmit{return {workspaceId:'ws-d08',batchId:attempt.batchId,attemptId:attempt.attemptId,requestId,items:[{reviewId:issueId,result:'fixed',note:'已完成并确认目标',targetCheck:{checkedRevisionId:attempt.baseRevisionId,evidenceRevisionId:'R1',targetRevisionId:'R1',outcome:'unique',rationale:'在开始修订中找到唯一目标'},retestMethod:'重新提交表单',changes}]};}
function publish(db:WorkspaceDatabase,number:2|3,detailHash:string,extraHash:string){return db!.publishRevision({project,contentSha256:String(number).repeat(64),files:[{path:'订单 模块/detail.html',sha256:detailHash,sizeBytes:10},{path:'另一页.html',sha256:extraHash,sizeBytes:11}]});}

test('D08 只提交所选草稿且严格匹配版本、requestId 幂等并冻结已发布内容',()=>{const d=dir();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(d,'ws-d08');setup(db);const first=save(db,'one'),second=save(db,'two');assert.equal(db!.listReviewIssues('draft',0).items.length,2);assert.throws(()=>db!.createFeedbackBatch({requestId:'request-a',host:'codex',items:[{reviewId:'one',version:first.version+1}]}),{code:'REVIEW_DRAFT_CONFLICT'});const input={requestId:'request-a',host:'codex' as const,items:[{reviewId:'one',version:first.version}]};const batch=db!.createFeedbackBatch(input);assert.equal(batch.items.length,1);assert.equal(batch.items[0]?.status,'unclaimed');assert.equal(db!.createFeedbackBatch(input).batchId,batch.batchId);assert.throws(()=>db!.createFeedbackBatch({...input,host:'dsh'}),{code:'FEEDBACK_CONFLICT'});assert.throws(()=>db!.saveReviewDraft({...draft('one'),fields:{...draft('one').fields,actual:'覆盖'}},1),{code:'REVIEW_DRAFT_PUBLISHED'});assert.equal(db!.getReviewIssue('two')?.item.status,'draft');}finally{db?.close();clean(d);}});

test('D08 保存中拒绝领取、领取幂等且固定回报不匹配基线修订',()=>{const d=dir();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(d,'ws-d08');setup(db);const value=save(db,'one'),batch=db!.createFeedbackBatch({requestId:'request-b',host:'claude-code',items:[{reviewId:'one',version:value.version}]});db!.setRevisionSaving(true);assert.throws(()=>db!.claimBatch(batch.batchId,'claim-1'),{code:'WORKSPACE_SAVING'});db!.setRevisionSaving(false);const attempt=db!.claimBatch(batch.batchId,'claim-1');assert.deepEqual(db!.claimBatch(batch.batchId,'claim-1'),attempt);assert.equal(attempt.baseRevisionId,'R1');const forged=fixed('one',attempt,[{path:'订单 模块/detail.html',state:'present',sha256:'a'.repeat(64)}],'report-base');assert.equal(db!.submitFeedbackFix(forged)[0]?.status,'waitingRevision');assert.equal(db!.getFeedbackBatch(batch.batchId)?.attempt?.attemptId,attempt.attemptId);const request=fixed('one',attempt,[{path:'订单 模块/detail.html',state:'present',sha256:'f'.repeat(64)}],'report-2');const result=db!.submitFeedbackFix(request);assert.equal(result[0]?.status,'waitingRevision');assert.deepEqual(db!.submitFeedbackFix(request),result);assert.throws(()=>db!.submitFeedbackFix({...request,items:[{...request.items[0]!,note:'different'}]}),{code:'FEEDBACK_CONFLICT'});assert.throws(()=>db!.submitFeedbackFix({...request,requestId:'late',attemptId:'wrong'}),{code:'ATTEMPT_NOT_FOUND'});db!.finishAttempt(batch.batchId,attempt.attemptId);assert.equal(db!.getFeedbackBatch(batch.batchId)?.attempt,null);assert.equal(db!.resumeFeedbackBatch(batch.batchId).items[0]?.status,'waitingRevision');publish(db!,2,'f'.repeat(64),'8'.repeat(64));const issue=db!.getReviewIssue('one')!.item;assert.equal(issue.status,'readyForReview');assert.equal(issue.reviewRevisionId,'R2');assert.equal(db!.decideFeedbackIssue('one','R2','pass','复验通过').status,'passed');assert.equal(db!.getReviewIssue('one')?.history.at(-1)?.kind,'passed');}finally{db?.close();clean(d);}});

test('D08 部分回报续领剩余项、退回后展示新草稿而旧批次保留快照',()=>{const d=dir();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(d,'ws-d08');setup(db);const one=save(db,'one'),two=save(db,'two'),batch=db!.createFeedbackBatch({requestId:'request-c',host:'dsh',items:[{reviewId:'one',version:one.version},{reviewId:'two',version:two.version}]});const attempt=db!.claimBatch(batch.batchId,'claim-c1');assert.deepEqual(attempt.itemIds,['one','two']);publish(db!,2,'f'.repeat(64),'8'.repeat(64));const req=fixed('one',attempt,[{path:'订单 模块/detail.html',state:'present',sha256:'f'.repeat(64)}],'partial-one');req.items.push({reviewId:'two',result:'blocked',note:'等待产品确认',reason:'缺少业务规则'});const returned=db!.submitFeedbackFix({...req,finishAttempt:true});assert.deepEqual(returned.map(v=>v.status),['readyForReview','continuable']);assert.equal(db!.resumeFeedbackBatch(batch.batchId).attempt,null);const next=db!.claimBatch(batch.batchId,'claim-c2');assert.deepEqual(next.itemIds,['two']);const noChangeItem:Extract<FixReport,{result:'noChange'}>={reviewId:'two',result:'noChange',note:'现有行为符合要求',targetCheck:{checkedRevisionId:'R2',evidenceRevisionId:'R1',targetRevisionId:'R1',outcome:'manuallyConfirmed',rationale:'按验收要求手动核对'},retestMethod:'重新操作审核流程',checkedFiles:[{path:'订单 模块/detail.html',sha256:'f'.repeat(64)}]};const noChange:ReviewSubmit={workspaceId:'ws-d08',batchId:batch.batchId,attemptId:next.attemptId,requestId:'report-no-change',items:[noChangeItem]};assert.throws(()=>db!.submitFeedbackFix({...noChange,requestId:'invalid-check',items:[{...noChangeItem,checkedFiles:[{path:'订单 模块/detail.html',sha256:'a'.repeat(64)}]}]}),{code:'INVALID_FEEDBACK'});assert.throws(()=>db!.submitFeedbackFix({...noChange,requestId:'older-check',items:[{...noChangeItem,targetCheck:{...noChangeItem.targetCheck,checkedRevisionId:'R1'}}]}),{code:'INVALID_FEEDBACK'});assert.equal(db!.submitFeedbackFix(noChange)[0]?.reviewRevisionId,'R2');db!.finishAttempt(batch.batchId,next.attemptId);assert.equal(db!.decideFeedbackIssue('two','R2','return','仍需补充说明').status,'returned');assert.equal(db!.addFeedbackComment('two','请说明错误提示内容').history.at(-1)?.kind,'comment');const current=db!.getReviewDraft('two')!;const newer=db!.saveReviewDraft({...draft('two'),evidence:current.evidence,fields:{...draft('two').fields,expected:'补充后显示可访问错误提示'}},two.version);assert.equal(db!.getReviewIssue('two')?.item.draft.fields.expected,'补充后显示可访问错误提示');assert.equal(db!.listReviewIssues('returned',0).items[0]?.draft.fields.expected,'补充后显示可访问错误提示');const nextBatch=db!.createFeedbackBatch({requestId:'request-d',host:'codex',items:[{reviewId:'two',version:newer.version}]});assert.notEqual(nextBatch.batchId,batch.batchId);assert.equal(db!.getFeedbackBatch(batch.batchId)?.items[1]?.status,'returned');assert.equal(db!.getFeedbackBatch(batch.batchId)?.items[1]?.draft.fields.expected,'保存后显示结果');}finally{db?.close();clean(d);}});

test('D08 V3 升级保留 D07 草稿和旧批次数据',()=>{const d=dir();let db:WorkspaceDatabase|undefined;let raw:DatabaseSync|undefined;try{db=new WorkspaceDatabase(d,'ws-d08');setup(db);save(db,'one');db!.saveBatch({batchId:'legacy-batch',workspaceId:'ws-d08',items:[{reviewId:'legacy-review',evidenceId:'old-evidence',evidenceRevisionId:'R1',targetRevisionId:'R1'}]});db!.close();db=undefined;raw=new DatabaseSync(join(d,'reviews.sqlite3'));raw.exec('DROP TABLE ai_host_runs;DROP TABLE ai_host_configurations;DROP TABLE published_review_targets;DROP TABLE published_flows;DROP TABLE replay_runs;DROP TABLE recorded_flows;DROP TABLE feedback_submissions;DROP TABLE feedback_events;DROP TABLE review_issues;DROP TABLE feedback_batches;PRAGMA user_version=3');raw.close();raw=undefined;db=new WorkspaceDatabase(d,'ws-d08');assert.equal(db!.getReviewDraft('one')?.version,1);assert.equal(db!.getState().batchCount,1);assert.equal(db!.listReviewIssues('draft',0).items[0]?.reviewId,'one');}finally{raw?.close();db?.close();clean(d);}});
test('D08 待重定位草稿只可改定位并保留原证据与附件',()=>{const d=dir();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(d,'ws-d08');setup(db);db!.referenceObject('attachment-one',{sha256:'9'.repeat(64),sizeBytes:6});db!.referenceObject('ev-one',{sha256:'c'.repeat(64),sizeBytes:20});const input={...draft('one'),attachments:[{evidenceId:'attachment-one',fileName:'日志.txt',sizeBytes:6}]};const saved=db!.saveReviewDraft(input,null),batch=db!.createFeedbackBatch({requestId:'request-relocate',host:'codex',items:[{reviewId:'one',version:saved.version}]}),attempt=db!.claimBatch(batch.batchId,'claim-relocate');publish(db!,2,'f'.repeat(64),'8'.repeat(64));db!.submitFeedbackFix({workspaceId:'ws-d08',batchId:batch.batchId,attemptId:attempt.attemptId,requestId:'report-relocate',items:[{reviewId:'one',result:'needsRelocation',note:'原目标不唯一',reason:'ambiguous',evidenceRevisionId:'R1'}]});db!.finishAttempt(batch.batchId,attempt.attemptId);const current=db!.getReviewDraft('one')!;const relocation={revisionId:'R2',pageId:'detail',path:'订单 模块/detail.html',target:{kind:'element' as const,stonemarkId:'relocated-submit'},confirmedAt:new Date().toISOString()};assert.throws(()=>db!.saveReviewDraft({...input,fields:{...input.fields,actual:'被改写'} ,relocation},current.version),{code:'REVIEW_DRAFT_PUBLISHED'});assert.throws(()=>db!.saveReviewDraft({...input,attachments:[{...input.attachments[0]!,sizeBytes:5}],relocation},current.version),{code:'REVIEW_DRAFT_PUBLISHED'});const confirmed=db!.saveReviewDraft({...input,evidence:current.evidence,fields:current.fields,attachments:current.attachments,relocation},current.version);assert.equal(confirmed.evidence.revisionId,'R1');assert.equal(confirmed.evidence.screenshot,'ev-one');assert.equal(confirmed.relocation?.revisionId,'R2');assert.equal(db!.getReviewIssue('one')?.item.targetRevisionId,'R2');assert.equal(db!.claimBatch(batch.batchId,'claim-relocated').itemIds[0],'one');}finally{db?.close();clean(d);}});

test('D08 archivePassedIssues 仅移出已通过记录、保留留痕与详情、支持幂等并在全员移出且无活跃尝试时隐藏下发批次',()=>{
  const d=dir();
  let db:WorkspaceDatabase|undefined;
  try{
    db=new WorkspaceDatabase(d,'ws-d08');
    setup(db);
    const one=save(db,'one');
    const two=save(db,'two');
    const three=save(db,'three'); // 保持 draft 状态
    assert.equal(three.reviewId,'three');

    // 批次 A 包含 one + two，批次 B 单独包含另一条（用于验证存在活跃 attempt 时不隐藏）
    const fourDraft={...draft('four'),evidence:{...draft('four').evidence,evidenceId:'ev-four',screenshot:'ev-four'}};
    db.referenceObject('ev-four',{sha256:'7'.repeat(64),sizeBytes:20});
    const four=db.saveReviewDraft(fourDraft,null);

    const batchA=db.createFeedbackBatch({
      requestId:'req-archive-a',
      host:'codex',
      items:[{reviewId:'one',version:one.version},{reviewId:'two',version:two.version}],
    });
    const attemptA=db.claimBatch(batchA.batchId,'claim-archive-a');
    publish(db,2,'f'.repeat(64),'8'.repeat(64));
    db.submitFeedbackFix({
      workspaceId:'ws-d08',
      batchId:batchA.batchId,
      attemptId:attemptA.attemptId,
      requestId:'submit-archive-a',
      items:[
        {reviewId:'one',result:'fixed',note:'已修 one',targetCheck:{checkedRevisionId:'R1',evidenceRevisionId:'R1',targetRevisionId:'R1',outcome:'unique',rationale:'唯一'},retestMethod:'刷新',changes:[{path:'订单 模块/detail.html',state:'present',sha256:'f'.repeat(64)}]},
        {reviewId:'two',result:'fixed',note:'已修 two',targetCheck:{checkedRevisionId:'R1',evidenceRevisionId:'R1',targetRevisionId:'R1',outcome:'unique',rationale:'唯一'},retestMethod:'刷新',changes:[{path:'订单 模块/detail.html',state:'present',sha256:'f'.repeat(64)}]},
      ],
      finishAttempt:true,
    });
    db.decideFeedbackIssue('one','R2','pass','one 复验通过');
    // two 此时仍为 readyForReview，three 为 draft

    // 1) 混选移出：仅 passed(one) 被移出，readyForReview(two)、draft(three)、不存在 ID 均跳过；批次 A 尚未全员移出故不隐藏
    const updatedBefore=db.getReviewIssue('one')!.item.updatedAt;
    const res1=db.archivePassedIssues(['one','two','three','not-exist','one']);
    assert.deepEqual(res1,{archivedIds:['one'],skippedIds:['two','three','not-exist'],hiddenBatchIds:[]});

    // 校验留痕与详情：archivedAt 写入、updatedAt 保持不变、feedback_events 记录 archived 事件
    const detailOne=db.getReviewIssue('one')!;
    assert.equal(detailOne.item.status,'passed');
    assert.ok(detailOne.item.archivedAt,'已移出问题应记录 archivedAt');
    assert.equal(detailOne.item.updatedAt,updatedBefore,'移出列表不应篡改原 updatedAt');
    assert.equal(detailOne.history.at(-1)?.kind,'archived');

    // 默认 listReviewIssues 过滤已移出项，includeArchived=true 可追溯
    assert.deepEqual(db.listReviewIssues(null,0).items.map(i=>i.reviewId).sort(),['four','three','two']);
    assert.deepEqual(db.listReviewIssues('passed',0).items,[]);
    assert.deepEqual(db.listReviewIssues('passed',0,true).items.map(i=>i.reviewId),['one']);
    assert.equal(db.listFeedbackBatches(0).items.some(b=>b.batchId===batchA.batchId),true,'批次 A 尚有未移出项不应隐藏');

    // 2) 幂等调用：不重复追加事件、sequence 不递增
    const seqBefore=db.getState().sequence;
    const eventsBefore=db.getReviewIssue('one')!.history.length;
    const resIdempotent=db.archivePassedIssues(['one']);
    assert.deepEqual(resIdempotent,{archivedIds:['one'],skippedIds:[],hiddenBatchIds:[]});
    assert.equal(db.getState().sequence,seqBefore,'重复移出同一问题应保持幂等不递增 sequence');
    assert.equal(db.getReviewIssue('one')!.history.length,eventsBefore,'重复移出不应重复写 archived 事件');

    // 3) two 也通过并移出后，批次 A 全员通过且全员移出且无活跃 attempt -> 返回 hiddenBatchIds 并从默认列表隐藏
    db.decideFeedbackIssue('two','R2','pass','two 复验通过');
    const res2=db.archivePassedIssues(['two']);
    assert.deepEqual(res2,{archivedIds:['two'],skippedIds:[],hiddenBatchIds:[batchA.batchId]});
    assert.equal(db.listFeedbackBatches(0).items.some(b=>b.batchId===batchA.batchId),false,'全员移出的批次 A 应从默认交接列表隐藏');
    assert.equal(db.listFeedbackBatches(0,true).items.some(b=>b.batchId===batchA.batchId),true,'includeArchived=true 仍可追溯批次 A');
    const batchADetail=db.getFeedbackBatch(batchA.batchId)!;
    assert.equal(batchADetail.items.length,2,'getFeedbackBatch 按 ID 仍可查到完整留痕');
    assert.ok(batchADetail.items.every(item=>item.status==='passed'&&Boolean(item.archivedAt)));

    // 4) 批次 B：存在活跃 attempt 时即使全员 passed 且已移出，也不得隐藏；finishAttempt 后自动隐藏
    const batchB=db.createFeedbackBatch({
      requestId:'req-archive-b',
      host:'dsh',
      items:[{reviewId:'four',version:four.version}],
    });
    const attemptB=db.claimBatch(batchB.batchId,'claim-archive-b');
    db.submitFeedbackFix({
      workspaceId:'ws-d08',
      batchId:batchB.batchId,
      attemptId:attemptB.attemptId,
      requestId:'submit-archive-b',
      items:[{reviewId:'four',result:'noChange',note:'已符合预期',targetCheck:{checkedRevisionId:'R2',evidenceRevisionId:'R1',targetRevisionId:'R1',outcome:'manuallyConfirmed',rationale:'手动核对'},retestMethod:'复核',checkedFiles:[{path:'订单 模块/detail.html',sha256:'f'.repeat(64)}]}],
      finishAttempt:false,
    });
    db.decideFeedbackIssue('four','R2','pass','four 通过');
    const resBActive=db.archivePassedIssues(['four']);
    assert.deepEqual(resBActive,{archivedIds:['four'],skippedIds:[],hiddenBatchIds:[]},'存在活跃 attempt 时不得隐藏批次 B');
    assert.equal(db.listFeedbackBatches(0).items.some(b=>b.batchId===batchB.batchId),true,'活跃 attempt 期间批次 B 仍可见');

    db.finishAttempt(batchB.batchId,attemptB.attemptId);
    assert.equal(db.listFeedbackBatches(0).items.some(b=>b.batchId===batchB.batchId),false,'结束活跃 attempt 后全员已移出的批次 B 自动隐藏');
    assert.equal(db.listFeedbackBatches(0,true).items.some(b=>b.batchId===batchB.batchId),true);
    assert.ok(db.getFeedbackBatch(batchB.batchId),'隐藏后 getFeedbackBatch 仍可按 ID 查回');
  }finally{
    db?.close();
    clean(d);
  }
});

test('D08 blocked 问题支持补充评论透传给下一次续领，也支持安全退回待提交重新编辑',()=>{
  const d=dir();
  let db:WorkspaceDatabase|undefined;
  try{
    db=new WorkspaceDatabase(d,'ws-d08');
    setup(db);
    const one=save(db,'clarify-1'),two=save(db,'clarify-2');
    const batch=db.createFeedbackBatch({
      requestId:'req-clarify',
      host:'antigravity',
      items:[{reviewId:'clarify-1',version:one.version},{reviewId:'clarify-2',version:two.version}],
    });
    const attempt=db.claimBatch(batch.batchId,'claim-clarify-1');
    publish(db,2,'f'.repeat(64),'8'.repeat(64));
    const req=fixed('clarify-1',attempt,[{path:'订单 模块/detail.html',state:'present',sha256:'f'.repeat(64)}],'sub-clarify-1');
    req.items.push({reviewId:'clarify-2',result:'blocked',note:'描述仅写了调整一下，请补充具体要求',reason:'缺少明确修改要求'});
    db.submitFeedbackFix({...req,finishAttempt:false});

    // 活跃 attempt 期间禁止退回未完成项，防止与 AI 并发冲突
    assert.throws(()=>db!.returnUnfinishedFeedbackIssue('clarify-2','活动期间退回',batch.batchId),{code:'ATTEMPT_ACTIVE'});
    db.finishAttempt(batch.batchId,attempt.attemptId);

    // readyForReview 禁止走未完成退回接口，必须走正常验收
    assert.throws(()=>db!.returnUnfinishedFeedbackIssue('clarify-1','跳过验收',batch.batchId),{code:'INVALID_REVIEW_STATE'});

    // 1) 补充说明后，getPublishedReview 历史可查到最新 comment，且再次 claimBatch 仅领取 clarify-2
    db.addFeedbackComment('clarify-2','请去掉主审人标签，仅保留发布确认按钮');
    const published=db.getPublishedReview(batch.batchId,'clarify-2');
    assert.ok(published?.history.some(e=>e.kind==='comment'&&e.message.includes('去掉主审人标签')));
    const attempt2=db.claimBatch(batch.batchId,'claim-clarify-2');
    assert.deepEqual(attempt2.itemIds,['clarify-2']);
    db.finishAttempt(batch.batchId,attempt2.attemptId);

    // 2) 若人工决定退回待提交（重编/删除），continuable 可安全转为 returned 并允许更新草稿
    const returned=db.returnUnfinishedFeedbackIssue('clarify-2','回到工作台重新描述需求',batch.batchId);
    assert.equal(returned.status,'returned');
    const currentDraft=db.getReviewDraft('clarify-2')!;
    const edited=db.saveReviewDraft({...draft('clarify-2'),evidence:currentDraft.evidence,fields:{...currentDraft.fields,expected:'改为单人确认卡片'}},currentDraft.version);
    assert.equal(edited.fields.expected,'改为单人确认卡片');
  }finally{
    db?.close();
    clean(d);
  }
});
