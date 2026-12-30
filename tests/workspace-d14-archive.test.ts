import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { readFile, writeFile, unlink, cp, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { truncate } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { archiveHash, readSafeZip, removeSafeZipStage, writeSafeZip, normalizeTransferPath, TRANSFER_MANIFEST_MAX_BYTES, type SafeZipEntry } from '../src/workspace-service/workspace-transfer.js';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';
import { createWorkspaceArchive } from '../src/workspace-service/workspace-transfer.js';
import type { Project } from '../src/contracts/index.js';
import { validateTransferTables } from '../src/workspace-service/transfer-validator.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import yazl from 'yazl';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { ReviewDraftPayload } from '../src/contracts/review-drafts.js';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRunPayload } from '../src/contracts/replay-runs.js';

const root = resolve('.artifacts/d14');

function createDirectory(): string {
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, 'zip-'));
}

function cleanDirectory(directory: string): void {
  const absolute = realpathSync(directory);
  const relativePath = relative(realpathSync(root), absolute);
  const parentPrefix = `..${process.platform === 'win32' ? '\\' : '/'}`;
  if (!relativePath || relativePath === '..' || relativePath.startsWith(parentPrefix) || isAbsolute(relativePath)) {
    throw new Error('拒绝清理 D14 测试目录之外的路径');
  }
  rmSync(absolute, { recursive: true, force: true });
}

test('D14 ZIP保留UTF-8路径与可执行权限，且不覆盖既有归档', async () => {
  const directory = createDirectory();
  try {
    const archive = join(directory, 'package.zip');
    await writeSafeZip([
      { path: 'metadata.json', bytes: Buffer.from('{"ok":true}') },
      { path: '运行时/启动演示.command', bytes: Buffer.from('#!/bin/sh\n'), mode: 0o100755 },
    ], archive);
    const entries = await readSafeZip(archive);
    try {
      assert.deepEqual(entries.map(entry => entry.path), ['metadata.json', '运行时/启动演示.command']);
      assert.equal((await readFile(entries[1]!.stagedPath)).toString(), '#!/bin/sh\n');
      assert.equal(entries[1]?.mode & 0o777, 0o755);
    } finally {
      await removeSafeZipStage(entries);
    }
    const before = await readFile(archive);
    await assert.rejects(writeSafeZip([{ path: 'new.json', bytes: Buffer.from('{}') }], archive));
    assert.deepEqual(await readFile(archive), before);
  } finally {
    cleanDirectory(directory);
  }
});

test('D14 ZIP拒绝穿越、设备名、非法字符与归一化重复路径', async () => {
  const directory = createDirectory();
  try {
    const archive = join(directory, 'package.zip');
    for (const name of ['../escape', 'C:/outside', 'CON.txt', 'bad?.txt', 'line\nname']) {
      await assert.rejects(writeSafeZip([{ path: name, bytes: Buffer.from('x') }], archive));
    }
    await assert.rejects(writeSafeZip([
      { path: 'café/file.txt', bytes: Buffer.from('one') },
      { path: 'café/file.txt', bytes: Buffer.from('two') },
    ], archive));
    const decomposed = 'café/data.txt';
    assert.equal(normalizeTransferPath(decomposed), decomposed, '合法NFD路径必须保留原始拼写');
    await writeSafeZip([{ path: decomposed, bytes: Buffer.from('NFD') }], archive);
    const preserved = await readSafeZip(archive);
    try {
      assert.equal(preserved[0]?.path, decomposed);
    } finally {
      await removeSafeZipStage(preserved);
    }
    await assert.rejects(writeSafeZip([
      { path: 'café/data.txt', bytes: Buffer.from('NFC') },
      { path: decomposed, bytes: Buffer.from('NFD') },
    ], join(directory, 'duplicate-normalization.zip')));
  } finally {
    cleanDirectory(directory);
  }
});

test('D14 ZIP reader 实际拒绝穿越、重名、链接与解压超限条目', async () => {
  const directory = createDirectory();
  try {
    const createRawArchive = async (archivePath: string, entries: Array<{name:string;bytes:Buffer;mode?:number}>) => {
      const zip = new yazl.ZipFile();
      for (const entry of entries) zip.addBuffer(entry.bytes,entry.name,{mode:entry.mode});
      zip.end();
      await pipeline(zip.outputStream,createWriteStream(archivePath,{flags:'wx'}));
    };
    const safeArchive=join(directory,'safe-traversal.zip');
    await createRawArchive(safeArchive,[{name:'a.txt',bytes:Buffer.from('x')}]);
    const raw=await readFile(safeArchive);
    const safeName=Buffer.from('a.txt');
    const maliciousName=Buffer.from('../x!');
    for(let offset=raw.indexOf(safeName);offset>=0;offset=raw.indexOf(safeName,offset+maliciousName.length))maliciousName.copy(raw,offset);
    const traversal=join(directory,'traversal.zip');
    await writeFile(traversal,raw,{flag:'wx'});
    await assert.rejects(readSafeZip(traversal));
    for (const [name,entries] of [
      ['duplicate.zip',[{name:'same.txt',bytes:Buffer.from('a')},{name:'same.txt',bytes:Buffer.from('b')}]],
      ['case-duplicate.zip',[{name:'same.txt',bytes:Buffer.from('a')},{name:'SAME.TXT',bytes:Buffer.from('b')}]],
      ['link.zip',[{name:'link',bytes:Buffer.from('target'),mode:0o120777}]],
    ] as const) {
      const archive=join(directory,name);
      await createRawArchive(archive,[...entries]);
      await assert.rejects(readSafeZip(archive));
    }
    const oversize=join(directory,'oversize.zip');
    await createRawArchive(oversize,[{name:'large.txt',bytes:Buffer.alloc(16)}]);
    await assert.rejects(readSafeZip(oversize,{maxEntryBytes:8}));
    const invalid=join(directory,'invalid.zip');
    await writeFile(invalid,Buffer.from('not a ZIP archive'));
    await assert.rejects(readSafeZip(invalid));
  } finally {
    cleanDirectory(directory);
  }
});

test('D14 从 VACUUM 一致快照导出固定白名单表', async () => {
  const directory = createDirectory();
  let db: WorkspaceDatabase | undefined;
  try {
    db = new WorkspaceDatabase(directory, 'ws-d14-archive');
    const project: Project = {
        schemaVersion: 1,
        projectId: 'd14-archive-project',
        name: 'D14 快照',
        entryPageId: 'detail',
        modules: [{ id: 'orders', directory: 'orders', pages: [{ id: 'detail', path: 'detail.html', name: '详情' }] }],
    };
    const projectBytes = Buffer.from(JSON.stringify(project));
    const htmlBytes = Buffer.from('<h1>订单</h1>');
    const fileRows = [
      { path: 'stonemark.project.json', sha256: createHash('sha256').update(projectBytes).digest('hex'), sizeBytes: projectBytes.byteLength, bytes: projectBytes },
      { path: 'orders/detail.html', sha256: createHash('sha256').update(htmlBytes).digest('hex'), sizeBytes: htmlBytes.byteLength, bytes: htmlBytes },
    ];
    const content = createHash('sha256').update('stonemark-revision-v1\0');
    for (const file of [...fileRows].sort((left, right) => left.path.localeCompare(right.path))) content.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
    db.publishRevision({ project, contentSha256: content.digest('hex'), files: fileRows.map(({bytes:_bytes,...file})=>file) });
    const snapshot = join(directory, 'snapshot.sqlite3');
    const archive = join(directory, 'backup.zip');
    db.createConsistentSnapshot(snapshot);
    const laterBytes=Buffer.from('<h1>后续版本</h1>');
    const laterHash=createHash('sha256').update(laterBytes).digest('hex');
    const laterContent=createHash('sha256').update('stonemark-revision-v1\0')
      .update('orders/detail.html').update('\0').update(String(laterBytes.byteLength)).update('\0').update(laterHash).update('\0')
      .update('stonemark.project.json').update('\0').update(String(projectBytes.byteLength)).update('\0').update(fileRows[0]!.sha256).update('\0').digest('hex');
    const laterRevision=db.publishRevision({project,contentSha256:laterContent,files:[
      {path:'stonemark.project.json',sha256:fileRows[0]!.sha256,sizeBytes:projectBytes.byteLength},
      {path:'orders/detail.html',sha256:laterHash,sizeBytes:laterBytes.byteLength},
    ]});
    const objectPaths = new Map<string,string>();
    for (const file of fileRows) {
      const source = join(directory, `${file.sha256}.object`);
      await writeFile(source, file.bytes, { flag: 'wx' });
      objectPaths.set(file.sha256, source);
    }
    const manifest = await createWorkspaceArchive(snapshot, archive, 'backup', objectPaths);
    assert.equal(manifest.workspaceId, 'ws-d14-archive');
    assert.equal(manifest.projectId, 'd14-archive-project');
    assert.equal(manifest.counts.revisions, 1);
    assert.notEqual(laterRevision.revisionId,manifest.selectedRevisionId,'快照后发布的新修订不能混入归档');
    const entries = await readSafeZip(archive);
    try {
      assert.deepEqual(entries.map(entry => entry.path).sort(), ['manifest.json', 'metadata.json', ...fileRows.map(file => `objects/${file.sha256}`).sort()].sort());
      const metadataEntry=entries.find(entry=>entry.path==='metadata.json')!;
      const metadata=JSON.parse(await readFile(metadataEntry.stagedPath,'utf8')) as {tables:unknown};
      const validation=validateTransferTables(metadata.tables,'ws-d14-archive');
      assert.equal(validation.project.projectId,'d14-archive-project');
      const sortFixture=structuredClone(metadata.tables) as {
        objects:Array<{sha256:string;size_bytes:number}>;
        revision_files:Array<{revision_id:string;path:string;sha256:string;size_bytes:number}>;
        revisions:Array<{revision_id:string;content_sha256:string;file_count:number}>;
      };
      const extraFiles=['resources/A.txt','resources/b.txt','resources/ä.txt','resources/中文.txt'].map(path=>{
        const bytes=Buffer.from(`文件:${path}`);
        return {path,sha256:createHash('sha256').update(bytes).digest('hex'),size_bytes:bytes.byteLength};
      });
      const addedObjectHashes=new Set(sortFixture.objects.map(object=>object.sha256));
      for(const revision of sortFixture.revisions){
        for(const file of extraFiles){
          if(!addedObjectHashes.has(file.sha256)){
            sortFixture.objects.push({sha256:file.sha256,size_bytes:file.size_bytes});
            addedObjectHashes.add(file.sha256);
          }
          sortFixture.revision_files.push({revision_id:revision.revision_id,...file});
        }
        const files=sortFixture.revision_files.filter(file=>file.revision_id===revision.revision_id)
          .sort((left,right)=>left.path<right.path?-1:left.path>right.path?1:0);
        const hash=createHash('sha256').update('stonemark-revision-v1\0');
        for(const file of files)hash.update(file.path).update('\0').update(String(file.size_bytes)).update('\0').update(file.sha256).update('\0');
        revision.file_count=files.length;
        revision.content_sha256=hash.digest('hex');
      }
      assert.doesNotThrow(()=>validateTransferTables(sortFixture,'ws-d14-archive'),'不同大小写、重音和中文资源名沿用revision-monitor排序仍应通过');
      const invalidCells=structuredClone(metadata.tables) as {workspace_meta:Array<Record<string,unknown>>};
      invalidCells.workspace_meta[0]!.saving='0';
      assert.throws(()=>validateTransferTables(invalidCells,'ws-d14-archive'),/必须是整数/);
      const unknownColumn=structuredClone(metadata.tables) as {objects:Array<Record<string,unknown>>};
      unknownColumn.objects.push({sha256:'f'.repeat(64),size_bytes:0,unexpected:'value'});
      assert.throws(()=>validateTransferTables(unknownColumn,'ws-d14-archive'),/列结构不匹配/);
    } finally {
      await removeSafeZipStage(entries);
    }
  } finally {
    db?.close();
    cleanDirectory(directory);
  }
});

