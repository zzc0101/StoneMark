import { StringDecoder } from 'node:string_decoder';
import { applicationVersion } from '../shared/app-version.js';
import { contract } from '../contracts/index.js';
import { constants as fsConstants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { AIHostConfigurationPayload } from '../contracts/ai-hosts.js';
import type { HostExit, HostApproval, OwnedHostSession } from './ai-host-runtime.js';
import type { HandoffServer } from './handoff-runtime.js';

export type JsonRecord = Record<string, unknown>;

export type HostCommandDiscovery = { command: string | null; args: string[]; available: boolean; message: string; environment?: Record<string, string> };

function hostExecutableNames(host: AIHostConfigurationPayload['host'], platform: NodeJS.Platform = process.platform): string[] {
  if (host === 'codex') return platform === 'win32' ? ['codex.exe', 'Codex.exe', 'codex.cmd'] : ['codex'];
  if (host === 'claude-code') return platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  if (host === 'antigravity') return platform === 'win32' ? ['agy.exe', 'antigravity.exe', 'agy.cmd', 'antigravity.cmd'] : ['agy', 'antigravity'];
  return platform === 'win32' ? ['dsh.exe', 'deepseek-harness.exe', 'dsh.cmd'] : ['dsh', 'deepseek-harness'];
}

export function macOSStandardBinDirectories(homeDir = process.env.HOME || os.homedir()): string[] {
  const dirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
  ];
  if (homeDir) {
    dirs.push(
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.npm-global', 'bin'),
      path.join(homeDir, '.volta', 'bin'),
      path.join(homeDir, '.nvm', 'current', 'bin'),
      path.join(homeDir, '.fnm', 'current', 'bin'),
      path.join(homeDir, '.asdf', 'shims'),
      path.join(homeDir, '.mise', 'shims'),
      path.join(homeDir, '.bun', 'bin'),
      path.join(homeDir, 'Library', 'pnpm'),
    );
  }
  dirs.push('/usr/bin', '/bin', '/usr/sbin', '/sbin');
  return dirs;
}

export function buildMacOSSafePath(
  currentPath = process.env.PATH ?? '',
  homeDir = process.env.HOME || os.homedir(),
  extraDirs: string[] = [],
): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  const add = (entry: string | undefined) => {
    const trimmed = entry?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    merged.push(trimmed);
  };
  for (const dir of extraDirs) add(dir);
  for (const dir of currentPath.split(':')) add(dir);
  for (const dir of macOSStandardBinDirectories(homeDir)) add(dir);
  return merged.join(':');
}

