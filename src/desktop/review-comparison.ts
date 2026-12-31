import type { BrowserWindow as BrowserWindowType } from 'electron';
import type { RevisionPreview } from '../contracts/revisions.js';
import { pathSchema, type Project } from '../contracts/index.js';
import type { ReviewVerificationContext } from '../contracts/review-verification.js';
import { isPreviewRequestAllowed } from './preview-server.js';
import { encodeCapturePng } from './capture-png.js';
import { resolveStartupBackgroundColor } from './startup-window.js';

export type ComparisonAnchor = {
  stonemarkId?: string;
  tag?: string;
  role?: string;
  name?: string;
  text?: string;
  scope?: string;
  desiredViewportY?: number;
  desiredViewportX?: number;
};

export type ReviewComparisonInput = {
  preview: RevisionPreview;
  workspaceId: string;
  comparisonId: string;
  width: number;
  height: number;
  scroll?: { x: number; y: number };
  anchor?: ComparisonAnchor | null;
  title: string;
  isCurrent: () => boolean;
  onCreated?: (comparison: ReviewComparison) => void;
  onClosed: () => void;
  show?: boolean;
};

export function comparisonTarget(context: ReviewVerificationContext, project: Project, sceneSource: 'evidence' | 'currentTarget' = 'evidence'): {
  evidenceRevisionId: string;
  scenarioId: string | null;
  pageId?: string;
  pagePath?: string;
  width: number;
  height: number;
} {
  const evidence = context.sourceDraft.evidence;
  const width = evidence.viewport.width;
  const height = evidence.viewport.height;
  if (!Number.isSafeInteger(width) || width < 1 || width > 8192 || !Number.isSafeInteger(height) || height < 1 || height > 8192) throw new Error('原证据视口尺寸无效');
  const scenarioId = sceneSource === 'currentTarget' && context.currentTarget
    ? context.currentTarget.scenarioId ?? null
    : evidence.scenarioId ?? null;
  if (scenarioId && !project.scenarios?.some(scene => scene.id === scenarioId)) throw new Error('原证据场景不属于目标修订或已删除');
  const pageId = context.currentTarget ? context.currentTarget.pageId : evidence.pageId;
  if (pageId) {
    if (!project.modules.some(module => module.pages.some(page => page.id === pageId))) throw new Error('目标修订已删除原定位页面，请先重新定位');
    return { evidenceRevisionId: evidence.revisionId, scenarioId, pageId, width, height };
  }
  const parsedPath = pathSchema.safeParse(context.currentTarget?.path ?? evidence.path);
  if (!parsedPath.success) throw new Error('原证据HTML路径无效');
  const pagePath = parsedPath.data;
  if (!/\.html?$/i.test(pagePath)) throw new Error('原证据HTML路径无效');
  return { evidenceRevisionId: evidence.revisionId, scenarioId, pagePath, width, height };
}

export function comparisonScroll(context: ReviewVerificationContext): { x: number; y: number } {
  const scroll = context.sourceDraft?.evidence?.scroll;
  return {
    x: Math.max(0, Math.round(Number(scroll?.x) || 0)),
    y: Math.max(0, Math.round(Number(scroll?.y) || 0)),
  };
}

export function comparisonAnchor(context: ReviewVerificationContext): ComparisonAnchor | null {
  const target = context.currentTarget?.target ?? context.sourceDraft?.evidence?.target;
  if (!target) return null;
  const tag = target.tag && /^[a-z][a-z0-9-]*$/i.test(target.tag) ? target.tag.toLowerCase() : undefined;
  const hasIdentity = Boolean(target.stonemarkId || target.name || target.text);
  if (!hasIdentity) return null;
  const scroll = comparisonScroll(context);
  const viewport = context.sourceDraft?.evidence?.viewport;
  let desiredViewportY: number | undefined;
  let desiredViewportX: number | undefined;
  if (target.rect && viewport && viewport.height > 0 && viewport.width > 0) {
    const relY = Math.round(target.rect.y - scroll.y);
    const relX = Math.round(target.rect.x - scroll.x);
    if (relY >= 0 && relY <= viewport.height) desiredViewportY = relY;
    if (relX >= 0 && relX <= viewport.width) desiredViewportX = relX;
  }
  return {
    ...(target.stonemarkId ? { stonemarkId: target.stonemarkId } : {}),
    ...(tag ? { tag } : {}),
    ...(target.role ? { role: target.role } : {}),
    ...(target.name ? { name: target.name } : {}),
    ...(target.text ? { text: target.text } : {}),
    ...(target.scope ? { scope: target.scope } : {}),
    ...(desiredViewportY !== undefined ? { desiredViewportY } : {}),
    ...(desiredViewportX !== undefined ? { desiredViewportX } : {}),
  };
}

