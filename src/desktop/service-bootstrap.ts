import { execFile } from 'node:child_process';
import { lstat, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { WorkspaceServiceStatus } from '../contracts/workspace-service.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_REQUIRED_CAPABILITIES = [
  'workspace-settings',
  'workspace-diagnostics',
  'revision-preview-network',
  'transfer-v1',
] as const;

export type StartedServiceExit = {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
};

export type StartedServiceHandle = {
  exited?: Promise<StartedServiceExit>;
};

export type StaleServiceReason = 'timeout' | 'not-ready-timeout' | 'incompatible-capabilities';

export type StaleServiceRecoveryContext = {
  reason: StaleServiceReason;
  status: WorkspaceServiceStatus | null;
  error: unknown;
};

export type ServiceBootstrapResult = {
  status: WorkspaceServiceStatus;
  startedByThisProcess: boolean;
  recoveredStale?: boolean;
};

export type ServiceBootstrapOptions = {
  requestStatus(): Promise<WorkspaceServiceStatus>;
  startService(): void | StartedServiceHandle;
  recoverStaleService?(context: StaleServiceRecoveryContext): Promise<boolean> | boolean;
  requiredCapabilities?: readonly string[];
  timeoutMs?: number;
  retryMs?: number;
  wait?(milliseconds: number): Promise<void>;
};

let inFlight: Promise<ServiceBootstrapResult> | null = null;

/** 复用已握手的服务；在明确缺失端点，或通过受控恢复钩子安全清理假死/不兼容旧实例后启动新服务进程。 */
export function ensureWorkspaceService(options: ServiceBootstrapOptions): Promise<ServiceBootstrapResult> {
  if (inFlight) return inFlight;
  const operation = startOrReuse(options);
  inFlight = operation;
  void operation.finally(() => { if (inFlight === operation) inFlight = null; }).catch(() => undefined);
  return operation;
}

class CapabilityMismatchError extends Error {
  readonly code = 'INCOMPATIBLE_CAPABILITIES';
  constructor(message: string) {
    super(message);
    this.name = 'CapabilityMismatchError';
  }
}

class ServiceNotReadyTimeoutError extends Error {
  readonly code = 'NOT_READY_TIMEOUT';
  readonly lastStatus: WorkspaceServiceStatus;
  constructor(message: string, lastStatus: WorkspaceServiceStatus) {
    super(message);
    this.name = 'ServiceNotReadyTimeoutError';
    this.lastStatus = lastStatus;
  }
}

async function startOrReuse(options: ServiceBootstrapOptions): Promise<ServiceBootstrapResult> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const retryMs = options.retryMs ?? 100;
  const requiredCaps = options.requiredCapabilities ?? DEFAULT_REQUIRED_CAPABILITIES;
  const wait = options.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  let startedByThisProcess = false;
  let recoveredStale = false;
  let firstError: unknown;
  let shouldStart = false;

  try {
    const status = await options.requestStatus();
    if (status.ready) {
      return { status: assertCompatible(status, requiredCaps), startedByThisProcess };
    }
    assertProtocolCompatible(status);
    return {
      status: await waitUntilReady(options.requestStatus, status, timeoutMs, retryMs, wait, requiredCaps),
      startedByThisProcess,
    };
  } catch (error) {
    firstError = error;
  }

  if (isDefiniteMissingEndpoint(firstError)) {
    shouldStart = true;
  } else if (options.recoverStaleService) {
    const recoveryContext = classifyRecoverableError(firstError);
    if (recoveryContext) {
      const cleaned = await options.recoverStaleService(recoveryContext);
      if (cleaned) {
        recoveredStale = true;
        shouldStart = true;
      }
    }
  }

  if (!shouldStart) {
    if (firstError instanceof CapabilityMismatchError || isProtocolMismatchError(firstError) || firstError instanceof ServiceNotReadyTimeoutError) {
      throw firstError;
    }
    throw new Error(`工作区服务状态无法安全确认，未启动第二个服务：${describeError(firstError)}`);
  }

  let startedHandle: StartedServiceHandle | undefined;
  try {
    const handle = options.startService();
    if (handle && typeof handle === 'object') startedHandle = handle;
    startedByThisProcess = true;
  } catch (error) {
    // 另一个桌面进程可能已抢先创建端点。下方仍只握手，不另行替换端点。
    firstError = error;
  }

  try {
    const status = await waitUntilReady(options.requestStatus, null, timeoutMs, retryMs, wait, requiredCaps, startedHandle);
    return { status, startedByThisProcess, ...(recoveredStale ? { recoveredStale: true } : {}) };
  } catch (error) {
    throw new Error(`工作区服务启动或就绪握手失败：${describeError(error)}；初始状态：${describeError(firstError)}`);
  }
}

