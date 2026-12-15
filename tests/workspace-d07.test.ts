import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {dirname,join,resolve,relative,isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceDatabase} from '../src/workspace-service/database.js';
import {createWorkspaceArchive,readSafeZip,readSnapshotTransferData,removeSafeZipStage} from '../src/workspace-service/workspace-transfer.js';
import {validateTransferTables} from '../src/workspace-service/transfer-validator.js';
import {requestWorkspaceTransport} from '../src/workspace-service/transport.js';

const base=resolve('.artifacts/d07');
const project={schemaVersion:1 as const,projectId:'draft-project',name:'草稿项目',entryPageId:'home',modules:[{id:'main',directory:'Orders pages',pages:[{id:'home',path:'detail.html',name:'详情'}]}]};
function folder(){mkdirSync(base,{recursive:true});return mkdtempSync(join(base,'case-'));}
function cleanup(path:string){const abs=realpathSync(path),rel=relative(realpathSync(base),abs);if(!rel||rel==='..'||rel.startsWith(`..${process.platform==='win32'?'\\':'/'}`)||isAbsolute(rel))throw new Error('拒绝清理任务目录之外的路径');rmSync(abs,{recursive:true,force:true});}
function payload(reviewId='review-1',evidenceId='ev-1',workspaceId='ws-1',revisionId='R1'){return {reviewId,evidence:{evidenceId,workspaceId,revisionId,pageId:'home',path:'Orders pages/detail.html',screenshot:evidenceId,target:{kind:'element' as const,stonemarkId:'submit'},viewport:{width:1280,height:720},scroll:{x:0,y:0},capturedAt:new Date().toISOString()},fields:{expected:'保存后应关闭',actual:'弹窗仍显示',severity:'high' as const,reproduction:'点击提交'},attachments:[]};}
function setup(db:WorkspaceDatabase){db.publishRevision({project,contentSha256:'1'.repeat(64),files:[{path:'Orders pages/detail.html',sha256:'a'.repeat(64),sizeBytes:9}]});db.referenceObject('ev-1',{sha256:'b'.repeat(64),sizeBytes:12});}
function revisionContentSha(files:Array<{path:string;sha256:string;sizeBytes:number}>):string{
  const hash=createHash('sha256').update('stonemark-revision-v1\0');
  for(const file of [...files].sort((left,right)=>left.path<right.path?-1:left.path>right.path?1:0)){
    hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
  }
  return hash.digest('hex');
}
test('D07 嵌套模块快照、CAS、冻结现场、重定位和重启读取',()=>{const dir=folder();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(dir,'ws-1');setup(db);const input=payload();const saved=db.saveReviewDraft(input,null);assert.equal(saved.version,1);assert.equal(db.saveReviewDraft(input,1).version,1);assert.equal(db.listReviewDrafts().items.length,1);db.publishRevision({project,contentSha256:'2'.repeat(64),files:[{path:'Orders pages/detail.html',sha256:'c'.repeat(64),sizeBytes:10}]});assert.throws(()=>db!.saveReviewDraft({...input,evidence:{...input.evidence,revisionId:'R404'}},1),{code:'INVALID_REVIEW_DRAFT'});assert.throws(()=>db!.saveReviewDraft({...input,fields:{...input.fields,actual:'changed'}},0),{code:'REVIEW_DRAFT_CONFLICT'});assert.throws(()=>db!.saveReviewDraft({...input,evidence:{...input.evidence,viewport:{width:800,height:600}}},1),{code:'INVALID_REVIEW_DRAFT'});const edited=db.saveReviewDraft({...input,fields:{...input.fields,actual:'已更新'},relocation:{revisionId:'R2',pageId:'home',path:'Orders pages/detail.html',target:{kind:'element',stonemarkId:'submit'},confirmedAt:new Date().toISOString()}},1);assert.equal(edited.version,2);assert.equal(edited.evidence.revisionId,'R1');assert.equal(edited.evidence.screenshot,'ev-1');assert.equal(edited.relocation?.revisionId,'R2');db.close();db=undefined;db=new WorkspaceDatabase(dir,'ws-1');assert.equal(db.getReviewDraft('review-1')?.fields.actual,'已更新');assert.equal(db.listReviewDrafts().items[0]?.evidence.screenshot,'ev-1');}finally{db?.close();cleanup(dir);}});
test('D07 拒绝附件尺寸失配及重复附件 ID',()=>{const dir=folder();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(dir,'ws-1');setup(db);db.referenceObject('attachment-1',{sha256:'d'.repeat(64),sizeBytes:5});const input=payload();assert.throws(()=>db!.saveReviewDraft({...input,attachments:[{evidenceId:'attachment-1',fileName:'日志.txt',sizeBytes:4}]},null),{code:'INVALID_REVIEW_DRAFT'});assert.throws(()=>db!.saveReviewDraft({...input,attachments:[{evidenceId:'attachment-1',fileName:'日志.txt',sizeBytes:5},{evidenceId:'attachment-1',fileName:'副本.txt',sizeBytes:5}]},null),{code:'INVALID_REVIEW_DRAFT'});}finally{db?.close();cleanup(dir);}});
test('旧 V2 数据升级时保留批次并建立草稿表',()=>{const dir=folder();let db:WorkspaceDatabase|undefined;try{db=new WorkspaceDatabase(dir,'ws-1');db.close();db=undefined;const raw=new DatabaseSync(join(dir,'reviews.sqlite3'));raw.exec("INSERT INTO batches(batch_id,payload) VALUES('legacy','{}'); DROP TABLE ai_host_runs; DROP TABLE ai_host_configurations; DROP TABLE published_review_targets; DROP TABLE published_flows; DROP TABLE replay_runs; DROP TABLE recorded_flows; DROP TABLE feedback_submissions; DROP TABLE feedback_events; DROP TABLE review_issues; DROP TABLE feedback_batches; DROP TABLE review_drafts; PRAGMA user_version=2");raw.close();db=new WorkspaceDatabase(dir,'ws-1');assert.equal(db.getState().batchCount,1);assert.deepEqual(db.listReviewDrafts(),{items:[],nextOffset:null});}finally{db?.close();cleanup(dir);}});

