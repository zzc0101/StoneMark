import test from 'node:test';
import assert from 'node:assert/strict';
import { dshPluginBundle, handoffConfiguration, handoffInstructions, handoffServer, handoffSetupInstructions } from '../src/desktop/handoff-runtime.js';

const server = handoffServer({
  execPath: 'C:\\Program Files\\StoneMark\\StoneMark.exe',
  appRoot: 'C:\\用户 项目\\StoneMark',
  workspaceId: 'workspace-1',
  pipe: '\\\\.\\pipe\\stonemark-test',
  dataDirectory: 'C:\\数据 目录\\stonemark',
});

test('宿主配置保留中文空格路径并按格式正确转义', () => {
  assert.equal(server.command, 'C:\\Program Files\\StoneMark\\StoneMark.exe');
  assert.equal(server.args[0], 'C:\\用户 项目\\StoneMark\\dist\\mcp-cli\\main.js');
  assert.equal(server.env.STONEMARK_DATA_DIR, 'C:\\数据 目录\\stonemark');
  const codex = handoffConfiguration('codex', server);
  assert.equal(codex.configurationFormat, 'toml');
  assert.match(codex.configuration, /command = "C:\\\\Program Files/);
  assert.match(codex.configuration, /STONEMARK_PIPE = "\\\\\\\\\.\\\\pipe/);
  assert.match(codex.configuration, /STONEMARK_DATA_DIR = "C:\\\\数据 目录/);
  assert.doesNotMatch(codex.configuration, /controlKey|managementKey|ticket/i);

  const claude = handoffConfiguration('claude-code', server);
  assert.equal(claude.configurationFormat, 'json');
  assert.deepEqual(JSON.parse(claude.configuration), { mcpServers: { stonemark: server } });

  const antigravity = handoffConfiguration('antigravity', server);
  assert.equal(antigravity.configurationFormat, 'json');
  assert.deepEqual(JSON.parse(antigravity.configuration), { mcpServers: { stonemark: server } });

  const dsh = JSON.parse(handoffConfiguration('dsh', server).configuration);
  assert.deepEqual(dsh, [{ insert: [{ id: 'mcp-stonemark', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'stonemark', transport: 'stdio', ...server } }] }]);
});

test('批次指令说明区分冻结快照、实际源目录和人工复核', () => {
  const lines = handoffInstructions({ workspaceId: 'workspace-1', sourceDirectory: 'D:\\订单 项目', batchId: 'batch-1', host: 'codex' });
  const instructions = lines.join('\n');
  assert.match(instructions, /workspace-1/);
  assert.match(instructions, /batch-1/);
  assert.ok(instructions.includes(JSON.stringify('D:\\订单 项目')));
  assert.match(instructions, /固定快照/);
  assert.match(instructions, /人工通过或退回/);
  assert.match(instructions, /请勿自动提交、推送或部署/);
});

test('AI 宿主运行指令固定本次领取 requestId', () => {
  const instructions = handoffInstructions({ workspaceId: 'workspace-1', sourceDirectory: 'D:\\订单 项目', batchId: 'batch-1', host: 'codex', claimRequestId: 'request-1' }).join('\n');
  assert.ok(instructions.includes(JSON.stringify({ workspaceId: 'workspace-1', batchId: 'batch-1', requestId: 'request-1' })));
  assert.match(instructions, /不要换用其它 requestId/);
});

test('DSH 插件包使用独立稳定行、现有 StoneMark MCP 入口且不含管理凭据', () => {
  const bundle = dshPluginBundle(server, '0.2.0');
  assert.deepEqual(bundle.packageManifest, {
    name: 'stonemark-dsh-connector',
    version: '0.2.0',
    private: true,
    dsh: { bundle: { patch: 'cordis.patch.yml' } },
  });
  const patch = JSON.parse(bundle.patch);
  assert.equal(patch[0].insert[0].id, 'stonemark-local-connector');
  assert.equal(patch[0].insert[0].name, '@deepseek-ai/dsh-mcp-client');
  assert.equal(patch[0].insert[0].config.serverName, 'stonemark');
  assert.equal(patch[0].insert[0].config.command, server.command);
  assert.deepEqual(patch[0].insert[0].config.args, server.args);
  assert.deepEqual(patch[0].insert[0].config.env, server.env);
  assert.doesNotMatch(bundle.patch, /controlKey|managementKey|ticket/i);
  assert.equal(bundle.packageManifest.dsh.bundle.patch, 'cordis.patch.yml');
  assert.throws(() => dshPluginBundle(server, '../bad'), /版本号无效/);
});

test('Antigravity 安装指引使用最新路径并说明自动同步与 agy mcp add', () => {
  const antigravityInstructions = handoffSetupInstructions('antigravity').join('\n');
  assert.match(antigravityInstructions, /~\/\.gemini\/config\/mcp_config\.json/);
  assert.doesNotMatch(antigravityInstructions, /~\/\.gemini\/antigravity\/mcp_config\.json/);
  assert.match(antigravityInstructions, /启动 AI 宿主/);
  assert.match(antigravityInstructions, /agy mcp add/);

  for (const host of ['codex', 'claude-code', 'dsh'] as const) {
    const instructions = handoffSetupInstructions(host).join('\n');
    assert.match(instructions, /MCP 设置/);
    assert.match(instructions, /项目契约和工作区上下文/);
  }
});

test('全局共享 MCP 配置可省略固定 STONEMARK_WORKSPACE_ID 并保持 Antigravity JSON 规范', () => {
  const shared = handoffServer({
    execPath: '/Applications/StoneMark.app/Contents/MacOS/StoneMark',
    appRoot: '/Applications/StoneMark.app/Contents/Resources/app',
    pipe: '/tmp/stonemark.sock',
  });
  assert.equal('STONEMARK_WORKSPACE_ID' in shared.env, false);
  assert.equal(shared.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(shared.env.STONEMARK_PIPE, '/tmp/stonemark.sock');

  const antigravity = handoffConfiguration('antigravity', shared);
  assert.equal(antigravity.configurationFormat, 'json');
  assert.deepEqual(JSON.parse(antigravity.configuration), { mcpServers: { stonemark: shared } });
});
