import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  bindAgent,
  buildGlobalAnchorBlock,
  canonicalSkillPaths,
  inspectAllAgentBindings,
  removeCodexMcpToml,
  removeManagedMarkdownBlock,
  resolveAgentPaths,
  syncDetectedAgents,
  unbindAgent,
  upsertCodexMcpToml,
  upsertManagedMarkdownBlock,
  type AgentId,
} from '../src/desktop/agent-bindings.js';
import type { HandoffServer } from '../src/desktop/handoff-runtime.js';

function makeTempHome(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'stonemark-agent-bindings-'));
}

function makeServer(execPath = '/Applications/StoneMark.app/Contents/MacOS/StoneMark'): HandoffServer {
  return {
    command: execPath,
    args: ['/Applications/StoneMark.app/Contents/Resources/app/dist/mcp-cli/main.js'],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      STONEMARK_PIPE: '/tmp/stonemark.sock',
    },
  };
}

function stubDiscover(installedAgents: AgentId[]) {
  const installedSet = new Set(installedAgents);
  return async (agent: AgentId) => (installedSet.has(agent)
    ? { command: `/usr/local/bin/${agent}`, args: [], available: true, message: '已找到 Agent 命令' }
    : { command: null, args: [], available: false, message: `未找到 ${agent}` });
}

test('Markdown 受管锚点块：重复安装收敛去重、保留原有内容、可干净移除，损坏标记中止保护', () => {
  const blockV1 = buildGlobalAnchorBlock();
  const initial = '# 我的全局规则\n\n- 保持中文输出\n';

  const first = upsertManagedMarkdownBlock(initial, blockV1);
  assert.equal(first.changed, true);
  assert.match(first.content, /# 我的全局规则/);
  assert.match(first.content, /STONEMARK_MANAGED_START:agent-entry/);

  // 再次写入完全幂等
  const second = upsertManagedMarkdownBlock(first.content, blockV1);
  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);

  // 模拟历史残留两份锚点块，自动收敛为唯一一份
  const duplicated = `${initial}\n${blockV1}\n\n## 其他规则\n\n${blockV1}\n`;
  const deduped = upsertManagedMarkdownBlock(duplicated, blockV1);
  const startMatches = deduped.content.match(/STONEMARK_MANAGED_START:agent-entry/g) ?? [];
  assert.equal(startMatches.length, 1);
  assert.match(deduped.content, /## 其他规则/);

  // 移除后恢复干净内容
  const removed = removeManagedMarkdownBlock(first.content);
  assert.equal(removed.changed, true);
  assert.equal(removed.content.includes('STONEMARK_MANAGED_START'), false);
  assert.match(removed.content, /保持中文输出/);

  // 未闭合锚点应拒绝写入保护用户原文件
  assert.throws(
    () => upsertManagedMarkdownBlock('# 原文\n<!-- STONEMARK_MANAGED_START:agent-entry v1 -->\n半截内容\n', blockV1),
    /未闭合/,
  );
});

test('Codex TOML MCP 配置：多次写入完全幂等，历史重复节自动收敛且保留其他节', () => {
  const server = makeServer();
  const initial = [
    'model = "o3"',
    '',
    '[mcp_servers.other]',
    'command = "other-mcp"',
    'args = ["--stdio"]',
    '',
    '[mcp_servers.stonemark]',
    'command = "/old/path/stonemark"',
    'args = ["old.js"]',
    '',
    '[mcp_servers.stonemark.env]',
    'STONEMARK_PIPE = "/tmp/old.sock"',
    '',
    '[mcp_servers.stonemark]',
    'command = "/dup/path/stonemark"',
    '',
    '[profiles.default]',
    'approval_policy = "on-request"',
    '',
  ].join('\n');

  const first = upsertCodexMcpToml(initial, server);
  assert.equal(first.changed, true);
  assert.equal((first.content.match(/\[mcp_servers\.stonemark\]/g) ?? []).length, 1);
  assert.equal((first.content.match(/\[mcp_servers\.stonemark\.env\]/g) ?? []).length, 1);
  assert.match(first.content, /\[mcp_servers\.other\]/);
  assert.match(first.content, /\[profiles\.default\]/);
  assert.equal(first.content.includes('/old/path/stonemark'), false);
  assert.equal(first.content.includes('/dup/path/stonemark'), false);

  const second = upsertCodexMcpToml(first.content, server);
  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);

  const removed = removeCodexMcpToml(first.content);
  assert.equal(removed.changed, true);
  assert.equal(removed.content.includes('mcp_servers.stonemark'), false);
  assert.match(removed.content, /\[mcp_servers\.other\]/);
  assert.match(removed.content, /\[profiles\.default\]/);
});