test('D07 删除纯草稿（单条、批量、去重、空输入）并严格跳过已提交与不存在项',()=>{
  const dir=folder();
  let db:WorkspaceDatabase|undefined;
  try{
    db=new WorkspaceDatabase(dir,'ws-1');
    setup(db);
    db.referenceObject('ev-2',{sha256:'2'.repeat(64),sizeBytes:14});
    db.referenceObject('ev-3',{sha256:'3'.repeat(64),sizeBytes:15});
    db.referenceObject('ev-4',{sha256:'4'.repeat(64),sizeBytes:16});
    db.saveReviewDraft(payload('draft-single','ev-1'),null);
    db.saveReviewDraft(payload('draft-batch-a','ev-2'),null);
    db.saveReviewDraft(payload('draft-batch-b','ev-3'),null);
    const batched=db.saveReviewDraft(payload('issue-batched','ev-4'),null);
    const returned=db.saveReviewDraft(payload('issue-returned','ev-1'),null);
    const batch=db.createFeedbackBatch({
      requestId:'req-batch-1',
      host:'codex',
      items:[
        {reviewId:batched.reviewId,version:batched.version},
        {reviewId:returned.reviewId,version:returned.version},
      ],
    });
    const attempt=db.claimBatch(batch.batchId,'claim-1');
    db.submitFeedbackFix({
      workspaceId:'ws-1',
      batchId:batch.batchId,
      attemptId:attempt.attemptId,
      requestId:'submit-1',
      items:[{
        reviewId:returned.reviewId,
        result:'noChange',
        note:'已核查',
        targetCheck:{checkedRevisionId:'R1',evidenceRevisionId:'R1',targetRevisionId:'R1',outcome:'unique',rationale:'已定位'},
        retestMethod:'重新打开页面检查',
        checkedFiles:[{path:'Orders pages/detail.html',sha256:'a'.repeat(64)}],
      }],
      finishAttempt:true,
    });
    db.decideFeedbackIssue(returned.reviewId,'R1','return','仍需继续调整',batch.batchId);

    const seqBeforeEmpty=db.getState().sequence;
    assert.deepEqual(db.deleteReviewDrafts([]),{deletedIds:[],skippedIds:[]});
    assert.equal(db.getState().sequence,seqBeforeEmpty);
    assert.throws(()=>db!.deleteReviewDrafts(['']),{code:'INVALID_REVIEW_DRAFT'});

    const singleResult=db.deleteReviewDrafts(['draft-single']);
    assert.deepEqual(singleResult,{deletedIds:['draft-single'],skippedIds:[]});
    assert.equal(db.getReviewDraft('draft-single'),null);
    assert.equal(db.getReviewIssue('draft-single'),null);
    assert.equal(db.getState().sequence,seqBeforeEmpty+1);

    const mixedResult=db.deleteReviewDrafts([
      'draft-batch-a',
      'issue-batched',
      'issue-returned',
      'missing-1',
      'draft-batch-b',
      'draft-batch-a',
      'missing-1',
    ]);
    assert.deepEqual(mixedResult,{
      deletedIds:['draft-batch-a','draft-batch-b'],
      skippedIds:['issue-batched','issue-returned','missing-1'],
    });
    assert.deepEqual(db.listReviewDrafts().items.map(item=>item.reviewId).sort(),['issue-batched','issue-returned']);
    assert.deepEqual(db.listReviewIssues(null,0).items.map(item=>item.reviewId).sort(),['issue-batched','issue-returned']);
    assert.equal(db.listReviewIssues('draft',0).items.length,0);
    assert.equal(db.getReviewIssue('issue-batched')?.item.status,'continuable');
    assert.equal(db.getReviewIssue('issue-returned')?.item.status,'returned');
    assert.ok(db.findObjectByEvidence('ev-1'));
    assert.ok(db.findObjectByEvidence('ev-2'));
    assert.ok(db.findObjectByEvidence('ev-3'));
  }finally{
    db?.close();
    cleanup(dir);
  }
});

