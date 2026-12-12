import { z } from 'zod';
import { evidenceSchema, evidenceTargetSchema, idSchema, pathSchema, type Evidence, type EvidenceTarget } from './index.js';

export const reviewDraftFieldsSchema=z.object({expected:z.string().trim().min(1).max(4000),actual:z.string().max(4000),severity:z.enum(['low','normal','high','blocking']),reproduction:z.string().max(8000)}).strict();
const attachmentName=z.string().min(1).max(255).refine(v=>v!=='.'&&v!=='..'&&!/[\\/:*?"<>|\u0000-\u001f]/.test(v),'附件名必须是安全的单文件名');
export const reviewAttachmentSchema=z.object({evidenceId:idSchema,fileName:attachmentName,sizeBytes:z.number().int().nonnegative().max(8*1024*1024)}).strict();
export const reviewDraftPayloadSchema=z.object({
  reviewId:idSchema,
  evidence:evidenceSchema,
  fields:reviewDraftFieldsSchema,
  attachments:z.array(reviewAttachmentSchema).max(100),
  relocation:z.object({revisionId:idSchema,pageId:idSchema.optional(),path:pathSchema,scenarioId:idSchema.optional(),target:evidenceTargetSchema,confirmedAt:z.string().datetime()}).strict().optional(),
}).strict().superRefine((value,ctx)=>{
  if(!value.evidence.target)ctx.addIssue({code:'custom',path:['evidence','target'],message:'新建草稿必须包含定位目标'});
  if(!value.evidence.screenshot)ctx.addIssue({code:'custom',path:['evidence','screenshot'],message:'草稿必须引用已保存的现场截图'});
  if(new Set(value.attachments.map(item=>item.evidenceId)).size!==value.attachments.length)ctx.addIssue({code:'custom',path:['attachments'],message:'附件证据 ID 不得重复'});
});
export const deleteReviewDraftsInputSchema=z.object({reviewIds:z.array(z.string().min(1).max(160)).max(500)}).strict();
export const deleteReviewDraftsResultSchema=z.object({deletedIds:z.array(z.string()),skippedIds:z.array(z.string())}).strict();
export type DeleteReviewDraftsInput=z.infer<typeof deleteReviewDraftsInputSchema>;
export type DeleteReviewDraftsResult=z.infer<typeof deleteReviewDraftsResultSchema>;
export type ReviewDraftFields=z.infer<typeof reviewDraftFieldsSchema>;
export type ReviewAttachment=z.infer<typeof reviewAttachmentSchema>;
export type ReviewDraftPayload=z.infer<typeof reviewDraftPayloadSchema>;
export type ReviewDraft=ReviewDraftPayload & {version:number;createdAt:string;updatedAt:string};
export type ReviewDraftPage={items:ReviewDraft[];nextOffset:number|null};
export type {EvidenceTarget,Evidence};
