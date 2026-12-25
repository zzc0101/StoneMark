import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { toast, enhanceSelect, closeAllDropdowns } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { loadIssue } from './issue-data.js';
import { pageLabel, scenarioLabel, scenarioValue, formatRevisionLabel } from '../ui/labels.js';

export const RETURN_QUICK_PHRASES = ['样式未生效', '间距偏差', '交互异常', '文案不符'];

export function formatRelativeChangePath(rawPath) {
  const cleaned = String(rawPath || '').replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').trim();
  return cleaned || '页面文件';
}

export function formatChangeKindLabel(kind) {
  if (kind === 'added') return '新增';
  if (kind === 'deleted') return '删除';
  return '修改';
}

export function computeAnnotationOverlayBox(sourceDraft) {
  const target = sourceDraft?.relocation?.target || sourceDraft?.evidence?.target;
  const rect = target?.rect;
  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const normalized = rect.x >= 0 && rect.y >= 0 && rect.x <= 1 && rect.y <= 1 && rect.width <= 1 && rect.height <= 1;
  let leftPct;
  let topPct;
  let widthPct;
  let heightPct;
  if (normalized) {
    leftPct = rect.x * 100;
    topPct = rect.y * 100;
    widthPct = rect.width * 100;
    heightPct = rect.height * 100;
  } else {
    const vpW = Number(sourceDraft?.evidence?.viewport?.width) || 0;
    const vpH = Number(sourceDraft?.evidence?.viewport?.height) || 0;
    if (vpW <= 0 || vpH <= 0) return null;
    const scrollX = Number(sourceDraft?.evidence?.scroll?.x) || 0;
    const scrollY = Number(sourceDraft?.evidence?.scroll?.y) || 0;
    leftPct = ((rect.x - scrollX) / vpW) * 100;
    topPct = ((rect.y - scrollY) / vpH) * 100;
    widthPct = (rect.width / vpW) * 100;
    heightPct = (rect.height / vpH) * 100;
  }
  const clamp = (value) => Math.max(0, Math.min(100, Number(value.toFixed(2))));
  const left = clamp(leftPct);
  const top = clamp(topPct);
  const width = Math.max(0.5, Math.min(100 - left, clamp(widthPct)));
  const height = Math.max(0.5, Math.min(100 - top, clamp(heightPct)));
  return {
    left,
    top,
    width,
    height,
    label: target?.name || (target?.kind === 'region' ? '原始框选区域' : '原始标注位置'),
  };
}

