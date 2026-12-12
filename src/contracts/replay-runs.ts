import { z } from 'zod';
import { idSchema } from './index.js';
import { recordedFlowPayloadSchema, type RecordedFlowPayload } from './recorded-flows.js';

export const replayStepResultSchema = z.object({
  stepId: idSchema,
  index: z.number().int().min(0).max(1999),
  status: z.enum(['passed', 'failed', 'stopped']),
  startedAt: z.string().datetime(),
  durationMs: z.number().int().min(0).max(14_400_000),
  message: z.string().max(4000),
  actual: z.object({
    pageId: idSchema.optional(),
    visible: z.boolean().optional(),
    text: z.string().max(4000).optional(),
    value: z.string().max(4000).optional(),
  }).strict().optional(),
  evidenceId: idSchema.optional(),
}).strict();

export type ReplayStepResult = z.infer<typeof replayStepResultSchema>;

export const replayRunPayloadSchema = z.object({
  runId: idSchema,
  workspaceId: idSchema,
  flow: recordedFlowPayloadSchema,
  flowVersion: z.number().int().min(1),
  sourceBatchId: idSchema.optional(),
  revisionId: idSchema,
  mode: z.enum(['all', 'step']),
  status: z.enum(['running', 'paused', 'passed', 'failed', 'stopped']),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  nextStepIndex: z.number().int().min(0).max(2000),
  results: z.array(replayStepResultSchema).max(2000),
  error: z.string().max(4000).nullable(),
}).strict().superRefine((run, context) => {
  if (run.workspaceId !== run.flow.workspaceId) context.addIssue({ code: 'custom', path: ['workspaceId'], message: '回放运行与流程工作区不一致' });
  if (run.flow.status !== 'saved') context.addIssue({ code: 'custom', path: ['flow', 'status'], message: '回放只能使用已保存流程' });
  if (run.results.length !== run.nextStepIndex) context.addIssue({ code: 'custom', path: ['nextStepIndex'], message: '回放结果必须与下一步骤索引形成连续前缀' });
  for (const [index, result] of run.results.entries()) {
    if (result.index !== index) context.addIssue({ code: 'custom', path: ['results', index, 'index'], message: '回放结果索引必须连续' });
    if (run.flow.steps[index]?.stepId !== result.stepId) context.addIssue({ code: 'custom', path: ['results', index, 'stepId'], message: '回放结果必须对应流程中的同序步骤' });
  }
  const terminal = run.status === 'passed' || run.status === 'failed' || run.status === 'stopped';
  if (terminal !== (run.finishedAt !== null)) context.addIssue({ code: 'custom', path: ['finishedAt'], message: '结束时间必须与回放终态一致' });
  if (run.status === 'passed' && (run.nextStepIndex !== run.flow.steps.length || run.results.some((result) => result.status !== 'passed') || run.error !== null)) {
    context.addIssue({ code: 'custom', path: ['status'], message: '通过状态必须包含全部通过步骤且无错误' });
  }
  if (run.status === 'failed' && (!run.error || run.results.length === 0 || run.results.at(-1)?.status !== 'failed' || run.results.slice(0, -1).some((result) => result.status !== 'passed'))) {
    context.addIssue({ code: 'custom', path: ['status'], message: '失败状态必须以失败步骤结束，之前步骤均已通过' });
  }
  if (run.status === 'stopped' && (run.error !== null || run.results.length === 0 || run.results.at(-1)?.status !== 'stopped' || run.results.slice(0, -1).some((result) => result.status !== 'passed'))) {
    context.addIssue({ code: 'custom', path: ['status'], message: '停止状态必须以停止步骤结束，之前步骤均已通过' });
  }
  if ((run.status === 'running' || run.status === 'paused') && run.error !== null) {
    context.addIssue({ code: 'custom', path: ['error'], message: '运行中或暂停的流程不应带终态错误' });
  }
  if (run.status !== 'failed' && run.error !== null) context.addIssue({ code: 'custom', path: ['error'], message: '仅失败运行可保存错误说明' });
  if ((run.status === 'running' || run.status === 'paused') && run.results.some((result) => result.status !== 'passed')) {
    context.addIssue({ code: 'custom', path: ['results'], message: '运行中和暂停状态只能包含已通过步骤' });
  }
});

export type ReplayRunPayload = z.infer<typeof replayRunPayloadSchema>;
export type ReplayRun = ReplayRunPayload & { version: number; createdAt: string; updatedAt: string };
export type ReplayRunPage = { items: ReplayRun[]; nextOffset: number | null };

export function immutableFlowSnapshot(flow: RecordedFlowPayload): Readonly<RecordedFlowPayload> {
  const snapshot = structuredClone(recordedFlowPayloadSchema.parse(flow));
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
  };
  freeze(snapshot);
  return snapshot;
}