test('D14 typed备份保留多轮评审、冻结流程、回放与宿主记录', async () => {
  const directory=createDirectory();
  let db:WorkspaceDatabase|undefined;
  try{
    const workspaceId='ws-d14-rich';
    db=new WorkspaceDatabase(directory,workspaceId);
    const project:Project={schemaVersion:1,projectId:'d14-rich-project',name:'D14 多轮样例',entryPageId:'orders.detail',modules:[{id:'orders',directory:'modules/orders',pages:[{id:'orders.detail',path:'detail.html',name:'详情'}]}]};
    const projectBytes=Buffer.from(JSON.stringify(project));
    const htmlR1=Buffer.from('<html>R1</html>');
    const htmlR2=Buffer.from('<html>R2</html>');
    const makeFile=(path:string,bytes:Buffer)=>({path,bytes,sha256:createHash('sha256').update(bytes).digest('hex'),sizeBytes:bytes.byteLength});
    const manifestFile=makeFile('stonemark.project.json',projectBytes);
    const pageR1=makeFile('modules/orders/detail.html',htmlR1);
    const pageR2=makeFile('modules/orders/detail.html',htmlR2);
    const contentHash=(files:Array<{path:string;sha256:string;sizeBytes:number}>)=>{
      const hash=createHash('sha256').update('stonemark-revision-v1\0');
      for(const file of [...files].sort((left,right)=>left.path<right.path?-1:left.path>right.path?1:0))hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0');
      return hash.digest('hex');
    };
    db.setRevisionState('R17', false);
    db.saveBatch({batchId:'legacy-batch-d14',workspaceId,items:[{reviewId:'legacy-review-d14',evidenceId:'legacy-evidence-d14',evidenceRevisionId:'R0',targetRevisionId:'R0'}]});
    const legacyAttempt=db.claimBatch('legacy-batch-d14','legacy-claim-d14');
    const r1=db.publishRevision({project,contentSha256:contentHash([manifestFile,pageR1]),files:[manifestFile,pageR1]});
    db.finishAttempt('legacy-batch-d14',legacyAttempt.attemptId);
    const screenshot=Buffer.from('masked screenshot payload');
    const attachment=Buffer.from('supporting attachment');
    const screenshotHash=createHash('sha256').update(screenshot).digest('hex');
    const attachmentHash=createHash('sha256').update(attachment).digest('hex');
    db.referenceObject('evidence-d14',{sha256:screenshotHash,sizeBytes:screenshot.byteLength});
    db.referenceObject('attachment-d14',{sha256:attachmentHash,sizeBytes:attachment.byteLength});
    const draft:ReviewDraftPayload={
      reviewId:'review-d14',
      evidence:{evidenceId:'evidence-d14',workspaceId,revisionId:r1.revisionId,pageId:'orders.detail',path:'modules/orders/detail.html',target:{kind:'element',stonemarkId:'orders.submit'},screenshot:'evidence-d14',attachments:['attachment-d14'],viewport:{width:1280,height:720},scroll:{x:0,y:80},capturedAt:'2026-11-18T00:00:00.000Z'},
      fields:{expected:'显示完成',actual:'页面停留',severity:'high',reproduction:'提交订单'},
      attachments:[{evidenceId:'attachment-d14',fileName:'订单截图说明.txt',sizeBytes:attachment.byteLength}],
    };
    const savedDraft=db.saveReviewDraft(draft,null);
    const flow:RecordedFlowPayload={flowId:'flow-d14',workspaceId,name:'发布时录制流程',revisionId:r1.revisionId,entryPageId:'orders.detail',scenarioId:null,viewport:{width:1280,height:720},startMode:'entry',reconstructible:true,status:'saved',durationMs:100,steps:[{stepId:'step-d14',kind:'check',pageId:'orders.detail',expected:{visible:true},offsetMs:50,evidenceIds:['evidence-d14']}]};
    const savedFlow=db.saveRecordedFlow(flow,null);
    const first=db.createFeedbackBatch({requestId:'d14-batch-one',host:'codex',items:[{reviewId:savedDraft.reviewId,version:savedDraft.version}]});
    const firstAttempt=db.claimBatch(first.batchId,'d14-claim-one');
    const r2=db.publishRevision({project,contentSha256:contentHash([manifestFile,pageR2]),files:[manifestFile,pageR2]});
    const fixedReport={reviewId:'review-d14',result:'fixed' as const,note:'文件已修改',targetCheck:{checkedRevisionId:r1.revisionId,evidenceRevisionId:r1.revisionId,targetRevisionId:r1.revisionId,outcome:'unique' as const,rationale:'核对原定位'},retestMethod:'检查新修订',changes:[{path:'modules/orders/detail.html',state:'present' as const,sha256:pageR2.sha256}]};
    db.submitFeedbackFix({workspaceId,batchId:first.batchId,attemptId:firstAttempt.attemptId,requestId:'d14-submit-one',items:[fixedReport],finishAttempt:true});
    db.decideFeedbackIssue('review-d14',r2.revisionId,'return','需要再次调整');
    const returned=db.getReviewDraft('review-d14')!;
    const edited=db.saveReviewDraft({...draft,fields:{...draft.fields,actual:'第二轮前修改'}},returned.version);
    const second=db.createFeedbackBatch({requestId:'d14-batch-two',host:'dsh',items:[{reviewId:edited.reviewId,version:edited.version}]});
    const secondAttempt=db.claimBatch(second.batchId,'d14-claim-two');
    db.submitFeedbackFix({workspaceId,batchId:second.batchId,attemptId:secondAttempt.attemptId,requestId:'d14-submit-two',items:[{reviewId:'review-d14',result:'blocked',note:'环境暂不可用',reason:'等待环境'}],finishAttempt:true});
    db.setBaseline({workspaceId,revisionId:r2.revisionId,entryPageId:'orders.detail',scenarioId:null});
    const publishedFlow=db.getPublishedFlow(first.batchId,savedFlow.flowId)!;
    const {version:_flowVersion,createdAt:_flowCreatedAt,updatedAt:_flowUpdatedAt,...flowSnapshot}=publishedFlow;
    const replay:ReplayRunPayload={runId:'replay-d14',workspaceId,flow:flowSnapshot,flowVersion:publishedFlow.version,sourceBatchId:first.batchId,revisionId:r2.revisionId,mode:'step',status:'paused',startedAt:'2026-11-18T00:00:00.000Z',finishedAt:null,nextStepIndex:0,results:[],error:null};
    db.saveReplayRun(replay,null);
    db.saveAIHostConfiguration({host:'dsh',command:null,args:['--no-color'],provider:'local',model:'fixture'},null);
    db.createAIHostRun({runId:'host-run-d14',requestId:'host-request-d14',batchId:second.batchId,host:'dsh',sourceDirectory:join(directory,'source directory')});
    const snapshot=join(directory,'snapshot.sqlite3');
    const archive=join(directory,'rich-backup.zip');
    db.createConsistentSnapshot(snapshot);
    const sources=new Map<string,Buffer>([
      [manifestFile.sha256,manifestFile.bytes],[pageR1.sha256,pageR1.bytes],[pageR2.sha256,pageR2.bytes],
      [screenshotHash,screenshot],[attachmentHash,attachment],
    ]);
    const objectPaths=new Map<string,string>();
    for(const object of db.listTransferObjectReferences()){
      if(objectPaths.has(object.sha256))continue;
      const bytes=sources.get(object.sha256);
      assert.ok(bytes,'所有快照引用对象必须有测试字节');
      const objectPath=join(directory,`${object.sha256}.object`);
      await writeFile(objectPath,bytes!,{flag:'wx'});
      objectPaths.set(object.sha256,objectPath);
    }
    const manifest=await createWorkspaceArchive(snapshot,archive,'backup',objectPaths,'d14-rich-export');
    assert.equal(manifest.counts.revisions,2);
    const entries=await readSafeZip(archive);
    try{
      const metadataEntry=entries.find(entry=>entry.path==='metadata.json')!;
      const metadata=JSON.parse(await readFile(metadataEntry.stagedPath,'utf8')) as {tables:unknown};
      const validated=validateTransferTables(metadata.tables,workspaceId);
      assert.equal(validated.counts.batches,2);
      assert.equal(validated.counts.flows,1);
      assert.equal(validated.counts.replayRuns,1);
      assert.equal(validated.tables.attempts!.length,3);
      assert.equal(validated.tables.ai_host_runs!.length,1);
      const orderedBatches=validated.tables.feedback_batches!.map(row=>(row as {batch_id:string}).batch_id);
      assert.deepEqual(orderedBatches,[first.batchId,second.batchId]);
      const missingPublishedEvidence = structuredClone(validated.tables) as {published_flows:Array<{payload:string}>};
      const publishedFlow = JSON.parse(missingPublishedEvidence.published_flows[0]!.payload) as {steps:Array<{evidenceIds?:string[]}>};
      publishedFlow.steps[0]!.evidenceIds = ['missing-published-evidence'];
      missingPublishedEvidence.published_flows[0]!.payload = JSON.stringify(publishedFlow);
      assert.throws(() => validateTransferTables(missingPublishedEvidence, workspaceId), /证据对象缺失/);
      const missingPublishedRevision = structuredClone(validated.tables) as {published_flows:Array<{payload:string}>};
      const publishedRevisionFlow = JSON.parse(missingPublishedRevision.published_flows[0]!.payload) as {revisionId:string};
      publishedRevisionFlow.revisionId = 'R999';
      missingPublishedRevision.published_flows[0]!.payload = JSON.stringify(publishedRevisionFlow);
      assert.throws(() => validateTransferTables(missingPublishedRevision, workspaceId), /冻结修订不存在/);
      const issuePayloadConflict = structuredClone(validated.tables) as {review_issues:Array<{payload:string}>};
      const issuePayload = JSON.parse(issuePayloadConflict.review_issues[0]!.payload) as Record<string, unknown>;
      issuePayload.status = 'passed';
      issuePayloadConflict.review_issues[0]!.payload = JSON.stringify(issuePayload);
      assert.throws(() => validateTransferTables(issuePayloadConflict, workspaceId), /评审问题JSON字段/);

      // 非 passed 状态伪造 archivedAt 应被严格拒绝
      const nonPassedArchived = structuredClone(validated.tables) as {review_issues:Array<{status:string;payload:string}>};
      const nonPassedPayload = JSON.parse(nonPassedArchived.review_issues[0]!.payload) as Record<string, unknown>;
      nonPassedPayload.archivedAt = '2026-11-19T00:00:00.000Z';
      nonPassedArchived.review_issues[0]!.payload = JSON.stringify(nonPassedPayload);
      assert.throws(() => validateTransferTables(nonPassedArchived, workspaceId), /仅已通过/);

      // 合法 passed 问题移出列表后的 archivedAt 与 feedback_events.kind='archived' 应通过校验
      const passedArchived = structuredClone(validated.tables) as {
        review_issues: Array<{ review_id: string; status: string; payload: string }>;
        feedback_events: Array<Record<string, unknown>>;
      };
      passedArchived.review_issues[0]!.status = 'passed';
      const validArchivedPayload = JSON.parse(passedArchived.review_issues[0]!.payload) as Record<string, unknown>;
      validArchivedPayload.archivedAt = '2026-11-19T00:00:00.000Z';
      passedArchived.review_issues[0]!.payload = JSON.stringify(validArchivedPayload);
      const nextSeq = passedArchived.feedback_events.reduce((max, row) => Math.max(max, Number(row.sequence)), 0) + 1;
      passedArchived.feedback_events.push({
        sequence: nextSeq,
        review_id: passedArchived.review_issues[0]!.review_id,
        at: '2026-11-19T00:00:00.000Z',
        kind: 'archived',
        message: '已从默认问题列表移出（保留历史留痕与统计）。',
        revision_id: null,
        attempt_id: null,
      });
      assert.doesNotThrow(() => validateTransferTables(passedArchived, workspaceId), '已通过问题的 archivedAt 与 archived 事件应通过归档校验');
    }finally{await removeSafeZipStage(entries);}
  }finally{
    db?.close();
    cleanDirectory(directory);
  }
});

