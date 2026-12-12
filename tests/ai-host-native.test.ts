import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { discoverHostCommand, launchAIHost, spawnJsonHost } from '../src/desktop/ai-host-adapters.js';
import { handoffServer } from '../src/desktop/handoff-runtime.js';

const enabled = process.env.STONEMARK_D12_NATIVE_SMOKE === '1';

function restrictedEnvironment(directory: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) {
    const value = process.env[key];
    if (value) environment[key] = value;
  }
  environment.HOME = directory;
  environment.USERPROFILE = directory;
  return { ...environment, ...extra };
}

async function waitBounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

test('本机Codex app-server真实initialize与owned进程树停止（不启动模型任务）', { skip: !enabled }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-d12-codex-'));
  try {
    const discovery = await discoverHostCommand({ host: 'codex', command: null, args: [], provider: null, model: null });
    assert.ok(discovery.available && discovery.command, '本机未发现Codex app-server');
    const codexHome = path.join(directory, 'codex-home');
    await mkdir(codexHome, { recursive: true });
    const environment = restrictedEnvironment(directory, { CODEX_HOME: codexHome });
    const host = spawnJsonHost({ command: discovery.command, args: discovery.args, cwd: directory, env: environment });
    try {
      const initialized = await waitBounded(host.request('initialize', { clientInfo: { name: 'stonemark-d12-native-check', version: '0' }, capabilities: { experimentalApi: true } }, 15_000)
        .then((response) => ({ response }), (error: unknown) => ({ error: error instanceof Error ? error.message : '宿主初始化失败' })), 18_000);
      assert.ok(initialized, 'Codex app-server initialize超时');
      assert.ok('response' in initialized, `Codex app-server初始化失败：${'error' in initialized ? initialized.error : '未知错误'}`);
      assert.ok(!('error' in initialized.response), 'Codex app-server拒绝initialize');
      host.notify('initialized');
      await host.session.stop();
      const exit = await waitBounded(host.session.waitForExit(), 6000);
      assert.ok(exit, `Codex app-server owned进程树停止后没有close：${JSON.stringify(host.diagnostics())}`);
      assert.equal(host.diagnostics().taskkillExitCode, 0, `Codex owned taskkill未成功：${JSON.stringify(host.diagnostics())}`);
      assert.equal(host.diagnostics().exitCode, 1, 'taskkill树终止会以非零退出返回，运行状态不得误记为成功');
    } finally {
      await host.session.stop().catch(() => undefined);
      await waitBounded(host.session.waitForExit(), 5000).catch(() => null);
    }
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined); }
});

test('本机Claude Code无凭据stream-json初始化有界失败或就绪', { skip: !enabled }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-d12-claude-'));
  try {
    const command = path.resolve('.artifacts/d01/hosts/claude-runtime/node_modules/@anthropic-ai/claude-code/bin/claude.exe');
    await access(command);
    const mcpConfigPath = path.join(directory, 'mcp.json');
    await writeFile(mcpConfigPath, JSON.stringify({ mcpServers: {} }), 'utf8');
    const environment = restrictedEnvironment(directory, { CLAUDE_CONFIG_DIR: path.join(directory, 'claude-config') });
    const session = launchAIHost({
      host: 'claude-code', command, args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'manual', '--permission-prompts', 'host'],
      cwd: directory, env: environment, instruction: '仅确认无凭据时的启动状态，不调用工具。', mcpConfigPath,
      mcpServer: handoffServer({ execPath: process.execPath, appRoot: directory, workspaceId: 'native-smoke', pipe: 'isolated-smoke' }),
      previousSessionId: null, provider: null, model: null, onApproval: () => undefined,
    });
    try {
      assert.ok(session.ready, 'Claude适配器应提供ready通知');
      const ready = await waitBounded(session.ready.then(() => true, () => false), 20_000);
      if (ready === null) {
        await session.stop();
        assert.fail('Claude Code stream-json初始化超过20秒');
      }
      if (ready) {
        const exit = await waitBounded(session.waitForExit(), 15_000);
        if (!exit) await session.stop();
        assert.ok(exit || (await waitBounded(session.waitForExit(), 5000)), 'Claude Code无凭据探测后无法有界停止');
      } else {
        const exit = await waitBounded(session.waitForExit(), 5000);
        if (!exit) await session.stop();
        assert.ok(exit || (await waitBounded(session.waitForExit(), 5000)), 'Claude Code初始化失败后未能有界退出');
      }
    } finally { await session.stop().catch(() => undefined); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('本机DSH Node24 SDK profile真实initialize/shutdown（不提交模型任务）', { skip: !enabled }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-d12-dsh-'));
  try {
    const node = path.resolve('.artifacts/d01/hosts/dsh-node/node.exe');
    const cli = path.resolve('.artifacts/d01/hosts/dsh-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js');
    await access(node);
    await access(cli);
    const patchPath = path.join(directory, 'empty-patch.json');
    await writeFile(patchPath, '[]', 'utf8');
    const dshHome = path.join(directory, 'dsh-home');
    await mkdir(path.join(dshHome, 'profiles', 'sdk'), { recursive: true });
    const environment = restrictedEnvironment(directory, { DSH_HOME: dshHome });
    const host = spawnJsonHost({ command: node, args: [cli, '--profile', 'sdk', '--patch', patchPath], cwd: directory, env: environment });
    try {
      const initialized = await waitBounded(host.request('initialize', { cwd: directory, provider: 'deepseek-official', model: 'deepseek-flash' }, 20_000), 23_000);
      assert.ok(initialized, 'DSH SDK initialize超时');
      assert.ok(!('error' in initialized), 'DSH SDK拒绝initialize');
      const shutdown = await waitBounded(host.request('shutdown', {}, 8000), 10_000);
      assert.ok(shutdown && !('error' in shutdown), 'DSH SDK未确认shutdown');
      const exit = await waitBounded(host.session.waitForExit(), 6000);
      if (!exit) await host.session.stop();
      assert.ok(exit || (await waitBounded(host.session.waitForExit(), 5000)), 'DSH SDK没有在shutdown后有界退出');
    } finally {
      await host.session.stop().catch(() => undefined);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
