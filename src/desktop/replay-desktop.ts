import { BrowserWindow, nativeTheme } from 'electron';
import { randomUUID } from 'node:crypto';
import { projectPagePath, type Project } from '../contracts/index.js';
import type { RecordedFlowPayload, RecordedStep } from '../contracts/recorded-flows.js';
import type { RevisionPreview } from '../contracts/revisions.js';
import { encodeCapturePng } from './capture-png.js';
import { isPreviewRequestAllowed } from './preview-server.js';
import { ReplayStepError, resolveReplayValue, type ReplayDriverResult, type ReplayVariables } from './replay-runtime.js';
import { safeNavigationValue } from './recording-runtime.js';
import { resolveStartupBackgroundColor } from './startup-window.js';

type DomCommand = {
  kind: RecordedStep['kind'];
  locator?: { kind?: string; stonemarkId?: string; scope?: string; role?: string; name?: string; text?: string; tag?: string };
  value?: string;
  expected?: { visible?: boolean; text?: string; value?: string };
  x?: number;
  y?: number;
};

type DomReply = { ok: boolean; retryable?: boolean; message: string; actual?: { visible?: boolean; text?: string; value?: string } };

type HighlightPayload = {
  label: string;
  locator?: DomCommand['locator'];
  durationMs: number;
};

const REPLAY_ACTION_LABELS: Record<RecordedStep['kind'], string> = {
  navigate: '跳转',
  click: '点击',
  fill: '输入',
  select: '选择',
  scroll: '滚动',
  wait: '等待',
  check: '检查',
};

export function formatReplayHudLabel(step: Pick<RecordedStep, 'kind' | 'locator' | 'target'>, stepIndex?: number, totalSteps?: number): string {
  const action = REPLAY_ACTION_LABELS[step.kind] ?? '操作';
  const progress = Number.isInteger(stepIndex) && Number.isInteger(totalSteps) && (totalSteps ?? 0) > 0
    ? `${(stepIndex ?? 0) + 1}/${totalSteps} · `
    : '';
  const rawName = step.locator?.name || step.locator?.text || step.target || '';
  const name = rawName.replace(/\s+/g, ' ').trim().slice(0, 20);
  return name ? `${progress}${action} · ${name}` : `${progress}${action}`;
}

