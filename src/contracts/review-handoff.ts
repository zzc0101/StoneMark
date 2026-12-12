import { z } from 'zod';
import type { FeedbackBatch, FeedbackBatchPage, ReviewIssue, ReviewStatus } from './review-feedback.js';
import { reviewStatusSchema } from './review-feedback.js';
import type { ReviewDraft } from './review-drafts.js';
import type { RecordedFlow } from './recorded-flows.js';
import { idSchema, pathSchema } from './index.js';

const publishedStatusSchema = reviewStatusSchema.exclude(['draft']);

export const publishedReviewListOptionsSchema = z.object({
  batchId: idSchema.optional(),
  status: publishedStatusSchema.optional(),
  offset: z.number().int().nonnegative().default(0),
}).strict();
export type PublishedReviewListOptions = z.input<typeof publishedReviewListOptionsSchema>;

export const publishedReviewSummarySchema = z.object({
  batchId: idSchema,
  reviewId: idSchema,
  status: publishedStatusSchema,
  title: z.string().max(4000),
  pageId: idSchema.nullable(),
  pagePath: pathSchema,
  evidenceRevisionId: idSchema,
  targetRevisionId: idSchema,
  baseRevisionId: idSchema.nullable(),
  attemptId: idSchema.nullable(),
  version: z.number().int().positive(),
  updatedAt: z.string().datetime(),
}).strict();
export type PublishedReviewSummary = z.infer<typeof publishedReviewSummarySchema>;

export const publishedReviewPageSchema = z.object({
  items: z.array(publishedReviewSummarySchema).max(50),
  nextOffset: z.number().int().nonnegative().nullable(),
}).strict();
export type PublishedReviewPage = z.infer<typeof publishedReviewPageSchema>;

export type PublishedReviewDetail = {
  batchId: string;
  item: ReviewIssue;
  currentTarget: ReviewDraft['relocation'] | null;
  evidenceRevisionId: string;
  targetRevisionId: string;
  baseRevisionId: string | null;
  flowIds: string[];
  history: Array<{
    sequence: number;
    at: string;
    kind: string;
    message: string;
    revisionId?: string;
    attemptId?: string;
  }>;
};

export type PublishedBatchPage = FeedbackBatchPage;
export type PublishedBatch = FeedbackBatch;
export type PublishedFlow = RecordedFlow;

export const publishedEvidenceSchema = z.object({
  evidenceId: idSchema,
  mimeType: z.string().min(1).max(255),
  fileName: z.string().min(1).max(255).optional(),
  sizeBytes: z.number().int().nonnegative().max(8 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  base64: z.string().max(11_184_812),
}).strict();
export type PublishedEvidence = z.infer<typeof publishedEvidenceSchema>;

export type { ReviewStatus };