test('D14 ZIP读写以流处理大于64MiB的固定对象文件', async () => {
  const directory = createDirectory();
  try {
    const source = join(directory, 'large-object.bin');
    const archive = join(directory, 'large-object.zip');
    await writeFile(source, Buffer.alloc(0), { flag: 'wx' });
    await truncate(source, 65 * 1024 * 1024);
    const descriptor = await archiveHash(source);
    await writeSafeZip([{ path: `objects/${descriptor.sha256}`, sourcePath: source, expectedSha256: descriptor.sha256, expectedSizeBytes: descriptor.sizeBytes }], archive);
    const entries = await readSafeZip(archive);
    try {
      assert.equal(entries[0]?.sizeBytes, descriptor.sizeBytes);
      assert.equal(entries[0]?.sha256, descriptor.sha256);
    } finally {
      await removeSafeZipStage(entries);
    }
  } finally {
    cleanDirectory(directory);
  }
});

test('D14 ZIP源文件读取失败时不泄漏未完成归档或覆盖既有文件', async () => {
  const directory = createDirectory();
  const originalAddFile = yazl.ZipFile.prototype.addFile;
  try {
    const source = join(directory, 'source.bin');
    const archive = join(directory, 'failed.zip');
    await writeFile(source, Buffer.from('source that disappears'), { flag: 'wx' });
    yazl.ZipFile.prototype.addFile = function (filePath, metadataPath, options) {
      originalAddFile.call(this, filePath, metadataPath, options);
      void unlink(filePath).catch(() => undefined);
    };
    await assert.rejects(writeSafeZip([{ path: 'objects/file', sourcePath: source }], archive));
    assert.equal(await readFile(archive).then(() => true, () => false), false);
    assert.ok(true, 'yazl异步源错误应作为普通归档失败返回，不得成为未捕获异常');

    const protectedTarget = join(directory, 'protected.zip');
    await writeFile(protectedTarget, 'caller-owned bytes', { flag: 'wx' });
    await writeFile(source, Buffer.from('valid source'), { flag: 'wx' });
    await assert.rejects(writeSafeZip([{ path: 'objects/file', sourcePath: source }], protectedTarget));
    assert.equal(await readFile(protectedTarget, 'utf8'), 'caller-owned bytes');
  } finally {
    yazl.ZipFile.prototype.addFile = originalAddFile;
    cleanDirectory(directory);
  }
});

