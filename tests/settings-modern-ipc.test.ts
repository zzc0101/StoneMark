import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import type { WorkspaceServiceStatus } from '../src/contracts/workspace-service.js';

type MainModuleExports = typeof import('../src/desktop/main.js');

let cachedMainExports: Promise<MainModuleExports> | null = null;

const ELECTRON_STUB_SOURCE = `
export const app = {
  disableHardwareAcceleration() {},
  setPath() {},
  getPath() { return '/tmp/stonemark-settings-modern-ipc-test'; },
  getAppPath() { return process.cwd(); },
  whenReady() { return new Promise(() => {}); },
  on() {},
  quit() {},
  exit() {},
  dock: { setIcon() {} },
};
export class BrowserWindow {}
export const Menu = { setApplicationMenu() {}, buildFromTemplate() { return {}; } };
export class View {}
export class WebContentsView {}
export const ipcMain = { handle() {}, on() {} };
export const shell = { showItemInFolder() {}, openExternal() {}, async openPath() { return ''; } };
export const dialog = {
  async showOpenDialog() { return { canceled: true, filePaths: [] }; },
  async showSaveDialog() { return { canceled: true }; },
  async showMessageBox() { return { response: 1 }; },
};
export const nativeImage = { createFromPath() { return { isEmpty() { return true; } }; } };
export const nativeTheme = { shouldUseDarkColors: false };
export const clipboard = { writeText() {} };
export const screen = { getCursorScreenPoint() { return { x: 0, y: 0 }; } };
export default {
  app, BrowserWindow, Menu, View, WebContentsView, ipcMain, shell, dialog, nativeImage, nativeTheme, clipboard, screen,
};
`;

async function loadMainExportsWithElectronMock(): Promise<MainModuleExports> {
  if (cachedMainExports) return cachedMainExports;
  cachedMainExports = (async () => {
    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'electron') {
          return { url: 'stonemark-test:electron-settings', shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === 'stonemark-test:electron-settings') {
          return { format: 'module', source: ELECTRON_STUB_SOURCE, shortCircuit: true };
        }
        return nextLoad(url, context);
      },
    });
    try {
      return await import('../src/desktop/main.js');
    } finally {
      hook.deregister();
    }
  })();
  return cachedMainExports;
}

function loadPreloadApi(): {
  api: Record<string, (...args: unknown[]) => unknown>;
  invocations: Array<{ channel: string; args: unknown[] }>;
} {
  const invocations: Array<{ channel: string; args: unknown[] }> = [];
  let exposedApi: Record<string, (...args: unknown[]) => unknown> | null = null;
  const preloadSource = readFileSync(path.resolve('src/desktop/preload.cjs'), 'utf8');
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld(name: string, api: Record<string, (...args: unknown[]) => unknown>) {
        if (name === 'stonemarkDesktop') exposedApi = api;
      },
    },
    ipcRenderer: {
      invoke(channel: string, ...args: unknown[]) {
        invocations.push({ channel, args });
        return Promise.resolve({ channel, args });
      },
      on() {},
      removeListener() {},
    },
  };
  const realRequire = createRequire(import.meta.url);
  const sandboxRequire = (id: string) => (id === 'electron' ? fakeElectron : realRequire(id));
  const fn = vm.runInThisContext(`(function(require, process) { ${preloadSource}\n })`, {
    filename: 'src/desktop/preload.cjs',
  }) as (req: typeof sandboxRequire, proc: NodeJS.Process) => void;
  fn(sandboxRequire, process);
  assert.ok(exposedApi, 'preload.cjs 必须暴露 window.stonemarkDesktop');
  return { api: exposedApi, invocations };
}

function makeFakeStatus(overrides: Partial<WorkspaceServiceStatus> = {}): WorkspaceServiceStatus {
  return {
    protocolVersion: 1,
    serviceVersion: '0.1.0',
    capabilities: ['workspace-settings', 'workspace-diagnostics', 'revision-preview-network', 'transfer-v1'],
    instanceId: 'inst-modern-1',
    platform: process.platform,
    pid: 42420,
    ready: true,
    ...overrides,
  };
}