export function restoreComparisonScrollScript(
  scroll: { x: number; y: number },
  anchor: ComparisonAnchor | null = null,
): string {
  const x = Math.max(0, Math.round(Number(scroll.x) || 0));
  const y = Math.max(0, Math.round(Number(scroll.y) || 0));
  const safeAnchor = anchor ? JSON.stringify(anchor) : 'null';
  return `(() => {
    const tx = ${x}, ty = ${y};
    const anchor = ${safeAnchor};
    const cleanText = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isScrollableStyle = (v) => v === 'auto' || v === 'scroll' || v === 'overlay';
    const docScroller = document.scrollingElement || document.documentElement;

    const findBestContainer = () => {
      let best = null;
      let bestScore = -1;
      const seen = new Set();
      const candidates = [document.body, ...document.querySelectorAll('main, [role="main"], article, section, div, aside')];
      for (const el of candidates) {
        if (!el || el === docScroller || el === document.documentElement || seen.has(el)) continue;
        seen.add(el);
        const st = getComputedStyle(el);
        const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
        const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
        const canY = ty > 0 && isScrollableStyle(st.overflowY) && maxY > 2;
        const canX = tx > 0 && isScrollableStyle(st.overflowX) && maxX > 2;
        if (!canY && !canX) continue;
        if (el.clientWidth < 120 || el.clientHeight < 120) continue;
        const area = el.clientWidth * el.clientHeight;
        const covY = ty > 0 ? Math.min(1, maxY / ty) : 1;
        const covX = tx > 0 ? Math.min(1, maxX / tx) : 1;
        const reaches = (ty === 0 || maxY >= ty - 8) && (tx === 0 || maxX >= tx - 8);
        const boost = el.tagName === 'MAIN' || el.getAttribute('role') === 'main' ? 1.5 : 1;
        const score = (reaches ? 1e11 : 0) + (covY * covX) * 1e9 + area * boost;
        if (score > bestScore) { bestScore = score; best = el; }
      }
      return best;
    };

    const findAnchorElement = () => {
      if (!anchor) return null;
      if (anchor.stonemarkId) {
        let matches = [...document.querySelectorAll('[data-stonemark-id]')].filter(
          (e) => e.getAttribute('data-stonemark-id') === anchor.stonemarkId,
        );
        if (matches.length > 1 && anchor.scope) {
          matches = matches.filter((e) => (e.parentElement?.getAttribute('data-stonemark-id') || e.parentElement?.tagName.toLowerCase()) === anchor.scope);
        }
        if (matches.length === 1) return matches[0];
      }
      const selector = anchor.tag || '*';
      const nodes = [...document.querySelectorAll(selector)];
      const targetName = cleanText(anchor.name);
      const targetText = cleanText(anchor.text);
      const matchSemantic = (requireScope, allowSubstring) => nodes.filter((e) => {
        const r = e.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const role = e.getAttribute('role') || ({ BUTTON: 'button', A: 'link', INPUT: 'textbox', TEXTAREA: 'textbox', SELECT: 'combobox' }[e.tagName] || '');
        const label = cleanText(e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || e.textContent);
        const scope = e.parentElement?.getAttribute('data-stonemark-id') || e.parentElement?.tagName.toLowerCase();
        if (requireScope && anchor.scope && scope !== anchor.scope) return false;
        if (anchor.role && role !== anchor.role) return false;
        const exactName = Boolean(targetName && (label === targetName || label.slice(0, 120) === targetName));
        const exactText = Boolean(targetText && (label === targetText || label.slice(0, 160) === targetText));
        if (exactName || exactText) return true;
        if (!allowSubstring) return false;
        const subName = Boolean(targetName.length >= 4 && label.includes(targetName));
        const subText = Boolean(targetText.length >= 4 && label.includes(targetText));
        return subName || subText;
      });
      let matches = matchSemantic(true, false);
      if (matches.length !== 1 && anchor.scope) matches = matchSemantic(false, false);
      if (matches.length === 1) return matches[0];
      if (matches.length === 0) {
        matches = matchSemantic(true, true);
        if (matches.length === 0 && anchor.scope) matches = matchSemantic(false, true);
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
          matches.sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return (ra.width * ra.height) - (rb.width * rb.height);
          });
          return matches[0];
        }
      }
      return null;
    };

    const scrollElementToDesiredViewport = (targetEl) => {
      const rect = targetEl.getBoundingClientRect();
      const desiredY = typeof anchor?.desiredViewportY === 'number'
        ? anchor.desiredViewportY
        : Math.max(24, Math.round((window.innerHeight - rect.height) / 2));
      const deltaY = Math.round(rect.top - desiredY);
      if (Math.abs(deltaY) <= 12) return { aligned: true, mode: 'anchor', x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0) };
      let ancestor = targetEl.parentElement;
      while (ancestor && ancestor !== document.documentElement) {
        const st = getComputedStyle(ancestor);
        const maxY = Math.max(0, ancestor.scrollHeight - ancestor.clientHeight);
        if (isScrollableStyle(st.overflowY) && maxY > 2) {
          const nextTop = Math.max(0, Math.min(maxY, ancestor.scrollTop + deltaY));
          try { ancestor.scrollTo({ top: nextTop, behavior: 'instant' }); } catch { ancestor.scrollTop = nextTop; }
          if (Math.abs(ancestor.scrollTop - nextTop) <= 4 || Math.abs(deltaY) > 0) {
            return { aligned: true, mode: 'anchor-container', x: Math.round(ancestor.scrollLeft || 0), y: Math.round(ancestor.scrollTop || 0) };
          }
        }
        ancestor = ancestor.parentElement;
      }
      const nextWinY = Math.max(0, (window.scrollY || 0) + deltaY);
      try { window.scrollTo({ left: window.scrollX || 0, top: nextWinY, behavior: 'instant' }); } catch { window.scrollTo(window.scrollX || 0, nextWinY); }
      return { aligned: true, mode: 'anchor-window', x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0) };
    };

    let result = { mode: 'none', x: 0, y: 0 };
    if (tx > 0 || ty > 0) {
      const docMaxX = Math.max(0, (docScroller?.scrollWidth || 0) - window.innerWidth);
      const docMaxY = Math.max(0, (docScroller?.scrollHeight || 0) - window.innerHeight);
      const best = findBestContainer();
      const bestMaxY = best ? Math.max(0, best.scrollHeight - best.clientHeight) : 0;
      const bestMaxX = best ? Math.max(0, best.scrollWidth - best.clientWidth) : 0;
      const winCanReach = (ty === 0 || docMaxY >= ty - 8) && (tx === 0 || docMaxX >= tx - 8);
      const innerBetterY = ty > 0 && bestMaxY > docMaxY + 16 && docMaxY < ty - 8;
      const innerBetterX = tx > 0 && bestMaxX > docMaxX + 16 && docMaxX < tx - 8;

      if (best && !winCanReach && (innerBetterY || innerBetterX)) {
        try { best.scrollTo({ left: tx, top: ty, behavior: 'instant' }); } catch { best.scrollLeft = tx; best.scrollTop = ty; }
        result = { mode: 'container', x: Math.round(best.scrollLeft || 0), y: Math.round(best.scrollTop || 0) };
      } else {
        try { window.scrollTo({ left: tx, top: ty, behavior: 'instant' }); } catch { window.scrollTo(tx, ty); }
        const curX = Math.round(window.scrollX || 0);
        const curY = Math.round(window.scrollY || 0);
        const winReached = (ty === 0 || Math.abs(curY - ty) <= 8 || curY >= docMaxY - 4) && (tx === 0 || Math.abs(curX - tx) <= 8 || curX >= docMaxX - 4);
        if (winReached && ((ty === 0 || curY > 0) && (tx === 0 || curX > 0))) {
          result = { mode: 'window', x: curX, y: curY };
        } else if (best) {
          try { best.scrollTo({ left: tx, top: ty, behavior: 'instant' }); } catch { best.scrollLeft = tx; best.scrollTop = ty; }
          result = { mode: 'container', x: Math.round(best.scrollLeft || 0), y: Math.round(best.scrollTop || 0) };
        } else {
          result = { mode: 'window', x: curX, y: curY };
        }
      }
    }

    if (anchor) {
      const targetEl = findAnchorElement();
      if (targetEl) {
        const rect = targetEl.getBoundingClientRect();
        const outOfViewport = rect.bottom <= 0 || rect.top >= window.innerHeight;
        const desiredY = typeof anchor.desiredViewportY === 'number' ? anchor.desiredViewportY : null;
        const driftedFar = desiredY !== null && Math.abs(rect.top - desiredY) > Math.max(100, window.innerHeight * 0.22);
        const scrollMissed = (tx === 0 && ty === 0) || (ty > 0 && result.y === 0);
        if (outOfViewport || driftedFar || scrollMissed) {
          const aligned = scrollElementToDesiredViewport(targetEl);
          return { mode: aligned.mode, x: aligned.x, y: aligned.y };
        }
      }
    }
    return result;
  })()`;
}

