import { z } from 'zod';
import { idSchema, pathSchema } from '../contracts/index.js';
import { recordedFlowPayloadSchema, recordedStepSchema, type RecordedFlow, type RecordedFlowPayload, type RecordedStep } from '../contracts/recorded-flows.js';

const locatorSchema = z.object({
  kind: z.literal('element'), stonemarkId: idSchema.optional(), scope: idSchema.optional(),
  role: z.string().max(80).optional(), name: z.string().max(200).optional(), tag: z.string().max(32).optional(),
}).strict();

export const recordingEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), path: pathSchema, locator: locatorSchema.optional() }).strict(),
  z.object({ type: z.literal('fill'), path: pathSchema, locator: locatorSchema.optional(), value: z.literal('示例输入') }).strict(),
  z.object({ type: z.literal('select'), path: pathSchema, locator: locatorSchema.optional(), value: z.string().trim().min(1).max(200) }).strict(),
  z.object({ type: z.literal('toggle'), path: pathSchema, locator: locatorSchema.optional(), value: z.enum(['true', 'false']) }).strict(),
  z.object({ type: z.literal('scroll'), path: pathSchema, x: z.number().finite().min(0).max(10_000_000), y: z.number().finite().min(0).max(10_000_000) }).strict(),
]);

export type RecordingEvent = z.infer<typeof recordingEventSchema>;

export type RecordingState = {
  status: 'idle' | 'recording' | 'paused' | 'stopped';
  flow: (RecordedFlowPayload & { version?: number; createdAt?: string; updatedAt?: string }) | null;
  elapsedMs: number;
  pauseReason?: 'user' | 'annotation';
  error?: string;
};

export type RecordingStart = {
  flowId: string;
  workspaceId: string;
  revisionId: string;
  entryPageId: string;
  scenarioId: string | null;
  pageId: string;
  viewport: { width: number; height: number; scale: number };
  startMode: 'entry' | 'current';
};

export function createRecordingPayload(input: RecordingStart): RecordedFlowPayload {
  const { pageId: _pageId, ...flowInput } = input;
  return recordedFlowPayloadSchema.parse({
    ...flowInput,
    name: '未命名流程',
    reconstructible: input.startMode === 'entry',
    status: 'draft',
    durationMs: 0,
    steps: [],
  });
}

export function activeElapsedMs(startedAt: number, pausedTotalMs: number, pausedAt: number | null, now = Date.now()): number {
  return Math.max(0, Math.min(14_400_000, now - startedAt - pausedTotalMs - (pausedAt === null ? 0 : now - pausedAt)));
}

export function makeRecordedStep(input: {
  stepId: string;
  offsetMs: number;
  pageId: string;
  event: RecordingEvent;
}): RecordedStep {
  const base = { stepId: idSchema.parse(input.stepId), offsetMs: input.offsetMs, pageId: idSchema.parse(input.pageId) };
  const event = recordingEventSchema.parse(input.event);
  let step: unknown;
  if (event.type === 'click') step = { ...base, kind: 'click', ...(event.locator ? { locator: event.locator } : {}), ...(event.locator?.stonemarkId ? { target: event.locator.stonemarkId } : {}) };
  else if (event.type === 'fill') step = { ...base, kind: 'fill', value: event.value, ...(event.locator ? { locator: event.locator } : {}), ...(event.locator?.stonemarkId ? { target: event.locator.stonemarkId } : {}) };
  else if (event.type === 'select') step = { ...base, kind: 'select', value: event.value, ...(event.locator ? { locator: event.locator } : {}), ...(event.locator?.stonemarkId ? { target: event.locator.stonemarkId } : {}) };
  else if (event.type === 'toggle') step = { ...base, kind: 'fill', value: event.value, ...(event.locator ? { locator: event.locator } : {}), ...(event.locator?.stonemarkId ? { target: event.locator.stonemarkId } : {}) };
  else step = { ...base, kind: 'scroll', value: `${Math.round(event.x)},${Math.round(event.y)}` };
  return recordedStepSchema.parse(step);
}

export function withStep(flow: RecordedFlowPayload, step: RecordedStep): RecordedFlowPayload {
  const next = recordedFlowPayloadSchema.parse({ ...flow, durationMs: Math.max(flow.durationMs, step.offsetMs), steps: [...flow.steps, step] });
  if (next.steps.length > 2000) throw new Error('录制步骤已达到 2000 条上限，请停止录制并保存');
  return next;
}