function replayHighlightDriver(payload: HighlightPayload): void {
  const doc = document;
  if (!doc?.body) return;
  const normalized = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
  const roleOf = (element: Element) => {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'a') return 'link';
    if (tag === 'select') return (element as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (element as HTMLInputElement).type;
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      return 'textbox';
    }
    return '';
  };
  const nameOf = (element: Element) => {
    const labelled = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
      ? Array.from(element.labels || []).map((label) => normalized(label.innerText || label.textContent)).filter(Boolean).join(' ')
      : '';
    return normalized(element.getAttribute('aria-label') || element.getAttribute('title') || labelled || (element as HTMLElement).innerText || element.textContent);
  };

  // 顶部轻盈步骤进度标签
  const hudId = '__stonemark_replay_hud';
  let hud = doc.getElementById(hudId);
  if (!hud) {
    hud = doc.createElement('div');
    hud.id = hudId;
    hud.setAttribute('aria-hidden', 'true');
    hud.style.cssText = [
      'position:fixed',
      'top:12px',
      'left:50%',
      'transform:translateX(-50%)',
      'display:inline-flex',
      'align-items:center',
      'gap:8px',
      'padding:6px 14px',
      'border-radius:999px',
      'background:rgba(31,56,44,0.92)',
      'color:#f6f1e7',
      'font:500 12px/1.2 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
      'border:1px solid rgba(200,90,50,0.45)',
      'box-shadow:0 8px 24px rgba(15,23,18,0.22)',
      'pointer-events:none',
      'z-index:2147483647',
      'max-width:80vw',
      'white-space:nowrap',
      'overflow:hidden',
      'text-overflow:ellipsis',
    ].join(';');
    doc.body.appendChild(hud);
  }
  hud.textContent = '';
  const dot = doc.createElement('span');
  dot.style.cssText = 'width:7px;height:7px;border-radius:50%;background:#d96b43;flex:none;box-shadow:0 0 0 3px rgba(217,107,67,0.28);';
  const labelSpan = doc.createElement('span');
  labelSpan.textContent = payload.label;
  hud.appendChild(dot);
  hud.appendChild(labelSpan);

  // 目标元素陶土光环
  const haloId = '__stonemark_replay_halo';
  const oldHalo = doc.getElementById(haloId);
  if (oldHalo) oldHalo.remove();
  const locator = payload.locator;
  if (!locator || locator.kind === 'page') return;
  let matches: Element[] = [];
  if (locator.kind === 'text' && locator.text) {
    matches = Array.from(doc.querySelectorAll('body *')).filter((element) => normalized((element as HTMLElement).innerText || element.textContent) === normalized(locator.text));
  } else if (locator.stonemarkId) {
    matches = Array.from(doc.querySelectorAll('[data-stonemark-id]')).filter((element) => element.getAttribute('data-stonemark-id') === locator.stonemarkId);
    if (locator.scope) matches = matches.filter((element) => element.parentElement?.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id') === locator.scope);
  } else {
    matches = Array.from(doc.querySelectorAll(locator.tag && /^[a-z][a-z0-9-]{0,31}$/i.test(locator.tag) ? locator.tag : '*'));
    if (locator.scope) matches = matches.filter((element) => element.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id') === locator.scope || element.parentElement?.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id') === locator.scope);
    if (locator.role) matches = matches.filter((element) => roleOf(element) === locator.role);
    if (locator.name) matches = matches.filter((element) => nameOf(element) === locator.name);
    if (locator.tag) matches = matches.filter((element) => element.tagName.toLowerCase() === locator.tag!.toLowerCase());
  }
  const target = matches.length === 1 ? matches[0] : null;
  if (!target) return;
  try { target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior }); } catch { /* ignore */ }
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const halo = doc.createElement('div');
  halo.id = haloId;
  halo.setAttribute('aria-hidden', 'true');
  const pad = 4;
  halo.style.cssText = [
    'position:fixed',
    `left:${Math.max(0, Math.round(rect.left - pad))}px`,
    `top:${Math.max(0, Math.round(rect.top - pad))}px`,
    `width:${Math.round(rect.width + pad * 2)}px`,
    `height:${Math.round(rect.height + pad * 2)}px`,
    'border:2px solid #c85a32',
    'border-radius:8px',
    'background:rgba(200,90,50,0.10)',
    'box-shadow:0 0 0 4px rgba(200,90,50,0.22),0 6px 18px rgba(200,90,50,0.18)',
    'pointer-events:none',
    'z-index:2147483646',
    'transition:opacity 180ms ease',
  ].join(';');
  doc.body.appendChild(halo);
  const keepMs = Math.max(360, Math.min(2000, payload.durationMs));
  setTimeout(() => {
    halo.style.opacity = '0';
    setTimeout(() => halo.remove(), 200);
  }, keepMs);
}

