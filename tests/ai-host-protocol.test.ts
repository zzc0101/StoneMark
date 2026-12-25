import test from 'node:test';
import assert from 'node:assert/strict';
import { isJsonRpcRequest, isJsonRpcResponse, JsonLineDecoder, jsonLine, spawnJsonHost } from '../src/desktop/ai-host-adapters.js';

test('宿主 JSONL 解码支持UTF-8跨块和多条消息', () => {
  const decoder = new JsonLineDecoder();
  const bytes = Buffer.from('{"method":"通知","params":{"文本":"中文目录"}}\n{"id":1,"result":{}}\n');
  const split = bytes.indexOf(Buffer.from('中')) + 1;
  assert.deepEqual(decoder.push(bytes.subarray(0, split)), []);
  const messages = decoder.push(bytes.subarray(split));
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.params && (messages[0].params as { 文本?: string }).文本, '中文目录');
  assert.equal(isJsonRpcRequest(messages[0]!), false);
  assert.equal(isJsonRpcResponse(messages[1]!), true);
  decoder.finish();
});

test('宿主 JSONL 拒绝超长行、半行退出和非对象JSON', () => {
  assert.throws(() => new JsonLineDecoder(8).push('{"long":"too long"}\n'), /超过 8 字节/);
  const incomplete = new JsonLineDecoder();
  incomplete.push('{"id":1}');
  assert.throws(() => incomplete.finish(), /中途结束/);
  assert.throws(() => new JsonLineDecoder().push('[]\n'), /JSON 对象/);
  assert.throws(() => jsonLine({ value: 'x'.repeat(30) }, 10), /超过 10 字节/);
});

test('宿主响应允许合法8MiB附件base64并仍拒绝超过32MiB帧', () => {
  const imageBase64 = 'a'.repeat(11_184_812);
  const decoder = new JsonLineDecoder();
  const messages = decoder.push(`${JSON.stringify({ method: 'item/completed', params: { type: 'tool_result', content: imageBase64 } })}\n`);
  assert.equal(messages.length, 1);
  assert.equal((messages[0]?.params as { content: string }).content.length, imageBase64.length);
  assert.throws(() => new JsonLineDecoder().push(`${JSON.stringify({ content: 'x'.repeat(33 * 1024 * 1024) })}\n`), /超过 32 MiB/);
});

test('JSON-RPC request与response判别保持ID和method语义', () => {
  assert.equal(isJsonRpcRequest({ id: 7, method: 'initialize', params: {} }), true);
  assert.equal(isJsonRpcResponse({ id: 7, result: {} }), true);
  assert.equal(isJsonRpcResponse({ id: 7, method: 'initialize' }), false);
});

test('JsonLineDecoder 与 spawnJsonHost 在非法 JSON 行时附带脱敏截断后的异常输出片段', async () => {
  assert.throws(
    () => new JsonLineDecoder().push('Error: Please login first Bearer sk-secret-abc api_key=leak123\n'),
    (error: unknown) => {
      assert.ok(error instanceof SyntaxError);
      assert.match(error.message, /宿主未返回合法 JSON 行/);
      assert.match(error.message, /Please login first/);
      assert.doesNotMatch(error.message, /sk-secret-abc/);
      assert.doesNotMatch(error.message, /leak123/);
      return true;
    },
  );

  let protocolError = '';
  const host = spawnJsonHost({
    command: process.execPath,
    args: ['-e', `process.stdout.write('WARNING: unsupported flag --foo Bearer tok-999\\n'); setTimeout(() => process.exit(0), 50);`],
    cwd: process.cwd(),
    env: process.env,
    onProtocolError: (message) => { protocolError = message; },
  });
  try {
    const fault = await host.session.fault;
    assert.match(protocolError, /宿主未返回合法 JSON 行/);
    assert.match(protocolError, /unsupported flag --foo/);
    assert.doesNotMatch(protocolError, /tok-999/);
    assert.match(fault ?? '', /unsupported flag --foo/);
    assert.doesNotMatch(fault ?? '', /tok-999/);
    await host.session.waitForExit();
  } finally {
    await host.session.stop().catch(() => undefined);
  }
});
