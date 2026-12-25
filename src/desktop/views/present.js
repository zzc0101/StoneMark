import { h, button } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { moduleLabel, pageLabel, scenarioCatalog, scenarioLabel, scenarioValue } from '../ui/labels.js';
import { getLocale, isEnglish } from '../ui/i18n.js';

function resolveCurrentTheme() {
  const fromApi = window.stonemarkTheme?.get?.();
  if (fromApi === 'dark' || fromApi === 'light') return fromApi;
  return document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
}

function buildOverlayPayload(snapshot, locale) {
  const presentPages = snapshot.index?.pages?.filter((item) => item.status === 'present') || [];
  const modules = snapshot.index?.project?.modules || [];
  const moduleMap = new Map(modules.map((mod) => [mod.id, moduleLabel(mod, locale)]));
  const pages = presentPages.map((page) => ({
    pageId: page.pageId,
    name: pageLabel(page, snapshot.index, locale),
    path: page.path || '',
    moduleName: page.moduleId ? (moduleMap.get(page.moduleId) || '') : '',
  }));

  const rawScenarios = scenarioCatalog(snapshot.index).length
    ? scenarioCatalog(snapshot.index)
    : scenarioCatalog(snapshot.index?.project);
  const defaultScenarioText = isEnglish(locale) ? 'Default Scenario' : '默认场景';
  const scenarios = rawScenarios.length > 0
    ? [
      { id: '', name: defaultScenarioText, entryPageId: snapshot.index?.project?.entryPageId || '' },
      ...rawScenarios.map((item) => ({
        id: String(item.scenarioId ?? item.id ?? ''),
        name: String(item.name || item.scenarioId || item.id || defaultScenarioText),
        entryPageId: item.entryPageId || '',
      })).filter((item) => item.id),
    ]
    : [];

  const currentScenarioId = scenarioValue(snapshot.preview) || '';
  const currentScenarioName = currentScenarioId
    ? scenarioLabel(snapshot.preview, snapshot.index, locale)
    : defaultScenarioText;

  return {
    visible: Boolean(snapshot.preview && presentPages.length > 0),
    theme: resolveCurrentTheme(),
    locale,
    pages,
    currentPageId: snapshot.preview?.pageId || '',
    scenarios,
    currentScenarioId,
    currentScenarioName,
  };
}

