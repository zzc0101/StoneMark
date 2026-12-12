import { cp, mkdir, rename, rm, stat, writeFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAppDirectory } from './prepare-app-directory.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dist=path.join(root,'node_modules/electron/dist');
const packageRoot=path.resolve(process.env.STONEMARK_PACKAGE_ROOT ?? path.join(root,'.artifacts/d01/package'));
const allowedRoot=path.join(root,'.artifacts');
const relativePackageRoot=path.relative(allowedRoot,packageRoot);
if(relativePackageRoot.startsWith('..')||path.isAbsolute(relativePackageRoot)) throw new Error('打包目录必须位于仓库 .artifacts 子目录');
const realRoot=await realpath(root);
async function verifyPathTree(targetPath){
 const relative=path.relative(root,targetPath); if(relative.startsWith('..')||path.isAbsolute(relative)) throw new Error('目标路径越出工作区');
 let cursor=root;
 for(const part of relative.split(path.sep).filter(Boolean)){cursor=path.join(cursor,part);try{const info=await lstat(cursor);if(info.isSymbolicLink())throw new Error(`拒绝经过符号链接或目录联接：${cursor}`);if(info.isDirectory()){const actual=await realpath(cursor);const inside=path.relative(realRoot,actual);if(inside.startsWith('..')||path.isAbsolute(inside))throw new Error(`目录真实路径越出工作区：${cursor}`)}}catch(error){if(error?.code!=='ENOENT')throw error;}}
}
await verifyPathTree(allowedRoot); await mkdir(allowedRoot,{recursive:true});
const realAllowedRoot=await realpath(allowedRoot);const allowedRelative=path.relative(realRoot,realAllowedRoot);if(allowedRelative.startsWith('..')||path.isAbsolute(allowedRelative))throw new Error('.artifacts 真实路径越出工作区');
await verifyPathTree(packageRoot);
const base=packageRoot;
const target=path.join(base,'StoneMark-win32-x64');
if(process.platform!=='win32') throw new Error('Windows 解包仅支持 Windows 主机');
await stat(path.join(dist,'electron.exe'));
if(path.relative(base,target).startsWith('..')) throw new Error('打包目标越出允许目录');
await mkdir(base,{recursive:true});
const realBase=await realpath(base);
const baseRelative=path.relative(realAllowedRoot,realBase);if(baseRelative.startsWith('..')||path.isAbsolute(baseRelative))throw new Error('打包目录真实路径越出 .artifacts');
try {
  const targetInfo=await lstat(target);
  if(targetInfo.isSymbolicLink()) throw new Error('拒绝递归删除符号链接形式的打包目标');
  const realTarget=await realpath(target);
  const relativeTarget=path.relative(realBase,realTarget);
  if(relativeTarget.startsWith('..')||path.isAbsolute(relativeTarget)) throw new Error('现有打包目标解析后越出 .artifacts/d01/package');
  await rm(realTarget,{recursive:true,force:true});
} catch(error) {
  if(!error || typeof error!=='object' || error.code!=='ENOENT') throw error;
}
await mkdir(target,{recursive:true});
await cp(dist,target,{recursive:true}); await rename(path.join(target,'electron.exe'),path.join(target,'StoneMark.exe'));
const appDir=path.join(target,'resources/app');
await prepareAppDirectory(root, appDir);
await writeFile(path.join(target,'StoneMark-Service.cmd'),'@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0StoneMark.exe" "%~dp0resources\\app\\dist\\workspace-service\\main.js" %*\r\n');
await writeFile(path.join(target,'StoneMark-MCP.cmd'),'@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0StoneMark.exe" "%~dp0resources\\app\\dist\\mcp-cli\\main.js"\r\n');
console.log(`Windows x64 解包完成：${path.join(target,'StoneMark.exe')}`);
