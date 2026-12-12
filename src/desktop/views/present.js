import { h, button } from '../ui/components.js';
import { navigate } from '../ui/router.js';
import { pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

export async function mountPresent(root, params, ctx) {
  const slot = h('div', { class: 'c-present-demo', id: 'c-present-canvas' });
  const stage = h('div', { class: 'c-present-screen' }, slot);
  const dots = h('span', { class: 'c-dots', role: 'tablist', 'aria-label': '演示页面' });
  const count = h('span', { class: 'c-count' });
  const scene = h('span', { class: 'c-present-scene', text: '默认演示' });
  const chrome = h('div', { class: 'c-present-chrome' }, [h('span', { text: '演示模式' }), h('span', { class: 'c-vsep' }), scene, h('span', { class: 'c-grow' }), button('上一页', { class: 'c-sm', onClick: () => move(-1) }), dots, count, button('下一页', { class: 'c-sm', onClick: () => move(1) }), button('标注', { onClick: () => navigate('/workbench/annotate') }), button('退出演示', { tone: 'primary', onClick: () => navigate('/workbench') })]);
  root.replaceChildren(stage, chrome);
  const product = document.querySelector('.c-ui');
  product?.classList.add('c-present');
  const renderControls = () => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const pages = snapshot.index?.pages?.filter((item) => item.status === 'present') || [];
    const currentId = snapshot.preview?.pageId;
    dots.replaceChildren();
    pages.forEach((page, index) => dots.append(h('button', { class: `c-dot${page.pageId === currentId ? ' c-on' : ''}`, type: 'button', 'aria-label': `第 ${index + 1} 页：${pageLabel(page, snapshot.index)}`, onclick: () => open(page) })));
    count.textContent = pages.length ? `${Math.max(1, pages.findIndex((page) => page.pageId === currentId) + 1)} / ${pages.length}` : '0 / 0';
    scene.textContent = scenarioLabel(snapshot.preview, snapshot.index);
    if (!snapshot.preview || !pages.length) { slot.replaceChildren(h('div', { class: 'c-empty c-present-empty' }, [h('b', { text: '暂无可演示页面' }), h('span', { text: '请先在工作台打开一个已登记页面。' }), button('返回工作台', { tone: 'primary', onClick: () => navigate('/workbench') })])); }
  };
  const open = (page) => { const snapshot = window.stonemarkViewBridge?.snapshot?.() || {}; if (snapshot.workspaceId && snapshot.preview?.revisionId) void window.stonemarkDesktop?.openPage?.(snapshot.workspaceId, snapshot.preview.revisionId, scenarioValue(snapshot.preview), page.pageId); };
  const move = (delta) => { const snapshot = window.stonemarkViewBridge?.snapshot?.() || {}; const pages = snapshot.index?.pages?.filter((item) => item.status === 'present') || []; const index = pages.findIndex((page) => page.pageId === snapshot.preview?.pageId); const next = pages[index + delta]; if (next) open(next); };
  let timer;
  const show = () => { chrome.classList.remove('c-hide'); clearTimeout(timer); timer = setTimeout(() => chrome.classList.add('c-hide'), 2600); };
  document.addEventListener('mousemove', show);
  const key = (event) => { if (event.key === 'Escape') navigate('/workbench'); };
  document.addEventListener('keydown', key);
  show();
  const unsubscribe = window.stonemarkViewBridge?.subscribe?.(() => renderControls());
  renderControls();
  ctx.cleanup?.(() => { clearTimeout(timer); document.removeEventListener('mousemove', show); document.removeEventListener('keydown', key); unsubscribe?.(); product?.classList.remove('c-present'); void window.stonemarkDesktop?.setProductSurface?.('workbench'); void window.stonemarkViewBridge?.bindCanvas?.(null); });
  await window.stonemarkDesktop?.setProductSurface?.('present');
  if (!ctx.isCurrent?.()) return;
  await window.stonemarkViewBridge?.bindCanvas?.(slot);
  await window.stonemarkViewBridge?.flushCanvasBounds?.();
  if (!ctx.isCurrent?.()) { await window.stonemarkViewBridge?.bindCanvas?.(null); return; }
}