export async function isExecutableHostCandidate(
  candidate: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    const info = await stat(candidate);
    if (!info.isFile()) return false;
    if (platform === 'win32') {
      await access(candidate, fsConstants.F_OK);
      return true;
    }
    if (/\.(?:cmd|bat)$/i.test(candidate)) {
      await access(candidate, fsConstants.R_OK);
      return true;
    }
    await access(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const npmHostPackages: Record<AIHostConfigurationPayload['host'], { name: string; bin: string }[]> = {
  codex: [{ name: '@openai/codex', bin: 'codex' }],
  'claude-code': [{ name: '@anthropic-ai/claude-code', bin: 'claude' }],
  dsh: [{ name: '@deepseek-ai/dsh', bin: 'dsh' }],
  antigravity: [{ name: '@google/antigravity', bin: 'agy' }, { name: 'antigravity', bin: 'agy' }],
};

export async function resolveKnownNpmShim(
  host: AIHostConfigurationPayload['host'],
  shimPath: string,
  prefixArgs: string[],
): Promise<{ command: string; args: string[] } | null> {
  if (!/\.(?:cmd|bat)$/i.test(shimPath)) return null;
  const shimDirectory = path.dirname(shimPath);
  const packageDirectories = npmHostPackages[host].flatMap((pkg) => [
    path.join(shimDirectory, 'node_modules', pkg.name),
    path.join(shimDirectory, '..', 'node_modules', pkg.name),
    ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm', 'node_modules', pkg.name)] : []),
  ]);
  for (let index = 0; index < packageDirectories.length; index += 1) {
    const packageDirectory = path.resolve(packageDirectories[index]!);
    const expectedPackage = npmHostPackages[host][index % npmHostPackages[host].length]!;
    try {
      const packageJsonPath = path.join(packageDirectory, 'package.json');
      const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as { name?: unknown; bin?: unknown };
      if (packageJson.name !== expectedPackage.name) continue;
      const bin = typeof packageJson.bin === 'string'
        ? packageJson.bin
        : typeof packageJson.bin === 'object' && packageJson.bin !== null
          ? (packageJson.bin as Record<string, unknown>)[expectedPackage.bin]
          : null;
      if (typeof bin !== 'string' || !bin || path.isAbsolute(bin)) continue;
      const canonicalPackage = await realpath(packageDirectory);
      const entry = await realpath(path.resolve(canonicalPackage, bin));
      const relative = path.relative(canonicalPackage, entry);
      if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) continue;
      if (!(await stat(entry)).isFile()) continue;
      return { command: process.execPath, args: [entry, ...prefixArgs] };
    } catch { /* 只接受经包名和 bin 字段核实的官方 npm 包入口 */ }
  }
  return null;
}

export function hostCandidatePaths(
  host: AIHostConfigurationPayload['host'],
  options?: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homeDir?: string },
): string[] {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? env.HOME ?? (platform === 'darwin' ? os.homedir() : '');
  const names = hostExecutableNames(host, platform);
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const delimiter = platform === 'win32' ? ';' : ':';
  const roots: string[] = [];
  if (env.LOCALAPPDATA) {
    if (host === 'codex') roots.push(pathImpl.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps'));
    if (host === 'claude-code') roots.push(pathImpl.join(env.LOCALAPPDATA, 'Programs', 'Claude'));
    if (host === 'antigravity') {
      roots.push(pathImpl.join(env.LOCALAPPDATA, 'Programs', 'antigravity', 'resources', 'bin'));
      roots.push(pathImpl.join(env.LOCALAPPDATA, 'Programs', 'antigravity', 'bin'));
    }
  }
  if (env.USERPROFILE) {
    if (host === 'claude-code') roots.push(pathImpl.join(env.USERPROFILE, '.local', 'bin'));
    if (host === 'antigravity') {
      roots.push(pathImpl.join(env.USERPROFILE, '.gemini', 'antigravity', 'bin'));
      roots.push(pathImpl.join(env.USERPROFILE, '.local', 'bin'));
    }
  }
  if (platform === 'darwin') {
    if (host === 'codex') {
      roots.push('/Applications/Codex.app/Contents/Resources', '/Applications/Codex.app/Contents/MacOS');
      if (homeDir) {
        roots.push(
          pathImpl.join(homeDir, 'Applications', 'Codex.app', 'Contents', 'Resources'),
          pathImpl.join(homeDir, 'Applications', 'Codex.app', 'Contents', 'MacOS'),
        );
      }
    }
    if (host === 'claude-code') {
      if (homeDir) {
        roots.push(
          pathImpl.join(homeDir, '.local', 'bin'),
          pathImpl.join(homeDir, '.claude', 'local'),
          pathImpl.join(homeDir, 'Applications', 'Claude.app', 'Contents', 'Resources'),
        );
      }
      roots.push('/Applications/Claude.app/Contents/Resources');
    }
    if (host === 'dsh') {
      if (homeDir) {
        roots.push(
          pathImpl.join(homeDir, '.local', 'bin'),
          pathImpl.join(homeDir, '.dsh', 'bin'),
          pathImpl.join(homeDir, 'Applications', 'DSH.app', 'Contents', 'Resources'),
        );
      }
      roots.push('/Applications/DSH.app/Contents/Resources');
    }
    if (host === 'antigravity') {
      roots.push(
        '/Applications/Antigravity.app/Contents/Resources/bin',
        '/Applications/Antigravity.app/Contents/Resources/app/bin',
      );
      if (homeDir) {
        roots.push(
          pathImpl.join(homeDir, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'bin'),
          pathImpl.join(homeDir, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin'),
          pathImpl.join(homeDir, '.gemini', 'antigravity', 'bin'),
          pathImpl.join(homeDir, '.antigravity', 'antigravity', 'bin'),
          pathImpl.join(homeDir, '.local', 'bin'),
        );
      }
    }
  }
  const effectivePath = platform === 'darwin'
    ? buildMacOSSafePath(env.PATH ?? '', homeDir)
    : (env.PATH ?? '');
  const pathDirectories = effectivePath.split(delimiter).map((dir) => dir.trim()).filter(Boolean);
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const directory of [...roots, ...pathDirectories]) {
    for (const name of names) {
      const fullPath = pathImpl.join(directory, name);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      candidates.push(fullPath);
    }
  }
  return candidates;
}

export async function discoverHostCommand(configuration: AIHostConfigurationPayload): Promise<HostCommandDiscovery> {
  const forbidden = /(?:dangerously-skip-permissions|dangerously-bypass-approvals|bypasspermissions|full-access|danger-full-access|ask-for-approval(?:=|\s+)never|approval[_-]?policy\s*=\s*["']?never|--yolo)/i;
  if (configuration.args.join(' ').split(/\s+/).some(argument => forbidden.test(argument)) || forbidden.test(configuration.args.join(' '))) {
    return { command: null, args: [], available: false, message: '为保持宿主权限确认有效，不能使用跳过审批或完全访问参数' };
  }
  const names = hostExecutableNames(configuration.host);
  const configured = configuration.command;
  const searchPath = process.platform === 'darwin'
    ? buildMacOSSafePath(process.env.PATH ?? '')
    : (process.env.PATH ?? '');
  const configuredPathCandidates = configured && !path.isAbsolute(configured)
    ? searchPath.split(path.delimiter).map((directory) => directory.trim()).filter(Boolean).flatMap((directory) => {
      const base = path.join(directory, configured);
      return process.platform === 'win32' && !path.extname(base) ? [base, `${base}.exe`, `${base}.cmd`] : [base];
    })
    : [];
  const candidates = configured ? [configured, ...configuredPathCandidates] : hostCandidatePaths(configuration.host);
  for (const candidate of candidates) {
    try {
      if (!(await isExecutableHostCandidate(candidate))) continue;
      let command = candidate;
      let args = [...configuration.args];
      let environment: Record<string, string> | undefined;
      if (/\.(?:cmd|bat)$/i.test(candidate)) {
        const resolved = await resolveKnownNpmShim(configuration.host, candidate, args);
        if (!resolved) continue;
        command = resolved.command;
        args = resolved.args;
        environment = { ELECTRON_RUN_AS_NODE: '1' };
      }
      if (process.platform === 'darwin') {
        const extraDirs = path.isAbsolute(command) ? [path.dirname(command)] : [];
        environment = { ...(environment ?? {}), PATH: buildMacOSSafePath(process.env.PATH ?? '', process.env.HOME || os.homedir(), extraDirs) };
      }
      if (configuration.host === 'codex') args.push('app-server');
      else if (configuration.host === 'claude-code') {
        args.push('-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'manual', '--permission-prompts', 'host');
        if (configuration.model) args.push(`--model=${configuration.model}`);
      } else if (configuration.host === 'antigravity') {
        if (!args.some(argument => argument === '--output-format' || argument.startsWith('--output-format='))) {
          args.push('--output-format', 'stream-json');
        }
        if (configuration.model && !args.some(argument => argument === '--model' || argument.startsWith('--model='))) {
          args.push('--model', configuration.model);
        }
      } else if (!args.some(argument => argument === '--profile' || argument.startsWith('--profile='))) args.push('--profile', 'sdk');
      const message = configuration.host === 'claude-code' && configuration.provider
        ? '已找到 Claude Code。Provider 由 Claude 官方本机配置决定；石标会应用填写的 Model。'
        : configuration.host === 'antigravity' && configuration.provider
          ? '已找到 Antigravity。Provider 由 Antigravity 本机账户配置决定；石标会应用填写的 Model。'
          : '已找到宿主命令';
      return { command, args, available: true, message, ...(environment ? { environment } : {}) };
    } catch { /* 尝试下一个本机候选路径 */ }
  }
  const command = configuration.command ?? names[0]!;
  return { command: null, args: [...configuration.args], available: false, message: `未找到 ${command}。可在宿主设置中指定可执行文件路径和参数。` };
}

export class JsonLineDecoder {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';

  constructor(private readonly maxLineBytes = 32 * 1024 * 1024) {}

  push(chunk: Buffer | string): JsonRecord[] {
    this.pending += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const messages: JsonRecord[] = [];
    for (;;) {
      const newline = this.pending.indexOf('\n');
      if (newline < 0) break;
      const line = this.pending.slice(0, newline).trim();
      this.pending = this.pending.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf8') > this.maxLineBytes) throw new Error(`宿主响应行超过 ${this.limitLabel()} 限制`);
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('宿主响应不是 JSON 对象');
      messages.push(parsed as JsonRecord);
    }
    if (Buffer.byteLength(this.pending, 'utf8') > this.maxLineBytes) throw new Error(`宿主响应行超过 ${this.limitLabel()} 限制`);
    return messages;
  }

  finish(): void {
    this.pending += this.decoder.end();
    if (this.pending.trim()) throw new Error('宿主输出在 JSON 行中途结束');
    this.pending = '';
  }

  private limitLabel(): string {
    return this.maxLineBytes >= 1024 * 1024 ? `${Math.floor(this.maxLineBytes / (1024 * 1024))} MiB` : `${this.maxLineBytes} 字节`;
  }
}

export function jsonLine(value: JsonRecord, maxLineBytes = 32 * 1024 * 1024): string {
  const line = `${JSON.stringify(value)}\n`;
  if (Buffer.byteLength(line, 'utf8') > maxLineBytes) throw new Error(`发送给宿主的请求超过 ${maxLineBytes >= 1024 * 1024 ? `${Math.floor(maxLineBytes / (1024 * 1024))} MiB` : `${maxLineBytes} 字节`} 限制`);
  return line;
}

export function isJsonRpcRequest(value: JsonRecord): value is JsonRecord & { id: string | number; method: string; params?: unknown } {
  return (typeof value.id === 'string' || typeof value.id === 'number') && typeof value.method === 'string';
}

export function isJsonRpcResponse(value: JsonRecord): value is JsonRecord & { id: string | number; result?: unknown; error?: unknown } {
  return (typeof value.id === 'string' || typeof value.id === 'number') && !('method' in value) && ('result' in value || 'error' in value);
}

export type SpawnedHost = {
  session: OwnedHostSession;
  request: (method: string, params?: unknown, timeoutMs?: number) => Promise<JsonRecord>;
  notify: (method: string, params?: unknown) => void;
  respond: (id: string | number, result: unknown) => void;
  respondError: (id: string | number, code: number, message: string) => void;
  writeRaw: (value: JsonRecord) => void;
  onMessage: (listener: (message: JsonRecord) => void) => () => void;
  diagnostics: () => { pid: number; exitCode: number | null; signalCode: NodeJS.Signals | null; exited: boolean; stdoutEnded: boolean; stderrEnded: boolean; closed: boolean; taskkillExitCode: number | null };
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function terminatePosixProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid) {
    try {
      process.kill(-pid, signal);
      return;
    } catch { /* 进程组不存在或不支持时回退单进程终止 */ }
  }
  if (child.exitCode === null && child.signalCode === null) {
    try { child.kill(signal); } catch { /* 进程已退出时忽略 */ }
  }
}

function waitForExitOrTimeout(exitPromise: Promise<HostExit>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
    void exitPromise.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

export function spawnJsonHost(input: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onProtocolError?: (message: string) => void;
}): SpawnedHost {
  const usePosixProcessGroup = process.platform !== 'win32';
  const spawnEnv: NodeJS.ProcessEnv = process.platform === 'darwin'
    ? {
      ...input.env,
      PATH: buildMacOSSafePath(
        input.env.PATH ?? '',
        input.env.HOME || os.homedir(),
        path.isAbsolute(input.command) ? [path.dirname(input.command)] : [],
      ),
    }
    : input.env;
  const child = spawn(input.command, input.args, {
    cwd: input.cwd,
    env: spawnEnv,
    shell: false,
    windowsHide: true,
    detached: usePosixProcessGroup,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const decoder = new JsonLineDecoder();
  const listeners = new Set<(message: JsonRecord) => void>();
  const protocolFault = deferred<string>();
  let isStopping = false;
  let spawnFailure: Error | null = null;
  let stderrTail = '';
  let exited = false;
  let stdoutEnded = false;
  let stderrEnded = false;
  let closed = false;
  let taskkillExitCode: number | null = null;
  const pending = new Map<string | number, { resolve: (value: JsonRecord) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  const exitPromise = new Promise<HostExit>((resolve) => {
    child.once('close', (code) => {
      closed = true;
      resolve({ status: code === 0 ? 'succeeded' : 'failed', message: code === 0 ? '宿主已正常退出' : formatProcessExit(code, stderrTail), exitCode: code });
    });
  });
  const failPending = (message: string) => {
    for (const [id, item] of pending) { clearTimeout(item.timer); item.reject(new Error(message)); pending.delete(id); }
  };
  child.stdout.on('data', (chunk: Buffer) => {
    try {
      for (const message of decoder.push(chunk)) {
        if (isJsonRpcResponse(message)) {
          const request = pending.get(message.id);
          if (request) {
            clearTimeout(request.timer);
            pending.delete(message.id);
            if ('error' in message) request.reject(new Error(formatProtocolError(message.error)));
            else request.resolve(message);
          }
        }
        for (const listener of listeners) listener(message);
      }
    } catch (error) {
      const message = error instanceof SyntaxError
        ? '宿主未返回合法 JSON 行，请检查启动入口和 SDK 模式'
        : error instanceof Error ? error.message : '宿主协议输出无效';
      input.onProtocolError?.(message);
      protocolFault.resolve(`宿主协议连接异常：${message}`);
      failPending('宿主协议连接中断');
    }
  });
  child.stdout.once('end', () => {
    stdoutEnded = true;
    try { decoder.finish(); }
    catch (error) { protocolFault.resolve(error instanceof Error ? `宿主协议连接异常：${error.message}` : '宿主协议输出未完整结束'); }
  });
  child.once('error', (error) => { spawnFailure = error; input.onProtocolError?.('宿主进程启动或连接失败'); if (!isStopping) protocolFault.resolve('宿主进程连接中断，无法确认其是否已退出'); failPending('宿主进程启动失败'); });
  child.stdin.on('error', () => { if (!isStopping) protocolFault.resolve('宿主输入通道中断，无法确认其是否已退出'); failPending('宿主输入通道中断'); });
  child.once('exit', (code) => {
    exited = true;
    const message = code === null ? '宿主主进程已退出，等待其标准流与子进程关闭确认' : formatProcessExit(code, stderrTail);
    if (!isStopping) protocolFault.resolve(message);
    failPending(message);
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4096); });
  child.stderr.once('end', () => { stderrEnded = true; });
  if (!child.pid) {
    throw new Error(spawnFailure ? '宿主进程无法启动，请检查可执行文件配置' : '宿主进程未能创建');
  }
  const write = (value: JsonRecord) => {
    if (child.stdin.destroyed || child.killed) throw new Error('宿主输入通道已关闭');
    child.stdin.write(jsonLine(value));
  };
  let nextId = 0;
  const request = (method: string, params?: unknown, timeoutMs = 15_000) => {
    const id = ++nextId;
    return new Promise<JsonRecord>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`宿主请求超时：${method}`)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  };
  const notify = (method: string, params?: unknown) => write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  const respond = (id: string | number, result: unknown) => write({ jsonrpc: '2.0', id, result });
  const respondError = (id: string | number, code: number, message: string) => write({ jsonrpc: '2.0', id, error: { code, message } });
  const writeRaw = (value: JsonRecord) => {
    if (child.stdin.destroyed || child.killed) throw new Error('宿主输入通道已关闭');
    child.stdin.write(jsonLine(value));
  };
  let stopping: Promise<void> | null = null;
  const stop = () => {
    if (stopping) return stopping;
    stopping = (async () => {
      if (closed) return;
      if (process.platform === 'win32' && (child.exitCode !== null || child.signalCode !== null)) return;
      isStopping = true;
      if (process.platform === 'win32') {
        const ended = await waitForExitOrTimeout(exitPromise, 1800);
        if (!ended && child.pid && child.exitCode === null && child.signalCode === null) {
          taskkillExitCode = await killOwnedWindowsTree(child.pid);
          if (taskkillExitCode !== 0 && child.exitCode === null && child.signalCode === null) {
            protocolFault.resolve('无法确认Windows宿主进程树已停止；当前运行仍由石标管理');
          }
        }
      } else {
        const drained = await waitForExitOrTimeout(exitPromise, 80);
        if (!drained && !child.stdin.destroyed) child.stdin.end();
        const ended = drained || await waitForExitOrTimeout(exitPromise, 2500);
        if (!ended && child.pid) terminatePosixProcessTree(child, 'SIGTERM');
        const stopped = ended || await waitForExitOrTimeout(exitPromise, 2500);
        if (!stopped && child.pid) terminatePosixProcessTree(child, 'SIGKILL');
      }
    })();
    return stopping;
  };
  const session: OwnedHostSession = {
    pid: child.pid,
    waitForExit: () => exitPromise,
    stop,
    closeInput: () => { if (!child.stdin.destroyed) child.stdin.end(); },
    fault: protocolFault.promise,
    respondApproval: async (_approvalId, _decision) => { throw new Error('该宿主适配器未设置权限响应器'); },
  };
  return {
    session,
    request,
    notify,
    respond,
    respondError,
    writeRaw,
    onMessage: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    diagnostics: () => ({ pid: child.pid!, exitCode: child.exitCode, signalCode: child.signalCode, exited, stdoutEnded, stderrEnded, closed, taskkillExitCode }),
  };
}

async function killOwnedWindowsTree(pid: number): Promise<number | null> {
  return await new Promise<number | null>((resolve) => {
    const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => {
      killer.kill();
      resolve(null);
    }, 4000);
    timer.unref?.();
    killer.once('error', () => { clearTimeout(timer); resolve(null); });
    killer.once('close', (code) => { clearTimeout(timer); resolve(code); });
  });
}

export function createApproval(title: string, detail: string, canAllow = true): HostApproval {
  return { approvalId: randomUUID(), title: title.slice(0, 200), detail: detail.slice(0, 2000), canAllow };
}

function formatProtocolError(value: unknown): string {
  const error = asRecord(value);
  const code = typeof error.code === 'number' || typeof error.code === 'string' ? String(error.code).slice(0, 40) : '';
  const message = typeof error.message === 'string' ? safeApprovalText(error.message) : '';
  const label = code ? `宿主协议请求失败（${code}）` : '宿主协议请求失败';
  return message ? `${label}：${message}`.slice(0, 900) : label;
}

function formatProcessExit(code: number | null, stderrTail: string): string {
  const lines = stderrTail
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && /error|failed|failure|auth|login|credential|permission|unsupported|config|version|profile/i.test(line))
    .slice(-3);
  const diagnostic = safeApprovalText(lines.join('；'));
  const suffix = diagnostic ? `；原因摘要：${diagnostic}` : '';
  return `宿主进程退出，代码 ${code ?? '未知'}${suffix}`.slice(0, 1000);
}

function safeApprovalText(value: string, maxLength = 700): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [已隐藏]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|credential)\s*[=:]\s*)[^\s,;]+/gi, '$1[已隐藏]')
    .slice(0, maxLength);
}

