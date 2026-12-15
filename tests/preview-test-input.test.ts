import assert from 'node:assert/strict';
import test from 'node:test';
import type { WebContents } from 'electron';
import { sendPreviewTestInput, type PreviewTestInputContext } from '../src/desktop/preview-test-input.js';

const origin = 'http://127.0.0.1:4173';
const path = '/pages/home.html';
type MockElementInfo = {
  count: number;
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

const ordinaryButton: MockElementInfo = {
  count: 1,
  tag: 'button',
  role: null,
  hasHref: false,
  tabIndex: 0,
  inputType: null,
  disabled: false,
  readOnly: false,
  visible: true,
  inert: false,
};

function fixture(options: {
  info?: MockElementInfo;
  url?: string;
  current?: () => boolean;
  onExecute?: (script: string) => unknown | Promise<unknown>;
} = {}) {
  const calls: Array<{ name: string; value?: unknown }> = [];
  let url = options.url ?? `${origin}${path}`;
  const webContents = {
    id: 73,
    isDestroyed: () => false,
    getURL: () => url,
    focus: () => calls.push({ name: 'focus' }),
    executeJavaScript: async (script: string) => {
      calls.push({ name: 'execute', value: script });
      if (options.onExecute) return options.onExecute(script);
      if (script.includes('STONEMARK_PREVIEW_PROBE')) return options.info ?? ordinaryButton;
      if (script.includes('STONEMARK_PREVIEW_FOCUS')) return true;
      throw new Error('未知脚本');
    },
    sendInputEvent: (input: unknown) => calls.push({ name: 'input', value: input }),
    insertText: async (text: string) => { calls.push({ name: 'insertText', value: text }); },
  } as unknown as WebContents;
  const context: PreviewTestInputContext = {
    webContents,
    focusWindow: () => { calls.push({ name: 'focusWindow' }); },
    isCurrent: options.current ?? (() => true),
  };
  return {
    context,
    calls,
    changeUrl: (value: string) => { url = value; },
  };
}

const activation = { kind: 'activate', stonemarkId: 'save-button', expectedOrigin: origin, expectedPath: path };

test('严格校验输入参数，错误输入不会触发页面或原生事件', async () => {
  const f = fixture();
  await assert.rejects(sendPreviewTestInput(f.context, { ...activation, extra: true }));
  await assert.rejects(sendPreviewTestInput(f.context, { ...activation, expectedOrigin: `${origin}/wrong` }));
  await assert.rejects(sendPreviewTestInput(f.context, { kind: 'fill', stonemarkId: 'field', expectedOrigin: origin, expectedPath: path }));
  await assert.rejects(sendPreviewTestInput(f.context, { ...activation, text: '不应携带' }));
  await assert.rejects(sendPreviewTestInput(f.context, { kind: 'fill', stonemarkId: 'field', expectedOrigin: origin, expectedPath: path, text: 'x'.repeat(4001) }));
  assert.equal(f.calls.length, 0);
});

test('拒绝不唯一、不可见、禁用和敏感输入目标', async () => {
  for (const info of [
    { ...ordinaryButton, count: 2 },
    { ...ordinaryButton, visible: false },
    { ...ordinaryButton, disabled: true },
    { ...ordinaryButton, inert: true },
    { ...ordinaryButton, tag: 'input', inputType: 'password' },
  ]) {
    const f = fixture({ info });
    await assert.rejects(sendPreviewTestInput(f.context, activation));
    assert.equal(f.calls.some((call) => call.name === 'input' || call.name === 'insertText'), false);
  }
  const sensitive = fixture({ info: { ...ordinaryButton, tag: 'input', inputType: 'password' } });
  await assert.rejects(sendPreviewTestInput(sensitive.context, {
    kind: 'fill', stonemarkId: 'secret', expectedOrigin: origin, expectedPath: path, text: 'hidden-value',
  }));
  assert.equal(sensitive.calls.some((call) => call.name === 'input' || call.name === 'insertText'), false);
});

test('身份、origin 或 path 不一致时不会发送输入', async () => {
  for (const options of [
    { current: () => false },
    { url: 'http://127.0.0.1:4174/pages/home.html' },
    { url: `${origin}/pages/other.html` },
  ]) {
    const f = fixture(options);
    await assert.rejects(sendPreviewTestInput(f.context, activation));
    assert.equal(f.calls.some((call) => call.name === 'input'), false);
  }
});

test('等待探测期间预览身份切换后立即取消，不继续聚焦或发送按键', async () => {
  const f = fixture({
    onExecute: async (script) => {
      assert.match(script, /STONEMARK_PREVIEW_PROBE/);
      f.changeUrl('http://127.0.0.1:4174/pages/home.html');
      return ordinaryButton;
    },
  });
  await assert.rejects(sendPreviewTestInput(f.context, activation));
  assert.equal(f.calls.some((call) => call.name === 'input'), false);
  assert.equal(f.calls.filter((call) => call.name === 'execute').length, 1);
});

test('激活通过 Electron 键盘接口发送完整可信 Enter 序列', async () => {
  const f = fixture();
  const result = await sendPreviewTestInput(f.context, activation);
  assert.deepEqual(f.calls.filter((call) => call.name === 'input').map((call) => call.value), [
    { type: 'rawKeyDown', keyCode: 'ENTER' },
    { type: 'char', keyCode: '\r' },
    { type: 'keyUp', keyCode: 'ENTER' },
  ]);
  assert.deepEqual(result, {
    sent: true, webContentsId: 73, origin, path, stonemarkId: 'save-button', kind: 'activate',
  });
});

test('填写通过 Electron 选择快捷键和 insertText 完成，不回显文本到回复', async () => {
  const f = fixture({ info: { ...ordinaryButton, tag: 'textarea' } });
  const text = '用于本地回归的示例内容';
  const result = await sendPreviewTestInput(f.context, {
    kind: 'fill', stonemarkId: 'description', expectedOrigin: origin, expectedPath: path, text,
  });
  const selectModifier = process.platform === 'darwin' ? 'meta' : 'control';
  assert.deepEqual(f.calls.filter((call) => call.name === 'input').map((call) => call.value), [
    { type: 'keyDown', keyCode: 'A', modifiers: [selectModifier] },
    { type: 'keyUp', keyCode: 'A', modifiers: [selectModifier] },
  ]);
  assert.deepEqual(f.calls.filter((call) => call.name === 'insertText').map((call) => call.value), [text]);
  assert.equal(JSON.stringify(result).includes(text), false);
});
