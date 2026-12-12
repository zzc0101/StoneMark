import type { WebContents } from 'electron';
import { z } from 'zod';
import { idSchema } from '../contracts/index.js';

const inputSchema = z.object({
  kind: z.enum(['activate', 'fill']),
  stonemarkId: idSchema,
  expectedOrigin: z.string().url().refine((value) => {
    try {
      const url = new URL(value);
      return url.origin === value && value !== 'null' && ['http:', 'https:'].includes(url.protocol);
    } catch {
      return false;
    }
  }, '预览来源格式无效'),
  expectedPath: z.string().min(1).max(2048).regex(/^\/(?!\/)[^?#]*$/, '预览路径格式无效'),
  text: z.string().max(4000).optional(),
}).strict().superRefine((value, context) => {
  if (value.kind === 'fill' && value.text === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['text'], message: '填写操作必须提供文本' });
  }
  if (value.kind === 'activate' && value.text !== undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['text'], message: '激活操作不能携带文本' });
  }
});

export type PreviewTestInput = z.infer<typeof inputSchema>;
export type PreviewTestInputReply = {
  sent: true;
  webContentsId: number;
  origin: string;
  path: string;
  stonemarkId: string;
  kind: 'activate' | 'fill';
};

export type PreviewTestInputContext = {
  webContents: WebContents;
  focusWindow: () => void | Promise<void>;
  isCurrent: () => boolean;
};

type ElementInfo = {
  tag: string;
  role: string | null;
  hasHref: boolean;
  tabIndex: number;
  inputType: string | null;
  disabled: boolean;
  readOnly: boolean;
  visible: boolean;
  inert: boolean;
};

function currentLocation(context: PreviewTestInputContext, input: PreviewTestInput): { origin: string; path: string } {
  if (!context.isCurrent() || context.webContents.isDestroyed()) {
    throw new Error('预览已切换或已关闭，测试输入已取消');
  }
  let url: URL;
  try {
    url = new URL(context.webContents.getURL());
  } catch {
    throw new Error('当前预览地址无效，测试输入已取消');
  }
  if (url.origin !== input.expectedOrigin || url.pathname !== input.expectedPath) {
    throw new Error('当前页面与选定的预览页面不一致，测试输入已取消');
  }
  return { origin: url.origin, path: url.pathname };
}

function findScript(stonemarkId: string): string {
  return `/* STONEMARK_PREVIEW_PROBE */ (() => {
    const wanted = ${JSON.stringify(stonemarkId)};
    const matches = Array.from(document.querySelectorAll('[data-stonemark-id]'))
      .filter((element) => element.getAttribute('data-stonemark-id') === wanted);
    if (matches.length !== 1) return { count: matches.length };
    const element = matches[0];
    const rect = element.getBoundingClientRect();
    const inert = Boolean(element.closest('[inert]'));
    let visible = rect.width > 0 && rect.height > 0;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) {
        visible = false;
        break;
      }
    }
    return {
      count: 1,
      tag: element.tagName.toLowerCase(),
      role: element.getAttribute('role'),
      hasHref: element instanceof HTMLAnchorElement && element.hasAttribute('href'),
      tabIndex: element.tabIndex,
      inputType: element instanceof HTMLInputElement ? element.type.toLowerCase() : null,
      disabled: Boolean(element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true'),
      readOnly: Boolean(element.readOnly),
      visible,
      inert
    };
  })()`;
}

function focusScript(stonemarkId: string): string {
  return `/* STONEMARK_PREVIEW_FOCUS */ (() => {
    const wanted = ${JSON.stringify(stonemarkId)};
    const matches = Array.from(document.querySelectorAll('[data-stonemark-id]'))
      .filter((element) => element.getAttribute('data-stonemark-id') === wanted);
    if (matches.length !== 1) return false;
    const element = matches[0];
    if (element.matches(':disabled') || element.closest('[inert]')) return false;
    element.scrollIntoView({ block: 'center', inline: 'center' });
    element.focus();
    return document.activeElement === element;
  })()`;
}

function isActivatable(info: ElementInfo): boolean {
  if (info.disabled || info.readOnly || !info.visible || info.inert) return false;
  if (info.tag === 'button') return true;
  if (info.tag === 'a') return info.hasHref;
  if (info.tag === 'input' && ['button', 'submit', 'reset'].includes(info.inputType ?? '')) return true;
  return info.role === 'button' && info.tabIndex >= 0;
}

function isFillable(info: ElementInfo): boolean {
  if (info.disabled || info.readOnly || !info.visible || info.inert) return false;
  if (info.tag === 'textarea') return true;
  return info.tag === 'input' && ['text', 'search', 'email', 'tel', 'url', 'number'].includes(info.inputType ?? '');
}

function assertFocused(value: unknown): void {
  if (value !== true) throw new Error('目标元素无法获得焦点，测试输入已取消');
}

export async function sendPreviewTestInput(
  context: PreviewTestInputContext,
  rawInput: unknown,
): Promise<PreviewTestInputReply> {
  const input = inputSchema.parse(rawInput);
  const location = currentLocation(context, input);

  await context.focusWindow();
  currentLocation(context, input);
  context.webContents.focus();
  currentLocation(context, input);

  const info = await context.webContents.executeJavaScript(findScript(input.stonemarkId)) as ElementInfo & { count: number };
  currentLocation(context, input);
  if (!info || info.count !== 1) throw new Error('页面中没有唯一匹配的测试目标');
  if (input.kind === 'activate' ? !isActivatable(info) : !isFillable(info)) {
    throw new Error(input.kind === 'activate' ? '目标元素不可安全激活' : '目标元素不是可填写的普通文本控件');
  }

  const focused = await context.webContents.executeJavaScript(focusScript(input.stonemarkId));
  currentLocation(context, input);
  assertFocused(focused);

  if (input.kind === 'activate') {
    context.webContents.sendInputEvent({ type: 'rawKeyDown', keyCode: 'ENTER' });
    currentLocation(context, input);
    context.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    currentLocation(context, input);
    context.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'ENTER' });
    currentLocation(context, input);
  } else {
    const modifier = process.platform === 'darwin' ? 'meta' : 'control';
    context.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: [modifier] });
    context.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: [modifier] });
    currentLocation(context, input);
    await context.webContents.insertText(input.text!);
    currentLocation(context, input);
  }

  return {
    sent: true,
    webContentsId: context.webContents.id,
    ...location,
    stonemarkId: input.stonemarkId,
    kind: input.kind,
  };
}