function safeApprovalInput(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[已省略过深参数]';
  if (Array.isArray(value)) return value.slice(0, 20).map(item => safeApprovalInput(item, depth + 1));
  if (!value || typeof value !== 'object') return typeof value === 'string' ? safeApprovalText(value) : value;
  const result: JsonRecord = {};
  for (const [key, entry] of Object.entries(value as JsonRecord).slice(0, 30)) {
    if (/(?:password|passwd|secret|token|credential|authorization|api[_-]?key|private[_-]?key)/i.test(key)) result[key] = '[已隐藏]';
    else if (typeof entry === 'string' && /^(?:content|prompt|text|body|message)$/i.test(key)) result[key] = `[文本内容 ${entry.length} 字符已隐藏]`;
    else result[key] = safeApprovalInput(entry, depth + 1);
  }
  return result;
}

function approvalDetail(value: unknown): { text: string; complete: boolean } {
  const safe = safeApprovalInput(value);
  const serialized = JSON.stringify(safe);
  const meaningful = Object.entries(asRecord(value)).some(([key, entry]) =>
    !/(?:password|passwd|secret|token|credential|authorization|api[_-]?key|private[_-]?key)/i.test(key)
      && !/^(?:content|prompt|text|body|message)$/i.test(key)
      && entry !== null
      && !(typeof entry === 'string' && !entry.trim()));
  return { text: (serialized ?? '').slice(0, 1600), complete: meaningful && serialized !== undefined && serialized.length <= 1600 };
}