async function waitUntilReady(
  requestStatus: ServiceBootstrapOptions['requestStatus'],
  initial: WorkspaceServiceStatus | null,
  timeoutMs: number,
  retryMs: number,
  wait: (milliseconds: number) => Promise<void>,
  requiredCaps: readonly string[],
  startedHandle?: StartedServiceHandle,
): Promise<WorkspaceServiceStatus> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = initial;
  let lastError: unknown;
  let earlyExit: StartedServiceExit | null = null;
  if (startedHandle?.exited) {
    void startedHandle.exited.then(info => { earlyExit = info; }).catch(() => undefined);
  }

  while (Date.now() < deadline) {
    try {
      const status = await requestStatus();
      if (status.ready) return assertCompatible(status, requiredCaps);
      assertProtocolCompatible(status);
      lastStatus = status;
    } catch (error) {
      lastError = error;
      if (!isTransientStartupError(error)) throw error;
    }

    if (earlyExit) {
      return await settleAfterEarlyExit(requestStatus, requiredCaps, earlyExit, lastError);
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const delay = Math.min(retryMs, Math.max(1, remaining));
    if (startedHandle?.exited) {
      await Promise.race([wait(delay), startedHandle.exited]);
    } else {
      await wait(delay);
    }

    if (earlyExit) {
      return await settleAfterEarlyExit(requestStatus, requiredCaps, earlyExit, lastError);
    }
  }
  if (lastStatus) {
    assertCompatible(lastStatus, requiredCaps);
    throw new ServiceNotReadyTimeoutError('工作区服务端点已响应，但服务仍未就绪', lastStatus);
  }
  throw new Error(`等待工作区服务握手超时：${describeError(lastError)}`);
}

async function settleAfterEarlyExit(
  requestStatus: ServiceBootstrapOptions['requestStatus'],
  requiredCaps: readonly string[],
  earlyExit: StartedServiceExit,
  lastError: unknown,
): Promise<WorkspaceServiceStatus> {
  // 另一个桌面进程可能抢先占用端点导致本次拉起的子进程主动退出；做最后一次握手确认。
  try {
    const status = await requestStatus();
    if (status.ready) return assertCompatible(status, requiredCaps);
  } catch (error) {
    lastError = error;
  }
  throw new Error(formatEarlyExitError(earlyExit, lastError));
}

function formatEarlyExitError(earlyExit: StartedServiceExit, lastError: unknown): string {
  if (earlyExit.error) {
    return `工作区服务进程启动异常退出：${describeError(earlyExit.error)}`;
  }
  const detail = `code=${String(earlyExit.code)} signal=${String(earlyExit.signal)}`;
  const extra = lastError ? `（最后探测：${describeError(lastError)}）` : '';
  return `工作区服务进程提前退出（${detail}）${extra}`;
}

function assertProtocolCompatible(status: WorkspaceServiceStatus): void {
  if (status.protocolVersion !== 1) {
    throw Object.assign(new Error(`工作区服务协议版本不兼容：${String(status.protocolVersion)}`), {
      code: 'PROTOCOL_INCOMPATIBLE',
    });
  }
}

function assertCompatible(
  status: WorkspaceServiceStatus,
  requiredCaps: readonly string[],
): WorkspaceServiceStatus {
  assertProtocolCompatible(status);
  const capabilities = Array.isArray(status.capabilities) ? status.capabilities : [];
  const missing = requiredCaps.filter(capability => !capabilities.includes(capability));
  if (missing.length) {
    throw Object.assign(new CapabilityMismatchError(`工作区服务缺少必需能力：${missing.join('、')}`), {
      status,
    });
  }
  return status;
}

function classifyRecoverableError(error: unknown): StaleServiceRecoveryContext | null {
  if (isTimeoutError(error)) {
    return { reason: 'timeout', status: null, error };
  }
  if (error instanceof ServiceNotReadyTimeoutError) {
    return { reason: 'not-ready-timeout', status: error.lastStatus, error };
  }
  if (error instanceof CapabilityMismatchError) {
    const withStatus = error as CapabilityMismatchError & { status?: WorkspaceServiceStatus };
    return { reason: 'incompatible-capabilities', status: withStatus.status ?? null, error };
  }
  return null;
}

function isProtocolMismatchError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'PROTOCOL_INCOMPATIBLE';
}

function isTimeoutError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'TIMEOUT';
}

function isDefiniteMissingEndpoint(error: unknown): boolean {
  const value = error as Error & { code?: string; connectionCode?: string };
  return value?.code === 'CONNECT_FAILED' && (value.connectionCode === 'ECONNREFUSED' || value.connectionCode === 'ENOENT');
}

