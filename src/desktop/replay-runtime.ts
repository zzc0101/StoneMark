import { replayRunPayloadSchema, replayStepResultSchema, immutableFlowSnapshot, type ReplayRun, type ReplayRunPayload, type ReplayStepResult } from '../contracts/replay-runs.js';
import { recordedFlowPayloadSchema, type RecordedFlowPayload, type RecordedStep } from '../contracts/recorded-flows.js';

export type ReplayVariables = Record<string, string>;
export type ReplayDriverResult = { message: string; actual?: ReplayStepResult['actual'] };
export type ReplayDriver = (flow: Readonly<RecordedFlowPayload>, step: RecordedStep, variables: ReplayVariables, signal: AbortSignal) => Promise<ReplayDriverResult>;
export type ReplaySaver = (payload: ReplayRunPayload, expectedVersion: number | null) => Promise<ReplayRun>;
export type ReplayReader = (runId: string) => Promise<ReplayRun>;
export type ReplayFailureCapture = (step: RecordedStep, actual?: ReplayStepResult['actual']) => Promise<string | undefined>;
export type ReplayRuntimeState = (ReplayRunPayload & { version?: number; createdAt?: string; updatedAt?: string }) | null;

const variableKey = /^\p{L}[\p{L}\p{N}_.-]{0,63}$/u;
const variablePattern = /\{\{([^{}]*)\}\}/g;
const secretTarget = /password|passwd|口令|密码/i;
const variableNameRule = '名称需以 Unicode 字母开头，后续可用 Unicode 字母、数字、点、下划线或连字符，最多 64 个字符';

export function validateReplayVariables(flowInput: RecordedFlowPayload, input: unknown): ReplayVariables {
  const flow = recordedFlowPayloadSchema.parse(flowInput);
  if (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input))) throw new Error('流程变量必须是名称和值的对象');
  const values = (input ?? {}) as Record<string, unknown>;
  const keys = Object.keys(values);
  if (keys.length > 40) throw new Error('流程变量最多 40 项');
  const variables: ReplayVariables = {};
  for (const [key, value] of Object.entries(values)) {
    if (!variableKey.test(key)) throw new Error(`流程变量名称格式无效（${variableNameRule}）：${key.slice(0, 64)}`);
    if (typeof value !== 'string' || value.length > 4000) throw new Error(`流程变量值格式无效：${key.slice(0, 64)}`);
    variables[key] = value;
  }
  const missing = new Map<string, Set<string>>();
  flow.steps.forEach((step, index) => {
    if ((step.kind === 'fill' || step.kind === 'select') && secretTarget.test(`${step.target ?? ''} ${step.locator?.name ?? ''}`)) {
      throw new Error(`步骤 ${index + 1} 指向敏感字段，不能回放填写`);
    }
    const fields = [step.value, step.expected?.text, step.expected?.value].filter((value): value is string => typeof value === 'string');
    for (const raw of fields) {
      for (const match of raw.matchAll(variablePattern)) {
        const name = match[1]!.trim();
        if (!variableKey.test(name)) throw new Error(`步骤 ${index + 1} 的模板变量名称格式无效（${variableNameRule}）：{{${name.slice(0, 64)}}}`);
        if (!Object.hasOwn(variables, name)) {
          const steps = missing.get(name) ?? new Set<string>();
          steps.add(String(index + 1));
          missing.set(name, steps);
        }
      }
    }
  });
  if (missing.size) {
    const details = [...missing].map(([name, steps]) => `{{${name}}}（步骤 ${[...steps].join('、')}）`).join('，');
    throw new Error(`缺少流程变量：${details}`);
  }
  return variables;
}

export function resolveReplayValue(value: string, variables: ReplayVariables): string {
  return value.replace(variablePattern, (_token, name: string) => variables[name.trim()] ?? '');
}

type EngineSession = {
  payload: ReplayRunPayload;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
  save: ReplaySaver;
  read?: ReplayReader;
  drive: ReplayDriver;
  capture: ReplayFailureCapture;
  variables: ReplayVariables;
  controller: AbortController | null;
  operation: Promise<void> | null;
  persistQueue: Promise<void>;
  savingCount: number;
  pending?: { payload: ReplayRunPayload; expectedVersion: number | null };
  stopRequested: boolean;
  lastError?: string;
};

export class ReplayRuntime {
  private session: EngineSession | null = null;
  private readonly onState: (state: ReplayRuntimeState, error?: string) => void;

  constructor(onState: (state: ReplayRuntimeState, error?: string) => void) { this.onState = onState; }