export type AIHostLaunchInput = {
  host: AIHostConfigurationPayload['host'];
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  instruction: string;
  mcpConfigPath: string;
  mcpServer: HandoffServer;
  previousSessionId: string | null;
  provider?: string | null;
  model?: string | null;
  onApproval: (approval: HostApproval) => void;
};

function textFrom(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 2000) : '';
}

function asRecord(value: unknown): JsonRecord { return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {}; }

function launchClaude(input: AIHostLaunchInput): OwnedHostSession {
  const base = spawnJsonHost({ command: input.command, args: [...input.args, '--mcp-config', input.mcpConfigPath, ...(input.previousSessionId ? [`--resume=${input.previousSessionId}`] : [])], cwd: input.cwd, env: input.env });
  const ready = deferred<void>();
  const result = deferred<HostExit>();
  const approvals = new Map<string, { requestId: string; originalInput: unknown }>();
  const controlResponses = new Map<string, ReturnType<typeof deferred<JsonRecord>>>();
  const inflightTasks = new Set<string>();
  const deferringTaskTypes = new Set(['local_agent', 'local_workflow']);
  const terminalTaskStatuses = new Set(['completed', 'failed', 'stopped', 'cancelled', 'canceled', 'interrupted']);
  const initializeRequestId = `req_${randomUUID()}`;
  let finalResult: HostExit | null = null;
  let initialized = false;
  let sessionId: string | null = input.previousSessionId;
  let sessionState: string | null = null;
  let runEndTimer: NodeJS.Timeout | null = null;
  let finishing = false;
  let remove: () => void = () => undefined;
  const finishInput = () => {
    if (finishing || !finalResult || approvals.size || inflightTasks.size > 0 || sessionState === 'running' || sessionState === 'requires_action') return;
    finishing = true;
    if (runEndTimer) clearTimeout(runEndTimer);
    base.session.closeInput?.();
    result.resolve(finalResult);
  };
  const queuePrompt = () => {
    if (!initialized || promptSent) return;
    promptSent = true;
    try {
      base.writeRaw({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: input.instruction }] } });
      if (sessionId) ready.resolve();
    } catch (error) {
      ready.reject(error instanceof Error ? error : new Error('发送 Claude 任务失败'));
      void base.session.stop();
    }
  };
  let promptSent = false;
  const sendControlRequest = async (subtype: string, timeoutMs = 2500): Promise<void> => {
    const requestId = `req_${randomUUID()}`;
    const response = deferred<JsonRecord>();
    controlResponses.set(requestId, response);
    base.writeRaw({ type: 'control_request', request_id: requestId, request: { subtype } });
    const timer = setTimeout(() => response.reject(new Error('Claude 控制请求超时')), timeoutMs);
    try { await response.promise; }
    finally { clearTimeout(timer); controlResponses.delete(requestId); }
  };
  const session: OwnedHostSession = {
    pid: base.session.pid,
    get sessionId() { return sessionId; },
    ready: ready.promise,
    fault: base.session.fault,
    waitForExit: async () => {
      const completed = await Promise.race([result.promise, base.session.waitForExit().then((exit) => ({ ...exit, status: exit.exitCode === 0 ? 'succeeded' as const : 'failed' as const }))]);
      const processExit = await base.session.waitForExit();
      return completed.status === 'succeeded' && processExit.exitCode !== 0 ? processExit : completed;
    },
    stop: async () => { await sendControlRequest('interrupt').catch(() => undefined); await base.session.stop(); },
    respondApproval: async (approvalId, decision) => {
      const request = approvals.get(approvalId);
      if (!request) throw new Error('Claude 权限请求已过期');
      const response = decision === 'allow'
        ? { behavior: 'allow', updatedInput: request.originalInput }
        : { behavior: 'deny', message: decision === 'cancel' ? '用户取消了本次权限请求' : '用户拒绝了本次权限请求' };
      base.writeRaw({ type: 'control_response', response: { subtype: 'success', request_id: request.requestId, response } });
      approvals.delete(approvalId);
      finishInput();
    },
  };
  void base.session.waitForExit().then(exit => {
    remove();
    for (const pending of controlResponses.values()) pending.reject(new Error('Claude 进程已退出'));
    if (!promptSent) ready.reject(new Error(`Claude 在初始化完成前退出（${exit.exitCode ?? '未知'}）`));
  });
  remove = base.onMessage((message) => {
    if (message.type === 'control_response') {
      const response = asRecord(message.response);
      if (typeof response.request_id === 'string') {
        if (response.request_id === initializeRequestId) {
          if (response.subtype === 'error') {
            const reason = typeof response.error === 'string' ? safeApprovalText(response.error) : '';
            ready.reject(new Error(reason
              ? `Claude 拒绝了初始化控制协议：${reason}`
              : 'Claude 拒绝了初始化控制协议，请检查 CLI 版本和 stream-json 支持'));
            void base.session.stop();
          } else {
            initialized = true;
            queuePrompt();
          }
        }
        const pending = controlResponses.get(response.request_id);
        if (pending) {
          if (response.subtype === 'error') pending.reject(new Error('Claude 未接受控制请求'));
          else pending.resolve(response);
        }
      }
      return;
    }
    if (message.type === 'control_cancel_request' && typeof message.request_id === 'string') {
      for (const [approvalId, approval] of approvals) {
        if (approval.requestId === message.request_id) approvals.delete(approvalId);
      }
      finishInput();
      return;
    }
    if (message.type === 'system' && message.subtype === 'init') {
      const id = message.session_id;
      if (typeof id !== 'string') { ready.reject(new Error('Claude 未返回会话标识')); void base.session.stop(); return; }
      sessionId = id;
      if (promptSent) ready.resolve();
      queuePrompt();
    }
    if (message.type === 'system' && message.subtype === 'session_state_changed') {
      sessionState = typeof message.state === 'string' ? message.state : null;
      if (sessionState === 'idle') finishInput();
      else if (finalResult && sessionState === 'running' && !runEndTimer) {
        runEndTimer = setTimeout(() => { sessionState = 'idle'; finishInput(); }, 10 * 60 * 1000);
        runEndTimer.unref?.();
      }
    }
    if (message.type === 'system' && message.subtype === 'task_started' && typeof message.task_id === 'string' && deferringTaskTypes.has(String(message.task_type))) {
      inflightTasks.add(message.task_id);
    }
    if (message.type === 'system' && typeof message.task_id === 'string') {
      if (message.subtype === 'task_notification') inflightTasks.delete(message.task_id);
      if (message.subtype === 'task_updated' && terminalTaskStatuses.has(String(asRecord(message.patch).status))) inflightTasks.delete(message.task_id);
      finishInput();
    }
    if (message.type === 'control_request' && typeof message.request_id === 'string') {
      const request = asRecord(message.request);
      if (request.subtype !== 'can_use_tool') {
        base.writeRaw({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: { message: '石标不支持此类宿主控制请求' } } });
        void base.session.stop();
        return;
      }
      if (approvals.size > 0) {
        base.writeRaw({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { behavior: 'deny', message: '当前已有待处理的权限请求' } } });
        return;
      }
      const toolName = textFrom(request.tool_name);
      const description = textFrom(request.title ?? request.display_name ?? request.description);
      const inputInfo = approvalDetail(request.input);
      const detail = [description, `工具：${toolName || '未知'}`, `参数：${inputInfo.text || '未提供'}`].filter(Boolean).join('\n');
      const approval = createApproval(`Claude 权限请求：${toolName || '工具操作'}`, detail, Boolean(toolName && inputInfo.complete));
      approvals.set(approval.approvalId, { requestId: message.request_id, originalInput: request.input ?? {} });
      input.onApproval(approval);
    }
    if (message.type === 'result') {
      const errorItems = Array.isArray(message.errors) ? message.errors.filter((item): item is string => typeof item === 'string') : [];
      const resultText = typeof message.result === 'string' ? message.result : '';
      const safeReason = safeApprovalText(errorItems.join('；') || resultText);
      finalResult = {
        status: message.is_error === true ? 'failed' : 'succeeded',
        message: message.is_error === true
          ? safeReason ? `Claude 报告任务失败：${safeReason}` : 'Claude 报告任务失败'
          : 'Claude 已完成任务',
        exitCode: message.is_error === true ? 1 : 0,
      };
      finishInput();
    }
  });
  try {
    base.writeRaw({ type: 'control_request', request_id: initializeRequestId, request: { subtype: 'initialize' } });
  } catch (error) {
    ready.reject(error instanceof Error ? error : new Error('发送 Claude 初始化请求失败'));
    void base.session.stop();
  }
  return session;
}