test('D07 删除草稿保留证据对象后，一致快照与归档 transfer-validator 校验仍完全通过',async ()=>{
  const dir=folder();
  let db:WorkspaceDatabase|undefined;
  try{
    const workspaceId='ws-transfer-delete';
    db=new WorkspaceDatabase(dir,workspaceId);
    const projectBytes=Buffer.from(JSON.stringify(project));
    const htmlBytes=Buffer.from('<h1>订单详情</h1>');
    const files=[
      {path:'stonemark.project.json',bytes:projectBytes,sha256:createHash('sha256').update(projectBytes).digest('hex'),sizeBytes:projectBytes.byteLength},
      {path:'Orders pages/detail.html',bytes:htmlBytes,sha256:createHash('sha256').update(htmlBytes).digest('hex'),sizeBytes:htmlBytes.byteLength},
    ];
    db.publishRevision({
      project,
      contentSha256:revisionContentSha(files),
      files:files.map(({bytes:_bytes,...file})=>file),
    });
    const draftShot=Buffer.from('deleted-draft-screenshot');
    const keptShot=Buffer.from('kept-batched-screenshot');
    const draftShotHash=createHash('sha256').update(draftShot).digest('hex');
    const keptShotHash=createHash('sha256').update(keptShot).digest('hex');
    db.referenceObject('ev-del',{sha256:draftShotHash,sizeBytes:draftShot.byteLength});
    db.referenceObject('ev-keep',{sha256:keptShotHash,sizeBytes:keptShot.byteLength});
    db.saveReviewDraft(payload('draft-to-delete','ev-del',workspaceId,'R1'),null);
    const keptDraft=db.saveReviewDraft(payload('issue-to-keep','ev-keep',workspaceId,'R1'),null);
    db.createFeedbackBatch({requestId:'req-transfer-1',host:'codex',items:[{reviewId:keptDraft.reviewId,version:keptDraft.version}]});
    db.saveRecordedFlow({
      flowId:'flow-1',
      workspaceId,
      name:'关联被删草稿证据的流程',
      revisionId:'R1',
      entryPageId:'home',
      scenarioId:null,
      viewport:{width:1280,height:720},
      startMode:'entry',
      reconstructible:true,
      status:'saved',
      durationMs:20,
      steps:[{stepId:'s1',kind:'check',pageId:'home',expected:{visible:true},offsetMs:0,evidenceIds:['ev-del']}],
    },null);

    assert.deepEqual(db.deleteReviewDrafts(['draft-to-delete','issue-to-keep']),{
      deletedIds:['draft-to-delete'],
      skippedIds:['issue-to-keep'],
    });
    const snapshotPath=join(dir,'snapshot.sqlite3');
    db.createConsistentSnapshot(snapshotPath);
    const snapshotData=readSnapshotTransferData(snapshotPath,'backup');
    assert.doesNotThrow(()=>validateTransferTables(snapshotData.tables,workspaceId));

    const objectPaths=new Map<string,string>();
    for(const item of [
      ...files.map(file=>({sha256:file.sha256,bytes:file.bytes})),
      {sha256:draftShotHash,bytes:draftShot},
      {sha256:keptShotHash,bytes:keptShot},
    ]){
      const objectPath=join(dir,`${item.sha256}.obj`);
      await writeFile(objectPath,item.bytes,{flag:'wx'});
      objectPaths.set(item.sha256,objectPath);
    }
    const archivePath=join(dir,'backup-after-delete.zip');
    await createWorkspaceArchive(snapshotPath,archivePath,'backup',objectPaths);
    const entries=await readSafeZip(archivePath);
    try{
      const metadataEntry=entries.find(entry=>entry.path==='metadata.json')!;
      const metadata=JSON.parse(await readFile(metadataEntry.stagedPath,'utf8')) as {tables:unknown};
      const validated=validateTransferTables(metadata.tables,workspaceId);
      assert.equal(validated.counts.drafts,1);
    }finally{
      await removeSafeZipStage(entries);
    }
  }finally{
    db?.close();
    cleanup(dir);
  }
});

