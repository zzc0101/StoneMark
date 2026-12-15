import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, lstat, cp, rename } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { requestWorkspaceTransport } from '../src/workspace-service/transport.js';
import { managementKeyPath } from '../src/workspace-service/management-key.js';

const repo=path.resolve('.');
const fallbackTmp = process.platform === 'darwin' ? '/private/tmp' : '/tmp';
const endpoint = await (async () => {
  if (process.platform === 'win32') return `\\\\.\\pipe\\stonemark-d03-${process.pid}-${randomUUID().slice(0,8)}`;
  const dirName = `sm-d03-${process.pid}-${randomUUID().slice(0,6)}`;
  const candidate = path.join(await realpath(os.tmpdir()), dirName, 's.sock');
  return Buffer.byteLength(candidate) <= 96 ? candidate : path.join(fallbackTmp, dirName, 's.sock');
})();
const env={...process.env,STONEMARK_PIPE:endpoint,STONEMARK_DATA_DIR:''};

test('D03 目录选择、HTML 初始化和动态项目索引',async()=>{
 await mkdir(path.join(repo,'.artifacts'),{recursive:true});
 const oldDataDir=process.env.STONEMARK_DATA_DIR; const sandbox=await mkdtemp(path.join(repo,'.artifacts','d03-')); env.STONEMARK_DATA_DIR=path.join(sandbox,'data'); process.env.STONEMARK_DATA_DIR=env.STONEMARK_DATA_DIR;
 const root=path.join(sandbox,'项目 空间'); await mkdir(path.join(root,'modules','main'),{recursive:true}); await writeFile(path.join(root,'modules','main','index.html'),'<h1>首页</h1>');
 let proc:ChildProcess|undefined;
 try {
  proc=await start();
  let controlKey=(await readFile(managementKeyPath(endpoint),'utf8')).trim();
  await assert.rejects(requestWorkspaceTransport(endpoint,{method:'project_inspect_directory',directory:root,controlKey:'0'.repeat(64)}),(e:any)=>e.code==='CONTROL_KEY_REQUIRED');
  const inspect=await requestWorkspaceTransport(endpoint,{method:'project_inspect_directory',directory:root,controlKey}) as any;
  assert.equal(inspect.kind,'html'); assert.equal(inspect.pages.length,1); assert.equal(await exists(path.join(root,'stonemark.project.json')),false);
  const ctx=await requestWorkspaceTransport(endpoint,{method:'project_initialize_directory',selectionToken:inspect.selectionToken,input:{name:'项目空间',entryPath:'modules/main/index.html',pages:[{path:'modules/main/index.html',moduleDirectory:'modules/main'}]},controlKey}) as any;
  assert.equal(ctx.kind,'workspace'); assert.ok(ctx.workspaceId);
  const listed=await requestWorkspaceTransport(endpoint,{method:'project_list_workspaces',controlKey}) as any[];
  assert.equal(listed.length,1); assert.equal(listed[0].directory,root); assert.equal(listed[0].state,'available');
  const index=await requestWorkspaceTransport(endpoint,{method:'project_get_index',workspaceId:ctx.workspaceId}) as any;
  assert.equal(index.pages.length,1); assert.equal(index.pages[0].path,'modules/main/index.html');
  await writeFile(path.join(root,'modules','about.html'),'<h1>关于</h1>');
  const refreshed=await requestWorkspaceTransport(endpoint,{method:'project_get_index',workspaceId:ctx.workspaceId}) as any;
  assert.equal(refreshed.candidates.some((p:any)=>p.path==='modules/about.html'),true);
  const evidence=Buffer.from('D03 relocation evidence');
  await requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId:ctx.workspaceId,evidenceId:'relocation-evidence',base64:evidence.toString('base64')});
  const active=await requestWorkspaceTransport(endpoint,{method:'project_inspect_directory',directory:root,controlKey}) as any;
  await assert.rejects(requestWorkspaceTransport(endpoint,{method:'project_relocate_workspace',workspaceId:ctx.workspaceId,selectionToken:active.selectionToken,controlKey}),(e:any)=>e.code==='RELOCATION_SOURCE_ACTIVE');
  await stop(proc); proc=undefined;
  const moved=path.join(sandbox,'原目录已移动'), target=path.join(sandbox,'迁移目标');
  await rename(root,moved); await cp(moved,target,{recursive:true});
  proc=await start();
  controlKey=(await readFile(managementKeyPath(endpoint),'utf8')).trim();
  const targetScan=await requestWorkspaceTransport(endpoint,{method:'project_inspect_directory',directory:target,controlKey}) as any;
  const relocated=await requestWorkspaceTransport(endpoint,{method:'project_relocate_workspace',workspaceId:ctx.workspaceId,selectionToken:targetScan.selectionToken,controlKey}) as any;
  assert.equal(relocated.workspaceId,ctx.workspaceId);
  const restored=await requestWorkspaceTransport(endpoint,{method:'evidence_get_object',workspaceId:ctx.workspaceId,evidenceId:'relocation-evidence'}) as any;
  assert.equal(Buffer.from(restored.base64,'base64').toString(),'D03 relocation evidence');
  await stop(proc); proc=undefined;
  proc=await start();
  controlKey=(await readFile(managementKeyPath(endpoint),'utf8')).trim();
  const afterRestart=await requestWorkspaceTransport(endpoint,{method:'project_get_context',workspaceId:ctx.workspaceId}) as any;
  assert.equal(afterRestart.workspaceId,ctx.workspaceId);
 } finally { if(proc) await stop(proc); if(oldDataDir===undefined) delete process.env.STONEMARK_DATA_DIR; else process.env.STONEMARK_DATA_DIR=oldDataDir; if(await realpath(sandbox)===sandbox) await rm(sandbox,{recursive:true,force:true}); if(process.platform!=='win32') {const d=path.dirname(endpoint);try{const parent=path.dirname(d);if(await realpath(d)===d&&(parent===await realpath(os.tmpdir())||parent===fallbackTmp))await rm(d,{recursive:true,force:true});}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}} }
});
async function start(){const child=spawn(process.execPath,['--experimental-sqlite','--import','tsx','src/workspace-service/main.ts'],{cwd:repo,env,stdio:['ignore','ignore','pipe'],windowsHide:true});let stderr='';child.stderr!.setEncoding('utf8');child.stderr!.on('data',(s:string)=>stderr+=s);const deadline=Date.now()+15000;while(Date.now()<deadline){if(child.exitCode!==null)throw new Error(`服务启动失败：${stderr}`);try{await requestWorkspaceTransport(endpoint,{method:'project_get_context'},500);return child;}catch{await new Promise(r=>setTimeout(r,100));}}child.kill();throw new Error(`服务启动超时：${stderr}`);}
async function stop(child:ChildProcess){child.kill();await Promise.race([once(child,'exit'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('服务进程未退出')),5000))]);}
async function exists(file:string){try{await lstat(file);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