function launchCodex(input: AIHostLaunchInput): OwnedHostSession {
  const configArgs = [
    '-c', `mcp_servers.stonemark.command=${JSON.stringify(input.mcpServer.command)}`,
    '-c', `mcp_servers.stonemark.args=${JSON.stringify(input.mcpServer.args)}`,
    '-c', `mcp_servers.stonemark.env=${tomlInlineTable(input.mcpServer.env)}`,
  ];
  const base = spawnJsonHost({ command: input.command, args: [...input.args.filter(arg => arg !== 'app-server'), ...configArgs, 'app-server'], cwd: input.cwd, env: input.env });
  const ready = deferred<void>();
  const result = deferred<HostExit>();
  let threadId = input.previousSessionId;
  let turnId: string | null = null;
  let awaitingTurnStart = false;
  let finalResult: HostExit | null = null;
  let intentionalExit = false;
  type CodexPendingApproval = { approval: HostApproval; id: string | number; elicitation: boolean };
  const approvalQueue: CodexPendingApproval[] = [];
  let activeApproval: CodexPendingApproval | null = null;
  let acceptingApprovals = true;
  const enqueueApproval = (approval: HostApproval, id: string | number, elicitation: boolean) => {
    const pending = { approval, id, elicitation };
    if (activeApproval) approvalQueue.push(pending);
    else {
      activeApproval = pending;
      input.onApproval(approval);
    }
  };
  const presentNextApproval = () => {
    if (activeApproval || !acceptingApprovals || finalResult) return;
    activeApproval = approvalQueue.shift() ?? null;
    if (activeApproval) input.onApproval(activeApproval.approval);
  };
  const clearPendingApprovals = (decision: 'cancel' | 'decline') => {
    const pendingApprovals = [activeApproval, ...approvalQueue];
    activeApproval = null;
    approvalQueue.length = 0;
    for (const pending of pendingApprovals) {
      if (!pending) continue;
      try { base.respond(pending.id, pending.elicitation ? { action: decision } : { decision }); }
      catch { /* 传输通道已关闭时仍继续清理其余待审批项 */ }
    }
  };
  const finish = () => { if (!finalResult || activeApproval || approvalQueue.length) return; result.resolve(finalResult); };
  const respondApproval = async (approvalId: string, decision: 'allow' | 'deny' | 'cancel') => {
    if (!activeApproval || activeApproval.approval.approvalId !== approvalId) throw new Error('Codex 权限请求已过期');
    if (decision === 'allow' && !activeApproval.approval.canAllow) throw new Error('该 Codex 权限请求信息不完整，不能批准');
    const current = activeApproval;
    const answer = decision === 'allow' ? 'accept' : decision === 'cancel' ? 'cancel' : 'decline';
    base.respond(current.id, current.elicitation ? { action: answer } : { decision: answer });
    activeApproval = null;
    presentNextApproval();
    finish();
  };
  const session: OwnedHostSession = {
    pid: base.session.pid,
    get sessionId() { return threadId; },
    get turnId() { return turnId; },
    ready: ready.promise,
    fault: base.session.fault,
    waitForExit: async () => {
      const completed = await Promise.race([result.promise, base.session.waitForExit().then(exit => ({ ...exit, status: exit.exitCode === 0 ? 'succeeded' as const : 'failed' as const }))]);
      if (completed.status !== 'stopped') {
        intentionalExit = true;
        await base.session.stop();
      }
      const exited = await base.session.waitForExit();
      return intentionalExit ? completed : completed.status === 'succeeded' && exited.exitCode !== 0 ? exited : completed;
    },
    stop: async () => {
      acceptingApprovals = false;
      clearPendingApprovals('cancel');
      if (threadId && turnId) await base.request('turn/interrupt', { threadId, turnId }, 3000).catch(() => undefined);
      await base.session.stop();
    },
    respondApproval,
  };
  void base.session.waitForExit().then(exit => ready.reject(new Error(`Codex 在初始化完成前退出（${exit.exitCode ?? '未知'}）`)));
  const onMessage = base.onMessage((message) => {
    if (awaitingTurnStart && !turnId && isJsonRpcResponse(message) && !('error' in message)) {
      const turnData = asRecord(message.result);
      const turnObject = asRecord(turnData.turn);
      if (typeof turnObject.id === 'string') turnId = turnObject.id;
      else if (typeof turnData.turnId === 'string') turnId = turnData.turnId;
      return;
    }
    if (isJsonRpcRequest(message)) {
      if (message.method === 'mcpServer/elicitation/request') {
        const params = asRecord(message.params);
        const metadata = asRecord(params._meta);
        const requestThreadId = typeof params.threadId === 'string' ? params.threadId : null;
        const requestTurnId = typeof params.turnId === 'string' && params.turnId ? params.turnId : null;
        const scopedToActiveRun = acceptingApprovals && !finalResult && Boolean(threadId && turnId)
          && requestThreadId === threadId && requestTurnId === turnId;
        if (!scopedToActiveRun) {
          base.respond(message.id, { action: 'decline' });
          return;
        }
        const requestedSchema = asRecord(params.requestedSchema);
        const schemaProperties = asRecord(requestedSchema.properties);
        if (params.serverName !== 'stonemark' || params.mode !== 'form' || metadata.codex_approval_kind !== 'mcp_tool_call'
          || requestedSchema.type !== 'object' || Object.keys(schemaProperties).length > 0) {
          base.respondError(message.id, -32601, '石标仅支持当前运行中 stonemark 工具的表单审批请求');
          return;
        }
        const rawToolName = typeof metadata.tool_name === 'string' ? metadata.tool_name : '';
        const toolName = contract.tools.find((name) => name === rawToolName) ?? null;
        const toolParams = metadata.tool_params;
        if (!toolName || !toolParams || typeof toolParams !== 'object' || Array.isArray(toolParams)) {
          base.respondError(message.id, -32601, '石标拒绝缺失、未知或不完整的工具审批请求');
          return;
        }
        const messageText = typeof params.message === 'string' ? safeApprovalText(params.message, 900) : '';
        const safeParams = safeApprovalInput(toolParams);
        const detail = [
          `工具：${toolName}`,
          messageText ? `请求说明：${messageText}` : '',
          `调用参数：${JSON.stringify(safeParams) ?? '未提供'}`,
        ].filter(Boolean).join('\n');
        const approval = createApproval(`Codex 请求调用 石标 工具：${toolName}`, detail, detail.length <= 2000);
        enqueueApproval(approval, message.id, true);
        return;
      }
      const allowed = message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval';
      if (!allowed) { base.respondError(message.id, -32601, '石标未实现此宿主权限请求，已拒绝'); return; }
      const params = asRecord(message.params);
      const requestThreadId = typeof params.threadId === 'string' ? params.threadId : null;
      const requestTurnId = typeof params.turnId === 'string' ? params.turnId : null;
      const requestItemId = typeof params.itemId === 'string' ? params.itemId : null;
      const startedAtMs = params.startedAtMs;
      if (!threadId || !turnId || requestThreadId !== threadId || requestTurnId !== turnId
        || !requestItemId || typeof startedAtMs !== 'number' || !Number.isSafeInteger(startedAtMs)) {
        base.respond(message.id, { decision: 'decline' });
        return;
      }
      if (!acceptingApprovals || finalResult) { base.respond(message.id, { decision: 'decline' }); return; }
      const reason = textFrom(params.reason);
      const rawCommand = typeof params.command === 'string' ? params.command : '';
      const rawCwd = typeof params.cwd === 'string' ? params.cwd : '';
      const rawGrantRoot = typeof params.grantRoot === 'string' ? params.grantRoot : '';
      const safeCommand = safeApprovalText(rawCommand, 1800);
      const commandFits = rawCommand.length <= 1400 && rawCwd.length <= 350;
      const command = commandFits ? safeCommand : `${safeCommand.slice(0, 1050)}…[命令或目录过长，信息不完整，不能批准]`;
      const cwd = safeApprovalText(rawCwd, 500);
      const grantRoot = safeApprovalText(rawGrantRoot, 1200);
      const actions = Array.isArray(params.commandActions) ? params.commandActions.slice(0, 8).map(action => safeApprovalInput(action)) : [];
      const isCommand = message.method.includes('commandExecution');
      const detail = isCommand
        ? [`命令：${command || '未提供'}`, `工作目录：${cwd || '未提供'}`, reason ? `原因：${safeApprovalText(reason)}` : '', actions.length ? `命令操作：${JSON.stringify(actions)}` : ''].filter(Boolean).join('\n')
        : [`原因：${safeApprovalText(reason) || '未提供'}`, grantRoot ? `申请写入目录：${grantRoot}` : ''].filter(Boolean).join('\n');
      const approval = createApproval(isCommand ? 'Codex 请求执行命令' : 'Codex 请求应用文件更改', detail, isCommand ? Boolean(command && cwd && commandFits && detail.length <= 2000) : Boolean(reason || grantRoot));
      enqueueApproval(approval, message.id, false);
    }
    if (message.method === 'turn/started') {
      const params = asRecord(message.params);
      const turn = asRecord(params.turn);
      if (params.threadId === threadId && typeof turn.id === 'string') turnId = turn.id;
    }
    if (message.method === 'turn/completed') {
      const params = asRecord(message.params);
      const turn = asRecord(params.turn);
      if (params.threadId !== threadId || typeof turn.id !== 'string' || (turnId && turnId !== turn.id)) return;
      turnId = turn.id;
      const status = turn.status;
      finalResult = { status: status === 'completed' ? 'succeeded' : status === 'interrupted' ? 'stopped' : 'failed', message: status === 'completed' ? 'Codex 已完成任务' : status === 'interrupted' ? 'Codex 已中断任务' : 'Codex 未能完成任务', exitCode: status === 'completed' ? 0 : status === 'interrupted' ? null : 1 };
      acceptingApprovals = false;
      clearPendingApprovals('cancel');
      finish();
    }
  });
  void (async () => {
    try {
      await base.request('initialize', { clientInfo: { name: 'stonemark-desktop', version: applicationVersion() }, capabilities: { experimentalApi: true } });
      base.notify('initialized');
      const threadParams = { cwd: input.cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write', ...(input.model ? { model: input.model } : {}), ...(input.provider ? { modelProvider: input.provider } : {}) };
      const thread = input.previousSessionId
        ? await base.request('thread/resume', { ...threadParams, threadId: input.previousSessionId })
        : await base.request('thread/start', threadParams);
      const threadData = asRecord(thread.result);
      const threadObject = asRecord(threadData.thread);
      if (typeof threadObject.id === 'string') threadId = threadObject.id;
      else if (typeof threadData.threadId === 'string') threadId = threadData.threadId;
      if (!threadId) throw new Error('Codex 未返回会话标识');
      awaitingTurnStart = true;
      let turn: JsonRecord;
      try {
        turn = await base.request('turn/start', { threadId, cwd: input.cwd, approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite', writableRoots: [input.cwd], networkAccess: false }, input: [{ type: 'text', text: input.instruction }] });
      } finally {
        awaitingTurnStart = false;
      }
      const turnData = asRecord(turn.result);
      const turnObject = asRecord(turnData.turn);
      if (typeof turnObject.id === 'string') turnId = turnObject.id;
      else if (typeof turnData.turnId === 'string') turnId = turnData.turnId;
      ready.resolve();
      if (finalResult) finish();
    } catch (error) {
      ready.reject(error instanceof Error ? error : new Error('Codex 初始化失败'));
      finalResult = { status: 'failed', message: error instanceof Error ? error.message : 'Codex 初始化失败', exitCode: 1 };
      finish();
    }
  })();
  return session;
}

function tomlInlineTable(values: Record<string, string>): string {
  return `{ ${Object.entries(values).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(', ')} }`;
}

function launchDsh(input: AIHostLaunchInput): OwnedHostSession {
  const base = spawnJsonHost({ command: input.command, args: [...input.args, '--patch', input.mcpConfigPath], cwd: input.cwd, env: input.env });
  const ready = deferred<void>();
  const result = deferred<HostExit>();
  const sessionId = input.previousSessionId ?? randomUUID();
  const pendingApprovals = new Map<string, string | number>();
  const responseRequest = new Map<string, (decision: 'allow' | 'deny' | 'cancel') => Promise<void>>();
  const knownSessionIds = new Set([sessionId]);
  const recentToolCalls = new Map<string, { sessionId: string; name: string; args: string; complete: boolean }>();
  const processExit = base.session.waitForExit();
  const session: OwnedHostSession = {
    pid: base.session.pid,
    sessionId,
    ready: ready.promise,
    fault: base.session.fault,
    waitForExit: async () => {
      const expected = await Promise.race([result.promise, processExit]);
      const exited = await processExit;
      return expected.status === 'succeeded' && exited.exitCode !== 0 ? exited : expected;
    },
    stop: async () => {
      await base.request('shutdown', undefined, 2000).catch(() => undefined);
      await base.session.stop();
    },
    respondApproval: async (approvalId, decision) => {
      const requestId = responseRequest.get(approvalId);
      if (!requestId) throw new Error('DSH 权限请求已过期');
      await requestId(decision);
      responseRequest.delete(approvalId);
      pendingApprovals.delete(approvalId);
    },
  };
  void processExit.then(exit => ready.reject(new Error(`DSH 在初始化完成前退出（${exit.exitCode ?? '未知'}）`)));
  const remove = base.onMessage((message) => {
    if (message.method === 'subagent.started') {
      const params = asRecord(message.params);
      if (params.parentSessionId === sessionId && typeof params.childSessionId === 'string') knownSessionIds.add(params.childSessionId);
      return;
    }
    if (message.method === 'subagent.finished') {
      const params = asRecord(message.params);
      if (typeof params.childSessionId === 'string') knownSessionIds.delete(params.childSessionId);
      return;
    }
    if (message.method === 'session.event') {
      const params = asRecord(message.params);
      const event = asRecord(params.event);
      const data = asRecord(event.data);
      if (typeof params.sessionId === 'string' && knownSessionIds.has(params.sessionId)
        && event.type === 'tool/call' && typeof data.callId === 'string' && typeof data.name === 'string') {
        let args = '';
        let complete = false;
        if (typeof data.arguments === 'string') {
          try {
            const parsed = JSON.parse(data.arguments) as unknown;
            args = JSON.stringify(safeApprovalInput(parsed)) ?? '';
            complete = data.arguments.length <= 12000 && args.length <= 1400;
            if (!complete && args) args = `${args.slice(0, 1400)}…[参数过长，不能批准]`;
          } catch { args = '参数格式无效，不能安全展示'; }
        }
        const key = `${params.sessionId}:${data.callId}`;
        recentToolCalls.set(key, { sessionId: params.sessionId, name: safeApprovalText(data.name), args, complete });
        while (recentToolCalls.size > 64) recentToolCalls.delete(recentToolCalls.keys().next().value!);
      }
      return;
    }
    if (isJsonRpcRequest(message)) {
      if (message.method === 'approval/request') {
        if (pendingApprovals.size > 0) { base.respond(message.id, { outcome: 'rejected' }); return; }
        const params = asRecord(message.params);
        const requestSessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
        if (!knownSessionIds.has(requestSessionId)) { base.respond(message.id, { outcome: 'rejected' }); return; }
        const toolName = safeApprovalText(textFrom(params.toolName));
        const reason = safeApprovalText(textFrom(params.reason));
        const callId = safeApprovalText(textFrom(params.callId));
        const call = callId ? recentToolCalls.get(`${requestSessionId}:${callId}`) : undefined;
        if (callId && (!call || call.name !== toolName)) { base.respond(message.id, { outcome: 'rejected' }); return; }
        if (call) recentToolCalls.delete(`${requestSessionId}:${callId}`);
        const detail = [`工具：${toolName || '未提供'}`, reason ? `原因：${reason}` : '', call ? `调用参数（session.event）：${call.args || '未提供'}` : '', callId ? `调用标识：${callId}` : ''].filter(Boolean).join('\n');
        const approval = createApproval(`DSH 权限请求：${toolName || '工具操作'}`, detail, Boolean(toolName && call && call.complete && detail.length <= 2000));
        pendingApprovals.set(approval.approvalId, message.id);
        responseRequest.set(approval.approvalId, async (decision) => base.respond(message.id, { outcome: decision === 'allow' ? 'allowed-once' : decision === 'cancel' ? 'cancelled' : 'rejected' }));
        input.onApproval(approval);
      } else {
        base.respondError(message.id, -32601, '石标未实现此 DSH 请求，已拒绝');
      }
    }
  });
  void (async () => {
    try {
      await base.request('initialize', { cwd: input.cwd, provider: input.provider, model: input.model, approvalRequests: true });
      if (input.previousSessionId) {
        await base.request('session/resume', { sessionId });
        const directory = await base.request('session/working-directory/get', { sessionId });
        if (asRecord(asRecord(directory.result)).cwd !== input.cwd) throw new Error('DSH 续接会话的源目录不匹配');
      }
      await base.request('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: input.instruction }] });
      ready.resolve();
      await base.request('session/wait', { sessionId }, 60 * 60 * 1000);
      await base.request('shutdown', undefined, 5000).catch(() => undefined);
      const exited = await processExit;
      result.resolve({ status: exited.exitCode === 0 ? 'succeeded' : 'failed', message: exited.exitCode === 0 ? 'DSH 已完成任务' : 'DSH 进程异常退出', exitCode: exited.exitCode });
      remove();
    } catch (error) {
      ready.reject(error instanceof Error ? error : new Error('DSH 初始化或运行失败'));
      void base.session.stop();
      const exited = await processExit;
      result.resolve({ status: 'failed', message: error instanceof Error ? error.message : 'DSH 初始化或运行失败', exitCode: exited.exitCode });
      remove();
    }
  })();
  return session;
}

function launchAntigravity(input: AIHostLaunchInput): OwnedHostSession {
  const launchArgs = [...input.args];
  if (!launchArgs.some(argument => argument === '--output-format' || argument.startsWith('--output-format='))) {
    launchArgs.push('--output-format', 'stream-json');
  }
  if (input.previousSessionId && !launchArgs.some(argument => argument === '--resume' || argument.startsWith('--resume='))) {
    launchArgs.push('--resume', input.previousSessionId);
  }
  if (!launchArgs.some(argument => argument === '-p' || argument === '--prompt' || argument === '--print' || argument.startsWith('--prompt='))) {
    launchArgs.push('-p', input.instruction);
  }
  const base = spawnJsonHost({
    command: input.command,
    args: launchArgs,
    cwd: input.cwd,
    env: { ...input.env, STONEMARK_MCP_CONFIG: input.mcpConfigPath },
  });
  const ready = deferred<void>();
  let readySettled = false;
  const markReady = () => {
    if (readySettled) return;
    readySettled = true;
    ready.resolve();
  };
  const failReady = (error: Error) => {
    if (readySettled) return;
    readySettled = true;
    ready.reject(error);
  };
  let sessionId = input.previousSessionId ?? null;
  let turnId: string | null = null;
  let finalResult: HostExit | null = null;
  let stopped = false;
  const approvals = new Map<string, { kind: 'control' | 'rpc'; requestId: string | number; originalInput: unknown }>();
  let remove = () => {};

  const finishInput = () => {
    if (finalResult && approvals.size === 0) base.session.closeInput?.();
  };

  const session: OwnedHostSession = {
    pid: base.session.pid,
    get sessionId() { return sessionId; },
    get turnId() { return turnId; },
    ready: ready.promise,
    fault: base.session.fault,
    waitForExit: async () => {
      const exit = await base.session.waitForExit();
      remove();
      if (stopped) {
        failReady(new Error('Antigravity 运行已停止'));
        return { status: 'stopped', message: '已停止 Antigravity 运行', exitCode: exit.exitCode };
      }
      if (finalResult) {
        markReady();
        return { ...finalResult, exitCode: finalResult.exitCode ?? exit.exitCode };
      }
      if (exit.exitCode === 0) {
        markReady();
        return { status: 'succeeded', message: 'Antigravity 已完成任务', exitCode: 0 };
      }
      const errMsg = exit.message || `Antigravity 进程异常退出（${exit.exitCode ?? '未知'}）`;
      failReady(new Error(errMsg));
      return { status: 'failed', message: errMsg, exitCode: exit.exitCode };
    },
    stop: async () => {
      stopped = true;
      for (const [approvalId, pending] of approvals) {
        try {
          if (pending.kind === 'rpc') base.respond(pending.requestId, { outcome: 'cancelled', decision: 'cancel' });
          else base.writeRaw({ type: 'control_response', response: { subtype: 'success', request_id: pending.requestId, response: { behavior: 'deny', message: '用户停止了任务' } } });
        } catch { /* 通道已关闭时忽略 */ }
        approvals.delete(approvalId);
      }
      await base.session.stop();
    },
    respondApproval: async (approvalId, decision) => {
      const request = approvals.get(approvalId);
      if (!request) throw new Error('Antigravity 权限请求已过期');
      if (request.kind === 'rpc') {
        base.respond(request.requestId, {
          outcome: decision === 'allow' ? 'allowed-once' : decision === 'cancel' ? 'cancelled' : 'rejected',
          decision,
        });
      } else {
        const response = decision === 'allow'
          ? { behavior: 'allow', updatedInput: request.originalInput }
          : { behavior: 'deny', message: decision === 'cancel' ? '用户取消了本次权限请求' : '用户拒绝了本次权限请求' };
        base.writeRaw({ type: 'control_response', response: { subtype: 'success', request_id: request.requestId, response } });
      }
      approvals.delete(approvalId);
      finishInput();
    },
  };

  remove = base.onMessage((message) => {
    const candidateSession = message.session_id ?? message.sessionId ?? message.conversation_id ?? message.conversationId;
    if (typeof candidateSession === 'string' && candidateSession.trim()) {
      sessionId = candidateSession.trim();
      markReady();
    }
    const candidateTurn = message.turn_id ?? message.turnId;
    if (typeof candidateTurn === 'string' && candidateTurn.trim()) turnId = candidateTurn.trim();
    if (message.type === 'init' || (message.type === 'system' && message.subtype === 'init')) {
      markReady();
      return;
    }
    if (message.type === 'control_request' && typeof message.request_id === 'string') {
      markReady();
      const request = asRecord(message.request);
      if (request.subtype !== 'can_use_tool' && request.subtype !== 'permission_request') {
        base.writeRaw({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: { message: '石标不支持此类 Antigravity 控制请求' } } });
        return;
      }
      if (approvals.size > 0) {
        base.writeRaw({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { behavior: 'deny', message: '当前已有待处理的权限请求' } } });
        return;
      }
      const toolName = textFrom(request.tool_name ?? request.toolName ?? request.tool);
      const description = textFrom(request.title ?? request.display_name ?? request.description ?? request.reason);
      const inputInfo = approvalDetail(request.input ?? request.args);
      const detail = [description, `工具：${toolName || '未知'}`, `参数：${inputInfo.text || '未提供'}`].filter(Boolean).join('\n');
      const approval = createApproval(`Antigravity 权限请求：${toolName || '工具操作'}`, detail, Boolean(toolName && inputInfo.complete));
      approvals.set(approval.approvalId, { kind: 'control', requestId: message.request_id, originalInput: request.input ?? request.args ?? {} });
      input.onApproval(approval);
      return;
    }
    if (isJsonRpcRequest(message)) {
      markReady();
      if (message.method === 'permission/request' || message.method === 'approval/request') {
        if (approvals.size > 0) {
          base.respond(message.id, { outcome: 'rejected', decision: 'deny' });
          return;
        }
        const params = asRecord(message.params);
        const toolName = textFrom(params.toolName ?? params.tool_name ?? params.tool);
        const reason = textFrom(params.reason ?? params.description);
        const inputInfo = approvalDetail(params.input ?? params.args);
        const detail = [reason, `工具：${toolName || '未知'}`, `参数：${inputInfo.text || '未提供'}`].filter(Boolean).join('\n');
        const approval = createApproval(`Antigravity 权限请求：${toolName || '工具操作'}`, detail, Boolean(toolName && inputInfo.complete));
        approvals.set(approval.approvalId, { kind: 'rpc', requestId: message.id, originalInput: params.input ?? params.args ?? {} });
        input.onApproval(approval);
      } else {
        base.respondError(message.id, -32601, '石标未实现此 Antigravity 请求，已拒绝');
      }
      return;
    }
    if (message.type === 'result' || message.type === 'complete' || message.type === 'error') {
      markReady();
      const isError = message.type === 'error' || message.is_error === true || message.ok === false;
      const errorItems = Array.isArray(message.errors) ? message.errors.filter((item): item is string => typeof item === 'string') : [];
      const resultText = textFrom(message.error ?? message.message ?? message.result);
      const safeReason = safeApprovalText(errorItems.join('；') || resultText);
      finalResult = {
        status: isError ? 'failed' : 'succeeded',
        message: isError
          ? (safeReason ? `Antigravity 报告任务失败：${safeReason}` : 'Antigravity 报告任务失败')
          : 'Antigravity 已完成任务',
        exitCode: isError ? 1 : 0,
      };
      finishInput();
      return;
    }
    markReady();
  });

  return session;
}

export function launchAIHost(input: AIHostLaunchInput & { provider?: string | null; model?: string | null }): OwnedHostSession {
  if (input.host === 'claude-code') return launchClaude(input);
  if (input.host === 'codex') return launchCodex(input);
  if (input.host === 'antigravity') return launchAntigravity(input);
  if (!input.provider || !input.model) throw new Error('DSH 宿主需要先配置 provider 和 model');
  return launchDsh({ ...input, provider: input.provider, model: input.model });
}