test('D07 workspace-service RPC review_draft_delete 校验控制凭据并支持混合批量删除',async ()=>{
  const dir=folder();
  const projectDir=join(dir,'project');
  const serviceData=join(dir,'service-data');
  mkdirSync(join(projectDir,'Orders pages'),{recursive:true});
  mkdirSync(serviceData,{recursive:true});
  await writeFile(join(projectDir,'stonemark.project.json'),JSON.stringify(project),'utf8');
  await writeFile(join(projectDir,'Orders pages','detail.html'),'<h1>详情</h1>','utf8');
  const fallbackSocketRoot=process.platform==='darwin'?'/private/tmp':'/tmp';
  const defaultUnixEndpoint=join(dir,'d07.sock');
  const usesFallbackEndpoint=process.platform!=='win32'&&Buffer.byteLength(defaultUnixEndpoint)>96;
  const endpoint=process.platform==='win32'
    ? `\\\\.\\pipe\\stonemark-d07-${process.pid}-${Date.now()}`
    : (usesFallbackEndpoint ? join(fallbackSocketRoot,`sm-d07-${process.pid}-${Date.now().toString(36)}`,'w.sock') : defaultUnixEndpoint);
  let child:ChildProcess|undefined;
  let stderr='';
  try{
    child=spawn(process.execPath,['--experimental-sqlite','--import','tsx','src/workspace-service/main.ts','--workspace',projectDir],{
      cwd:process.cwd(),
      env:{...process.env,STONEMARK_PIPE:endpoint,STONEMARK_DATA_DIR:serviceData},
      stdio:['ignore','ignore','pipe'],
      windowsHide:true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data',chunk=>{stderr+=String(chunk);});
    const registryPath=join(serviceData,'workspaces.json');
    const deadline=Date.now()+30000;
    let workspaceId='';
    while(Date.now()<deadline&&!workspaceId){
      if(child.exitCode!==null)throw new Error(`工作区服务提前退出：${stderr}`);
      try{
        const registry=JSON.parse(await readFile(registryPath,'utf8')) as {entries:Array<{directory:string;workspaceId:string}>};
        workspaceId=registry.entries.find(entry=>entry.directory===realpathSync(projectDir))?.workspaceId??'';
      }catch{await new Promise(delay=>setTimeout(delay,50));}
    }
    assert.ok(workspaceId,'等待工作区登记超时');
    let revisionId='';
    while(Date.now()<deadline&&!revisionId){
      try{
        const history=await requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId},1000) as {latestRevisionId:string|null};
        revisionId=history.latestRevisionId??'';
      }catch{await new Promise(delay=>setTimeout(delay,50));}
    }
    assert.ok(revisionId,'等待修订发布超时');
    const controlPath=join(serviceData,`control-${createHash('sha256').update(endpoint).digest('hex').slice(0,32)}.key`);
    const controlKey=(await readFile(controlPath,'utf8')).trim();

    await requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId,evidenceId:'rpc-ev-1',base64:Buffer.from('shot-1').toString('base64')},5000);
    await requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId,evidenceId:'rpc-ev-2',base64:Buffer.from('shot-2').toString('base64')},5000);
    await requestWorkspaceTransport(endpoint,{method:'review_draft_save',workspaceId,draft:payload('rpc-draft-1','rpc-ev-1',workspaceId,revisionId),expectedVersion:null},5000);
    const batchedDraft=await requestWorkspaceTransport(endpoint,{method:'review_draft_save',workspaceId,draft:payload('rpc-batched-1','rpc-ev-2',workspaceId,revisionId),expectedVersion:null},5000) as {reviewId:string;version:number};
    await requestWorkspaceTransport(endpoint,{method:'feedback_batch_create',workspaceId,controlKey,input:{requestId:'rpc-req-1',host:'codex',items:[{reviewId:batchedDraft.reviewId,version:batchedDraft.version}]}},5000);

    await assert.rejects(
      requestWorkspaceTransport(endpoint,{method:'review_draft_delete',workspaceId,reviewIds:['rpc-draft-1']},5000),
      /控制凭据|未授权/,
    );
    const deleted=await requestWorkspaceTransport(endpoint,{
      method:'review_draft_delete',
      workspaceId,
      reviewIds:['rpc-draft-1','rpc-batched-1','rpc-missing'],
      controlKey,
    },5000) as {deletedIds:string[];skippedIds:string[]};
    assert.deepEqual(deleted,{deletedIds:['rpc-draft-1'],skippedIds:['rpc-batched-1','rpc-missing']});

    const list=await requestWorkspaceTransport(endpoint,{method:'review_draft_list',workspaceId,offset:0},5000) as {items:Array<{reviewId:string}>};
    assert.deepEqual(list.items.map(item=>item.reviewId),['rpc-batched-1']);
  }finally{
    if(child&&child.exitCode===null){
      child.kill('SIGTERM');
      await Promise.race([once(child,'exit'),new Promise(delay=>setTimeout(delay,5000))]);
      if(child.exitCode===null)child.kill('SIGKILL');
    }
    cleanup(dir);
    if(usesFallbackEndpoint)rmSync(dirname(endpoint),{recursive:true,force:true});
  }
});
