import { z } from 'zod';
import { evidenceTargetSchema, idSchema, type EvidenceTarget, type FlowStep } from './index.js';

const pageIdSchema=idSchema;
const containsCredentialKey=(value:string):boolean=>{let decoded=value;try{decoded=decodeURIComponent(value);}catch{return true;}return /(?:^|[?&#])(?:ticket|access[_-]?token|refresh[_-]?token|auth(?:orization)?|session(?:id|key|token)?|password|secret|credential)(?:=|&|$)/i.test(decoded);};
const safeNavigationSchema=z.string().max(2000).refine(value=>value===''||/^[?#][^\s]*$/.test(value),'导航只能保存项目内查询参数或片段').refine(value=>!/:\/\//.test(value),'导航不能包含 origin').refine(value=>!containsCredentialKey(value),'导航不能包含凭据字段');
const recordedStepBaseSchema=z.object({
  kind:z.enum(['navigate','click','fill','select','scroll','wait','check']),
  pageId:idSchema,
  target:idSchema.optional(),
  value:z.string().max(4000).optional(),
  expected:z.object({visible:z.boolean().optional(),text:z.string().max(4000).optional(),value:z.string().max(4000).optional()}).strict().optional(),
  stepId:idSchema,
  offsetMs:z.number().int().min(0).max(14_400_000),
  locator:evidenceTargetSchema.strict().optional(),
  evidenceIds:z.array(idSchema).max(32).optional(),
  note:z.string().max(2000).optional(),
}).strict();
export const recordedStepSchema=recordedStepBaseSchema.strict().superRefine((step,ctx)=>{
  if(step.kind==='navigate'&&step.value!==undefined){const navigation=safeNavigationSchema.safeParse(step.value);if(!navigation.success)ctx.addIssue({code:'custom',path:['value'],message:navigation.error.issues[0]?.message??'导航值无效'});}
  if(step.kind==='wait'&&(step.value===undefined||!/^\d{1,5}$/.test(step.value)||Number(step.value)>30000))ctx.addIssue({code:'custom',path:['value'],message:'等待步骤需要 0 到 30000 毫秒的有限时长'});
  if((step.kind==='fill'||step.kind==='select')&&(!step.value||!step.value.trim()))ctx.addIssue({code:'custom',path:['value'],message:'填写或选择步骤需要明确的示例值或变量占位'});
  if(step.kind==='check'&&(!step.expected||!(step.expected.visible!==undefined||(step.expected.text?.trim()??'')!==''||(step.expected.value?.trim()??'')!=='')))ctx.addIssue({code:'custom',path:['expected'],message:'检查步骤至少需要一个可观察的预期结果'});
});
export type RecordedStep=FlowStep & {stepId:string;offsetMs:number;locator?:EvidenceTarget;evidenceIds?:string[];note?:string};

export const recordedFlowPayloadSchema=z.object({
  flowId:idSchema,
  workspaceId:idSchema,
  name:z.string().trim().min(1).max(120),
  revisionId:idSchema,
  entryPageId:pageIdSchema,
  scenarioId:idSchema.nullable(),
  viewport:z.object({width:z.number().int().min(1).max(8192),height:z.number().int().min(1).max(8192),scale:z.number().positive().max(8).optional()}).strict(),
  startMode:z.enum(['entry','current']),
  reconstructible:z.boolean(),
  status:z.enum(['draft','saved']),
  durationMs:z.number().int().min(0).max(14_400_000),
  steps:z.array(recordedStepSchema).max(2000),
}).strict().superRefine((flow,ctx)=>{
  if(flow.status==='saved'&&flow.steps.length===0)ctx.addIssue({code:'custom',path:['steps'],message:'已保存流程至少需要一个步骤'});
  const ids=new Set<string>();
  for(const [index,step] of flow.steps.entries()){
    if(ids.has(step.stepId))ctx.addIssue({code:'custom',path:['steps',index,'stepId'],message:'流程步骤标识不得重复'});
    ids.add(step.stepId);
    if(step.offsetMs>flow.durationMs)ctx.addIssue({code:'custom',path:['steps',index,'offsetMs'],message:'步骤时间不能超过流程时长'});
  }
});
export type RecordedFlowPayload=z.infer<typeof recordedFlowPayloadSchema>;
export type RecordedFlow=RecordedFlowPayload & {version:number;createdAt:string;updatedAt:string};
export type RecordedFlowPage={items:RecordedFlow[];nextOffset:number|null};

