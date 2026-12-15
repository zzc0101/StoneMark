import net from 'node:net';
import { spawn } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { mkdir, lstat, chmod, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { normalizeSystemRootPath } from './management-key.js';

const MAX = 13 * 1024 * 1024;
const WINDOWS_PIPE = /^\\\\\.\\pipe\\[a-z0-9._-]{1,180}$/i;
const UNIX_SOCKET_SAFE_BYTES = 96;
const UNIX_SOCKET_MAX_BYTES = 100;
const UNIX_ENOENT_RETRY_MS = 200;
const codeError = (code: string, message: string) => Object.assign(new Error(message), { code });
function normalizeUnixEndpoint(endpoint: string): string {
  return process.platform === 'darwin' && path.isAbsolute(endpoint) ? normalizeSystemRootPath(endpoint) : endpoint;
}
export function workspaceEndpoint(): string {
  if (process.env.STONEMARK_PIPE) {
    return process.platform === 'win32' ? process.env.STONEMARK_PIPE : normalizeUnixEndpoint(process.env.STONEMARK_PIPE);
  }
  if (process.platform === 'win32') {
    const identity = execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).trim();
    const match = identity.match(/"([^"]+)"\s*$/);
    if (!match?.[1]) throw codeError('IDENTITY_UNAVAILABLE', '无法读取当前 Windows 用户身份');
    return `\\\\.\\pipe\\stonemark-workspace-${createHash('sha256').update(match[1]).digest('hex').slice(0, 24)}`;
  }
  const uid = process.getuid?.() ?? 'user';
  if (process.platform === 'darwin') {
    const candidate = path.join(realpathSync(os.tmpdir()), `sm-${uid}`, 'w.sock');
    if (Buffer.byteLength(candidate) <= UNIX_SOCKET_SAFE_BYTES) return candidate;
    return path.join('/private/tmp', `sm-${uid}`, 'w.sock');
  }
  const candidate = path.join(realpathSync(os.tmpdir()), `stonemark-${uid}`, 'workspace.sock');
  if (Buffer.byteLength(candidate) <= UNIX_SOCKET_SAFE_BYTES) return candidate;
  return path.join('/tmp', `sm-${uid}`, 'w.sock');
}
export async function startWorkspaceTransport(endpoint: string, helperPath: string, dispatch: (request: unknown) => unknown | Promise<unknown>): Promise<{ close(): Promise<void>; closed: Promise<void> }> {
  if (process.platform === 'win32') return startWindows(endpoint, helperPath, dispatch);
  if (!path.isAbsolute(endpoint)) throw codeError('INVALID_ENDPOINT', 'Unix 通信端点必须是绝对路径');
  endpoint = normalizeUnixEndpoint(endpoint);
  const dir = path.dirname(endpoint);
  if (Buffer.byteLength(endpoint) > UNIX_SOCKET_MAX_BYTES) throw codeError('ENDPOINT_TOO_LONG', 'Unix 套接字路径过长');
  const existed = await lstat(dir).then(() => true, () => false);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!existed) {
    const created = await lstat(dir);
    if (created.isDirectory() && !created.isSymbolicLink() && created.uid === (process.getuid?.() ?? created.uid)) {
      await chmod(dir, 0o700);
    }
  }
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== (process.getuid?.() ?? info.uid) || (info.mode & 0o077) !== 0 || await realpath(dir) !== dir) throw codeError('UNSAFE_DIRECTORY', '通信目录必须是当前用户拥有的私有真实目录');
  const leasePath = path.join(dir, `${path.basename(endpoint)}.lease.sqlite`);
  let lease: InstanceType<(typeof import('node:sqlite'))['DatabaseSync']> | undefined;
  try {
    const existingLease = await lstat(leasePath).catch(e => (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(e));
    if (existingLease && (!existingLease.isFile() || existingLease.isSymbolicLink() || existingLease.uid !== (process.getuid?.() ?? existingLease.uid) || (existingLease.mode & 0o077) !== 0)) throw codeError('UNSAFE_LEASE', '工作区租约文件权限或类型不安全');
    const { DatabaseSync } = await import('node:sqlite');
    lease = new DatabaseSync(leasePath);
    await chmod(leasePath, 0o600);
    lease.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE;');
  } catch (error) {
    lease?.close();
    const e = error as Error & { code?: string };
    const busy = /busy|locked/i.test(e.message) || e.code === 'SQLITE_BUSY';
    throw codeError(busy ? 'ENDPOINT_OCCUPIED' : 'LEASE_UNAVAILABLE', busy ? '工作区服务已有活动实例' : `无法取得工作区实例租约：${e.message}`);
  }
  try {
    const old = await lstat(endpoint).catch(e => (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(e));
    if (old) {
      if (!old.isSocket() || old.isSymbolicLink() || old.uid !== (process.getuid?.() ?? old.uid)) throw codeError('ENDPOINT_OCCUPIED', '通信端点不是当前用户拥有的 socket');
      const probe = await probeEndpoint(endpoint);
      if (probe !== 'refused') throw codeError('ENDPOINT_OCCUPIED', '通信端点仍可连接或状态无法安全确认');
      const again = await lstat(endpoint);
      if (!again.isSocket() || again.uid !== old.uid || again.dev !== old.dev || again.ino !== old.ino) throw codeError('ENDPOINT_CHANGED', '通信端点在检查期间发生变化');
      await unlink(endpoint);
    }
  } catch (error) { lease.exec('ROLLBACK'); lease.close(); throw error; }
  const server = createServer(socket => void serveSocket(socket, dispatch));
  const closed = new Promise<void>((resolve, reject) => { server.once('close', resolve); server.on('error', reject); });
  void closed.catch(() => {});
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(endpoint, () => resolve()); });
    await chmod(endpoint, 0o600);
  } catch (error) {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    lease.exec('ROLLBACK'); lease.close();
    throw codeError('LISTEN_FAILED', `无法监听 Unix 通信端点：${(error as Error).message}`);
  }
  let closePromise: Promise<void> | undefined;
  return { closed, close: () => closePromise ??= new Promise<void>(resolve => server.close(() => { try { lease!.exec('ROLLBACK'); } finally { lease!.close(); resolve(); } })) };
}
function probeEndpoint(endpoint: string): Promise<'connected' | 'refused' | 'other'> {
  return new Promise(resolve => {
    const socket = net.createConnection(endpoint);
    const timer = setTimeout(() => { socket.destroy(); resolve('other'); }, 500);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve('connected'); });
    socket.once('error', error => { clearTimeout(timer); resolve((error as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'refused' : 'other'); });
  });
}
async function serveSocket(socket: Socket, dispatch: (r: unknown) => unknown | Promise<unknown>) {
  let data = Buffer.alloc(0); let done = false;
  const timer = setTimeout(() => socket.destroy(codeError('TIMEOUT', '请求超时')), 10000);
  socket.on('error', () => { clearTimeout(timer); });
  socket.on('data', chunk => { if (done) return; data = Buffer.concat([data, chunk]); if (data.length > MAX) { done = true; socket.end(JSON.stringify({ok:false,error:{code:'FRAME_TOO_LARGE',message:'请求超过最大长度'}})+'\n'); return; }
    const i = data.indexOf(10); if (i < 0) return; done = true; clearTimeout(timer);
    void (async () => { try { const req = JSON.parse(data.subarray(0,i).toString('utf8')); const result = await dispatch(req); socket.end(JSON.stringify({ok:true,result})+'\n'); } catch(e) { const err=e as Error & {code?:string}; socket.end(JSON.stringify({ok:false,error:{code:err.code??'INVALID_JSON',message:err.message??'请求格式无效'}})+'\n'); } })();
  });
  socket.on('close', () => clearTimeout(timer));
}
function startWindows(endpoint: string, helperPath: string, dispatch: (r: unknown) => unknown | Promise<unknown>) {
  if (!WINDOWS_PIPE.test(endpoint)) return Promise.reject(codeError('INVALID_ENDPOINT','命名管道必须是限定长度的本机端点名'));
  const child = spawn(helperPath,[endpoint,String(process.pid)],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  let buf='', stderr=''; let intentional=false; let ready=false;
  let rejectClosed!: (error:Error)=>void;
  const closed = new Promise<void>((resolve,reject)=>{rejectClosed=reject;child.once('exit',code=>{if(intentional||code===0)resolve();else reject(codeError('HELPER_EXIT',`管道 helper 提前退出(${code})：${stderr.trim()||'未知错误'}`));});child.once('error',e=>reject(codeError('HELPER_START_FAILED',`无法启动管道 helper：${e.message}`)));});
  void closed.catch(()=>{});
  child.stderr.setEncoding('utf8'); child.stderr.on('data',(chunk:string)=>{stderr+=chunk;process.stderr.write(chunk);if(!ready&&stderr.includes('管道 ACL 已生效；等待本机连接')){ready=true;settleReady();}});
  let resolveReady!:()=>void, rejectReady!:(e:Error)=>void;
  const readyPromise=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  let readyTimer:NodeJS.Timeout;
  function settleReady(){clearTimeout(readyTimer);resolveReady();}
  child.stdout.setEncoding('utf8'); child.stdout.on('data',(chunk:string)=>{buf+=chunk;let at:number;while((at=buf.indexOf('\n'))>=0){const line=buf.slice(0,at);buf=buf.slice(at+1);void(async()=>{try{const result=await dispatch(JSON.parse(line));child.stdin.write(JSON.stringify({ok:true,result})+'\n');}catch(e){const x=e as Error & {code?:string};child.stdin.write(JSON.stringify({ok:false,error:{code:x.code??'INTERNAL_ERROR',message:x.message}})+'\n');}})();}});
  child.once('exit',code=>{if(!ready)rejectReady(codeError('ENDPOINT_OCCUPIED',`管道 helper 未就绪，退出(${code})：${stderr.trim()||'端点可能已被占用'}`));});
  const result=new Promise<{close():Promise<void>;closed:Promise<void>}>((resolve,reject)=>{readyTimer=setTimeout(()=>{child.kill();rejectReady(codeError('START_TIMEOUT','等待命名管道 ACL 就绪超时'));},5000);readyPromise.then(()=>resolve({closed,close:async()=>{intentional=true;child.kill();await closed;}}),async e=>{child.kill();await closed.catch(()=>{});reject(e);});child.once('error',e=>rejectReady(codeError('HELPER_START_FAILED',`无法启动管道 helper：${e.message}`)));});
  return result;
}
export async function requestWorkspaceTransport(endpoint: string, request: unknown, timeoutMs=3000): Promise<unknown> {
  if (process.platform === 'win32' && !WINDOWS_PIPE.test(endpoint)) throw codeError('INVALID_ENDPOINT', '命名管道必须是限定长度的本机端点名');
  if (process.platform !== 'win32') {
    if (!path.isAbsolute(endpoint)) throw codeError('INVALID_ENDPOINT', 'Unix 通信端点必须是长度有效的绝对路径');
    endpoint = normalizeUnixEndpoint(endpoint);
    if (Buffer.byteLength(endpoint) > UNIX_SOCKET_MAX_BYTES) throw codeError('INVALID_ENDPOINT', 'Unix 通信端点必须是长度有效的绝对路径');
  }
  const now = Date.now();
  const deadline = now + timeoutMs;
  const enoentRetryDeadline = process.platform === 'win32'
    ? deadline - 50
    : Math.min(deadline - 50, now + UNIX_ENOENT_RETRY_MS);
  const attempt = (): Promise<unknown> => {
    const remaining = Math.max(1, deadline - Date.now());
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(endpoint);
      let raw = '';
      let settled = false;
      const finish = (e?: Error, v?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        e ? reject(e) : resolve(v);
      };
      const timer = setTimeout(() => finish(codeError('TIMEOUT', '连接工作区服务超时')), remaining);
      socket.setEncoding('utf8');
      socket.once('connect', () => {
        const line = JSON.stringify(request) + '\n';
        if (Buffer.byteLength(line) > MAX) finish(codeError('FRAME_TOO_LARGE', '请求超过最大长度'));
        else socket.write(line);
      });
      socket.on('data', (chunk: string) => {
        raw += chunk;
        if (Buffer.byteLength(raw) > MAX) return finish(codeError('FRAME_TOO_LARGE', '响应超过最大长度'));
        const i = raw.indexOf('\n');
        if (i < 0) return;
        try {
          const r = JSON.parse(raw.slice(0, i));
          if (r.ok === true) finish(undefined, r.result);
          else if (r.ok === false) finish(codeError(r.error?.code ?? 'REMOTE_ERROR', r.error?.message ?? '服务请求失败'));
          else finish(codeError('INVALID_RESPONSE', '服务响应格式无效'));
        } catch {
          finish(codeError('INVALID_RESPONSE', '服务响应格式无效'));
        }
      });
      socket.once('error', e => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT' && Date.now() < enoentRetryDeadline) {
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          setTimeout(() => attempt().then(resolve, reject), 20);
          return;
        }
        const error = codeError('CONNECT_FAILED', `连接工作区服务失败：${e.message}`) as Error & { connectionCode?: string };
        error.connectionCode = (e as NodeJS.ErrnoException).code;
        finish(error);
      });
      socket.once('end', () => {
        if (!settled) finish(codeError('INVALID_RESPONSE', '服务响应缺少换行'));
      });
    });
  };
  return attempt();
}
