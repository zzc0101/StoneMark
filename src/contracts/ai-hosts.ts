import { z } from 'zod';
import { idSchema } from './index.js';
import { feedbackHostSchema, type FeedbackHost } from './review-feedback.js';

export const aiHostConfigurationPayloadSchema = z.object({
  host: feedbackHostSchema,
  command: z.string().trim().min(1).max(1024).nullable(),
  args: z.array(z.string().max(2048)).max(64),
  provider: z.string().trim().min(1).max(120).nullable(),
  model: z.string().trim().min(1).max(120).nullable(),
}).strict().superRefine((value, context) => {
  if (value.command?.includes('\0')) {
    context.addIssue({ code: 'custom', path: ['command'], message: '启动命令格式无效' });
  }
  if (value.args.some(argument => argument.includes('\0'))) {
    context.addIssue({ code: 'custom', path: ['args'], message: '启动参数格式无效' });
  }
});

export type AIHostConfigurationPayload = z.infer<typeof aiHostConfigurationPayloadSchema>;
export const aiHostConfigurationSchema = aiHostConfigurationPayloadSchema.safeExtend({
  version: z.number().int().positive(),
  updatedAt: z.string().datetime(),
});
export type AIHostConfiguration = z.infer<typeof aiHostConfigurationSchema>;

export const aiHostRunStatusSchema = z.enum([
  'starting',
  'running',
  'waitingApproval',
  'stopping',
  'unknown',
  'succeeded',
  'failed',
  'stopped',
]);
export type AIHostRunStatus = z.infer<typeof aiHostRunStatusSchema>;
const aiHostRunExitConfirmationSchema = z.object({
  status: z.enum(['succeeded', 'failed', 'stopped']),
  message: z.string().max(4000),
  exitCode: z.number().int().nullable(),
}).strict();
export const aiHostRunPayloadSchema = z.object({
  runId: idSchema,
  requestId: idSchema,
  workspaceId: idSchema,
  batchId: idSchema,
  host: feedbackHostSchema,
  sourceDirectory: z.string().trim().min(1).max(4096),
  claimRequestId: idSchema,
  previousRunId: idSchema.nullable(),
  sessionId: z.string().trim().min(1).max(512).nullable(),
  turnId: z.string().trim().min(1).max(512).nullable(),
  pid: z.number().int().positive().nullable(),
  status: aiHostRunStatusSchema,
  message: z.string().max(4000),
  exitCode: z.number().int().nullable(),
  exitConfirmation: aiHostRunExitConfirmationSchema.optional(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
}).strict().superRefine((value, context) => {
  const terminal = ['succeeded', 'failed', 'stopped'].includes(value.status);
  if (terminal !== (value.finishedAt !== null)) {
    context.addIssue({ code: 'custom', path: ['finishedAt'], message: '运行结束时间与状态不匹配' });
  }
});
export type AIHostRunPayload = z.infer<typeof aiHostRunPayloadSchema>;
export const aiHostRunSchema = aiHostRunPayloadSchema.safeExtend({
  version: z.number().int().positive(),
  updatedAt: z.string().datetime(),
});
export type AIHostRun = z.infer<typeof aiHostRunSchema>;

export const aiHostRunCreateInputSchema = z.object({
  runId: idSchema,
  requestId: idSchema,
  batchId: idSchema,
  host: feedbackHostSchema,
  sourceDirectory: z.string().trim().min(1).max(4096),
  previousRunId: idSchema.nullable().optional(),
}).strict();
export type AIHostRunCreateInput = z.infer<typeof aiHostRunCreateInputSchema>;

const nonterminalRunStatusSchema = aiHostRunStatusSchema.exclude(['succeeded', 'failed', 'stopped']);
export const aiHostRunUpdateInputSchema = z.object({
  runId: idSchema,
  expectedVersion: z.number().int().positive(),
  patch: z.object({
    status: nonterminalRunStatusSchema.optional(),
    sessionId: z.string().trim().min(1).max(512).nullable().optional(),
    turnId: z.string().trim().min(1).max(512).nullable().optional(),
    pid: z.number().int().positive().nullable().optional(),
    message: z.string().max(4000).optional(),
  }).strict().refine(value => Object.keys(value).length > 0, '运行更新至少需要一个字段'),
}).strict();
export type AIHostRunUpdateInput = z.infer<typeof aiHostRunUpdateInputSchema>;

export const aiHostRunConfirmExitInputSchema = z.object({
  runId: idSchema,
  expectedVersion: z.number().int().positive(),
  status: z.enum(['succeeded', 'failed', 'stopped']),
  message: z.string().max(4000),
  exitCode: z.number().int().nullable(),
}).strict();
export type AIHostRunConfirmExitInput = z.infer<typeof aiHostRunConfirmExitInputSchema>;

export const aiHostRunPageSchema = z.object({
  items: z.array(aiHostRunSchema).max(50),
  nextOffset: z.number().int().nonnegative().nullable(),
}).strict();
export type AIHostRunPage = z.infer<typeof aiHostRunPageSchema>;

export type { FeedbackHost };
