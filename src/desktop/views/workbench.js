import { navigate } from '../ui/router.js';
import { statusText, shortHistoryMessage } from './issue-data.js';
import {
  h,
  button,
  quietEmpty,
  timeline,
  toast,
  confirmDeleteDrafts,
  formatDeleteDraftsToast,
  getDefaultAIHost,
  hostDisplayName,
  hostSelectControl,
  enhanceSelect,
  createPopoverMenu,
  closeAllDropdowns,
} from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { moduleLabel, pageLabel, scenarioLabel, scenarioValue, formatRevisionLabel } from '../ui/labels.js';
import { isEnglish, onLocaleChange } from '../ui/i18n.js';
import { registerWorkbenchKeyHandler } from '../ui/shortcuts.js';
import { createWorkbenchNav, getAdjacentPages, positionPopoverToTrigger } from '../ui/workbench-nav.js';

const ONBOARDING_STORAGE_KEY = 'stonemark.onboarding.v1';
const STAGE_HANDOFF_TTL_MS = 15000;
const REV_PAGE_SIZE = 20;

function readOnboardingState() {
  const fallback = { dismissed: false, steps: { browse: false, annotate: false, handoff: false } };
  try {
    const raw = globalThis.localStorage?.getItem?.(ONBOARDING_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      dismissed: Boolean(parsed.dismissed),
      steps: {
        browse: Boolean(parsed.steps?.browse),
        annotate: Boolean(parsed.steps?.annotate),
        handoff: Boolean(parsed.steps?.handoff),
      },
    };
  } catch {
    return fallback;
  }
}

