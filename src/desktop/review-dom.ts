export type ReviewCandidate = { id: string; label: string; kind: 'element' | 'text'; rect: { x: number; y: number; width: number; height: number }; tag?:string; role?:string; name?:string; scope?:string; stonemarkId?:string };

/** 在预览隔离世界执行的只读采样器；只返回可见元素，不读取表单值。 */
export const reviewCandidateScript = `(() => {
  const cap = 160, textCap = 160;
  const visible = (e,r) => {const s=getComputedStyle(e);return r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)!==0&&!e.closest('[aria-hidden="true"],[inert]')};
  const rectOf = r => {const l=Math.max(0,r.left),t=Math.max(0,r.top),rr=Math.min(innerWidth,r.right),b=Math.min(innerHeight,r.bottom);return {x:l/innerWidth,y:t/innerHeight,width:Math.max(0,rr-l)/innerWidth,height:Math.max(0,b-t)/innerHeight}};
  const clean = (s, n=120) => (s || '').replace(/[\\s\\u00a0]+/g, ' ').trim().slice(0,n);
  const roleOf = (e) => e.getAttribute('role') || ({BUTTON:'button',A:'link',INPUT:'textbox',TEXTAREA:'textbox',SELECT:'combobox'}[e.tagName] || '');
  const nameOf = (e) => clean(e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || e.textContent);
  const out = [], used = new Map();
  for (const e of document.querySelectorAll('body *')) {
    if (out.length >= cap) break;
    const r = e.getBoundingClientRect(); if (!visible(e,r)) continue;
    const stonemarkId=e.getAttribute('data-stonemark-id'),base=stonemarkId||'node-'+out.length,count=used.get(base)||0;used.set(base,count+1);
    const id=count?base+'#'+count:base, label = nameOf(e),role=roleOf(e);
    if(stonemarkId||role||label)out.push({id,stonemarkId:stonemarkId||undefined,label:label || role || e.tagName.toLowerCase(),kind:'element',rect:rectOf(r),tag:e.tagName.toLowerCase(),role,name:label,scope:e.parentElement?.getAttribute('data-stonemark-id')||e.parentElement?.tagName.toLowerCase()});
  }
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT); let node;
  while(out.length < cap && (node=walker.nextNode())) {
    if(out.length >= cap + textCap) break;
    const text=clean(node.nodeValue,160), parent=node.parentElement; if(!text || !parent || /^(SCRIPT|STYLE|NOSCRIPT|INPUT|TEXTAREA|SELECT|OPTION)$/.test(parent.tagName)) continue;
    const range=document.createRange(); range.selectNodeContents(node); const r=range.getBoundingClientRect(); if(!visible(parent,r)) continue;
    out.push({id:'text-'+out.length,label:text,kind:'text',rect:rectOf(r),tag:parent.tagName.toLowerCase(),role:roleOf(parent),name:text,scope:parent.getAttribute('data-stonemark-id')||parent.tagName.toLowerCase(),text});
  }
  return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,scrollX,scrollY,candidates:out};
})()`;

export function normalizeRect(rect: {x:number;y:number;width:number;height:number}, width:number,height:number) {
  if (!(width > 0 && height > 0)) throw new Error('页面视口尺寸无效');
  return {x:rect.x/width,y:rect.y/height,width:rect.width/width,height:rect.height/height};
}
