import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { managementKeyPath } from '../src/workspace-service/management-key.js';

const repo=path.resolve('.');
const fallbackTmp = process.platform === 'darwin' ? '/private/tmp' : '/tmp';
const endpoint = await (async () => {
  if (process.platform === 'win32') return `\\\\.\\pipe\\stonemark-d04-${process.pid}-${randomUUID().slice(0,8)}`;
  const dirName = `sm-d04-${process.pid}-${randomUUID().slice(0,6)}`;
  const candidate = path.join(await realpath(os.tmpdir()), dirName, 's.sock');
  return Buffer.byteLength(candidate) <= 96 ? candidate : path.join(fallbackTmp, dirName, 's.sock');
})();
const env={...process.env,STONEMARK_PIPE:endpoint,STONEMARK_DATA_DIR:''};

test('D04 固定修订、坏清单恢复、快照资源预览及授权边界',async()=>{
 await mkdir(path.join(repo,'.artifacts'),{recursive:true});
 const oldDataDir=process.env.STONEMARK_DATA_DIR;const sandbox=await mkdtemp(path.join(repo,'.artifacts','d04-'));env.STONEMARK_DATA_DIR=path.join(sandbox,'data');process.env.STONEMARK_DATA_DIR=env.STONEMARK_DATA_DIR;
 const root=path.join(sandbox,'中文项目');await mkdir(root,{recursive:true});
 const manifest={schemaVersion:1,projectId:`project-${randomUUID()}`,name:'固定修订',entryPageId:'home',modules:[{id:'main',directory:'.',pages:[{id:'home',path:'index.html',name:'首页'}]}]};
 await writeFile(path.join(root,'stonemark.project.json'),JSON.stringify(manifest));
 await writeFile(path.join(root,'index.html'),'<link rel="stylesheet" href="style.css"><script src="app.js"></script><h1>初始</h1>');
 await writeFile(path.join(root,'style.css'),'body{color:red}');await writeFile(path.join(root,'app.js'),'window.version="old"');
 let proc:ChildProcess|undefined;
 try {
  proc=await start([root]);const key=(await readFile(managementKeyPath(endpoint),'utf8')).trim();const authorized=await requestWorkspaceTransport(endpoint,{method:'project_list_workspaces',controlKey:key}) as any[];const workspaceId=authorized[0]!.workspaceId;
  await waitRevision(workspaceId,1);const first=await requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId}) as any;assert.equal(first.revisions.length,1);const oldId=first.revisions[0].revisionId;
  await writeFile(path.join(root,'index.html'),'<link rel="stylesheet" href="style.css"><script src="app.js"></script><h1>更新</h1>');await writeFile(path.join(root,'style.css'),'body{color:blue}');await writeFile(path.join(root,'app.js'),'window.version="new"');
  await requestWorkspaceTransport(endpoint,{method:'revision_refresh',workspaceId});await waitRevision(workspaceId,2);
  const history=await requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId}) as any;assert.equal(history.revisions.length,2);const newId=history.revisions[0].revisionId;
  const changes=await requestWorkspaceTransport(endpoint,{method:'revision_changes',workspaceId,revisionId:newId}) as any;assert.equal(changes.fromRevisionId,oldId);assert.equal(changes.changes.length,3);
  const opened=await requestWorkspaceTransport(endpoint,{method:'revision_open_preview',workspaceId,revisionId:oldId,scenarioId:null}) as any;const ticket=await fetch(opened.url,{redirect:'manual'});assert.equal(ticket.status,302);const cookie=ticket.headers.get('set-cookie')!.split(';',1)[0]!;const response=await fetch(new URL(ticket.headers.get('location')!,opened.origin),{headers:{cookie}});assert.equal(response.status,200);assert.match(await response.text(),/初始/);
  assert.equal((await fetch(new URL('/style.css',opened.origin),{headers:{cookie}})).status,200);assert.equal((await fetch(new URL('/.stonemark/reviews.sqlite3',opened.origin),{headers:{cookie}})).status,404);
  await requestWorkspaceTransport(endpoint,{method:'revision_close_preview',workspaceId,sessionId:opened.sessionId});
  await assert.rejects(requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId:'ws-unknown'}));
  await writeFile(path.join(root,'stonemark.project.json'),'{broken');await stop(proc);proc=undefined;proc=await start([]);
  const restored=await requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId}) as any;assert.equal(restored.revisions.length,2);assert.equal(restored.latestRevisionId,newId);
  const reopened=await requestWorkspaceTransport(endpoint,{method:'revision_open_preview',workspaceId,revisionId:oldId,scenarioId:null}) as any;const ticket2=await fetch(reopened.url,{redirect:'manual'});assert.equal(ticket2.status,302);
 } finally {if(proc)await stop(proc);if(oldDataDir===undefined)delete process.env.STONEMARK_DATA_DIR;else process.env.STONEMARK_DATA_DIR=oldDataDir;try{if(await realpath(sandbox)===sandbox)await rm(sandbox,{recursive:true,force:true});}catch{}if(process.platform!=='win32'){try{await rm(path.dirname(endpoint),{recursive:true,force:true});}catch{}}}
});
async function start(workspaces:string[]){const child=spawn(process.execPath,['--experimental-sqlite','--import','tsx','src/workspace-service/main.ts',...workspaces.flatMap(w=>['--workspace',w])],{cwd:repo,env,stdio:['ignore','ignore','pipe'],windowsHide:true});let stderr='';child.stderr!.setEncoding('utf8');child.stderr!.on('data',(s:string)=>stderr+=s);const end=Date.now()+15000;while(Date.now()<end){if(child.exitCode!==null)throw new Error(`服务启动失败：${stderr}`);try{const key=(await readFile(managementKeyPath(endpoint),'utf8')).trim();await requestWorkspaceTransport(endpoint,{method:'project_list_workspaces',controlKey:key},500);return child;}catch{await new Promise(r=>setTimeout(r,100));}}child.kill();throw new Error(`服务启动超时：${stderr}`);}
async function stop(child:ChildProcess){child.kill();await Promise.race([once(child,'exit'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('服务退出超时')),5000))]);}
async function waitRevision(workspaceId:string,count:number){const end=Date.now()+15000;while(Date.now()<end){const h=await requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId}).catch(()=>undefined) as any;if(h?.revisions?.length>=count)return;await new Promise(r=>setTimeout(r,100));}throw new Error(`等待修订数 ${count} 超时`);}
