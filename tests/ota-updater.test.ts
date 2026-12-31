import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_APP_UPDATE_PREFERENCES,
  appUpdatePreferencesSchema,
  type AppUpdatePreferences,
  type UpdateSnapshot,
} from '../src/contracts/updater.js';
import { buildApplicationMenuTemplate } from '../src/desktop/app-menu.js';
import { checkUpdateInstallReadiness } from '../src/desktop/update-guard.js';
import {
  UpdateManager,
  assertSafeUpdateUrl,
  compareSemver,
  createElectronNetRequestFetch,
  isNewerVersion,
  parseMacUpdateManifest,
  readReleaseCapabilities,
  resolveInstallMode,
  selectMacDmgArtifact,
  type ElectronNetClientRequestLike,
  type ElectronNetIncomingMessageLike,
  type ElectronUpdaterAdapter,
  type UpdaterFetchFn,
} from '../src/desktop/updater.js';

function startMockServer(
  handler: (reqUrl: string, headers: Record<string, string | string[] | undefined>) => {
    status?: number;
    headers?: Record<string, string | undefined>;
    body: Buffer | string;
  },
): Promise<{ server: Server; baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const result = handler(req.url || '/', req.headers);
      const cleanHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(result.headers ?? {})) {
        if (typeof v === 'string') cleanHeaders[k] = v;
      }
      res.writeHead(result.status ?? 200, cleanHeaders);
      res.end(result.body);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('无法监听临时端口');
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('SemVer 版本比较与防降级校验正确处理正式版与预发布版', () => {
  assert.equal(compareSemver('0.2.0', '0.1.0') > 0, true);
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
  assert.equal(compareSemver('0.1.0', '0.2.0') < 0, true);
  assert.equal(compareSemver('0.2.0', '0.2.0-beta.1') > 0, true);
  assert.equal(compareSemver('0.2.0-beta.2', '0.2.0-beta.1') > 0, true);
  assert.equal(isNewerVersion('0.2.0', '0.1.0'), true);
  assert.equal(isNewerVersion('0.1.0', '0.1.0'), false);
  assert.equal(isNewerVersion('0.0.9', '0.1.0'), false);
});

test('更新偏好 Schema 与 URL 安全校验严格拒绝 HTTP、内嵌凭据与空自定义源', () => {
  assert.equal(assertSafeUpdateUrl('https://github.com/zzc0101/StoneMark', false).protocol, 'https:');
  assert.throws(() => assertSafeUpdateUrl('http://example.com/latest.yml', false), /仅支持 HTTPS/);
  assert.throws(() => assertSafeUpdateUrl('https://user:pass@example.com/latest.yml', false), /内嵌凭据/);
  assert.equal(assertSafeUpdateUrl('http://127.0.0.1:4567/latest-mac.yml', true).hostname, '127.0.0.1');

  assert.deepEqual(appUpdatePreferencesSchema.parse({}), DEFAULT_APP_UPDATE_PREFERENCES);
  assert.throws(() => appUpdatePreferencesSchema.parse({ source: 'custom', customFeedUrl: '' }), /必须填写 HTTPS/);
  assert.throws(() => appUpdatePreferencesSchema.parse({ source: 'custom', customFeedUrl: 'http://mirror.local' }), /HTTPS/);
  const validCustom = appUpdatePreferencesSchema.parse({
    source: 'custom',
    customFeedUrl: 'https://mirror.example.com/stonemark',
    channel: 'beta',
    autoCheckOnStartup: false,
    skippedVersion: 'v0.2.0',
  });
  assert.equal(validCustom.skippedVersion, '0.2.0');
  assert.equal(validCustom.channel, 'beta');
});

