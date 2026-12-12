import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, mkdir, writeFile, readFile, rm, unlink, lstat, realpath, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';

const repo = path.resolve('.');
const root = path.join(repo,'.artifacts','d02');
const canonicalTempRoot = await realpath(os.tmpdir());
const endpoint = process.platform === 'win32'
  ? `\\\\.\\pipe\\stonemark-d02-${process.pid}-${randomUUID().slice(0,8)}`
  : path.join(canonicalTempRoot, `stonemark-${process.getuid?.() ?? 'user'}-${process.pid}-${randomUUID().slice(0,8)}`, 's.sock');
const env = { ...process.env, STONEMARK_PIPE:endpoint, STONEMARK_DATA_DIR:'' };

test('D02 本机服务跨进程授权、并发领取与重启恢复', async () => {
  await mkdir(root,{recursive:true});
  const sandbox=await mkdtemp(path.join(root,'integration-'));
  env.STONEMARK_DATA_DIR=path.join(sandbox,'service-data');
  const first=path.join(sandbox,'副本 一'), second=path.join(sandbox,'副本 二'), unauthorized=path.join(sandbox,'未授权');
  await cp(path.join(repo,'samples','orders-r18'),first,{recursive:true}); await cp(path.join(repo,'samples','orders-r18'),second,{recursive:true}); await cp(path.join(repo,'samples','orders-r18'),unauthorized,{recursive:true});
  let proc:ChildProcess|undefined;
  try {
    proc=await start([first,second]);
    const ids=JSON.parse(await readFile(path.join(env.STONEMARK_DATA_DIR!,'workspaces.json'),'utf8')).entries.map((x:{workspaceId:string})=>x.workspaceId) as string[];
    assert.equal(ids.length,2); assert.notEqual(ids[0],ids[1]);
    assert.equal((await readFile(path.join(first,'.stonemark','reviews.sqlite3'))).length>0,true);
    assert.equal((await readFile(path.join(second,'.stonemark','reviews.sqlite3'))).length>0,true);
    assert.equal(await exists(path.join(unauthorized,'.stonemark')),false);
    await assert.rejects(requestWorkspaceTransport(endpoint,{method:'project_get_context',workspaceId:'ws-unauthorized'}));
    await assert.rejects(requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId:'ws-orders-demo',evidenceId:'evidence-malformed'}));
    await assert.rejects(requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId:'ws-orders-demo',evidenceId:'evidence-malformed',base64:'%%%'}));
    const batch={batchId:'batch-d02-test',workspaceId:'ws-orders-demo',items:[{reviewId:'review-d02-test',evidenceId:'evidence-d02-test',evidenceRevisionId:'R18',targetRevisionId:'R18'}]};
    await requestWorkspaceTransport(endpoint,{method:'batch_save',workspaceId:'ws-orders-demo',batch});
    const contenders=await Promise.allSettled([requestWorkspaceTransport(endpoint,{method:'batch_claim',workspaceId:'ws-orders-demo',batchId:batch.batchId,requestId:'request-a'}),requestWorkspaceTransport(endpoint,{method:'batch_claim',workspaceId:'ws-orders-demo',batchId:batch.batchId,requestId:'request-b'})]);
    assert.equal(contenders.filter(x=>x.status==='fulfilled').length,1);
    const winner=contenders.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<any>;
    const replay=await requestWorkspaceTransport(endpoint,{method:'batch_claim',workspaceId:'ws-orders-demo',batchId:batch.batchId,requestId:winner.value.claimRequestId}); assert.equal((replay as any).attemptId,winner.value.attemptId);
    const bytes=Buffer.from('persistent D02 evidence');
    await requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId:'ws-orders-demo',evidenceId:'evidence-d02-test',base64:bytes.toString('base64')});
    await requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId:'ws-orders-demo',evidenceId:'evidence-missing-test',base64:Buffer.from('object to remove').toString('base64')});
    await assert.rejects(requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId:'ws-orders-demo',evidenceId:'evidence-d02-test',base64:Buffer.from('different').toString('base64')}));
    await stop(proc); proc=undefined;
    const staging=path.join(env.STONEMARK_DATA_DIR!,'demo','ws-orders-demo','staging'); await writeFile(path.join(staging,'.stonemark-object-00000000-0000-4000-8000-000000000001.part'),'leftover');
    const descriptor=await requestWithoutServerToFindReference('evidence-missing-test'); await unlink(path.join(env.STONEMARK_DATA_DIR!,'demo','ws-orders-demo','objects',descriptor.sha256));
    proc=await start([first,second]);
    const context=await requestWorkspaceTransport(endpoint,{method:'project_get_context',workspaceId:'ws-orders-demo'}) as any;
    assert.equal((await requestWorkspaceTransport(endpoint,{method:'batch_claim',workspaceId:'ws-orders-demo',batchId:batch.batchId,requestId:winner.value.claimRequestId}) as any).attemptId,winner.value.attemptId);
    assert.equal(Buffer.from((await requestWorkspaceTransport(endpoint,{method:'evidence_get_object',workspaceId:'ws-orders-demo',evidenceId:'evidence-d02-test'}) as any).base64,'base64').toString(),'persistent D02 evidence');
    assert.equal(context.storage.recovery.removedStagedFiles,1); assert.ok(context.storage.recovery.missingObjects.includes(descriptor.sha256));
    await stop(proc); proc=undefined;
    const registryFile=path.join(env.STONEMARK_DATA_DIR!,'workspaces.json');
    const stored=JSON.parse(await readFile(registryFile,'utf8')) as {version:number;entries:{workspaceId:string;directory:string;identity:string;projectId:string}[]};
    if(process.platform==='win32') {
      for(const entry of stored.entries) { const st=await lstat(entry.directory); entry.identity=`${st.dev}:${st.ino}`; }
      await writeFile(registryFile,JSON.stringify(stored));
    }
    proc=await start([first,second]);
    const upgraded=JSON.parse(await readFile(registryFile,'utf8')).entries as {workspaceId:string;directory:string;identity:string}[];
    if(process.platform==='win32') { assert.deepEqual(upgraded.map(x=>x.workspaceId),ids); assert.ok(upgraded.every(x=>x.identity.startsWith('win32:'))); }
    await stop(proc); proc=undefined;
    const replacement=path.join(sandbox,'replacement'); await cp(path.join(repo,'samples','orders-r18'),replacement,{recursive:true});
    await rename(first,path.join(sandbox,'first-old')); await rename(replacement,first);
    proc=await start([]);
    await assert.rejects(requestWorkspaceTransport(endpoint,{method:'project_get_context',workspaceId:ids[0]}),(e:any)=>e.code==='WORKSPACE_CHANGED');
    assert.equal(await exists(path.join(first,'.stonemark')),false);
    await stop(proc); proc=undefined;
    proc=await start([first,second]);
    const updated=JSON.parse(await readFile(registryFile,'utf8')).entries as {workspaceId:string;directory:string}[];
    assert.equal(updated.filter(x=>x.directory===first).length,1); assert.equal(updated.some(x=>x.workspaceId===ids[1]),true);
    assert.notEqual(updated.find(x=>x.directory===first)!.workspaceId,ids[0]);
    assert.equal((await readFile(path.join(path.join(sandbox,'first-old'),'.stonemark','reviews.sqlite3'))).length>0,true);
  } finally {
    if(proc) await stop(proc);
    if(await realpath(sandbox)===sandbox) await rm(sandbox,{recursive:true,force:true});
    if(process.platform!=='win32') { const socketDir=path.dirname(endpoint); try { if(await realpath(socketDir)===socketDir&&path.dirname(socketDir)===canonicalTempRoot) await rm(socketDir,{recursive:true,force:true}); } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e; } }
  }
});

