import type { BrowserWindow as BrowserWindowType } from 'electron';
import type { RevisionPreview } from '../contracts/revisions.js';
import { pathSchema, type Project } from '../contracts/index.js';
import type { ReviewVerificationContext } from '../contracts/review-verification.js';
import { isPreviewRequestAllowed } from './preview-server.js';
import { encodeCapturePng } from './capture-png.js';
import { resolveStartupBackgroundColor } from './startup-window.js';

export type ReviewComparisonInput = {
  preview: RevisionPreview;
  workspaceId: string;
  comparisonId: string;
  width: number;
  height: number;
  scroll?: { x: number; y: number };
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

export function restoreComparisonScrollScript(scroll: { x: number; y: number }): string {
  const x = Math.max(0, Math.round(Number(scroll.x) || 0));
  const y = Math.max(0, Math.round(Number(scroll.y) || 0));
  return `(() => {
    const tx = ${x}, ty = ${y};
    if (tx === 0 && ty === 0) return { mode: 'none', x: 0, y: 0 };
    try { window.scrollTo({ left: tx, top: ty, behavior: 'instant' }); } catch { window.scrollTo(tx, ty); }
    const winOkX = tx === 0 || Math.abs((window.scrollX || 0) - tx) <= 2 || (document.documentElement.scrollWidth > window.innerWidth + 2 && (window.scrollX || 0) > 0);
    const winOkY = ty === 0 || Math.abs((window.scrollY || 0) - ty) <= 2 || (document.documentElement.scrollHeight > window.innerHeight + 2 && (window.scrollY || 0) > 0);
    if (winOkX && winOkY) return { mode: 'window', x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0) };
    let best = null;
    let bestScore = -1;
    for (const el of document.querySelectorAll('main, [role="main"], section, div')) {
      const st = getComputedStyle(el);
      const canY = ty > 0 && (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') && el.scrollHeight > el.clientHeight + 2;
      const canX = tx > 0 && (st.overflowX === 'auto' || st.overflowX === 'scroll' || st.overflowX === 'overlay') && el.scrollWidth > el.clientWidth + 2;
      if (!canY && !canX) continue;
      const area = el.clientWidth * el.clientHeight;
      const boost = el.tagName === 'MAIN' || el.getAttribute('role') === 'main' ? 1.5 : 1;
      const score = area * boost;
      if (score > bestScore) { bestScore = score; best = el; }
    }
    if (best) {
      try { best.scrollTo({ left: tx, top: ty, behavior: 'instant' }); } catch { best.scrollLeft = tx; best.scrollTop = ty; }
      return { mode: 'container', x: Math.round(best.scrollLeft || 0), y: Math.round(best.scrollTop || 0) };
    }
    return { mode: 'window', x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0) };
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
      if (input.scroll && (input.scroll.x > 0 || input.scroll.y > 0)) {
        await withTimeout(
          window.webContents.executeJavaScript(restoreComparisonScrollScript(input.scroll)),
          1000,
          '恢复对比页面滚动位置超时',
        ).catch(() => undefined);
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
