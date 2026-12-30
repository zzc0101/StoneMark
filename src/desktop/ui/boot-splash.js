export const BOOT_SPLASH_ID = 'stonemark-boot-splash';
export const BOOT_STATUS_ID = 'stonemark-boot-status';
// 对应 shell.html 内联 CSS 开场动画的最晚落定时间：
// 三块石标(820ms) + 品牌字标(820ms) + 进度条(840ms) + 状态文案(560ms+320ms=880ms)
export const BOOT_INTRO_ANIMATION_MS = 880;
// 完整播完开场动画(880ms) + 进度条平滑拉满与品牌定格呼吸感，确保启动动画完整播完后再揭示主程序
export const BOOT_MIN_HOLD_MS = 1560;
export const BOOT_REDUCED_HOLD_MS = 120;
// 从窗口可见且首帧动画起播起算的最长等待上限，确保慢启动场景仍永不阻塞用户
export const BOOT_MAX_WAIT_MS = 3600;
export const BOOT_EXIT_FALLBACK_MS = 420;
// 晚于入场动画才就绪时，至少留足进度条拉满过渡(460ms)与短定格后再退场
export const BOOT_READY_BEAT_MS = 500;
export const BOOT_VISIBLE_FALLBACK_MS = 250;
// 进度条槽在 520ms 开始浮现，拉满动画不早于 620ms 起跑，确保用户看清从左到右走满全过程
const BOOT_PROGRESS_FILL_START_MS = 620;
// 等待最晚入场元素 animationend 的安全兜底冗余时长
const BOOT_INTRO_END_BUFFER_MS = 480;