async function start(workspaces:string[]) {
  const args=['--experimental-sqlite','--import','tsx','src/workspace-service/main.ts',...workspaces.flatMap(x=>['--workspace',x])];
  const child=spawn(process.execPath,args,{cwd:repo,env,stdio:['ignore','ignore','pipe'],windowsHide:true});
  let stderr=''; child.stderr!.setEncoding('utf8'); child.stderr!.on('data',(s:string)=>{stderr+=s;});
  const deadline=Date.now()+30000;
  while(Date.now()<deadline) { if(child.exitCode!==null) throw new Error(`工作区服务启动失败：${stderr}`); try { await requestWorkspaceTransport(endpoint,{method:'project_get_context'},500); return child; } catch { await new Promise(r=>setTimeout(r,100)); } }
  child.kill(); throw new Error(`等待工作区服务启动超时：${stderr}`);
}
async function stop(child:ChildProcess) { child.kill(); await Promise.race([once(child,'exit'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('服务进程未退出')),10000))]); }
async function exists(file:string) { try { await lstat(file); return true; } catch (e) { if((e as NodeJS.ErrnoException).code==='ENOENT') return false; throw e; } }
async function requestWithoutServerToFindReference(evidenceId:string) {
  const { WorkspaceDatabase }=await import('../src/workspace-service/database.js');
  const db=new WorkspaceDatabase(path.join(env.STONEMARK_DATA_DIR!,'demo','ws-orders-demo'),'ws-orders-demo');
  const result=db.findObjectByEvidence(evidenceId); if(!result) throw new Error('证据数据库引用丢失'); db.close(); return result;
}
