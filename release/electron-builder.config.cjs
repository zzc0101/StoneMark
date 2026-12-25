const { existsSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const appDirectory = process.env.STONEMARK_D16_APP_DIR;
const outputDirectory = process.env.STONEMARK_D16_OUTPUT_DIR;

if (!appDirectory || !outputDirectory) {
  throw new Error('发行构建需要通过 scripts/build-release.mjs 提供应用和输出目录');
}

const macSignIdentity = process.env.STONEMARK_MAC_SIGN_IDENTITY || '';
const hasMacIdentity = Boolean(macSignIdentity && macSignIdentity !== '-');
const hasApiNotary = Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER);
const hasAppleIdNotary = Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID);
const hasKeychainNotary = Boolean(process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE);
const canNotarize = hasApiNotary || hasAppleIdNotary || hasKeychainNotary;
const target = process.env.STONEMARK_D16_TARGET;
const targetMac = target === 'mac';
const macArchEnv = (process.env.STONEMARK_D16_MAC_ARCH || '').trim().toLowerCase();
const macArchs = macArchEnv === 'arm64' || macArchEnv === 'x64' || macArchEnv === 'universal'
  ? [macArchEnv]
  : ['arm64', 'x64'];
const localElectronDist = path.join(root, 'node_modules', 'electron', 'dist');
const canReuseLocalMacElectron = targetMac
  && process.platform === 'darwin'
  && macArchs.length === 1
  && macArchs[0] === process.arch
  && existsSync(path.join(localElectronDist, 'Electron.app'));
if (target === 'windows' && (process.env.CSC_LINK || process.env.CSC_FILE || process.env.CSC_NAME)) {
  throw new Error('当前发行流程不支持 Windows 二进制签名，请清除 CSC_* 环境后生成未签名候选');
}
if (targetMac && hasMacIdentity && !canNotarize && process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED !== '1') {
  throw new Error('Mac 签名构建缺少公证凭据；仅在明确接受未公证候选时设置 STONEMARK_MAC_ALLOW_UNNOTARIZED=1');
}

module.exports = {
  appId: 'com.stonemark.desktop',
  productName: 'StoneMark',
  directories: {
    app: appDirectory,
    output: outputDirectory,
    buildResources: path.join(root, 'release'),
  },
  electronDist: process.platform === 'win32' ? localElectronDist : (canReuseLocalMacElectron ? localElectronDist : null),
  asar: false,
  npmRebuild: false,
  nodeGypRebuild: false,
  publish: [
    {
      provider: 'github',
      owner: process.env.STONEMARK_RELEASE_PUBLISH_OWNER || 'zzc0101',
      repo: process.env.STONEMARK_RELEASE_PUBLISH_REPO || 'StoneMark',
      releaseType: 'release',
    },
  ],
  files: ['**/*', 'node_modules/**/*'],
  afterPack: path.join(root, 'release', 'mac-after-pack.cjs'),
  afterSign: path.join(root, 'release', 'mac-after-sign.cjs'),
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: path.join(root, 'assets', 'branding', 'stonemark-icon.png'),
    requestedExecutionLevel: 'asInvoker',
    signAndEditExecutable: true,
    forceCodeSigning: false,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: false,
    runAfterFinish: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: '石标 StoneMark',
    include: path.join(root, 'release', 'installer.nsh'),
    artifactName: 'StoneMark-${version}-Setup-${arch}.${ext}',
  },
  mac: {
    target: [
      { target: 'dmg', arch: macArchs },
      { target: 'zip', arch: macArchs },
    ],
    artifactName: 'StoneMark-${version}-${arch}.${ext}',
    icon: path.join(root, 'assets', 'branding', 'stonemark-icon.png'),
    category: 'public.app-category.developer-tools',
    // Electron 44 及之后版本要求 macOS 13；随包 Node 原型运行时另需 13.5。
    minimumSystemVersion: '13.0',
    identity: targetMac ? (hasMacIdentity ? macSignIdentity : '-') : null,
    hardenedRuntime: targetMac && hasMacIdentity,
    notarize: targetMac && hasMacIdentity && canNotarize,
    entitlements: path.join(root, 'release', 'entitlements.mac.plist'),
    entitlementsInherit: path.join(root, 'release', 'entitlements.mac.plist'),
    signIgnore: ['assets/runtimes/v24.22.3/darwin-(arm64|x64)/node$'],
  },
};
