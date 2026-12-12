import { createHash } from 'node:crypto';
import type { AIHostRun, AIHostRunCreateInput, AIHostRunStatus } from '../contracts/ai-hosts.js';

export type HostApproval = { approvalId: string; title: string; detail: string; canAllow: boolean };
export type HostExit = { status: 'succeeded' | 'failed' | 'stopped'; message: string; exitCode: number | null };

export type OwnedHostSession = {
  pid: number;
  sessionId?: string | null;
  turnId?: string | null;
  ready?: Promise<void>;
  waitForExit: () => Promise<HostExit>;
  stop: () => Promise<void>;
  closeInput?: () => void;
  fault?: Promise<string>;
  respondApproval: (approvalId: string, decision: 'allow' | 'deny' | 'cancel') => Promise<void>;
};

export type AIHostRuntimeState = {
  workspaceId: string;
  run: AIHostRun;
  owned: boolean;
  approval: HostApproval | null;
};

export type AIHostRuntimeHooks = {
  update: (run: AIHostRun, patch: Partial<Pick<AIHostRun, 'status' | 'sessionId' | 'turnId' | 'pid' | 'message'>>) => Promise<AIHostRun>;
  confirmExit: (run: AIHostRun, exit: HostExit) => Promise<AIHostRun>;
  onState: (state: AIHostRuntimeState) => void;
};

type ActiveRun = {
  run: AIHostRun;
  session: OwnedHostSession | null;
  approval: HostApproval | null;
  stopped: boolean;
  completion: Promise<void> | null;
  finalization: Promise<void> | null;
  updates: Promise<void>;
};

export class AIHostRuntime {
  private readonly active = new Map<string, ActiveRun>();
  private readonly externalExitConfirmations = new Set<string>();
  private readonly hooks: AIHostRuntimeHooks;
  private closing = false;

  constructor(hooks: AIHostRuntimeHooks) { this.hooks = hooks; }

  state(run: AIHostRun): AIHostRuntimeState {
    const owned = this.active.get(run.runId);
    return { workspaceId: run.workspaceId, run: structuredClone(owned?.run ?? run), owned: Boolean(owned), approval: owned?.approval ? { ...owned.approval } : null };
  }

  ownedState(runId: string): AIHostRuntimeState | null {
    const active = this.active.get(runId);
    return active ? this.state(active.run) : null;
  }

  canLaunch(runId: string): boolean {
    const active = this.active.get(runId);
    return Boolean(active && !active.stopped && active.run.status !== 'stopping');
  }

  beginExternalExitConfirmation(runId: string): boolean {
    if (this.active.has(runId) || this.externalExitConfirmations.has(runId)) return false;
    this.externalExitConfirmations.add(runId);
    return true;
  }

  finishExternalExitConfirmation(runId: string): void {
    this.externalExitConfirmations.delete(runId);
  }

  async start(run: AIHostRun, created: boolean, launch: () => Promise<OwnedHostSession>): Promise<AIHostRun> {
    if (!created) return structuredClone(run);
    if (this.closing) throw new Error('应用正在关闭，不能启动宿主运行');
    if (this.externalExitConfirmations.has(run.runId)) throw new Error('该宿主运行正在确认结束，不能同时启动');
    if (this.active.has(run.runId)) return structuredClone(this.active.get(run.runId)!.run);
    if (run.status !== 'starting') throw new Error('只能启动 starting 状态的宿主运行');
    const active: ActiveRun = { run: structuredClone(run), session: null, approval: null, stopped: false, completion: null, finalization: null, updates: Promise.resolve() };
    this.active.set(run.runId, active);
    this.publish(active);
    active.completion = this.execute(active, launch);
    return structuredClone(active.run);
  }

  async stop(runId: string): Promise<AIHostRun | null> {
    const active = this.active.get(runId);
    if (!active) return null;
    active.stopped = true;
    active.approval = null;
    const stopOperation = active.session?.stop().then(() => null, error => error);
    if (active.run.status !== 'stopping') {
      try {
        await this.update(active, { status: 'stopping', message: '正在停止宿主运行' });
      } catch {
        active.run = { ...active.run, status: 'unknown', message: '服务暂时不可用，正在停止本机受管进程' };
        this.publish(active);
      }
    }
    if (stopOperation) {
      const stopError = await stopOperation;
      if (stopError) throw stopError;
    }
    return structuredClone(active.run);
  }

