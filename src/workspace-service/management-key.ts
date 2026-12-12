import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, open, readFile, realpath, rename, unlink } from 'node:fs/promises';

export function workspaceDataRoot():string {
  return path.resolve(process.env.STONEMARK_DATA_DIR||(process.platform==='win32'?path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'StoneMark'):path.join(os.homedir(),'Library','Application Support','StoneMark')));
}
export function managementKeyPath(endpoint:string):string {
  const digest=createHash('sha256').update(endpoint).digest('hex').slice(0,32);
  return path.join(workspaceDataRoot(),`control-${digest}.key`);
}
function currentUid():bigint { return BigInt(process.getuid?.()??0); }
export async function validateManagementDirectory():Promise<void> {
  const root=workspaceDataRoot(), info=await lstat(root,{bigint:true});
  if(!info.isDirectory()||info.isSymbolicLink()||await realpath(root)!==root) throw new Error('应用数据目录必须是真实目录');
  if(process.platform!=='win32'&&(info.uid!==currentUid()||(info.mode&0o077n)!==0n)) throw new Error('应用数据目录必须由当前用户拥有且权限为 0700');
}
export async function readManagementKey(endpoint:string):Promise<string> {
  const root=workspaceDataRoot(); await validateManagementDirectory();
  const file=managementKeyPath(endpoint), info=await lstat(file,{bigint:true});
  if(!info.isFile()||info.isSymbolicLink()||await realpath(file)!==file) throw new Error('本地控制凭据文件必须是普通文件');
  if(process.platform!=='win32'&&(info.uid!==currentUid()||(info.mode&0o077n)!==0n)) throw new Error('本地控制凭据文件必须由当前用户拥有且权限为 0600');
  const key=(await readFile(file,'utf8')).trim();
  if(!/^[a-f0-9]{64}$/.test(key)) throw new Error('本地控制凭据文件格式无效');
  return key;
}
export async function writeManagementKey(endpoint:string):Promise<string> {
  await validateManagementDirectory();
  const file=managementKeyPath(endpoint), temp=`${file}.${randomBytes(12).toString('hex')}.tmp`, key=randomBytes(32).toString('hex');
  const handle=await open(temp,'wx',0o600);
  try { await handle.writeFile(key,'utf8'); await handle.sync(); await handle.close(); await rename(temp,file); if(process.platform!=='win32') await chmod(file,0o600); }
  catch(error) { await handle.close().catch(()=>undefined); await unlink(temp).catch(()=>undefined); throw error; }
  return key;
}