test('应用全局偏好向后兼容旧版 app-preferences.json 并严格校验 startupPage 与 defaultExportDir', async () => {
  const { parseAppPreferences, mergeAppPreferences, DEFAULT_APP_PREFERENCES } = await loadMainExportsWithElectronMock();

  // 1) 空对象回落全部默认值
  assert.deepEqual(parseAppPreferences({}), DEFAULT_APP_PREFERENCES);
  assert.equal(DEFAULT_APP_PREFERENCES.startupPage, 'home');
  assert.equal(DEFAULT_APP_PREFERENCES.defaultExportDir, null);

  // 2) 旧版偏好文件（不含 startupPage、defaultExportDir、update 与 onboarding）自动补齐默认值
  const legacy = parseAppPreferences({
    defaultViewport: { mode: 'desktop', width: 1440, height: 900, zoom: 75 },
    defaultAIHost: 'claude-code',
  });
  assert.deepEqual(legacy, {
    defaultViewport: { mode: 'desktop', width: 1440, height: 900, zoom: 75 },
    defaultAIHost: 'claude-code',
    startupPage: 'home',
    defaultExportDir: null,
    update: {
      autoCheckOnStartup: true,
      channel: 'stable',
      source: 'github',
      customFeedUrl: '',
      skippedVersion: null,
    },
    onboarding: {
      completed: false,
      completedVersion: null,
      completedAt: null,
    },
  });

  // 3) 增量更新 startupPage、defaultExportDir 与 onboarding，保留原有字段
  const updated = mergeAppPreferences(legacy, {
    startupPage: 'projects',
    defaultExportDir: '  /Users/demo/Exports  ',
  });
  assert.deepEqual(updated, {
    defaultViewport: { mode: 'desktop', width: 1440, height: 900, zoom: 75 },
    defaultAIHost: 'claude-code',
    startupPage: 'projects',
    defaultExportDir: '/Users/demo/Exports',
    update: {
      autoCheckOnStartup: true,
      channel: 'stable',
      source: 'github',
      customFeedUrl: '',
      skippedVersion: null,
    },
    onboarding: {
      completed: false,
      completedVersion: null,
      completedAt: null,
    },
  });

  const onboardingDone = mergeAppPreferences(updated, {
    onboarding: { completed: true, completedVersion: '0.1.0', completedAt: '2026-12-31T00:00:00.000Z' },
  });
  assert.equal(onboardingDone.onboarding.completed, true);
  assert.equal(onboardingDone.onboarding.completedVersion, '0.1.0');
  assert.equal(onboardingDone.startupPage, 'projects');

  // 4) 未传 defaultExportDir / startupPage 时增量更新其他字段不覆盖既有值
  const partial = mergeAppPreferences(updated, { defaultAIHost: 'antigravity' });
  assert.equal(partial.defaultAIHost, 'antigravity');
  assert.equal(partial.startupPage, 'projects');
  assert.equal(partial.defaultExportDir, '/Users/demo/Exports');

  // 5) 显式传 null 或空白串可将 defaultExportDir 清空为 null（改为每次询问）
  const clearedByNull = mergeAppPreferences(partial, { defaultExportDir: null });
  assert.equal(clearedByNull.defaultExportDir, null);
  assert.equal(clearedByNull.startupPage, 'projects');

  const clearedByBlank = mergeAppPreferences(partial, { defaultExportDir: '   ' });
  assert.equal(clearedByBlank.defaultExportDir, null);

  // 6) 非法值严格拒绝
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { startupPage: 'settings' }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { defaultExportDir: 123 }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { defaultExportDir: true }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { defaultExportDir: ['/tmp'] }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { defaultExportDir: { dir: '/tmp' } }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { defaultExportDir: '/tmp/bad\u0000dir' }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, { defaultExportDir: 'a'.repeat(4097) }));
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, null), /应用偏好参数无效/);
  assert.throws(() => mergeAppPreferences(DEFAULT_APP_PREFERENCES, ['invalid']), /应用偏好参数无效/);
});