  async respondApproval(runId: string, approvalId: string, decision: 'allow' | 'deny' | 'cancel'): Promise<AIHostRun> {
    const active = this.active.get(runId);
    if (!active?.session || !active.approval || active.approval.approvalId !== approvalId) throw new Error('权限请求已过期或不属于当前运行');
    if (decision === 'allow' && !active.approval.canAllow) throw new Error('该请求不能批准');
    await active.session.respondApproval(approvalId, decision);
    if (active.approval?.approvalId === approvalId) {
      active.approval = null;
      if (active.run.status === 'waitingApproval' && !active.stopped) await this.update(active, { status: 'running', message: decision === 'allow' ? '用户已单次批准，宿主继续运行' : '用户已拒绝权限请求' });
    }
    this.publish(active);
    return structuredClone(active.run);
  }

  async setApproval(runId: string, approval: HostApproval): Promise<void> {
    const active = this.active.get(runId);
    if (!active || !active.session || active.stopped || active.run.status === 'stopping') throw new Error('权限请求不属于当前受管宿主进程');
    active.approval = { ...approval };
    await this.update(active, { status: 'waitingApproval', message: approval.title });
  }

  adoptUnknown(run: AIHostRun): AIHostRuntimeState {
    return { workspaceId: run.workspaceId, run: structuredClone(run), owned: false, approval: null };
  }

  async stopAll(): Promise<void> {
    const runs = [...this.active.values()];
    await Promise.allSettled(runs.map(async active => {
      await this.stop(active.run.runId);
      if (active.completion) await Promise.race([active.completion, new Promise<void>(resolve => setTimeout(resolve, 10000))]);
      if (active.finalization) await Promise.race([active.finalization, new Promise<void>(resolve => setTimeout(resolve, 10000))]);
    }));
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.stopAll();
  }

  private async execute(active: ActiveRun, launch: () => Promise<OwnedHostSession>): Promise<void> {
    try {
      const session = await launch();
      active.session = session;
      const exited = session.waitForExit();
      if (session.fault) {
        void session.fault.then(async message => {
          if (this.active.get(active.run.runId) !== active || terminalHostStatus(active.run.status)) return;
          await this.update(active, { status: 'unknown', message: message.slice(0, 4000) }).catch(() => undefined);
        });
      }
      try {
        await this.update(active, { pid: session.pid, ...(session.sessionId ? { sessionId: session.sessionId } : {}), ...(session.turnId ? { turnId: session.turnId } : {}), status: active.stopped ? 'stopping' : 'running', message: active.stopped ? '正在停止宿主运行' : '宿主已启动，等待任务结果' });
        await session.ready;
        if (session.sessionId || session.turnId) await this.update(active, { ...(session.sessionId ? { sessionId: session.sessionId } : {}), ...(session.turnId ? { turnId: session.turnId } : {}), message: '宿主会话已连接，正在处理批次' });
      } catch (error) {
        active.approval = null;
        await session.stop().catch(() => undefined);
        active.run = await this.update(active, { status: 'stopping', message: error instanceof Error ? `宿主初始化失败，正在等待退出：${error.message}` : '宿主初始化失败，正在等待退出' }).then(() => active.run).catch(() => active.run);
      }
      if (active.stopped) await session.stop().catch(() => undefined);
      const exit = await exited;
      const status = active.stopped ? 'stopped' : exit.status;
      active.approval = null;
      await active.updates;
      try {
        active.run = await this.hooks.confirmExit(active.run, { ...exit, status });
      } catch {
        await this.update(active, { status: 'unknown', message: '宿主已退出，但工作区服务暂时无法确认结束状态' }).catch(() => undefined);
        if (active.session) active.finalization = this.retryFinalization(active, { ...exit, status });
        return;
      }
      this.hooks.onState({ workspaceId: active.run.workspaceId, run: structuredClone(active.run), owned: false, approval: null });
      this.active.delete(active.run.runId);
    } catch (error) {
      if (!active.session) {
        const exit: HostExit = { status: active.stopped ? 'stopped' : 'failed', message: error instanceof Error ? error.message : '宿主启动失败', exitCode: null };
        try {
          active.run = await this.hooks.confirmExit(active.run, exit);
          this.hooks.onState({ workspaceId: active.run.workspaceId, run: structuredClone(active.run), owned: false, approval: null });
          this.active.delete(active.run.runId);
        } catch {
          await this.update(active, { status: 'unknown', message: '宿主启动失败，但工作区服务无法确认结束状态' }).catch(() => undefined);
          active.finalization = this.retryFinalization(active, exit);
        }
        return;
      }
      await this.update(active, { status: 'unknown', message: '宿主连接中断，无法确认外部进程是否已退出' }).catch(() => undefined);
    }
  }

