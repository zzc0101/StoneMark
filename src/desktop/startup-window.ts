export type StartupThemePreference = 'system' | 'light' | 'dark';
export type ResolvedStartupTheme = 'light' | 'dark';

export const STARTUP_BG_LIGHT = '#EAEEF4';
export const STARTUP_BG_DARK = '#0E1015';
export const STARTUP_SHOW_FALLBACK_MS = 1200;

export function resolveStartupTheme(
  preference: StartupThemePreference,
  systemPrefersDark: boolean,
): ResolvedStartupTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function resolveStartupBackgroundColor(
  preference: StartupThemePreference,
  systemPrefersDark: boolean,
): string {
  return resolveStartupTheme(preference, systemPrefersDark) === 'dark'
    ? STARTUP_BG_DARK
    : STARTUP_BG_LIGHT;
}

export interface ReadyShowWindowLike {
  once(event: 'ready-to-show' | 'closed', listener: () => void): unknown;
  removeListener?(event: 'ready-to-show' | 'closed', listener: () => void): unknown;
  isDestroyed(): boolean;
  isVisible?(): boolean;
  show(): void;
}

export interface ReadyShowHandle {
  revealNow: () => boolean;
  cancel: () => void;
}

export function attachWindowReadyShow(
  win: ReadyShowWindowLike,
  options: { fallbackMs?: number; schedule?: typeof setTimeout; clear?: typeof clearTimeout; onShown?: () => void } = {},
): ReadyShowHandle {
  const fallbackMs = options.fallbackMs ?? STARTUP_SHOW_FALLBACK_MS;
  const schedule = options.schedule ?? setTimeout;
  const clear = options.clear ?? clearTimeout;
  let shown = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (timer !== null) {
      clear(timer);
      timer = null;
    }
    win.removeListener?.('ready-to-show', onReadyToShow);
    win.removeListener?.('closed', onClosed);
  };

  const revealNow = (): boolean => {
    if (shown) return false;
    shown = true;
    cleanup();
    if (win.isDestroyed()) return false;
    if (!win.isVisible?.()) win.show();
    options.onShown?.();
    return true;
  };

  const onReadyToShow = () => {
    revealNow();
  };

  const onClosed = () => {
    shown = true;
    cleanup();
  };

  win.once('ready-to-show', onReadyToShow);
  win.once('closed', onClosed);
  timer = schedule(() => {
    timer = null;
    revealNow();
  }, Math.max(0, fallbackMs));
  if (typeof timer === 'object' && timer && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    revealNow,
    cancel: onClosed,
  };
}
