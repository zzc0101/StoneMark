export const BOOT_SPLASH_ID = 'stonemark-boot-splash';
export const BOOT_STATUS_ID = 'stonemark-boot-status';
// 对应 shell.html 内联 CSS 开场动画的最晚落定时间：
// 三块石标(820ms) + 品牌字标(820ms) + 进度条(840ms) + 状态文案(560ms+320ms=880ms)
export const BOOT_INTRO_ANIMATION_MS = 880;
// 完整播完开场动画(880ms)后再保留 80ms 落定呼吸感，避免动画半截被切断
export const BOOT_MIN_HOLD_MS = 960;
export const BOOT_REDUCED_HOLD_MS = 120;
// 从窗口可见起算的最长等待上限，确保慢启动场景仍永不阻塞用户
export const BOOT_MAX_WAIT_MS = 2400;
export const BOOT_EXIT_FALLBACK_MS = 420;
export const BOOT_READY_BEAT_MS = 120;
export const BOOT_VISIBLE_FALLBACK_MS = 250;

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

  const rawGates = Array.isArray(options.requiredGates)
    ? options.requiredGates.filter((name) => typeof name === 'string' && name.trim())
    : [];
  const requiredGates = new Set(rawGates);
  const completedGates = new Set();

  const splash = doc.getElementById?.(BOOT_SPLASH_ID) ?? doc.querySelector?.(`#${BOOT_SPLASH_ID}`) ?? null;
  const statusEl = doc.getElementById?.(BOOT_STATUS_ID) ?? doc.querySelector?.(`#${BOOT_STATUS_ID}`) ?? null;

  let visibleStartedAt = startedAt;
  let visibleStarted = !waitForWindowShow;
  let readyMarked = false;
  let serviceOk = true;
  let leaving = false;
  let dismissed = false;
  let visibleTimer = null;
  let holdTimer = null;
  let maxTimer = null;
  let exitTimer = null;
  let revealCleanupTimer = null;

  const clearTimer = (handle) => {
    if (handle !== null) clear(handle);
    return null;
  };

  const unrefTimer = (handle) => {
    if (handle && typeof handle === 'object' && typeof handle.unref === 'function') handle.unref();
    return handle;
  };

  const finishRemoval = () => {
    if (dismissed) return;
    dismissed = true;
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
    if (!readyMarked || !visibleStarted || leaving || dismissed) return;
    holdTimer = clearTimer(holdTimer);
    const elapsed = Math.max(0, now() - visibleStartedAt);
    const targetHold = reducedMotion ? reducedHoldMs : minHoldMs;
    const minBeat = reducedMotion ? 0 : readyBeatMs;
    const remaining = Math.max(minBeat, Math.round(targetHold - elapsed));

    if (remaining <= 0) {
      beginExit();
    } else {
      holdTimer = unrefTimer(schedule(beginExit, remaining));
    }
  };

  const markVisible = () => {
    if (visibleStarted || leaving || dismissed) return;
    visibleStarted = true;
    visibleTimer = clearTimer(visibleTimer);
    visibleStartedAt = now();
    splash.classList?.add?.('is-playing');
    scheduleMaxWait(visibleStartedAt);
    if (readyMarked) scheduleReadyExit();
  };

  const markReady = (statusText = '准备就绪') => {
    if (readyMarked || leaving || dismissed) return;
    readyMarked = true;
    for (const gate of requiredGates) completedGates.add(gate);
    setStatus(statusText);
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
    splash.classList?.add?.('is-playing');
    scheduleMaxWait(startedAt);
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