test('latest-mac.yml 解析并按 CPU 架构精确挑选 DMG 安装包', () => {
  const yaml = [
    'version: 0.2.0',
    'releaseDate: "2026-12-26T00:00:00.000Z"',
    'files:',
    '  - url: StoneMark-0.2.0-arm64.zip',
    '    sha512: zipArmHash==',
    '    size: 1000',
    '  - url: StoneMark-0.2.0-arm64.dmg',
    '    sha512: dmgArmHash==',
    '    size: 2048',
    '  - url: StoneMark-0.2.0-x64.dmg',
    '    sha512: dmgX64Hash==',
    '    size: 2096',
  ].join('\n');
  const manifest = parseMacUpdateManifest(yaml);
  assert.equal(manifest.version, '0.2.0');
  assert.equal(selectMacDmgArtifact(manifest, 'arm64')?.url, 'StoneMark-0.2.0-arm64.dmg');
  assert.equal(selectMacDmgArtifact(manifest, 'x64')?.url, 'StoneMark-0.2.0-x64.dmg');
});

test('release-capabilities.json 决定 macOS 更新安装模式路由', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'stonemark-cap-'));
  try {
    // 缺省文件保守使用受控 DMG 模式
    assert.equal(resolveInstallMode('darwin', readReleaseCapabilities(tempDir, 'darwin')), 'macos_dmg_manual');
    assert.equal(resolveInstallMode('win32', readReleaseCapabilities(tempDir, 'win32')), 'windows_nsis');

    writeFileSync(path.join(tempDir, 'release-capabilities.json'), JSON.stringify({
      format: 'stonemark-release-capabilities',
      version: 1,
      platform: 'darwin',
      signed: true,
      notarized: true,
      macAutoUpdateCapable: true,
    }));
    const caps = readReleaseCapabilities(tempDir, 'darwin');
    assert.equal(caps.macAutoUpdateCapable, true);
    assert.equal(resolveInstallMode('darwin', caps), 'macos_auto');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('升级前空闲门禁拦截活动录制/导出/写入/评审批次/跨分页 AI 宿主，并放行空闲与离线服务', async () => {
  const blocked = await checkUpdateInstallReadiness({
    isRecordingActive: () => true,
    isReplayActive: () => false,
    isDeliveryActive: () => true,
    isComparisonActive: () => false,
    workspaceClient: {
      requestServiceStatus: async () => ({
        protocolVersion: 1,
        serviceVersion: '0.1.0',
        platform: 'darwin',
        ready: true,
        pid: 4321,
        instanceId: 'svc-1',
        dataDirectory: '/tmp',
        capabilities: [],
      }),
      listProjectWorkspaces: async () => [{ workspaceId: 'ws-1', name: '订单后台' }],
      requestWorkspaceContext: async () => ({ storage: { saving: true, activeAttemptId: 'att-1' } }),
      listAIHostRuns: async (_id, offset) => (offset === 0
        ? { items: [{ status: 'completed' }], nextOffset: 20 }
        : { items: [{ status: 'running' }], nextOffset: null }),
    },
  });
  assert.equal(blocked.ready, false);
  assert.deepEqual(
    blocked.blockers.map((b) => b.code),
    ['RECORDING_ACTIVE', 'DELIVERY_ACTIVE', 'WORKSPACE_SAVING', 'ACTIVE_REVIEW_ATTEMPT', 'ACTIVE_AI_HOST_RUN'],
  );

  // 服务未启动（ENOENT）视为安全空闲
  const offlineReady = await checkUpdateInstallReadiness({
    isRecordingActive: () => false,
    isReplayActive: () => false,
    isDeliveryActive: () => false,
    isComparisonActive: () => false,
    workspaceClient: {
      requestServiceStatus: async () => {
        throw Object.assign(new Error('connect ENOENT'), { connectionCode: 'ENOENT' });
      },
      listProjectWorkspaces: async () => [],
      requestWorkspaceContext: async () => ({}),
      listAIHostRuns: async () => ({ items: [], nextOffset: null }),
    },
  });
  assert.equal(offlineReady.ready, true);
  assert.equal(offlineReady.serviceRunning, false);
});

test('macOS 无证书全链路：检测、校验下载、门禁阻断与放行、打开 DMG 及重启收据核对', async () => {
  const dmgBytes = Buffer.from('StoneMark 0.2.0 mock dmg payload '.repeat(256));
  const validSha512 = createHash('sha512').update(dmgBytes).digest('base64');
  let serveCorrupted = false;

  const mockServer = await startMockServer((reqUrl) => {
    if (reqUrl === '/latest-mac.yml') {
      return {
        headers: { 'content-type': 'text/yaml' },
        body: [
          'version: 0.2.0',
          'releaseDate: "2026-12-26T08:00:00.000Z"',
          'releaseNotes: "新增 OTA 自动更新与安全门禁"',
          'files:',
          '  - url: StoneMark-0.2.0-arm64.dmg',
          `    sha512: ${validSha512}`,
          `    size: ${dmgBytes.byteLength}`,
        ].join('\n'),
      };
    }
    if (reqUrl === '/StoneMark-0.2.0-arm64.dmg') {
      const payload = serveCorrupted ? Buffer.from('tampered-bytes'.padEnd(dmgBytes.byteLength, '!')) : dmgBytes;
      return {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(payload.byteLength),
        },
        body: payload,
      };
    }
    return { status: 404, body: 'Not Found' };
  });

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'stonemark-ota-mac-'));
  const appRoot = path.join(tempRoot, 'app');
  const userDataDir = path.join(tempRoot, 'userData');
  mkdirSync(appRoot, { recursive: true });
  mkdirSync(userDataDir, { recursive: true });

  let prefs: AppUpdatePreferences = { ...DEFAULT_APP_UPDATE_PREFERENCES };
  let guardReady = false;
  let prepareCalled = false;
  let openedDmgPath = '';

  try {
    const createManager = (version: string) => new UpdateManager({
      currentVersion: version,
      platform: 'darwin',
      arch: 'arm64',
      appRoot,
      userDataDir,
      isPackaged: true,
      env: { STONEMARK_UPDATE_FEED_URL: mockServer.baseUrl },
      readPreferences: async () => prefs,
      savePreferences: async (patch) => {
        prefs = appUpdatePreferencesSchema.parse({ ...prefs, ...patch });
        return prefs;
      },
      checkReadiness: async () => (guardReady
        ? { ready: true, blockers: [], serviceRunning: false, servicePid: null, serviceStatus: null }
        : {
            ready: false,
            blockers: [{ code: 'RECORDING_ACTIVE', scope: 'desktop', message: '流程录制正在进行中' }],
            serviceRunning: true,
            servicePid: 99,
            serviceStatus: null,
          }),
      prepareBeforeInstall: async () => { prepareCalled = true; },
      openDownloadedInstaller: async (filePath) => { openedDmgPath = filePath; return ''; },
      openExternalUrl: async () => undefined,
      quitApplication: () => undefined,
    });

    const manager = createManager('0.1.0');
    const checked = await manager.checkForUpdates({ silent: false });
    assert.equal(checked.status, 'available');
    assert.equal(checked.available?.version, '0.2.0');
    assert.equal(checked.available?.releaseNotes, '新增 OTA 自动更新与安全门禁');

    // 1) SHA-512 篡改拦截并自动清理 .part 文件
    serveCorrupted = true;
    const corrupted = await manager.downloadUpdate();
    assert.equal(corrupted.status, 'error');
    assert.match(corrupted.error || '', /SHA-512/);
    assert.equal(existsSync(path.join(userDataDir, 'updates', 'StoneMark-0.2.0-arm64.dmg')), false);

    // 2) 正常下载并通过完整性校验
    serveCorrupted = false;
    const downloaded = await manager.downloadUpdate();
    assert.equal(downloaded.status, 'downloaded');
    assert.ok(downloaded.downloadedPath && existsSync(downloaded.downloadedPath));

    // 3) 门禁阻断时绝不触发停服或打开安装包
    const blocked = await manager.installUpdate();
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.blockers[0]?.code, 'RECORDING_ACTIVE');
    assert.equal(prepareCalled, false);
    assert.equal(openedDmgPath, '');

    // 4) 门禁放行后写收据、优雅停服并打开 DMG
    guardReady = true;
    const installing = await manager.installUpdate();
    assert.equal(installing.status, 'installing');
    assert.equal(installing.manualInstallOpened, true);
    assert.equal(prepareCalled, true);
    assert.equal(openedDmgPath, downloaded.downloadedPath);
    assert.equal(existsSync(path.join(userDataDir, 'updates', 'receipt.json')), true);

    // 5) 模拟重启进入新版本 0.2.0：核对收据成功并自动清理旧缓存 DMG
    const upgradedManager = createManager('0.2.0');
    const postUpgrade = await upgradedManager.initialize();
    assert.equal(postUpgrade.lastInstallNotice?.kind, 'upgraded');
    assert.equal(existsSync(path.join(userDataDir, 'updates', 'receipt.json')), false);
    assert.equal(existsSync(openedDmgPath), false);

    // 6) 跳过版本在静默检查时不再打扰，但手动检查仍显示
    const managerForSkip = createManager('0.1.0');
    await managerForSkip.skipVersion('0.2.0');
    const silentAfterSkip = await managerForSkip.checkForUpdates({ silent: true });
    assert.equal(silentAfterSkip.status, 'idle');
    const manualAfterSkip = await managerForSkip.checkForUpdates({ silent: false });
    assert.equal(manualAfterSkip.status, 'available');
  } finally {
    await mockServer.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Windows electron-updater 引擎配置受控、遵守空闲门禁并调用 quitAndInstall', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'stonemark-ota-win-'));
  const userDataDir = path.join(tempRoot, 'userData');
  mkdirSync(userDataDir, { recursive: true });

  const emitter = new EventEmitter();
  const captured: { feed: Record<string, unknown> | null; quitArgs: unknown[] | null } = {
    feed: null,
    quitArgs: null,
  };
  let prepareCalled = false;

  const fakeUpdater: ElectronUpdaterAdapter = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    allowPrerelease: false,
    channel: null,
    setFeedURL(options) { captured.feed = options; },
    async checkForUpdates() {
      emitter.emit('update-available', {
        version: '0.2.0',
        releaseDate: '2026-12-26T00:00:00.000Z',
        releaseNotes: 'Windows 差分更新测试',
        files: [{ url: 'StoneMark-0.2.0-Setup-x64.exe', size: 12345 }],
      });
    },
    async downloadUpdate() {
      emitter.emit('download-progress', { percent: 55.4, transferred: 6000, total: 12345, bytesPerSecond: 3000 });
      emitter.emit('update-downloaded', { downloadedFile: path.join(userDataDir, 'updates', 'setup.exe') });
    },
    quitAndInstall(...args) { captured.quitArgs = args; },
    on(event, listener) { emitter.on(event, listener); return this; },
    removeAllListeners(event) { emitter.removeAllListeners(event); return this; },
  };

  const snapshots: UpdateSnapshot[] = [];
  try {
    const manager = new UpdateManager({
      currentVersion: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      appRoot: tempRoot,
      userDataDir,
      isPackaged: true,
      readPreferences: async () => ({ ...DEFAULT_APP_UPDATE_PREFERENCES }),
      savePreferences: async (patch) => appUpdatePreferencesSchema.parse({ ...DEFAULT_APP_UPDATE_PREFERENCES, ...patch }),
      checkReadiness: async () => ({
        ready: true,
        blockers: [],
        serviceRunning: false,
        servicePid: null,
        serviceStatus: null,
      }),
      prepareBeforeInstall: async () => { prepareCalled = true; },
      openDownloadedInstaller: async () => '',
      openExternalUrl: async () => undefined,
      quitApplication: () => undefined,
      createAutoUpdater: async () => ({
        autoUpdater: fakeUpdater,
        createCancellationToken: () => ({ cancel: () => undefined }),
      }),
      onStateChange: (snap) => snapshots.push(snap),
    });

    const checked = await manager.checkForUpdates({ silent: false });
    assert.equal(checked.installMode, 'windows_nsis');
    assert.equal(checked.status, 'available');
    assert.equal(fakeUpdater.autoDownload, false);
    assert.equal(fakeUpdater.autoInstallOnAppQuit, false);
    assert.equal(fakeUpdater.allowDowngrade, false);
    assert.equal(captured.feed?.provider, 'github');

    const downloaded = await manager.downloadUpdate();
    assert.equal(downloaded.status, 'downloaded');
    assert.ok(snapshots.some((s) => s.status === 'downloading'));

    await manager.installUpdate();
    assert.equal(prepareCalled, true);
    assert.deepEqual(captured.quitArgs, [false, true]);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('原生菜单中英双平台包含「检查更新」入口，preload 暴露完整 OTA 接口', () => {
  let called = 0;
  for (const isMac of [true, false]) {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const menu = buildApplicationMenuTemplate(locale, {
        isMac,
        onCheckForUpdates: () => { called += 1; },
      });
      const sub = Array.isArray(menu[0]?.submenu) ? menu[0].submenu : [];
      const expectedLabel = locale === 'en-US' ? 'Check for Updates…' : '检查更新…';
      const item = sub.find((entry) => entry.label === expectedLabel);
      assert.ok(item?.click, `平台 isMac=${String(isMac)} 语言 ${locale} 应包含 ${expectedLabel}`);
      item.click!(undefined as never, undefined as never, undefined as never);
    }
  }
  assert.equal(called, 4);

  const preload = readFileSync('src/desktop/preload.cjs', 'utf8');
  for (const apiName of [
    'getAppVersion',
    'getUpdateState',
    'checkForUpdates',
    'downloadUpdate',
    'cancelUpdateDownload',
    'installUpdate',
    'quitForManualUpdate',
    'skipUpdateVersion',
    'openUpdateReleasePage',
    'onUpdateState',
  ]) {
    assert.ok(preload.includes(`${apiName}:`), `preload.cjs 应暴露 ${apiName}`);
  }

  const settingsSource = readFileSync('src/desktop/views/settings.js', 'utf8');
  assert.equal(settingsSource.includes('c-update-prefs'), false, '设置页关于卡片不应再渲染自动检查与高级更新源配置区');
  assert.equal(settingsSource.includes('c-update-mode-pill'), false, '设置页关于卡片不应再渲染更新模式标签');
  assert.equal(settingsSource.includes('macOS DMG 引导更新'), false, '设置页关于卡片不应再显示 macOS DMG 引导更新标签');
});