test('方案 A 全量绑定：全局唯一 Skill + 软链挂载 + 4 个 Agent 幂等防重复与升级自动识别', async () => {
  const homeDir = makeTempHome();
  try {
    const serverV1 = makeServer('/Applications/StoneMark-v1/StoneMark');
    const options = {
      homeDir,
      env: { HOME: homeDir },
      mcpServer: serverV1,
      appVersion: '0.1.0',
      discoverCommand: stubDiscover(['codex', 'claude-code', 'antigravity', 'dsh']),
    };

    // 预置用户已有 JSON 与指令文件，验证不会被覆盖破坏
    const claudePaths = resolveAgentPaths('claude-code', options);
    writeFileSync(claudePaths.mcpPath, JSON.stringify({ theme: 'dark', mcpServers: { keepMe: { command: 'keep' } } }, null, 2));
    mkdirSync(path.dirname(claudePaths.anchorPath), { recursive: true });
    writeFileSync(claudePaths.anchorPath, '# 用户自定义 Claude 规则\n');

    const firstSync = await syncDetectedAgents({ ...options, autoMode: true });
    assert.equal(firstSync.overview.summary.installedCount, 4);
    assert.equal(firstSync.overview.summary.boundCount, 4);
    assert.equal(firstSync.results.every((r) => r.ok), true);

    // 验证全局唯一 Skill 仅存在于 ~/.agents/skills/stonemark-ui-workflow/SKILL.md
    const canonical = canonicalSkillPaths(homeDir);
    assert.equal(lstatSync(canonical.dir).isDirectory(), true);
    assert.equal(lstatSync(canonical.dir).isSymbolicLink(), false);
    assert.match(readFileSync(canonical.skillFile, 'utf8'), /name: stonemark-ui-workflow/);

    // Codex / Claude Code / DSH 通过软链指向唯一源，Antigravity 原生扫描无需额外软链
    for (const agent of ['codex', 'claude-code', 'dsh'] as const) {
      const linkPath = resolveAgentPaths(agent, options).skillLinkPath!;
      assert.equal(lstatSync(linkPath).isSymbolicLink(), true, `${agent} 应使用软链挂载全局唯一 Skill`);
    }
    assert.equal(resolveAgentPaths('antigravity', options).skillLinkPath, null);

    // 验证 Claude 原有配置被完整保留
    const claudeJson = JSON.parse(readFileSync(claudePaths.mcpPath, 'utf8')) as { theme: string; mcpServers: Record<string, unknown> };
    assert.equal(claudeJson.theme, 'dark');
    assert.ok(claudeJson.mcpServers.keepMe);
    assert.ok(claudeJson.mcpServers.stonemark);
    assert.match(readFileSync(claudePaths.anchorPath, 'utf8'), /用户自定义 Claude 规则/);

    // 模拟重复安装 / 再次同步：全部无变更且不重复
    const secondSync = await syncDetectedAgents({ ...options, autoMode: false });
    assert.equal(secondSync.overview.summary.boundCount, 4);
    assert.equal(secondSync.results.every((r) => r.ok && !r.changed), true);

    // 模拟覆盖安装到新路径：状态变为 outdated，自动同步后刷新为 bound
    const serverV2 = makeServer('/Applications/StoneMark-v2/StoneMark');
    const outdatedOverview = await inspectAllAgentBindings({ ...options, mcpServer: serverV2 });
    assert.equal(outdatedOverview.summary.outdatedCount, 4);
    const refreshed = await syncDetectedAgents({ ...options, mcpServer: serverV2, autoMode: true });
    assert.equal(refreshed.overview.summary.boundCount, 4);
    assert.equal(refreshed.overview.summary.outdatedCount, 0);

    // 用户解绑 Codex 后，后台静默 autoMode 不会强行重绑；全部解绑后自动清理受管全局 Skill
    const unboundCodex = await unbindAgent('codex', { ...options, mcpServer: serverV2 });
    assert.equal(unboundCodex.ok, true);
    assert.equal(unboundCodex.status.status, 'unbound');
    assert.equal(unboundCodex.status.userUnbound, true);

    const autoAfterUnbind = await syncDetectedAgents({ ...options, mcpServer: serverV2, autoMode: true });
    const codexAfterAuto = autoAfterUnbind.overview.agents.find((item) => item.agent === 'codex')!;
    assert.equal(codexAfterAuto.status, 'unbound');

    // 解绑其余三个后，受管全局 Skill 目录应一并清理干净
    await unbindAgent('claude-code', { ...options, mcpServer: serverV2 });
    await unbindAgent('antigravity', { ...options, mcpServer: serverV2 });
    await unbindAgent('dsh', { ...options, mcpServer: serverV2 });
    assert.throws(() => lstatSync(canonical.dir), /ENOENT/);
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('边界场景：零 Agent 环境不写任何配置；软链失败优雅降级；损坏 JSON 中止保护', async () => {
  const homeDir = makeTempHome();
  try {
    const server = makeServer();

    // 1. 本机未安装任何 Agent
    const emptySync = await syncDetectedAgents({
      homeDir,
      env: { HOME: homeDir },
      mcpServer: server,
      discoverCommand: stubDiscover([]),
      autoMode: true,
    });
    assert.equal(emptySync.overview.summary.anyInstalled, false);
    assert.equal(emptySync.overview.summary.anyBound, false);
    assert.equal(emptySync.results.length, 0);

    // 2. 软链受限时降级为 degraded（不拷贝副本，依赖全局唯一源与锚点路径）
    const degraded = await bindAgent('codex', {
      homeDir,
      env: { HOME: homeDir },
      mcpServer: server,
      discoverCommand: stubDiscover(['codex']),
      createDirectoryLink: () => {
        throw new Error('EPERM: symlink not permitted');
      },
    });
    assert.equal(degraded.ok, true);
    assert.equal(degraded.status.status, 'bound');
    assert.equal(degraded.status.skillState, 'degraded');
    assert.equal(degraded.status.anchorState, 'bound');

    // 3. Antigravity MCP JSON 损坏时中止写入并保留原损坏内容，绝不覆写破坏
    const agyMcpPath = resolveAgentPaths('antigravity', { homeDir, env: { HOME: homeDir } }).mcpPath;
    mkdirSync(path.dirname(agyMcpPath), { recursive: true });
    writeFileSync(agyMcpPath, '{ broken json');
    const brokenRes = await bindAgent('antigravity', {
      homeDir,
      env: { HOME: homeDir },
      mcpServer: server,
      discoverCommand: stubDiscover(['antigravity']),
    });
    assert.equal(brokenRes.ok, false);
    assert.match(brokenRes.error ?? '', /JSON 格式损坏/);
    assert.equal(readFileSync(agyMcpPath, 'utf8'), '{ broken json');
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});