  private async retryFinalization(active: ActiveRun, exit: HostExit): Promise<void> {
    while (this.active.get(active.run.runId) === active) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1200);
        timer.unref?.();
      });
      if (this.active.get(active.run.runId) !== active) return;
      await active.updates;
      try {
        active.run = await this.hooks.confirmExit(active.run, exit);
        this.hooks.onState({ workspaceId: active.run.workspaceId, run: structuredClone(active.run), owned: false, approval: null });
        this.active.delete(active.run.runId);
        return;
      } catch {
        await this.update(active, { status: 'unknown', message: '宿主已退出，正在等待工作区服务确认结束状态' }).catch(() => undefined);
      }
    }
  }

  private async update(active: ActiveRun, patch: Partial<Pick<AIHostRun, 'status' | 'sessionId' | 'turnId' | 'pid' | 'message'>>): Promise<void> {
    const operation = active.updates.then(async () => {
      if (terminalHostStatus(active.run.status)) return;
      if ((active.stopped || active.run.status === 'stopping') && patch.status === 'waitingApproval') return;
      active.run = await this.hooks.update(active.run, patch);
      this.publish(active);
    });
    active.updates = operation.catch(() => undefined);
    await operation;
  }

  private publish(active: ActiveRun): void { this.hooks.onState(this.state(active.run)); }
}

export function canResumeFrom(previous: AIHostRun, next: { workspaceId: string; batchId: string; host: AIHostRun['host']; sourceDirectory: string }): boolean {
  return ['succeeded', 'failed', 'stopped'].includes(previous.status)
    && previous.workspaceId === next.workspaceId
    && previous.batchId === next.batchId
    && previous.host === next.host
    && previous.sourceDirectory === next.sourceDirectory
    && Boolean(previous.sessionId);
}

export function terminalHostStatus(status: AIHostRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'stopped';
}

export function stableAIHostRunId(workspaceId: string, requestId: string): string {
  return `run-${createHash('sha256').update(`${workspaceId}\0${requestId}`).digest('hex').slice(0, 48)}`;
}

export async function createAIHostRunOnce(
  workspaceId: string,
  input: Omit<AIHostRunCreateInput, 'runId'>,
  getRun: (runId: string) => Promise<AIHostRun | null>,
  createRun: (payload: AIHostRunCreateInput) => Promise<{ run: AIHostRun; created: boolean }>,
): Promise<{ run: AIHostRun; created: boolean }> {
  const runId = stableAIHostRunId(workspaceId, input.requestId);
  const isSameRequest = (run: AIHostRun) => run.runId === runId
    && run.requestId === input.requestId
    && run.workspaceId === workspaceId
    && run.batchId === input.batchId
    && run.host === input.host
    && run.previousRunId === (input.previousRunId ?? null);
  const prior = await getRun(runId);
  if (prior) {
    if (!isSameRequest(prior)) throw new Error('该请求标识已用于不同的宿主运行');
    return { run: prior, created: false };
  }
  try {
    return await createRun({ ...input, runId });
  } catch (cause) {
    const persisted = await getRun(runId).catch(() => null);
    if (!persisted || !isSameRequest(persisted)) throw cause;
    return { run: persisted, created: false };
  }
}