function replayDomDriver(command: DomCommand): DomReply {
  const normalized = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
  const roleOf = (element: Element) => {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'a') return 'link';
    if (tag === 'select') return (element as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (element as HTMLInputElement).type;
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      return 'textbox';
    }
    return '';
  };
  const nameOf = (element: Element) => {
    const labelled = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
      ? Array.from(element.labels || []).map((label) => normalized(label.innerText || label.textContent)).filter(Boolean).join(' ')
      : '';
    return normalized(element.getAttribute('aria-label') || element.getAttribute('title') || labelled || (element as HTMLElement).innerText || element.textContent);
  };
  const visible = (element: Element) => {
    let node: Element | null = element;
    while (node) {
      if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') return false;
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      node = node.parentElement;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const locator = command.locator;
  if (command.kind === 'scroll') {
    window.scrollTo({ left: Math.max(0, command.x ?? 0), top: Math.max(0, command.y ?? 0), behavior: 'auto' });
    return { ok: true, message: '已滚动到记录位置' };
  }
  if (command.kind === 'wait') return { ok: true, message: '等待步骤已完成' };
  let matches: Element[] = [];
  if (locator?.kind === 'page') {
    if (document.body) matches = [document.body];
  } else if (locator && locator.kind !== 'element' && locator.kind !== 'text') {
    return { ok: false, message: '当前定位类型不能作为 DOM 目标' };
  } else if (locator?.kind === 'text' && locator.text) {
    matches = Array.from(document.querySelectorAll('body *')).filter((element) => normalized((element as HTMLElement).innerText || element.textContent) === normalized(locator.text));
  } else if (locator?.stonemarkId) {
    matches = Array.from(document.querySelectorAll('[data-stonemark-id]')).filter((element) => element.getAttribute('data-stonemark-id') === locator.stonemarkId);
    if (locator.scope) matches = matches.filter((element) => element.parentElement?.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id') === locator.scope);
  } else if (locator) {
    matches = Array.from(document.querySelectorAll(locator.tag && /^[a-z][a-z0-9-]{0,31}$/i.test(locator.tag) ? locator.tag : '*'));
    if (locator.scope) matches = matches.filter((element) => element.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id') === locator.scope || element.parentElement?.closest('[data-stonemark-id]')?.getAttribute('data-stonemark-id') === locator.scope);
    if (locator.role) matches = matches.filter((element) => roleOf(element) === locator.role);
    if (locator.name) matches = matches.filter((element) => nameOf(element) === locator.name);
    if (locator.tag) matches = matches.filter((element) => element.tagName.toLowerCase() === locator.tag!.toLowerCase());
  }
  if (matches.length > 1) return { ok: false, message: `目标不唯一（匹配 ${matches.length} 个），请在流程编辑器中重新定位` };
  const matchedElement = matches[0] ?? null;
  const element = command.kind === 'check' && !locator ? document.body : matchedElement;
  const isVisible = element ? visible(element) : false;
  if (command.kind === 'check') {
    const canPassMissing = !element && command.expected?.visible === false && command.expected.text === undefined && command.expected.value === undefined;
    if (!element && canPassMissing) return { ok: true, message: '目标不存在，符合不可见检查', actual: { visible: false } };
    if (!element) return { ok: false, retryable: true, message: '检查目标尚未出现', actual: { visible: false } };
    const actualText = normalized((element as HTMLElement).innerText || element.textContent);
    if (command.expected?.visible !== undefined && command.expected.visible !== isVisible) return { ok: false, retryable: true, message: `可见状态暂不符合预期，实际为${isVisible ? '可见' : '不可见'}`, actual: { visible: isVisible, ...(actualText ? { text: actualText } : {}) } };
    if (command.expected?.text && !actualText.includes(command.expected.text)) return { ok: false, retryable: true, message: '页面文本尚未达到检查预期', actual: { visible: isVisible, text: actualText } };
    if (command.expected?.value !== undefined) {
      if (!('value' in element) && !(element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio'))) return { ok: false, message: '检查目标不支持值比较', actual: { visible: isVisible } };
      const input = element as HTMLInputElement;
      if (input.type === 'password' || input.type === 'file' || input.type === 'hidden') return { ok: false, message: '敏感字段值不可读取或检查', actual: { visible: isVisible } };
      const value = element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio') ? String(element.checked) : String((element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value);
      if (value !== command.expected.value) return { ok: false, retryable: true, message: '字段值尚未达到检查预期', actual: { visible: isVisible, value } };
      return { ok: true, message: '检查点符合预期', actual: { visible: isVisible, value, ...(actualText ? { text: actualText } : {}) } };
    }
    return { ok: true, message: '检查点符合预期', actual: { visible: isVisible, ...(actualText ? { text: actualText } : {}) } };
  }
  if (!element) return { ok: false, retryable: true, message: '目标不存在，请检查页面或定位信息' };
  if (!isVisible) return { ok: false, retryable: true, message: '目标尚不可见，等待目标出现' };
  const formControl = element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;
  const disabled = 'disabled' in formControl && Boolean(formControl.disabled);
  const readOnly = 'readOnly' in formControl && Boolean(formControl.readOnly);
  if (disabled || element.closest('[inert]') || element.getAttribute('aria-disabled') === 'true') return { ok: false, message: '目标已禁用或处于 inert 区域，不能执行此步骤', actual: { visible: true } };
  if (command.kind === 'fill' && readOnly) return { ok: false, message: '目标为只读字段，不能执行填写步骤', actual: { visible: true } };
  if (command.kind === 'click') {
    (element as HTMLElement).focus();
    (element as HTMLElement).click();
    return { ok: true, message: '已点击目标', actual: { visible: true } };
  }
  if (command.kind === 'fill') {
    const input = element as HTMLInputElement | HTMLTextAreaElement;
    if (element instanceof HTMLInputElement && (input.type === 'password' || input.type === 'file' || input.type === 'hidden')) return { ok: false, message: '敏感字段不能回放填写', actual: { visible: true } };
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      if (element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')) {
        if (command.value !== 'true' && command.value !== 'false') return { ok: false, message: '复选框步骤需要明确的布尔示例值', actual: { visible: true } };
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
        if (!setter) return { ok: false, message: '复选框不支持安全设置', actual: { visible: true } };
        element.focus();
        setter.call(element, command.value === 'true');
        element.dispatchEvent(new InputEvent('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, message: '已设置复选框状态', actual: { visible: true, value: String(element.checked) } };
      }
      const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (!setter) return { ok: false, message: '字段不支持安全填写', actual: { visible: true } };
      element.focus();
      setter.call(element, command.value ?? '');
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: null }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, message: '已填写示例值', actual: { visible: true } };
    }
    if (element instanceof HTMLElement && element.isContentEditable) {
      element.focus();
      element.textContent = command.value ?? '';
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: null }));
      return { ok: true, message: '已填写示例值', actual: { visible: true } };
    }
    return { ok: false, message: '目标不是可填写字段', actual: { visible: true } };
  }
  if (command.kind === 'select') {
    if (!(element instanceof HTMLSelectElement)) return { ok: false, message: '目标不是下拉选择框', actual: { visible: true } };
    const wanted = normalized(command.value);
    if (!wanted || wanted === '示例选项') return { ok: false, message: '请在流程编辑器中设置明确的示例选项', actual: { visible: true } };
    const options = Array.from(element.options).filter((option) => option.value === wanted || normalized(option.label || option.textContent) === wanted);
    if (options.length !== 1) return { ok: false, retryable: options.length === 0, message: options.length ? '示例选项匹配多个，请重新编辑流程' : '示例选项不存在，请检查流程步骤', actual: { visible: true } };
    element.focus();
    element.value = options[0]!.value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, message: '已选择示例选项', actual: { visible: true } };
  }
  return { ok: false, message: '该步骤类型暂不支持回放' };
}