export function comparisonWindowTitle(revisionId: string, evidenceRevisionId: string): string {
  return `修订对比 · 目标 ${revisionId} · 原证据 ${evidenceRevisionId} · 页面初始状态`;
}

export class ReviewComparison {
  readonly window: BrowserWindowType;
  private closed = false;
  private readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;

  private captureRect: { x: number; y: number; width: number; height: number } | null = null;
  private constructor(input: ReviewComparisonInput, window: BrowserWindowType) {
    this.window = window;
    this.closedPromise = new Promise(resolve => { this.resolveClosed = resolve; });
    window.on('closed', () => {
      if (this.closed) return;
      this.closed = true;
      this.resolveClosed();
      input.onClosed();
    });
  }

  static async open(input: ReviewComparisonInput): Promise<ReviewComparison> {
    const { BrowserWindow, nativeTheme } = await import('electron');
    if (!input.isCurrent()) throw new Error('对比请求已过期');
    const window = new BrowserWindow({
      width: Math.min(input.width, 1500),
      height: Math.min(input.height, 1000),
      useContentSize: true,
      title: input.title,
      show: false,
      paintWhenInitiallyHidden: true,
      backgroundColor: resolveStartupBackgroundColor('system', nativeTheme.shouldUseDarkColors),
      autoHideMenuBar: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        partition: `stonemark-review-comparison-${input.comparisonId}`,
      },
    });
    const result = new ReviewComparison(input, window);
    input.onCreated?.(result);
    try {
      const origin = new URL(input.preview.origin).origin;
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('page-title-updated', event => {
        event.preventDefault();
        if (!window.isDestroyed()) window.setTitle(input.title);
      });
      window.webContents.on('will-navigate', (event, url) => {
        if (url === 'about:blank') return;
        try { if (new URL(url).origin !== origin) event.preventDefault(); } catch { event.preventDefault(); }
      });
      window.webContents.on('will-redirect', (event, url) => {
        if (url === 'about:blank') return;
        try { if (new URL(url).origin !== origin) event.preventDefault(); } catch { event.preventDefault(); }
      });
      window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      window.webContents.session.setPermissionCheckHandler(() => false);
      window.webContents.session.on('will-download', event => event.preventDefault());
      window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !isPreviewRequestAllowed(details.url, origin, input.preview.allowedOrigins, details.resourceType) });
      });
      await result.wait(withTimeout(window.loadURL('about:blank'), 5000, '对比窗口初始化超时'));
      if (!input.isCurrent() || window.isDestroyed()) throw new Error('对比窗口创建期间工作区已变化');
      const applyViewport = () => {
        const [cw, ch] = window.getContentSize();
        const scale = input.show === false && cw > 0 && ch > 0
          ? Math.max(0.1, Math.min(cw / input.width, ch / input.height, 1))
          : 1;
        window.webContents.enableDeviceEmulation({
          screenPosition: 'desktop',
          screenSize: { width: input.width, height: input.height },
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: 0,
          viewSize: { width: input.width, height: input.height },
          scale,
        });
        result.captureRect = input.show === false && cw > 0 && ch > 0
          ? { x: 0, y: 0, width: Math.max(1, Math.min(cw, Math.round(input.width * scale))), height: Math.max(1, Math.min(ch, Math.round(input.height * scale))) }
          : null;
      };
      applyViewport();
      window.webContents.on('did-finish-load', () => {
        if (input.isCurrent() && !window.isDestroyed()) {
          try { applyViewport(); } catch { /* 等待目标页面创建渲染窗口后重试 */ }
        }
      });
      await result.wait(withTimeout(window.loadURL(input.preview.url), 10000, '目标修订页面加载超时'));
      if (!input.isCurrent() || window.isDestroyed()) throw new Error('对比页面加载期间工作区已变化');
      applyViewport();
      await waitForViewport(window, input);
      await withTimeout(
        window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'),
        500,
        '等待对比页面首次布局稳定超时',
      ).catch(() => undefined);
      const scrollGoal = input.scroll ?? { x: 0, y: 0 };
      const hasScrollGoal = scrollGoal.x > 0 || scrollGoal.y > 0;
      if (hasScrollGoal || input.anchor) {
        const script = restoreComparisonScrollScript(scrollGoal, input.anchor ?? null);
        const firstTry = await withTimeout(
          window.webContents.executeJavaScript(script) as Promise<{ mode?: string; x?: number; y?: number }>,
          1000,
          '恢复对比页面滚动位置超时',
        ).catch(() => undefined);
        const needsRetry = (scrollGoal.y > 0 && (firstTry?.y ?? 0) === 0)
          || (scrollGoal.x > 0 && (firstTry?.x ?? 0) === 0)
          || (Boolean(input.anchor) && !hasScrollGoal && firstTry?.mode === 'none');
        if (needsRetry && input.isCurrent() && !window.isDestroyed()) {
          await new Promise(resolve => setTimeout(resolve, 260));
          if (input.isCurrent() && !window.isDestroyed()) {
            await withTimeout(
              window.webContents.executeJavaScript(script),
              1000,
              '二次恢复对比页面滚动位置超时',
            ).catch(() => undefined);
          }
        }
      }
      if (!input.isCurrent()) throw new Error('对比页面加载期间工作区已变化');
      if (!input.isCurrent() || window.isDestroyed()) throw new Error('对比窗口已关闭或请求已过期');
      if (input.show !== false) window.show();
      return result;
    } catch (error) {
      result.close();
      throw error;
    }
  }

  close(): void {
    if (!this.closed && !this.window.isDestroyed()) this.window.close();
  }

  async capture(): Promise<string> {
    if (this.closed || this.window.isDestroyed()) throw new Error('对比窗口已关闭');
    if (process.platform === 'darwin' || !this.window.isVisible()) {
      await withTimeout(
        this.window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'),
        500,
        '等待对比画面合成超时',
      ).catch(() => undefined);
      if (this.closed || this.window.isDestroyed()) throw new Error('对比窗口已关闭');
    }
    const image = this.captureRect
      ? await this.window.webContents.capturePage(this.captureRect)
      : await this.window.webContents.capturePage();
    const { png } = encodeCapturePng(image, { overflowMessage: '比较截图超过 8 MiB' });
    return `data:image/png;base64,${png.toString('base64')}`;
  }

  private async wait<T>(operation: Promise<T>): Promise<T> {
    return await raceComparisonOperation(operation, this.closedPromise);
  }
}

