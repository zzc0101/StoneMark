import { randomUUID } from 'node:crypto';
import { evidenceTargetSchema } from '../contracts/index.js';
import type { Evidence, EvidenceTarget } from '../contracts/index.js';
import type { ReviewDraft } from '../contracts/review-drafts.js';

export type ReviewSelection =
  | {kind:'element'|'text';candidateId:string}
  | {kind:'region'|'screenshot'|'page';rect?:{x:number;y:number;width:number;height:number}}
  | undefined;

export function parseReviewSelection(value: unknown, allowEmpty:boolean): ReviewSelection {
  if(value===undefined||value===null){if(allowEmpty)return undefined;throw new Error('请选择页面目标或截图区域');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('标注选项无效');
  const input=value as Record<string,unknown>;
  if(Object.keys(input).some(k=>!['kind','candidateId','rect'].includes(k)))throw new Error('标注选项字段无效');
  if((input.kind==='element'||input.kind==='text')&&typeof input.candidateId==='string'&&input.candidateId.length>0&&input.candidateId.length<=200)return input as ReviewSelection;
  if(input.kind==='region'||input.kind==='screenshot'||input.kind==='page'){
    if(input.rect===undefined)return {kind:input.kind};
    const r=input.rect as Record<string,unknown>;
    if(!r||![r.x,r.y,r.width,r.height].every(n=>typeof n==='number'&&Number.isFinite(n))||!([r.x,r.y].every(n=>(n as number)>=0&&(n as number)<=1))||!([r.width,r.height].every(n=>(n as number)>0&&(n as number)<=1))||(r.x as number)+(r.width as number)>1||(r.y as number)+(r.height as number)>1)throw new Error('截图区域坐标无效');
    return {kind:input.kind,rect:{x:r.x as number,y:r.y as number,width:r.width as number,height:r.height as number}};
  }
  throw new Error('标注选项无效');
}

export function pngDimensions(bytes:Buffer):{width:number;height:number}{
  if(bytes.length<24||bytes.toString('hex',0,8)!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR')throw new Error('截图不是有效 PNG');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(!width||!height||width>10000||height>10000||width*height>40000000)throw new Error('截图尺寸超出限制');
  return {width,height};
}

export function locatorScript(target:EvidenceTarget):string{
  const safe={stonemarkId:target.stonemarkId,name:target.name,text:target.text,tag:target.tag&&/^[a-z][a-z0-9-]*$/i.test(target.tag)?target.tag:undefined,role:target.role,scope:target.scope};
  return `(()=>{const t=${JSON.stringify(safe)},semantic=()=>[...document.querySelectorAll(t.tag||'*')].filter(e=>{const r=e.getAttribute('role')||({'BUTTON':'button','A':'link','INPUT':'textbox','TEXTAREA':'textbox','SELECT':'combobox'}[e.tagName]||'');const n=(e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||e.textContent||'').replace(/\\s+/g,' ').trim(),scope=e.parentElement?.getAttribute('data-stonemark-id')||e.parentElement?.tagName.toLowerCase();return(!t.scope||scope===t.scope)&&(!t.role||r===t.role)&&(n===t.name||n===t.text)});let a;if(t.stonemarkId){a=[...document.querySelectorAll('[data-stonemark-id]')].filter(e=>e.getAttribute('data-stonemark-id')===t.stonemarkId);if(a.length>1&&t.scope)a=a.filter(e=>(e.parentElement?.getAttribute('data-stonemark-id')||e.parentElement?.tagName.toLowerCase())===t.scope)}else a=semantic();if(a.length!==1)return a.length?'ambiguous':'missing';const e=a[0],s=e.style.outline;e.scrollIntoView({block:'center',inline:'center'});e.style.outline='3px solid #f97316';setTimeout(()=>{e.style.outline=s},1800);return 'matched'})()`;
}

export function stableIdMatchStatus(matches:readonly {scope?:string}[],scope?:string):'matched'|'missing'|'ambiguous'{
  const candidates=matches.length>1&&scope?matches.filter(item=>item.scope===scope):matches;
  return candidates.length===1?'matched':candidates.length===0?'missing':'ambiguous';
}

export function targetFromSelection(selection:ReviewSelection,candidates:readonly {id:string;kind:'element'|'text';label:string;rect:{x:number;y:number;width:number;height:number};tag?:string;role?:string;scope?:string;stonemarkId?:string}[],width:number,height:number,scroll:{x:number;y:number}):EvidenceTarget|undefined{
  if(!selection)return undefined;
  if(selection.kind==='element'||selection.kind==='text'){
    const matches=candidates.filter(c=>c.id===selection.candidateId&&c.kind===selection.kind);
    if(matches.length!==1)throw new Error('所选页面目标不唯一或已失效');const c=matches[0];
    return evidenceTargetSchema.parse({kind:c.kind,stonemarkId:c.stonemarkId,scope:c.scope,tag:c.tag,role:c.role,name:c.label,text:c.kind==='text'?c.label:undefined,rect:{x:c.rect.x*width+scroll.x,y:c.rect.y*height+scroll.y,width:c.rect.width*width,height:c.rect.height*height}});
  }
  if(selection.kind==='region'&&selection.rect)return evidenceTargetSchema.parse({kind:'region',rect:{x:selection.rect.x*width+scroll.x,y:selection.rect.y*height+scroll.y,width:selection.rect.width*width,height:selection.rect.height*height}});
  if(selection.kind==='page'||selection.kind==='screenshot')return {kind:selection.kind,...(selection.rect?{rect:selection.rect}:{})};
  return {kind:'region'};
}

export type ReviewCaptureSessionState = {
  mode: 'annotate' | 'quick' | 'relocate' | 'edit';
  reviewId?: string;
  evidence: Evidence;
  capturedEvidence: Evidence;
  image: Buffer;
  attachments: Map<string, { fileName: string; bytes: Buffer }>;
  existingAttachments: Map<string, { fileName: string; sizeBytes: number }>;
  expectedVersion: number | null;
  draft?: ReviewDraft;
};

export function shouldContinueReviewCapture(
  mode: ReviewCaptureSessionState['mode'],
  continueAnnotating: unknown,
): boolean {
  if (continueAnnotating !== undefined && typeof continueAnnotating !== 'boolean') {
    throw new Error('保存字段无效');
  }
  return continueAnnotating === true && (mode === 'annotate' || mode === 'quick');
}

export function advanceReviewCaptureAfterSave(
  session: ReviewCaptureSessionState,
  saved: ReviewDraft,
  imageBytes: Buffer,
  continueAnnotating: boolean,
  nextEvidenceId: () => string = () => `现场-${randomUUID()}`,
): void {
  if (continueAnnotating && (session.mode === 'annotate' || session.mode === 'quick')) {
    // Preserve original un-inked screenshot and captured metadata; reset draft identity for the next issue.
    session.reviewId = undefined;
    session.expectedVersion = null;
    session.draft = undefined;
    session.evidence = { ...session.capturedEvidence, evidenceId: nextEvidenceId() };
    session.attachments.clear();
    session.existingAttachments.clear();
    return;
  }
  session.reviewId = saved.reviewId;
  session.expectedVersion = saved.version;
  session.evidence = saved.evidence;
  session.image = imageBytes;
  session.draft = saved;
  session.existingAttachments = new Map(
    saved.attachments.map((attachment) => [
      attachment.evidenceId,
      { fileName: attachment.fileName, sizeBytes: attachment.sizeBytes },
    ]),
  );
}
