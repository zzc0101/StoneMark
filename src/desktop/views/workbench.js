import { navigate } from '../ui/router.js';
import { statusText } from './issue-data.js';
import { h, brandMarkSvg, button, timeline, toast, confirmDeleteDrafts, formatDeleteDraftsToast, getDefaultAIHost, hostDisplayName, hostSelectControl } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { moduleLabel, pageLabel, scenarioLabel, scenarioValue, formatRevisionLabel, formatProjectDisplayName } from '../ui/labels.js';
import { registerWorkbenchKeyHandler } from '../ui/shortcuts.js';

const ONBOARDING_STORAGE_KEY = 'stonemark.onboarding.v1';
const STAGE_HANDOFF_TTL_MS = 15000;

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

function renderStoneSketchSvg() {
  return brandMarkSvg({ className: 'c-stone-sketch-svg c-brand-mark-hero', ariaLabel: 'StoneMark' });
}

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
  const tabs = h('div', { class: 'c-tabstrip', role: 'tablist', 'aria-label': '项目页面' });
  const artboardFrame = h('div', { class: 'c-artboard-frame', 'aria-hidden': 'true' });
  const canvasSlot = h('div', { class: 'c-artboard c-product-canvas', id: 'c-product-canvas' }, [artboardFrame]);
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
  const emptyGuideHost = h('div', { class: 'c-empty-guide-stage', hidden: true, dataset: { emptyGuide: 'workbench' } });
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
  let activePopover = null;
  let activePopoverCleanup = null;
  let activePopoverOwner = null;
  let customVpDialog = null;
  let customVpOwner = null;
  let launchingDemo = false;
  let canvasBoundToSlot = false;

  const isWorkspaceOpen = (snap = current) => Boolean(snap?.context?.kind === 'workspace' && snap?.workspaceId);

  const openLocalDirectory = () => {
    if (typeof window.stonemarkViewBridge?.openProject === 'function') {
      window.stonemarkViewBridge.openProject();
      return;
    }
    navigate('/import');
  };

  const launchDemoProject = async (triggerBtn = null) => {
    if (launchingDemo) return;
    launchingDemo = true;
    if (triggerBtn) triggerBtn.disabled = true;
    try {
      const api = window.stonemarkDesktop;
      if (typeof api?.openDemoProject === 'function') {
        const opened = await api.openDemoProject();
        if (opened) {
          await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
          window.dispatchEvent(new Event('stonemark:issues-updated'));
          const displayName = formatProjectDisplayName(opened.name || opened.index?.project?.name || '') || '订单管理示例';
          toast(`已打开示例项目：${displayName}`);
          navigate('/workbench');
          return;
        }
      }
      if (typeof api?.demo === 'function') {
        const opened = await api.demo('R17');
        if (opened) await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
        toast('已进入示例项目工作台');
        navigate('/workbench');
        return;
      }
      toast('当前环境暂未启用示例项目，已为你跳转到项目模板页。');
      navigate('/projects/templates');
    } catch {
      toast('示例项目启动失败，请重试或直接打开本地目录。', { tone: 'error' });
    } finally {
      launchingDemo = false;
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    }
  };

  const renderEmptyGuide = () => {
    const emptyCard = h('section', { class: 'c-card c-empty-guide-card' }, [
      h('div', { class: 'c-empty-guide-art', 'aria-hidden': 'true' }, [renderStoneSketchSvg()]),
      h('h2', { class: 'c-empty-guide-title', text: '打开一个项目，开始画布评审' }),
      h('p', {
        class: 'c-empty-guide-desc c-muted',
        text: '选择本地 HTML 原型目录即可浏览、标注问题并交接 AI，或先打开示例项目体验完整闭环。',
      }),
      h('div', { class: 'c-empty-guide-actions' }, [
        button([iconEl('folder'), h('span', { text: '打开本地目录' })], {
          tone: 'primary',
          dataset: { emptyOpenLocal: '' },
          onClick: openLocalDirectory,
        }),
        button([iconEl('sparkles'), h('span', { text: '体验示例项目' })], {
          disabled: launchingDemo,
          dataset: { emptyDemoLaunch: '' },
          onClick: (event) => void launchDemoProject(event.currentTarget),
        }),
      ]),
    ]);
    emptyGuideHost.replaceChildren(emptyCard);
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

  const closeActivePopover = () => {
    if (activePopoverCleanup) {
      activePopoverCleanup();
      activePopoverCleanup = null;
    }
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
    if (activePopoverOwner) {
      const owner = activePopoverOwner;
      activePopoverOwner = null;
      void window.stonemarkReviewCanvas?.restore?.(owner);
    }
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

  const openDomPopover = async (hostContainer, menuEl, suspendCanvas = true) => {
    closeActivePopover();
    const owner = suspendCanvas ? Symbol('workbench-popover') : null;
    if (owner) {
      activePopoverOwner = owner;
      await window.stonemarkReviewCanvas?.suspend?.(owner);
      if (!ctx.isCurrent?.() || activePopoverOwner !== owner) {
        void window.stonemarkReviewCanvas?.restore?.(owner);
        return;
      }
    }
    activePopover = menuEl;
    hostContainer.append(menuEl);
    const onDocPointerDown = (event) => {
      if (!hostContainer.contains?.(event.target)) closeActivePopover();
    };
    const onDocKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeActivePopover();
      }
    };
    document.addEventListener?.('pointerdown', onDocPointerDown, true);
    document.addEventListener?.('keydown', onDocKeyDown, true);
    activePopoverCleanup = () => {
      document.removeEventListener?.('pointerdown', onDocPointerDown, true);
      document.removeEventListener?.('keydown', onDocKeyDown, true);
    };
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
        title: '关闭首次引导',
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
      title: '交换宽高',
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

  const openViewportMenu = async (trigger, hostContainer) => {
    const activeId = matchPresetId(viewportState);
    if (typeof window.stonemarkDesktop?.showContextMenu === 'function') {
      closeActivePopover();
      const menuItems = [
        ...VIEWPORT_PRESETS.map((preset) => ({
          id: `vp:${preset.id}`,
          label: preset.label,
          type: 'radio',
          checked: preset.id === activeId,
        })),
        { type: 'separator' },
        { id: 'vp:custom', label: '自定义宽高…', type: 'radio', checked: activeId === 'custom' },
      ];
      let anchor = null;
      if (trigger && typeof trigger.getBoundingClientRect === 'function') {
        const rect = trigger.getBoundingClientRect();
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.bottom)) {
          anchor = { x: Math.round(rect.left), y: Math.round(rect.bottom + 4) };
        }
      }
      try {
        const chosenId = await window.stonemarkDesktop.showContextMenu(menuItems, anchor);
        if (!chosenId || !ctx.isCurrent?.()) return;
        if (chosenId === 'vp:custom') {
          await openCustomViewportDialog();
          return;
        }
        const targetPreset = VIEWPORT_PRESETS.find((item) => `vp:${item.id}` === chosenId);
        if (targetPreset) await applyViewportInput(targetPreset.input);
      } catch { /* 忽略取消或原生菜单不可用 */ }
      return;
    }

    if (activePopover && activePopover.parentElement === hostContainer) {
      closeActivePopover();
      return;
    }
    const popover = h('div', { class: 'c-wb-vp-popover', role: 'menu', 'aria-label': '预览视口断点' }, [
      ...VIEWPORT_PRESETS.map((preset) => button([
        h('span', { class: 'c-wb-vp-opt-main' }, [
          iconEl(preset.icon, 'c-wb-vp-opt-icon'),
          h('span', { text: preset.shortLabel }),
        ]),
        h('span', { class: 'c-wb-vp-dim', text: preset.dim }),
      ], {
        class: `c-wb-vp-option${preset.id === activeId ? ' c-on' : ''}`,
        role: 'menuitemradio',
        'aria-checked': String(preset.id === activeId),
        onClick: () => {
          closeActivePopover();
          void applyViewportInput(preset.input);
        },
      })),
      h('div', { class: 'c-wb-more-sep', role: 'separator' }),
      button([
        h('span', { class: 'c-wb-vp-opt-main' }, [
          iconEl('settings', 'c-wb-vp-opt-icon'),
          h('span', { text: '自定义宽高…' }),
        ]),
        h('span', { class: 'c-wb-vp-dim', text: activeId === 'custom' ? `${viewportState.width}×${viewportState.height}` : '240–2560' }),
      ], {
        class: `c-wb-vp-option${activeId === 'custom' ? ' c-on' : ''}`,
        role: 'menuitem',
        onClick: () => {
          closeActivePopover();
          void openCustomViewportDialog();
        },
      }),
    ]);
    await openDomPopover(hostContainer, popover, true);
  };

  const openZoomPresetMenu = async (trigger, hostContainer) => {
    const currentScale = Number(viewportState.displayScale) || 1;
    const isFit = !viewportState.isCustomZoom && !viewportState.isPanned;
    if (typeof window.stonemarkDesktop?.showContextMenu === 'function') {
      closeActivePopover();
      const menuItems = ZOOM_PRESET_ITEMS.map((item) => ({
        id: `zoom:${item.id}`,
        label: item.shortcut ? `${item.label} (${item.shortcut})` : item.label,
        type: 'radio',
        checked: item.id === 'fit' ? isFit : (!isFit && Math.abs(currentScale - item.scale) <= 0.02),
      }));
      let anchor = null;
      if (trigger && typeof trigger.getBoundingClientRect === 'function') {
        const rect = trigger.getBoundingClientRect();
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
          anchor = { x: Math.round(rect.left), y: Math.round(Math.max(8, rect.top - 148)) };
        }
      }
      try {
        const chosenId = await window.stonemarkDesktop.showContextMenu(menuItems, anchor);
        if (chosenId?.startsWith('zoom:') && ctx.isCurrent?.()) {
          await applyZoomPreset(chosenId.slice(5));
        }
      } catch { /* 忽略取消或原生菜单不可用 */ }
      return;
    }

    if (activePopover && activePopover.parentElement === hostContainer) {
      closeActivePopover();
      return;
    }
    const popover = h('div', { class: 'c-wb-zoom-popover', role: 'menu', 'aria-label': '缩放比例预设' }, ZOOM_PRESET_ITEMS.map((item) => {
      const checked = item.id === 'fit' ? isFit : (!isFit && Math.abs(currentScale - item.scale) <= 0.02);
      return button([
        h('span', { text: item.label }),
        item.shortcut ? h('kbd', { class: 'c-wb-dock-kbd', text: item.shortcut }) : null,
      ], {
        class: `c-wb-zoom-option${checked ? ' c-on' : ''}`,
        role: 'menuitemradio',
        'aria-checked': String(checked),
        dataset: { zoomPreset: item.id },
        onClick: () => {
          closeActivePopover();
          void applyZoomPreset(item.id);
        },
      });
    }));
    await openDomPopover(hostContainer, popover, true);
  };

  const buildCanvasBar = () => {
    barLeft = h('div', { class: 'c-canvas-bar-left' });

    const browseBtn = button([
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('eye', 'c-wb-mode-svg')]),
      h('span', { class: 'c-wb-mode-label', text: '浏览' }),
      h('kbd', { class: 'c-wb-dock-kbd', text: 'V' }),
    ], {
      class: 'c-sm c-wb-mode-btn c-on',
      'aria-label': '浏览模式 (V)',
      'aria-pressed': 'true',
      title: '浏览模式 (V)：正常交互浏览页面',
      dataset: { wbMode: 'browse' },
      onClick: () => {
        if (viewportState.handMode) void toggleHandMode(false);
        else navigate('/workbench');
      },
    });
    const handBtn = button([
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('hand', 'c-wb-mode-svg')]),
      h('span', { class: 'c-wb-mode-label', text: '抓手' }),
      h('kbd', { class: 'c-wb-dock-kbd', text: 'H' }),
    ], {
      class: 'c-sm c-wb-mode-btn c-wb-hand-btn',
      'aria-label': '画布抓手模式 (H)',
      'aria-pressed': String(Boolean(viewportState.handMode)),
      title: '切换画布抓手模式 (H)：滚轮直接缩放、左键拖动画布（按 Esc 退出）',
      dataset: { wbMode: 'hand', canvasHand: '' },
      onClick: () => void toggleHandMode(),
    });
    const annotateBtn = button([
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('annotate', 'c-wb-mode-svg')]),
      h('span', { class: 'c-wb-mode-label', text: '标注' }),
      h('kbd', { class: 'c-wb-dock-kbd', text: 'C' }),
    ], {
      class: 'c-sm c-wb-mode-btn',
      'aria-label': '标注模式 (C)',
      'aria-pressed': 'false',
      title: '标注模式 (C)：圈选页面问题与取证',
      dataset: { wbMode: 'annotate' },
      onClick: () => void enterAnnotate('/workbench/annotate'),
    });
    const recordBtn = button([
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('record', 'c-wb-mode-svg')]),
      h('span', { class: 'c-wb-mode-label', text: '录制' }),
      h('kbd', { class: 'c-wb-dock-kbd', text: 'R' }),
    ], {
      class: 'c-sm c-wb-mode-btn',
      'aria-label': '录制流程 (R)',
      'aria-pressed': 'false',
      title: '录制流程 (R)：记录关键交互步骤',
      dataset: { wbMode: 'record' },
      onClick: () => navigate('/workbench/record'),
    });
    const presentBtn = button([
      h('span', { class: 'c-wb-mode-icon', 'aria-hidden': 'true' }, [iconEl('present', 'c-wb-mode-svg')]),
      h('span', { class: 'c-wb-mode-label', text: '演示' }),
      h('kbd', { class: 'c-wb-dock-kbd', text: 'P' }),
    ], {
      class: 'c-sm c-wb-mode-btn',
      'aria-label': '演示模式 (P)',
      'aria-pressed': 'false',
      title: '演示模式 (P)：全屏沉浸式演示当前项目',
      dataset: { wbMode: 'present' },
      onClick: () => navigate('/present'),
    });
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
      title: `缩小画布（${zoomMod}+滚轮向下 或 ${zoomMod}+-）`,
      dataset: { canvasZoom: 'out' },
      onClick: () => void stepZoom('out'),
    });
    const zoomValueBtn = button(zoomPercentText(), {
      class: 'c-sm c-wb-zoom-value',
      'aria-label': '重置画布缩放',
      title: `当前画布比例，点击展开比例预设或恢复适应窗口（${zoomMod}+滚轮缩放，0 适应窗口 / 1 还原 100%）`,
      dataset: { canvasZoom: 'reset' },
      onClick: (event) => {
        if (typeof window.stonemarkDesktop?.showContextMenu === 'function') {
          event.stopPropagation();
          void openZoomPresetMenu(event.currentTarget, zoomPillHost);
        } else {
          void stepZoom('reset');
        }
      },
    });
    const zoomCaretBtn = button(iconEl('chevron-down'), {
      class: 'c-sm c-wb-zoom-caret',
      'aria-label': '缩放比例预设',
      'aria-haspopup': 'menu',
      title: '选择缩放比例预设（适应窗口 / 50% / 100% / 150% / 200%）',
      dataset: { canvasZoomMenu: '' },
      onClick: (event) => {
        event.stopPropagation();
        void openZoomPresetMenu(event.currentTarget, zoomPillHost);
      },
    });
    const zoomInBtn = button(iconEl('plus'), {
      class: 'c-sm c-wb-zoom-btn',
      'aria-label': '放大画布',
      title: `放大画布（${zoomMod}+滚轮向上 或 ${zoomMod}++）`,
      dataset: { canvasZoom: 'in' },
      onClick: () => void stepZoom('in'),
    });
    zoomPillHost.append(zoomOutBtn, zoomValueBtn, zoomCaretBtn, zoomInBtn);

    barResetBtn = button('重置视图', {
      class: 'c-sm c-canvas-bar-reset',
      hidden: true,
      dataset: { canvasResetBar: '' },
      onClick: () => void stepZoom('reset'),
    });
    zoomHudEl = h('span', { class: 'c-wb-zoom-hud', 'aria-live': 'polite' });
    barRight = h('div', { class: 'c-canvas-bar-right' }, [zoomHudEl, barResetBtn, zoomPillHost]);

    zoomControls = { out: zoomOutBtn, value: zoomValueBtn, caret: zoomCaretBtn, in: zoomInBtn, hand: handBtn };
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
    zoomControls.value.textContent = zoomPercentText();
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

  const updateSelection = () => {
    if (sendButton) { sendButton.textContent = `交给 ${hostDisplayName(selectedHost)}（${chosen.size}）`; sendButton.disabled = chosen.size === 0; }
    const note = left.querySelector('.c-wb-selection-note');
    if (note) note.textContent = chosen.size ? `已选择 ${chosen.size} 条问题` : '尚未选择问题';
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

  const refreshRevisions = () => {
    if (current.workspaceId) void window.stonemarkDesktop?.refreshRevisions?.(current.workspaceId);
  };

  const setAsBaseline = async () => {
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);
    if (!isWorkspace || !preview?.revisionId) return;
    try {
      const entryPageId = preview.pageId || preview.entryPageId || current.index?.project?.entryPageId;
      if (!entryPageId) throw new Error('缺少入口页面');
      await window.stonemarkDesktop?.setRevisionBaseline?.({
        workspaceId: current.workspaceId,
        revisionId: preview.revisionId,
        entryPageId,
        scenarioId: scenarioValue(preview) ?? null,
      });
      toast(`已将 ${formatRevisionLabel(preview.revisionId)} 设为演示基线。`);
    } catch {
      window.stonemarkReviewMessage?.('设置演示基线失败，请稍后重试。');
    }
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
      { id: 'refresh', label: '刷新' },
      { id: 'open-external', label: '在浏览器打开' },
      { id: 'refresh-revisions', label: '刷新版本', enabled: isWorkspace },
    ];
    if (isWorkspace) {
      items.push({ id: 'set-baseline', label: '设为演示基线', enabled: Boolean(preview?.revisionId) });
    }
    items.push(
      { type: 'separator' },
      { id: 'reset-view', label: '重置视图' },
    );
    return items;
  };

  const openMoreMenu = async (trigger, hostContainer) => {
    const items = buildMoreMenuItems();
    if (typeof window.stonemarkDesktop?.showContextMenu === 'function') {
      closeActivePopover();
      let anchor = null;
      if (trigger && typeof trigger.getBoundingClientRect === 'function') {
        const rect = trigger.getBoundingClientRect();
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.bottom)) {
          anchor = { x: Math.round(rect.left), y: Math.round(rect.bottom + 4) };
        }
      }
      try {
        const chosenId = await window.stonemarkDesktop.showContextMenu(items, anchor);
        if (chosenId) await handleWorkbenchAction(chosenId);
      } catch { /* 忽略取消或原生菜单不可用 */ }
      return;
    }
    if (activePopover && activePopover.parentElement === hostContainer) {
      closeActivePopover();
      return;
    }
    const menuEl = h('div', { class: 'c-wb-more-menu', role: 'menu' }, items.map((item) => {
      if (item.type === 'separator') return h('div', { class: 'c-wb-more-sep', role: 'separator' });
      return button(item.label, {
        role: 'menuitem',
        disabled: item.enabled === false,
        onClick: () => {
          closeActivePopover();
          void handleWorkbenchAction(item.id);
        },
      });
    }));
    await openDomPopover(hostContainer, menuEl, true);
  };

  const renderHeader = () => {
    closeActivePopover();
    header.replaceChildren(h('div', { class: 'c-workbench-heading c-sr-only' }, [h('h1', { text: '工作台' })]));
    const preview = current.preview;
    const isWorkspace = current.context?.kind === 'workspace' && Boolean(current.workspaceId);

    const navHistory = h('div', { class: 'c-wb-nav-history', role: 'group', 'aria-label': '页面历史导航' }, [
      button(iconEl('arrow-left'), { class: 'c-sm c-wb-nav-btn', 'aria-label': '后退', title: '后退', disabled: !preview?.canGoBack, onClick: () => { markOnboardingStep('browse'); void window.stonemarkDesktop?.navigatePreview?.('back'); } }),
      button(iconEl('arrow-right'), { class: 'c-sm c-wb-nav-btn', 'aria-label': '前进', title: '前进', disabled: !preview?.canGoForward, onClick: () => { markOnboardingStep('browse'); void window.stonemarkDesktop?.navigatePreview?.('forward'); } }),
    ]);

    const actions = h('div', { class: 'c-wb-toolbar-actions' });
    const scenarios = current.index?.project?.scenarios || current.index?.scenarios || [];
    if (isWorkspace && scenarios.length) {
      const currentScene = scenarioValue(preview) || '';
      const sceneSelect = h('select', { class: 'c-wb-select', 'aria-label': '演示场景', title: '切换演示场景', onChange: (event) => {
        if (preview?.revisionId) void window.stonemarkDesktop?.openRevision?.(current.workspaceId, preview.revisionId, event.target.value || null, false, preview.pageId ?? undefined);
      } }, [h('option', { value: '', text: '默认场景', selected: !currentScene }), ...scenarios.map((item) => h('option', { value: scenarioValue(item), text: scenarioLabel(item, scenarios), selected: scenarioValue(item) === currentScene }))]);
      actions.append(h('div', { class: 'c-wb-select-wrap c-wb-scene-wrap', title: '切换演示场景' }, [
        iconEl('layers', 'c-wb-select-icon'),
        sceneSelect,
      ]));
    }

    const revisions = current.history?.revisions || [];
    if (isWorkspace && revisions.length) {
      const currentRev = preview?.revisionId || current.history?.latestRevisionId || '';
      const baselineRev = current.history?.baseline?.revisionId || '';
      const latestRev = current.history?.latestRevisionId || revisions[0]?.revisionId || '';
      const revSelect = h('select', { class: 'c-wb-select', 'aria-label': '版本历史', title: '切换原型版本', onChange: (event) => {
        if (event.target.value) void window.stonemarkDesktop?.openRevision?.(current.workspaceId, event.target.value, scenarioValue(preview), false, preview?.pageId ?? undefined);
      } }, revisions.map((rev) => h('option', {
        value: rev.revisionId,
        text: formatRevisionLabel(rev.revisionId, {
          isBaseline: rev.revisionId === baselineRev,
          isLatest: rev.revisionId === latestRev && revisions.length > 1,
        }),
        selected: rev.revisionId === currentRev,
      })));
      actions.append(h('div', { class: 'c-wb-select-wrap c-wb-rev-wrap', title: '切换原型版本' }, [
        iconEl('clock', 'c-wb-select-icon'),
        revSelect,
      ]));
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
        title: `预览视口（${viewportCaption()}），点击切换设备断点或自定义尺寸`,
        dataset: { wbViewport: '' },
        onClick: (event) => {
          event.stopPropagation();
          void openViewportMenu(event.currentTarget, vpWrap);
        },
      });
      vpWrap.append(vpBtn);
      actions.append(vpWrap);
    }

    const moreHost = h('div', { class: 'c-wb-more' });
    const moreBtn = button(iconEl('more'), {
      class: 'c-sm c-wb-more-btn c-wb-icon-btn',
      'aria-label': '更多操作',
      'aria-haspopup': 'menu',
      title: '更多操作',
      dataset: { wbMore: '' },
      onClick: (event) => {
        event.stopPropagation();
        void openMoreMenu(event.currentTarget, moreHost);
      },
    });
    moreHost.append(moreBtn);
    actions.append(moreHost);

    const navRow = h('div', { class: 'c-wb-nav-row' }, [navHistory, tabs, actions]);
    header.append(navRow);
    updateZoomControls();
  };

  const renderTabs = () => {
    tabs.replaceChildren();
    const allPages = pages();
    const listed = allPages.slice(0, 4);
    for (const item of listed) {
      const tab = button(pageLabel(item, current.index), { class: 'c-tab', 'role': 'tab', 'aria-selected': String(item.pageId === current.preview?.pageId), onClick: () => {
        const preview = current.preview;
        if (preview?.workspaceId && preview?.revisionId) {
          if (item.pageId === preview.pageId) return;
          markOnboardingStep('browse');
          setPreviewLoading(true);
          void Promise.resolve(window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), item.pageId))
            .catch(() => undefined)
            .finally(() => { if (ctx.isCurrent?.()) setPreviewLoading(false); });
        }
      }});
      if (item.pageId === current.preview?.pageId) tab.classList.add('c-on');
      tabs.append(tab);
    }
    if (allPages.length > 4) {
      const modules = current.index?.project?.modules || [];
      const currentPageId = current.preview?.pageId;
      const inListed = listed.some((item) => item.pageId === currentPageId);
      const fileStem = (item) => String(item.path || '').split('/').filter(Boolean).pop() || '';
      const optionFor = (item) => {
        const name = pageLabel(item, current.index);
        const file = fileStem(item);
        const text = file && !name.toLowerCase().includes(file.toLowerCase()) ? `${name} (${file})` : name;
        return h('option', { value: item.pageId, text, selected: !inListed && item.pageId === currentPageId });
      };
      const groupedNodes = [];
      if (modules.length > 1) {
        const covered = new Set();
        for (const mod of modules) {
          const modPages = allPages.filter((item) => item.moduleId === mod.id);
          if (!modPages.length) continue;
          modPages.forEach((item) => covered.add(item.pageId));
          groupedNodes.push(h('optgroup', { label: moduleLabel(mod) }, modPages.map(optionFor)));
        }
        const rest = allPages.filter((item) => !covered.has(item.pageId));
        if (rest.length) groupedNodes.push(...rest.map(optionFor));
      } else {
        groupedNodes.push(...allPages.map(optionFor));
      }
      const moreSelect = h('select', { class: 'c-wb-select c-wb-page-select', 'aria-label': '切换全部页面', title: `共 ${allPages.length} 个已登记页面`, onChange: (event) => {
        const preview = current.preview;
        if (event.target.value && preview?.workspaceId && preview?.revisionId) {
          if (event.target.value === preview.pageId) return;
          markOnboardingStep('browse');
          setPreviewLoading(true);
          void Promise.resolve(window.stonemarkDesktop.openPage(preview.workspaceId, preview.revisionId, scenarioValue(preview), event.target.value))
            .catch(() => undefined)
            .finally(() => { if (ctx.isCurrent?.()) setPreviewLoading(false); });
        }
      } }, [h('option', { value: '', text: `全部页面 (${allPages.length})`, selected: inListed || !currentPageId }), ...groupedNodes]);
      tabs.append(moreSelect);
    }
    if (!allPages.length) tabs.append(h('span', { class: 'c-tab c-on', text: '暂无已登记页面' }));
  };

  const renderRecent = () => {
    recentHost.replaceChildren(h('div', { class: 'c-qhead' }, h('strong', { text: '最近动态' })));
    const preview = current.preview;
    recentHost.append(h('p', { text: preview ? `${pageLabel(preview.pageName || preview.pagePath, current.index)}正在预览` : '打开项目后，已登记页面会显示在画布中。' }));
    const history = current.history?.events || current.history?.items || current.history || [];
    const events = Array.isArray(history) && history.length ? history.slice(0, 5) : [{ at: '', message: preview ? '已打开当前页面' : '等待打开页面' }];
    const eventRows = events.map((event) => { const date = event.at ? new Date(event.at) : null; const time = date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}` : '最近'; return { time, text: event.message || event.note || event.kind || '项目状态已更新' }; });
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
    left.replaceChildren(h('div', { class: 'c-head' }, [h('strong', { class: 'c-t', text: '本次问题' }), h('span', { class: 'c-muted', text: '勾选已保存的问题后交给 AI' })]));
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
      for (const id of [...chosen]) if (!found.has(id)) chosen.delete(id);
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
        const checkWrap = h('label', { class: 'c-issue-row-check' }, [checkbox]);
        const rowBody = h('button', {
          type: 'button',
          class: 'c-issue-row-body',
          title: '点击查看问题详情或验收对比',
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
          title: '定位到画布元素',
          'aria-label': '定位到画布',
          dataset: { locateIssue: item.reviewId },
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            void handleLocateIssue(item, event.currentTarget);
          },
        });
        const delBtn = item.status === 'draft'
          ? button(iconEl('close'), {
            class: 'c-ghost c-row-delete-btn',
            size: 'sm',
            title: '删除草稿',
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
      const note = h('p', { class: 'c-muted c-wb-selection-note', text: chosen.size ? `已选择 ${chosen.size} 条问题` : '尚未选择问题' });
      left.append(note);
      const hostSelect = hostSelectControl({ value: selectedHost, onChange: (next) => { selectedHost = next; updateSelection(); } });
      sendButton = button(`交给 ${hostDisplayName(selectedHost)}（${chosen.size}）`, { tone: 'primary', disabled: chosen.size === 0, onClick: async (event) => {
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

  const identity = (value) => `${value.context?.kind || ''}|${value.workspaceId || ''}|${value.preview?.pageId || value.preview?.pagePath || ''}|${value.preview?.revisionId || ''}|${value.preview?.scenarioId || ''}|${value.preview?.canGoBack ? 1 : 0}|${value.preview?.canGoForward ? 1 : 0}|${value.history?.revisions?.length || 0}|${value.history?.baseline?.revisionId || ''}|${value.index?.updatedAt || ''}|${value.index?.pages?.length || 0}`;
  let lastIdentity = identity(current), lastWorkspace = current.workspaceId, lastHasWs = isWorkspaceOpen(current);
  const unsubscribe = window.stonemarkViewBridge?.subscribe?.((value) => {
    const nextIdentity = identity(value);
    const nextHasWs = isWorkspaceOpen(value);
    const workspaceChanged = value.workspaceId !== lastWorkspace || nextHasWs !== lastHasWs;
    current = value;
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

  const unregisterWorkbenchKeys = registerWorkbenchKeyHandler((lowerKey) => {
    if (!ctx.isCurrent?.()) return false;
    switch (lowerKey) {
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
    if (event.target instanceof Element && event.target.closest?.('.c-canvas-bar')) return;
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
    if (signal?.type === 'preview-loading' && ctx.isCurrent?.()) setPreviewLoading(Boolean(signal.loading));
  });
  const unsubscribeCanvasContext = window.stonemarkDesktop?.onCanvasContextAction?.((payload) => {
    if (!ctx.isCurrent?.()) return;
    const action = typeof payload === 'string' ? payload : payload?.action;
    if (action) void handleWorkbenchAction(action);
  });
  const refreshIssues = () => { if (!internalIssuesUpdate) void renderItems(); };
  window.addEventListener('stonemark:issues-updated', refreshIssues);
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
    window.removeEventListener('stonemark:issues-updated', refreshIssues);
    canvasBoundToSlot = false;
    void window.stonemarkViewBridge?.bindCanvas?.(null);
  });
}
