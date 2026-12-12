import { z } from 'zod';
import { idSchema } from './index.js';
import { reviewDraftPayloadSchema, type ReviewDraft } from './review-drafts.js';
import type { ReviewIssue } from './review-feedback.js';

export const reviewVerificationFlowSummarySchema = z.object({
  flowId: idSchema,
  name: z.string().max(120),
  version: z.number().int().positive(),
  revisionId: idSchema,
  stepCount: z.number().int().min(0).max(2000),
  reconstructible: z.boolean(),
}).strict();

export const reviewVerificationHistorySchema = z.object({
  sequence: z.number().int().positive(),
  at: z.string().datetime(),
  kind: z.string().min(1).max(80),
  message: z.string().max(4000),
  revisionId: idSchema.optional(),
  attemptId: idSchema.optional(),
}).strict();

export const reviewVerificationContextSchema = z.object({
  workspaceId: idSchema,
  reviewId: idSchema,
  batchId: idSchema.nullable(),
  item: z.object({
    reviewId: idSchema,
    status: z.string(),
  }).passthrough().nullable(),
  history: z.array(reviewVerificationHistorySchema).max(10000),
  sourceDraft: reviewDraftPayloadSchema.safeExtend({
    version: z.number().int().positive(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  }),
  currentTarget: reviewDraftPayloadSchema.shape.relocation.nullable(),
  evidenceRevisionId: idSchema,
  targetRevisionId: idSchema,
  baseRevisionId: idSchema.nullable(),
  reviewRevisionId: idSchema.nullable(),
  flowSummaries: z.array(reviewVerificationFlowSummarySchema).max(200),
}).strict();

export type ReviewVerificationFlowSummary = z.infer<typeof reviewVerificationFlowSummarySchema>;
export type ReviewVerificationContext = Omit<z.infer<typeof reviewVerificationContextSchema>, 'item' | 'sourceDraft' | 'currentTarget'> & {
  item: ReviewIssue | null;
  sourceDraft: ReviewDraft;
  currentTarget: ReviewDraft['relocation'] | null;
};