export function createBootSplashController(options = {}) {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const locationHash = options.locationHash ?? win.location?.hash ?? '';
  const host = options.host ?? null;
  const now = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  const startedAt = typeof options.startedAt === 'number'
    ? options.startedAt
    : (typeof win.__stonemarkBootStartedAt === 'number' ? win.__stonemarkBootStartedAt : now());
  const minHoldMs = options.minHoldMs ?? BOOT_MIN_HOLD_MS;
  const reducedHoldMs = options.reducedHoldMs ?? BOOT_REDUCED_HOLD_MS;
  const maxWaitMs = options.maxWaitMs ?? BOOT_MAX_WAIT_MS;
  const exitFallbackMs = options.exitFallbackMs ?? BOOT_EXIT_FALLBACK_MS;
  const readyBeatMs = options.readyBeatMs ?? BOOT_READY_BEAT_MS;
  const visibleFallbackMs = options.visibleFallbackMs ?? BOOT_VISIBLE_FALLBACK_MS;
  const waitForWindowShow = Boolean(options.waitForWindowShow);
  const reducedMotion = options.reducedMotion ?? Boolean(win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const schedule = options.schedule ?? setTimeout;
  const clear = options.clear ?? clearTimeout;
  const requestFrame = typeof options.requestAnimationFrame === 'function'
    ? options.requestAnimationFrame
    : (typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null);
  const cancelFrame = typeof options.cancelAnimationFrame === 'function'
    ? options.cancelAnimationFrame
    : (typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null);

  const rawGates = Array.isArray(options.requiredGates)
    ? options.requiredGates.filter((name) => typeof name === 'string' && name.trim())
    : [];
  const requiredGates = new Set(rawGates);
  const completedGates = new Set();

  const splash = doc.getElementById?.(BOOT_SPLASH_ID) ?? doc.querySelector?.(`#${BOOT_SPLASH_ID}`) ?? null;
  const statusEl = doc.getElementById?.(BOOT_STATUS_ID) ?? doc.querySelector?.(`#${BOOT_STATUS_ID}`) ?? null;

  const trackIntroAnimation = !reducedMotion
    && Boolean(requestFrame)
    && Boolean(statusEl && typeof statusEl.addEventListener === 'function');

  let visibleStartedAt = startedAt;
  let visibleStarted = !waitForWindowShow;
  let frameSynced = !requestFrame || reducedMotion;
  let introAnimationDone = !trackIntroAnimation;
  let readyMarked = false;
  let readyMarkedAt = null;
  let serviceOk = true;
  let leaving = false;
  let dismissed = false;
  let visibleTimer = null;
  let holdTimer = null;
  let introFallbackTimer = null;
  let maxTimer = null;
  let exitTimer = null;
  let revealCleanupTimer = null;
  let rafHandle1 = null;
  let rafHandle2 = null;

  const clearTimer = (handle) => {
    if (handle !== null) clear(handle);
    return null;
  };

  const clearFrames = () => {
    if (rafHandle1 !== null) {
      cancelFrame?.(rafHandle1);
      rafHandle1 = null;
    }
    if (rafHandle2 !== null) {
      cancelFrame?.(rafHandle2);
      rafHandle2 = null;
    }
  };

  const unrefTimer = (handle) => {
    if (handle && typeof handle === 'object' && typeof handle.unref === 'function') handle.unref();
    return handle;
  };

  const cleanupIntroTracking = () => {
    introFallbackTimer = clearTimer(introFallbackTimer);
    statusEl?.removeEventListener?.('animationend', onIntroAnimationEnd);
  };

  const finishRemoval = () => {
    if (dismissed) return;
    dismissed = true;
    clearFrames();
    cleanupIntroTracking();
    visibleTimer = clearTimer(visibleTimer);
    holdTimer = clearTimer(holdTimer);
    maxTimer = clearTimer(maxTimer);
    exitTimer = clearTimer(exitTimer);
    win.removeEventListener?.('stonemark:boot-ready', onBootReadyEvent);
    splash?.removeEventListener?.('transitionend', onTransitionEnd);
    splash?.remove?.();
  };

  const cleanupRevealClass = () => {
    revealCleanupTimer = clearTimer(revealCleanupTimer);
    host?.classList?.remove?.('c-boot-entering', 'c-boot-revealed');
  };

  const onTransitionEnd = (event) => {
    if (event && event.target && splash && event.target !== splash) return;
    if (event && event.propertyName && event.propertyName !== 'opacity') return;
    finishRemoval();
  };

  // Legacy harness mode bypasses splash completely without delay.
  if (locationHash === '#legacy' || !splash) {
    splash?.remove?.();
    cleanupRevealClass();
    dismissed = true;
    return {
      syncTheme() {},
      setStatus() {},
      markVisible() {},
      completeGate() {},
      markReady() {},
      dismissNow() {},
      isDismissed: () => true,
      isLeaving: () => false,
      getPendingGates: () => [],
    };
  }

  if (!reducedMotion && host?.classList) {
    host.classList.add('c-boot-entering');
  }

  const syncTheme = (actualTheme) => {
    if (actualTheme !== 'light' && actualTheme !== 'dark') return;
    if (doc.documentElement?.dataset) doc.documentElement.dataset.theme = actualTheme;
    if (doc.documentElement?.style) doc.documentElement.style.colorScheme = actualTheme;
    if (splash?.dataset) splash.dataset.theme = actualTheme;
  };

  const isEn = () => doc.documentElement?.dataset?.locale === 'en-US';
  const localizeBootText = (text) => {
    if (!isEn()) return text;
    if (text === '准备就绪') return 'Ready';
    if (text === '离线模式就绪') return 'Ready (Offline Mode)';
    if (text === '正在进入工作区…') return 'Entering workspace…';
    if (text === '正在连接本地工作区…') return 'Connecting to local workspace…';
    if (text === '正在加载工作区内容…') return 'Loading workspace content…';
    return text;
  };
  const setStatus = (text) => {
    if (statusEl && typeof text === 'string' && text.trim()) {
      statusEl.textContent = localizeBootText(text);
    }
  };

  const beginExit = () => {
    if (leaving || dismissed) return;
    leaving = true;
    clearFrames();
    cleanupIntroTracking();
    visibleTimer = clearTimer(visibleTimer);
    holdTimer = clearTimer(holdTimer);
    maxTimer = clearTimer(maxTimer);
    win.removeEventListener?.('stonemark:boot-ready', onBootReadyEvent);

    splash.classList?.add?.('is-leaving');
    splash.setAttribute?.('aria-hidden', 'true');

    if (host?.classList) {
      host.classList.remove('c-boot-entering');
      if (!reducedMotion) {
        host.classList.add('c-boot-revealed');
        revealCleanupTimer = unrefTimer(schedule(cleanupRevealClass, exitFallbackMs));
      }
    }

    if (reducedMotion) {
      exitTimer = unrefTimer(schedule(finishRemoval, 30));
      return;
    }

    splash.addEventListener?.('transitionend', onTransitionEnd);
    exitTimer = unrefTimer(schedule(finishRemoval, exitFallbackMs));
  };

  const scheduleMaxWait = (anchorAt, extraMs = 0) => {
    if (leaving || dismissed) return;
    maxTimer = clearTimer(maxTimer);
    const elapsedFromAnchor = Math.max(0, now() - anchorAt);
    const remaining = Math.max(0, Math.round(maxWaitMs + extraMs - elapsedFromAnchor));
    maxTimer = unrefTimer(schedule(() => {
      maxTimer = null;
      if (!readyMarked) {
        setStatus('正在进入工作区…');
        splash.classList?.add?.('is-ready');
      }
      beginExit();
    }, remaining));
  };

  const scheduleReadyExit = () => {
    if (!readyMarked || !visibleStarted || !frameSynced || !introAnimationDone || leaving || dismissed) return;
    holdTimer = clearTimer(holdTimer);
    const currentNow = now();
    const elapsed = Math.max(0, currentNow - visibleStartedAt);
    const targetHold = reducedMotion ? reducedHoldMs : minHoldMs;
    const minBeat = reducedMotion ? 0 : readyBeatMs;
    const readyAnchor = typeof readyMarkedAt === 'number' ? readyMarkedAt : currentNow;
    const beatRemaining = Math.max(0, Math.round(minBeat - Math.max(0, currentNow - readyAnchor)));
    const remaining = Math.max(beatRemaining, Math.round(targetHold - elapsed));

    if (remaining <= 0) {
      beginExit();
    } else {
      holdTimer = unrefTimer(schedule(beginExit, remaining));
    }
  };

  function onIntroAnimationEnd(event) {
    if (event && event.target && statusEl && event.target !== statusEl) return;
    if (introAnimationDone) return;
    introAnimationDone = true;
    cleanupIntroTracking();
    scheduleReadyExit();
  }

  const startIntroCompletionTracking = () => {
    if (!trackIntroAnimation || introAnimationDone || leaving || dismissed) return;
    statusEl.addEventListener('animationend', onIntroAnimationEnd);
    introFallbackTimer = clearTimer(introFallbackTimer);
    introFallbackTimer = unrefTimer(schedule(() => {
      introFallbackTimer = null;
      if (introAnimationDone || leaving || dismissed) return;
      introAnimationDone = true;
      cleanupIntroTracking();
      scheduleReadyExit();
    }, BOOT_INTRO_ANIMATION_MS + BOOT_INTRO_END_BUFFER_MS));
  };

  const syncProgressFillDelay = () => {
    if (!splash?.style || typeof splash.style.setProperty !== 'function') return;
    if (reducedMotion) {
      splash.style.setProperty('--sm-boot-fill-delay', '0ms');
      return;
    }
    const elapsed = visibleStarted && frameSynced ? Math.max(0, now() - visibleStartedAt) : 0;
    const delayMs = Math.max(0, Math.round(BOOT_PROGRESS_FILL_START_MS - elapsed));
    splash.style.setProperty('--sm-boot-fill-delay', `${delayMs}ms`);
  };

  const beginAnimationPlayback = (useAnchorFromNow) => {
    splash.classList?.add?.('is-playing');
    if (requestFrame && !reducedMotion) {
      frameSynced = false;
      clearFrames();
      // 等待两帧 rAF，将计时锚定到浏览器真正开始绘制启动动画的那一帧，避免主线程初始化偷走播放时长
      rafHandle1 = requestFrame(() => {
        rafHandle1 = null;
        if (leaving || dismissed) return;
        rafHandle2 = requestFrame(() => {
          rafHandle2 = null;
          if (leaving || dismissed) return;
          frameSynced = true;
          visibleStartedAt = now();
          if (readyMarked) syncProgressFillDelay();
          startIntroCompletionTracking();
          scheduleMaxWait(visibleStartedAt);
          if (readyMarked) scheduleReadyExit();
        });
      });
      return;
    }
    frameSynced = true;
    if (useAnchorFromNow) visibleStartedAt = now();
    if (readyMarked) syncProgressFillDelay();
    startIntroCompletionTracking();
    scheduleMaxWait(visibleStartedAt);
    if (readyMarked) scheduleReadyExit();
  };

  const markVisible = () => {
    if (visibleStarted || leaving || dismissed) return;
    visibleStarted = true;
    visibleTimer = clearTimer(visibleTimer);
    visibleStartedAt = now();
    beginAnimationPlayback(true);
  };

  const markReady = (statusText = '准备就绪') => {
    if (readyMarked || leaving || dismissed) return;
    readyMarked = true;
    readyMarkedAt = now();
    for (const gate of requiredGates) completedGates.add(gate);
    setStatus(statusText);
    syncProgressFillDelay();
    splash.classList?.add?.('is-ready');
    scheduleReadyExit();
  };

  const completeGate = (gateName, gateOptions = {}) => {
    if (readyMarked || leaving || dismissed) return;
    if (gateName === 'service' && gateOptions.ok === false) {
      serviceOk = false;
    }
    if (typeof gateName === 'string' && gateName.trim()) {
      completedGates.add(gateName);
    }

    if (requiredGates.size === 0) {
      markReady(gateOptions.statusText ?? (serviceOk ? '准备就绪' : '离线模式就绪'));
      return;
    }

    let allCompleted = true;
    for (const gate of requiredGates) {
      if (!completedGates.has(gate)) {
        allCompleted = false;
        break;
      }
    }

    if (allCompleted) {
      const readyText = gateOptions.statusText ?? (serviceOk ? '准备就绪' : '离线模式就绪');
      markReady(readyText);
      return;
    }

    if (typeof gateOptions.pendingStatus === 'string' && gateOptions.pendingStatus.trim()) {
      setStatus(gateOptions.pendingStatus);
    } else if (gateName === 'service' && requiredGates.has('content') && !completedGates.has('content')) {
      setStatus('正在加载工作区内容…');
    }
  };

  if (visibleStarted) {
    beginAnimationPlayback(false);
  } else {
    visibleTimer = unrefTimer(schedule(markVisible, visibleFallbackMs));
    scheduleMaxWait(startedAt, visibleFallbackMs);
  }

  const handleBootReadySignal = (detail) => {
    const ok = detail?.ok !== false;
    if (requiredGates.size > 0 && requiredGates.has('service')) {
      completeGate('service', {
        ok,
        pendingStatus: '正在加载工作区内容…',
      });
    } else {
      markReady(ok ? '准备就绪' : '离线模式就绪');
    }
  };

  const onBootReadyEvent = (event) => {
    handleBootReadySignal(event?.detail);
  };

  win.addEventListener?.('stonemark:boot-ready', onBootReadyEvent);

  if (win.__stonemarkBootReady) {
    handleBootReadySignal(win.__stonemarkBootReady);
  }

  return {
    syncTheme,
    setStatus,
    markVisible,
    completeGate,
    markReady,
    dismissNow: beginExit,
    isDismissed: () => dismissed,
    isLeaving: () => leaving,
    getPendingGates: () => [...requiredGates].filter((gate) => !completedGates.has(gate)),
  };
}