export type ReplayDesktopInput = {
  preview: RevisionPreview;
  project: Project;
  flow: Readonly<RecordedFlowPayload>;
  variables: ReplayVariables;
  stepDelayMs?: number;
  onClosed: () => void;
  diagnostic?: (stage: string) => void;
};

export type ReplayStepMeta = {
  stepIndex?: number;
  totalSteps?: number;
};

export class ReplayDesktop {
  readonly window: BrowserWindow;
  private readonly preview: RevisionPreview;
  private readonly project: Project;
  private readonly flow: Readonly<RecordedFlowPayload>;
  private readonly variables: ReplayVariables;
  private readonly stepDelayMs: number;
  private closing = false;
  private readonly onClosed: () => void;

  private constructor(input: ReplayDesktopInput, window: BrowserWindow) {
    this.window = window;
    this.preview = input.preview;
    this.project = input.project;
    this.flow = input.flow;
    this.variables = input.variables;
    this.stepDelayMs = Math.max(0, Math.min(5000, Number(input.stepDelayMs) || 0));
    this.onClosed = input.onClosed;
    window.on('closed', () => { if (!this.closing) this.onClosed(); });
  }

  static async open(input: ReplayDesktopInput): Promise<ReplayDesktop> {
    input.diagnostic?.('创建独立 BrowserWindow 前');
    const window = new BrowserWindow({
      width: input.flow.viewport.width,
      height: input.flow.viewport.height,
      useContentSize: true,
      title: `石标 · StoneMark · 流程回放 · ${input.flow.name}`,
      show: false,
      backgroundColor: resolveStartupBackgroundColor('system', nativeTheme.shouldUseDarkColors),
      webPreferences: {
        partition: `stonemark-replay-${randomUUID()}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });
    const surface = new ReplayDesktop(input, window);
    const contents = window.webContents;
    const origin = new URL(input.preview.origin).origin;
    const allowed = (url: string) => { try { return new URL(url).origin === origin; } catch { return false; } };
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => { if (url !== 'about:blank' && !allowed(url)) event.preventDefault(); });
    contents.on('will-redirect', (event, url) => { if (!allowed(url)) event.preventDefault(); });
    contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.on('will-download', (event) => event.preventDefault());
    contents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isPreviewRequestAllowed(details.url, origin, input.preview.allowedOrigins, details.resourceType) }));
    try {
      input.diagnostic?.('回放窗口已创建');
      input.diagnostic?.('等待空白 renderer 初始化');
      await withTimeout(contents.loadURL('about:blank'), 12_000, '等待回放 renderer 初始化超时');
      if (contents.isDestroyed()) throw new Error('回放页面已关闭');
      input.diagnostic?.('空白 renderer 已就绪');
      input.diagnostic?.('开始设置独立回放视口');
      contents.enableDeviceEmulation({
        screenPosition: 'desktop',
        screenSize: { width: input.flow.viewport.width, height: input.flow.viewport.height },
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: 0,
        viewSize: { width: input.flow.viewport.width, height: input.flow.viewport.height },
        scale: 1,
      });
      input.diagnostic?.('独立回放视口设置完成');
      input.diagnostic?.('开始加载固定修订页面');
      await withTimeout(contents.loadURL(input.preview.url), 12_000, '等待回放页面加载超时');
      if (contents.isDestroyed()) throw new Error('回放页面已关闭');
      input.diagnostic?.('目标页面加载后重新应用固定视口');
      await surface.applyViewport();
      input.diagnostic?.('目标页面 CSS 视口尺寸已确认');
      input.diagnostic?.('固定修订页面加载完成');
      window.show();
      input.diagnostic?.('回放窗口已显示');
      return surface;
    } catch (error) {
      surface.close();
      throw error;
    }
  }

  get currentPageId(): string | null {
    if (this.window.isDestroyed()) return null;
    let relative: string;
    try {
      const url = new URL(this.window.webContents.getURL());
      if (url.origin !== new URL(this.preview.origin).origin) return null;
      relative = decodeURIComponent(url.pathname.replace(/^\//, ''));
    } catch { return null; }
    for (const module of this.project.modules) {
      const found = module.pages.find((page) => projectPagePath(module.directory, page.path) === relative);
      if (found) return found.id;
    }
    return null;
  }

  async runStep(step: RecordedStep, signal: AbortSignal, meta?: ReplayStepMeta): Promise<ReplayDriverResult> {
    if (signal.aborted || this.window.isDestroyed()) throw new Error('回放窗口已关闭');
    const stepIndex = meta?.stepIndex ?? this.flow.steps.findIndex((candidate) => candidate.stepId === step.stepId);
    const totalSteps = meta?.totalSteps ?? this.flow.steps.length;
    const hudLabel = formatReplayHudLabel(step, stepIndex >= 0 ? stepIndex : undefined, totalSteps);
    if (step.kind === 'navigate') {
      const navResult = await this.navigate(step, signal);
      await this.injectStepOverlay({ label: hudLabel, durationMs: Math.max(400, this.stepDelayMs) });
      if (this.stepDelayMs > 0) await delay(this.stepDelayMs, signal);
      return navResult;
    }
    const pageId = this.currentPageId;
    if (pageId !== step.pageId) throw new ReplayStepError(`步骤要求页面 ${step.pageId}，当前页面为 ${pageId ?? '未登记页面'}`, { ...(pageId ? { pageId } : {}) });
    if (step.kind === 'wait') {
      await this.injectStepOverlay({ label: hudLabel, durationMs: Math.max(400, Number(step.value) || 400) });
      const duration = Number(step.value);
      await delay(duration, signal);
      return { message: `已等待 ${duration} 毫秒`, actual: { pageId } };
    }
    const locator = step.target ? { ...(step.locator ?? {}), kind: 'element', stonemarkId: step.target } : step.locator;
    const value = step.value ? resolveReplayValue(step.value, this.variables) : undefined;
    const scrollValue = step.kind === 'scroll' ? (step.value ?? '').split(',').map(Number) : [];
    if (step.kind === 'scroll' && (scrollValue.length !== 2 || scrollValue.some((part) => !Number.isFinite(part) || part < 0))) throw new ReplayStepError('滚动坐标格式无效', { pageId });
    const command: DomCommand = {
      kind: step.kind,
      ...(locator ? { locator } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(step.expected ? { expected: {
        ...(step.expected.visible === undefined ? {} : { visible: step.expected.visible }),
        ...(step.expected.text === undefined ? {} : { text: resolveReplayValue(step.expected.text, this.variables) }),
        ...(step.expected.value === undefined ? {} : { value: resolveReplayValue(step.expected.value, this.variables) }),
      } } : {}),
      ...(step.kind === 'scroll' ? { x: scrollValue[0], y: scrollValue[1] } : {}),
    };
    const contents = this.window.webContents;
    await this.injectStepOverlay({
      label: hudLabel,
      ...(locator ? { locator } : {}),
      durationMs: Math.max(480, this.stepDelayMs),
    });
    if (this.stepDelayMs > 0) await delay(this.stepDelayMs, signal);
    const deadline = Date.now() + 10_000;
    let reply: DomReply | undefined;
    while (!reply) {
      if (signal.aborted) throw new ReplayStepError('用户停止回放', { pageId });
      const navigation = step.kind === 'click' ? new NavigationMonitor(contents, signal) : null;
      try {
        const code = `(${replayDomDriver.toString()})(${JSON.stringify(command)})`;
        const result = await contents.executeJavaScriptInIsolatedWorld(999, [{ code }], true) as DomReply;
        if (navigation && await navigation.waitForStart(80)) {
          await navigation.waitForFinish();
          await this.applyViewport(signal);
          await this.injectStepOverlay({ label: hudLabel, durationMs: Math.max(400, this.stepDelayMs) });
          return { message: '点击后页面已导航', actual: { ...(this.currentPageId ? { pageId: this.currentPageId } : {}) } };
        }
        if (result.ok) reply = result;
        else if (!result.retryable || Date.now() >= deadline) throw new ReplayStepError(result.message, { pageId, ...(result.actual ?? {}) }, result.retryable);
      } catch (error) {
        if (navigation && await navigation.waitForStart(30)) {
          await navigation.waitForFinish();
          await this.applyViewport(signal);
          await this.injectStepOverlay({ label: hudLabel, durationMs: Math.max(400, this.stepDelayMs) });
          return { message: '点击后页面已导航', actual: { ...(this.currentPageId ? { pageId: this.currentPageId } : {}) } };
        }
        if (!(error instanceof ReplayStepError) || !error.retryable || Date.now() >= deadline) throw error;
      }
      if (!reply) await delay(Math.min(100, Math.max(1, deadline - Date.now())), signal);
    }
    return { message: reply.message, actual: { pageId, ...(reply.actual ?? {}) } };
  }

  private async injectStepOverlay(payload: HighlightPayload): Promise<void> {
    if (this.window.isDestroyed() || this.window.webContents.isDestroyed()) return;
    try {
      const code = `(${replayHighlightDriver.toString()})(${JSON.stringify(payload)})`;
      await this.window.webContents.executeJavaScriptInIsolatedWorld(999, [{ code }], true);
    } catch { /* 页面切换或销毁期间静默跳过高亮注入 */ }
  }

  async capturePng(): Promise<Buffer> {
    if (this.window.isDestroyed()) throw new Error('回放窗口已关闭，无法截图');
    const image = await this.window.webContents.capturePage();
    return encodeCapturePng(image, { overflowMessage: '回放截图超过 8 MiB，无法保存证据' }).png;
  }

  close(): void {
    if (this.closing) return;
    this.closing = true;
    if (!this.window.isDestroyed()) this.window.destroy();
  }

  private async navigate(step: RecordedStep, signal: AbortSignal): Promise<ReplayDriverResult> {
    const page = this.project.modules.flatMap((module) => module.pages.map((candidate) => ({ ...candidate, fullPath: projectPagePath(module.directory, candidate.path) }))).find((candidate) => candidate.id === step.pageId);
    if (!page) throw new ReplayStepError(`修订中找不到登记页面 ${step.pageId}`);
    const segments = page.fullPath.split('/').map((segment) => encodeURIComponent(segment)).join('/');
    const target = new URL(`/${segments}`, this.preview.origin);
    if (step.value) {
      const suffix = new URL(step.value, `${this.preview.origin}/`);
      target.search = suffix.search;
      target.hash = suffix.hash;
    }
    if (this.flow.scenarioId) target.searchParams.set('stonemarkScenario', this.flow.scenarioId);
    if (!safeNavigationValue(target.href, this.preview.origin)) throw new ReplayStepError('导航参数包含凭据或不安全字段');
    if (this.currentPageId === step.pageId && this.isCurrentUrlEquivalent(target)) return { message: '点击操作已到达目标页面和状态，跳过重复导航', actual: { pageId: step.pageId } };
    await withAbort(withTimeout(this.window.webContents.loadURL(target.href), 10_000, '导航加载超时', signal), signal, () => this.window.webContents.stop());
    await this.applyViewport(signal);
    const currentPageId = this.currentPageId;
    if (currentPageId !== step.pageId) throw new ReplayStepError(`导航后页面不匹配，预期 ${step.pageId}，实际 ${currentPageId ?? '未登记页面'}`, { ...(currentPageId ? { pageId: currentPageId } : {}) });
    return { message: '已导航到指定登记页面', actual: { pageId: currentPageId } };
  }

  private async applyViewport(signal?: AbortSignal): Promise<void> {
    if (this.window.isDestroyed() || this.window.webContents.isDestroyed()) throw new Error('回放页面已关闭');
    const contents = this.window.webContents;
    const { width, height } = this.flow.viewport;
    contents.enableDeviceEmulation({
      screenPosition: 'desktop',
      screenSize: { width, height },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize: { width, height },
      scale: 1,
    });
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new ReplayStepError('用户停止回放');
      const size = await contents.executeJavaScriptInIsolatedWorld(999, [{ code: '({width:window.innerWidth,height:window.innerHeight})' }], true) as { width: number; height: number };
      if (size.width === width && size.height === height) return;
      await delay(50, signal ?? new AbortController().signal);
    }
    throw new Error(`无法固定回放视口：预期 ${width}×${height} CSS 像素`);
  }

  private isCurrentUrlEquivalent(target: URL): boolean {
    if (this.window.isDestroyed()) return false;
    try {
      const current = new URL(this.window.webContents.getURL());
      const canonicalSearch = (url: URL) => [...url.searchParams.entries()].sort(([aKey, aValue], [bKey, bValue]) => aKey.localeCompare(bKey) || aValue.localeCompare(bValue)).map(([key, value]) => `${key}=${value}`).join('&');
      return current.origin === target.origin && current.pathname === target.pathname && canonicalSearch(current) === canonicalSearch(target) && current.hash === target.hash;
    } catch { return false; }
  }
}

class NavigationMonitor {
  private started = false;
  private sameDocument = false;
  private finished: Promise<void>;
  private remove: () => void;
  private resolveStarted!: () => void;
  private readonly signal: AbortSignal;

  constructor(contents: Electron.WebContents, signal: AbortSignal) {
    this.signal = signal;
    let resolveFinish!: () => void;
    this.finished = new Promise<void>((resolve) => { resolveFinish = resolve; });
    const onStart = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
      if (!isMainFrame) return;
      this.started = true;
      this.sameDocument = isInPlace;
      this.resolveStarted();
    };
    const onInPage = (_event: Electron.Event, _url: string, isMainFrame: boolean) => {
      if (!isMainFrame) return;
      this.started = true;
      this.sameDocument = true;
      this.resolveStarted();
      resolveFinish();
    };
    const onFinish = () => resolveFinish();
    let resolveStart!: () => void;
    const startPromise = new Promise<void>((resolve) => { resolveStart = resolve; });
    this.resolveStarted = resolveStart;
    contents.on('did-start-navigation', onStart);
    contents.on('did-navigate-in-page', onInPage);
    contents.on('did-finish-load', onFinish);
    this.remove = () => {
      contents.removeListener('did-start-navigation', onStart);
      contents.removeListener('did-navigate-in-page', onInPage);
      contents.removeListener('did-finish-load', onFinish);
    };
    this.startPromise = startPromise;
  }

  private startPromise: Promise<void>;

  async waitForStart(timeoutMs: number): Promise<boolean> {
    if (this.started) return true;
    try { await withAbort(withTimeout(this.startPromise, timeoutMs, ''), this.signal); return this.started; } catch { this.remove(); return false; }
  }

  async waitForFinish(): Promise<void> {
    if (this.sameDocument) { this.remove(); return; }
    try { await withAbort(withTimeout(this.finished, 10_000, '点击后的页面导航超时'), this.signal); }
    finally { this.remove(); }
  }
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('回放已停止'));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve(); }, milliseconds);
    const abort = () => { clearTimeout(timer); cleanup(); reject(new Error('回放已停止')); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal, onAbort?: () => void): Promise<T> {
  if (signal.aborted) { onAbort?.(); return Promise.reject(new Error('回放已停止')); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => { onAbort?.(); cleanup(); reject(new Error('回放已停止')); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    promise.then((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
  });
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Error('回放已停止'));
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const abort = () => { clearTimeout(timer); cleanup(); reject(new Error('回放已停止')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error(message)); }, milliseconds);
    signal?.addEventListener('abort', abort, { once: true });
    promise.then((value) => { clearTimeout(timer); cleanup(); resolve(value); }, (error) => { clearTimeout(timer); cleanup(); reject(error); });
  });
}
