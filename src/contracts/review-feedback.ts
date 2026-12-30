import { z } from 'zod';
import { batchAttemptSchema, idSchema, reviewSubmitSchema, type BatchAttempt, type FixReport, type ReviewBatch, type ReviewSubmit } from './index.js';
import type { ReviewDraft } from './review-drafts.js';

export const reviewStatusSchema=z.enum(['draft','unclaimed','processing','needsRelocation','waitingRevision','continuable','readyForReview','passed','returned']);
export type ReviewStatus=z.infer<typeof reviewStatusSchema>;
export const feedbackHostSchema=z.enum(['codex','claude-code','dsh','antigravity']);
export type FeedbackHost=z.infer<typeof feedbackHostSchema>;
export type ReviewIssue={reviewId:string;draft:ReviewDraft;status:ReviewStatus;batchId:string|null;attemptId:string|null;baseRevisionId:string|null;targetRevisionId:string;reviewRevisionId:string|null;report:FixReport|null;updatedAt:string;archivedAt?:string};
export type ReviewIssuePage={items:ReviewIssue[];nextOffset:number|null};
export type ReviewIssueDetail={item:ReviewIssue;history:{sequence:number;at:string;kind:string;message:string;revisionId?:string;attemptId?:string}[]};
export type FeedbackBatch={batchId:string;workspaceId:string;host:FeedbackHost;createdAt:string;items:ReviewIssue[];attempt:BatchAttempt|null};
export type FeedbackBatchPage={items:{batchId:string;workspaceId:string;host:FeedbackHost;createdAt:string;count:number;remaining:number;readyForReviewCount:number;attemptId:string|null}[];nextOffset:number|null};

export const createFeedbackBatchInputSchema=z.object({requestId:idSchema,host:feedbackHostSchema,items:z.array(z.object({reviewId:idSchema,version:z.number().int().positive()}).strict()).min(1).max(200)}).strict().superRefine((input,ctx)=>{if(new Set(input.items.map(item=>item.reviewId)).size!==input.items.length)ctx.addIssue({code:'custom',path:['items'],message:'批次问题 ID 不得重复'});});
export type CreateFeedbackBatchInput=z.infer<typeof createFeedbackBatchInputSchema>;
export const archivePassedIssuesInputSchema=z.object({reviewIds:z.array(z.string().min(1).max(160)).max(500)}).strict();
export const archivePassedIssuesResultSchema=z.object({archivedIds:z.array(z.string()),skippedIds:z.array(z.string()),hiddenBatchIds:z.array(z.string())}).strict();
export type ArchivePassedIssuesInput=z.infer<typeof archivePassedIssuesInputSchema>;
export type ArchivePassedIssuesResult=z.infer<typeof archivePassedIssuesResultSchema>;
export const feedbackCommentSchema=z.string().trim().min(1).max(4000);
export const feedbackReasonSchema=z.string().trim().min(1).max(4000);
export const feedbackDecisionSchema=z.enum(['pass','return']);
export const feedbackSubmitSchema:typeof reviewSubmitSchema=reviewSubmitSchema;
export type {BatchAttempt,FixReport,ReviewBatch,ReviewSubmit};