export async function mountPresent(root, params, ctx) {
  const slot = h('div', { class: 'c-present-demo', id: 'c-present-canvas' });
  const deviceFrame = h('div', { class: 'c-present-device-frame', 'aria-hidden': 'true', hidden: true });
  const stage = h('div', { class: 'c-present-screen' }, [deviceFrame, slot]);

  const useNativeOverlay = typeof window.stonemarkDesktop?.syncPresentOverlayState === 'function';

  // 非 Electron 原生透明浮层环境下的轻量降级底栏（纯 DOM/测试兼容）
  const fallbackNodes = [];
  let fallbackRatio = null;
  let fallbackPrevBtn = null;
  let fallbackNextBtn = null;
  let fallbackChrome = null;
  if (!useNativeOverlay) {
    fallbackRatio = h('span', { class: 'c-count', text: '0 / 0' });
    fallbackPrevBtn = button([iconEl('chevron-left')], {
      class: 'c-sm',
      'aria-label': '上一页',
      title: '上一页 (←)',
      onClick: () => move(-1),
    });
    fallbackNextBtn = button([iconEl('chevron-right')], {
      class: 'c-sm',
      'aria-label': '下一页',
      title: '下一页 (→ / 空格)',
      onClick: () => move(1),
    });
    fallbackChrome = h('div', { class: 'c-present-chrome' }, [
      fallbackPrevBtn,
      fallbackRatio,
      fallbackNextBtn,
      button([iconEl('annotate')], {
        class: 'c-sm',
        'aria-label': '标注当前页',
        title: '标注当前页',
        onClick: () => navigate('/workbench/annotate'),
      }),
      button('退出演示', {
        tone: 'primary',
        title: '退出演示 (Esc)',
        onClick: () => navigate('/workbench'),
      }),
    ]);
    fallbackNodes.push(fallbackChrome);
  }

  root.replaceChildren(stage, ...fallbackNodes);
  const product = document.querySelector('.c-ui');
  product?.classList.add('c-present');

  let currentPages = [];
  let currentIndex = -1;
  let activeDisplayMode = 'fill';
  let latestViewport = null;

  const updateDeviceBackdrop = () => {
    const vp = latestViewport;
    const isDeviceBackdrop = Boolean(
      activeDisplayMode === 'device'
      || (vp && vp.mode !== 'responsive' && vp.artboardRect && vp.stageSize
        && (vp.artboardRect.width < vp.stageSize.width - 2 || vp.artboardRect.height < vp.stageSize.height - 2)),
    );
    stage.classList.toggle('c-present-device-backdrop', isDeviceBackdrop);
    if (isDeviceBackdrop && vp?.artboardRect) {
      deviceFrame.hidden = false;
      deviceFrame.style.left = `${Math.round(vp.artboardRect.x)}px`;
      deviceFrame.style.top = `${Math.round(vp.artboardRect.y)}px`;
      deviceFrame.style.width = `${Math.round(vp.artboardRect.width)}px`;
      deviceFrame.style.height = `${Math.round(vp.artboardRect.height)}px`;
    } else {
      deviceFrame.hidden = true;
    }
  };

  const renderControls = () => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const locale = getLocale();
    currentPages = snapshot.index?.pages?.filter((item) => item.status === 'present') || [];
    const currentId = snapshot.preview?.pageId;
    currentIndex = currentPages.findIndex((page) => page.pageId === currentId);
    const ratioText = currentPages.length ? `${Math.max(1, currentIndex + 1)} / ${currentPages.length}` : '0 / 0';

    if (!snapshot.preview || !currentPages.length) {
      slot.replaceChildren(h('div', { class: 'c-empty c-present-empty' }, [
        h('b', { text: '暂无可演示页面' }),
        h('span', { text: '请先在工作台打开一个已登记页面。' }),
        button([iconEl('arrow-left'), h('span', { text: '返回工作台' })], { tone: 'primary', onClick: () => navigate('/workbench') }),
      ]));
    } else if (slot.childNodes.length) {
      slot.replaceChildren();
    }

    if (useNativeOverlay) {
      const payload = buildOverlayPayload(snapshot, locale);
      void Promise.resolve(window.stonemarkDesktop?.syncPresentOverlayState?.(payload))
        .then((result) => {
          if (!ctx.isCurrent?.()) return;
          if (result && (result.displayMode === 'fill' || result.displayMode === 'device')) {
            activeDisplayMode = result.displayMode;
            updateDeviceBackdrop();
          }
        })
        .catch(() => undefined);
    } else if (fallbackRatio && fallbackPrevBtn && fallbackNextBtn) {
      fallbackRatio.textContent = ratioText;
      fallbackPrevBtn.disabled = currentPages.length <= 1 || currentIndex <= 0;
      fallbackNextBtn.disabled = currentPages.length <= 1 || (currentIndex >= 0 && currentIndex >= currentPages.length - 1);
    }
  };

  const openPageById = (pageId) => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    if (snapshot.workspaceId && snapshot.preview?.revisionId && pageId) {
      void window.stonemarkDesktop?.openPage?.(
        snapshot.workspaceId,
        snapshot.preview.revisionId,
        scenarioValue(snapshot.preview),
        pageId,
      );
    }
  };

  const openScenario = (scenarioId) => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const targetScenario = scenarioId || null;
    if (!snapshot.preview?.revisionId) return;
    const rawScenarios = scenarioCatalog(snapshot.index).length
      ? scenarioCatalog(snapshot.index)
      : scenarioCatalog(snapshot.index?.project);
    const matchedScenario = targetScenario
      ? rawScenarios.find((item) => (item.scenarioId ?? item.id) === targetScenario)
      : null;
    const targetPageId = matchedScenario?.entryPageId
      || snapshot.preview.pageId
      || snapshot.index?.project?.entryPageId
      || currentPages[0]?.pageId;
    if (snapshot.workspaceId && targetPageId) {
      void window.stonemarkDesktop?.openPage?.(
        snapshot.workspaceId,
        snapshot.preview.revisionId,
        targetScenario,
        targetPageId,
      );
    } else if (snapshot.workspaceId && typeof window.stonemarkDesktop?.openRevision === 'function') {
      void window.stonemarkDesktop.openRevision(
        snapshot.workspaceId,
        snapshot.preview.revisionId,
        targetScenario,
        false,
        targetPageId,
      );
    }
  };

  const move = (delta) => {
    const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
    const list = snapshot.index?.pages?.filter((item) => item.status === 'present') || [];
    if (!list.length) return;
    const index = list.findIndex((page) => page.pageId === snapshot.preview?.pageId);
    const base = index < 0 ? 0 : index;
    const next = list[base + delta];
    if (next) openPageById(next.pageId);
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
    const lower = String(event.key || '').toLowerCase();
    if (lower === 'h') {
      event.preventDefault();
      if (useNativeOverlay) {
        void window.stonemarkDesktop?.togglePresentOverlayHidden?.();
      } else if (fallbackChrome) {
        fallbackChrome.classList.toggle('c-hide');
      }
      return;
    }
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

  const onThemeOrLocaleChanged = () => renderControls();

  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('stonemark:theme-changed', onThemeOrLocaleChanged);
  window.addEventListener('stonemark:locale-changed', onThemeOrLocaleChanged);

  const unsubscribeSignal = window.stonemarkDesktop?.onProductPreviewSignal?.((signal) => {
    if (!ctx.isCurrent?.() || signal?.type !== 'present-key') return;
    if (signal.direction === 'toggle-hidden' || signal.code === 'KeyH') return;
    if (signal.direction === 'prev' || signal.key === 'ArrowLeft' || signal.key === 'PageUp' || (signal.shiftKey && (signal.key === 'Space' || signal.key === ' '))) {
      move(-1);
    } else if (signal.direction === 'next' || signal.key === 'ArrowRight' || signal.key === 'PageDown' || signal.key === 'Space' || signal.key === ' ') {
      move(1);
    }
  });

  const unsubscribeOverlayAction = window.stonemarkDesktop?.onPresentOverlayAction?.((action) => {
    if (!ctx.isCurrent?.() || !action || typeof action !== 'object') return;
    if (action.type === 'prev') move(-1);
    else if (action.type === 'next') move(1);
    else if (action.type === 'open-page') openPageById(action.pageId);
    else if (action.type === 'select-scenario') openScenario(action.scenarioId);
    else if (action.type === 'annotate') navigate('/workbench/annotate');
    else if (action.type === 'exit') navigate('/workbench');
    else if (action.type === 'display-mode-changed') {
      activeDisplayMode = action.displayMode === 'device' ? 'device' : 'fill';
      updateDeviceBackdrop();
    }
  });

  const unsubscribeViewport = window.stonemarkDesktop?.onPreviewViewport?.((vp) => {
    if (!ctx.isCurrent?.()) return;
    latestViewport = vp || null;
    updateDeviceBackdrop();
  });

  const unsubscribe = window.stonemarkViewBridge?.subscribe?.(() => renderControls());
  renderControls();

  ctx.cleanup?.(() => {
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('stonemark:theme-changed', onThemeOrLocaleChanged);
    window.removeEventListener('stonemark:locale-changed', onThemeOrLocaleChanged);
    unsubscribeSignal?.();
    unsubscribeOverlayAction?.();
    unsubscribeViewport?.();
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
  renderControls();
}
