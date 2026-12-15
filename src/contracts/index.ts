import { z } from 'zod';

const idSchema = z.string().min(1).max(160).regex(/^[\p{L}\p{N}][\p{L}\p{N}._:-]*$/u, '标识格式无效');
export { idSchema };
const safeDecode = (value: string): string | null => {
  try { return decodeURIComponent(value); } catch { return null; }
};
const privateSegment = /^(?:\.stonemark|\.git|\.codex|\.claude|\.deepseek|\.mcp\.json)(?:$|[. ]|[. ]+$)/i;
export const pathSchema = z.string().min(1).max(2048).refine((p) => {
  if (p.startsWith('/') || p.includes('\\') || /^[a-z]:/i.test(p) || p.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(p)) return false;
  const decoded = safeDecode(p);
  if (decoded === null || /%(?:2f|5c)/i.test(p) || decoded.includes('\\') || decoded.startsWith('/') || /^[a-z]:/i.test(decoded)) return false;
  const parts = decoded.split('/');
  return parts.every((part) => part !== '' && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !/[<>:"|?*\u0000-\u001f]/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part) && !privateSegment.test(part));
}, '路径必须是安全的项目相对路径');

const pageSchema = z.object({ id: idSchema, path: pathSchema, name: z.string().min(1) });
const moduleDirectorySchema = z.string().max(2048).refine((p) => p === '.' || pathSchema.safeParse(p).success, '模块目录必须是安全的项目相对路径');
const moduleSchema = z.object({ id: idSchema, directory: moduleDirectorySchema, pages: z.array(pageSchema) });
const scenarioSchema = z.object({ id: idSchema, name: z.string().min(1), entryPageId: idSchema, fixturePath: pathSchema });
export const projectSchema = z.object({
  schemaVersion: z.literal(1), projectId: idSchema, name: z.string().min(1), entryPageId: idSchema,
  defaultScenarioId: idSchema.optional(), modules: z.array(moduleSchema).min(1),
  resourceRoots: z.array(pathSchema).optional(), scenarios: z.array(scenarioSchema).optional(),
});
export type Project = z.infer<typeof projectSchema>;
export type Scenario = z.infer<typeof scenarioSchema>;

const unique = (values: string[], label: string): void => {
  if (new Set(values).size !== values.length) throw new Error(`${label}标识重复`);
};
export function validateProject(input: unknown): Project {
  const value = projectSchema.parse(input);
  unique(value.modules.map((m) => m.id), '模块');
  const pages = value.modules.flatMap((m) => m.pages.map((p) => ({ ...p, module: m })));
  unique(pages.map((p) => p.id), '页面');
  const canonicalPagePaths = pages.map((page) => projectPagePath(page.module.directory, page.path).toLocaleLowerCase('en-US'));
  unique(canonicalPagePaths, '页面实际路径');
  unique((value.scenarios ?? []).map((s) => s.id), '场景');
  const pageIds = new Set(pages.map((p) => p.id));
  if (!pageIds.has(value.entryPageId)) throw new Error('入口页面不存在');
  for (const page of pages) if (!page.path.toLowerCase().endsWith('.html')) throw new Error(`页面必须是 HTML 文件：${page.path}`);
  for (const scenario of value.scenarios ?? []) {
    if (!pageIds.has(scenario.entryPageId)) throw new Error(`场景入口页面不存在：${scenario.id}`);
    if (!scenario.fixturePath.toLowerCase().endsWith('.json')) throw new Error(`场景数据必须是 JSON 文件：${scenario.fixturePath}`);
  }
  if (value.defaultScenarioId && !(value.scenarios ?? []).some((s) => s.id === value.defaultScenarioId)) throw new Error('默认场景不存在');
  return value;
}

export function projectPagePath(directory: string, pagePath: string): string { return directory === '.' ? pagePath : `${directory}/${pagePath}`; }

export type Evidence = {
  evidenceId: string; workspaceId: string; revisionId: string; pageId?: string; path: string;
  target?: EvidenceTarget;
  screenshot?: string; attachments?: string[]; viewport: { width: number; height: number; scale?: number };
  scroll: { x: number; y: number }; capturedAt: string; scenarioId?: string; steps?: FlowStep[];
};
export type EvidenceTarget = { kind:'element'|'region'|'page'|'screenshot'|'text'; stonemarkId?:string; scope?:string; role?:string; name?:string; text?:string; tag?:string; rect?:{x:number;y:number;width:number;height:number} };
export const evidenceTargetSchema = z.object({kind:z.enum(['element','region','page','screenshot','text']),stonemarkId:idSchema.optional(),scope:z.string().optional(),role:z.string().optional(),name:z.string().optional(),text:z.string().max(500).optional(),tag:z.string().max(64).optional(),rect:z.object({x:z.number(),y:z.number(),width:z.number().nonnegative(),height:z.number().nonnegative()}).optional()});
export const evidenceSchema: z.ZodType<Evidence> = z.object({
  evidenceId: idSchema, workspaceId: idSchema, revisionId: idSchema, pageId: idSchema.optional(), path: pathSchema,
  target: evidenceTargetSchema.optional(),
  screenshot:z.string().optional(),attachments:z.array(pathSchema).optional(),viewport:z.object({width:z.number().positive(),height:z.number().positive(),scale:z.number().positive().optional()}),
  scroll:z.object({x:z.number(),y:z.number()}),capturedAt:z.string().datetime(),scenarioId:idSchema.optional(),steps:z.array(z.lazy(()=>flowStepSchema)).optional(),
}) as z.ZodType<Evidence>;
export type FlowStep = { kind: 'navigate'|'click'|'fill'|'select'|'scroll'|'wait'|'check'; pageId: string; target?: string; value?: string; expected?: { visible?: boolean; text?: string; value?: string }; };
export const flowStepSchema: z.ZodType<FlowStep> = z.object({kind:z.enum(['navigate','click','fill','select','scroll','wait','check']),pageId:idSchema,target:idSchema.optional(),value:z.string().optional(),expected:z.object({visible:z.boolean().optional(),text:z.string().optional(),value:z.string().optional()}).optional()});
export const flowSchema=z.object({flowId:idSchema,workspaceId:idSchema,name:z.string().min(1),revisionId:idSchema,entryPageId:idSchema,scenarioId:idSchema.nullable(),viewport:z.object({width:z.number().positive(),height:z.number().positive()}),steps:z.array(flowStepSchema)});
export type Flow = z.infer<typeof flowSchema>;
export type DemoBaseline = { workspaceId:string; revisionId:string; entryPageId:string; scenarioId:string|null };
export const demoBaselineSchema=z.object({workspaceId:idSchema,revisionId:idSchema,entryPageId:idSchema,scenarioId:idSchema.nullable()});
const sha256Schema = z.string().regex(/^[a-f\d]{64}$/i);
const targetCheckSchema = z.object({
  checkedRevisionId: idSchema,
  evidenceRevisionId: idSchema,
  targetRevisionId: idSchema,
  outcome: z.enum(['unique', 'manuallyConfirmed']),
  rationale: z.string().min(1),
});
const fileChangeSchema = z.discriminatedUnion('state', [
  z.object({ path: pathSchema, state: z.literal('present'), sha256: sha256Schema }).strict(),
  z.object({ path: pathSchema, state: z.literal('deleted') }).strict(),
]);
const reportBase = z.object({ reviewId: idSchema, note: z.string().min(1) });
export const fixReportSchema = z.discriminatedUnion('result', [
  reportBase.extend({ result: z.literal('fixed'), targetCheck: targetCheckSchema, retestMethod: z.string().min(1), changes: z.array(fileChangeSchema).min(1) }),
  reportBase.extend({ result: z.literal('noChange'), targetCheck: targetCheckSchema, retestMethod: z.string().min(1), checkedFiles: z.array(z.object({ path: pathSchema, sha256: sha256Schema })).default([]) }),
  reportBase.extend({ result: z.literal('blocked'), reason: z.string().min(1) }),
  reportBase.extend({ result: z.literal('needsRelocation'), reason: z.enum(['missing', 'ambiguous', 'unverifiable']), evidenceRevisionId: idSchema }),
]);
export type FixReport = z.infer<typeof fixReportSchema>;
export const reviewSubmitSchema = z.object({
  workspaceId: idSchema,
  batchId: idSchema,
  attemptId: idSchema,
  requestId: idSchema,
  items: z.array(fixReportSchema),
  finishAttempt: z.boolean().optional(),
});
export type ReviewSubmit = z.infer<typeof reviewSubmitSchema>;

export const reviewBatchSchema = z.object({
  batchId: idSchema,
  workspaceId: idSchema,
  items: z.array(z.object({
    reviewId: idSchema,
    evidenceId: idSchema,
    evidenceRevisionId: idSchema,
    targetRevisionId: idSchema,
    pageId: idSchema.optional(),
    locator: z.record(z.string(), z.unknown()).optional(),
  })).min(1),
});
export type ReviewBatch = z.infer<typeof reviewBatchSchema>;
export const batchAttemptSchema = z.object({
  workspaceId: idSchema,
  batchId: idSchema,
  claimRequestId: idSchema,
  attemptId: idSchema,
  baseRevisionId: idSchema,
  itemIds: z.array(idSchema).min(1),
  status: z.enum(['active', 'finished']),
});
export type BatchAttempt = z.infer<typeof batchAttemptSchema>;

export const revisionFileSchema = z.object({ path: pathSchema, sha256: sha256Schema });
export const revisionSnapshotSchema = z.object({ revisionId: idSchema, files: z.array(revisionFileSchema) });
export type RevisionSnapshot = z.infer<typeof revisionSnapshotSchema>;
export function firstMatchingRevision(changes: z.infer<typeof fileChangeSchema>[], observed: RevisionSnapshot[]): string | null {
  if (changes.length === 0) return null;
  for (const revision of observed) {
    const files = new Map(revision.files.map((file) => [file.path, file.sha256.toLowerCase()]));
    const matches = changes.every((change) => change.state === 'deleted'
      ? !files.has(change.path)
      : files.get(change.path) === change.sha256.toLowerCase());
    if (matches) return revision.revisionId;
  }
  return null;
}
export const contract={schemaVersion:1,scenarioParameter:'stonemarkScenario',fixtureFormat:'JSON object',paths:'项目相对路径以 / 分隔；页面 path 相对模块目录，场景 fixturePath 相对项目根。',tools:['project_get_contract','project_get_context','review_list','review_claim_batch','review_get','evidence_get','flow_get','review_submit_fix','review_finish_attempt'],errors:['WORKSPACE_MISMATCH','WORKSPACE_SAVING','ATTEMPT_ACTIVE','ATTEMPT_FINISHED','NEEDS_RELOCATION','REVISION_NOT_MATCHED'] as const};

export type IndexedFiles={registered:string[];unregistered:string[];missing:string[]};
export function reconcileFiles(project:Project, scannedProjectRelativePaths:string[]):IndexedFiles {
  const declared=new Set(project.modules.flatMap((m)=>m.pages.map((p)=>projectPagePath(m.directory,p.path))));
  const scanned=new Set(scannedProjectRelativePaths);
  return {registered:[...scanned].filter((p)=>declared.has(p)).sort(),unregistered:[...scanned].filter((p)=>!declared.has(p)&&p.toLowerCase().endsWith('.html')).sort(),missing:[...declared].filter((p)=>!scanned.has(p)).sort()};
}
export type Relocation<T>={status:'matched';value:T}|{status:'needsRelocation';reason:'missing'|'ambiguous'};
export function relocateByPageId<T extends {pageId:string;path:string}>(old:T,pages:T[]):Relocation<T>{const matches=pages.filter((p)=>p.pageId===old.pageId);return matches.length===1?{status:'matched',value:matches[0]!}:{status:'needsRelocation',reason:matches.length?'ambiguous':'missing'};}
export function claimAttempt(input: {
  workspaceId: string;
  expectedWorkspaceId: string;
  saving: boolean;
  existing?: BatchAttempt;
  accepted?: { workspaceId: string; batchId: string; requestId: string; attempt: BatchAttempt };
  requestId: string;
  attempt: BatchAttempt;
}): { ok: true; attempt: BatchAttempt; duplicate: boolean } | { ok: false; error: 'WORKSPACE_MISMATCH' | 'WORKSPACE_SAVING' | 'ATTEMPT_ACTIVE' } {
  if (input.workspaceId !== input.expectedWorkspaceId || input.attempt.workspaceId !== input.expectedWorkspaceId) return { ok: false, error: 'WORKSPACE_MISMATCH' };
  if (input.accepted
    && input.accepted.workspaceId === input.workspaceId
    && input.accepted.batchId === input.attempt.batchId
    && input.accepted.requestId === input.requestId) {
    return { ok: true, attempt: input.accepted.attempt, duplicate: true };
  }
  if (input.attempt.batchId.length === 0
    || input.attempt.claimRequestId !== input.requestId) return { ok: false, error: 'WORKSPACE_MISMATCH' };
  if (input.saving) return { ok: false, error: 'WORKSPACE_SAVING' };
  if (input.existing?.status === 'active') {
    return input.existing.workspaceId === input.workspaceId
      && input.existing.batchId === input.attempt.batchId
      && input.existing.claimRequestId === input.requestId
      ? { ok: true, attempt: input.existing, duplicate: true }
      : { ok: false, error: 'ATTEMPT_ACTIVE' };
  }
  return { ok: true, attempt: input.attempt, duplicate: false };
}

export type ReviewProgress = { reviewId: string; status: 'pending' | 'waitingRevision' | 'needsRelocation' | 'linked'; evidenceId: string; evidenceRevisionId: string; targetRevisionId: string; linkedRevisionId?: string };
export function continueBatch(items: ReviewProgress[]): ReviewProgress[] {
  return items.filter((item) => item.status === 'pending');
}

export function submitAttempt(input: { attempt: BatchAttempt; request: ReviewSubmit; accepted: Array<{ request: ReviewSubmit; response: unknown }> }): { ok: true; replayed: true; response: unknown } | { ok: false; error: 'WORKSPACE_MISMATCH' | 'ATTEMPT_FINISHED' } | { ok: true; replayed: false; response: ReviewSubmit } {
  if (input.request.workspaceId !== input.attempt.workspaceId || input.request.batchId !== input.attempt.batchId || input.request.attemptId !== input.attempt.attemptId) return { ok: false, error: 'WORKSPACE_MISMATCH' };
  const accepted = input.accepted.find((item) => item.request.workspaceId === input.request.workspaceId
    && item.request.batchId === input.request.batchId
    && item.request.attemptId === input.request.attemptId
    && item.request.requestId === input.request.requestId);
  if (accepted) return { ok: true, replayed: true, response: accepted.response };
  if (input.attempt.status === 'finished') return { ok: false, error: 'ATTEMPT_FINISHED' };
  return { ok: true, replayed: false, response: input.request };
}

export type * from './global-overview.js';