export function safeNavigationValue(destination: string, origin: string): { pagePath: string; value: string } | null {
  try {
    const url = new URL(destination);
    if (url.origin !== new URL(origin).origin) return null;
    const value = `${url.search}${url.hash}`;
    let decoded = value;
    try { decoded = decodeURIComponent(value); } catch { return null; }
    const credentialKey = /(?:^|[?&#])(?:ticket|access[_-]?token|refresh[_-]?token|auth(?:orization)?|session(?:id|key|token)?|password|secret|credential)(?:=|&|$)/i;
    if (value.length > 2000 || credentialKey.test(decoded)) return null;
    return { pagePath: decodeURIComponent(url.pathname.replace(/^\//, '')), value };
  } catch {
    return null;
  }
}

export function makeNavigationStep(input: { stepId: string; offsetMs: number; pageId: string; value: string }): RecordedStep {
  return recordedStepSchema.parse({ stepId: idSchema.parse(input.stepId), offsetMs: input.offsetMs, pageId: idSchema.parse(input.pageId), kind: 'navigate', value: input.value });
}

type RecordingSession = {
  payload: RecordedFlowPayload;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
  workspaceId: string;
  startedAt: number;
  pausedTotalMs: number;
  pausedAt: number | null;
  status: RecordingState['status'];
  pauseReason?: 'user' | 'annotation';
  error?: string;
  save: (flow: RecordedFlowPayload, expectedVersion: number | null) => Promise<RecordedFlow>;
  queue: Promise<void>;
};

export class RecordingRuntime {
  private session: RecordingSession | null = null;
  private onState: (state: RecordingState) => void;

  constructor(onState: (state: RecordingState) => void) {
    this.onState = onState;
  }

  get state(): RecordingState {
    const session = this.session;
    if (!session) return { status: 'idle', flow: null, elapsedMs: 0 };
    return {
      status: session.status,
      flow: { ...session.payload, ...(session.version === undefined ? {} : { version: session.version }), ...(session.createdAt ? { createdAt: session.createdAt } : {}), ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}) },
      elapsedMs: activeElapsedMs(session.startedAt, session.pausedTotalMs, session.pausedAt),
      ...(session.pauseReason ? { pauseReason: session.pauseReason } : {}),
      ...(session.error ? { error: session.error } : {}),
    };
  }

  private publish(): void { this.onState(this.state); }

  async start(payload: RecordedFlowPayload, workspaceId: string, save: RecordingSession['save']): Promise<RecordingState> {
    if (this.session && (this.session.status === 'recording' || this.session.status === 'paused')) throw new Error('请先停止当前录制');
    const session: RecordingSession = {
      payload: recordedFlowPayloadSchema.parse(payload), workspaceId, startedAt: Date.now(), pausedTotalMs: 0,
      pausedAt: null, status: 'recording', save, queue: Promise.resolve(),
    };
    this.session = session;
    this.publish();
    try { await this.checkpoint(session, session.payload); } catch { /* 保留内存中的空流程并把自动保存错误返回给界面 */ }
    return this.state;
  }

  record(step: RecordedStep): void {
    const session = this.session;
    if (!session || session.status !== 'recording') return;
    try {
      session.payload = withStep(session.payload, recordedStepSchema.parse(step));
      this.publish();
      this.enqueue(session, session.payload);
    } catch (error) {
      this.pauseWithError(session, error instanceof Error ? error.message : '录制步骤无效');
    }
  }

  recordNavigation(step: RecordedStep): void { this.record(step); }

  pause(reason: 'user' | 'annotation'): boolean {
    const session = this.session;
    if (!session || session.status !== 'recording') return false;
    session.status = 'paused';
    session.pauseReason = reason;
    session.pausedAt = Date.now();
    this.publish();
    return true;
  }

  resume(): RecordingState {
    const session = this.session;
    if (!session || session.status !== 'paused') return this.state;
    if (session.error) {
      void this.flushAndResume(session);
      return this.state;
    }
    this.resumeSession(session);
    return this.state;
  }

  resumeAfterAnnotation(pausedByEditor: boolean): void {
    const session = this.session;
    if (!pausedByEditor || !session || session.status !== 'paused' || session.pauseReason !== 'annotation' || session.error) return;
    this.resumeSession(session);
  }

  private resumeSession(session: RecordingSession): void {
    if (session.pausedAt !== null) session.pausedTotalMs += Date.now() - session.pausedAt;
    session.pausedAt = null;
    session.pauseReason = undefined;
    session.status = 'recording';
    this.publish();
  }

  private async flushAndResume(session: RecordingSession): Promise<void> {
    try {
      await session.queue;
      await this.checkpoint(session, session.payload);
      if (this.session === session) {
        session.error = undefined;
        this.resumeSession(session);
      }
    } catch { /* checkpoint 已将错误写入状态 */ }
  }

  async stop(): Promise<RecordingState> {
    const session = this.session;
    if (!session) return this.state;
    if (session.status === 'recording') {
      session.pausedAt = Date.now();
      session.status = 'paused';
      session.pauseReason = 'user';
    }
    session.payload = recordedFlowPayloadSchema.parse({ ...session.payload, durationMs: activeElapsedMs(session.startedAt, session.pausedTotalMs, session.pausedAt) });
    try {
      await session.queue;
      await this.checkpoint(session, session.payload);
      if (this.session === session) {
        session.status = 'stopped';
        session.pauseReason = undefined;
        session.error = undefined;
      }
    } catch { /* 保留已落盘步骤与内存中的剩余步骤，等待恢复重试 */ }
    this.publish();
    return this.state;
  }

  associateEvidence(pageId: string | null, evidenceId: string): void {
    const session = this.session;
    if (!session || (session.status !== 'recording' && session.status !== 'paused')) return;
    const current = activeElapsedMs(session.startedAt, session.pausedTotalMs, session.pausedAt);
    const candidates = session.payload.steps.map((step, index) => ({ step, index })).filter(({ step }) => !pageId || step.pageId === pageId);
    candidates.sort((a, b) => Math.abs(current - a.step.offsetMs) - Math.abs(current - b.step.offsetMs));
    const match = candidates[0];
    if (!match || Math.abs(current - match.step.offsetMs) > 60_000) return;
    const steps = session.payload.steps.slice();
    const selected = steps[match.index]!;
    const evidenceIds = [...new Set([...(selected.evidenceIds ?? []), evidenceId])].slice(0, 32);
    steps[match.index] = recordedStepSchema.parse({ ...selected, evidenceIds });
    session.payload = recordedFlowPayloadSchema.parse({ ...session.payload, steps });
    this.publish();
    this.enqueue(session, session.payload);
  }

  updateSaved(flow: RecordedFlow): void {
    const session = this.session;
    if (!session || session.payload.flowId !== flow.flowId || session.workspaceId !== flow.workspaceId) return;
    const { version, createdAt, updatedAt, ...payload } = flow;
    session.payload = recordedFlowPayloadSchema.parse(payload);
    session.version = flow.version;
    session.createdAt = createdAt;
    session.updatedAt = updatedAt;
    this.publish();
  }

  invalidateWorkspace(workspaceId: string): void {
    const session = this.session;
    if (session && session.workspaceId !== workspaceId) {
      this.session = null;
      this.publish();
    }
  }

  private enqueue(session: RecordingSession, payload: RecordedFlowPayload): void {
    const snapshot = recordedFlowPayloadSchema.parse(payload);
    session.queue = session.queue.catch(() => undefined).then(() => this.checkpoint(session, snapshot)).catch((error: unknown) => {
      this.pauseWithError(session, error instanceof Error ? error.message : '录制自动保存失败');
    });
  }

  private async checkpoint(session: RecordingSession, payload: RecordedFlowPayload): Promise<void> {
    try {
      const saved = await session.save(payload, session.version ?? null);
      if (this.session !== session) return;
      if (saved.workspaceId !== session.workspaceId || saved.flowId !== session.payload.flowId) throw new Error('自动保存返回的流程归属不匹配');
      session.version = saved.version;
      session.createdAt = saved.createdAt;
      session.updatedAt = saved.updatedAt;
      session.error = undefined;
      this.publish();
    } catch (error) {
      this.pauseWithError(session, error instanceof Error ? error.message : '录制自动保存失败');
      throw error;
    }
  }

  private pauseWithError(session: RecordingSession, message: string): void {
    if (this.session !== session) return;
    if (session.status === 'recording') {
      session.status = 'paused';
      session.pauseReason = 'user';
      session.pausedAt = Date.now();
    }
    session.error = `录制已暂停，数据保留在当前会话：${message}`;
    this.publish();
  }
}
