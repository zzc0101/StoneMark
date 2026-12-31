import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { prepareUserDataPath, resolveUserDataPath } from '../src/desktop/user-data-path.js';
import { applicationVersion } from '../src/shared/app-version.js';

const require = createRequire(import.meta.url);
const upgradeGuard = require('../release/prepare-upgrade.cjs') as {
  parseWindowsCommandLine(value: string): string[];
  currentInstallProcesses(installRoot: string, helperPath: string, runPowerShell?: (file: string, args: string[], options: { encoding: string; [key: string]: unknown }) => string): Array<{ pid: number; parentPid: number; commandLine: string; kind: string; executablePath?: string }>;
  planOwnedServiceStop(processes: Array<{ pid: number; parentPid: number; commandLine: string; kind: string; executablePath?: string }>, maintenancePid: number,
    status: { pid: number; instanceId: string }, expectedEntry?: string, expectedHelper?: string): { kind: string; pid?: number; instanceId?: string; helperPids?: number[]; message?: string };
  resolveInstalledPipeHelper(installRoot: string): string;
  assertWorkspaceIdle(client: unknown, workspaceId: string): Promise<void>;
};

test('发行升级保留旧 userData，并支持标准参数两种形式', () => {
  const appData = path.join(os.tmpdir(), 'StoneMark User Data');
  assert.equal(resolveUserDataPath([], appData), path.join(appData, 'stonemark-d01'));
  assert.equal(resolveUserDataPath(['--d01-user-data=C:\\旧目录'], appData), path.resolve('C:\\旧目录'));
  assert.equal(resolveUserDataPath(['--user-data-dir=C:\\自定义目录'], appData), path.resolve('C:\\自定义目录'));
  assert.equal(resolveUserDataPath(['--user-data-dir', 'C:\\空 格目录'], appData), path.resolve('C:\\空 格目录'));
});

