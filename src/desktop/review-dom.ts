export type ReviewCandidate = { id: string; label: string; kind: 'element' | 'text'; rect: { x: number; y: number; width: number; height: number }; tag?:string; role?:string; name?:string; scope?:string; stonemarkId?:string; text?:string };

export const REVIEW_ELEMENT_CANDIDATE_CAP = 160;
export const REVIEW_TEXT_CANDIDATE_CAP = 160;
export const REVIEW_TOTAL_CANDIDATE_CAP = REVIEW_ELEMENT_CANDIDATE_CAP + REVIEW_TEXT_CANDIDATE_CAP;

/** 按候选类别独立截断，确保元素与文本候选各享配额、互不饿死。 */
export function limitReviewCandidates(candidates: readonly ReviewCandidate[]): ReviewCandidate[] {
  const out: ReviewCandidate[] = [];
  let elementCount = 0;
  let textCount = 0;
  for (const candidate of candidates) {
    if (candidate.kind === 'text') {
      if (textCount >= REVIEW_TEXT_CANDIDATE_CAP) continue;
      textCount += 1;
      out.push(candidate);
    } else {
      if (elementCount >= REVIEW_ELEMENT_CANDIDATE_CAP) continue;
      elementCount += 1;
      out.push(candidate);
    }
  }
  return out;
}

/** 在预览隔离世界执行的只读采样器；只返回可见元素，不读取表单值。 */
export const reviewCandidateScript = `(() => {
  const cap = ${REVIEW_ELEMENT_CANDIDATE_CAP}, textCap = ${REVIEW_TEXT_CANDIDATE_CAP};
  const visible = (e,r) => {const s=getComputedStyle(e);return r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)!==0&&!e.closest('[aria-hidden="true"],[inert]')};
  const rectOf = r => {const l=Math.max(0,r.left),t=Math.max(0,r.top),rr=Math.min(innerWidth,r.right),b=Math.min(innerHeight,r.bottom);return {x:l/innerWidth,y:t/innerHeight,width:Math.max(0,rr-l)/innerWidth,height:Math.max(0,b-t)/innerHeight}};
  const clean = (s, n=120) => (s || '').replace(/[\\s\\u00a0]+/g, ' ').trim().slice(0,n);
  const roleOf = (e) => e.getAttribute('role') || ({BUTTON:'button',A:'link',INPUT:'textbox',TEXTAREA:'textbox',SELECT:'combobox'}[e.tagName] || '');
  const nameOf = (e) => clean(e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || e.textContent);
  const out = [], used = new Map();
  let elementCount = 0, textCount = 0;
  for (const e of document.querySelectorAll('body *')) {
    if (elementCount >= cap) break;
    const r = e.getBoundingClientRect(); if (!visible(e,r)) continue;
    const stonemarkId=e.getAttribute('data-stonemark-id'),base=stonemarkId||'node-'+elementCount,count=used.get(base)||0;used.set(base,count+1);
    const id=count?base+'#'+count:base, label = nameOf(e),role=roleOf(e);
    if(stonemarkId||role||label){
      out.push({id,stonemarkId:stonemarkId||undefined,label:label || role || e.tagName.toLowerCase(),kind:'element',rect:rectOf(r),tag:e.tagName.toLowerCase(),role,name:label,scope:e.parentElement?.getAttribute('data-stonemark-id')||e.parentElement?.tagName.toLowerCase()});
      elementCount += 1;
    }
  }
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT); let node;
  while(textCount < textCap && (node=walker.nextNode())) {
    const text=clean(node.nodeValue,160), parent=node.parentElement; if(!text || !parent || /^(SCRIPT|STYLE|NOSCRIPT|INPUT|TEXTAREA|SELECT|OPTION)$/.test(parent.tagName)) continue;
    const range=document.createRange(); range.selectNodeContents(node); const r=range.getBoundingClientRect(); if(!visible(parent,r)) continue;
    const base='text-'+textCount, count=used.get(base)||0; used.set(base,count+1);
    const id=count?base+'#'+count:base;
    out.push({id,label:text,kind:'text',rect:rectOf(r),tag:parent.tagName.toLowerCase(),role:roleOf(parent),name:text,scope:parent.getAttribute('data-stonemark-id')||parent.tagName.toLowerCase(),text});
    textCount += 1;
  }
  let effScrollX = Math.max(0, Math.round(scrollX || 0));
  let effScrollY = Math.max(0, Math.round(scrollY || 0));
  const winDist = effScrollX + effScrollY;
  let bestInnerDist = 0;
  let bestInnerArea = 0;
  let bestInnerX = 0;
  let bestInnerY = 0;
  const scrollNodes = [document.body, ...document.querySelectorAll('main, [role="main"], article, section, div, aside')];
  for (const el of scrollNodes) {
    if (!el || el === document.documentElement) continue;
    const stTop = Math.max(0, Math.round(el.scrollTop || 0));
    const stLeft = Math.max(0, Math.round(el.scrollLeft || 0));
    if (stTop <= 0 && stLeft <= 0) continue;
    const st = getComputedStyle(el);
    const canY = (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') && el.scrollHeight > el.clientHeight + 2;
    const canX = (st.overflowX === 'auto' || st.overflowX === 'scroll' || st.overflowX === 'overlay') && el.scrollWidth > el.clientWidth + 2;
    if (!canY && !canX) continue;
    const area = el.clientWidth * el.clientHeight;
    if (area <= 0) continue;
    const dist = stTop + stLeft;
    if (area > bestInnerArea || (area === bestInnerArea && dist > bestInnerDist)) {
      bestInnerArea = area;
      bestInnerDist = dist;
      bestInnerX = stLeft;
      bestInnerY = stTop;
    }
  }
  if (bestInnerDist > 0 && (winDist === 0 || bestInnerDist > winDist + 16)) {
    effScrollX = bestInnerX;
    effScrollY = bestInnerY;
  }
  return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,scrollX:effScrollX,scrollY:effScrollY,candidates:out};
})()`;

export function normalizeRect(rect: {x:number;y:number;width:number;height:number}, width:number,height:number) {
  if (!(width > 0 && height > 0)) throw new Error('页面视口尺寸无效');
  return {x:rect.x/width,y:rect.y/height,width:rect.width/width,height:rect.height/height};
}