  get state(): ReplayRuntimeState {
    const session = this.session;
    if (!session) return null;
    return { ...structuredClone(session.payload), ...(session.version === undefined ? {} : { version: session.version }), ...(session.createdAt ? { createdAt: session.createdAt } : {}), ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}) };
  }

  private publish(): void { this.onState(this.state, this.session?.lastError); }

  async start(input: ReplayRunPayload, save: ReplaySaver, drive: ReplayDriver, capture: ReplayFailureCapture, variables: ReplayVariables = {}, read?: ReplayReader): Promise<ReplayRuntimeState> {
    if (this.session && (this.session.payload.status === 'running' || this.session.payload.status === 'paused' || this.session.savingCount > 0 || this.session.operation)) throw new Error('请先结束并保存当前回放');
    const parsed = replayRunPayloadSchema.parse(input);
    this.session = {
      payload: this.freezePayload(parsed), save, read, drive, capture, variables: { ...variables }, controller: null,
      operation: null, persistQueue: Promise.resolve(), savingCount: 0, stopRequested: false,
    };
    this.publish();
    const session = this.session;
    try {
      await this.persist(session);
    } catch (error) {
      session.lastError = `回放记录暂未保存：${messageOf(error)}`;
      if (session.payload.status === 'running') session.payload = this.update(session.payload, { status: 'paused' });
      this.publish();
      return this.state;
    }
    return this.state;
  }

  async next(): Promise<ReplayRuntimeState> {
    const session = this.requireSession();
    if (session.savingCount > 0) throw new Error('回放步骤仍在保存，请稍后继续');
    if (session.payload.mode !== 'step' || session.payload.status !== 'paused') throw new Error('单步回放当前不可继续');
    await this.startOperation(session, true);
    return this.state;
  }

  async run(): Promise<ReplayRuntimeState> {
    const session = this.requireSession();
    if (session.savingCount > 0) throw new Error('回放步骤仍在保存，请稍后继续');
    if (session.payload.status !== 'paused') return this.state;
    await this.startOperation(session, false);
    return this.state;
  }

  async stop(): Promise<ReplayRuntimeState> {
    const session = this.session;
    if (!session || isTerminal(session.payload.status)) return this.state;
    session.stopRequested = true;
    session.controller?.abort();
    if (session.operation) await session.operation;
    if (this.session !== session || isTerminal(session.payload.status)) return this.state;
    const index = session.payload.nextStepIndex;
    const step = session.payload.flow.steps[index];
    if (!step) {
      session.payload = this.update(session.payload, { status: 'passed', finishedAt: new Date().toISOString(), error: null });
    } else {
      const now = new Date().toISOString();
      const result = replayStepResultSchema.parse({ stepId: step.stepId, index, status: 'stopped', startedAt: now, durationMs: 0, message: '用户停止回放，当前步骤未执行' });
      session.payload = this.update(session.payload, { status: 'stopped', finishedAt: now, nextStepIndex: index + 1, results: [...session.payload.results, result], error: null });
    }
    try { await this.persist(session); } catch (error) { session.lastError = `停止结果暂未保存：${messageOf(error)}`; }
    this.publish();
    return this.state;
  }

  async failStart(message: string): Promise<ReplayRuntimeState> {
    const session = this.requireSession();
    const step = session.payload.flow.steps[0];
    if (!step) throw new Error('流程没有可回放步骤');
    const now = new Date().toISOString();
    const result = replayStepResultSchema.parse({ stepId: step.stepId, index: 0, status: 'failed', startedAt: now, durationMs: 0, message: `无法加载回放页面：${message}` });
    session.payload = this.update(session.payload, { status: 'failed', finishedAt: now, nextStepIndex: 1, results: [result], error: `无法加载回放页面：${message}` });
    try { await this.persist(session); } catch (error) { session.lastError = `回放启动失败，记录暂未保存：${messageOf(error)}`; }
    this.publish();
    return this.state;
  }

  private requireSession(): EngineSession {
    if (!this.session) throw new Error('当前没有回放运行');
    return this.session;
  }

  private async startOperation(session: EngineSession, oneStep: boolean): Promise<void> {
    if (session.operation) return session.operation;
    if (isTerminal(session.payload.status)) return;
    session.stopRequested = false;
    session.controller = new AbortController();
    session.payload = this.update(session.payload, { status: 'running', finishedAt: null, error: null });
    session.lastError = undefined;
    this.publish();
    const operation = this.execute(session, oneStep).finally(() => {
      if (session.operation === operation) session.operation = null;
      session.controller = null;
    });
    session.operation = operation;
    await operation;
  }

  private async execute(session: EngineSession, oneStep: boolean): Promise<void> {
    try { await this.persist(session); }
    catch (error) {
      session.payload = this.update(session.payload, { status: 'paused' });
      session.lastError = `回放记录保存失败，已暂停并保留当前数据：${messageOf(error)}`;
      this.publish();
      return;
    }
    let executed = 0;
    while (session.payload.nextStepIndex < session.payload.flow.steps.length && !session.stopRequested) {
      const outcome = await this.executeStep(session, session.payload.nextStepIndex);
      if (outcome !== 'passed') return;
      executed += 1;
      if (oneStep && executed === 1) {
        if (session.payload.nextStepIndex >= session.payload.flow.steps.length) {
          session.payload = this.update(session.payload, { status: 'passed', finishedAt: new Date().toISOString(), error: null });
        } else session.payload = this.update(session.payload, { status: 'paused' });
        try { await this.persist(session); } catch (error) { session.lastError = `回放记录保存失败，已保留当前步骤：${messageOf(error)}`; }
        this.publish();
        return;
      }
    }
    if (session.stopRequested && !isTerminal(session.payload.status)) {
      const step = session.payload.flow.steps[session.payload.nextStepIndex];
      if (step) {
        const now = new Date().toISOString();
        const stopped = replayStepResultSchema.parse({ stepId: step.stepId, index: session.payload.nextStepIndex, status: 'stopped', startedAt: now, durationMs: 0, message: '用户停止回放，当前步骤未执行' });
        session.payload = this.update(session.payload, { status: 'stopped', finishedAt: now, nextStepIndex: session.payload.nextStepIndex + 1, results: [...session.payload.results, stopped], error: null });
      }
      try { await this.persist(session); } catch (error) { session.lastError = `停止结果暂未保存：${messageOf(error)}`; }
      this.publish();
      return;
    }
    if (session.payload.nextStepIndex >= session.payload.flow.steps.length && !isTerminal(session.payload.status)) {
      session.payload = this.update(session.payload, { status: 'passed', finishedAt: new Date().toISOString(), error: null });
      try { await this.persist(session); } catch (error) { session.lastError = `回放结果保存失败：${messageOf(error)}`; }
      this.publish();
    }
  }

  private async executeStep(session: EngineSession, index: number): Promise<'passed' | 'failed' | 'stopped'> {
    const step = session.payload.flow.steps[index]!;
    const started = Date.now();
    const startedAt = new Date(started).toISOString();
    try {
      const actual = await session.drive(session.payload.flow, step, session.variables, session.controller!.signal);
      if (session.stopRequested || session.controller!.signal.aborted) throw new DOMException('回放已停止', 'AbortError');
      const result = replayStepResultSchema.parse({ stepId: step.stepId, index, status: 'passed', startedAt, durationMs: Date.now() - started, message: actual.message, ...(actual.actual ? { actual: actual.actual } : {}) });
      session.payload = this.update(session.payload, { nextStepIndex: index + 1, results: [...session.payload.results, result] });
      try { await this.persist(session); } catch (error) {
        session.payload = this.update(session.payload, { status: 'paused' });
        session.lastError = `回放记录保存失败，已暂停并保留当前数据：${messageOf(error)}`;
        this.publish();
        return 'failed';
      }
      this.publish();
      return 'passed';
    } catch (error) {
      const stopped = session.stopRequested || session.controller?.signal.aborted;
      const message = stopped ? '用户停止回放，当前步骤已中止' : messageOf(error);
      const evidenceId = stopped ? undefined : await session.capture(step, error instanceof ReplayStepError ? error.actual : undefined).catch(() => undefined);
      const result = replayStepResultSchema.parse({ stepId: step.stepId, index, status: stopped ? 'stopped' : 'failed', startedAt, durationMs: Date.now() - started, message, ...(error instanceof ReplayStepError && error.actual ? { actual: error.actual } : {}), ...(evidenceId ? { evidenceId } : {}) });
      if (stopped) session.payload = this.update(session.payload, { status: 'stopped', finishedAt: new Date().toISOString(), nextStepIndex: index + 1, results: [...session.payload.results, result], error: null });
      else session.payload = this.update(session.payload, { status: 'failed', finishedAt: new Date().toISOString(), nextStepIndex: index + 1, results: [...session.payload.results, result], error: message });
      try { await this.persist(session); } catch (saveError) { session.lastError = `回放已停止，但结果暂未保存：${messageOf(saveError)}`; }
      this.publish();
      return stopped ? 'stopped' : 'failed';
    }
  }

  private async persist(session: EngineSession): Promise<void> {
    const snapshot = structuredClone(session.payload);
    session.savingCount += 1;
    const task = session.persistQueue.catch(() => undefined).then(async () => {
      const pending = session.pending;
      if (pending) {
        await this.resolvePending(session, pending);
        if (sameRunPayload(snapshot, pending.payload)) return;
      }
      await this.saveSnapshot(session, snapshot, session.version ?? null);
    });
    session.persistQueue = task.then(() => undefined, () => undefined);
    try { await task; }
    finally { session.savingCount = Math.max(0, session.savingCount - 1); }
  }

  private async saveSnapshot(session: EngineSession, snapshot: ReplayRunPayload, expectedVersion: number | null): Promise<void> {
    session.pending = { payload: structuredClone(snapshot), expectedVersion };
    try {
      const result = await session.save(snapshot, expectedVersion);
      this.acceptSaved(session, result, snapshot);
    } catch (error) {
      if (session.read) {
        try {
          const current = await session.read(snapshot.runId);
          if (sameRunPayload(payloadOnly(current), snapshot)) {
            this.acceptSaved(session, current, snapshot);
            return;
          }
        } catch { /* 无法确认提交结果时保留待确认快照，后续只重试/核对同一份内容 */ }
      }
      throw error;
    }
  }

  private async resolvePending(session: EngineSession, pending: NonNullable<EngineSession['pending']>): Promise<void> {
    if (session.read) {
      try {
        const current = await session.read(pending.payload.runId);
        if (sameRunPayload(payloadOnly(current), pending.payload)) {
          this.acceptSaved(session, current, pending.payload);
          return;
        }
        if (current.version !== pending.expectedVersion) throw new Error('回放记录版本已变化，已保留未确认步骤');
      } catch (error) {
        if (error instanceof Error && error.message.includes('版本已变化')) throw error;
        // 首次提交未创建时会返回 NOT_FOUND；使用同一份待确认内容和相同版本继续尝试。
      }
    }
    try {
      const result = await session.save(structuredClone(pending.payload), pending.expectedVersion);
      this.acceptSaved(session, result, pending.payload);
    } catch (error) {
      if (session.read) {
        try {
          const current = await session.read(pending.payload.runId);
          if (sameRunPayload(payloadOnly(current), pending.payload)) {
            this.acceptSaved(session, current, pending.payload);
            return;
          }
        } catch { /* 保留 pending，等待后续再次核对 */ }
      }
      throw error;
    }
  }

  private acceptSaved(session: EngineSession, result: ReplayRun, snapshot: ReplayRunPayload): void {
    if (result.runId !== snapshot.runId || result.workspaceId !== snapshot.workspaceId) throw new Error('回放记录归属不匹配');
    session.version = result.version;
    session.createdAt = result.createdAt;
    session.updatedAt = result.updatedAt;
    if (session.pending && sameRunPayload(session.pending.payload, snapshot)) session.pending = undefined;
    session.lastError = undefined;
  }

  private update(payload: ReplayRunPayload, patch: Partial<ReplayRunPayload>): ReplayRunPayload {
    return this.freezePayload(replayRunPayloadSchema.parse({ ...payload, ...patch }));
  }

  private freezePayload(payload: ReplayRunPayload): ReplayRunPayload {
    const parsed = replayRunPayloadSchema.parse(payload);
    const flow = immutableFlowSnapshot(parsed.flow);
    return { ...parsed, flow: flow as RecordedFlowPayload };
  }
}

export class ReplayStepError extends Error {
  readonly actual?: ReplayStepResult['actual'];
  readonly retryable: boolean;
  constructor(message: string, actual?: ReplayStepResult['actual'], retryable = false) { super(message); this.name = 'ReplayStepError'; this.actual = actual; this.retryable = retryable; }
}

function isTerminal(status: ReplayRunPayload['status']): boolean { return status === 'passed' || status === 'failed' || status === 'stopped'; }
function messageOf(error: unknown): string { return error instanceof Error ? error.message.slice(0, 4000) : '未知回放错误'; }
function payloadOnly(run: ReplayRun): ReplayRunPayload {
  const { version: _version, createdAt: _createdAt, updatedAt: _updatedAt, ...payload } = run;
  return payload;
}
function sameRunPayload(left: ReplayRunPayload, right: ReplayRunPayload): boolean { return JSON.stringify(left) === JSON.stringify(right); }