export async function raceComparisonOperation<T>(operation: Promise<T>, closed: Promise<void>): Promise<T> {
  return await Promise.race([operation, closed.then(() => { throw new Error('对比窗口已关闭'); })]);
}

export async function closeComparisonResources(
  desktop: Pick<ReviewComparison, 'close'> | null,
  closePreview: () => Promise<unknown>,
): Promise<void> {
  desktop?.close();
  await closePreview().catch(() => undefined);
}

export async function openCurrentComparisonResource<T>(
  open: () => Promise<T>,
  isCurrent: () => boolean,
  close: (resource: T) => Promise<unknown>,
): Promise<T> {
  const resource = await open();
  if (!isCurrent()) {
    await close(resource).catch(() => undefined);
    throw new Error('对比请求已过期');
  }
  return resource;
}

export class ComparisonOperationTracker {
  private readonly pending = new Set<Promise<void>>();

  begin(): () => void {
    let finish!: () => void;
    const operation = new Promise<void>(resolve => { finish = resolve; });
    this.pending.add(operation);
    return () => {
      if (!this.pending.delete(operation)) return;
      finish();
    };
  }

  async waitForIdle(timeoutMs: number): Promise<boolean> {
    const active = [...this.pending];
    if (active.length === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const completed = await Promise.race([
      Promise.all(active).then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
    if (timer) clearTimeout(timer);
    return completed;
  }
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), milliseconds);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

async function waitForViewport(window: BrowserWindowType, input: ReviewComparisonInput): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!input.isCurrent() || window.isDestroyed()) throw new Error('对比页面加载期间工作区已变化');
    const size = await withTimeout(
      window.webContents.executeJavaScript('({width:innerWidth,height:innerHeight})') as Promise<{ width: number; height: number }>,
      1000,
      '读取对比视口超时',
    );
    if (size.width === input.width && size.height === input.height) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('对比预览未能应用原证据视口尺寸');
}
