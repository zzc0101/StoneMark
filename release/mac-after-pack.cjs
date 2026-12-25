const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { chmod, readFile, readdir, rename, writeFile } = require('node:fs/promises');
const path = require('node:path');

async function sha256(filePath) {
  const hash = createHash('sha256');
  const { createReadStream } = require('node:fs');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function findRuntimeMetadata(directory, matches = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await findRuntimeMetadata(target, matches);
    else if (entry.isFile() && entry.name === 'metadata.json' && /darwin-(?:arm64|x64)$/.test(path.basename(directory))) matches.push(target);
  }
  return matches;
}

function runCodesign(binaryPath, identity) {
  const result = spawnSync('/usr/bin/codesign', [
    '--force', '--options', 'runtime', '--timestamp', '--entitlements',
    path.join(__dirname, 'entitlements.mac.plist'), '--sign', identity, binaryPath,
  ], { encoding: 'utf8', windowsHide: true, shell: false });
  if (result.error) throw new Error(`无法启动 codesign：${result.error.message}`);
  if (result.status !== 0) throw new Error(`Node 运行时签名失败：${(result.stderr || '').trim().slice(0, 500)}`);
  const verification = spawnSync('/usr/bin/codesign', ['--verify', '--strict', binaryPath], {
    encoding: 'utf8', windowsHide: true, shell: false,
  });
  if (verification.error || verification.status !== 0) {
    throw new Error(`Node 运行时签名校验失败：${(verification.stderr || verification.error?.message || '').trim().slice(0, 500)}`);
  }
}

module.exports = async context => {
  if (context.electronPlatformName !== 'darwin') return;
  const identity = process.env.STONEMARK_MAC_SIGN_IDENTITY || '';
  const hasFormalIdentity = Boolean(identity && identity !== '-');
  const hasApiNotary = Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER);
  const hasAppleIdNotary = Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID);
  const hasKeychainNotary = Boolean(process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE);
  const canNotarize = hasApiNotary || hasAppleIdNotary || hasKeychainNotary;
  const macAutoUpdateCapable = Boolean(hasFormalIdentity && canNotarize);
  const metadataFiles = await findRuntimeMetadata(context.appOutDir);
  if (metadataFiles.length !== 2) throw new Error(`Mac 应用必须包含 arm64/x64 两份 Node 元数据，当前找到 ${metadataFiles.length} 份`);

  for (const metadataPath of metadataFiles) {
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
    const runtimeDirectory = path.dirname(metadataPath);
    const nodePath = path.join(runtimeDirectory, metadata.nodeFile ?? 'node');
    const nodeHash = await sha256(nodePath);
    if (metadata.platform !== path.basename(runtimeDirectory) || metadata.version !== 'v24.22.3'
      || metadata.nodeSha256 !== nodeHash) {
      throw new Error(`Mac Node 运行时元数据与原始二进制不符：${metadataPath}`);
    }
    await chmod(nodePath, 0o755);
    if (!hasFormalIdentity) continue;

    runCodesign(nodePath, identity);
    metadata.nodeSha256 = await sha256(nodePath);
    metadata.codeSignature = '已在应用外层签名前签署';
    const temporary = `${metadataPath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, metadataPath);
  }

  // 在外层应用签名前写入平台更新能力声明，供运行时决定走 Squirrel.Mac 全自动替换还是受控 DMG 引导。
  const appResourcesDir = path.join(context.appOutDir, 'StoneMark.app', 'Contents', 'Resources', 'app');
  const capabilitiesPath = path.join(appResourcesDir, 'release-capabilities.json');
  const capabilitiesTemp = `${capabilitiesPath}.${process.pid}.tmp`;
  await writeFile(capabilitiesTemp, `${JSON.stringify({
    format: 'stonemark-release-capabilities',
    version: 1,
    platform: 'darwin',
    signed: hasFormalIdentity,
    notarized: macAutoUpdateCapable,
    macAutoUpdateCapable,
  }, null, 2)}\n`, { flag: 'wx' });
  await rename(capabilitiesTemp, capabilitiesPath);
};
