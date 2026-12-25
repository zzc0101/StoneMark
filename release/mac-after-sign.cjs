const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createReadStream } = require('node:fs');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');

async function sha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function collectMetadata(directory, output = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await collectMetadata(target, output);
    else if (entry.isFile() && entry.name === 'metadata.json' && /darwin-(?:arm64|x64)$/.test(path.basename(directory))) output.push(target);
  }
  return output;
}

module.exports = async context => {
  if (context.electronPlatformName !== 'darwin') return;
  const metadataFiles = await collectMetadata(context.appOutDir);
  if (metadataFiles.length !== 2) throw new Error(`Mac 签名后应找到两份 Node 元数据，当前为 ${metadataFiles.length} 份`);
  for (const metadataPath of metadataFiles) {
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
    const binary = path.join(path.dirname(metadataPath), metadata.nodeFile ?? 'node');
    if (metadata.nodeSha256 !== await sha256(binary)) throw new Error(`Mac 签名流程改动了 Node 二进制但元数据未同步：${binary}`);
  }
  const identity = process.env.STONEMARK_MAC_SIGN_IDENTITY || '';
  const hasFormalIdentity = Boolean(identity && identity !== '-');
  const hasApiNotary = Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER);
  const hasAppleIdNotary = Boolean(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID);
  const hasKeychainNotary = Boolean(process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE);
  const expectedAutoUpdateCapable = Boolean(hasFormalIdentity && (hasApiNotary || hasAppleIdNotary || hasKeychainNotary));
  const capabilitiesPath = path.join(context.appOutDir, 'StoneMark.app', 'Contents', 'Resources', 'app', 'release-capabilities.json');
  const capabilities = JSON.parse(await readFile(capabilitiesPath, 'utf8'));
  if (capabilities.format !== 'stonemark-release-capabilities' || capabilities.version !== 1
    || capabilities.macAutoUpdateCapable !== expectedAutoUpdateCapable) {
    throw new Error(`Mac 应用更新能力标记与签名公证配置不符：${capabilitiesPath}`);
  }
  if (hasFormalIdentity) {
    const appPath = path.join(context.appOutDir, 'StoneMark.app');
    const result = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], {
      encoding: 'utf8', windowsHide: true, shell: false,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`Mac 应用外层签名验证失败：${(result.stderr || result.error?.message || '').trim().slice(0, 500)}`);
    }
  }
};
