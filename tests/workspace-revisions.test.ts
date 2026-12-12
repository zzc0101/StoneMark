import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceDatabase } from '../src/workspace-service/database.js';

const root=resolve('.artifacts/d04');
const project={schemaVersion:1 as const,projectId:'p1',name:'项目',entryPageId:'home',modules:[{id:'m1',directory:'.',pages:[{id:'home',path:'index.html',name:'首页'},{id:'detail',path:'detail.html',name:'详情'}]}],scenarios:[{id:'s1',name:'默认',entryPageId:'detail',fixturePath:'fixture.json'}],defaultScenarioId:'s1'};
function fixture(){mkdirSync(root,{recursive:true});return mkdtempSync(join(root,'case-'));}
function clean(dir:string){const resolved=realpathSync(dir),rel=relative(realpathSync(root),resolved);if(!rel||rel==='..'||rel.startsWith(`..${process.platform==='win32'?'\\':'/'}`)||isAbsolute(rel))throw new Error('拒绝清理任务根目录之外的路径');rmSync(resolved,{recursive:true,force:true});}
test('修订发布、重复内容、父链、基线、变更及对象共享在复开后持久化',()=>{
 const dir=fixture();let db:WorkspaceDatabase|undefined;
 try{db=new WorkspaceDatabase(dir,'ws-1');const h1='a'.repeat(64),h2='b'.repeat(64);
  const a=db.publishRevision({project,contentSha256:'1'.repeat(64),files:[{path:'index.html',sha256:h1,sizeBytes:2}]});assert.equal(a.revisionId,'R1');
  assert.deepEqual(db.getBaseline(),{workspaceId:'ws-1',revisionId:'R1',entryPageId:'detail',scenarioId:'s1'});db.setBaseline({workspaceId:'ws-1',revisionId:'R1',entryPageId:'home',scenarioId:null});
  const seq=db.getState().sequence;assert.equal(db.publishRevision({project,contentSha256:'1'.repeat(64),files:[{path:'index.html',sha256:h1,sizeBytes:2}]}).revisionId,'R1');assert.equal(db.getState().sequence,seq);
  assert.throws(()=>db!.publishRevision({project,contentSha256:'4'.repeat(64),files:[{path:'index.html',sha256:h1,sizeBytes:2},{path:'INDEX.HTML',sha256:h1,sizeBytes:2}]}),{code:'INVALID_REVISION_FILE'});
  const b=db.publishRevision({project,contentSha256:'2'.repeat(64),files:[{path:'index.html',sha256:h2,sizeBytes:3},{path:'new.txt',sha256:h1,sizeBytes:2}]});assert.equal(b.parentRevisionId,'R1');
  const c=db.publishRevision({project,contentSha256:'1'.repeat(64),files:[{path:'index.html',sha256:h1,sizeBytes:2}]});assert.equal(c.revisionId,'R3');assert.equal(c.parentRevisionId,'R2');
  assert.deepEqual(db.getRevisionChanges('R2','R1').changes.map(x=>[x.path,x.kind]),[['index.html','modified'],['new.txt','added']]);assert.equal(db.listReferencedObjects().length,2);
  db.close();db=undefined;db=new WorkspaceDatabase(dir,'ws-1');assert.equal(db.getRevision('R2')?.files.length,2);assert.equal(db.getBaseline()?.revisionId,'R1');assert.equal(db.listRevisions().revisions.length,3);
  assert.throws(()=>db!.setBaseline({workspaceId:'ws-1',revisionId:'R2',entryPageId:'missing',scenarioId:null}),{code:'INVALID_BASELINE'});
 }finally{db?.close();clean(dir);}
});
test('同哈希尺寸冲突时完整回滚且旧的 saving 与 revision 指针保持可用',()=>{
 const dir=fixture();let db:WorkspaceDatabase|undefined;
 try{db=new WorkspaceDatabase(dir,'ws-1');db.referenceObject('ev',{sha256:'c'.repeat(64),sizeBytes:1});db.setRevisionState('legacy',true);assert.throws(()=>db!.publishRevision({project,contentSha256:'3'.repeat(64),files:[{path:'index.html',sha256:'c'.repeat(64),sizeBytes:2}]}),{code:'OBJECT_SIZE_MISMATCH'});assert.equal(db.listRevisions().revisions.length,0);assert.deepEqual(db.getState().stableRevisionId,'legacy');assert.equal(db.getState().saving,true);assert.equal(db.getBaseline(),null);assert.equal(db.getState().objectCount,1);db.setRevisionSaving(false);assert.equal(db.getState().stableRevisionId,'legacy');}
 finally{db?.close();clean(dir);}
});
test('真实 v1 数据库只在 workspaceId 匹配时迁移并保留旧记录',()=>{
 const dir=fixture();let db:WorkspaceDatabase|undefined;let raw:DatabaseSync|undefined;
 try{raw=new DatabaseSync(join(dir,'reviews.sqlite3'));raw.exec(`CREATE TABLE workspace_meta(workspace_id TEXT PRIMARY KEY,sequence INTEGER NOT NULL DEFAULT 0,revision_id TEXT,saving INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE batches(batch_id TEXT PRIMARY KEY,payload TEXT NOT NULL);CREATE TABLE attempts(attempt_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES batches(batch_id),request_id TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL,UNIQUE(batch_id,request_id));CREATE UNIQUE INDEX one_active_attempt ON attempts((1)) WHERE status='active';CREATE TABLE objects(sha256 TEXT PRIMARY KEY,size_bytes INTEGER NOT NULL);CREATE TABLE evidence_objects(evidence_id TEXT PRIMARY KEY,sha256 TEXT NOT NULL REFERENCES objects(sha256));
 INSERT INTO workspace_meta(workspace_id,sequence,revision_id,saving) VALUES('ws-1',7,'legacy-r',0);INSERT INTO batches VALUES('old','{}');INSERT INTO objects VALUES('${'d'.repeat(64)}',4);INSERT INTO evidence_objects VALUES('e-old','${'d'.repeat(64)}');PRAGMA user_version=1;`);raw.close();raw=undefined;
  db=new WorkspaceDatabase(dir,'ws-1');assert.equal(db.getState().sequence,7);assert.equal(db.getState().stableRevisionId,'legacy-r');assert.equal(db.getState().batchCount,1);assert.deepEqual(db.listReferencedObjects(),[{sha256:'d'.repeat(64),sizeBytes:4}]);db.close();db=undefined;
  assert.throws(()=>new WorkspaceDatabase(dir,'ws-other'),{code:'WORKSPACE_MISMATCH'});
 }finally{raw?.close();db?.close();clean(dir);}
});