test('resolveExportDefaultPath 优先使用存在的 defaultExportDir，缺失或非目录时静默回退', async () => {
  const { resolveExportDefaultPath } = await loadMainExportsWithElectronMock();
  const base = await mkdtemp(path.join(os.tmpdir(), 'stonemark-export-dir-'));
  const fallbackDir = path.join(base, 'Documents');
  const existingDir = path.join(base, 'CustomExports');
  const regularFile = path.join(base, 'not-a-dir.txt');
  const missingDir = path.join(base, 'does-not-exist');

  try {
    await mkdir(fallbackDir, { recursive: true });
    await mkdir(existingDir, { recursive: true });
    await writeFile(regularFile, 'plain text', 'utf8');

    assert.equal(
      await resolveExportDefaultPath(existingDir, fallbackDir, 'StoneMark-R1-macos.zip'),
      path.join(path.resolve(existingDir), 'StoneMark-R1-macos.zip'),
    );
    assert.equal(
      await resolveExportDefaultPath(missingDir, fallbackDir, 'StoneMark-R1-macos.zip'),
      path.join(fallbackDir, 'StoneMark-R1-macos.zip'),
    );
    assert.equal(
      await resolveExportDefaultPath(regularFile, fallbackDir, 'StoneMark-ws-backup.zip'),
      path.join(fallbackDir, 'StoneMark-ws-backup.zip'),
    );
    assert.equal(
      await resolveExportDefaultPath(null, fallbackDir, 'StoneMark-ws-review.zip'),
      path.join(fallbackDir, 'StoneMark-ws-review.zip'),
    );
    assert.equal(
      await resolveExportDefaultPath('   ', fallbackDir, 'StoneMark-ws-review.zip'),
      path.join(fallbackDir, 'StoneMark-ws-review.zip'),
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('measureServiceStatus 保留全部既有字段并附加非负整数 latencyMs', async () => {
  const { measureServiceStatus } = await loadMainExportsWithElectronMock();
  const base = makeFakeStatus({ pid: 9988, instanceId: 'inst-ping' });
  const measured = await measureServiceStatus(async () => {
    await new Promise((resolve) => setTimeout(resolve, 12));
    return base;
  });

  assert.equal(measured.protocolVersion, 1);
  assert.equal(measured.serviceVersion, '0.1.0');
  assert.equal(measured.instanceId, 'inst-ping');
  assert.equal(measured.pid, 9988);
  assert.equal(measured.ready, true);
  assert.deepEqual(measured.capabilities, base.capabilities);
  assert.equal(typeof measured.latencyMs, 'number');
  assert.ok(Number.isInteger(measured.latencyMs) && measured.latencyMs >= 0);
});

test('openDataDirectoryWithDeps 安全解析并打开数据目录，拒绝符号链接并透传系统打开错误', async () => {
  const { openDataDirectoryWithDeps } = await loadMainExportsWithElectronMock();
  const base = await mkdtemp(path.join(os.tmpdir(), 'stonemark-open-data-'));
  const dataDir = path.join(base, 'data-root');
  const targetDir = path.join(base, 'real-target');
  const symlinkDir = path.join(base, 'symlink-data');

  try {
    await mkdir(targetDir, { recursive: true });
    await symlink(targetDir, symlinkDir, 'dir');

    // 1) 目录尚未存在时自动创建并打开
    const opened: string[] = [];
    const okRes = await openDataDirectoryWithDeps({
      resolveDataRoot: () => dataDir,
      openPath: async (dir) => {
        opened.push(dir);
        return '';
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.path, await realpath(dataDir));
    assert.deepEqual(opened, [await realpath(dataDir)]);

    // 2) 符号链接数据目录被安全拦截，不调用 openPath
    const blockedCalls: string[] = [];
    const symlinkRes = await openDataDirectoryWithDeps({
      resolveDataRoot: () => symlinkDir,
      openPath: async (dir) => {
        blockedCalls.push(dir);
        return '';
      },
    });
    assert.equal(symlinkRes.ok, false);
    assert.match(symlinkRes.error ?? '', /普通本地目录/u);
    assert.equal(blockedCalls.length, 0);

    // 3) 系统打开失败时返回 { ok: false, path, error }
    const failRes = await openDataDirectoryWithDeps({
      resolveDataRoot: () => dataDir,
      openPath: async () => '无法启动文件管理器',
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.error, '无法启动文件管理器');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('openServiceLogWithDeps 存在日志时定位文件，不存在时回退打开 userData 目录，并拒绝符号链接日志', async () => {
  const { openServiceLogWithDeps } = await loadMainExportsWithElectronMock();
  const base = await mkdtemp(path.join(os.tmpdir(), 'stonemark-open-log-'));
  const userDataDir = path.join(base, 'user-data');
  const logFile = path.join(userDataDir, 'workspace-service.log');
  const externalFile = path.join(base, 'external.log');

  try {
    await mkdir(userDataDir, { recursive: true });
    await writeFile(externalFile, 'external', 'utf8');

    // 1) 日志文件不存在时打开 userData 目录
    const openedDirs: string[] = [];
    const shownFiles: string[] = [];
    const missingRes = await openServiceLogWithDeps({
      resolveUserDataDir: () => userDataDir,
      resolveLogPath: () => logFile,
      showItemInFolder: (target) => { shownFiles.push(target); },
      openPath: async (dir) => { openedDirs.push(dir); return ''; },
    });
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.existed, false);
    assert.equal(missingRes.path, await realpath(userDataDir));
    assert.deepEqual(openedDirs, [await realpath(userDataDir)]);
    assert.equal(shownFiles.length, 0);

    // 2) 日志文件为符号链接时拒绝打开
    await symlink(externalFile, logFile);
    const symlinkRes = await openServiceLogWithDeps({
      resolveUserDataDir: () => userDataDir,
      resolveLogPath: () => logFile,
      showItemInFolder: (target) => { shownFiles.push(target); },
      openPath: async () => '',
    });
    assert.equal(symlinkRes.ok, false);
    assert.equal(symlinkRes.existed, false);
    assert.match(symlinkRes.error ?? '', /普通文件/u);
    assert.equal(shownFiles.length, 0);
    await rm(logFile, { force: true });

    // 3) 日志文件为普通文件时调用 showItemInFolder
    await writeFile(logFile, '2026-12-23T00:00:00.000Z ready\n', 'utf8');
    const existedRes = await openServiceLogWithDeps({
      resolveUserDataDir: () => userDataDir,
      resolveLogPath: () => logFile,
      showItemInFolder: (target) => { shownFiles.push(target); },
      openPath: async () => '',
    });
    assert.equal(existedRes.ok, true);
    assert.equal(existedRes.existed, true);
    assert.equal(existedRes.path, path.resolve(logFile));
    assert.deepEqual(shownFiles, [path.resolve(logFile)]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('restartWorkspaceServiceWithDeps 完整执行安全清理、重启握手、上下文刷新与 service-ready 通知，并处理拒绝/失败分支', async () => {
  const { restartWorkspaceServiceWithDeps } = await loadMainExportsWithElectronMock();
  const prior = makeFakeStatus({ pid: 1001, instanceId: 'old-inst' });
  const fresh = makeFakeStatus({ pid: 2002, instanceId: 'new-inst' });
  const steps: string[] = [];
  const notified: string[] = [];

  const okRes = await restartWorkspaceServiceWithDeps({
    endpoint: () => '/private/tmp/sm-test/w.sock',
    requestStatus: async () => {
      steps.push('requestStatus');
      return prior;
    },
    recoverStaleEndpoint: async (opts) => {
      steps.push(`recover:${opts.endpoint}:${opts.status?.pid ?? 'none'}`);
      return true;
    },
    ensureReady: async () => {
      steps.push('ensureReady');
      return fresh;
    },
    measureStatus: async () => {
      steps.push('measureStatus');
      return { ...fresh, latencyMs: 7 };
    },
    refreshWorkspaceContext: async () => {
      steps.push('refreshContext');
      return { workspaceId: 'ws-demo-01' };
    },
    notifyServiceReady: (workspaceId) => {
      steps.push(`notify:${workspaceId}`);
      notified.push(workspaceId);
    },
    log: () => {},
  });

  assert.equal(okRes.ok, true);
  assert.equal(okRes.status?.instanceId, 'new-inst');
  assert.equal(okRes.status?.latencyMs, 7);
  assert.deepEqual(notified, ['ws-demo-01']);
  assert.deepEqual(steps, [
    'requestStatus',
    'recover:/private/tmp/sm-test/w.sock:1001',
    'ensureReady',
    'measureStatus',
    'refreshContext',
    'notify:ws-demo-01',
  ]);

  // 清理被安全拒绝时绝不启动第二个服务或广播 service-ready
  let startedAfterDeny = false;
  let notifiedAfterDeny = false;
  const deniedRes = await restartWorkspaceServiceWithDeps({
    endpoint: () => '/private/tmp/sm-test/w.sock',
    requestStatus: async () => prior,
    recoverStaleEndpoint: async () => false,
    ensureReady: async () => { startedAfterDeny = true; return fresh; },
    refreshWorkspaceContext: async () => ({ workspaceId: 'ws-demo-01' }),
    notifyServiceReady: () => { notifiedAfterDeny = true; },
    log: () => {},
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.status, null);
  assert.match(deniedRes.error ?? '', /未能安全停止/u);
  assert.equal(startedAfterDeny, false);
  assert.equal(notifiedAfterDeny, false);

  // 拉起服务抛错时返回 { ok: false, status: null, error }
  const errRes = await restartWorkspaceServiceWithDeps({
    endpoint: () => '/private/tmp/sm-test/w.sock',
    requestStatus: async () => { throw new Error('service down'); },
    recoverStaleEndpoint: async () => true,
    ensureReady: async () => { throw new Error('握手超时'); },
    refreshWorkspaceContext: async () => ({ workspaceId: 'ws-demo-01' }),
    log: () => {},
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.status, null);
  assert.match(errRes.error ?? '', /握手超时/u);
});

test('preload.cjs 暴露全部新增与扩展设置 IPC，main.ts 正确注册通道并接入导出默认目录与单项目设置', async () => {
  const { api, invocations } = loadPreloadApi();

  assert.equal(typeof api.openDataDirectory, 'function');
  assert.equal(typeof api.openServiceLog, 'function');
  assert.equal(typeof api.restartWorkspaceService, 'function');
  assert.equal(typeof api.getServiceStatus, 'function');
  assert.equal(typeof api.getAppPreferences, 'function');
  assert.equal(typeof api.setAppPreferences, 'function');
  assert.equal(typeof api.getWorkspaceSettings, 'function');
  assert.equal(typeof api.saveWorkspaceSettings, 'function');

  await api.openDataDirectory();
  await api.openServiceLog();
  await api.restartWorkspaceService();
  await api.getWorkspaceSettings();
  await api.getWorkspaceSettings('ws-project-b');
  await api.saveWorkspaceSettings({ settings: { network: { allowedOrigins: ['https://example.com'] } }, expectedVersion: 2 }, 'ws-project-b', { allowInactive: true });

  assert.deepEqual(invocations.map((item) => item.channel), [
    'd15:open-data-dir',
    'd15:open-service-log',
    'd15:restart-service',
    'd15:settings-get',
    'd15:settings-get',
    'd15:settings-save',
  ]);
  assert.deepEqual(invocations[4]?.args, ['ws-project-b']);
  assert.deepEqual(invocations[5]?.args, [
    { settings: { network: { allowedOrigins: ['https://example.com'] } }, expectedVersion: 2 },
    'ws-project-b',
    { allowInactive: true },
  ]);

  const mainSource = readFileSync(path.resolve('src/desktop/main.ts'), 'utf8');
  assert.match(mainSource, /ipcMain\.handle\('d15:open-data-dir'/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:open-service-log'/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:restart-service'/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:service-status'[\s\S]*?measureServiceStatus\(\)/u);
  assert.match(mainSource, /registerD14Handler\('d14:export-prototype'[\s\S]*?resolveExportDefaultPath\(/u);
  assert.match(mainSource, /registerD14Handler\('d14:export-workspace'[\s\S]*?resolveExportDefaultPath\(/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:restart-service'[\s\S]*?recoverStaleWorkspaceServiceEndpoint[\s\S]*?ensureWorkspaceServiceReady[\s\S]*?requestWorkspaceContext[\s\S]*?d05:product-preview-signal[\s\S]*?type:\s*'service-ready'/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:settings-get', async \(event, rawWorkspaceId\?: unknown\)/u);
  assert.match(mainSource, /ipcMain\.handle\('d15:settings-save', async \(event, input, expectedWorkspaceId, rawOptions\)/u);
});

test('Agent 启动就绪判定与 d18:* 绑定 IPC 通道完整贯通', async () => {
  const { evaluateAgentLaunchReadiness } = await loadMainExportsWithElectronMock();
  const { api, invocations } = loadPreloadApi();

  assert.equal(typeof api.listAgentBindings, 'function');
  assert.equal(typeof api.syncAllAgentBindings, 'function');
  assert.equal(typeof api.bindAgent, 'function');
  assert.equal(typeof api.unbindAgent, 'function');
  assert.equal(typeof api.checkAgentLaunchReadiness, 'function');
  assert.equal(typeof api.onAgentBindingsChanged, 'function');

  await api.listAgentBindings();
  await api.syncAllAgentBindings();
  await api.bindAgent('codex');
  await api.unbindAgent('codex');
  await api.checkAgentLaunchReadiness('claude-code');

  assert.deepEqual(invocations.map((item) => item.channel), [
    'd18:list-agent-bindings',
    'd18:sync-all-agents',
    'd18:bind-agent',
    'd18:unbind-agent',
    'd18:check-agent-launch-readiness',
  ]);
  assert.deepEqual(invocations[4]?.args, ['claude-code']);

  const baseAgent = {
    agent: 'codex' as const,
    label: 'Codex',
    installed: false,
    executableAvailable: false,
    command: null,
    discoveryMessage: '未找到 codex',
    status: 'not_installed' as const,
    mcpState: 'unbound' as const,
    skillState: 'unbound' as const,
    anchorState: 'unbound' as const,
    mcpPath: '/tmp/.codex/config.toml',
    skillLinkPath: '/tmp/.codex/skills/stonemark-ui-workflow',
    canonicalSkillPath: '/tmp/.agents/skills/stonemark-ui-workflow/SKILL.md',
    anchorPath: '/tmp/.codex/AGENTS.md',
    userUnbound: false,
    lastSyncedAt: null,
    message: '未检测到本机安装该 Agent',
  };
  const emptyOverview = {
    agents: [baseAgent],
    summary: {
      total: 1,
      installedCount: 0,
      executableCount: 0,
      boundCount: 0,
      outdatedCount: 0,
      anyInstalled: false,
      anyExecutable: false,
      anyBound: false,
      canonicalSkillDir: '/tmp/.agents/skills/stonemark-ui-workflow',
      canonicalSkillPath: '/tmp/.agents/skills/stonemark-ui-workflow/SKILL.md',
      bundleVersion: 1,
    },
  };
  const noAgent = evaluateAgentLaunchReadiness(emptyOverview, 'codex');
  assert.equal(noAgent.needsReminder, 'no_agent_found');

  const unboundOverview = {
    agents: [{ ...baseAgent, installed: true, executableAvailable: true, status: 'unbound' as const }],
    summary: { ...emptyOverview.summary, installedCount: 1, executableCount: 1, anyInstalled: true, anyExecutable: true },
  };
  assert.equal(evaluateAgentLaunchReadiness(unboundOverview, 'codex').needsReminder, 'target_not_bound');

  const boundOverview = {
    agents: [{ ...baseAgent, installed: true, executableAvailable: true, status: 'bound' as const, mcpState: 'bound' as const, skillState: 'bound' as const, anchorState: 'bound' as const }],
    summary: { ...emptyOverview.summary, installedCount: 1, executableCount: 1, boundCount: 1, anyInstalled: true, anyExecutable: true, anyBound: true },
  };
  assert.equal(evaluateAgentLaunchReadiness(boundOverview, 'codex').needsReminder, 'none');
});