function isTransientStartupError(error: unknown): boolean {
  const value = error as Error & { code?: string; connectionCode?: string };
  if (value?.code === 'CONNECT_FAILED') return value.connectionCode === 'ECONNREFUSED' || value.connectionCode === 'ENOENT';
  return value?.code === 'TIMEOUT';
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

/** 校验命令行是否明确指向 StoneMark 工作区服务入口，避免误杀其他无关进程。 */
export function isWorkspaceServiceCommand(command: string): boolean {
  const normalized = command.replace(/\\/g, '/').toLowerCase();
  return /(?:^|[\s/"'])workspace-service\/main\.(?:js|ts)(?:$|[\s"'])/u.test(normalized);
}

export type EndpointStatLike = {
  isSocket(): boolean;
  isSymbolicLink(): boolean;
  uid: number;
};

export type ProcessInfoLike = {
  uid: number | null;
  command: string;
};

export type StaleServiceRecoveryDependencies = {
  platform?: NodeJS.Platform;
  currentPid?: number;
  currentUid?: number;
  statEndpoint?: (endpoint: string) => Promise<EndpointStatLike | null>;
  unlinkEndpoint?: (endpoint: string) => Promise<void>;
  findEndpointHolderPids?: (endpoint: string) => Promise<number[]>;
  inspectProcess?: (pid: number) => Promise<ProcessInfoLike | null>;
  sendSignal?: (pid: number, signal: NodeJS.Signals | 0) => void;
  wait?: (milliseconds: number) => Promise<void>;
  gracefulExitTimeoutMs?: number;
  forceKillTimeoutMs?: number;
  log?: (message: string) => void;
};

export type RecoverStaleEndpointOptions = StaleServiceRecoveryDependencies & {
  endpoint: string;
  reason: StaleServiceReason;
  status?: WorkspaceServiceStatus | null;
};

async function defaultStatEndpoint(endpoint: string): Promise<EndpointStatLike | null> {
  try {
    return await lstat(endpoint);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function defaultFindUnixEndpointHolderPids(endpoint: string): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync('lsof', ['-t', '--', endpoint], {
      timeout: 1500,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    return parseUniquePids(stdout);
  } catch (error) {
    const withOutput = error as { stdout?: string };
    if (typeof withOutput?.stdout === 'string' && withOutput.stdout.trim()) {
      return parseUniquePids(withOutput.stdout);
    }
    return [];
  }
}

async function defaultInspectUnixProcess(pid: number): Promise<ProcessInfoLike | null> {
  try {
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'uid=,command='], {
      timeout: 1500,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    const line = stdout.trim();
    if (!line) return null;
    const match = line.match(/^(\d+)\s+([\s\S]+)$/u);
    if (!match) return null;
    return { uid: Number(match[1]), command: match[2]!.trim() };
  } catch {
    return null;
  }
}

function parseUniquePids(raw: string): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const token of raw.split(/\s+/u)) {
    const pid = Number(token.trim());
    if (Number.isSafeInteger(pid) && pid > 1 && !seen.has(pid)) {
      seen.add(pid);
      result.push(pid);
    }
  }
  return result;
}

function isProcessAlive(pid: number, sendSignal: (pid: number, signal: NodeJS.Signals | 0) => void): boolean {
  try {
    sendSignal(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function terminateVerifiedProcess(
  pid: number,
  sendSignal: (pid: number, signal: NodeJS.Signals | 0) => void,
  wait: (milliseconds: number) => Promise<void>,
  gracefulTimeoutMs: number,
  forceKillTimeoutMs: number,
): Promise<boolean> {
  if (!isProcessAlive(pid, sendSignal)) return true;
  try {
    sendSignal(pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    return false;
  }
  const gracefulDeadline = Date.now() + gracefulTimeoutMs;
  while (Date.now() < gracefulDeadline) {
    if (!isProcessAlive(pid, sendSignal)) return true;
    await wait(Math.min(50, Math.max(1, gracefulDeadline - Date.now())));
  }
  if (!isProcessAlive(pid, sendSignal)) return true;
  try {
    sendSignal(pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    return false;
  }
  const killDeadline = Date.now() + forceKillTimeoutMs;
  while (Date.now() < killDeadline) {
    if (!isProcessAlive(pid, sendSignal)) return true;
    await wait(Math.min(50, Math.max(1, killDeadline - Date.now())));
  }
  return !isProcessAlive(pid, sendSignal);
}

/**
 * 安全接管清理假死/不兼容的工作区服务实例：
 * 1) 仅处理当前用户拥有且命令行确认为 workspace-service 的进程，绝不误杀其他进程；
 * 2) 仅在验证 socket 归属安全后清理陈旧 Unix Socket 文件；
 * 3) 若无法安全核验持有者身份，返回 false 交由上层安全拒绝。
 */
export async function recoverStaleWorkspaceServiceEndpoint(
  options: RecoverStaleEndpointOptions,
): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  const currentPid = options.currentPid ?? process.pid;
  const currentUid = options.currentUid ?? process.getuid?.() ?? -1;
  const statEndpoint = options.statEndpoint ?? defaultStatEndpoint;
  const unlinkEndpoint = options.unlinkEndpoint ?? (async (target: string) => {
    try {
      await unlink(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  });
  const findEndpointHolderPids = options.findEndpointHolderPids ?? defaultFindUnixEndpointHolderPids;
  const inspectProcess = options.inspectProcess ?? defaultInspectUnixProcess;
  const sendSignal = options.sendSignal ?? ((pid: number, signal: NodeJS.Signals | 0) => { process.kill(pid, signal); });
  const wait = options.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  const gracefulExitTimeoutMs = options.gracefulExitTimeoutMs ?? 1500;
  const forceKillTimeoutMs = options.forceKillTimeoutMs ?? 500;
  const log = options.log ?? (() => undefined);

  if (platform === 'win32') {
    const candidatePid = options.status?.pid;
    if (!candidatePid || !Number.isSafeInteger(candidatePid) || candidatePid <= 1 || candidatePid === currentPid) {
      log(`Windows 端无明确可核验的旧服务 PID（reason=${options.reason}），放弃自动清理`);
      return false;
    }
    const info = await inspectProcess(candidatePid);
    if (!info || !isWorkspaceServiceCommand(info.command)) {
      log(`拒绝终止无法确认为工作区服务的进程 pid=${candidatePid}`);
      return false;
    }
    const stopped = await terminateVerifiedProcess(candidatePid, sendSignal, wait, gracefulExitTimeoutMs, forceKillTimeoutMs);
    log(stopped ? `已安全终止旧工作区服务进程 pid=${candidatePid}` : `未能终止旧工作区服务进程 pid=${candidatePid}`);
    return stopped;
  }

  let endpointStat: EndpointStatLike | null;
  try {
    endpointStat = await statEndpoint(options.endpoint);
  } catch (error) {
    log(`检查陈旧工作区服务端点失败：${describeError(error)}`);
    return false;
  }

  const candidatePids = new Set<number>();
  if (options.status?.pid && Number.isSafeInteger(options.status.pid) && options.status.pid > 1) {
    candidatePids.add(options.status.pid);
  }

  if (endpointStat) {
    if (!endpointStat.isSocket() || endpointStat.isSymbolicLink() || endpointStat.uid !== currentUid) {
      log('工作区服务端点不是当前用户拥有的安全 socket，拒绝自动清理');
      return false;
    }
    const holders = await findEndpointHolderPids(options.endpoint);
    for (const pid of holders) candidatePids.add(pid);
  } else if (candidatePids.size === 0) {
    log(`工作区服务端点已不存在（reason=${options.reason}），允许直接拉起新实例`);
    return true;
  }

  const verifiedPids: number[] = [];
  for (const pid of candidatePids) {
    if (pid === currentPid) {
      log('检测到当前桌面进程自身持有端点，拒绝自动清理');
      return false;
    }
    const info = await inspectProcess(pid);
    if (!info) {
      // 进程可能已退出；若已不存在则忽略，否则出于安全考虑不继续
      if (isProcessAlive(pid, sendSignal)) {
        log(`无法核验占用端点的进程身份 pid=${pid}，拒绝自动清理`);
        return false;
      }
      continue;
    }
    if (info.uid !== currentUid || !isWorkspaceServiceCommand(info.command)) {
      log(`占用端点的进程 pid=${pid} 非当前用户工作区服务，拒绝自动清理`);
      return false;
    }
    verifiedPids.push(pid);
  }

  for (const pid of verifiedPids) {
    log(`正在接管清理无响应或过旧的工作区服务进程 pid=${pid}（reason=${options.reason}）`);
    const stopped = await terminateVerifiedProcess(pid, sendSignal, wait, gracefulExitTimeoutMs, forceKillTimeoutMs);
    if (!stopped) {
      log(`未能终止旧工作区服务进程 pid=${pid}，取消重启接管`);
      return false;
    }
  }

  if (endpointStat) {
    try {
      const latestStat = await statEndpoint(options.endpoint);
      if (latestStat) {
        if (!latestStat.isSocket() || latestStat.isSymbolicLink() || latestStat.uid !== currentUid) {
          log('清理前二次核验端点身份异常，拒绝删除陈旧 socket');
          return false;
        }
        await unlinkEndpoint(options.endpoint);
        log('已清理陈旧工作区服务 socket 端点');
      }
    } catch (error) {
      log(`清理陈旧工作区服务 socket 失败：${describeError(error)}`);
      return false;
    }
  }

  return true;
}
