import { h, button } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

export async function mountPresent(root, params, ctx) {
  const slot = h('div', { class: 'c-present-demo', id: 'c-present-canvas' });
  const stage = h('div', { class: 'c-present-screen' }, slot);
  const dots = h('span', { class: 'c-dots', role: 'tablist', 'aria-label': '演示页面' });
  const count = h('span', { class: 'c-count' });
  const sceneText = h('span', { text: '默认演示' });
  const scene = h('span', { class: 'c-present-scene', title: '当前演示场景' }, [
    iconEl('layers', 'c-present-scene-icon'),
    sceneText,
  ]);
  const prevBtn = button([iconEl('chevron-left'), h('span', { text: '上一页' })], { class: 'c-sm', 'aria-label': '上一页', title: '上一页 (←)', onClick: () => move(-1) });
  const nextBtn = button([h('span', { text: '下一页' }), iconEl('chevron-right')], { class: 'c-sm', 'aria-label': '下一页', title: '下一页 (→ / 空格)', onClick: () => move(1) });
  const chrome = h('div', { class: 'c-present-chrome' }, [
    h('span', { text: '演示模式' }),
    h('span', { class: 'c-vsep' }),
    scene,
    h('span', { class: 'c-grow' }),
    prevBtn,
    dots,
    count,
    nextBtn,
    button([iconEl('annotate'), h('span', { text: '标注' })], { title: '切换到标注模式记录问题', onClick: () => navigate('/workbench/annotate') }),
    button('退出演示', { tone: 'primary', title: '退出演示模式并返回工作台 (Esc)', onClick: () => navigate('/workbench') }),
  ]);
  const pillHintCount = h('span', { class: 'c-present-pill-count', text: '0 / 0' });
  const pillHint = h('button', {
    class: 'c-present-pill-hint',
    type: 'button',
    'aria-label': '展开演示控制条',
    onClick: () => show(),
  }, [
    pillHintCount,
    h('span', { class: 'c-present-pill-sep', 'aria-hidden': 'true', text: '·' }),
    h('span', { text: '← / → / 空格翻页 · 移至底边展开控制条' }),
  ]);
  const hotzone = h('div', { class: 'c-present-hotzone', 'aria-hidden': 'true' });
  root.replaceChildren(stage, hotzone, pillHint, chrome);
  const product = document.querySelector('.c-ui');
  product?.classList.add('c-present');

  let currentPages = [];
  let currentIndex = -1;
  let hoveringChrome = false;
  let focusedInsideChrome = false;
  let timer = null;

  const clearHideTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const setChromeVisible = (visible) => {
    chrome.classList.toggle('c-hide', !visible);
    pillHint.classList.toggle('c-show', !visible);
  };
  const scheduleHide = (delayMs = 2600) => {
    clearHideTimer();
    if (hoveringChrome || focusedInsideChrome) return;
    timer = setTimeout(() => {
      timer = null;
      if (!hoveringChrome && !focusedInsideChrome) setChromeVisible(false);
    }, delayMs);
    timer?.unref?.();
  };
  const show = () => {
    setChromeVisible(true);
    scheduleHide(2600);
  };

  const renderControls = () => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    currentPages = snapshot.index?.pages?.filter((item) => item.status === 'present') || [];
    const currentId = snapshot.preview?.pageId;
    currentIndex = currentPages.findIndex((page) => page.pageId === currentId);
    dots.replaceChildren();
    currentPages.forEach((page, index) => {
      dots.append(h('button', {
        class: `c-dot${page.pageId === currentId ? ' c-on' : ''}`,
        type: 'button',
        'aria-label': `第 ${index + 1} 页：${pageLabel(page, snapshot.index)}`,
        title: `${index + 1}. ${pageLabel(page, snapshot.index)}`,
        onclick: () => open(page),
      }));
    });
    const ratioText = currentPages.length ? `${Math.max(1, currentIndex + 1)} / ${currentPages.length}` : '0 / 0';
    count.textContent = ratioText;
    pillHintCount.textContent = ratioText;
    sceneText.textContent = scenarioLabel(snapshot.preview, snapshot.index);
    prevBtn.disabled = currentPages.length <= 1 || currentIndex <= 0;
    nextBtn.disabled = currentPages.length <= 1 || (currentIndex >= 0 && currentIndex >= currentPages.length - 1);
    if (!snapshot.preview || !currentPages.length) {
      slot.replaceChildren(h('div', { class: 'c-empty c-present-empty' }, [
        h('b', { text: '暂无可演示页面' }),
        h('span', { text: '请先在工作台打开一个已登记页面。' }),
        button([iconEl('arrow-left'), h('span', { text: '返回工作台' })], { tone: 'primary', onClick: () => navigate('/workbench') }),
      ]));
    }
  };

  const open = (page) => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    if (snapshot.workspaceId && snapshot.preview?.revisionId) {
      void window.stonemarkDesktop?.openPage?.(snapshot.workspaceId, snapshot.preview.revisionId, scenarioValue(snapshot.preview), page.pageId);
    }
  };

  const move = (delta) => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const list = snapshot.index?.pages?.filter((item) => item.status === 'present') || [];
    if (!list.length) return;
    const index = list.findIndex((page) => page.pageId === snapshot.preview?.pageId);
    const base = index < 0 ? 0 : index;
    const next = list[base + delta];
    show();
    if (next) open(next);
  };

  const onChromeEnter = () => {
    hoveringChrome = true;
    clearHideTimer();
    setChromeVisible(true);
  };
  const onChromeLeave = () => {
    hoveringChrome = false;
    scheduleHide(1800);
  };
  const onChromeFocusIn = () => {
    focusedInsideChrome = true;
    clearHideTimer();
    setChromeVisible(true);
  };
  const onChromeFocusOut = () => {
    focusedInsideChrome = Boolean(chrome.contains?.(document.activeElement));
    if (!focusedInsideChrome) scheduleHide(1800);
  };
  const onHotzoneEnter = () => show();
  const onDocMouseMove = (event) => {
    if (hoveringChrome) {
      clearHideTimer();
      setChromeVisible(true);
      return;
    }
    const vh = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
    const nearBottom = vh > 0 && Number.isFinite(event?.clientY) ? event.clientY >= vh - 96 : true;
    if (nearBottom || !chrome.classList.contains('c-hide')) show();
  };
  const onKeyDown = (event) => {
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (document.querySelector('dialog[open]') || document.querySelector('.c-cmdk.c-show')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      navigate('/workbench');
      return;
    }
    if (editing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      move(1);
    } else if (event.code === 'Space' || event.key === ' ') {
      if (target instanceof HTMLElement && /^(BUTTON|A)$/.test(target.tagName)) return;
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    }
  };

  chrome.addEventListener('pointerenter', onChromeEnter);
  chrome.addEventListener('mouseenter', onChromeEnter);
  chrome.addEventListener('pointerleave', onChromeLeave);
  chrome.addEventListener('mouseleave', onChromeLeave);
  chrome.addEventListener('focusin', onChromeFocusIn);
  chrome.addEventListener('focusout', onChromeFocusOut);
  hotzone.addEventListener('pointerenter', onHotzoneEnter);
  hotzone.addEventListener('mouseenter', onHotzoneEnter);
  pillHint.addEventListener('pointerenter', onHotzoneEnter);
  pillHint.addEventListener('mouseenter', onHotzoneEnter);
  document.addEventListener('mousemove', onDocMouseMove);
  document.addEventListener('keydown', onKeyDown);

  const unsubscribeSignal = window.stonemarkDesktop?.onProductPreviewSignal?.((signal) => {
    if (!ctx.isCurrent?.() || signal?.type !== 'present-key') return;
    if (signal.direction === 'prev' || signal.key === 'ArrowLeft' || (signal.shiftKey && (signal.key === 'Space' || signal.key === ' '))) {
      move(-1);
    } else if (signal.direction === 'next' || signal.key === 'ArrowRight' || signal.key === 'Space' || signal.key === ' ') {
      move(1);
    }
  });

  show();
  const unsubscribe = window.stonemarkViewBridge?.subscribe?.(() => renderControls());
  renderControls();

  ctx.cleanup?.(() => {
    clearHideTimer();
    chrome.removeEventListener('pointerenter', onChromeEnter);
    chrome.removeEventListener('mouseenter', onChromeEnter);
    chrome.removeEventListener('pointerleave', onChromeLeave);
    chrome.removeEventListener('mouseleave', onChromeLeave);
    chrome.removeEventListener('focusin', onChromeFocusIn);
    chrome.removeEventListener('focusout', onChromeFocusOut);
    hotzone.removeEventListener('pointerenter', onHotzoneEnter);
    hotzone.removeEventListener('mouseenter', onHotzoneEnter);
    pillHint.removeEventListener('pointerenter', onHotzoneEnter);
    pillHint.removeEventListener('mouseenter', onHotzoneEnter);
    document.removeEventListener('mousemove', onDocMouseMove);
    document.removeEventListener('keydown', onKeyDown);
    unsubscribeSignal?.();
    unsubscribe?.();
    product?.classList.remove('c-present');
    void window.stonemarkDesktop?.setProductSurface?.('workbench');
    void window.stonemarkViewBridge?.bindCanvas?.(null);
  });

  await window.stonemarkDesktop?.setProductSurface?.('present');
  if (!ctx.isCurrent?.()) return;
  await window.stonemarkViewBridge?.bindCanvas?.(slot);
  await window.stonemarkViewBridge?.flushCanvasBounds?.();
  if (!ctx.isCurrent?.()) {
    await window.stonemarkViewBridge?.bindCanvas?.(null);
    return;
  }
}