function writeOnboardingState(state) {
  try {
    globalThis.localStorage?.setItem?.(ONBOARDING_STORAGE_KEY, JSON.stringify({
      dismissed: Boolean(state?.dismissed),
      steps: {
        browse: Boolean(state?.steps?.browse),
        annotate: Boolean(state?.steps?.annotate),
        handoff: Boolean(state?.steps?.handoff),
      },
    }));
  } catch { /* 忽略隐私模式或无持久化环境 */ }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const VIEWPORT_PRESETS = [
  { id: 'responsive', icon: 'monitor', label: '自适应', shortLabel: '自适应', compactLabel: '自适应', dim: '随画布', input: { mode: 'responsive', zoom: 'fit' } },
  { id: 'desktop', icon: 'monitor', label: '桌面 1440×900', shortLabel: '桌面 1440', compactLabel: '1440', dim: '1440×900', input: { mode: 'desktop', width: 1440, height: 900, zoom: 'fit' } },
  { id: 'laptop', icon: 'laptop', label: '笔记本 1280×800', shortLabel: '笔记本 1280', compactLabel: '1280', dim: '1280×800', input: { mode: 'custom', width: 1280, height: 800, zoom: 'fit' } },
  { id: 'tablet', icon: 'tablet', label: '平板 768×1024', shortLabel: '平板 768', compactLabel: '768', dim: '768×1024', input: { mode: 'custom', width: 768, height: 1024, zoom: 'fit' } },
  { id: 'mobile', icon: 'smartphone', label: '手机 390×844', shortLabel: '手机 390', compactLabel: '390', dim: '390×844', input: { mode: 'mobile', width: 390, height: 844, zoom: 'fit' } },
];

const ZOOM_PRESET_ITEMS = [
  { id: 'fit', label: '适应窗口', shortcut: '0', scale: null },
  { id: '50', label: '50%', shortcut: '', scale: 0.5 },
  { id: '100', label: '100%', shortcut: '1', scale: 1 },
  { id: '150', label: '150%', shortcut: '', scale: 1.5 },
  { id: '200', label: '200%', shortcut: '', scale: 2 },
];

export function mountWorkbench(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-workbench-view' });
  const header = h('header', { class: 'c-page-head c-workbench-head' });
  const artboardFrame = h('div', { class: 'c-artboard-frame', 'aria-hidden': 'true' });
  const canvasFreezeImg = h('img', { class: 'c-canvas-freeze-frame', alt: '', 'aria-hidden': 'true', hidden: true });
  const canvasSlot = h('div', { class: 'c-artboard c-product-canvas', id: 'c-product-canvas' }, [artboardFrame, canvasFreezeImg]);
  const loadingBar = h('div', { class: 'c-canvas-loading-bar', 'aria-hidden': 'true' });
  const canvasWrap = h('div', { class: 'c-canvas' }, [loadingBar, canvasSlot]);
  const canvasBar = h('div', { class: 'c-canvas-bar', role: 'region', 'aria-label': '画布停靠控制栏' });
  const stage = h('section', { class: 'c-stage' }, [canvasWrap, canvasBar]);
  const lower = h('div', { class: 'c-workbench c-product-workbench' });
  const left = h('section', { class: 'c-wb-left' });
  const recentHost = h('div', { class: 'c-wb-recent-host' });
  const onboardingHost = h('div', { class: 'c-wb-onboarding-host' });
  const right = h('section', { class: 'c-wb-right' }, [recentHost, onboardingHost]);
  const body = h('div', { class: 'c-workbench-body' });
  const emptyGuideHost = h('div', { class: 'c-quiet-empty-stage', hidden: true, dataset: { quietEmptyStage: 'workbench' } });
  lower.append(left, right);
  body.append(stage, lower, emptyGuideHost);
  page.append(header, body);
  root.replaceChildren(page);

  const chosen = new Set();
  let current = window.stonemarkViewBridge?.snapshot?.() || {};
  let viewportState = { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false };
  let viewportMode = 'responsive';
  let pendingReturnStage = null;
  const incomingHandoff = window.__stonemarkStageHandoff;
  if (
    incomingHandoff
    && incomingHandoff.direction === 'to-workbench'
    && Date.now() - (Number(incomingHandoff.createdAt) || 0) < STAGE_HANDOFF_TTL_MS
    && (!incomingHandoff.workspaceId || !current.workspaceId || incomingHandoff.workspaceId === current.workspaceId)
  ) {
    delete window.__stonemarkStageHandoff;
    if (incomingHandoff.viewport?.mode) {
      viewportState = { ...viewportState, ...incomingHandoff.viewport };
      viewportMode = viewportState.mode;
    }
    pendingReturnStage = incomingHandoff;
  }
  let onboardingState = readOnboardingState();
  let enteringAnnotate = false;
  let selectedHost = getDefaultAIHost();
  let renderSerial = 0;
  let sendButton = null;
  let zoomControls = null;
  let modeButtons = null;
  let barLeft = null;
  let barRight = null;
  let barResetBtn = null;
  let zoomHudEl = null;
  let zoomHudTimer = null;
  let internalIssuesUpdate = false;
  let stagePanning = false;
  let stagePanPointerId = null;
  let previewLoading = false;
  let previewLoadingTimer = null;
  let locatedRowTimer = null;
  let customVpDialog = null;
  let customVpOwner = null;
  let sceneDropdown = null;
  let vpPopoverMenu = null;
  let morePopoverMenu = null;
  let zoomPopoverMenu = null;
  let hostSelectDropdown = null;
  let canvasBoundToSlot = false;
  let revExtraItems = [];
  let revNextOffset = current.history?.nextOffset ?? null;
  let revHasMoreOverride = false;
  let revVisibleLimit = REV_PAGE_SIZE;
  let revLoadingMore = false;
  let revSearchQuery = '';
  let revFilterMode = 'all';
  let revBaselineOverride = null;
  let revPopoverEl = null;
  let revPopoverCleanup = null;
  let revTriggerEl = null;
  let revWrapEl = null;
  let revCompatSelectEl = null;
  let renderRevPopoverContent = null;
  let workbenchNav = null;

  const isWorkspaceOpen = (snap = current) => Boolean(snap?.context?.kind === 'workspace' && snap?.workspaceId);

  const renderEmptyGuide = () => {
    emptyGuideHost.replaceChildren(quietEmpty({
      icon: 'workbench',
      title: '尚未选择要打开的原型项目',
      description: '从项目列表中选择任意原型即可进入画布预览、标注问题与录制流程。',
      actions: [
        button('返回项目列表', {
          tone: 'primary',
          dataset: { emptyGoProjects: '' },
          onClick: () => navigate('/projects'),
        }),
      ],
      dataset: { quietEmpty: 'workbench' },
    }));
  };

  const syncWorkspacePresence = () => {
    const hasWs = isWorkspaceOpen();
    body.classList.toggle('c-is-no-project', !hasWs);
    header.hidden = !hasWs;
    stage.hidden = !hasWs;
    lower.hidden = !hasWs;
    emptyGuideHost.hidden = hasWs;
    if (!hasWs) {
      if (!emptyGuideHost.children.length) renderEmptyGuide();
      if (canvasBoundToSlot) {
        canvasBoundToSlot = false;
        void window.stonemarkViewBridge?.bindCanvas?.(null);
      }
    } else if (!canvasBoundToSlot) {
      canvasBoundToSlot = true;
      void window.stonemarkViewBridge?.bindCanvas?.(canvasSlot);
    }
    return hasWs;
  };

  const isMacPlatform = window.stonemarkDesktop?.platform === 'darwin';
  const zoomModLabel = isMacPlatform ? '⌘' : 'Ctrl';
  const zoomPercentText = () => `${Math.max(10, Math.round((Number(viewportState.displayScale) || 1) * 100))}%`;

  const matchPresetId = (vp = viewportState) => {
    if (vp.mode === 'responsive') return 'responsive';
    if (vp.mode === 'mobile') return 'mobile';
    if (vp.mode === 'desktop') return 'desktop';
    if (vp.mode === 'custom') {
      if (vp.width === 1280 && vp.height === 800) return 'laptop';
      if (vp.width === 768 && vp.height === 1024) return 'tablet';
      return 'custom';
    }
    return 'responsive';
  };

  const viewportButtonIcon = () => {
    const presetId = matchPresetId(viewportState);
    const matched = VIEWPORT_PRESETS.find((item) => item.id === presetId);
    if (matched) return matched.icon;
    const w = Number(viewportState.width) || 1280;
    if (w <= 480) return 'smartphone';
    if (w <= 900) return 'tablet';
    return 'monitor';
  };

  const viewportButtonLabel = () => {
    const presetId = matchPresetId(viewportState);
    const matched = VIEWPORT_PRESETS.find((item) => item.id === presetId);
    if (matched) return matched.compactLabel;
    return `${viewportState.width || 1280}×${viewportState.height || 800}`;
  };

  const viewportCaption = () => {
    if (viewportState.mode === 'responsive') {
      const rw = Number(viewportState.width) || 0;
      const rh = Number(viewportState.height) || 0;
      return rw > 0 && rh > 0 ? `自适应 ${rw} × ${rh}` : '自适应 · 随画布';
    }
    const w = viewportState.width || 1440;
    const hVal = viewportState.height || 900;
    if (viewportState.mode === 'mobile') return `手机 ${w} × ${hVal}`;
    if (viewportState.mode === 'custom') {
      if (w === 1280 && hVal === 800) return `笔记本 ${w} × ${hVal}`;
      if (w === 768 && hVal === 1024) return `平板 ${w} × ${hVal}`;
      return `自定义 ${w} × ${hVal}`;
    }
    return `桌面 ${w} × ${hVal}`;
  };

  const flashZoomHud = (label) => {
    if (!zoomHudEl) return;
    zoomHudEl.textContent = label;
    zoomHudEl.classList.add('c-show');
    if (zoomHudTimer !== null) clearTimeout(zoomHudTimer);
    zoomHudTimer = setTimeout(() => {
      zoomHudTimer = null;
      zoomHudEl?.classList.remove('c-show');
    }, 1100);
    zoomHudTimer?.unref?.();
  };

  const setPreviewLoading = (next) => {
    const active = Boolean(next);
    if (previewLoadingTimer !== null) {
      clearTimeout(previewLoadingTimer);
      previewLoadingTimer = null;
    }
    if (active) {
      previewLoadingTimer = setTimeout(() => {
        previewLoadingTimer = null;
        if (previewLoading) setPreviewLoading(false);
      }, 6000);
      previewLoadingTimer?.unref?.();
    }
    if (previewLoading === active) return;
    previewLoading = active;
    canvasWrap.classList.toggle('c-is-loading', active);
    canvasWrap.dataset.previewLoading = active ? 'true' : 'false';
    updateCanvasBar();
  };

  const pagePopoverCanvasOwner = Symbol('workbench-page-popover');
  const revPopoverCanvasOwner = Symbol('workbench-rev-popover');
  const sceneDropdownCanvasOwner = Symbol('workbench-scene-dropdown');
  const vpMenuCanvasOwner = Symbol('workbench-vp-menu');
  const zoomMenuCanvasOwner = Symbol('workbench-zoom-menu');
  const moreMenuCanvasOwner = Symbol('workbench-more-menu');
  const hostSelectCanvasOwner = Symbol('workbench-host-select');
  const frozenOverlayOwners = new Set();
  const overlayFreezeTokens = new Map();

  const hideCanvasFreezeFrame = () => {
    canvasFreezeImg.hidden = true;
    if (typeof canvasFreezeImg.removeAttribute === 'function') canvasFreezeImg.removeAttribute('src');
    else canvasFreezeImg.src = '';
  };

  const rectsOverlap = (a, b) => Boolean(
    a && b
    && a.width > 0 && a.height > 0
    && b.width > 0 && b.height > 0
    && a.left < b.right && a.right > b.left
    && a.top < b.bottom && a.bottom > b.top,
  );

  const releaseOverlayCanvasFreeze = (owner) => {
    overlayFreezeTokens.set(owner, (overlayFreezeTokens.get(owner) || 0) + 1);
    if (!frozenOverlayOwners.delete(owner)) return;
    const restorePromise = window.stonemarkReviewCanvas?.restore?.(owner);
    void Promise.resolve(restorePromise).catch(() => undefined).finally(() => {
      if (frozenOverlayOwners.size === 0) hideCanvasFreezeFrame();
    });
  };

  const syncOverlayCanvasFreeze = (owner, popoverRect) => {
    const slotRect = typeof canvasSlot.getBoundingClientRect === 'function' ? canvasSlot.getBoundingClientRect() : null;
    const overlapsCanvas = rectsOverlap(popoverRect, slotRect);
    if (!overlapsCanvas) {
      releaseOverlayCanvasFreeze(owner);
      return;
    }
    if (frozenOverlayOwners.has(owner)) return;
    const token = (overlayFreezeTokens.get(owner) || 0) + 1;
    overlayFreezeTokens.set(owner, token);
    const needSnapshot = frozenOverlayOwners.size === 0 && typeof window.stonemarkDesktop?.snapshotPreviewFrame === 'function';
    frozenOverlayOwners.add(owner);
    void (async () => {
      if (needSnapshot) {
        try {
          const snap = await window.stonemarkDesktop.snapshotPreviewFrame();
          if (overlayFreezeTokens.get(owner) !== token || !ctx.isCurrent?.()) return;
          if (snap?.dataUrl && snap?.bounds?.width > 0 && snap?.bounds?.height > 0) {
            canvasFreezeImg.style.left = `${snap.bounds.x}px`;
            canvasFreezeImg.style.top = `${snap.bounds.y}px`;
            canvasFreezeImg.style.width = `${snap.bounds.width}px`;
            canvasFreezeImg.style.height = `${snap.bounds.height}px`;
            canvasFreezeImg.src = snap.dataUrl;
            await canvasFreezeImg.decode?.().catch(() => undefined);
            if (overlayFreezeTokens.get(owner) !== token || !ctx.isCurrent?.()) return;
            canvasFreezeImg.hidden = false;
          }
        } catch { /* 截图不可用时仍继续挂起防原生画布裁切弹层 */ }
      }
      if (overlayFreezeTokens.get(owner) !== token || !ctx.isCurrent?.()) return;
      await window.stonemarkReviewCanvas?.suspend?.(owner);
      if (overlayFreezeTokens.get(owner) !== token || !ctx.isCurrent?.()) {
        void window.stonemarkReviewCanvas?.restore?.(owner);
        if (frozenOverlayOwners.size === 0) hideCanvasFreezeFrame();
      }
    })();
  };

  const closePagePopover = ({ restoreFocus = false } = {}) => {
    workbenchNav?.closePagePopover({ restoreFocus });
  };

  const closeRevisionPopover = ({ restoreFocus = false } = {}) => {
    if (revPopoverCleanup) {
      revPopoverCleanup();
      revPopoverCleanup = null;
    }
    if (revPopoverEl) {
      revPopoverEl.remove();
      revPopoverEl = null;
    }
    renderRevPopoverContent = null;
    page.classList.remove('c-rev-open');
    releaseOverlayCanvasFreeze(revPopoverCanvasOwner);
    if (revTriggerEl) {
      revTriggerEl.setAttribute('aria-expanded', 'false');
      revTriggerEl.classList.remove('c-open');
      if (restoreFocus) revTriggerEl.focus?.();
    }
  };

  const closeCustomPopovers = () => {
    closeRevisionPopover();
    closePagePopover();
  };

  const closeNonPagePopovers = () => {
    closeRevisionPopover();
    closeAllDropdowns();
  };

  const closeActivePopover = () => {
    closeNonPagePopovers();
    closePagePopover();
  };

  const destroyHeaderDropdowns = () => {
    sceneDropdown?.destroy?.();
    sceneDropdown = null;
    vpPopoverMenu?.destroy?.();
    vpPopoverMenu = null;
    morePopoverMenu?.destroy?.();
    morePopoverMenu = null;
  };

  const destroyCanvasBarMenus = () => {
    zoomPopoverMenu?.destroy?.();
    zoomPopoverMenu = null;
  };

  const destroyItemsDropdowns = () => {
    hostSelectDropdown?.destroy?.();
    hostSelectDropdown = null;
  };

  const bindMenuTriggerKeys = (triggerEl, getMenu) => {
    triggerEl.addEventListener('keydown', (event) => {
      if (triggerEl.disabled) return;
      const menu = getMenu();
      if (!menu || menu.isOpen()) return;
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        menu.open({ initialFocus: 'selected' });
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        menu.open({ initialFocus: 'last' });
      }
    });
  };

  const closeCustomViewportDialog = () => {
    if (customVpDialog) {
      if (customVpDialog.open) customVpDialog.close();
      customVpDialog.remove();
      customVpDialog = null;
    }
    if (customVpOwner) {
      const owner = customVpOwner;
      customVpOwner = null;
      void window.stonemarkReviewCanvas?.restore?.(owner);
    }
  };

  const syncArtboardFrame = () => {
    const rect = viewportState.artboardRect;
    if (!rect || !(rect.width > 0 && rect.height > 0)) {
      artboardFrame.hidden = true;
      return;
    }
    artboardFrame.hidden = false;
    artboardFrame.style.left = `${rect.x}px`;
    artboardFrame.style.top = `${rect.y}px`;
    artboardFrame.style.width = `${rect.width}px`;
    artboardFrame.style.height = `${rect.height}px`;
  };

  const buildStageSnapshot = () => ({
    workspaceId: current.workspaceId || null,
    pageId: current.preview?.pageId || null,
    pagePath: current.preview?.pagePath || null,
    revisionId: current.preview?.revisionId || null,
    scenarioId: current.preview?.scenarioId ?? null,
    viewport: {
      mode: viewportState.mode,
      width: viewportState.width,
      height: viewportState.height,
      zoom: viewportState.zoom,
      displayScale: viewportState.displayScale,
      isCustomZoom: Boolean(viewportState.isCustomZoom),
      panX: Number(viewportState.panX) || 0,
      panY: Number(viewportState.panY) || 0,
      isPanned: Boolean(viewportState.isPanned),
      handMode: Boolean(viewportState.handMode),
      ...(viewportState.artboardRect ? { artboardRect: { ...viewportState.artboardRect } } : {}),
    },
    capturedAt: Date.now(),
  });

  const enterAnnotate = async (targetUrl = '/workbench/annotate') => {
    if (enteringAnnotate) return;
    enteringAnnotate = true;
    const stageSnapshot = buildStageSnapshot();
    const hasDelayOrRelocate = /[?&](delay|relocate)=/.test(targetUrl);
    const canPreCapture = Boolean(
      !hasDelayOrRelocate
      && !previewLoading
      && current.workspaceId
      && current.context?.kind === 'workspace'
      && current.preview
      && typeof window.stonemarkDesktop?.beginReview === 'function',
    );
    let captured = null;
    try {
      if (canPreCapture) {
        try {
          captured = await window.stonemarkDesktop.beginReview('annotate');
        } catch {
          captured = null;
        }
      }
      if (!ctx.isCurrent?.()) {
        if (captured?.editorId) void window.stonemarkDesktop?.endReview?.(captured.editorId)?.catch?.(() => undefined);
        return;
      }
      window.__stonemarkStageHandoff = {
        direction: 'to-annotate',
        workspaceId: current.workspaceId || null,
        stage: stageSnapshot,
        captured: captured?.image?.dataUrl ? captured : null,
        createdAt: Date.now(),
      };
      navigate(targetUrl);
    } finally {
      enteringAnnotate = false;
    }
  };

  const renderOnboardingCard = () => {
    if (onboardingState.dismissed) {
      onboardingHost.replaceChildren();
      return;
    }
    const stepsMeta = [
      { key: 'browse', num: '1', label: '浏览与缩放页面', action: () => void stepZoom('in') },
      { key: 'annotate', num: '2', label: '切到标注记下 1 条问题', action: () => void enterAnnotate('/workbench/annotate') },
      { key: 'handoff', num: '3', label: '交给 AI 并体验对比验收', action: () => navigate('/handoff') },
    ];
    const doneCount = stepsMeta.filter((item) => onboardingState.steps[item.key]).length;
    const allDone = doneCount === stepsMeta.length;

    const dismissOnboarding = () => {
      onboardingState = { ...onboardingState, dismissed: true };
      writeOnboardingState(onboardingState);
      onboardingHost.replaceChildren();
    };

    const head = h('div', { class: 'c-onboarding-head' }, [
      h('strong', { class: 'c-onboarding-title', text: '首次评审指南' }),
      h('span', { class: 'c-onboarding-progress', dataset: { onboardingProgress: '' }, text: `${doneCount}/${stepsMeta.length}` }),
      button(iconEl('close'), {
        class: 'c-ghost c-sm c-onboarding-dismiss',
        'data-tooltip': '关闭首次引导',
        'aria-label': '关闭首次引导',
        dataset: { onboardingDismiss: '' },
        onClick: dismissOnboarding,
      }),
    ]);

    const list = h('ol', { class: 'c-onboarding-list' }, stepsMeta.map((step) => {
      const done = Boolean(onboardingState.steps[step.key]);
      return h('li', {
        class: `c-onboarding-step${done ? ' c-done' : ''}`,
        dataset: { onboardingStep: step.key, done: String(done) },
      }, [
        h('span', { class: 'c-onboarding-check', 'aria-hidden': 'true' }, [
          done ? iconEl('check') : step.num,
        ]),
        h('button', {
          type: 'button',
          class: 'c-onboarding-step-text',
          onClick: step.action,
        }, [step.label]),
      ]);
    }));

    const cardChildren = [head, list];
    if (allDone) {
      cardChildren.push(h('div', { class: 'c-onboarding-celebrate', dataset: { onboardingComplete: '' } }, [
        h('span', { class: 'c-onboarding-celebrate-icon', 'aria-hidden': 'true' }, [iconEl('sparkles')]),
        h('div', { class: 'c-onboarding-celebrate-copy' }, [
          h('strong', { text: '首次评审闭环已完成' }),
          h('span', { text: '你已完成浏览、标注与 AI 验收体验。' }),
        ]),
        button('知道了', {
          class: 'c-sm c-onboarding-celebrate-btn',
          dataset: { onboardingFinish: '' },
          onClick: dismissOnboarding,
        }),
      ]));
    }

    onboardingHost.replaceChildren(h('section', {
      class: `c-onboarding-card${allDone ? ' c-onboarding-done' : ''}`,
      'aria-label': '首次评审指南',
      dataset: { onboardingCard: '' },
    }, cardChildren));
  };

  const markOnboardingStep = (stepKey) => {
    if (onboardingState.dismissed) return;
    if (!stepKey || onboardingState.steps[stepKey]) return;
    onboardingState = {
      ...onboardingState,
      steps: { ...onboardingState.steps, [stepKey]: true },
    };
    writeOnboardingState(onboardingState);
    renderOnboardingCard();
  };

  const stepZoom = async (action, { silentHud = false } = {}) => {
    try {
      const applied = await window.stonemarkDesktop?.stepCanvasZoom?.(action);
      if (applied?.mode) {
        syncViewportState(applied);
        markOnboardingStep('browse');
        if (!silentHud) flashZoomHud(action === 'reset' ? `适应窗口 · ${zoomPercentText()}` : zoomPercentText());
      }
      return applied;
    } catch {
      return null;
    }
  };

  const applyZoomPreset = async (presetId) => {
    if (presetId === 'fit') {
      await stepZoom('reset');
      return;
    }
    const target = Number(presetId) / 100;
    if (!Number.isFinite(target) || target <= 0) return;
    if (typeof window.stonemarkDesktop?.stepCanvasZoom !== 'function') return;
    let latest = viewportState;
    for (let step = 0; step < 16; step += 1) {
      const currentScale = Number(latest?.displayScale) || 1;
      if (Math.abs(currentScale - target) <= 0.015) break;
      const dir = target > currentScale ? 'in' : 'out';
      const applied = await stepZoom(dir, { silentHud: true });
      if (!applied?.mode) break;
      const nextScale = Number(applied.displayScale) || currentScale;
      latest = applied;
      if (Math.abs(nextScale - currentScale) < 1e-4) break;
      if ((dir === 'in' && nextScale >= target - 0.015) || (dir === 'out' && nextScale <= target + 0.015)) break;
    }
    flashZoomHud(zoomPercentText());
  };

  const toggleHandMode = async (forced) => {
    const target = typeof forced === 'boolean' ? forced : !viewportState.handMode;
    try {
      const applied = await window.stonemarkDesktop?.setCanvasHandMode?.(target);
      if (applied?.mode) syncViewportState(applied);
    } catch { /* 忽略短暂不可用的抓手模式切换 */ }
  };

  const applyViewportInput = async (input) => {
    try {
      const applied = await window.stonemarkDesktop?.setPreviewViewport?.(input, current.workspaceId);
      if (applied?.mode) syncViewportState(applied);
      return applied;
    } catch {
      window.stonemarkReviewMessage?.('视口切换失败，请重试。');
      return null;
    }
  };

  const openCustomViewportDialog = async () => {
    closeActivePopover();
    closeCustomViewportDialog();
    const host = document.querySelector('.c-ui') || document.body;
    const owner = Symbol('custom-viewport-dialog');
    customVpOwner = owner;
    await window.stonemarkReviewCanvas?.suspend?.(owner);
    if (!ctx.isCurrent?.() || customVpOwner !== owner) {
      void window.stonemarkReviewCanvas?.restore?.(owner);
      return;
    }

    const defaultW = viewportState.width >= 240 ? Math.round(viewportState.width) : 1280;
    const defaultH = viewportState.height >= 240 ? Math.round(viewportState.height) : 800;
    const widthInput = h('input', { class: 'c-input', type: 'number', min: '240', max: '2560', step: '1', value: String(defaultW), 'aria-label': '视口宽度' });
    const heightInput = h('input', { class: 'c-input', type: 'number', min: '240', max: '2560', step: '1', value: String(defaultH), 'aria-label': '视口高度' });
    const errorEl = h('p', { class: 'c-error', hidden: true });

    const presetChips = h('div', { class: 'c-wb-vp-presets' }, VIEWPORT_PRESETS.filter((p) => p.input.width && p.input.height).map((preset) =>
      button(`${preset.shortLabel} (${preset.dim})`, {
        class: 'c-sm c-wb-vp-preset-chip',
        onClick: () => {
          widthInput.value = String(preset.input.width);
          heightInput.value = String(preset.input.height);
          errorEl.hidden = true;
        },
      }),
    ));

    const swapBtn = button(iconEl('swap'), {
      class: 'c-sm c-wb-vp-swap',
      'data-tooltip': '交换宽高',
      'aria-label': '交换宽高',
      onClick: () => {
        const w = widthInput.value;
        widthInput.value = heightInput.value;
        heightInput.value = w;
        errorEl.hidden = true;
      },
    });

    const submitForm = async (event) => {
      event.preventDefault();
      const w = Number(widthInput.value);
      const hVal = Number(heightInput.value);
      if (!Number.isInteger(w) || w < 240 || w > 2560 || !Number.isInteger(hVal) || hVal < 240 || hVal > 2560) {
        errorEl.textContent = '自定义宽高需为 240–2560 之间的整数。';
        errorEl.hidden = false;
        return;
      }
      closeCustomViewportDialog();
      const applied = await applyViewportInput({ mode: 'custom', width: w, height: hVal, zoom: 'fit' });
      if (applied?.mode) toast(`已切换自定义视口：${w} × ${hVal}`);
    };

    const form = h('form', { class: 'c-prompt-form', onSubmit: (event) => { void submitForm(event); } }, [
      h('h2', { text: '自定义预览视口' }),
      h('p', { class: 'c-muted', text: '选择常用设备断点或输入自定义宽高（240–2560 px）。' }),
      presetChips,
      h('div', { class: 'c-wb-vp-fields' }, [
        h('label', { class: 'c-prompt-label' }, [h('span', { text: '宽 (px)' }), widthInput]),
        swapBtn,
        h('label', { class: 'c-prompt-label' }, [h('span', { text: '高 (px)' }), heightInput]),
      ]),
      errorEl,
      h('div', { class: 'c-prompt-actions' }, [
        button('取消', { onClick: closeCustomViewportDialog }),
        button('应用视口', { tone: 'primary', type: 'submit' }),
      ]),
    ]);

    const dialog = h('dialog', { class: 'c-prompt-dialog c-wb-vp-dialog', 'aria-label': '自定义预览视口' }, [form]);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeCustomViewportDialog();
    });
    customVpDialog = dialog;
    host.append(dialog);
    dialog.showModal?.();
    widthInput.focus?.();
    widthInput.select?.();
  };

  const buildViewportMenuItems = () => {
    const activeId = matchPresetId(viewportState);
    return [
      ...VIEWPORT_PRESETS.map((preset) => ({
        id: preset.id,
        label: preset.shortLabel,
        meta: preset.dim,
        icon: preset.icon,
        selected: preset.id === activeId,
      })),
      { type: 'separator' },
      {
        id: 'custom',
        label: '自定义宽高…',
        meta: activeId === 'custom' ? `${viewportState.width}×${viewportState.height}` : '240–2560',
        icon: 'settings',
        selected: activeId === 'custom',
      },
    ];
  };

  const buildZoomPresetMenuItems = () => {
    const currentScale = Number(viewportState.displayScale) || 1;
    const isFit = !viewportState.isCustomZoom && !viewportState.isPanned;
    return ZOOM_PRESET_ITEMS.map((item) => ({
      id: item.id,
      label: item.label,
      shortcut: item.shortcut || '',
      selected: item.id === 'fit' ? isFit : (!isFit && Math.abs(currentScale - item.scale) <= 0.02),
      dataset: { zoomPreset: item.id },
    }));
  };

  const buildCanvasBar = () => {
    barLeft = h('div', { class: 'c-canvas-bar-left' });

    const browseBtn = button(
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('eye', 'c-wb-mode-svg')]),
      {
        class: 'c-icon-tool c-icon-tool-sm c-wb-mode-btn c-on',
        'aria-label': '浏览模式',
        'aria-pressed': 'true',
        'data-tooltip': '浏览模式',
        'data-tooltip-kbd': 'V',
        dataset: { wbMode: 'browse' },
        onClick: () => {
          if (viewportState.handMode) void toggleHandMode(false);
          else navigate('/workbench');
        },
      },
    );
    const handBtn = button(
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('hand', 'c-wb-mode-svg')]),
      {
        class: 'c-icon-tool c-icon-tool-sm c-wb-mode-btn c-wb-hand-btn',
        'aria-label': '抓手模式',
        'aria-pressed': String(Boolean(viewportState.handMode)),
        'data-tooltip': '抓手模式',
        'data-tooltip-kbd': 'H',
        dataset: { wbMode: 'hand', canvasHand: '' },
        onClick: () => void toggleHandMode(),
      },
    );
    const annotateBtn = button(
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('annotate', 'c-wb-mode-svg')]),
      {
        class: 'c-icon-tool c-icon-tool-sm c-wb-mode-btn',
        'aria-label': '标注模式',
        'aria-pressed': 'false',
        'data-tooltip': '标注模式',
        'data-tooltip-kbd': 'C',
        dataset: { wbMode: 'annotate' },
        onClick: () => void enterAnnotate('/workbench/annotate'),
      },
    );
    const recordBtn = button(
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('record', 'c-wb-mode-svg')]),
      {
        class: 'c-icon-tool c-icon-tool-sm c-wb-mode-btn',
        'aria-label': '录制流程',
        'aria-pressed': 'false',
        'data-tooltip': '录制流程',
        'data-tooltip-kbd': 'R',
        dataset: { wbMode: 'record' },
        onClick: () => navigate('/workbench/record'),
      },
    );
    const presentBtn = button(
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('present', 'c-wb-mode-svg')]),
      {
        class: 'c-icon-tool c-icon-tool-sm c-wb-mode-btn',
        'aria-label': '演示模式',
        'aria-pressed': 'false',
        'data-tooltip': '演示模式',
        'data-tooltip-kbd': 'P',
        dataset: { wbMode: 'present' },
        onClick: () => navigate('/present'),
      },
    );
    const modeDock = h('div', { class: 'c-wb-mode-dock', role: 'toolbar', 'aria-label': '工作台模式', dataset: { wbModeDock: '' } }, [
      browseBtn,
      handBtn,
      annotateBtn,
      recordBtn,
      presentBtn,
    ]);
    modeButtons = { browse: browseBtn, hand: handBtn, annotate: annotateBtn, record: recordBtn, present: presentBtn };

    const zoomMod = zoomModLabel;
    const zoomPillHost = h('div', { class: 'c-wb-zoom c-wb-zoom-pill', role: 'group', 'aria-label': '画布缩放' });
    const zoomOutBtn = button(iconEl('minus'), {
      class: 'c-sm c-wb-zoom-btn',
      'aria-label': '缩小画布',
      'data-tooltip': '缩小画布',
      'data-tooltip-kbd': `${zoomMod}-`,
      dataset: { canvasZoom: 'out' },
      onClick: () => void stepZoom('out'),
    });
    destroyCanvasBarMenus();
    const zoomPctEl = h('span', { class: 'c-wb-zoom-pct', text: zoomPercentText() });
    const zoomValueBtn = button([zoomPctEl, iconEl('chevron-down', 'c-wb-zoom-caret-icon')], {
      class: 'c-sm c-wb-zoom-value',
      'aria-label': '缩放比例预设',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      'data-tooltip': '缩放比例预设',
      'data-tooltip-kbd': '0 / 1',
      dataset: { canvasZoom: 'reset', canvasZoomMenu: '' },
      onClick: (event) => {
        const hasPopoverHost = Boolean(
          typeof window.stonemarkDesktop?.showContextMenu === 'function'
          || document.querySelector?.('.c-ui'),
        );
        if (hasPopoverHost && zoomPopoverMenu) {
          event.stopPropagation();
          zoomPopoverMenu.toggle();
        } else {
          void stepZoom('reset');
        }
      },
    });
    zoomPopoverMenu = createPopoverMenu({
      trigger: zoomValueBtn,
      role: 'menu',
      ariaLabel: '缩放比例预设',
      className: 'c-wb-zoom-menu',
      placement: 'top-end',
      minWidth: 156,
      items: buildZoomPresetMenuItems,
      onSelect: (item) => {
        if (item?.id) void applyZoomPreset(item.id);
      },
      onOpenChange: (opened) => {
        if (opened) closeCustomPopovers();
      },
      onBoundsChange: (rect) => syncOverlayCanvasFreeze(zoomMenuCanvasOwner, rect),
    });
    bindMenuTriggerKeys(zoomValueBtn, () => zoomPopoverMenu);
    const zoomInBtn = button(iconEl('plus'), {
      class: 'c-sm c-wb-zoom-btn',
      'aria-label': '放大画布',
      'data-tooltip': '放大画布',
      'data-tooltip-kbd': `${zoomMod}+`,
      dataset: { canvasZoom: 'in' },
      onClick: () => void stepZoom('in'),
    });
    zoomPillHost.append(zoomOutBtn, zoomValueBtn, zoomInBtn);

    barResetBtn = button(iconEl('fit'), {
      class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined c-canvas-bar-reset',
      'aria-label': '重置视图（适应窗口）',
      'data-tooltip': '重置视图（适应窗口）',
      'data-tooltip-kbd': '0',
      hidden: true,
      dataset: { canvasResetBar: '' },
      onClick: () => void stepZoom('reset'),
    });
    zoomHudEl = h('span', { class: 'c-wb-zoom-hud', 'aria-live': 'polite' });
    barRight = h('div', { class: 'c-canvas-bar-right' }, [zoomHudEl, barResetBtn, zoomPillHost]);

    zoomControls = { out: zoomOutBtn, value: zoomValueBtn, pct: zoomPctEl, in: zoomInBtn, hand: handBtn };
    canvasBar.replaceChildren(barLeft, modeDock, barRight);
  };

  const updateCanvasBar = () => {
    if (!barLeft) buildCanvasBar();
    const isAdjusted = Boolean(viewportState.isCustomZoom || viewportState.isPanned);
    const handActive = Boolean(viewportState.handMode);
    canvasWrap.classList.toggle('c-hand-mode', handActive);
    const scaleTag = isAdjusted
      ? `${zoomPercentText()}${viewportState.isPanned ? ' · 已平移' : ''}`
      : `${zoomPercentText()} · 适应窗口`;
    const hintText = handActive
      ? '抓手模式：滚轮直接缩放 · 左键拖动画布 · 按 Esc 退出'
      : isMacPlatform
        ? '⌘+滚轮或双指捏合缩放 · 空格+拖动画布 · 双击空白处复位'
        : `${zoomModLabel}+滚轮或空白处滚轮缩放 · 空格/中键拖动画布 · 双击空白处复位`;
    barLeft.replaceChildren(
      h('span', { class: 'c-canvas-bar-meta', text: `${viewportCaption()} · ${scaleTag}` }),
      ...(previewLoading ? [h('span', { class: 'c-canvas-loading-pill' }, [h('i', { class: 'c-canvas-loading-dot', 'aria-hidden': 'true' }), '正在加载页面…'])] : []),
      h('span', { class: 'c-canvas-bar-hint', text: hintText }),
    );
    if (barResetBtn) barResetBtn.hidden = !isAdjusted;
    if (modeButtons) {
      modeButtons.browse.classList.toggle('c-on', !handActive);
      modeButtons.browse.setAttribute('aria-pressed', String(!handActive));
      modeButtons.hand.classList.toggle('c-on', handActive);
      modeButtons.hand.setAttribute('aria-pressed', String(handActive));
    }
  };

  const updateZoomControls = () => {
    syncArtboardFrame();
    updateCanvasBar();
    if (!zoomControls) return;
    const scale = Number(viewportState.displayScale) || 1;
    const isAdjusted = Boolean(viewportState.isCustomZoom || viewportState.isPanned);
    const handActive = Boolean(viewportState.handMode);
    zoomControls.pct.textContent = zoomPercentText();
    zoomControls.value.classList.toggle('c-is-custom', isAdjusted);
    zoomControls.out.disabled = scale <= 0.251 && Boolean(viewportState.isCustomZoom);
    zoomControls.in.disabled = scale >= 2.999;
    if (zoomControls.hand) {
      zoomControls.hand.classList.toggle('c-on', handActive);
      zoomControls.hand.setAttribute('aria-pressed', String(handActive));
    }
  };

  const emitIssuesUpdated = () => {
    internalIssuesUpdate = true;
    try { window.dispatchEvent(new Event('stonemark:issues-updated')); }
    finally { internalIssuesUpdate = false; }
  };

  const formatSendButtonText = () => {
    const hostName = hostDisplayName(selectedHost);
    return isEnglish() ? `Send to ${hostName} (${chosen.size})` : `交给 ${hostName}（${chosen.size}）`;
  };

  const formatSelectionNoteText = () => {
    if (isEnglish()) {
      if (!chosen.size) return 'No issues selected';
      return `${chosen.size} issue${chosen.size === 1 ? '' : 's'} selected`;
    }
    return chosen.size ? `已选择 ${chosen.size} 条问题` : '尚未选择问题';
  };

  let currentIssueIds = [];
  let selectAllButton = null;

  const isAllIssuesSelected = () => currentIssueIds.length > 0 && currentIssueIds.every((id) => chosen.has(id));

  const formatSelectAllButtonText = () => {
    const allSelected = isAllIssuesSelected();
    if (isEnglish()) return allSelected ? 'Deselect All' : 'Select All';
    return allSelected ? '取消全选' : '全选';
  };

  const updateSelection = () => {
    if (sendButton) { sendButton.textContent = formatSendButtonText(); sendButton.disabled = chosen.size === 0; }
    if (selectAllButton) {
      selectAllButton.textContent = formatSelectAllButtonText();
      selectAllButton.setAttribute('aria-pressed', String(isAllIssuesSelected()));
    }
    const note = left.querySelector('.c-wb-selection-note');
    if (note) note.textContent = formatSelectionNoteText();
  };

  const pages = () => current.index?.pages?.filter((item) => item.status === 'present') || [];

  const refreshPreview = () => {
    if (typeof window.stonemarkRequestPreviewAction === 'function') {
      void window.stonemarkRequestPreviewAction(() => window.stonemarkDesktop?.retry?.());
    } else {
      void window.stonemarkDesktop?.retry?.();
    }
  };

  const openInBrowser = () => {
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);
    if (isWorkspace && preview?.revisionId) {
      void window.stonemarkDesktop?.openRevision?.(current.workspaceId, preview.revisionId, scenarioValue(preview), true, preview.pageId ?? undefined);
    } else {
      void window.stonemarkDesktop?.external?.(preview?.revisionId, scenarioValue(preview));
    }
  };

  const resetRevisionPopoverState = () => {
    revExtraItems = [];
    revNextOffset = current.history?.nextOffset ?? null;
    revHasMoreOverride = false;
    revVisibleLimit = REV_PAGE_SIZE;
    revLoadingMore = false;
    revSearchQuery = '';
    revFilterMode = 'all';
    revBaselineOverride = null;
  };

  const getMergedRevisions = () => {
    const baseList = Array.isArray(current.history?.revisions) ? current.history.revisions : [];
    const merged = [];
    const seen = new Set();
    for (const rev of [...baseList, ...revExtraItems]) {
      if (!rev?.revisionId || seen.has(rev.revisionId)) continue;
      seen.add(rev.revisionId);
      merged.push(rev);
    }
    const latestRev = current.history?.latestRevisionId || merged[0]?.revisionId || '';
    const baselineRev = revBaselineOverride || current.history?.baseline?.revisionId || '';
    const currentRev = current.preview?.revisionId || latestRev || '';
    const nextOffset = revHasMoreOverride ? revNextOffset : (current.history?.nextOffset ?? revNextOffset);
    return { items: merged, latestRev, baselineRev, currentRev, nextOffset };
  };

  const formatRevisionTime = (createdAt) => {
    if (!createdAt) return '';
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) return String(createdAt);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    if (diffMs >= 0 && diffMs < 60_000) return isEnglish() ? 'Just now' : '刚刚';
    if (diffMs >= 60_000 && diffMs < 3_600_000) {
      const mins = Math.max(1, Math.floor(diffMs / 60_000));
      return isEnglish() ? `${mins}m ago` : `${mins} 分钟前`;
    }
    if (diffMs >= 3_600_000 && diffMs < 86_400_000 && now.getDate() === date.getDate()) {
      const hrs = Math.max(1, Math.floor(diffMs / 3_600_000));
      return isEnglish() ? `${hrs}h ago` : `${hrs} 小时前`;
    }
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (
      date.getFullYear() === yesterday.getFullYear()
      && date.getMonth() === yesterday.getMonth()
      && date.getDate() === yesterday.getDate()
    ) {
      return isEnglish() ? `Yesterday ${hh}:${mm}` : `昨天 ${hh}:${mm}`;
    }
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    if (date.getFullYear() === now.getFullYear()) return `${month}/${day} ${hh}:${mm}`;
    return `${date.getFullYear()}/${month}/${day}`;
  };

  const formatRevisionSummary = (rev) => {
    const note = String(rev?.summary || rev?.note || rev?.message || '').trim();
    if (note) return note;
    if (Number(rev?.pageCount) > 0) {
      const n = Number(rev.pageCount);
      return isEnglish() ? `${n} page${n === 1 ? '' : 's'}` : `${n} 个页面`;
    }
    if (Number(rev?.fileCount) > 0) {
      const n = Number(rev.fileCount);
      return isEnglish() ? `${n} file${n === 1 ? '' : 's'}` : `${n} 个文件`;
    }
    return rev?.createdAt ? '' : (isEnglish() ? 'Snapshot saved' : '已留存快照');
  };

  const formatRevTriggerText = (currentRev, { isLatest, isBaseline, totalCount }) => {
    const base = formatRevisionLabel(currentRev, { short: false });
    if (totalCount <= 1) return base;
    if (isLatest) return formatRevisionLabel(currentRev, { isLatest: true, short: false });
    if (isBaseline) return `${base} · ${isEnglish() ? 'Baseline' : '基线'}`;
    return base;
  };

  const matchesRevisionQuery = (rev, rawQuery, { isLatest, isBaseline, isCurrent }) => {
    const trimmed = String(rawQuery || '').trim().toLowerCase();
    if (!trimmed) return true;
    const id = String(rev?.revisionId || '');
    const numMatch = id.match(/(\d+)/);
    const revNum = numMatch ? Number(numMatch[1]) : null;
    const exactVersionMatch = trimmed.match(/^(?:第\s*0*(\d+)\s*版|r[-_.\s]?0*(\d+)|v(?:er(?:sion)?)?[-_.\s]?0*(\d+))$/iu);
    if (exactVersionMatch && revNum !== null) {
      const wanted = Number(exactVersionMatch[1] || exactVersionMatch[2] || exactVersionMatch[3]);
      return revNum === wanted;
    }
    const tokens = trimmed.split(/\s+/u).filter(Boolean);
    const haystack = [
      id,
      numMatch ? numMatch[1] : '',
      formatRevisionLabel(id, { locale: 'zh-CN', short: false }),
      formatRevisionLabel(id, { locale: 'en-US', short: false }),
      formatRevisionTime(rev?.createdAt),
      rev?.summary || '',
      rev?.note || '',
      rev?.message || '',
      formatRevisionSummary(rev),
      isLatest ? '最新 latest' : '',
      isBaseline ? '基线 baseline' : '',
      isCurrent ? '当前 current' : '',
    ].join(' ').toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  };

  const syncRevisionTriggerAndCompat = () => {
    const { items, latestRev, baselineRev, currentRev, nextOffset } = getMergedRevisions();
    const totalCount = items.length;
    const isSingle = totalCount <= 1 && (nextOffset === null || nextOffset === undefined);
    if (revTriggerEl) {
      const textNode = revTriggerEl.querySelector('.c-rev-trigger-text');
      const label = formatRevTriggerText(currentRev, {
        isLatest: currentRev === latestRev,
        isBaseline: currentRev === baselineRev,
        totalCount: isSingle ? 1 : Math.max(totalCount, 2),
      });
      if (textNode) textNode.textContent = label;
      revTriggerEl.classList.toggle('c-rev-trigger-single', isSingle);
      revTriggerEl.dataset.currentRevision = currentRev;
      revTriggerEl.dataset.revisionCount = String(totalCount);
    }
    if (revCompatSelectEl) {
      revCompatSelectEl.replaceChildren(...items.map((rev) => h('option', {
        value: rev.revisionId,
        text: formatRevisionLabel(rev.revisionId, {
          isBaseline: rev.revisionId === baselineRev,
          isLatest: rev.revisionId === latestRev && items.length > 1,
          short: true,
        }),
        selected: rev.revisionId === currentRev,
      })));
      revCompatSelectEl.value = currentRev;
    }
  };

  const refreshRevisions = () => {
    if (current.workspaceId) void window.stonemarkDesktop?.refreshRevisions?.(current.workspaceId);
  };

  const setAsBaseline = async (targetRevisionId = null, { toastMode = 'demo' } = {}) => {
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);
    const revisionId = targetRevisionId || preview?.revisionId;
    if (!isWorkspace || !revisionId) return false;
    try {
      const entryPageId = preview?.pageId || preview?.entryPageId || current.index?.project?.entryPageId;
      if (!entryPageId) throw new Error('缺少入口页面');
      await window.stonemarkDesktop?.setRevisionBaseline?.({
        workspaceId: current.workspaceId,
        revisionId,
        entryPageId,
        scenarioId: scenarioValue(preview) ?? null,
      });
      if (!ctx.isCurrent?.()) return false;
      revBaselineOverride = revisionId;
      syncRevisionTriggerAndCompat();
      renderRevPopoverContent?.();
      toast(
        toastMode === 'acceptance'
          ? `已将 ${formatRevisionLabel(revisionId)} 设为验收基线。`
          : `已将 ${formatRevisionLabel(revisionId)} 设为演示基线。`,
      );
      return true;
    } catch {
      window.stonemarkReviewMessage?.(
        toastMode === 'acceptance'
          ? '设置验收基线失败，请稍后重试。'
          : '设置演示基线失败，请稍后重试。',
      );
      return false;
    }
  };

  const openRevisionVersion = (revisionId) => {
    if (!revisionId || !current.workspaceId) return;
    const preview = current.preview;
    closeRevisionPopover();
    if (revCompatSelectEl) revCompatSelectEl.value = revisionId;
    void window.stonemarkDesktop?.openRevision?.(
      current.workspaceId,
      revisionId,
      scenarioValue(preview),
      false,
      preview?.pageId ?? undefined,
    );
  };

  const loadMoreRevisions = async (filteredCount) => {
    if (revLoadingMore) return;
    const { nextOffset } = getMergedRevisions();
    if (filteredCount > revVisibleLimit) {
      revVisibleLimit += REV_PAGE_SIZE;
      renderRevPopoverContent?.();
      return;
    }
    if (nextOffset === null || nextOffset === undefined || !current.workspaceId) return;
    if (typeof window.stonemarkDesktop?.revisionHistory !== 'function') return;
    const targetWorkspaceId = current.workspaceId;
    revLoadingMore = true;
    renderRevPopoverContent?.();
    try {
      const pageData = await window.stonemarkDesktop.revisionHistory(targetWorkspaceId, nextOffset);
      if (!ctx.isCurrent?.() || current.workspaceId !== targetWorkspaceId) return;
      const incoming = Array.isArray(pageData?.revisions) ? pageData.revisions : [];
      if (incoming.length) {
        revExtraItems = [...revExtraItems, ...incoming];
      }
      revHasMoreOverride = true;
      const returnedNext = pageData?.nextOffset ?? null;
      revNextOffset = returnedNext !== null && returnedNext !== undefined && returnedNext > nextOffset ? returnedNext : null;
      revVisibleLimit += REV_PAGE_SIZE;
      syncRevisionTriggerAndCompat();
    } catch {
      if (ctx.isCurrent?.()) toast('加载更多历史版本失败，请稍后重试。', { tone: 'error' });
    } finally {
      revLoadingMore = false;
      if (ctx.isCurrent?.()) renderRevPopoverContent?.();
    }
  };

  const openRevisionPopover = () => {
    if (revPopoverEl) {
      closeRevisionPopover();
      return;
    }
    closeAllDropdowns();
    closeActivePopover();
    revVisibleLimit = REV_PAGE_SIZE;

    const popover = h('div', {
      class: 'c-rev-popover c-popover-surface',
      role: 'dialog',
      'aria-label': '历史版本',
      dataset: { revPopover: '' },
    });

    const headTitle = h('strong', { class: 'c-rev-popover-title', text: '历史版本' });
    const refreshBtn = button(iconEl('refresh'), {
      class: 'c-icon-tool c-icon-tool-sm c-rev-head-btn',
      'aria-label': '刷新版本',
      'data-tooltip': '刷新版本',
      dataset: { revRefresh: '' },
      onClick: () => {
        refreshRevisions();
        toast('已刷新历史版本列表');
      },
    });
    const headTop = h('div', { class: 'c-rev-head-top' }, [headTitle, refreshBtn]);

    let visibleRevItems = [];
    let revActiveIdx = -1;

    const syncRevActiveRow = ({ scroll = false } = {}) => {
      const rows = [...listWrap.querySelectorAll('.c-rev-item')];
      rows.forEach((row, idx) => {
        row.classList.toggle('c-is-active', idx === revActiveIdx);
      });
      if (scroll && revActiveIdx >= 0 && rows[revActiveIdx]) {
        rows[revActiveIdx].scrollIntoView?.({ block: 'nearest' });
      }
    };

    const searchInput = h('input', {
      type: 'search',
      class: 'c-rev-search-input',
      value: revSearchQuery,
      placeholder: '搜索版本号、时间或摘要…',
      'aria-label': '搜索历史版本',
      dataset: { revSearch: '' },
    });
    const searchClearBtn = button(iconEl('close'), {
      class: 'c-icon-tool c-icon-tool-sm c-rev-search-clear',
      'aria-label': '清空搜索',
      'data-tooltip': '清空搜索',
      hidden: !revSearchQuery,
      dataset: { revSearchClear: '' },
      onClick: () => {
        revSearchQuery = '';
        revActiveIdx = 0;
        searchInput.value = '';
        searchClearBtn.hidden = true;
        revVisibleLimit = REV_PAGE_SIZE;
        renderContent();
        searchInput.focus?.();
      },
    });
    searchInput.addEventListener('input', (event) => {
      revSearchQuery = String(event.target?.value ?? '');
      revActiveIdx = 0;
      searchClearBtn.hidden = !revSearchQuery;
      revVisibleLimit = REV_PAGE_SIZE;
      renderContent();
    });
    const searchWrap = h('div', { class: 'c-rev-search-wrap' }, [
      iconEl('search', 'c-rev-search-icon'),
      searchInput,
      searchClearBtn,
    ]);

    const filterAllBtn = button('全部', {
      class: `c-rev-filter-btn${revFilterMode === 'all' ? ' c-on' : ''}`,
      role: 'tab',
      'aria-selected': String(revFilterMode === 'all'),
      dataset: { revFilter: 'all' },
      onClick: () => {
        if (revFilterMode === 'all') return;
        revFilterMode = 'all';
        revActiveIdx = 0;
        revVisibleLimit = REV_PAGE_SIZE;
        syncFilterTabs();
        renderContent();
      },
    });
    const filterKeyBtn = button('基线与最新', {
      class: `c-rev-filter-btn${revFilterMode === 'key' ? ' c-on' : ''}`,
      role: 'tab',
      'aria-selected': String(revFilterMode === 'key'),
      dataset: { revFilter: 'key' },
      onClick: () => {
        if (revFilterMode === 'key') return;
        revFilterMode = 'key';
        revActiveIdx = 0;
        revVisibleLimit = REV_PAGE_SIZE;
        syncFilterTabs();
        renderContent();
      },
    });
    const syncFilterTabs = () => {
      filterAllBtn.classList.toggle('c-on', revFilterMode === 'all');
      filterAllBtn.setAttribute('aria-selected', String(revFilterMode === 'all'));
      filterKeyBtn.classList.toggle('c-on', revFilterMode === 'key');
      filterKeyBtn.setAttribute('aria-selected', String(revFilterMode === 'key'));
    };
    const filterSeg = h('div', { class: 'c-rev-filter-seg', role: 'tablist', 'aria-label': '筛选历史版本' }, [
      filterAllBtn,
      filterKeyBtn,
    ]);

    const popoverHead = h('div', { class: 'c-rev-popover-head' }, [headTop, searchWrap, filterSeg]);
    const listWrap = h('div', { class: 'c-rev-list', role: 'listbox', 'aria-label': '历史版本列表', dataset: { revList: '' } });
    const popoverFoot = h('div', { class: 'c-rev-popover-foot', dataset: { revFooter: '' } });

    const renderContent = () => {
      const { items, latestRev, baselineRev, currentRev, nextOffset } = getMergedRevisions();
      const hasServerMore = nextOffset !== null && nextOffset !== undefined;
      const isSingleVersion = items.length === 1 && !hasServerMore;

      const filtered = items.filter((rev) => {
        const isLatest = rev.revisionId === latestRev;
        const isBaseline = Boolean(baselineRev && rev.revisionId === baselineRev);
        const isCurrent = rev.revisionId === currentRev;
        if (revFilterMode === 'key' && !isLatest && !isBaseline) return false;
        return matchesRevisionQuery(rev, revSearchQuery, { isLatest, isBaseline, isCurrent });
      });

      const visibleItems = filtered.slice(0, revVisibleLimit);
      visibleRevItems = visibleItems;
      if (!visibleItems.length) {
        revActiveIdx = -1;
      } else if (revActiveIdx < 0) {
        const curIdx = visibleItems.findIndex((rev) => rev.revisionId === currentRev);
        revActiveIdx = curIdx >= 0 ? curIdx : 0;
      } else if (revActiveIdx >= visibleItems.length) {
        revActiveIdx = visibleItems.length - 1;
      }
      listWrap.replaceChildren();

      if (!visibleItems.length) {
        const hasFilters = Boolean(revSearchQuery.trim() || revFilterMode !== 'all');
        listWrap.append(h('div', { class: 'c-rev-empty', dataset: { revEmpty: '' } }, [
          h('span', { class: 'c-rev-empty-text', text: hasFilters ? '没有匹配的历史版本' : '暂无历史版本记录' }),
          hasFilters
            ? button('清空筛选', {
              class: 'c-sm c-ghost c-rev-empty-clear',
              dataset: { revClearFilters: '' },
              onClick: () => {
                revSearchQuery = '';
                revFilterMode = 'all';
                revActiveIdx = 0;
                searchInput.value = '';
                searchClearBtn.hidden = true;
                syncFilterTabs();
                revVisibleLimit = REV_PAGE_SIZE;
                renderContent();
              },
            })
            : null,
        ]));
      } else {
        visibleItems.forEach((rev, idx) => {
          const isLatest = rev.revisionId === latestRev;
          const isBaseline = Boolean(baselineRev && rev.revisionId === baselineRev);
          const isCurrent = rev.revisionId === currentRev;
          const isFocused = idx === revActiveIdx;
          const timeStr = formatRevisionTime(rev.createdAt);
          const summaryStr = formatRevisionSummary(rev);
          const metaParts = [timeStr, summaryStr].filter(Boolean);

          const badges = [];
          if (isLatest) badges.push(h('span', { class: 'c-rev-badge c-rev-badge-latest', dataset: { revBadge: 'latest' }, text: '最新' }));
          if (isBaseline) badges.push(h('span', { class: 'c-rev-badge c-rev-badge-baseline', dataset: { revBadge: 'baseline' }, text: '基线' }));
          if (isCurrent) badges.push(h('span', { class: 'c-rev-badge c-rev-badge-current', dataset: { revBadge: 'current' }, text: '当前' }));

          const rowMain = h('button', {
            type: 'button',
            class: 'c-rev-item-main',
            dataset: { revSelect: rev.revisionId },
            onClick: () => openRevisionVersion(rev.revisionId),
          }, [
            h('span', { class: 'c-rev-item-top' }, [
              h('span', { class: 'c-rev-item-title', text: formatRevisionLabel(rev.revisionId, { short: false }) }),
              badges.length ? h('span', { class: 'c-rev-badges' }, badges) : null,
            ]),
            metaParts.length
              ? h('span', { class: 'c-rev-item-meta', text: metaParts.join(' · ') })
              : null,
          ]);

          const baselineBtn = button(iconEl('check'), {
            class: `c-icon-tool c-icon-tool-sm c-rev-row-btn${isBaseline ? ' c-on' : ''}`,
            'aria-label': isBaseline ? '当前验收基线' : '设为验收基线',
            'data-tooltip': isBaseline ? '当前验收基线' : '设为验收基线',
            disabled: isBaseline,
            dataset: { revSetBaseline: rev.revisionId },
            onClick: (event) => {
              event.stopPropagation();
              void setAsBaseline(rev.revisionId, { toastMode: 'acceptance' });
            },
          });

          const compareBtn = !isLatest
            ? button(iconEl('compare'), {
              class: 'c-icon-tool c-icon-tool-sm c-rev-row-btn',
              'aria-label': '与最新对比',
              'data-tooltip': '与最新对比',
              dataset: { revCompare: rev.revisionId },
              onClick: (event) => {
                event.stopPropagation();
                closeRevisionPopover();
                const q = new URLSearchParams({ revision: rev.revisionId });
                if (latestRev) q.set('to', latestRev);
                navigate(`/compare?${q.toString()}`);
              },
            })
            : null;

          const rowActions = h('div', { class: 'c-rev-item-actions' }, [baselineBtn, compareBtn]);
          const rowEl = h('div', {
            class: `c-rev-item${isCurrent ? ' c-is-current' : ''}${isFocused ? ' c-is-active' : ''}`,
            role: 'option',
            'aria-selected': String(isCurrent),
            dataset: { revItem: rev.revisionId, revIndex: String(idx) },
            onMouseenter: () => {
              if (revActiveIdx === idx) return;
              revActiveIdx = idx;
              syncRevActiveRow({ scroll: false });
            },
          }, [rowMain, rowActions]);
          listWrap.append(rowEl);
        });
      }

      if (filtered.length > revVisibleLimit || hasServerMore) {
        const loadMoreBtn = button(
          revLoadingMore ? '正在加载更多版本…' : '加载更多历史版本',
          {
            class: 'c-sm c-rev-load-more',
            disabled: revLoadingMore,
            dataset: { revLoadMore: '' },
            onClick: () => void loadMoreRevisions(filtered.length),
          },
        );
        listWrap.append(loadMoreBtn);
      }

      if (isSingleVersion) {
        listWrap.append(h('p', {
          class: 'c-rev-single-hint',
          dataset: { revSingleHint: '' },
          text: '修改本地原型文件后会自动留存新版本，方便随时回看或对比验收',
        }));
      }

      const countText = hasServerMore
        ? `共 ${items.length}+ 个版本`
        : `共 ${items.length} 个版本`;
      const isViewingOld = Boolean(currentRev && latestRev && currentRev !== latestRev);
      const footNodes = [
        h('span', { class: 'c-rev-foot-count', dataset: { revTotalCount: '' }, text: countText }),
      ];
      if (isViewingOld) {
        footNodes.push(button('切到最新版', {
          class: 'c-sm c-rev-jump-latest',
          dataset: { revJumpLatest: '' },
          onClick: () => openRevisionVersion(latestRev),
        }));
      }
      popoverFoot.replaceChildren(...footNodes);
    };

    const handleRevNavKeyDown = (event) => {
      if (!visibleRevItems.length) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        revActiveIdx = revActiveIdx < 0 ? 0 : (revActiveIdx + 1) % visibleRevItems.length;
        syncRevActiveRow({ scroll: true });
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        revActiveIdx = revActiveIdx < 0
          ? visibleRevItems.length - 1
          : (revActiveIdx - 1 + visibleRevItems.length) % visibleRevItems.length;
        syncRevActiveRow({ scroll: true });
      } else if (event.key === 'Home' && event.target !== searchInput) {
        event.preventDefault();
        event.stopPropagation();
        revActiveIdx = 0;
        syncRevActiveRow({ scroll: true });
      } else if (event.key === 'End' && event.target !== searchInput) {
        event.preventDefault();
        event.stopPropagation();
        revActiveIdx = visibleRevItems.length - 1;
        syncRevActiveRow({ scroll: true });
      } else if (event.key === 'Enter' && event.target === searchInput) {
        event.preventDefault();
        event.stopPropagation();
        const chosenRev = visibleRevItems[revActiveIdx];
        if (chosenRev?.revisionId) openRevisionVersion(chosenRev.revisionId);
      }
    };
    searchInput.addEventListener('keydown', handleRevNavKeyDown);
    popover.addEventListener('keydown', (event) => {
      if (event.target === searchInput) return;
      handleRevNavKeyDown(event);
    });

    popover.append(popoverHead, listWrap, popoverFoot);
    renderRevPopoverContent = renderContent;
    renderContent();

    const onWheelStop = (event) => {
      event.stopPropagation();
    };
    const onDocPointerDown = (event) => {
      if (revWrapEl?.contains?.(event.target) || popover.contains?.(event.target)) return;
      closeRevisionPopover();
    };
    const onDocKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRevisionPopover({ restoreFocus: true });
      }
    };
    const syncRevPopoverPosition = () => {
      if (!revPopoverEl || !revTriggerEl) return;
      const rect = positionPopoverToTrigger(revPopoverEl, revTriggerEl, page, { gap: 4, edgePadding: 8, preferredWidth: 332 });
      syncOverlayCanvasFreeze(revPopoverCanvasOwner, rect);
    };
    const onRevWinResize = () => syncRevPopoverPosition();
    popover.addEventListener('wheel', onWheelStop);
    document.addEventListener?.('pointerdown', onDocPointerDown, true);
    document.addEventListener?.('keydown', onDocKeyDown, true);
    window.addEventListener?.('resize', onRevWinResize);
    revPopoverCleanup = () => {
      popover.removeEventListener('wheel', onWheelStop);
      document.removeEventListener?.('pointerdown', onDocPointerDown, true);
      document.removeEventListener?.('keydown', onDocKeyDown, true);
      window.removeEventListener?.('resize', onRevWinResize);
    };

    revPopoverEl = popover;
    page.classList.add('c-rev-open');
    if (revTriggerEl) {
      revTriggerEl.setAttribute('aria-expanded', 'true');
      revTriggerEl.classList.add('c-open');
    }
    page.append(popover);
    syncRevPopoverPosition();
    searchInput.focus?.();
  };

  const handleWorkbenchAction = async (actionId) => {
    if (!actionId || !ctx.isCurrent?.()) return;
    switch (actionId) {
      case 'refresh':
        refreshPreview();
        break;
      case 'open-external':
        openInBrowser();
        break;
      case 'refresh-revisions':
        refreshRevisions();
        break;
      case 'set-baseline':
        await setAsBaseline();
        break;
      case 'reset-view':
        await stepZoom('reset');
        break;
      case 'annotate-element':
        void enterAnnotate('/workbench/annotate?mode=element');
        break;
      case 'annotate-region':
        void enterAnnotate('/workbench/annotate?mode=region');
        break;
      default:
        break;
    }
  };

  const buildMoreMenuItems = () => {
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);
    const items = [
      { id: 'refresh', label: '刷新', icon: 'refresh' },
      { id: 'open-external', label: '在浏览器打开', icon: 'external' },
      { id: 'refresh-revisions', label: '刷新版本', icon: 'clock', disabled: !isWorkspace },
    ];
    if (isWorkspace) {
      items.push({ id: 'set-baseline', label: '设为演示基线', icon: 'check', disabled: !preview?.revisionId });
    }
    items.push(
      { type: 'separator' },
      { id: 'reset-view', label: '重置视图', icon: 'fit' },
    );
    return items;
  };

  const openPageById = (targetPageId) => {
    const preview = current.preview;
    if (!targetPageId || !preview?.workspaceId || !preview?.revisionId) return;
    if (typeof window.stonemarkDesktop?.openPage !== 'function') return;
    closePagePopover();
    if (targetPageId === preview.pageId) return;
    markOnboardingStep('browse');
    setPreviewLoading(true);
    void Promise.resolve(window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), targetPageId))
      .catch(() => undefined)
      .finally(() => { if (ctx.isCurrent?.()) setPreviewLoading(false); });
  };

  /**
   * 仅检查是否存在会消费或阻断方向键导航的弹层、弹窗或下拉菜单。
   * 供壳层快捷键与画布转发信号共同复用，避免交互冲突。
   */
  const safeQueryOverlay = (selector) => {
    if (typeof document === 'undefined' || typeof document?.querySelector !== 'function') return null;
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  };

  const hasVisibleDropdownMenu = () => {
    if (safeQueryOverlay('[data-dropdown-menu]:not([hidden])')) return true;
    if (typeof document !== 'undefined' && typeof document?.querySelectorAll === 'function') {
      try {
        const nodes = document.querySelectorAll('[data-dropdown-menu]');
        for (const node of nodes || []) {
          if (node && !node.hidden && !(typeof node.hasAttribute === 'function' && node.hasAttribute('hidden'))) {
            return true;
          }
        }
      } catch { /* 忽略非标准 DOM 实现差异 */ }
    }
    return false;
  };

  const hasBlockingOverlayOpen = () => {
    if (workbenchNav?.isPagePopoverOpen?.()) return true;
    if (revPopoverEl) return true;
    if (customVpDialog?.open) return true;
    if (
      sceneDropdown?.isOpen?.()
      || vpPopoverMenu?.isOpen?.()
      || morePopoverMenu?.isOpen?.()
      || zoomPopoverMenu?.isOpen?.()
      || hostSelectDropdown?.isOpen?.()
    ) {
      return true;
    }
    if (
      safeQueryOverlay('dialog[open]')
      || safeQueryOverlay('.c-modal-mask.c-show')
      || safeQueryOverlay('.c-cmdk.c-show')
      || safeQueryOverlay('.c-dropdown.c-open')
      || safeQueryOverlay('[data-page-popover]')
      || safeQueryOverlay('.c-rev-popover')
      || hasVisibleDropdownMenu()
    ) {
      return true;
    }
    return false;
  };

  /**
   * 工作台浏览模式按方向切换上一页或下一页，与顶部「上一页 / 下一页」按钮行为保持一致。
   * @param {'prev' | 'next'} direction
   * @returns {boolean} 是否成功发起切页
   */
  const stepPage = (direction) => {
    if (direction !== 'prev' && direction !== 'next') return false;
    if (!ctx.isCurrent?.() || !isWorkspaceOpen() || previewLoading) return false;
    const preview = current.preview;
    if (!preview?.workspaceId || !preview?.revisionId) return false;
    const allPages = current.index?.pages?.filter((item) => item.status === 'present') || [];
    if (allPages.length < 2) return false;
    const { prevPage, nextPage } = getAdjacentPages(allPages, preview.pageId || '');
    const target = direction === 'prev' ? prevPage : nextPage;
    if (!target?.pageId) return false;
    openPageById(target.pageId);
    return true;
  };

  workbenchNav = createWorkbenchNav({
    container: page,
    getState: () => ({
      workspaceId: current.workspaceId || '',
      index: current.index || null,
      project: current.project || null,
      pages: current.index?.pages?.filter((item) => item.status === 'present') || [],
      activePageId: current.preview?.pageId || '',
      emptyTabText: '暂无已登记页面',
    }),
    onBackProjects: () => navigate('/projects'),
    onSelectPage: (item) => openPageById(item.pageId),
    onBeforeOpenPopover: () => closeNonPagePopovers(),
    onPopoverBoundsChange: (rect) => syncOverlayCanvasFreeze(pagePopoverCanvasOwner, rect),
    tabAriaLabel: '项目页面',
  });

  const renderHeader = () => {
    destroyHeaderDropdowns();
    closeActivePopover();
    header.replaceChildren(h('div', { class: 'c-workbench-heading c-sr-only' }, [h('h1', { text: '工作台' })]));
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);

    workbenchNav.renderBreadcrumb();
    workbenchNav.renderNavHistory();

    const actions = h('div', { class: 'c-wb-toolbar-actions' });
    const scenarios = current.index?.project?.scenarios || current.index?.scenarios || [];
    if (isWorkspace && scenarios.length) {
      const currentScene = scenarioValue(preview) || '';
      const sceneSelect = h('select', { class: 'c-wb-select', 'aria-label': '演示场景', onChange: (event) => {
        if (preview?.revisionId) void window.stonemarkDesktop?.openRevision?.(current.workspaceId, preview.revisionId, event.target.value || null, false, preview.pageId ?? undefined);
      } }, [h('option', { value: '', text: '默认场景', selected: !currentScene }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios), selected: scenarioValue(item) === currentScene }))]);
      sceneSelect.value = currentScene;
      sceneDropdown = enhanceSelect(sceneSelect, {
        size: 'sm',
        icon: 'layers',
        className: 'c-wb-scene-dropdown',
        tooltip: '切换演示场景',
        placement: 'bottom-start',
        matchTriggerWidth: false,
        minWidth: 152,
        onOpenChange: (opened) => {
          if (opened) closeCustomPopovers();
        },
        onBoundsChange: (rect) => syncOverlayCanvasFreeze(sceneDropdownCanvasOwner, rect),
      });
      sceneDropdown.sync();
      actions.append(sceneDropdown);
    }

    const { items: mergedRevisions, latestRev, baselineRev, currentRev, nextOffset } = getMergedRevisions();
    revTriggerEl = null;
    revWrapEl = null;
    revCompatSelectEl = null;
    if (isWorkspace && mergedRevisions.length) {
      const isSingle = mergedRevisions.length === 1 && (nextOffset === null || nextOffset === undefined);
      const triggerLabel = formatRevTriggerText(currentRev, {
        isLatest: currentRev === latestRev,
        isBaseline: currentRev === baselineRev,
        totalCount: isSingle ? 1 : Math.max(mergedRevisions.length, 2),
      });
      const revTrigger = button([
        iconEl('clock', 'c-rev-trigger-icon'),
        h('span', { class: 'c-rev-trigger-text', text: triggerLabel }),
        iconEl('chevron-down', 'c-rev-trigger-caret'),
      ], {
        class: `c-sm c-rev-trigger${isSingle ? ' c-rev-trigger-single' : ''}`,
        'aria-label': '版本历史',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        'data-tooltip': '查看与切换原型历史版本',
        dataset: {
          wbRevTrigger: '',
          currentRevision: currentRev,
          revisionCount: String(mergedRevisions.length),
        },
        onClick: (event) => {
          event.stopPropagation();
          openRevisionPopover();
        },
      });
      const revSelectCompat = h('select', {
        class: 'c-wb-select c-wb-rev-select-compat',
        hidden: true,
        tabindex: '-1',
        'aria-hidden': 'true',
        'aria-label': '版本历史',
        onChange: (event) => {
          if (event.target.value) openRevisionVersion(event.target.value);
        },
      }, mergedRevisions.map((rev) => h('option', {
        value: rev.revisionId,
        text: formatRevisionLabel(rev.revisionId, {
          isBaseline: rev.revisionId === baselineRev,
          isLatest: rev.revisionId === latestRev && mergedRevisions.length > 1,
          short: true,
        }),
        selected: rev.revisionId === currentRev,
      })));
      const revWrap = h('div', { class: 'c-wb-rev-wrap' }, [revTrigger, revSelectCompat]);
      revTriggerEl = revTrigger;
      revWrapEl = revWrap;
      revCompatSelectEl = revSelectCompat;
      actions.append(revWrap);
    }

    if (isWorkspace) {
      const vpWrap = h('div', { class: 'c-wb-vp-wrap' });
      const vpBtn = button([
        iconEl(viewportButtonIcon(), 'c-wb-vp-icon'),
        h('span', { class: 'c-wb-vp-text', text: viewportButtonLabel() }),
        iconEl('chevron-down', 'c-wb-vp-caret'),
      ], {
        class: 'c-sm c-wb-vp-btn',
        'aria-label': `预览视口：${viewportCaption()}`,
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        'data-tooltip': `预览视口 · ${viewportCaption()}`,
        dataset: { wbViewport: '' },
        onClick: (event) => {
          event.stopPropagation();
          vpPopoverMenu?.toggle();
        },
      });
      vpPopoverMenu = createPopoverMenu({
        trigger: vpBtn,
        role: 'menu',
        ariaLabel: '预览视口断点',
        className: 'c-wb-vp-menu',
        placement: 'bottom-end',
        minWidth: 216,
        items: buildViewportMenuItems,
        onSelect: (item) => {
          if (!item?.id || !ctx.isCurrent?.()) return;
          if (item.id === 'custom') {
            void openCustomViewportDialog();
            return;
          }
          const targetPreset = VIEWPORT_PRESETS.find((preset) => preset.id === item.id);
          if (targetPreset) void applyViewportInput(targetPreset.input);
        },
        onOpenChange: (opened) => {
          if (opened) closeCustomPopovers();
        },
        onBoundsChange: (rect) => syncOverlayCanvasFreeze(vpMenuCanvasOwner, rect),
      });
      bindMenuTriggerKeys(vpBtn, () => vpPopoverMenu);
      vpWrap.append(vpBtn);
      actions.append(vpWrap);
    }

    const moreHost = h('div', { class: 'c-wb-more' });
    const moreBtn = button(iconEl('more'), {
      class: 'c-icon-tool c-icon-tool-sm c-icon-tool-outlined c-wb-more-btn c-wb-icon-btn',
      'aria-label': '更多操作',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      'data-tooltip': '更多操作',
      dataset: { wbMore: '' },
      onClick: (event) => {
        event.stopPropagation();
        morePopoverMenu?.toggle();
      },
    });
    morePopoverMenu = createPopoverMenu({
      trigger: moreBtn,
      role: 'menu',
      ariaLabel: '更多操作',
      className: 'c-wb-more-dropdown-menu',
      placement: 'bottom-end',
      minWidth: 168,
      items: buildMoreMenuItems,
      onSelect: (item) => {
        if (item?.id) void handleWorkbenchAction(item.id);
      },
      onOpenChange: (opened) => {
        if (opened) closeCustomPopovers();
      },
      onBoundsChange: (rect) => syncOverlayCanvasFreeze(moreMenuCanvasOwner, rect),
    });
    bindMenuTriggerKeys(moreBtn, () => morePopoverMenu);
    moreHost.append(moreBtn);
    actions.append(moreHost);

    const navRow = h('div', { class: 'c-wb-nav-row' }, [workbenchNav.breadcrumb, workbenchNav.navHistory, workbenchNav.tabsBar, actions]);
    header.append(navRow);
    workbenchNav.syncNavButtons();
    updateZoomControls();
  };

  const renderTabs = () => {
    workbenchNav.renderTabs();
  };

  const renderRecent = () => {
    recentHost.replaceChildren(h('div', { class: 'c-qhead' }, h('strong', { text: '最近动态' })));
    const preview = current.preview;
    recentHost.append(h('p', { text: preview ? `正在预览：${pageLabel(preview.pageName || preview.pagePath, current.index)}` : '打开项目后，已登记页面会显示在画布中。' }));
    const history = current.history?.events || current.history?.items || current.history || [];
    const events = Array.isArray(history) && history.length ? history.slice(0, 5) : [{ at: '', message: preview ? '已打开当前页面' : '等待打开页面' }];
    const eventRows = events.map((event) => { const date = event.at ? new Date(event.at) : null; const time = date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}` : '最近'; return { time, text: event.message || event.note || (event.kind ? shortHistoryMessage(event.kind) : '项目状态已更新') }; });
    recentHost.append(timeline(eventRows));
    if (current.workspaceId && current.index?.pages) recentHost.append(h('p', { class: 'c-muted', text: `${pages().length} 个可预览页面` }));
    renderOnboardingCard();
  };

  const highlightLocatedRow = (reviewId) => {
    if (locatedRowTimer !== null) {
      clearTimeout(locatedRowTimer);
      locatedRowTimer = null;
    }
    for (const row of left.querySelectorAll('.c-issue-row.c-is-located')) row.classList.remove('c-is-located');
    const targetRow = left.querySelector(`.c-issue-row[data-review-id="${CSS?.escape ? CSS.escape(reviewId) : reviewId}"]`);
    if (targetRow) {
      targetRow.classList.add('c-is-located');
      locatedRowTimer = setTimeout(() => {
        locatedRowTimer = null;
        targetRow.classList.remove('c-is-located');
      }, 2200);
      locatedRowTimer?.unref?.();
    }
  };

  const waitBrief = (ms) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t?.unref?.();
  });

  const handleLocateIssue = async (item, trigger) => {
    if (typeof window.stonemarkDesktop?.locateReviewDraft !== 'function') {
      toast('当前环境暂不支持画布定位。', { tone: 'error' });
      return;
    }
    if (trigger) trigger.disabled = true;
    try {
      let res = await window.stonemarkDesktop.locateReviewDraft(item.reviewId);
      if (!ctx.isCurrent?.()) return;
      if (res?.status === 'different-page') {
        const targetPageId = res.pageId || pages().find((p) => p.path === res.path)?.pageId;
        const preview = current.preview;
        if (targetPageId && preview?.workspaceId && preview?.revisionId && typeof window.stonemarkDesktop?.openPage === 'function') {
          setPreviewLoading(true);
          try {
            await window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), targetPageId);
          } finally {
            if (ctx.isCurrent?.()) setPreviewLoading(false);
          }
          if (!ctx.isCurrent?.()) return;
          for (const delay of [260, 480]) {
            await waitBrief(delay);
            if (!ctx.isCurrent?.()) return;
            res = await window.stonemarkDesktop.locateReviewDraft(item.reviewId);
            if (res?.status === 'located' || res?.status === 'not-found' || res?.status === 'unsupported') break;
          }
        }
      }
      if (!ctx.isCurrent?.()) return;
      highlightLocatedRow(item.reviewId);
      if (res?.status === 'located') {
        toast('已定位到页面目标元素。');
      } else if (res?.status === 'different-page') {
        toast('已切换到问题所在页面。');
      } else if (res?.status === 'not-found') {
        toast('未在当前页面找到原始目标元素，可能结构已变更。');
      } else {
        toast('已定位到问题所在页面。');
      }
    } catch {
      toast('定位问题失败，请确认画布已就绪。', { tone: 'error' });
    } finally {
      if (trigger && trigger.isConnected) trigger.disabled = false;
    }
  };

  const handleDeleteDraft = async (item, trigger) => {
    const confirmed = await confirmDeleteDrafts({ count: 1, trigger });
    if (!confirmed || !ctx.isCurrent?.()) return;
    if (trigger) trigger.disabled = true;
    try {
      const res = await window.stonemarkDesktop.deleteReviewDrafts({ reviewIds: [item.reviewId] });
      const deletedIds = res?.deletedIds || [];
      const skippedIds = res?.skippedIds || [];
      for (const id of deletedIds) chosen.delete(id);
      if (!ctx.isCurrent?.()) return;
      await renderItems();
      emitIssuesUpdated();
      await window.stonemarkReview?.refresh?.();
      toast(formatDeleteDraftsToast(deletedIds.length, skippedIds.length));
    } catch {
      if (trigger && trigger.isConnected) trigger.disabled = false;
      toast('删除草稿失败，请稍后重试。', { tone: 'error' });
    }
  };

  const renderItems = async () => {
    const serial = ++renderSerial;
    currentIssueIds = [];
    selectAllButton = null;
    const head = h('div', { class: 'c-head' }, [h('strong', { class: 'c-t', text: '本次问题' }), h('span', { class: 'c-muted', text: '勾选已保存的问题后交给 AI' })]);
    left.replaceChildren(head);
    renderRecent();
    if (!syncWorkspacePresence()) {
      return;
    }
    const found = new Map();
    let totalAnyIssues = 0;
    let hasHandoffOrVerified = false;
    let offset = 0;
    try {
      do {
        const result = await window.stonemarkDesktop.listFeedbackIssues(null, offset);
        if (serial !== renderSerial || !ctx.isCurrent?.()) return;
        for (const item of result.items || []) {
          totalAnyIssues += 1;
          if (['submitted', 'claimed', 'inProgress', 'readyForReview', 'passed', 'verified', 'closed'].includes(item.status)) {
            hasHandoffOrVerified = true;
          }
          if (['draft', 'returned'].includes(item.status)) found.set(item.reviewId, item);
        }
        if (result.nextOffset == null) break;
        offset = result.nextOffset;
      } while (true);
      if (totalAnyIssues > 0) markOnboardingStep('annotate');
      if (hasHandoffOrVerified) markOnboardingStep('handoff');
      else if (!onboardingState.dismissed && !onboardingState.steps.handoff && typeof window.stonemarkDesktop?.listFeedbackBatches === 'function') {
        void Promise.resolve(window.stonemarkDesktop.listFeedbackBatches(0)).then((res) => {
          if (ctx.isCurrent?.() && Array.isArray(res?.items) && res.items.length > 0) {
            markOnboardingStep('handoff');
          }
        }).catch(() => undefined);
      }
      const items = [...found.values()];
      currentIssueIds = items.map((item) => item.reviewId);
      for (const id of [...chosen]) if (!found.has(id)) chosen.delete(id);
      const rowCheckboxes = new Map();
      if (items.length > 0) {
        selectAllButton = button(formatSelectAllButtonText(), {
          class: 'c-ghost c-wb-select-all-btn',
          size: 'sm',
          'aria-pressed': String(isAllIssuesSelected()),
          dataset: { wbSelectAll: '' },
          onClick: () => {
            const shouldSelectAll = !isAllIssuesSelected();
            for (const id of currentIssueIds) {
              if (shouldSelectAll) chosen.add(id);
              else chosen.delete(id);
              const box = rowCheckboxes.get(id);
              if (box) box.checked = shouldSelectAll;
            }
            updateSelection();
          },
        });
        head.append(selectAllButton);
      }
      updateSelection();
      if (!items.length) left.append(h('div', { class: 'c-empty' }, [h('b', { text: '还没有待提交的问题' }), h('span', { text: '切换到标注模式记录一条问题。' }), button('开始标注', { tone: 'primary', onClick: () => void enterAnnotate('/workbench/annotate') })]));
      const list = h('div', { class: 'c-wb-issue-list' });
      for (const item of items) {
        const title = item.draft?.fields?.expected || '未命名问题';
        const issuePagePath = item.draft?.relocation?.path || item.draft?.evidence?.path || '';
        const issuePageName = issuePagePath ? pageLabel(issuePagePath, current.index) : '';
        const checkbox = h('input', {
          type: 'checkbox',
          checked: chosen.has(item.reviewId),
          'aria-label': `选择问题：${title}`,
          onChange: (event) => {
            if (event.target.checked) chosen.add(item.reviewId);
            else chosen.delete(item.reviewId);
            updateSelection();
          },
        });
        rowCheckboxes.set(item.reviewId, checkbox);
        const checkWrap = h('label', { class: 'c-issue-row-check' }, [checkbox]);
        const rowBody = h('button', {
          type: 'button',
          class: 'c-issue-row-body',
          'data-tooltip': '点击查看问题详情或验收对比',
          onClick: () => {
            if (item.status === 'readyForReview') navigate(`/compare?reviewId=${encodeURIComponent(item.reviewId)}`);
            else navigate(`/issues/${encodeURIComponent(item.reviewId)}`);
          },
        }, [
          h('span', { class: 'c-issue-row-title', text: title }),
          h('small', { class: 'c-issue-row-meta', text: issuePageName ? `${statusText[item.status] || '待处理'} · ${issuePageName}` : (statusText[item.status] || '待处理') }),
        ]);
        const locateBtn = button(iconEl('locate'), {
          class: 'c-ghost c-row-locate-btn',
          size: 'sm',
          'data-tooltip': '定位到画布元素',
          'aria-label': '定位到画布',
          dataset: { locateIssue: item.reviewId },
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            void handleLocateIssue(item, event.currentTarget);
          },
        });
        const delBtn = item.status === 'draft'
          ? button(iconEl('trash'), {
            class: 'c-ghost c-row-delete-btn',
            size: 'sm',
            'data-tooltip': '删除草稿',
            'aria-label': '删除草稿',
            dataset: { deleteDraft: item.reviewId },
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              void handleDeleteDraft(item, event.currentTarget);
            },
          })
          : null;
        const rowActions = h('div', { class: 'c-issue-row-actions' }, [locateBtn, delBtn]);
        list.append(h('div', { class: 'c-issue-row', dataset: { reviewId: item.reviewId } }, [checkWrap, rowBody, rowActions]));
      }
      left.append(list);
      const note = h('p', { class: 'c-muted c-wb-selection-note', text: formatSelectionNoteText() });
      left.append(note);
      destroyItemsDropdowns();
      const hostSelect = hostSelectControl({
        value: selectedHost,
        onChange: (next) => { selectedHost = next; updateSelection(); },
        onBoundsChange: (rect) => syncOverlayCanvasFreeze(hostSelectCanvasOwner, rect),
      });
      hostSelectDropdown = hostSelect;
      sendButton = button(formatSendButtonText(), { tone: 'primary', disabled: chosen.size === 0, onClick: async (event) => {
        const selected = [...chosen].map((id) => found.get(id)).filter(Boolean);
        if (!selected.length) return;
        event.currentTarget.disabled = true;
        try {
          const batch = await window.stonemarkDesktop.createFeedbackBatch({ requestId: crypto.randomUUID(), host: selectedHost, items: selected.map((item) => ({ reviewId: item.reviewId, version: item.draft.version })) });
          markOnboardingStep('handoff');
          navigate(`/handoff?batch=${encodeURIComponent(batch.batchId)}`);
        } catch { window.stonemarkReviewMessage?.('创建交接批次失败，请稍后重试。'); event.currentTarget.disabled = false; }
      } });
      sendButton.classList.add('c-wb-ai-button');
      left.append(h('div', { class: 'c-wb-handoff-bar' }, [hostSelect, sendButton]));
    } catch { if (serial === renderSerial) left.append(h('p', { class: 'c-error', text: '暂时无法读取问题清单，请稍后重试。' })); }
  };

  buildCanvasBar();
  const render = () => {
    const hasWs = syncWorkspacePresence();
    if (!hasWs) return;
    renderHeader();
    renderTabs();
    void renderItems();
  };
  render();

  const requestedWorkspaceId = ctx.search?.get?.('workspace') || params?.workspaceId || null;
  if (
    requestedWorkspaceId
    && requestedWorkspaceId !== current.workspaceId
    && typeof window.stonemarkDesktop?.openRegistered === 'function'
  ) {
    void Promise.resolve(window.stonemarkDesktop.openRegistered(requestedWorkspaceId))
      .then(async (opened) => {
        if (!ctx.isCurrent?.() || !opened) return;
        await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
        current = window.stonemarkViewBridge?.snapshot?.() || current;
        render();
      })
      .catch(() => {
        if (ctx.isCurrent?.()) toast('无法打开目标项目，请检查项目目录是否仍可访问。', { tone: 'error' });
      });
  }

  const identity = (value) => `${value.context?.kind || ''}|${value.workspaceId || ''}|${value.preview?.pageId || value.preview?.pagePath || ''}|${value.preview?.revisionId || ''}|${value.preview?.scenarioId || ''}|${value.preview?.canGoBack ? 1 : 0}|${value.preview?.canGoForward ? 1 : 0}|${value.history?.revisions?.length || 0}|${value.history?.baseline?.revisionId || ''}|${value.index?.updatedAt || ''}|${value.index?.pages?.length || 0}`;
  let lastIdentity = identity(current), lastWorkspace = current.workspaceId, lastHasWs = isWorkspaceOpen(current);
  const unsubscribe = window.stonemarkViewBridge?.subscribe?.((value) => {
    const nextIdentity = identity(value);
    const nextHasWs = isWorkspaceOpen(value);
    const workspaceChanged = value.workspaceId !== lastWorkspace || nextHasWs !== lastHasWs;
    current = value;
    if (workspaceChanged) {
      resetRevisionPopoverState();
    } else if (value.history?.baseline?.revisionId) {
      revBaselineOverride = null;
    }
    if (workspaceChanged || nextIdentity !== lastIdentity) {
      lastWorkspace = value.workspaceId;
      lastHasWs = nextHasWs;
      lastIdentity = nextIdentity;
      if (syncWorkspacePresence()) {
        renderHeader();
        renderTabs();
        renderRecent();
      }
    }
    if (workspaceChanged && nextHasWs) void renderItems();
  });

  const syncViewportState = (vp) => {
    if (!vp?.mode) return;
    const changed = vp.mode !== viewportMode || vp.width !== viewportState.width || vp.height !== viewportState.height;
    viewportState = vp;
    viewportMode = vp.mode;
    if (vp.isCustomZoom || vp.isPanned) markOnboardingStep('browse');
    if (changed && ctx.isCurrent?.()) renderHeader();
    else updateZoomControls();
  };

  const unregisterWorkbenchKeys = registerWorkbenchKeyHandler((lowerKey, event) => {
    if (!ctx.isCurrent?.()) return false;
    if (event?.metaKey || event?.ctrlKey || event?.altKey || event?.shiftKey) return false;
    switch (lowerKey) {
      case 'arrowleft':
      case 'arrowright':
        if (hasBlockingOverlayOpen()) return false;
        if (event?.repeat) return true;
        stepPage(lowerKey === 'arrowleft' ? 'prev' : 'next');
        return true;
      case 'v':
        if (viewportState.handMode) void toggleHandMode(false);
        return true;
      case 'h':
        void toggleHandMode();
        return true;
      case 'c':
        void enterAnnotate('/workbench/annotate');
        return true;
      case 'r':
        navigate('/workbench/record');
        return true;
      case 'p':
        navigate('/present');
        return true;
      case '1':
        void applyZoomPreset('100');
        return true;
      case '0':
        void stepZoom('reset');
        return true;
      default:
        return false;
    }
  });

  const onStageWheel = (event) => {
    if (event.target instanceof Element && (event.target.closest?.('.c-canvas-bar') || event.target.closest?.('.c-rev-popover'))) return;
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    const ctrlOrMeta = (event.ctrlKey || event.metaKey) && !event.altKey;
    const altOnly = event.altKey && !event.ctrlKey && !event.metaKey;
    const onCanvasBackdrop = Boolean(event.target === canvasWrap || event.target === canvasSlot || event.target === stage);
    if (!ctrlOrMeta && !altOnly && !onCanvasBackdrop && !viewportState.handMode) return;
    const deltaMode = typeof event.deltaMode === 'number' ? event.deltaMode : 0;
    if (!ctrlOrMeta && !altOnly && deltaMode === 0) {
      const absX = Number.isFinite(event.deltaX) ? Math.abs(event.deltaX) : 0;
      const absY = Math.abs(event.deltaY);
      if (absX > absY) return;
      if (isMacPlatform && !viewportState.handMode && absY < 4) return;
    }
    event.preventDefault();
    const payload = {
      deltaY: event.deltaY,
      deltaMode,
    };
    if (typeof canvasSlot.getBoundingClientRect === 'function' && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      const rect = canvasSlot.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        payload.anchorX = event.clientX - rect.left;
        payload.anchorY = event.clientY - rect.top;
      }
    }
    void window.stonemarkDesktop?.zoomCanvasByWheel?.(payload)?.then?.((applied) => {
      if (applied?.mode && ctx.isCurrent?.()) {
        syncViewportState(applied);
        markOnboardingStep('browse');
      }
    })?.catch?.(() => undefined);
  };

  const stopStagePan = () => {
    if (!stagePanning) return;
    stagePanning = false;
    stagePanPointerId = null;
    canvasWrap.classList.remove('c-panning');
    void window.stonemarkDesktop?.panCanvas?.({ phase: 'end' })?.catch?.(() => undefined);
  };
  const onCanvasPointerDown = (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    stagePanning = true;
    stagePanPointerId = event.pointerId ?? null;
    canvasWrap.classList.add('c-panning');
    if (stagePanPointerId !== null && typeof canvasWrap.setPointerCapture === 'function') {
      try { canvasWrap.setPointerCapture(stagePanPointerId); } catch { /* ignore */ }
    }
    void window.stonemarkDesktop?.panCanvas?.({ phase: 'start' })?.catch?.(() => undefined);
  };
  const onCanvasPointerMove = (event) => {
    if (!stagePanning) return;
    if (stagePanPointerId !== null && event.pointerId !== undefined && event.pointerId !== stagePanPointerId) return;
    event.preventDefault();
    void window.stonemarkDesktop?.panCanvas?.({ phase: 'move' })?.then?.((applied) => {
      if (applied?.mode && ctx.isCurrent?.()) syncViewportState(applied);
    })?.catch?.(() => undefined);
  };
  const onCanvasPointerUp = () => stopStagePan();
  const onCanvasDblClick = (event) => {
    if (event.target instanceof Element && event.target.closest?.('.c-canvas-bar')) return;
    void stepZoom('reset');
  };

  stage.addEventListener('wheel', onStageWheel, { passive: false });
  canvasWrap.addEventListener('pointerdown', onCanvasPointerDown);
  canvasWrap.addEventListener('pointermove', onCanvasPointerMove);
  canvasWrap.addEventListener('pointerup', onCanvasPointerUp);
  canvasWrap.addEventListener('pointercancel', onCanvasPointerUp);
  canvasWrap.addEventListener('dblclick', onCanvasDblClick);
  void window.stonemarkDesktop?.previewViewport?.().then((vp) => {
    if (vp?.mode && ctx.isCurrent?.()) syncViewportState(vp);
  }).catch(() => undefined);
  const unsubscribeViewport = window.stonemarkDesktop?.onPreviewViewport?.(syncViewportState);
  const unsubscribePreviewSignal = window.stonemarkDesktop?.onProductPreviewSignal?.((signal) => {
    if (!ctx.isCurrent?.()) return;
    if (signal?.type === 'preview-loading') {
      setPreviewLoading(Boolean(signal.loading));
      return;
    }
    if (signal?.type === 'workbench-key') {
      if (hasBlockingOverlayOpen()) return;
      const direction = signal.direction === 'prev' || signal.code === 'ArrowLeft' || signal.key === 'ArrowLeft'
        ? 'prev'
        : (signal.direction === 'next' || signal.code === 'ArrowRight' || signal.key === 'ArrowRight' ? 'next' : null);
      if (direction) stepPage(direction);
    }
  });
  const unsubscribeCanvasContext = window.stonemarkDesktop?.onCanvasContextAction?.((payload) => {
    if (!ctx.isCurrent?.()) return;
    const action = typeof payload === 'string' ? payload : payload?.action;
    if (action) void handleWorkbenchAction(action);
  });
  const refreshIssues = () => { if (!internalIssuesUpdate) void renderItems(); };
  window.addEventListener('stonemark:issues-updated', refreshIssues);
  const unsubLocale = onLocaleChange(() => {
    if (!ctx.isCurrent?.()) return;
    if (!isWorkspaceOpen()) {
      renderEmptyGuide();
      return;
    }
    renderHeader();
    renderTabs();
    renderRecent();
    void renderItems();
    updateSelection();
  });
  const bindPromise = isWorkspaceOpen()
    ? (() => { canvasBoundToSlot = true; return Promise.resolve(window.stonemarkViewBridge?.bindCanvas?.(canvasSlot)); })()
    : Promise.resolve();
  if (pendingReturnStage) {
    const restoreStage = pendingReturnStage;
    pendingReturnStage = null;
    void bindPromise.then(async () => {
      if (!ctx.isCurrent?.()) return;
      if (restoreStage.viewport && typeof window.stonemarkDesktop?.restoreCanvasTransform === 'function') {
        const applied = await window.stonemarkDesktop.restoreCanvasTransform({
          scale: restoreStage.viewport.displayScale,
          isCustomZoom: Boolean(restoreStage.viewport.isCustomZoom),
          panX: Number(restoreStage.viewport.panX) || 0,
          panY: Number(restoreStage.viewport.panY) || 0,
          handMode: Boolean(restoreStage.viewport.handMode),
        }).catch(() => null);
        if (applied?.mode && ctx.isCurrent?.()) syncViewportState(applied);
      }
      const targetPageId = restoreStage.pageId;
      const preview = current.preview;
      if (
        targetPageId
        && preview?.workspaceId
        && preview?.revisionId
        && preview.pageId
        && targetPageId !== preview.pageId
        && typeof window.stonemarkDesktop?.openPage === 'function'
      ) {
        await window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), targetPageId).catch(() => undefined);
      }
    }).catch(() => undefined);
  }

  ctx.cleanup?.(() => {
    renderSerial++;
    destroyHeaderDropdowns();
    destroyCanvasBarMenus();
    destroyItemsDropdowns();
    closeActivePopover();
    closeCustomViewportDialog();
    unregisterWorkbenchKeys();
    if (previewLoadingTimer !== null) {
      clearTimeout(previewLoadingTimer);
      previewLoadingTimer = null;
    }
    if (zoomHudTimer !== null) {
      clearTimeout(zoomHudTimer);
      zoomHudTimer = null;
    }
    if (locatedRowTimer !== null) {
      clearTimeout(locatedRowTimer);
      locatedRowTimer = null;
    }
    stopStagePan();
    workbenchNav.cleanup();
    for (const owner of [...frozenOverlayOwners]) releaseOverlayCanvasFreeze(owner);
    hideCanvasFreezeFrame();
    stage.removeEventListener('wheel', onStageWheel);
    canvasWrap.removeEventListener('pointerdown', onCanvasPointerDown);
    canvasWrap.removeEventListener('pointermove', onCanvasPointerMove);
    canvasWrap.removeEventListener('pointerup', onCanvasPointerUp);
    canvasWrap.removeEventListener('pointercancel', onCanvasPointerUp);
    canvasWrap.removeEventListener('dblclick', onCanvasDblClick);
    unsubscribe?.();
    unsubscribeViewport?.();
    unsubscribePreviewSignal?.();
    unsubscribeCanvasContext?.();
    unsubLocale?.();
    window.removeEventListener('stonemark:issues-updated', refreshIssues);
    canvasBoundToSlot = false;
    void window.stonemarkViewBridge?.bindCanvas?.(null);
  });
}