test('Electron net.request 适配器正确处理 manual 重定向且不触发 Redirect was cancelled，并支持跨域资产下载', async () => {
  const dmgBytes = Buffer.from('StoneMark 0.1.1 real redirect dmg payload '.repeat(128));
  const validSha512 = createHash('sha512').update(dmgBytes).digest('base64');
  const requestedUrls: string[] = [];

  // 模拟 Electron ClientRequest 在 redirect: 'manual' 未调用 followRedirect() 时会发出 Redirect was cancelled 错误事件
  const fakeNetRequestFetch: UpdaterFetchFn = createElectronNetRequestFetch((options) => {
    requestedUrls.push(options.url);
    const reqEmitter = new EventEmitter();
    const request: ElectronNetClientRequestLike = {
      setHeader() {},
      on(event: string, listener: (...args: any[]) => void) {
        reqEmitter.on(event, listener);
        return request;
      },
      followRedirect() {},
      abort() {
        queueMicrotask(() => reqEmitter.emit('abort'));
      },
      end() {
        queueMicrotask(() => {
          // 1) GitHub latest 跳转至具体 tag 目录（同源）
          if (options.url === 'https://github.com/zzc0101/StoneMark/releases/latest/download/latest-mac.yml') {
            reqEmitter.emit(
              'redirect',
              302,
              'GET',
              'https://github.com/zzc0101/StoneMark/releases/download/v0.1.1/latest-mac.yml',
              { location: ['https://github.com/zzc0101/StoneMark/releases/download/v0.1.1/latest-mac.yml'] },
            );
            // 复现 Electron 未同步 followRedirect 时随后抛出的错误
            reqEmitter.emit('error', new Error('Redirect was cancelled'));
            return;
          }
          // 2) GitHub tag 下载链接跳转至跨域对象存储签名地址
          if (options.url === 'https://github.com/zzc0101/StoneMark/releases/download/v0.1.1/latest-mac.yml') {
            reqEmitter.emit(
              'redirect',
              302,
              'GET',
              'https://release-assets.githubusercontent.com/github-production-release-asset/12345/uuid-manifest?sig=abc',
              {},
            );
            reqEmitter.emit('error', new Error('Redirect was cancelled'));
            return;
          }
          // 3) 跨域对象存储返回 latest-mac.yml 内容
          if (options.url === 'https://release-assets.githubusercontent.com/github-production-release-asset/12345/uuid-manifest?sig=abc') {
            const resEmitter = new EventEmitter();
            const incoming: ElectronNetIncomingMessageLike = {
              statusCode: 200,
              headers: { 'content-type': 'text/yaml' },
              on(event: string, listener: (...args: any[]) => void) {
                resEmitter.on(event, listener);
                return incoming;
              },
            };
            reqEmitter.emit('response', incoming);
            const yaml = [
              'version: 0.1.1',
              'releaseDate: "2026-12-31T06:38:14.526Z"',
              'files:',
              '  - url: StoneMark-0.1.1-arm64.dmg',
              `    sha512: ${validSha512}`,
              `    size: ${dmgBytes.byteLength}`,
            ].join('\n');
            queueMicrotask(() => {
              resEmitter.emit('data', Buffer.from(yaml, 'utf8'));
              resEmitter.emit('end');
            });
            return;
          }
          // 4) GitHub API 发布说明
          if (options.url === 'https://api.github.com/repos/zzc0101/StoneMark/releases/tags/v0.1.1') {
            const resEmitter = new EventEmitter();
            const incoming: ElectronNetIncomingMessageLike = {
              statusCode: 200,
              headers: { 'content-type': 'application/json' },
              on(event: string, listener: (...args: any[]) => void) {
                resEmitter.on(event, listener);
                return incoming;
              },
            };
            reqEmitter.emit('response', incoming);
            queueMicrotask(() => {
              resEmitter.emit('data', Buffer.from(JSON.stringify({ body: 'v0.1.1 中文更新日志' }), 'utf8'));
              resEmitter.emit('end');
            });
            return;
          }
          // 5) DMG 相对路径应基于同源 tag 地址拼接，而不是跨域 release-assets 域名
          if (options.url === 'https://github.com/zzc0101/StoneMark/releases/download/v0.1.1/StoneMark-0.1.1-arm64.dmg') {
            reqEmitter.emit(
              'redirect',
              302,
              'GET',
              'https://release-assets.githubusercontent.com/github-production-release-asset/12345/uuid-dmg?sig=def',
              {},
            );
            reqEmitter.emit('error', new Error('Redirect was cancelled'));
            return;
          }
          if (options.url === 'https://release-assets.githubusercontent.com/github-production-release-asset/12345/uuid-dmg?sig=def') {
            const resEmitter = new EventEmitter();
            const incoming: ElectronNetIncomingMessageLike = {
              statusCode: 200,
              headers: {
                'content-type': 'application/octet-stream',
                'content-length': String(dmgBytes.byteLength),
              },
              on(event: string, listener: (...args: any[]) => void) {
                resEmitter.on(event, listener);
                return incoming;
              },
            };
            reqEmitter.emit('response', incoming);
            queueMicrotask(() => {
              resEmitter.emit('data', dmgBytes.subarray(0, 1024));
              resEmitter.emit('data', dmgBytes.subarray(1024));
              resEmitter.emit('end');
            });
            return;
          }
          reqEmitter.emit('error', new Error(`未预期的请求 URL: ${options.url}`));
        });
      },
    };
    return request;
  });

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'stonemark-ota-redirect-'));
  const appRoot = path.join(tempRoot, 'app');
  const userDataDir = path.join(tempRoot, 'userData');
  mkdirSync(appRoot, { recursive: true });
  mkdirSync(userDataDir, { recursive: true });

  try {
    const manager = new UpdateManager({
      currentVersion: '0.1.0',
      platform: 'darwin',
      arch: 'arm64',
      appRoot,
      userDataDir,
      isPackaged: true,
      readPreferences: async () => ({ ...DEFAULT_APP_UPDATE_PREFERENCES }),
      savePreferences: async (patch) => appUpdatePreferencesSchema.parse({ ...DEFAULT_APP_UPDATE_PREFERENCES, ...patch }),
      checkReadiness: async () => ({
        ready: true,
        blockers: [],
        serviceRunning: false,
        servicePid: null,
        serviceStatus: null,
      }),
      prepareBeforeInstall: async () => undefined,
      openDownloadedInstaller: async () => '',
      openExternalUrl: async () => undefined,
      quitApplication: () => undefined,
      fetchFn: fakeNetRequestFetch,
    });

    const checked = await manager.checkForUpdates({ silent: false });
    assert.equal(checked.status, 'available');
    assert.equal(checked.available?.version, '0.1.1');
    assert.equal(checked.available?.releaseNotes, 'v0.1.1 中文更新日志');

    const downloaded = await manager.downloadUpdate();
    assert.equal(downloaded.status, 'downloaded');
    assert.ok(downloaded.downloadedPath && existsSync(downloaded.downloadedPath));
    assert.ok(
      requestedUrls.includes('https://github.com/zzc0101/StoneMark/releases/download/v0.1.1/StoneMark-0.1.1-arm64.dmg'),
      'DMG 下载地址应基于同源 tag 地址拼接',
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('HTTPS 降级重定向到 HTTP 在 Electron net.request 适配器下仍被安全拦截', async () => {
  const downgradeFetch: UpdaterFetchFn = createElectronNetRequestFetch((options) => {
    const reqEmitter = new EventEmitter();
    const request: ElectronNetClientRequestLike = {
      setHeader() {},
      on(event: string, listener: (...args: any[]) => void) {
        reqEmitter.on(event, listener);
        return request;
      },
      followRedirect() {},
      abort() {},
      end() {
        queueMicrotask(() => {
          reqEmitter.emit('redirect', 302, 'GET', 'http://insecure.example.com/latest-mac.yml', {});
        });
      },
    };
    return request;
  });

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'stonemark-ota-downgrade-'));
  try {
    const manager = new UpdateManager({
      currentVersion: '0.1.0',
      platform: 'darwin',
      arch: 'arm64',
      appRoot: tempRoot,
      userDataDir: tempRoot,
      isPackaged: true,
      readPreferences: async () => ({ ...DEFAULT_APP_UPDATE_PREFERENCES }),
      savePreferences: async (patch) => appUpdatePreferencesSchema.parse({ ...DEFAULT_APP_UPDATE_PREFERENCES, ...patch }),
      checkReadiness: async () => ({
        ready: true,
        blockers: [],
        serviceRunning: false,
        servicePid: null,
        serviceStatus: null,
      }),
      prepareBeforeInstall: async () => undefined,
      openDownloadedInstaller: async () => '',
      openExternalUrl: async () => undefined,
      quitApplication: () => undefined,
      fetchFn: downgradeFetch,
    });

    const checked = await manager.checkForUpdates({ silent: false });
    assert.equal(checked.status, 'error');
    assert.match(checked.error || '', /降级重定向/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