test('D14 Windows service pipe完成备份、inspect与冻结修订物化', async t => {
  const directory = createDirectory();
  const projectDirectory = join(directory, 'project');
  const serviceData = join(directory, 'service-data');
  const defaultUnixEndpoint = join(directory, 'workspace.sock');
  const usesFallbackEndpoint = process.platform !== 'win32' && Buffer.byteLength(defaultUnixEndpoint) > 96;
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\stonemark-d14-${process.pid}-${Date.now()}`
    : (usesFallbackEndpoint
        ? join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', `sm-d14-${process.pid}-${Date.now().toString(36)}`, 'w.sock')
        : defaultUnixEndpoint);
  let child: ChildProcess | undefined;
  try {
    const project: Project = {
      schemaVersion: 1,
      projectId: 'd14-service-project',
      name: 'D14 服务测试',
      entryPageId: 'detail',
      modules: [{ id: 'orders', directory: 'orders', pages: [
        { id: 'detail', path: 'detail.html', name: '详情' },
        { id: 'summary', path: 'summary.html', name: '摘要' },
      ] }, { id: 'returns', directory: 'modules/orders files', pages: [
        { id: 'returns.detail', path: 'detail.html', name: '退货详情' },
      ] }],
      scenarios: [{ id: 'order-case', name: '订单场景', entryPageId: 'detail', fixturePath: 'fixtures/order.json' }],
    };
    mkdirSync(join(projectDirectory, 'orders'), { recursive: true });
    mkdirSync(join(projectDirectory, 'modules', 'orders files'), { recursive: true });
    mkdirSync(join(projectDirectory, 'fixtures'), { recursive: true });
    await writeFile(join(projectDirectory, 'stonemark.project.json'), JSON.stringify(project));
    await writeFile(join(projectDirectory, 'orders', 'detail.html'), '<html>D14</html>');
    await writeFile(join(projectDirectory, 'orders', 'summary.html'), '<html>摘要</html>');
    await writeFile(join(projectDirectory, 'modules', 'orders files', 'detail.html'), '<html>嵌套空格路径</html>');
    await writeFile(join(projectDirectory, 'fixtures', 'order.json'), JSON.stringify({ orderId: 'demo-order' }));
    const env = { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData };
    let stderr = '';
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', '--workspace', projectDirectory], {
      cwd: resolve('.'), env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    const registryPath = join(serviceData, 'workspaces.json');
    let workspaceId = '';
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && !workspaceId) {
      if (child.exitCode !== null) throw new Error(`服务提前退出：${stderr}`);
      try {
        const registry = JSON.parse(await readFile(registryPath, 'utf8')) as { entries: Array<{directory:string;workspaceId:string}> };
        workspaceId = registry.entries.find(entry => entry.directory === realpathSync(projectDirectory))?.workspaceId ?? '';
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(workspaceId, '等待工作区登记超时');
    let revisionId = '';
    let lastRevisionStatus: unknown = null;
    while (Date.now() < deadline && !revisionId) {
      try {
        const history = await requestWorkspaceTransport(endpoint, { method: 'revision_list', workspaceId }, 1000) as {latestRevisionId:string|null};
        revisionId = history.latestRevisionId ?? '';
        lastRevisionStatus = (history as {status?:unknown}).status ?? null;
      } catch (error) {
        lastRevisionStatus = (error as Error).message;
        await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
      }
    }
    assert.ok(revisionId, `等待冻结修订发布超时；最近状态：${JSON.stringify(lastRevisionStatus)}`);
    const controlPath = join(serviceData, `control-${createHash('sha256').update(endpoint).digest('hex').slice(0, 32)}.key`);
    let controlKey = (await readFile(controlPath, 'utf8')).trim();
    t.diagnostic('D14阶段：本地服务启动与控制凭据读取完成');
    const screenshot = Buffer.from('D14 persistent evidence bytes');
    const maskedFirst = Buffer.from('D14 final masked screenshot one');
    const maskedSecond = Buffer.from('D14 final masked screenshot two');
    const attachment = Buffer.from('D14 supporting attachment');
    await requestWorkspaceTransport(endpoint, { method: 'evidence_save_object', workspaceId, evidenceId: 'd14-screenshot', base64: screenshot.toString('base64') }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'evidence_save_object', workspaceId, evidenceId: 'd14-screenshot-second', base64: screenshot.toString('base64') }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'evidence_save_object', workspaceId, evidenceId: 'd14-mask-first', base64: maskedFirst.toString('base64') }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'evidence_save_object', workspaceId, evidenceId: 'd14-mask-second', base64: maskedSecond.toString('base64') }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'evidence_save_object', workspaceId, evidenceId: 'd14-attachment', base64: attachment.toString('base64') }, 5000);
    const draftPayload: ReviewDraftPayload = {
      reviewId: 'd14-review',
      evidence: { evidenceId: 'd14-screenshot', workspaceId, revisionId, pageId: 'detail', path: 'orders/detail.html', target: { kind: 'element', stonemarkId: 'orders.submit' }, screenshot: 'd14-mask-first', attachments: ['d14-attachment'], viewport: { width: 1280, height: 720 }, scroll: { x: 0, y: 40 }, capturedAt: new Date().toISOString() },
      fields: { expected: '应完成订单', actual: `来源工作区文本 ${workspaceId}`, severity: 'normal', reproduction: '点击提交' },
      attachments: [{ evidenceId: 'd14-attachment', fileName: '说明.txt', sizeBytes: attachment.byteLength }],
    };
    const draft = await requestWorkspaceTransport(endpoint, {
      method: 'review_draft_save',
      workspaceId,
      draft: draftPayload,
      expectedVersion: null,
    }, 5000) as {version:number};
    const secondDraft = await requestWorkspaceTransport(endpoint, {
      method: 'review_draft_save',
      workspaceId,
      draft: {
        ...draftPayload,
        reviewId: 'd14-review-second',
        evidence: { ...draftPayload.evidence, evidenceId: 'd14-screenshot-second', screenshot: 'd14-mask-second', attachments: [] },
        fields: { ...draftPayload.fields, expected: '第二个问题也应完成' },
        attachments: [],
      },
      expectedVersion: null,
    }, 5000) as {version:number};
    await requestWorkspaceTransport(endpoint, { method: 'revision_set_baseline', workspaceId, revisionId, entryPageId: 'detail', scenarioId: null, controlKey }, 5000);
    const flow = await requestWorkspaceTransport(endpoint, {
      method: 'recorded_flow_save', workspaceId, controlKey, expectedVersion: null,
      flow: { flowId: 'd14-flow', workspaceId, name: 'D14冻结流程', revisionId, entryPageId: 'detail', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 10, steps: [{ stepId: 'd14-step', kind: 'check', pageId: 'detail', expected: { visible: true }, offsetMs: 0, evidenceIds: ['d14-screenshot'] }] },
    }, 5000) as {version:number};
    const draftFlow = await requestWorkspaceTransport(endpoint, {
      method: 'recorded_flow_save', workspaceId, controlKey, expectedVersion: null,
      flow: { flowId: 'd14-draft-flow', workspaceId, name: '中断后可恢复的空草稿', revisionId, entryPageId: 'detail', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: false, status: 'draft', durationMs: 0, steps: [] },
    }, 5000) as {version:number};
    const feedback = await requestWorkspaceTransport(endpoint, {
      method: 'feedback_batch_create', workspaceId, controlKey,
      input: { requestId: 'd14-publish', host: 'codex', items: [{ reviewId: 'd14-review', version: draft.version }, { reviewId: 'd14-review-second', version: secondDraft.version }] },
    }, 5000) as {batchId:string};
    const firstAttempt = await requestWorkspaceTransport(endpoint, { method: 'review_claim_batch', workspaceId, batchId: feedback.batchId, requestId: 'd14-claim-first' }, 5000) as {attemptId:string;itemIds:string[]};
    assert.deepEqual(firstAttempt.itemIds, ['d14-review', 'd14-review-second']);
    const pageHash = createHash('sha256').update('<html>D14</html>').digest('hex');
    await requestWorkspaceTransport(endpoint, {
      method: 'review_submit_fix',
      workspaceId,
      input: {
        workspaceId,
        batchId: feedback.batchId,
        attemptId: firstAttempt.attemptId,
        requestId: 'd14-report-first-item',
        finishAttempt: true,
        items: [{
          reviewId: 'd14-review',
          result: 'noChange',
          note: '第一项核查完成',
          targetCheck: { checkedRevisionId: revisionId, evidenceRevisionId: revisionId, targetRevisionId: revisionId, outcome: 'manuallyConfirmed', rationale: '对照原始订单页确认' },
          retestMethod: '重新打开订单详情并检查提交按钮',
          checkedFiles: [{ path: 'orders/detail.html', sha256: pageHash }],
        }],
      },
    }, 5000);
    const secondAttempt = await requestWorkspaceTransport(endpoint, { method: 'review_claim_batch', workspaceId, batchId: feedback.batchId, requestId: 'd14-claim-remaining' }, 5000) as {attemptId:string;itemIds:string[]};
    assert.deepEqual(secondAttempt.itemIds, ['d14-review-second'], '第二轮领取必须只包含剩余未回报项');
    await requestWorkspaceTransport(endpoint, { method: 'feedback_attempt_finish', workspaceId, controlKey, batchId: feedback.batchId, attemptId: secondAttempt.attemptId }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'feedback_comment_add', workspaceId, controlKey, reviewId: 'd14-review', text: 'D14导入后仍应保留的讨论' }, 5000);
    const frozenFlow = await requestWorkspaceTransport(endpoint, { method: 'published_flow_get', workspaceId, batchId: feedback.batchId, flowId: 'd14-flow' }, 5000) as {flowId:string;version:number};
    assert.equal(frozenFlow.version, flow.version);
    const flowSnapshot = { flowId: 'd14-flow', workspaceId, name: 'D14冻结流程', revisionId, entryPageId: 'detail', scenarioId: null, viewport: { width: 1280, height: 720 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 10, steps: [{ stepId: 'd14-step', kind: 'check', pageId: 'detail', expected: { visible: true }, offsetMs: 0, evidenceIds: ['d14-screenshot'] }] };
    const replayStartedAt = new Date().toISOString();
    const replayStepStartedAt = new Date().toISOString();
    const replayDraft = { runId: 'd14-replay', workspaceId, flow: flowSnapshot, flowVersion: frozenFlow.version, sourceBatchId: feedback.batchId, revisionId, mode: 'all', startedAt: replayStartedAt };
    await requestWorkspaceTransport(endpoint, { method: 'replay_run_save', workspaceId, controlKey, expectedVersion: null, payload: { ...replayDraft, status: 'paused', finishedAt: null, nextStepIndex: 0, results: [], error: null } }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'replay_run_save', workspaceId, controlKey, expectedVersion: 1, payload: { ...replayDraft, status: 'passed', finishedAt: new Date().toISOString(), nextStepIndex: 1, results: [{ stepId: 'd14-step', index: 0, status: 'passed', startedAt: replayStepStartedAt, durationMs: 1, message: '已检查' }], error: null } }, 5000);
    await requestWorkspaceTransport(endpoint, { method: 'ai_host_configuration_save', workspaceId, controlKey, expectedVersion: null, configuration: { host: 'codex', command: null, args: [], provider: 'local', model: 'fixture' } }, 5000);
    const hostRun = await requestWorkspaceTransport(endpoint, {
      method: 'ai_host_run_create',
      workspaceId,
      controlKey,
      input: { runId: 'd14-host-run', requestId: 'd14-host-request', batchId: feedback.batchId, host: 'codex', sourceDirectory: projectDirectory },
    }, 5000) as {run:{version:number}};
    const runningHost = await requestWorkspaceTransport(endpoint, {
      method: 'ai_host_run_update',
      workspaceId,
      controlKey,
      input: { runId: 'd14-host-run', expectedVersion: hostRun.run.version, patch: { status: 'running', sessionId: 'fixture-session' } },
    }, 5000) as {version:number};
    const hostExit = await requestWorkspaceTransport(endpoint, {
      method: 'ai_host_run_confirm_exit',
      workspaceId,
      controlKey,
      input: { runId: 'd14-host-run', expectedVersion: runningHost.version, status: 'succeeded', message: '测试宿主已退出', exitCode: 0 },
    }, 5000) as {runId:string;status:string;message:string;exitCode:number|null;exitConfirmation?:{status:string;message:string;exitCode:number|null}};
    assert.equal(hostExit.runId, 'd14-host-run');
    assert.equal(hostExit.status, 'failed', '未领取批次的成功退出确认必须归一化为失败');
    assert.equal(hostExit.exitCode, 0, '归一化失败仍须保留原始宿主退出码');
    assert.match(hostExit.message, /没有匹配的批次领取记录/u);
    assert.deepEqual(hostExit.exitConfirmation, { status: 'succeeded', message: '测试宿主已退出', exitCode: 0 }, '必须保存原始退出确认信息');
    const archivePath = join(directory, 'backup.zip');
    const exported = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_export', workspaceId, controlKey, input: { kind: 'backup', requestId: 'd14-service-export', destinationPath: archivePath } }, 15000) as {manifest:{selectedRevisionId:string}};
    t.diagnostic('D14阶段：备份导出完成');
    assert.equal(exported.manifest.selectedRevisionId, revisionId);
    const requestSidecar=join(projectDirectory,'.stonemark','transfer-requests',`${createHash('sha256').update('d14-service-export').digest('hex')}.json`);
    rmSync(requestSidecar,{force:true});
    const retry=await requestWorkspaceTransport(endpoint,{method:'workspace_transfer_export',workspaceId,controlKey,input:{kind:'backup',requestId:'d14-service-export',destinationPath:archivePath}},15000) as {manifest:{requestId?:string};sha256:string};
    t.diagnostic('D14阶段：幂等导出重试完成');
    assert.equal(retry.manifest.requestId,'d14-service-export','缺少sidecar时应从完整有效归档恢复幂等结果');
    assert.equal(retry.sha256,(await archiveHash(archivePath)).sha256);
    const reviewArchivePath = join(directory, 'review.zip');
    const reviewExport = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_export', workspaceId, controlKey, input: { kind: 'review', requestId: 'd14-service-review-export', destinationPath: reviewArchivePath } }, 15000) as {manifest:{kind:string;counts:{objects:number}}};
    assert.equal(reviewExport.manifest.kind, 'review');
    const reviewRequestSidecar = join(projectDirectory, '.stonemark', 'transfer-requests', `${createHash('sha256').update('d14-service-review-export').digest('hex')}.json`);
    await unlink(reviewRequestSidecar);
    const reviewRetry = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_export', workspaceId, controlKey, input: { kind: 'review', requestId: 'd14-service-review-export', destinationPath: reviewArchivePath } }, 15000) as {sha256:string};
    assert.equal(reviewRetry.sha256, (await archiveHash(reviewArchivePath)).sha256, '评审导出丢失sidecar后应完整验证并复用原归档');
    const reviewEntries = await readSafeZip(reviewArchivePath);
    try {
      const metadataEntry = reviewEntries.find(entry => entry.path === 'metadata.json')!;
      const reviewMetadata = JSON.parse(await readFile(metadataEntry.stagedPath, 'utf8')) as {tables:Record<string,Array<Record<string,unknown>>>};
      const reviewHashes = new Set(reviewMetadata.tables.objects!.map(row => row.sha256 as string));
      const rawHash = createHash('sha256').update(screenshot).digest('hex');
      assert.ok(!reviewHashes.has(rawHash), '评审包不得包含已被最终遮盖图替代的原始截图对象');
      assert.ok(reviewHashes.has(createHash('sha256').update(maskedFirst).digest('hex')));
      assert.ok(reviewHashes.has(createHash('sha256').update(maskedSecond).digest('hex')));
      assert.ok(reviewHashes.has(createHash('sha256').update(attachment).digest('hex')));
      assert.equal(reviewMetadata.tables.ai_host_configurations!.length, 0);
      assert.equal(reviewMetadata.tables.ai_host_runs!.length, 0);
      assert.equal(reviewExport.manifest.counts.objects, reviewHashes.size);
    } finally {
      await removeSafeZipStage(reviewEntries);
    }
    const originalRaw = await requestWorkspaceTransport(endpoint, { method: 'evidence_get_object', workspaceId, evidenceId: 'd14-screenshot' }, 5000) as {base64:string};
    assert.deepEqual(Buffer.from(originalRaw.base64, 'base64'), screenshot, '评审包导出不能修改来源工作区中的原始截图');
    const reviewInspection = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath: reviewArchivePath } }, 15000) as {previewToken:string;manifest:{kind:string;counts:{objects:number}}};
    assert.equal(reviewInspection.manifest.kind, 'review');
    const rejectedReviewRestore = join(directory, 'review-restore-rejected');
    await assert.rejects(requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import',
      controlKey,
      input: { previewToken: reviewInspection.previewToken, requestId: 'd14-review-restore-rejected', mode: 'restore', destinationDirectory: rejectedReviewRestore, confirmRebind: true },
    }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_REVIEW_RESTORE_NOT_SUPPORTED');
    await assert.rejects(import('node:fs/promises').then(fs => fs.lstat(rejectedReviewRestore)), { code: 'ENOENT' });
    const reviewImportDirectory = join(directory, 'review-independent-import');
    const reviewImported = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import',
      controlKey,
      input: { previewToken: reviewInspection.previewToken, requestId: 'd14-review-independent-import', mode: 'independent', destinationDirectory: reviewImportDirectory },
    }, 30000) as {workspace:{workspaceId:string};counts:{objects:number}};
    assert.notEqual(reviewImported.workspace.workspaceId, workspaceId);
    assert.equal(reviewImported.counts.objects, reviewInspection.manifest.counts.objects);
    for (const [evidenceId, expectedBytes] of [['d14-screenshot', maskedFirst], ['d14-screenshot-second', maskedSecond], ['d14-mask-first', maskedFirst], ['d14-mask-second', maskedSecond], ['d14-attachment', attachment]] as const) {
      const evidence = await requestWorkspaceTransport(endpoint, { method: 'evidence_get_object', workspaceId: reviewImported.workspace.workspaceId, evidenceId }, 5000) as {base64:string};
      assert.deepEqual(Buffer.from(evidence.base64, 'base64'), expectedBytes, `评审导入应从 ${evidenceId} 读取正确的最终对象`);
    }
    const importedFlows = await requestWorkspaceTransport(endpoint, { method: 'recorded_flow_list', workspaceId: reviewImported.workspace.workspaceId, offset: 0 }, 5000) as {items:Array<{flowId:string;status:string;steps:unknown[]}>};
    const importedDraftFlow = importedFlows.items.find(item => item.flowId === 'd14-draft-flow');
    assert.equal(importedDraftFlow?.status, 'draft');
    assert.deepEqual(importedDraftFlow?.steps, [], '未完成的录制流程草稿应保留零步骤状态');
    const importedReviewBatch = await requestWorkspaceTransport(endpoint, { method: 'feedback_batch_get', workspaceId: reviewImported.workspace.workspaceId, batchId: feedback.batchId, controlKey }, 5000) as {items:Array<{reviewId:string}>};
    assert.equal(importedReviewBatch.items.length, 2);
    const importedPublishedFlow = await requestWorkspaceTransport(endpoint, { method: 'published_flow_get', workspaceId: reviewImported.workspace.workspaceId, batchId: feedback.batchId, flowId: 'd14-flow' }, 5000) as {workspaceId:string;flowId:string;status:string};
    assert.equal(importedPublishedFlow.workspaceId, reviewImported.workspace.workspaceId);
    assert.equal(importedPublishedFlow.flowId, 'd14-flow');
    assert.equal(importedPublishedFlow.status, 'saved');
    const importedReviewReplay = await requestWorkspaceTransport(endpoint, { method: 'replay_run_get', workspaceId: reviewImported.workspace.workspaceId, runId: 'd14-replay', controlKey }, 5000) as {workspaceId:string;status:string};
    assert.equal(importedReviewReplay.workspaceId, reviewImported.workspace.workspaceId);
    assert.equal(importedReviewReplay.status, 'passed');
    const importedHostRuns = await requestWorkspaceTransport(endpoint, { method: 'ai_host_run_list', workspaceId: reviewImported.workspace.workspaceId, offset: 0, controlKey }, 5000) as {items:unknown[]};
    assert.deepEqual(importedHostRuns.items, [], '评审包必须剔除宿主运行记录');
    const mergeProjectDirectory = join(directory, 'merge-target-project');
    await cp(projectDirectory, mergeProjectDirectory, { recursive: true, filter: source => !source.split(sep).includes('.stonemark') });
    const projectSelection = await requestWorkspaceTransport(endpoint, { method: 'project_inspect_directory', directory: mergeProjectDirectory, controlKey }, 10000) as {selectionToken:string};
    const openedMergeTarget = await requestWorkspaceTransport(endpoint, { method: 'project_open_directory', selectionToken: projectSelection.selectionToken, controlKey }, 15000) as {workspaceId:string};
    const mergeTargetWorkspaceId = openedMergeTarget.workspaceId;
    const mergeTargetDeadline = Date.now() + 15000;
    let mergeTargetReady = false;
    while (Date.now() < mergeTargetDeadline && !mergeTargetReady) {
      try {
        const revisions = await requestWorkspaceTransport(endpoint, { method: 'revision_list', workspaceId: mergeTargetWorkspaceId, offset: 0 }, 1000) as {latestRevisionId:string|null};
        mergeTargetReady = revisions.latestRevisionId === revisionId;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(mergeTargetReady, '合并目标项目应先发布相同内容的冻结修订');
    const mergeInspection = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath: reviewArchivePath, workspaceId: mergeTargetWorkspaceId } }, 15000) as {previewToken:string;merge:{allowed:boolean;conflicts:string[]}};
    assert.equal(mergeInspection.merge.allowed, true, mergeInspection.merge.conflicts.join('；'));
    const mergedReview = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import',
      controlKey,
      input: { previewToken: mergeInspection.previewToken, requestId: 'd14-review-merge', mode: 'merge', workspaceId: mergeTargetWorkspaceId },
    }, 30000) as {workspace:{workspaceId:string};mode:string;counts:{batches:number;drafts:number}};
    assert.equal(mergedReview.mode, 'merge');
    assert.equal(mergedReview.workspace.workspaceId, mergeTargetWorkspaceId);
    assert.equal(mergedReview.counts.batches, 1);
    assert.equal(mergedReview.counts.drafts, 2);
    const mergedLogicalEvidence = await requestWorkspaceTransport(endpoint, { method: 'evidence_get_object', workspaceId: mergeTargetWorkspaceId, evidenceId: 'd14-screenshot' }, 5000) as {base64:string};
    assert.deepEqual(Buffer.from(mergedLogicalEvidence.base64, 'base64'), maskedFirst);
    const mergedAttachment = await requestWorkspaceTransport(endpoint, { method: 'evidence_get_object', workspaceId: mergeTargetWorkspaceId, evidenceId: 'd14-attachment' }, 5000) as {base64:string};
    assert.deepEqual(Buffer.from(mergedAttachment.base64, 'base64'), attachment);
    const mergedReviewAgain = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import',
      controlKey,
      input: { previewToken: mergeInspection.previewToken, requestId: 'd14-review-merge', mode: 'merge', workspaceId: mergeTargetWorkspaceId },
    }, 15000) as {workspace:{workspaceId:string};counts:{batches:number}};
    assert.equal(mergedReviewAgain.workspace.workspaceId, mergeTargetWorkspaceId);
    assert.equal(mergedReviewAgain.counts.batches, 1, '相同合并请求重试需返回首次提交计数');
    const mergeReceiptDbPath = join(mergeProjectDirectory, '.stonemark', 'reviews.sqlite3');
    let receiptDb = new DatabaseSync(mergeReceiptDbPath);
    const validReceipt = receiptDb.prepare('SELECT counts_json FROM transfer_merge_receipts WHERE request_id=?').get('d14-review-merge') as {counts_json:string};
    receiptDb.prepare('UPDATE transfer_merge_receipts SET counts_json=? WHERE request_id=?').run('{"batches":"one"}', 'd14-review-merge');
    receiptDb.close();
    await assert.rejects(requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import', controlKey,
      input: { previewToken: mergeInspection.previewToken, requestId: 'd14-review-merge', mode: 'merge', workspaceId: mergeTargetWorkspaceId },
    }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_RECEIPT_CORRUPT', '回执计数形状无效时不能返回伪造结果');
    receiptDb = new DatabaseSync(mergeReceiptDbPath);
    receiptDb.prepare('UPDATE transfer_merge_receipts SET counts_json=? WHERE request_id=?').run(validReceipt.counts_json, 'd14-review-merge');
    receiptDb.close();
    const mergeJournalPath = join(serviceData, 'transfer-import-requests', `${createHash('sha256').update('d14-review-merge').digest('hex')}.json`);
    const mergeJournal = JSON.parse(await readFile(mergeJournalPath, 'utf8')) as {complete:boolean};
    mergeJournal.complete = false;
    await writeFile(mergeJournalPath, JSON.stringify(mergeJournal));
    await requestWorkspaceTransport(endpoint, {
      method: 'review_draft_save',
      workspaceId: mergeTargetWorkspaceId,
      expectedVersion: null,
      draft: {
        reviewId: 'd14-local-after-merge',
        evidence: { ...draftPayload.evidence, workspaceId: mergeTargetWorkspaceId, evidenceId: 'd14-screenshot', screenshot: 'd14-mask-first' },
        fields: { expected: '保留合并后的本地草稿', actual: '由用户在合并后新增', severity: 'normal', reproduction: '打开详情并复现' },
        attachments: [],
      },
    }, 5000);
    const movedReviewArchivePath = `${reviewArchivePath}.moved`;
    await rename(reviewArchivePath, movedReviewArchivePath);
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]);
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', '--workspace', projectDirectory], {
      cwd: resolve('.'), env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    const mergeRestartDeadline = Date.now() + 15000;
    let mergeRestarted = false;
    while (Date.now() < mergeRestartDeadline && !mergeRestarted) {
      try {
        await requestWorkspaceTransport(endpoint, { method: 'revision_list', workspaceId: mergeTargetWorkspaceId, offset: 0 }, 1000);
        mergeRestarted = true;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(mergeRestarted, `合并回执重启测试服务未就绪：${stderr}`);
    controlKey = (await readFile(controlPath, 'utf8')).trim();
    const receiptRetry = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import', controlKey,
      input: { previewToken: mergeInspection.previewToken, requestId: 'd14-review-merge', mode: 'merge', workspaceId: mergeTargetWorkspaceId },
    }, 15000) as {workspace:{workspaceId:string};counts:{batches:number}};
    assert.equal(receiptRetry.workspace.workspaceId, mergeTargetWorkspaceId);
    assert.equal(receiptRetry.counts.batches, 1, '数据库提交回执应在 journal 未完成时恢复原结果');
    const preservedDraftPage = await requestWorkspaceTransport(endpoint, { method: 'review_draft_list', workspaceId: mergeTargetWorkspaceId, offset: 0 }, 5000) as {items:Array<{reviewId:string;fields:{actual:string}}>} ;
    assert.equal(preservedDraftPage.items.find(item => item.reviewId === 'd14-local-after-merge')?.fields.actual, '由用户在合并后新增', '回执重试不得覆盖合并后的本地草稿');
    assert.equal((await requestWorkspaceTransport(endpoint, { method: 'feedback_batch_list', workspaceId: mergeTargetWorkspaceId, offset: 0, controlKey }, 5000) as {items:unknown[]}).items.length, 1, '回执重放不得重复插入批次');
    const unrelatedPackagePreview = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_inspect', controlKey, input: { archivePath },
    }, 15000) as {previewToken:string};
    await assert.rejects(requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import', controlKey,
      input: { previewToken: unrelatedPackagePreview.previewToken, requestId: 'd14-review-merge', mode: 'merge', workspaceId: mergeTargetWorkspaceId },
    }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_REQUEST_CONFLICT', '同一 requestId 不能改绑到其他归档');
    await rename(movedReviewArchivePath, reviewArchivePath);
    const completedJournal = JSON.parse(await readFile(mergeJournalPath, 'utf8')) as {complete:boolean};
    completedJournal.complete = true;
    await writeFile(mergeJournalPath, JSON.stringify(completedJournal));
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]);
    const mergeTargetDb = new DatabaseSync(join(mergeProjectDirectory, '.stonemark', 'reviews.sqlite3'));
    try { mergeTargetDb.prepare('DELETE FROM transfer_merge_receipts WHERE request_id=?').run('d14-review-merge'); }
    finally { mergeTargetDb.close(); }
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', '--workspace', projectDirectory], {
      cwd: resolve('.'), env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    const noReceiptDeadline = Date.now() + 15000;
    let noReceiptServiceReady = false;
    while (Date.now() < noReceiptDeadline && !noReceiptServiceReady) {
      try {
        await requestWorkspaceTransport(endpoint, { method: 'revision_list', workspaceId: mergeTargetWorkspaceId, offset: 0 }, 1000);
        noReceiptServiceReady = true;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(noReceiptServiceReady, `缺少数据库回执测试服务未就绪：${stderr}`);
    controlKey = (await readFile(controlPath, 'utf8')).trim();
    const replannedMerge = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import', controlKey,
      input: { previewToken: mergeInspection.previewToken, requestId: 'd14-review-merge', mode: 'merge', workspaceId: mergeTargetWorkspaceId },
    }, 15000) as {counts:{batches:number}};
    assert.equal(replannedMerge.counts.batches, 0, '完成journal缺少数据库回执时必须按当前目标重算，而非盲目返回旧计数');
    const afterReplannedBatches = await requestWorkspaceTransport(endpoint, { method: 'feedback_batch_list', workspaceId: mergeTargetWorkspaceId, offset: 0, controlKey }, 5000) as {items:unknown[]};
    assert.equal(afterReplannedBatches.items.length, 1, '缺回执重算不得重复写入已存在批次');
    const afterReplannedDrafts = await requestWorkspaceTransport(endpoint, { method: 'review_draft_list', workspaceId: mergeTargetWorkspaceId, offset: 0 }, 5000) as {items:Array<{reviewId:string}>};
    assert.ok(afterReplannedDrafts.items.some(item => item.reviewId === 'd14-local-after-merge'));
    let inspected = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath, workspaceId: 'another-workspace' } }, 15000) as {previewToken:string;diagnostics:string[]};
    t.diagnostic('D14阶段：归档inspect完成');
    assert.ok(inspected.previewToken);
    assert.ok(inspected.diagnostics.some(message => message.includes('不同')));
    const importedDirectory = join(directory, 'independent-import');
    const importInput = { previewToken: inspected.previewToken, requestId: 'd14-independent-import', mode: 'independent' as const, destinationDirectory: importedDirectory };
    t.diagnostic('D14阶段：开始独立导入');
    const imported = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: importInput }, 30000) as {workspace:{workspaceId:string;revisionId:string|null;storage:{objectCount:number}};counts:{revisions:number}};
    t.diagnostic('D14阶段：独立导入请求返回');
    t.diagnostic(`D14进程状态：${String(child.exitCode)}；凭据长度：${controlKey.length}`);
    t.diagnostic(`D14凭据文件稳定：${(await readFile(controlPath, 'utf8')).trim() === controlKey}`);
    assert.notEqual(imported.workspace.workspaceId, workspaceId);
    assert.equal(imported.workspace.revisionId, revisionId);
    assert.equal(imported.counts.revisions, 1);
    assert.ok(imported.workspace.storage.objectCount >= 4);
    assert.equal(await readFile(join(importedDirectory, 'orders', 'detail.html'), 'utf8'), '<html>D14</html>');
    assert.equal(await readFile(join(importedDirectory, 'modules', 'orders files', 'detail.html'), 'utf8'), '<html>嵌套空格路径</html>');
    await assert.rejects(requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: { ...importInput, destinationDirectory: join(directory, 'conflicting-target') } }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_REQUEST_CONFLICT');
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]);
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts', '--workspace', projectDirectory], {
      cwd: resolve('.'), env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    const restartDeadline = Date.now() + 15000;
    let restarted = false;
    while (Date.now() < restartDeadline && !restarted) {
      try {
        const latest = await requestWorkspaceTransport(endpoint, { method: 'revision_list', workspaceId: imported.workspace.workspaceId, offset: 0 }, 1000) as {latestRevisionId:string|null};
        restarted = latest.latestRevisionId === revisionId;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(restarted, '重启服务后必须能从目标目录重新打开导入工作区');
    controlKey = (await readFile(controlPath, 'utf8')).trim();
    inspected = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath } }, 15000) as {previewToken:string;diagnostics:string[]};
    const importJournalPath = join(serviceData, 'transfer-import-requests', `${createHash('sha256').update(importInput.requestId).digest('hex')}.json`);
    const importJournalPreviousPath = `${importJournalPath}.previous`;
    await writeFile(importJournalPreviousPath, await readFile(importJournalPath), { flag: 'wx' });
    await unlink(importJournalPath);
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]);
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts'], {
      cwd: resolve('.'), env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    const journalRestartDeadline = Date.now() + 15000;
    let journalServiceReady = false;
    while (Date.now() < journalRestartDeadline && !journalServiceReady) {
      try {
        controlKey = (await readFile(controlPath, 'utf8')).trim();
        await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }, 1000);
        journalServiceReady = true;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(journalServiceReady, `仅剩.previous的导入日志应可在服务重启后读取；服务状态：${stderr}`);
    const recoveredImport = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: importInput }, 15000) as {workspace:{workspaceId:string}};
    assert.equal(recoveredImport.workspace.workspaceId, imported.workspace.workspaceId, '仅剩.previous时重试必须返回同一工作区');
    await readFile(importJournalPath);
    const registrations = await requestWorkspaceTransport(endpoint, { method: 'project_list_workspaces', controlKey }, 5000) as Array<{workspaceId:string}>;
    assert.equal(registrations.filter(entry => entry.workspaceId === imported.workspace.workspaceId).length, 1, '日志恢复不能重复登记工作区');
    inspected = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath, workspaceId: 'another-workspace' } }, 15000) as {previewToken:string;diagnostics:string[]};
    const importedDrafts = await requestWorkspaceTransport(endpoint, { method: 'review_draft_list', workspaceId: imported.workspace.workspaceId, offset: 0 }, 5000) as {items:Array<{reviewId:string;evidence:{workspaceId:string};fields:{actual:string}}>};
    const importedDraft = importedDrafts.items.find(item => item.reviewId === 'd14-review');
    assert.equal(importedDraft?.evidence.workspaceId, imported.workspace.workspaceId);
    assert.equal(importedDraft?.fields.actual, `来源工作区文本 ${workspaceId}`, '普通文本中的来源ID不得被替换');
    const importedEvidence = await requestWorkspaceTransport(endpoint, { method: 'evidence_get_object', workspaceId: imported.workspace.workspaceId, evidenceId: 'd14-screenshot' }, 5000) as {base64:string};
    assert.deepEqual(Buffer.from(importedEvidence.base64, 'base64'), screenshot);
    t.diagnostic('D14阶段：导入证据和草稿读取完成');
    await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath } }, 5000);
    t.diagnostic('D14阶段：导入后管理凭据仍有效');
    let importedBatches: {items:Array<{batchId:string}>};
    try {
      importedBatches = await requestWorkspaceTransport(endpoint, { method: 'feedback_batch_list', workspaceId: imported.workspace.workspaceId, offset: 0, controlKey }, 5000) as {items:Array<{batchId:string}>};
    } catch (cause) {
      throw new Error(`导入批次读取失败：${(cause as Error).message}`, { cause });
    }
    t.diagnostic('D14阶段：导入批次读取完成');
    assert.equal(importedBatches.items[0]?.batchId, feedback.batchId);
    const importedFlow = await requestWorkspaceTransport(endpoint, { method: 'published_flow_get', workspaceId: imported.workspace.workspaceId, batchId: feedback.batchId, flowId: 'd14-flow' }, 5000) as {workspaceId:string;flowId:string};
    assert.equal(importedFlow.flowId, 'd14-flow');
    assert.equal(importedFlow.workspaceId, imported.workspace.workspaceId);
    const importedReplay = await requestWorkspaceTransport(endpoint, { method: 'replay_run_get', workspaceId: imported.workspace.workspaceId, runId: 'd14-replay', controlKey }, 5000) as {workspaceId:string;flow:{workspaceId:string};status:string};
    t.diagnostic('D14阶段：导入回放读取完成');
    assert.equal(importedReplay.workspaceId, imported.workspace.workspaceId);
    assert.equal(importedReplay.flow.workspaceId, imported.workspace.workspaceId);
    assert.equal(importedReplay.status, 'passed');
    const importedBackupFlows = await requestWorkspaceTransport(endpoint, { method: 'recorded_flow_list', workspaceId: imported.workspace.workspaceId, offset: 0 }, 5000) as {items:Array<{flowId:string;status:string;steps:unknown[]}>};
    const importedBackupDraftFlow = importedBackupFlows.items.find(item => item.flowId === 'd14-draft-flow');
    assert.equal(importedBackupDraftFlow?.status, 'draft');
    assert.deepEqual(importedBackupDraftFlow?.steps, []);
    const importedBackupHostRuns = await requestWorkspaceTransport(endpoint, { method: 'ai_host_run_list', workspaceId: imported.workspace.workspaceId, offset: 0, controlKey }, 5000) as {items:Array<{runId:string;status:string;message:string;exitCode:number|null;exitConfirmation?:{status:string;message:string;exitCode:number|null}}>} ;
    const importedHostExit = importedBackupHostRuns.items.find(item => item.runId === hostExit.runId);
    assert.ok(importedHostExit, '备份必须保留本轮宿主运行记录');
    assert.deepEqual(
      { runId: importedHostExit.runId, status: importedHostExit.status, message: importedHostExit.message, exitCode: importedHostExit.exitCode, exitConfirmation: importedHostExit.exitConfirmation },
      { runId: hostExit.runId, status: hostExit.status, message: hostExit.message, exitCode: hostExit.exitCode, exitConfirmation: hostExit.exitConfirmation },
      '备份导入必须完整保留未领取请求的归一化状态及原始退出确认',
    );
    const importedBaseline = await requestWorkspaceTransport(endpoint, { method: 'revision_list', workspaceId: imported.workspace.workspaceId, offset: 0 }, 5000) as {baseline:{workspaceId:string;revisionId:string}|null};
    assert.equal(importedBaseline.baseline?.workspaceId, imported.workspace.workspaceId);
    assert.equal(importedBaseline.baseline?.revisionId, revisionId);
    const importedAgain = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: importInput }, 15000) as {workspace:{workspaceId:string}};
    assert.equal(importedAgain.workspace.workspaceId, imported.workspace.workspaceId, '相同requestId重试必须返回同一工作区');
    await assert.rejects(requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: { ...importInput, destinationDirectory: join(directory, 'conflicting-target') } }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_REQUEST_CONFLICT');
    const restoredDirectory = join(directory, 'restored-workspace');
    mkdirSync(restoredDirectory);
    const restoreInput = { previewToken: inspected.previewToken, requestId: 'd14-restore-import', mode: 'restore' as const, destinationDirectory: restoredDirectory };
    await assert.rejects(requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: restoreInput }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_REBIND_CONFIRMATION_REQUIRED');
    const activeAttempt = await requestWorkspaceTransport(endpoint, { method: 'review_claim_batch', workspaceId, batchId: feedback.batchId, requestId: 'd14-restore-active-attempt' }, 5000) as {attemptId:string};
    await assert.rejects(requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: { ...restoreInput, confirmRebind: true } }, 15000), (error: unknown) => (error as {code?:string}).code === 'TRANSFER_WORKSPACE_BUSY');
    await requestWorkspaceTransport(endpoint, { method: 'feedback_attempt_finish', workspaceId, controlKey, batchId: feedback.batchId, attemptId: activeAttempt.attemptId }, 5000);
    const restored = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: { ...restoreInput, confirmRebind: true } }, 30000) as {workspace:{workspaceId:string;revisionId:string|null}};
    assert.equal(restored.workspace.workspaceId, workspaceId);
    assert.equal(restored.workspace.revisionId, revisionId);
    assert.equal(await readFile(join(projectDirectory, 'orders', 'detail.html'), 'utf8'), '<html>D14</html>', '恢复不能删除或修改原来源目录');
    assert.equal(await readFile(join(restoredDirectory, 'orders', 'detail.html'), 'utf8'), '<html>D14</html>');
    const archivedEntries=await readSafeZip(archivePath);
    try{
      const manifestEntry=archivedEntries.find(entry=>entry.path==='manifest.json')!;
      const metadataEntry=archivedEntries.find(entry=>entry.path==='metadata.json')!;
      const manifest=JSON.parse(await readFile(manifestEntry.stagedPath,'utf8')) as {metadata:{sha256:string;sizeBytes:number};sourceSchemaVersion:number;objects:Array<{sha256:string;sizeBytes:number;path:string}>};
      const metadata=JSON.parse(await readFile(metadataEntry.stagedPath,'utf8')) as {tables:{workspace_meta:Array<Record<string,unknown>>}};
      const objectEntries=archivedEntries.filter(entry=>entry.path.startsWith('objects/')).map(entry=>({path:entry.path,sourcePath:entry.stagedPath,expectedSha256:entry.sha256,expectedSizeBytes:entry.sizeBytes}));
      const inspectArchive=async(archive:string,manifestValue:unknown,metadataBytes:Buffer,objects:SafeZipEntry[]=objectEntries,expectedCode='INVALID_TRANSFER_ARCHIVE')=>{
        await writeSafeZip([{path:'manifest.json',bytes:Buffer.from(JSON.stringify(manifestValue))},{path:'metadata.json',bytes:metadataBytes},...objects],archive);
        await assert.rejects(requestWorkspaceTransport(endpoint,{method:'workspace_transfer_inspect',controlKey,input:{archivePath:archive}},15000),(error:unknown)=>(error as {code?:string}).code===expectedCode);
      };
      metadata.tables.workspace_meta[0]!.saving='0';
      const badMetadata=Buffer.from(JSON.stringify(metadata));
      const badManifest={...manifest,metadata:{path:'metadata.json' as const,sha256:createHash('sha256').update(badMetadata).digest('hex'),sizeBytes:badMetadata.byteLength}};
      const badTypedArchive=join(directory,'bad-typed.zip');
      await inspectArchive(badTypedArchive,badManifest,badMetadata);
      const unknownArchive=join(directory,'unknown-entry.zip');
      await writeSafeZip([{path:'manifest.json',bytes:await readFile(manifestEntry.stagedPath)},{path:'metadata.json',bytes:await readFile(metadataEntry.stagedPath)},...objectEntries,{path:'evil.sql',bytes:Buffer.from('select 1')}],unknownArchive);
      await assert.rejects(requestWorkspaceTransport(endpoint,{method:'workspace_transfer_inspect',controlKey,input:{archivePath:unknownArchive}},15000),(error:unknown)=>(error as {code?:string}).code==='INVALID_TRANSFER_ARCHIVE');
      const largeManifest = {
        ...manifest,
        objects: Array.from({ length: 12000 }, (_, index) => ({
          sha256: createHash('sha256').update(`manifest-only-${index}`).digest('hex'),
          sizeBytes: index,
          path: `objects/${createHash('sha256').update(`manifest-only-${index}`).digest('hex')}`,
        })),
      };
      const largeManifestBytes = Buffer.from(JSON.stringify(largeManifest));
      assert.ok(largeManifestBytes.byteLength > 1024 * 1024);
      assert.ok(largeManifestBytes.byteLength < TRANSFER_MANIFEST_MAX_BYTES);
      const largeManifestArchive = join(directory, 'large-manifest.zip');
      await writeSafeZip([
        { path: 'manifest.json', bytes: largeManifestBytes },
        { path: 'metadata.json', sourcePath: metadataEntry.stagedPath },
        ...objectEntries,
      ], largeManifestArchive);
      await assert.rejects(
        requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath: largeManifestArchive } }, 15000),
        (error: unknown) => (error as {code?:string}).code === 'INVALID_TRANSFER_ARCHIVE' && !(error as Error).message.includes('超过大小限制'),
        '超过旧1MiB但低于新16MiB界限的manifest应进入后续内容校验而非被容量拒绝',
      );
      const oversizedManifest = Buffer.concat([Buffer.from(JSON.stringify(manifest)), Buffer.alloc(TRANSFER_MANIFEST_MAX_BYTES)]);
      const oversizedManifestArchive = join(directory, 'oversized-manifest.zip');
      await writeSafeZip([
        { path: 'manifest.json', bytes: oversizedManifest },
        { path: 'metadata.json', sourcePath: metadataEntry.stagedPath },
        ...objectEntries,
      ], oversizedManifestArchive);
      await assert.rejects(
        requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath: oversizedManifestArchive } }, 15000),
        (error: unknown) => (error as {code?:string}).code === 'INVALID_TRANSFER_ARCHIVE' && (error as Error).message.includes('超过大小限制'),
      );
      const futureArchive=join(directory,'future-schema.zip');
      await inspectArchive(futureArchive,{...manifest,sourceSchemaVersion:99},await readFile(metadataEntry.stagedPath),objectEntries,'TRANSFER_SCHEMA_UNSUPPORTED');
      const missingObjectArchive=join(directory,'missing-object.zip');
      await inspectArchive(missingObjectArchive,manifest,await readFile(metadataEntry.stagedPath),objectEntries.slice(1));
      const alteredObjectArchive=join(directory,'altered-object.zip');
      const alteredObjects=objectEntries.map((entry,index)=>index===0?{path:entry.path,bytes:Buffer.alloc(entry.expectedSizeBytes,0)}:entry);
      await inspectArchive(alteredObjectArchive,manifest,await readFile(metadataEntry.stagedPath),alteredObjects);
      const badHashArchive=join(directory,'bad-object-hash.zip');
      const tamperedManifest={...manifest,objects:manifest.objects.map((object,index)=>index===0?{...object,sha256:'0'.repeat(64),path:`objects/${'0'.repeat(64)}`} :object)};
      await inspectArchive(badHashArchive,tamperedManifest,await readFile(metadataEntry.stagedPath));
    }finally{await removeSafeZipStage(archivedEntries);}
    const destination = join(directory, 'materialized');
    const materialized = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_materialize', workspaceId, controlKey, input: { revisionId, entryPageId: 'summary', scenarioId: 'order-case', destinationDirectory: destination } }, 15000) as {files:Array<{path:string}>;directory:string};
    assert.equal(materialized.directory, destination);
    assert.ok(materialized.files.some(file => file.path === 'stonemark.project.json'));
    assert.equal(await readFile(join(destination, 'orders', 'detail.html'), 'utf8'), '<html>D14</html>');
    assert.equal(await readFile(join(destination, 'orders', 'summary.html'), 'utf8'), '<html>摘要</html>');
    assert.equal(await readFile(join(destination, 'modules', 'orders files', 'detail.html'), 'utf8'), '<html>嵌套空格路径</html>');
    assert.deepEqual(JSON.parse(await readFile(join(destination, 'fixtures', 'order.json'),'utf8')),{orderId:'demo-order'});
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]);
    child = undefined;
    rmSync(restoredDirectory, { recursive: true, force: false });
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts'], {
      cwd: resolve('.'), env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    const missingSourceDeadline = Date.now() + 15000;
    let missingSourceServiceReady = false;
    let missingSourcePreview = '';
    while (Date.now() < missingSourceDeadline && !missingSourcePreview) {
      try {
        controlKey = (await readFile(controlPath, 'utf8')).trim();
        const response = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath } }, 1000) as {previewToken:string};
        missingSourcePreview = response.previewToken;
        missingSourceServiceReady = true;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(missingSourceServiceReady);
    const movedRestore = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_import', controlKey, input: { previewToken: missingSourcePreview, requestId: 'd14-restore-after-source-move', mode: 'restore', destinationDirectory: join(directory, 'restore-after-move'), confirmRebind: true } }, 30000) as {workspace:{workspaceId:string;revisionId:string|null}};
    assert.equal(movedRestore.workspace.workspaceId, workspaceId);
    assert.equal(movedRestore.workspace.revisionId, revisionId);
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]);
    const damagedDbPath = join(directory, 'restore-after-move', '.stonemark', 'reviews.sqlite3');
    const damagedDbBytes = Buffer.from('D14 damaged source database bytes');
    await writeFile(damagedDbPath, damagedDbBytes);
    child = spawn(process.execPath, ['--experimental-sqlite', '--import', 'tsx', 'src/workspace-service/main.ts'], {
      cwd: resolve('.'), env: { ...process.env, STONEMARK_PIPE: endpoint, STONEMARK_DATA_DIR: serviceData }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', value => { stderr += String(value); });
    const damagedSourceDeadline = Date.now() + 15000;
    let damagedSourcePreview = '';
    while (Date.now() < damagedSourceDeadline && !damagedSourcePreview) {
      try {
        controlKey = (await readFile(controlPath, 'utf8')).trim();
        const response = await requestWorkspaceTransport(endpoint, { method: 'workspace_transfer_inspect', controlKey, input: { archivePath } }, 1000) as {previewToken:string};
        damagedSourcePreview = response.previewToken;
      } catch { await new Promise(resolveDelay => setTimeout(resolveDelay, 50)); }
    }
    assert.ok(damagedSourcePreview, `原库损坏时仍应能检查完整归档；服务状态：${stderr}`);
    const damagedDbRestore = await requestWorkspaceTransport(endpoint, {
      method: 'workspace_transfer_import',
      controlKey,
      input: { previewToken: damagedSourcePreview, requestId: 'd14-restore-after-db-damage', mode: 'restore', destinationDirectory: join(directory, 'restore-after-db-damage'), confirmRebind: true },
    }, 30000) as {workspace:{workspaceId:string;revisionId:string|null};diagnostics?:string[]};
    assert.equal(damagedDbRestore.workspace.workspaceId, workspaceId);
    assert.equal(damagedDbRestore.workspace.revisionId, revisionId);
    assert.ok(damagedDbRestore.diagnostics?.some(message => message.includes('数据库')), '恢复结果应说明原数据库不可用的情况');
    assert.deepEqual(await readFile(damagedDbPath), damagedDbBytes, '恢复不能改写原损坏数据库');
  } finally {
    if (child && child.exitCode === null) { child.kill(); await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 5000))]); }
    cleanDirectory(directory);
    if (usesFallbackEndpoint) rmSync(dirname(endpoint), { recursive: true, force: true });
  }
});