export function pickNextPendingIssues(items, currentReviewId, currentBatchId) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && item.status === 'readyForReview' && item.reviewId && item.reviewId !== currentReviewId)
    .sort((a, b) => {
      const aSameBatch = currentBatchId && a.batchId === currentBatchId ? 1 : 0;
      const bSameBatch = currentBatchId && b.batchId === currentBatchId ? 1 : 0;
      if (aSameBatch !== bSameBatch) return bSameBatch - aSameBatch;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

export function computePixelDiffOnCanvas(canvas, beforeImg, afterImg) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const srcW = Math.max(beforeImg?.naturalWidth || beforeImg?.width || 0, afterImg?.naturalWidth || afterImg?.width || 0);
  const srcH = Math.max(beforeImg?.naturalHeight || beforeImg?.height || 0, afterImg?.naturalHeight || afterImg?.height || 0);
  if (srcW <= 0 || srcH <= 0) return null;
  const maxDim = 1200;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.createImageData !== 'function') return null;

  const offA = document.createElement('canvas');
  const offB = document.createElement('canvas');
  offA.width = width;
  offA.height = height;
  offB.width = width;
  offB.height = height;
  const ctxA = offA.getContext('2d', { willReadFrequently: true });
  const ctxB = offB.getContext('2d', { willReadFrequently: true });
  if (!ctxA || !ctxB) return null;

  ctxA.fillStyle = '#ffffff';
  ctxA.fillRect(0, 0, width, height);
  ctxA.drawImage(beforeImg, 0, 0, width, height);
  ctxB.fillStyle = '#ffffff';
  ctxB.fillRect(0, 0, width, height);
  ctxB.drawImage(afterImg, 0, 0, width, height);

  const dataA = ctxA.getImageData(0, 0, width, height).data;
  const dataB = ctxB.getImageData(0, 0, width, height).data;
  const out = ctx.createImageData(width, height);
  const outData = out.data;

  let diffPixels = 0;
  const totalPixels = width * height;
  const threshold = 32;
  for (let i = 0; i < dataA.length; i += 4) {
    const dr = Math.abs(dataA[i] - dataB[i]);
    const dg = Math.abs(dataA[i + 1] - dataB[i + 1]);
    const db = Math.abs(dataA[i + 2] - dataB[i + 2]);
    const da = Math.abs(dataA[i + 3] - dataB[i + 3]);
    if (dr + dg + db + da > threshold) {
      diffPixels += 1;
      // 陶土高亮混合原像素，便于一眼锁定视觉变化区
      outData[i] = Math.min(255, Math.round(dataB[i] * 0.25 + 216 * 0.75));
      outData[i + 1] = Math.min(255, Math.round(dataB[i + 1] * 0.25 + 72 * 0.75));
      outData[i + 2] = Math.min(255, Math.round(dataB[i + 2] * 0.25 + 48 * 0.75));
      outData[i + 3] = 255;
    } else {
      const gray = Math.round(dataB[i] * 0.299 + dataB[i + 1] * 0.587 + dataB[i + 2] * 0.114);
      const softened = Math.round(gray * 0.32 + 245 * 0.68);
      outData[i] = softened;
      outData[i + 1] = softened;
      outData[i + 2] = softened;
      outData[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return { diffPixels, totalPixels, diffRatio: totalPixels > 0 ? diffPixels / totalPixels : 0 };
}

function buildSkeletonNode(label = '正在渲染所选版本画面…') {
  return h('div', { class: 'c-compare-skeleton', role: 'status', 'aria-live': 'polite' }, [
    h('div', { class: 'c-sk-shimmer', 'aria-hidden': 'true' }),
    h('span', { class: 'c-muted', text: label }),
  ]);
}

function buildBboxLayer(box, visible) {
  if (!box || !visible) return null;
  const labelAbove = (box.top + box.height) > 84;
  const labelRight = box.left > 68;
  const boxClasses = ['c-compare-bbox', labelAbove ? 'c-label-above' : '', labelRight ? 'c-label-right' : ''].filter(Boolean).join(' ');
  return h('div', { class: 'c-compare-bbox-layer', 'aria-hidden': 'true' }, [
    h('div', {
      class: boxClasses,
      style: {
        left: `${box.left}%`,
        top: `${box.top}%`,
        width: `${box.width}%`,
        height: `${box.height}%`,
      },
    }, [
      h('span', { class: 'c-compare-bbox-label', text: box.label }),
    ]),
  ]);
}

function applyExactAspectBox(boxEl, width, height, { maxHeightVh = 0 } = {}) {
  const w = Number(width) || 0;
  const hVal = Number(height) || 0;
  if (!boxEl || w <= 0 || hVal <= 0) return;
  boxEl.style.aspectRatio = `${w} / ${hVal}`;
  if (maxHeightVh > 0) {
    boxEl.style.width = `min(100%, calc(${maxHeightVh}vh * ${w} / ${hVal}))`;
  }
}

export async function mountCompare(root, params, ctx) {
  const reviewId = params?.id || ctx.search?.get('review') || ctx.search?.get('reviewId') || '';
  const batchId = ctx.search?.get('batch') || undefined;
  const requestedRevision = ctx.search?.get('revision') || '';
  const host = h('div', { class: 'c-issues' });
  root.replaceChildren(host);
  const emptyView = (title, message) => [
    h('header', { class: 'c-page-head' }, [
      h('h1', { text: title }),
      h('p', { class: 'c-lead', text: '选择一条待验收或已记录的问题，查看修复前后的视觉变化。' }),
    ]),
    h('div', { class: 'c-empty c-error-card', role: 'status' }, [
      h('b', { text: title }),
      h('span', { text: message }),
      h('button', { class: 'c-btn c-primary', type: 'button', onclick: () => navigate('/board') }, [iconEl('arrow-left'), h('span', { text: '返回看板' })]),
    ]),
  ];
  host.append(h('div', { class: 'c-empty c-loading-card' }, [
    h('b', { text: '准备验收对比' }),
    h('span', { text: '正在加载原始现场与修复后画面。' }),
  ]));
  if (!reviewId || reviewId === 'missing') {
    host.replaceChildren(...emptyView('验收对比暂不可用', '请返回问题看板选择一条具体问题再进行对比验收。'));
    return;
  }

  try {
    const context = await loadIssue(reviewId, batchId);
    if (!ctx.isCurrent() || ctx.signal.aborted) return;
    const issue = context.item;
    let activeRevisionId = requestedRevision || context.reviewRevisionId || context.targetRevisionId || '';
    const evidenceRevisionId = context.evidenceRevisionId || context.sourceDraft?.evidence?.revisionId || '';
    const expectedBatchId = context.batchId ?? issue?.batchId ?? null;
    const catalog = window.stonemarkViewBridge?.snapshot?.().index || {};
    const pageName = pageLabel(context.sourceDraft.relocation?.path || context.sourceDraft.evidence?.path, catalog);
    const annotationBox = computeAnnotationOverlayBox(context.sourceDraft);
    const evidenceVpW = Number(context.sourceDraft?.evidence?.viewport?.width) || 1440;
    const evidenceVpH = Number(context.sourceDraft?.evidence?.viewport?.height) || 900;

    let mode = 'swipe'; // 'swipe' | 'split' | 'diff'
    let swipePos = 50;
    let showBbox = Boolean(annotationBox);
    let afterDataUrl = null;
    let captureLoading = true;
    let captureError = '';
    let captureToken = 0;
    let changesToken = 0;
    let pendingNext = [];
    let busyDecision = false;

    host.replaceChildren();
    const head = h('header', { class: 'c-page-head c-action-head' }, [
      h('h1', { text: context.sourceDraft.fields.expected }),
      h('p', { class: 'c-lead', text: `${pageName} · ${scenarioLabel(scenarioValue(context.sourceDraft.evidence), catalog)} · 对比提出问题时的现场与修复后的画面。` }),
    ]);
    const headingActions = h('div', { class: 'c-actions' });
    head.append(headingActions);
    host.append(head);

    const message = h('p', { class: 'c-error', role: 'status', hidden: true });
    const tools = h('div', { class: 'c-compare-tools' });

    const swipeBtn = h('button', { type: 'button', text: '卷帘对比', title: '左右拖动分割线直观比对修复前后画面', dataset: { compareMode: 'swipe' }, 'aria-pressed': 'true', onclick: () => setMode('swipe') });
    const splitBtn = h('button', { type: 'button', text: '并排对比', title: '左右并排展示修改前与修改后画面', dataset: { compareMode: 'split' }, 'aria-pressed': 'false', onclick: () => setMode('split') });
    const diffBtn = h('button', { type: 'button', text: '差异高亮', title: '逐像素高亮显示画面变化区域', dataset: { compareMode: 'diff' }, 'aria-pressed': 'false', onclick: () => setMode('diff') });
    const modeToggle = h('div', { class: 'c-viewseg', role: 'group', 'aria-label': '对比方式' }, [swipeBtn, splitBtn, diffBtn]);

    const revSelect = h('select', {
      class: 'c-input c-compare-rev-select',
      'aria-label': '切换目标版本',
      onchange: (event) => {
        const nextRev = event.target.value;
        if (!nextRev || nextRev === activeRevisionId) return;
        activeRevisionId = nextRev;
        void loadComparisonCapture(activeRevisionId);
        void renderChanges(0, true);
      },
    });
    if (activeRevisionId) {
      const initLabel = formatRevisionLabel(activeRevisionId);
      revSelect.append(h('option', {
        value: activeRevisionId,
        text: activeRevisionId === context.reviewRevisionId ? `${initLabel}（待验收）` : initLabel,
        selected: true,
      }));
      revSelect.value = activeRevisionId;
    } else {
      revSelect.hidden = true;
    }
    const revDropdown = enhanceSelect(revSelect, {
      size: 'sm',
      icon: 'clock',
      className: 'c-compare-rev-dropdown',
      tooltip: '选择用于对比的原型版本',
    });

    const bboxCheckbox = h('input', {
      type: 'checkbox',
      checked: showBbox,
      disabled: !annotationBox,
      onchange: (event) => {
        showBbox = Boolean(event.target.checked);
        renderStage();
      },
    });
    const bboxToggle = h('label', {
      class: 'c-compare-toggle',
      title: annotationBox ? '在对比画面上透出原始问题定位框' : '该问题没有可用的原始定位框坐标',
    }, [bboxCheckbox, '显示原始标注框']);

    tools.append(modeToggle, revDropdown, bboxToggle);
    const stageHost = h('div', { class: 'c-compare-stage-host' });
    const diffPanel = h('section', { class: 'c-diff' });
    const actions = h('div', { class: 'c-actions' });
    const backButton = h('button', {
      class: 'c-btn',
      type: 'button',
      title: '返回问题详情页',
      onclick: () => navigate(`/issues/${encodeURIComponent(reviewId)}${expectedBatchId ? `?batch=${encodeURIComponent(expectedBatchId)}` : ''}`),
    }, [iconEl('arrow-left'), h('span', { text: '返回问题详情' })]);
    actions.append(backButton);
    host.append(tools, stageHost, message, diffPanel, actions);

    // 退回修改锚定弹层 + 快捷短语芯片
    const returnInput = h('textarea', {
      class: 'c-input c-return-input',
      rows: 3,
      placeholder: '请填写退回原因，或点选上方快捷短语…',
      'aria-label': '退回原因',
    });
    const returnPopover = h('div', { class: 'c-return-popover c-popover-surface', role: 'dialog', 'aria-label': '退回修改原因', hidden: true });
    const chipRow = h('div', { class: 'c-return-chips' }, RETURN_QUICK_PHRASES.map((phrase) => h('button', {
      class: 'c-return-chip',
      type: 'button',
      text: phrase,
      dataset: { returnPhrase: phrase },
      onclick: () => {
        const current = returnInput.value.trim();
        if (!current) returnInput.value = phrase;
        else if (!current.includes(phrase)) returnInput.value = `${current}；${phrase}`;
        returnInput.focus();
      },
    })));
    const cancelReturnBtn = h('button', { class: 'c-btn c-sm c-ghost', type: 'button', text: '取消', onclick: () => closeReturnPopover() });
    const submitReturnBtn = h('button', { class: 'c-btn c-sm c-danger', type: 'button', text: '确认退回', dataset: { confirmReturn: '' }, onclick: () => void decide('return', false) });
    returnPopover.append(
      h('div', { class: 'c-muted', text: '快捷退回原因' }),
      chipRow,
      returnInput,
      h('div', { class: 'c-return-actions' }, [cancelReturnBtn, submitReturnBtn]),
    );

    const returnButton = h('button', {
      class: 'c-btn',
      type: 'button',
      'data-tooltip': '退回修改并补充原因',
      'aria-expanded': 'false',
      'aria-haspopup': 'dialog',
      onclick: () => {
        if (returnPopover.hidden) openReturnPopover();
        else closeReturnPopover();
      },
    }, [iconEl('undo'), h('span', { text: '退回修改' })]);
    const returnAnchor = h('div', { class: 'c-return-anchor' }, [returnButton, returnPopover]);

    const passButton = h('button', {
      class: 'c-btn c-primary',
      type: 'button',
      title: '确认修复效果符合预期并通过验收',
      dataset: { comparePass: '' },
      onclick: () => void decide('pass', false),
    }, [iconEl('check'), h('span', { text: '验收通过' })]);
    const passNextLabel = h('span', { text: '通过并验收下一条' });
    const passNextButton = h('button', {
      class: 'c-btn c-primary',
      type: 'button',
      title: '验收通过当前问题并直接切换至下一条待验收项',
      dataset: { comparePassNext: '' },
      hidden: true,
      onclick: () => void decide('pass', true),
    }, [iconEl('check'), passNextLabel]);

    if (issue?.status === 'readyForReview' && activeRevisionId) {
      headingActions.append(returnAnchor, passButton, passNextButton);
    }

    function adjustReturnPopoverPosition() {
      if (!returnPopover.style) return;
      returnPopover.style.left = '';
      returnPopover.style.right = '';
      returnPopover.classList?.remove?.('c-return-popover-top');
      const rect = returnPopover.getBoundingClientRect?.();
      if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.width) || rect.width <= 0) return;
      const vw = Number(window?.innerWidth) || Number(document?.documentElement?.clientWidth) || 1440;
      const vh = Number(window?.innerHeight) || Number(document?.documentElement?.clientHeight) || 900;
      if (rect.left < 8) {
        returnPopover.style.left = '0';
        returnPopover.style.right = 'auto';
      } else if (rect.right > vw - 8) {
        returnPopover.style.left = 'auto';
        returnPopover.style.right = '0';
      }
      const anchorRect = returnAnchor.getBoundingClientRect?.();
      if (rect.bottom > vh - 8 && anchorRect && anchorRect.top > rect.height + 16) {
        returnPopover.classList?.add?.('c-return-popover-top');
      }
    }

    function openReturnPopover() {
      closeAllDropdowns();
      returnPopover.hidden = false;
      returnButton.setAttribute('aria-expanded', 'true');
      adjustReturnPopoverPosition();
      returnInput.focus?.();
    }

    function closeReturnPopover() {
      if (returnPopover.hidden) return;
      returnPopover.hidden = true;
      returnPopover.classList?.remove?.('c-return-popover-top');
      returnButton.setAttribute('aria-expanded', 'false');
    }

    const onDocPointerDown = (event) => {
      if (returnPopover.hidden) return;
      if (returnAnchor.contains?.(event.target) || event.target === returnAnchor || event.target === returnButton) return;
      closeReturnPopover();
    };
    const onDocKeyDown = (event) => {
      if (event.key === 'Escape' && !returnPopover.hidden) {
        event.preventDefault();
        closeReturnPopover();
        returnButton.focus?.();
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('keydown', onDocKeyDown);
    ctx.cleanup?.(() => {
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onDocKeyDown);
      revDropdown.destroy?.();
    });

    function syncNextButton() {
      if (issue?.status !== 'readyForReview' || !activeRevisionId) return;
      if (pendingNext.length > 0) {
        passNextButton.hidden = false;
        passNextLabel.textContent = `通过并验收下一条（剩 ${pendingNext.length} 条）`;
        passButton.classList.remove('c-primary');
        passNextButton.classList.add('c-primary');
      } else {
        passNextButton.hidden = true;
        passButton.classList.add('c-primary');
      }
    }

    function setMode(nextMode) {
      mode = nextMode;
      swipeBtn.setAttribute('aria-pressed', String(mode === 'swipe'));
      splitBtn.setAttribute('aria-pressed', String(mode === 'split'));
      diffBtn.setAttribute('aria-pressed', String(mode === 'diff'));
      renderStage();
    }

    function renderSwipeStage() {
      const stage = h('section', { class: 'c-compare-stage c-compare-swipe' });
      if (captureLoading) {
        stage.append(buildSkeletonNode('正在渲染选定版本画面…'));
        return stage;
      }
      if (!context.evidence || !afterDataUrl) {
        stage.append(h('p', {
          class: 'c-muted',
          text: !context.evidence ? '缺少原始现场截图，可切换至“并排对比”查看。' : (captureError || '该版本暂无可显示的画面。'),
        }));
        return stage;
      }
      const frame = h('div', { class: 'c-swipe-frame' });
      applyExactAspectBox(frame, evidenceVpW, evidenceVpH, { maxHeightVh: 60 });
      const afterImg = h('img', {
        class: 'c-swipe-after',
        src: afterDataUrl,
        alt: '选定版本画面',
        draggable: false,
        'data-revision-id': activeRevisionId,
      });
      const beforeImg = h('img', {
        class: 'c-swipe-before',
        src: context.evidence,
        alt: '提出问题时的现场截图',
        draggable: false,
        style: { clipPath: `inset(0 ${100 - swipePos}% 0 0)` },
      });
      const syncSwipeAspect = () => {
        if (beforeImg.naturalWidth > 0 && beforeImg.naturalHeight > 0) {
          applyExactAspectBox(frame, beforeImg.naturalWidth, beforeImg.naturalHeight, { maxHeightVh: 60 });
        }
      };
      beforeImg.addEventListener?.('load', syncSwipeAspect);
      const divider = h('div', {
        class: 'c-swipe-divider',
        style: { left: `${swipePos}%` },
      });
      const handle = h('button', {
        class: 'c-swipe-handle',
        type: 'button',
        role: 'slider',
        'aria-label': '拖动对比分割线',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': String(Math.round(swipePos)),
        title: '左右拖拽或按方向键微调卷帘位置',
      }, [iconEl('swap')]);
      divider.append(handle);

      const applyPos = (next) => {
        swipePos = Math.max(0, Math.min(100, Number(next)));
        beforeImg.style.clipPath = `inset(0 ${100 - swipePos}% 0 0)`;
        divider.style.left = `${swipePos}%`;
        handle.setAttribute('aria-valuenow', String(Math.round(swipePos)));
      };

      const updateFromClientX = (clientX) => {
        const rect = frame.getBoundingClientRect?.();
        if (!rect || rect.width <= 0) return;
        const pct = ((clientX - rect.left) / rect.width) * 100;
        applyPos(pct);
      };

      let dragging = false;
      const onPointerDown = (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        dragging = true;
        handle.classList.add('c-dragging');
        try { frame.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
        updateFromClientX(event.clientX);
      };
      const onPointerMove = (event) => {
        if (!dragging) return;
        updateFromClientX(event.clientX);
      };
      const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        handle.classList.remove('c-dragging');
      };
      frame.addEventListener('pointerdown', onPointerDown);
      frame.addEventListener('pointermove', onPointerMove);
      frame.addEventListener('pointerup', endDrag);
      frame.addEventListener('pointercancel', endDrag);

      handle.addEventListener('keydown', (event) => {
        const step = event.shiftKey ? 10 : 2;
        if (event.key === 'ArrowLeft') { event.preventDefault(); applyPos(swipePos - step); }
        else if (event.key === 'ArrowRight') { event.preventDefault(); applyPos(swipePos + step); }
        else if (event.key === 'Home') { event.preventDefault(); applyPos(0); }
        else if (event.key === 'End') { event.preventDefault(); applyPos(100); }
      });

      const beforeLabel = evidenceRevisionId ? `提出问题时 · ${formatRevisionLabel(evidenceRevisionId)}` : '修改前 · 提出问题时';
      const afterLabel = activeRevisionId ? `选定版本 · ${formatRevisionLabel(activeRevisionId)}` : '修改后 · 选定版本';
      const beforeBadge = h('span', { class: 'c-compare-badge c-compare-badge-before', text: beforeLabel });
      const afterBadge = h('span', { class: 'c-compare-badge c-compare-badge-after', text: afterLabel });
      const header = h('div', { class: 'c-swipe-header' }, [beforeBadge, afterBadge]);
      const bboxLayer = buildBboxLayer(annotationBox, showBbox);
      frame.append(...[afterImg, beforeImg, bboxLayer, divider].filter(Boolean));
      stage.append(header, frame);
      return stage;
    }

    function renderSplitStage() {
      const grid = h('div', { class: 'c-compare-grid' });
      const beforePanel = h('section', { class: 'c-compare-panel' });
      const afterPanel = h('section', { class: 'c-compare-panel' });
      const beforeImages = h('div', { class: 'c-compare-images' });
      const afterImages = h('div', { class: 'c-compare-images' });
      const beforeLabel = evidenceRevisionId ? `提出问题时 · ${formatRevisionLabel(evidenceRevisionId)}` : '修改前 · 提出问题时';
      const afterLabel = activeRevisionId ? `选定版本 · ${formatRevisionLabel(activeRevisionId)}` : '修改后 · 选定版本';
      beforePanel.append(h('h2', { text: beforeLabel }), beforeImages);
      afterPanel.append(h('h2', { text: afterLabel }), afterImages);

      const wrapMediaWithBbox = (imgEl) => {
        const mediaBox = h('div', { class: 'c-compare-media-box' });
        applyExactAspectBox(mediaBox, evidenceVpW, evidenceVpH);
        imgEl.addEventListener?.('load', () => {
          if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
            applyExactAspectBox(mediaBox, imgEl.naturalWidth, imgEl.naturalHeight);
          }
        });
        mediaBox.append(...[imgEl, buildBboxLayer(annotationBox, showBbox)].filter(Boolean));
        return mediaBox;
      };

      if (context.evidence) {
        beforeImages.append(wrapMediaWithBbox(h('img', { src: context.evidence, alt: '提出问题时的现场截图' })));
      } else {
        beforeImages.append(h('p', { class: 'c-muted', text: '没有可显示的原始现场截图。' }));
      }

      if (captureLoading) {
        afterImages.append(buildSkeletonNode('正在渲染所选版本画面…'));
      } else if (afterDataUrl) {
        afterImages.append(wrapMediaWithBbox(h('img', { src: afterDataUrl, alt: '所选版本在同一页面场景中的初始画面', 'data-revision-id': activeRevisionId })));
      } else {
        afterImages.append(h('p', { class: 'c-muted', text: captureError || '该版本暂无可显示的画面。' }));
      }
      grid.append(beforePanel, afterPanel);
      return grid;
    }

    function renderDiffStage() {
      const stage = h('section', { class: 'c-compare-stage c-compare-diff' });
      if (captureLoading) {
        stage.append(buildSkeletonNode('正在渲染并计算像素差异…'));
        return stage;
      }
      if (!context.evidence || !afterDataUrl) {
        stage.append(h('p', { class: 'c-muted', text: '需要同时具备原始现场和选定版本画面才能计算像素差异。' }));
        return stage;
      }
      const summary = h('div', { class: 'c-diff-summary', text: '正在逐像素对比两帧差异…' });
      const canvasWrap = h('div', { class: 'c-swipe-frame' });
      applyExactAspectBox(canvasWrap, evidenceVpW, evidenceVpH, { maxHeightVh: 60 });
      const canvas = h('canvas', { class: 'c-diff-canvas', 'aria-label': '像素差异高亮画布' });
      canvasWrap.append(...[canvas, buildBboxLayer(annotationBox, showBbox)].filter(Boolean));
      stage.append(summary, canvasWrap);

      const currentToken = captureToken;
      void Promise.all([loadImageElement(context.evidence), loadImageElement(afterDataUrl)])
        .then(([imgA, imgB]) => {
          if (!ctx.isCurrent() || currentToken !== captureToken || !canvas.isConnected) return;
          const result = computePixelDiffOnCanvas(canvas, imgA, imgB);
          if (!result) {
            summary.textContent = '当前环境无法读取像素数据，请切换卷帘或并排对比。';
            return;
          }
          if (result.diffPixels === 0) {
            summary.textContent = '两帧像素完全一致（差异 0.00%）。';
          } else {
            const pct = (result.diffRatio * 100).toFixed(2);
            summary.textContent = `检测到约 ${pct}% 像素存在视觉变化（${result.diffPixels.toLocaleString('zh-CN')} 像素，陶土高亮标注变化区域）。`;
          }
        })
        .catch(() => {
          if (summary.isConnected) summary.textContent = '像素差异渲染失败，可切换至卷帘对比查看。';
        });
      return stage;
    }

    function renderStage() {
      if (mode === 'swipe') stageHost.replaceChildren(renderSwipeStage());
      else if (mode === 'diff') stageHost.replaceChildren(renderDiffStage());
      else stageHost.replaceChildren(renderSplitStage());
    }

    async function loadComparisonCapture(targetRev) {
      const token = ++captureToken;
      captureLoading = true;
      afterDataUrl = null;
      captureError = '';
      renderStage();
      try {
        const capture = await window.stonemarkDesktop.captureComparison({
          reviewId,
          batchId: expectedBatchId,
          revisionId: targetRev,
        });
        if (!ctx.isCurrent() || ctx.signal.aborted || token !== captureToken) return;
        if (capture?.revisionId && capture.revisionId !== targetRev) {
          captureError = '该版本暂无可显示的画面。';
        } else if (capture?.imageDataUrl) {
          afterDataUrl = capture.imageDataUrl;
        } else {
          captureError = '该版本暂无可显示的画面。';
        }
      } catch {
        if (!ctx.isCurrent() || token !== captureToken) return;
        captureError = '该版本暂无可显示的画面。';
      } finally {
        if (ctx.isCurrent() && token === captureToken) {
          captureLoading = false;
          renderStage();
        }
      }
    }

    async function renderChanges(offset, reset = false) {
      const token = reset ? ++changesToken : changesToken;
      if (reset || offset === 0) {
        diffPanel.replaceChildren(h('h2', { text: '文件变化' }));
      }
      let list = diffPanel.querySelector('.c-diff-list');
      if (!list) {
        list = h('ul', { class: 'c-diff-list' });
        diffPanel.append(list);
      }
      diffPanel.querySelector('[data-load-more-changes]')?.remove();
      try {
        const page = await window.stonemarkDesktop.revisionChanges(context.workspaceId, activeRevisionId, context.evidenceRevisionId, offset);
        if (!ctx.isCurrent() || ctx.signal.aborted || token !== changesToken) return;
        for (const change of page.changes || []) {
          const relativePath = formatRelativeChangePath(change.path);
          const kindLabel = formatChangeKindLabel(change.kind);
          const kindClass = change.kind === 'added' ? 'c-diff-added' : change.kind === 'deleted' ? 'c-diff-deleted' : 'c-diff-modified';
          list.append(h('li', { class: 'c-diff-item' }, [
            h('code', { class: 'c-diff-path', text: relativePath, title: relativePath }),
            h('span', { class: `c-diff-kind ${kindClass}`, text: kindLabel }),
          ]));
        }
        if (offset === 0 && !page.changes?.length) {
          list.remove();
          diffPanel.append(h('p', { class: 'c-muted', text: '没有可展示的文件变化。' }));
        }
        if (page.nextOffset !== null && page.nextOffset !== undefined && page.nextOffset > offset) {
          diffPanel.append(h('button', {
            class: 'c-btn c-sm',
            type: 'button',
            title: '加载更多文件变化记录',
            dataset: { loadMoreChanges: '' },
            onclick: () => void renderChanges(page.nextOffset, false),
          }, [iconEl('refresh'), h('span', { text: '加载更多变化' })]));
        }
      } catch {
        if (!ctx.isCurrent() || token !== changesToken) return;
        diffPanel.append(h('p', { class: 'c-muted', text: '当前无法读取文件变化。' }));
      }
    }

    async function loadRevisions() {
      if (!window.stonemarkDesktop?.revisionHistory || !context.workspaceId) return;
      try {
        const hist = await window.stonemarkDesktop.revisionHistory(context.workspaceId, 0);
        if (!ctx.isCurrent() || ctx.signal.aborted) return;
        const revs = hist?.revisions || [];
        if (!revs.length) return;
        const seen = new Set();
        revSelect.replaceChildren();
        for (const rev of revs) {
          if (!rev?.revisionId || seen.has(rev.revisionId)) continue;
          seen.add(rev.revisionId);
          const suffix = rev.revisionId === context.reviewRevisionId ? '（待验收）'
            : rev.revisionId === evidenceRevisionId ? '（提出时）' : '';
          revSelect.append(h('option', {
            value: rev.revisionId,
            text: `${formatRevisionLabel(rev.revisionId)}${suffix}`,
            selected: rev.revisionId === activeRevisionId,
          }));
        }
        if (activeRevisionId && !seen.has(activeRevisionId)) {
          revSelect.prepend(h('option', { value: activeRevisionId, text: formatRevisionLabel(activeRevisionId), selected: true }));
        }
        if (activeRevisionId) revSelect.value = activeRevisionId;
        revSelect.hidden = false;
        revDropdown.sync();
      } catch { /* 版本列表读取失败时保持当前版本单项 */ }
    }

    async function loadPendingQueue() {
      if (issue?.status !== 'readyForReview' || !window.stonemarkDesktop?.listFeedbackIssues) return;
      try {
        const collected = [];
        let offset = 0;
        while (offset !== null && offset !== undefined) {
          const result = await window.stonemarkDesktop.listFeedbackIssues('readyForReview', offset);
          if (!ctx.isCurrent() || ctx.signal.aborted) return;
          collected.push(...(result?.items || []));
          const next = result?.nextOffset;
          if (next === null || next === undefined || next <= offset) break;
          offset = next;
        }
        pendingNext = pickNextPendingIssues(collected, reviewId, expectedBatchId);
        syncNextButton();
      } catch { /* 队列拉取失败时保留单条验收 */ }
    }

    async function decide(decision, goNext) {
      if (busyDecision) return;
      const note = decision === 'return' ? returnInput.value.trim() : '人工验收通过';
      if (decision === 'return' && !note) {
        openReturnPopover();
        message.textContent = '退回前请填写原因或点选快捷短语。';
        message.hidden = false;
        return;
      }
      busyDecision = true;
      returnButton.disabled = true;
      submitReturnBtn.disabled = true;
      passButton.disabled = true;
      passNextButton.disabled = true;
      message.hidden = true;
      try {
        const submitRevisionId = context.reviewRevisionId || activeRevisionId;
        await window.stonemarkDesktop.decideFeedbackIssue(reviewId, submitRevisionId, decision, note, expectedBatchId);
        window.dispatchEvent(new Event('stonemark:issues-updated'));
        if (!ctx.isCurrent()) return;
        closeReturnPopover();
        if (decision === 'pass' && goNext && pendingNext.length > 0) {
          const nextItem = pendingNext[0];
          toast(`已验收通过，正在切换下一条（剩 ${Math.max(0, pendingNext.length - 1)} 条）`);
          const nextSearch = nextItem.batchId ? `?batch=${encodeURIComponent(nextItem.batchId)}` : '';
          navigate(`/issues/${encodeURIComponent(nextItem.reviewId)}/compare${nextSearch}`);
          return;
        }
        if (decision === 'pass') {
          toast(pendingNext.length === 0 ? '已验收通过，当前待验收问题已全部处理完成' : '已验收通过');
        } else {
          toast('已退回修改');
        }
        navigate(`/board?passed=${encodeURIComponent(reviewId)}`);
      } catch {
        busyDecision = false;
        returnButton.disabled = false;
        submitReturnBtn.disabled = false;
        passButton.disabled = false;
        passNextButton.disabled = false;
        message.textContent = '验收操作未能保存，请刷新后重试。';
        message.hidden = false;
        toast('验收操作未能保存，请重试。', { tone: 'error' });
      }
    }

    renderStage();
    void loadComparisonCapture(activeRevisionId);
    void renderChanges(0, true);
    void loadRevisions();
    void loadPendingQueue();
  } catch {
    if (ctx.isCurrent()) host.replaceChildren(...emptyView('验收对比读取失败', '原始现场或目标版本画面暂时不可用，请返回看板重试。'));
  }
}
