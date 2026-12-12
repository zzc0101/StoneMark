import type { WorkspaceServiceStatus } from '../contracts/workspace-service.js';

const requiredCapabilities = [
  'workspace-settings',
  'workspace-diagnostics',
  'revision-preview-network',
  'transfer-v1',
] as const;

export type ServiceBootstrapResult = {
  status: WorkspaceServiceStatus;
  startedByThisProcess: boolean;
};

export type ServiceBootstrapOptions = {
  requestStatus(): Promise<WorkspaceServiceStatus>;
  startService(): void;
  timeoutMs?: number;
  retryMs?: number;
  wait?(milliseconds: number): Promise<void>;
};

let inFlight: Promise<ServiceBootstrapResult> | null = null;

/** 复用已握手的服务；只在明确得到“端点不存在”时启动服务进程。 */
export function ensureWorkspaceService(options: ServiceBootstrapOptions): Promise<ServiceBootstrapResult> {
  if (inFlight) return inFlight;
  const operation = startOrReuse(options);
  inFlight = operation;
  void operation.finally(() => { if (inFlight === operation) inFlight = null; }).catch(() => undefined);
  return operation;
}

async function startOrReuse(options: ServiceBootstrapOptions): Promise<ServiceBootstrapResult> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const retryMs = options.retryMs ?? 100;
  const wait = options.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)));
  let startedByThisProcess = false;
  let firstError: unknown;

  try {
    const status = await options.requestStatus();
    if (status.ready) return { status: assertCompatible(status), startedByThisProcess };
    return { status: await waitUntilReady(options.requestStatus, status, timeoutMs, retryMs, wait), startedByThisProcess };
  } catch (error) {
    firstError = error;
  }

  if (!isDefiniteMissingEndpoint(firstError)) {
    throw new Error(`工作区服务状态无法安全确认，未启动第二个服务：${describeError(firstError)}`);
  }

  try {
    options.startService();
    startedByThisProcess = true;
  } catch (error) {
    // 另一个桌面进程可能已抢先创建端点。下方仍只握手，不另行替换端点。
    firstError = error;
  }

  try {
    const status = await waitUntilReady(options.requestStatus, null, timeoutMs, retryMs, wait);
    return { status, startedByThisProcess };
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
): Promise<WorkspaceServiceStatus> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = initial;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const status = await requestStatus();
      if (status.ready) return assertCompatible(status);
      lastStatus = status;
    } catch (error) {
      lastError = error;
      if (!isTransientStartupError(error)) throw error;
    }
    await wait(Math.min(retryMs, Math.max(1, deadline - Date.now())));
  }
  if (lastStatus) {
    assertCompatible(lastStatus);
    throw new Error('工作区服务端点已响应，但服务仍未就绪');
  }
  throw new Error(`等待工作区服务握手超时：${describeError(lastError)}`);
}

function assertCompatible(status: WorkspaceServiceStatus): WorkspaceServiceStatus {
  if (status.protocolVersion !== 1) throw new Error(`工作区服务协议版本不兼容：${String(status.protocolVersion)}`);
  const missing = requiredCapabilities.filter(capability => !status.capabilities.includes(capability));
  if (missing.length) throw new Error(`工作区服务缺少必需能力：${missing.join('、')}`);
  return status;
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
