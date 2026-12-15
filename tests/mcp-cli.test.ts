import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { contract } from '../src/contracts/index.js';

function testPipeEndpoint(): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\stonemark-mcp-test-${randomUUID()}`;
  const name = `sm-mcp-${process.pid}-${randomUUID().slice(0, 8)}.sock`;
  const candidate = join(realpathSync(tmpdir()), name);
  if (Buffer.byteLength(candidate) <= 96) return candidate;
  return join(process.platform === 'darwin' ? '/private/tmp' : '/tmp', name);
}

test('MCP CLI supports legacy stdio, reports missing service in protocol, and exits at EOF', async () => {
  const script = resolve('src/mcp-cli/main.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', script], {
    cwd: process.cwd(),
    env: { ...process.env, STONEMARK_WORKSPACE_ID: 'bound-workspace', STONEMARK_PIPE: testPipeEndpoint() },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdoutLines: string[] = [];
  const stderr: string[] = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      stdoutLines.push(buffer.slice(0, newline).trim());
      buffer = buffer.slice(newline + 1);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => stderr.push(chunk));

  let nextId = 0;
  async function request(method: string, params: object = {}) {
    const id = ++nextId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const index = stdoutLines.findIndex((line) => {
        try { return JSON.parse(line).id === id; } catch { return false; }
      });
      if (index >= 0) return JSON.parse(stdoutLines.splice(index, 1)[0]);
      if (child.exitCode !== null) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw new Error(`MCP 响应超时：${method}; stderr=${stderr.join('')}`);
  }

  try {
    const initialized = await request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'stonemark-d01-test', version: '1.0.0' },
    });
    assert.equal(initialized.error, undefined);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const listed = await request('tools/list');
    const names = listed.result.tools.map((tool: { name: string }) => tool.name);
    assert.deepEqual(names, contract.tools);
    assert.equal(names.length, 9);
    const submitTool = listed.result.tools.find((tool: { name: string }) => tool.name === 'review_submit_fix');
    const submitSchema = JSON.stringify(submitTool.inputSchema);
    for (const field of ['fixed', 'noChange', 'blocked', 'needsRelocation', 'targetCheck', 'checkedRevisionId', 'evidenceRevisionId', 'targetRevisionId', 'changes', 'sha256', 'finishAttempt']) {
      assert.ok(submitSchema.includes(field), `review_submit_fix schema missing ${field}`);
    }

    const mismatched = await request('tools/call', {
      name: 'project_get_context',
      arguments: { workspaceId: 'other-workspace' },
    });
    assert.equal(mismatched.result.isError, true);
    assert.match(mismatched.result.content[0].text, /WORKSPACE_MISMATCH/);

    const unsupportedContract = await request('tools/call', {
      name: 'project_get_contract',
      arguments: { formatVersion: 2 },
    });
    assert.equal(unsupportedContract.result.isError, true);
    assert.match(unsupportedContract.result.content[0].text, /UNSUPPORTED_CONTRACT_VERSION/);

    const unavailable = await request('tools/call', {
      name: 'project_get_contract',
      arguments: {},
    });
    assert.equal(unavailable.result.isError, true);
    assert.match(unavailable.result.content[0].text, /PIPE|pipe|服务/i);

    assert.equal(buffer.trim(), '');
    assert.ok(stdoutLines.every((line) => JSON.parse(line).jsonrpc === '2.0'));
    child.stdin.end();
    const [code] = await Promise.race([
      once(child, 'exit'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('EOF 后 CLI 未退出')), 3000)),
    ]) as [number | null, NodeJS.Signals | null];
    assert.equal(code, 0);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