test('首次运行创建 userData，已有目录复用，普通文件路径给出中文错误', () => {
  const temporaryRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'stonemark-userdata-')));
  try {
    const appData = path.join(temporaryRoot, 'Roaming');
    const created = prepareUserDataPath([], appData);
    assert.equal(created, path.join(appData, 'stonemark-d01'));
    assert.equal(prepareUserDataPath([], appData), created);

    const conflict = path.join(temporaryRoot, 'existing-file');
    writeFileSync(conflict, '保留');
    assert.throws(() => prepareUserDataPath(['--user-data-dir', conflict], appData), /无法准备应用资料目录/);
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('发行配置固定 appId、per-user NSIS 与 Mac 最低系统版本', () => {
  const previousApp = process.env.STONEMARK_D16_APP_DIR;
  const previousOutput = process.env.STONEMARK_D16_OUTPUT_DIR;
  const previousIdentity = process.env.STONEMARK_MAC_SIGN_IDENTITY;
  const previousCscLink = process.env.CSC_LINK;
  const previousCscFile = process.env.CSC_FILE;
  const previousCscName = process.env.CSC_NAME;
  const previousTarget = process.env.STONEMARK_D16_TARGET;
  process.env.STONEMARK_D16_APP_DIR = path.resolve('.artifacts/d16/test-app');
  process.env.STONEMARK_D16_OUTPUT_DIR = path.resolve('.artifacts/d16/test-output');
  process.env.STONEMARK_D16_TARGET = 'windows';
  delete process.env.STONEMARK_MAC_SIGN_IDENTITY;
  delete process.env.CSC_LINK;
  delete process.env.CSC_FILE;
  delete process.env.CSC_NAME;
  try {
    const configPath = path.resolve('release/electron-builder.config.cjs');
    delete require.cache[configPath];
    const config = require(configPath);
    assert.equal(config.appId, 'com.stonemark.desktop');
    assert.equal(config.productName, 'StoneMark');
    assert.equal(config.nsis.shortcutName, 'StoneMark');
    assert.equal(config.nsis.oneClick, false);
    assert.equal(config.nsis.perMachine, false);
    assert.equal(config.nsis.allowElevation, false);
    assert.equal(config.nsis.deleteAppDataOnUninstall, false);
    assert.deepEqual(config.mac.target, [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ]);
    assert.equal(config.mac.minimumSystemVersion, '13.0');
    assert.equal(typeof config.afterPack, 'string');
    assert.equal(typeof config.afterSign, 'string');
  } finally {
    if (previousApp === undefined) delete process.env.STONEMARK_D16_APP_DIR;
    else process.env.STONEMARK_D16_APP_DIR = previousApp;
    if (previousOutput === undefined) delete process.env.STONEMARK_D16_OUTPUT_DIR;
    else process.env.STONEMARK_D16_OUTPUT_DIR = previousOutput;
    if (previousIdentity === undefined) delete process.env.STONEMARK_MAC_SIGN_IDENTITY;
    else process.env.STONEMARK_MAC_SIGN_IDENTITY = previousIdentity;
    if (previousCscLink === undefined) delete process.env.CSC_LINK;
    else process.env.CSC_LINK = previousCscLink;
    if (previousCscFile === undefined) delete process.env.CSC_FILE;
    else process.env.CSC_FILE = previousCscFile;
    if (previousCscName === undefined) delete process.env.CSC_NAME;
    else process.env.CSC_NAME = previousCscName;
    if (previousTarget === undefined) delete process.env.STONEMARK_D16_TARGET;
    else process.env.STONEMARK_D16_TARGET = previousTarget;
  }
});

test('electron-builder 26.18.0 实际 schema 接受发行配置', async () => {
  const previousApp = process.env.STONEMARK_D16_APP_DIR;
  const previousOutput = process.env.STONEMARK_D16_OUTPUT_DIR;
  const previousIdentity = process.env.STONEMARK_MAC_SIGN_IDENTITY;
  const previousAuto = process.env.CSC_IDENTITY_AUTO_DISCOVERY;
  const previousTarget = process.env.STONEMARK_D16_TARGET;
  const previousAllowUnnotarized = process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED;
  process.env.STONEMARK_D16_APP_DIR = path.resolve('.artifacts/d16/test-app');
  process.env.STONEMARK_D16_OUTPUT_DIR = path.resolve('.artifacts/d16/test-output');
  delete process.env.STONEMARK_MAC_SIGN_IDENTITY;
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  process.env.STONEMARK_D16_TARGET = 'windows';
  delete process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED;
  try {
    const { validateConfiguration } = require('app-builder-lib/out/util/config/config.js');
    const configPath = path.resolve('release/electron-builder.config.cjs');
    delete require.cache[configPath];
    await validateConfiguration(require(configPath), { isEnabled: false, add: () => undefined });
    process.env.STONEMARK_D16_TARGET = 'mac';
    delete require.cache[configPath];
    await validateConfiguration(require(configPath), { isEnabled: false, add: () => undefined });
  } finally {
    if (previousApp === undefined) delete process.env.STONEMARK_D16_APP_DIR;
    else process.env.STONEMARK_D16_APP_DIR = previousApp;
    if (previousOutput === undefined) delete process.env.STONEMARK_D16_OUTPUT_DIR;
    else process.env.STONEMARK_D16_OUTPUT_DIR = previousOutput;
    if (previousIdentity === undefined) delete process.env.STONEMARK_MAC_SIGN_IDENTITY;
    else process.env.STONEMARK_MAC_SIGN_IDENTITY = previousIdentity;
    if (previousAuto === undefined) delete process.env.CSC_IDENTITY_AUTO_DISCOVERY;
    else process.env.CSC_IDENTITY_AUTO_DISCOVERY = previousAuto;
    if (previousTarget === undefined) delete process.env.STONEMARK_D16_TARGET;
    else process.env.STONEMARK_D16_TARGET = previousTarget;
    if (previousAllowUnnotarized === undefined) delete process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED;
    else process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED = previousAllowUnnotarized;
  }
});

test('Windows 目标忽略未配公证的 Mac 身份环境', () => {
  const names = ['STONEMARK_D16_APP_DIR', 'STONEMARK_D16_OUTPUT_DIR', 'STONEMARK_D16_TARGET', 'STONEMARK_MAC_SIGN_IDENTITY',
    'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD',
    'APPLE_TEAM_ID', 'APPLE_KEYCHAIN', 'APPLE_KEYCHAIN_PROFILE'];
  const previous = new Map(names.map(name => [name, process.env[name]]));
  process.env.STONEMARK_D16_APP_DIR = path.resolve('.artifacts/d16/test-app');
  process.env.STONEMARK_D16_OUTPUT_DIR = path.resolve('.artifacts/d16/test-output');
  process.env.STONEMARK_D16_TARGET = 'windows';
  process.env.STONEMARK_MAC_SIGN_IDENTITY = '仅用于测试的签名身份';
  for (const name of names.slice(4)) delete process.env[name];
  try {
    const configPath = path.resolve('release/electron-builder.config.cjs');
    delete require.cache[configPath];
    const config = require(configPath);
    assert.equal(config.mac.identity, null);
    assert.equal(config.mac.notarize, false);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('Mac 源树暂存器生成独立 app 布局并携带完整依赖与静态资源', async () => {
  const temporaryRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'stonemark-app-stage-')));
  const appDirectory = path.join(temporaryRoot, '输出目录', 'app');
  const assetFiles = [
    'preload.cjs', 'preview-input.cjs', 'present-overlay-preload.cjs', 'present-overlay.html', 'shell.html', 'renderer.js', 'review-editor.js',
    'feedback-panel.js', 'handoff-panel.js', 'delivery-panel.js', 'ai-host-panel.js',
    'replay-panel.js', 'flow-panel.js', 'verification-panel.js', 'settings-panel.js',
    'styles/app.css', 'styles/workbench.css', 'styles/present-overlay.css', 'ui/dom.js', 'ui/components.js', 'ui/icons.js',
    'views/workbench.js', 'views/annotate.js', 'views/present.js', 'views/present-overlay.js', 'views/states.js',
  ];
  const packageMetadata = JSON.parse(readFileSync('package.json', 'utf8'));
  try {
    const makeFile = (relativePath: string, contents = 'fixture') => {
      const target = path.join(temporaryRoot, relativePath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, contents);
    };
    makeFile('dist/desktop/main.js');
    makeFile('samples/orders-r17/index.html');
    makeFile('samples/orders-r18/index.html');
    makeFile('assets/branding/stonemark-icon.png');
    makeFile('assets/runtimes/v24.22.3/manifest.json');
    for (const file of assetFiles) makeFile(path.join('src/desktop', file));
    for (const dependency of ['@modelcontextprotocol/server', 'electron-updater', 'zod', 'yauzl', 'yazl', 'buffer-crc32', 'pend']) {
      makeFile(path.join('node_modules', dependency, 'index.js'));
    }
    makeFile('node_modules/electron-updater/package.json', JSON.stringify({
      name: 'electron-updater',
      version: '6.8.11',
      dependencies: { 'js-yaml': '^4.1.0' },
    }));
    makeFile('node_modules/js-yaml/index.js', 'fixture-transitive');
    makeFile('package.json', JSON.stringify(packageMetadata));

    const { prepareAppDirectory } = await import('../scripts/prepare-app-directory.mjs');
    await prepareAppDirectory(temporaryRoot, appDirectory);

    const staged = JSON.parse(readFileSync(path.join(appDirectory, 'package.json'), 'utf8'));
    assert.equal(staged.name, packageMetadata.name);
    assert.equal(staged.version, packageMetadata.version);
    assert.equal(staged.main, 'dist/desktop/main.js');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/settings-panel.js'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/delivery-panel.js'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/present-overlay.html'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/present-overlay-preload.cjs'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/styles/present-overlay.css'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/views/present-overlay.js'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/styles/app.css'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'src/desktop/ui/components.js'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'samples/orders-r17/index.html'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'node_modules/zod/index.js'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'node_modules/electron-updater/index.js'), 'utf8'), 'fixture');
    assert.equal(readFileSync(path.join(appDirectory, 'node_modules/js-yaml/index.js'), 'utf8'), 'fixture-transitive');
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('builder受控缓存给下载的CommonJS工具单独包作用域，不继承仓库ESM类型', async () => {
  const temporaryRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'stonemark-builder-cache-')));
  try {
    writeFileSync(path.join(temporaryRoot, 'package.json'), JSON.stringify({ type: 'module', private: true }));
    const cacheRoot = path.join(temporaryRoot, '.artifacts', 'd16', 'cache');
    mkdirSync(cacheRoot, { recursive: true });
    const { ensureBuilderCacheScope } = await import('../scripts/build-release.mjs');
    const scopePath = await ensureBuilderCacheScope(cacheRoot);
    assert.deepEqual(JSON.parse(readFileSync(scopePath, 'utf8')), { type: 'commonjs', private: true });

    const bundledTool = path.join(cacheRoot, 'icons@1.2.3', 'icons-bundle', 'icon-tool.js');
    mkdirSync(path.dirname(bundledTool), { recursive: true });
    writeFileSync(bundledTool, 'module.exports = { format: "commonjs" };');
    assert.deepEqual(createRequire(import.meta.url)(bundledTool), { format: 'commonjs' });
    assert.deepEqual(JSON.parse(readFileSync(path.join(temporaryRoot, 'package.json'), 'utf8')), { type: 'module', private: true });

    const invalidCacheRoot = path.join(temporaryRoot, 'invalid-cache');
    mkdirSync(invalidCacheRoot);
    writeFileSync(path.join(invalidCacheRoot, 'package.json'), JSON.stringify({ type: 'module' }));
    await assert.rejects(ensureBuilderCacheScope(invalidCacheRoot), /类型不兼容/);

  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('builder缓存拒绝预存目录联接', async t => {
  const temporaryRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'stonemark-builder-link-')));
  try {
    const cacheRoot = path.join(temporaryRoot, 'cache');
    const linkedCacheRoot = path.join(temporaryRoot, 'cache-link');
    mkdirSync(cacheRoot);
    try {
      symlinkSync(cacheRoot, linkedCacheRoot, 'junction');
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error.code === 'EPERM' || error.code === 'EACCES')) {
        t.skip('当前Windows环境不允许创建目录联接');
        return;
      }
      throw error;
    }
    const { ensureBuilderCacheScope } = await import('../scripts/build-release.mjs');
    await assert.rejects(ensureBuilderCacheScope(linkedCacheRoot), /普通目录/);
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('服务、MCP 与宿主握手共用实际 package 版本', () => {
  const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string };
  assert.equal(applicationVersion(), pkg.version);
});

test('升级守卫准确识别带中文空格路径的空闲 service，并排除维护进程', () => {
  const root = 'C:\\Users\\用户\\AppData\\Local\\Programs\\StoneMark Demo';
  const entry = path.win32.join(root, 'resources', 'app', 'dist', 'workspace-service', 'main.js');
  const helperPath = path.win32.join(root, 'resources', 'app', 'dist', 'workspace-service', `stonemark-pipe-${'a'.repeat(16)}-${'b'.repeat(64)}.exe`);
  const command = `"${path.win32.join(root, 'StoneMark.exe')}" "${entry}"`;
  assert.deepEqual(upgradeGuard.parseWindowsCommandLine(command), [path.win32.join(root, 'StoneMark.exe'), entry]);
  const plan = upgradeGuard.planOwnedServiceStop([
    { pid: 800, parentPid: 1, commandLine: command, kind: 'stonemark' },
    { pid: 801, parentPid: 800, commandLine: 'stonemark-pipe-helper.exe', executablePath: helperPath, kind: 'pipe-helper' },
    { pid: 802, parentPid: 1, commandLine: 'StoneMark.exe prepare-upgrade.cjs', kind: 'stonemark' },
  ], 802, { pid: 800, instanceId: 'service-1' }, entry, helperPath);
  assert.deepEqual(plan, { kind: 'service', pid: 800, instanceId: 'service-1', helperPids: [801] });
});

test('PowerShell进程清单显式输出UTF-8，Node可核对中文空格的完整命令行', () => {
  const root = 'E:\\ai-tool\\StoneMark\\.artifacts\\d16\\安装 目录';
  const entry = path.win32.join(root, 'resources', 'app', 'dist', 'workspace-service', 'main.js');
  const executable = path.win32.join(root, 'StoneMark.exe');
  const helperPath = path.win32.join(root, 'resources', 'app', 'dist', 'workspace-service', `stonemark-pipe-${'c'.repeat(16)}-${'d'.repeat(64)}.exe`);
  const commandLine = `"${executable}" "${entry}"`;
  let powershellScript = '';
  const processes = upgradeGuard.currentInstallProcesses(root, helperPath, (_file, args, options) => {
    assert.equal(options.encoding, 'utf8');
    const encodedCommand = args[args.indexOf('-EncodedCommand') + 1];
    powershellScript = Buffer.from(encodedCommand, 'base64').toString('utf16le');
    return JSON.stringify([
      { pid: 3200, parentPid: 1, commandLine, executablePath: executable, kind: 'stonemark' },
      { pid: 9836, parentPid: 3200, commandLine: helperPath, executablePath: helperPath, kind: 'pipe-helper' },
    ]);
  });
  assert.match(powershellScript, /\[Console\]::OutputEncoding\s*=\s*\$utf8/u);
  assert.match(powershellScript, /\$OutputEncoding\s*=\s*\$utf8/u);
  assert.ok(powershellScript.indexOf('[Console]::OutputEncoding') < powershellScript.indexOf('ConvertTo-Json'));
  assert.deepEqual(upgradeGuard.parseWindowsCommandLine(processes[0].commandLine), [executable, entry]);
  const plan = upgradeGuard.planOwnedServiceStop(processes, 9999, { pid: 3200, instanceId: 'stonemark-3200' }, entry, helperPath);
  assert.deepEqual(plan, { kind: 'service', pid: 3200, instanceId: 'stonemark-3200', helperPids: [9836] });
});

test('升级守卫拒绝其它入口、GUI/MCP、未知进程和未归属 helper', () => {
  const root = 'C:\\Programs\\StoneMark';
  const exe = path.win32.join(root, 'StoneMark.exe');
  const expected = path.win32.join(root, 'resources', 'app', 'dist', 'workspace-service', 'main.js');
  const service = { pid: 50, parentPid: 1, commandLine: `"${exe}" "${expected}"`, kind: 'stonemark' };
  const helperPath = path.win32.join(root, 'resources', 'app', 'dist', 'workspace-service', 'stonemark-pipe.exe');
  const helper = { pid: 51, parentPid: 50, commandLine: 'stonemark-pipe.exe', executablePath: helperPath, kind: 'pipe-helper' };
  const status = { pid: 50, instanceId: 'svc' };
  assert.equal(upgradeGuard.planOwnedServiceStop([service, helper], 999, status, expected, helperPath).kind, 'service');
  assert.equal(upgradeGuard.planOwnedServiceStop([
    { ...service, commandLine: `"${exe}" "${path.win32.join(root, 'resources', 'app', 'dist', 'desktop', 'main.js')}"` }, helper,
  ], 999, status, expected, helperPath).kind, 'blocked');
  assert.equal(upgradeGuard.planOwnedServiceStop([service, helper, { pid: 52, parentPid: 1, commandLine: 'mcp-cli/main.js', kind: 'stonemark' }], 999, status, expected, helperPath).kind, 'blocked');
  assert.equal(upgradeGuard.planOwnedServiceStop([service, { ...helper, parentPid: 77 }], 999, status, expected, helperPath).kind, 'blocked');
  assert.equal(upgradeGuard.planOwnedServiceStop([service, { ...helper, executablePath: path.win32.join(root, 'other', 'stonemark-pipe.exe') }], 999, status, expected, helperPath).kind, 'blocked');
  assert.equal(upgradeGuard.planOwnedServiceStop([{ ...service, pid: 999 }], 999, status, expected, helperPath).kind, 'none');
});

test('升级脚本作为模块导入不会安装会触发进程退出的 watchdog', () => {
  const result = require('node:child_process').execFileSync(process.execPath, [
    '-e',
    "let calls=0; const original=global.setTimeout; global.setTimeout=(...args)=>{calls++; return original(...args)}; require('./release/prepare-upgrade.cjs'); process.stdout.write(String(calls));",
  ], { cwd: process.cwd(), encoding: 'utf8', windowsHide: true });
  assert.equal(result, '0');
});

test('升级守卫检查所有 AI 宿主分页，不能漏掉后续页中的活动任务', async () => {
  const offsets: number[] = [];
  const client = {
    requestWorkspaceContext: async () => ({ storage: { saving: false, activeAttemptId: null } }),
    listAIHostRuns: async (_workspaceId: string, offset: number) => {
      offsets.push(offset);
      if (offset === 0) return { items: [], nextOffset: 50 };
      return { items: [{ status: 'running' }], nextOffset: null };
    },
  };
  await assert.rejects(upgradeGuard.assertWorkspaceIdle(client, 'ws-1'), /活动 AI 宿主任务/);
  assert.deepEqual(offsets, [0, 50]);
});

test('升级守卫只接受旧安装中指针与哈希一致的管道 helper', () => {
  const temporaryRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'stonemark-upgrade-helper-')));
  try {
    const directory = path.join(temporaryRoot, 'resources', 'app', 'dist', 'workspace-service');
    mkdirSync(directory, { recursive: true });
    const fileName = `stonemark-pipe-${'a'.repeat(16)}-${'b'.repeat(64)}.exe`;
    const target = path.join(directory, fileName);
    const bytes = Buffer.from('被固定的旧 helper');
    writeFileSync(target, bytes);
    writeFileSync(path.join(directory, 'stonemark-pipe.current.json'), JSON.stringify({
      format: 'stonemark-windows-pipe-helper',
      version: 1,
      fileName,
      outputSha256: createHash('sha256').update(bytes).digest('hex'),
    }));
    assert.equal(upgradeGuard.resolveInstalledPipeHelper(temporaryRoot), target);
    writeFileSync(target, '已变更');
    assert.throws(() => upgradeGuard.resolveInstalledPipeHelper(temporaryRoot), /哈希不匹配/);
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('Mac 本地候选默认使用 ad-hoc 签名并支持按 --arch 选择架构', async () => {
  const { parseArguments, resolveMacArchOption } = await import('../scripts/build-release.mjs') as unknown as {
    parseArguments(args: string[]): { platform: string; appRoot: string; output: string; arch: string; help?: boolean };
    resolveMacArchOption(arch: string, hostArch?: string): { configArch: string; cliFlags: string[] };
  };
  assert.deepEqual(parseArguments(['--mac', '--arch', 'arm64', '--output', '.artifacts/d16/out']), {
    platform: 'mac',
    appRoot: '',
    output: '.artifacts/d16/out',
    arch: 'arm64',
  });
  assert.deepEqual(resolveMacArchOption(''), { configArch: 'both', cliFlags: ['--arm64', '--x64'] });
  assert.deepEqual(resolveMacArchOption('both'), { configArch: 'both', cliFlags: ['--arm64', '--x64'] });
  assert.deepEqual(resolveMacArchOption('arm64'), { configArch: 'arm64', cliFlags: ['--arm64'] });
  assert.deepEqual(resolveMacArchOption('x64'), { configArch: 'x64', cliFlags: ['--x64'] });
  assert.deepEqual(resolveMacArchOption('universal'), { configArch: 'universal', cliFlags: ['--universal'] });
  assert.deepEqual(resolveMacArchOption('current', 'arm64'), { configArch: 'arm64', cliFlags: ['--arm64'] });
  assert.deepEqual(resolveMacArchOption('current', 'x64'), { configArch: 'x64', cliFlags: ['--x64'] });
  assert.throws(() => resolveMacArchOption('ia32'), /仅支持/);

  const names = ['STONEMARK_D16_APP_DIR', 'STONEMARK_D16_OUTPUT_DIR', 'STONEMARK_D16_TARGET',
    'STONEMARK_D16_MAC_ARCH', 'STONEMARK_MAC_SIGN_IDENTITY'];
  const previous = new Map(names.map(name => [name, process.env[name]]));
  process.env.STONEMARK_D16_APP_DIR = path.resolve('.artifacts/d16/test-app');
  process.env.STONEMARK_D16_OUTPUT_DIR = path.resolve('.artifacts/d16/test-output');
  process.env.STONEMARK_D16_TARGET = 'mac';
  delete process.env.STONEMARK_MAC_SIGN_IDENTITY;
  delete process.env.STONEMARK_D16_MAC_ARCH;
  try {
    const configPath = path.resolve('release/electron-builder.config.cjs');
    delete require.cache[configPath];
    const defaultMacConfig = require(configPath);
    assert.equal(defaultMacConfig.mac.identity, '-');
    assert.equal(defaultMacConfig.mac.hardenedRuntime, false);
    assert.equal(defaultMacConfig.mac.notarize, false);
    assert.deepEqual(defaultMacConfig.mac.target, [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ]);

    process.env.STONEMARK_D16_MAC_ARCH = 'arm64';
    delete require.cache[configPath];
    const singleArchConfig = require(configPath);
    assert.deepEqual(singleArchConfig.mac.target, [
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['arm64'] },
    ]);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
