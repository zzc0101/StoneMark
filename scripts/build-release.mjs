import { cp, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { prepareAppDirectory } from './prepare-app-directory.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactsRoot = path.join(root, '.artifacts');
const d16Root = path.join(artifactsRoot, 'd16');
const defaultWindowsAppRoot = path.join(artifactsRoot, 'd01', 'package', 'StoneMark-win32-x64', 'resources', 'app');
const runtimeDependencies = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).dependencies;

export function parseArguments(args) {
  const options = { platform: '', appRoot: '', output: '', arch: '' };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--help' || token === '-h') return { ...options, help: true };
    if (token === '--windows' || token === '--mac') options.platform = token === '--windows' ? 'windows' : 'mac';
    else if (token === '--app-root' || token === '--output' || token === '--arch') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${token} 后需要一个${token === '--arch' ? '架构值' : '路径'}`);
      if (token === '--app-root') options.appRoot = value;
      else if (token === '--output') options.output = value;
      else options.arch = value;
      index += 1;
    } else throw new Error(`未知发行参数：${token}`);
  }
  return options;
}

export function resolveMacArchOption(arch, hostArch = process.arch) {
  const normalized = (arch || 'both').trim().toLowerCase();
  if (normalized === 'both') return { configArch: 'both', cliFlags: ['--arm64', '--x64'] };
  if (normalized === 'current') {
    const resolved = hostArch === 'arm64' ? 'arm64' : 'x64';
    return { configArch: resolved, cliFlags: [`--${resolved}`] };
  }
  if (normalized === 'arm64' || normalized === 'x64' || normalized === 'universal') {
    return { configArch: normalized, cliFlags: [`--${normalized}`] };
  }
  throw new Error(`--arch 仅支持 arm64、x64、universal、both 或 current，当前为：${arch}`);
}

function usage() {
  return [
    'StoneMark 安装包构建入口（只打包已编译的 app，不运行完整 build/package）',
    'Windows 当前候选（PowerShell）：',
    '  $env:STONEMARK_PACKAGE_ROOT = ".artifacts/d16/current-app"',
    '  npm.cmd run package:win',
    '  node scripts/build-release.mjs --windows --app-root ".artifacts/d16/current-app/StoneMark-win32-x64/resources/app" --output ".artifacts/d16/current-installer"',
    'Windows 旧版基线：node scripts/build-release.mjs --windows --app-root "<D15封存目录中的resources/app>" --output ".artifacts/d16/baseline-0.1.0"',
    'macOS 源树：',
    '  npm run build',
    '  node scripts/build-release.mjs --mac [--arch <arm64|x64|universal|both|current>] --output ".artifacts/d16/mac-candidate"',
    'macOS 也可通过 --app-root 从 .artifacts/d16 中的已打包 app 重新封装。',
    'macOS 必须在 macOS 主机运行；未指定正式签名身份时生成本地 ad-hoc 签名候选（未公证）。',
  ].join('\n');
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function sameFilesystemPath(left, right) {
  const normalize = value => path.resolve(value).replace(/^\\\\\?\\/, '');
  const normalizedLeft = normalize(left);
  const normalizedRight = normalize(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLocaleLowerCase('en-US') === normalizedRight.toLocaleLowerCase('en-US')
    : normalizedLeft === normalizedRight;
}

async function assertSafeDirectory(target, allowedRoot, allowMissing = false) {
  const absolute = path.resolve(target);
  const realAllowed = await realpath(allowedRoot);
  if (!isInside(realAllowed, absolute)) throw new Error(`发行目标必须位于 ${allowedRoot} 子目录：${absolute}`);
  const relative = path.relative(realAllowed, absolute);
  let cursor = realAllowed;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const info = await lstat(cursor);
      if (info.isSymbolicLink()) throw new Error(`发行路径不能经过符号链接或目录联接：${cursor}`);
      if (info.isDirectory()) {
        const actual = await realpath(cursor);
        if (!isInside(realAllowed, actual) && actual !== realAllowed) throw new Error(`发行路径真实位置越界：${cursor}`);
      } else if (cursor !== absolute) throw new Error(`发行路径祖先不是目录：${cursor}`);
    } catch (error) {
      if (!allowMissing || error?.code !== 'ENOENT') throw error;
    }
  }
  return absolute;
}

async function identityOfDirectory(target) {
  const info = await lstat(target, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`发行临时目标不是普通目录：${target}`);
  return { dev: info.dev, ino: info.ino };
}

async function removeOwnedDirectory(target, allowedRoot, identity) {
  try {
    const absolute = await assertSafeDirectory(target, allowedRoot);
    const actual = await lstat(absolute, { bigint: true });
    if (!actual.isDirectory() || actual.isSymbolicLink() || actual.dev !== identity.dev || actual.ino !== identity.ino) return;
    const realRoot = await realpath(allowedRoot);
    const realTarget = await realpath(absolute);
    if (!isInside(realRoot, realTarget)) return;
    const resolved = await lstat(realTarget, { bigint: true });
    if (!resolved.isDirectory() || resolved.isSymbolicLink() || resolved.dev !== identity.dev || resolved.ino !== identity.ino) return;
    await rm(realTarget, { recursive: true, force: true });
  } catch {
    // 路径或身份不能重新确认时保留目录供人工检查。
  }
}

async function run(command, args, env) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit', windowsHide: true, shell: false });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`electron-builder 退出，代码 ${String(code)}`)));
  });
}

export async function ensureBuilderCacheScope(cacheRoot) {
  const absoluteRoot = path.resolve(cacheRoot);
  const rootInfo = await lstat(absoluteRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || !sameFilesystemPath(await realpath(absoluteRoot), absoluteRoot)) {
    throw new Error('electron-builder 缓存根目录不是本应用创建的普通目录');
  }

  const packagePath = path.join(absoluteRoot, 'package.json');
  const validateExistingScope = async () => {
    const info = await lstat(packagePath);
    if (!info.isFile() || info.isSymbolicLink() || !sameFilesystemPath(await realpath(packagePath), packagePath)) {
      throw new Error('electron-builder 缓存 package.json 不是普通文件');
    }
    const metadata = JSON.parse(await readFile(packagePath, 'utf8'));
    if (metadata.type !== 'commonjs' || metadata.private !== true) {
      throw new Error('electron-builder 缓存 package.json 类型不兼容');
    }
  };

  try {
    await validateExistingScope();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    try {
      await writeFile(packagePath, '{"type":"commonjs","private":true}\n', { encoding: 'utf8', flag: 'wx' });
    } catch (writeError) {
      if (writeError?.code !== 'EEXIST') throw writeError;
    }
    await validateExistingScope();
  }
  return packagePath;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (!options.platform) throw new Error(`必须指定 --windows 或 --mac\n${usage()}`);
  if (options.platform === 'windows' && process.platform !== 'win32') throw new Error('Windows 安装包必须在 Windows 主机本机构建');
  if (options.platform === 'mac' && process.platform !== 'darwin') throw new Error('macOS 安装包必须在 macOS 主机本机构建；本仓库不把 Windows 交叉产物称作可用 Mac 包');
  if (options.platform === 'windows' && (process.env.CSC_LINK || process.env.CSC_FILE || process.env.CSC_NAME)) {
    throw new Error('当前 Windows 发行入口只生成未签名候选；请移除 CSC_* 签名变量，避免生成未验证的签名产物');
  }
  if (options.platform === 'windows' && options.arch) {
    throw new Error('Windows 构建仅支持默认 x64 架构，不支持 --arch 参数');
  }
  const macArch = options.platform === 'mac' ? resolveMacArchOption(options.arch) : null;
  const macSignIdentity = process.env.STONEMARK_MAC_SIGN_IDENTITY || '';
  const hasFormalMacIdentity = Boolean(macSignIdentity && macSignIdentity !== '-');
  if (options.platform === 'mac' && hasFormalMacIdentity
    && !(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER)
    && !(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID)
    && !(process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE)
    && process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED !== '1') {
    throw new Error('已指定 Mac 签名身份但缺少公证凭据；设置 STONEMARK_MAC_ALLOW_UNNOTARIZED=1 才能生成明确未公证候选');
  }

  const existingArtifacts = await lstat(artifactsRoot).catch(error => (error?.code === 'ENOENT' ? undefined : Promise.reject(error)));
  if (existingArtifacts) {
    if (existingArtifacts.isSymbolicLink() || !existingArtifacts.isDirectory()) throw new Error('发行根目录 .artifacts 不是安全目录');
  } else {
    await mkdir(artifactsRoot, { recursive: true });
  }
  await assertSafeDirectory(artifactsRoot, root, false);
  await assertSafeDirectory(d16Root, artifactsRoot, true);
  await mkdir(d16Root, { recursive: true });
  const d16Identity = await lstat(d16Root);
  if (d16Identity.isSymbolicLink() || !d16Identity.isDirectory()) throw new Error('D16 输出根目录不是安全目录');
  const selectedAppRoot = options.appRoot || (options.platform === 'windows' ? defaultWindowsAppRoot : '');

  const outputPath = await assertSafeDirectory(
    options.output || path.join(d16Root, `run-${Date.now()}-${randomUUID()}`),
    d16Root,
    true,
  );
  try {
    await lstat(outputPath);
    throw new Error(`发行输出目录已存在，为保护既有产物拒绝覆盖：${outputPath}`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  
  const stage = path.join(d16Root, `.stage-${randomUUID()}`);
  await mkdir(stage, { recursive: false });
  const stageIdentity = await identityOfDirectory(stage);
  let outputIdentity;
  try {
    const stagedApp = path.join(stage, 'app');
    if (selectedAppRoot) {
      const appRoot = await assertSafeDirectory(selectedAppRoot, artifactsRoot);
      const appRootInfo = await lstat(appRoot);
      if (!appRootInfo.isDirectory() || appRootInfo.isSymbolicLink()) throw new Error('输入应用目录必须是普通目录');
      const appMetadata = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8'));
      if (!appMetadata.name || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(appMetadata.version ?? '')) {
        throw new Error('已打包 app 缺少有效 name/version');
      }
      for (const dependency of Object.keys(runtimeDependencies)) await lstat(path.join(appRoot, 'node_modules', dependency));
      await cp(appRoot, stagedApp, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    } else {
      if (options.platform !== 'mac') throw new Error('Windows 构建需要通过 --app-root 指定已打包 app');
      await prepareAppDirectory(root, stagedApp);
    }
    const stagedPackagePath = path.join(stagedApp, 'package.json');
    const stagedPackage = JSON.parse(await readFile(stagedPackagePath, 'utf8'));
    await writeFile(stagedPackagePath, `${JSON.stringify({ ...stagedPackage, dependencies: runtimeDependencies }, null, 2)}\n`, { flag: 'w' });
    const cacheRoot = path.join(d16Root, 'cache');
    await assertSafeDirectory(cacheRoot, d16Root, true);
    await mkdir(cacheRoot, { recursive: true });
    await identityOfDirectory(cacheRoot);
    await ensureBuilderCacheScope(cacheRoot);
    await mkdir(outputPath, { recursive: false });
    outputIdentity = await identityOfDirectory(outputPath);
    const env = {
      ...process.env,
      STONEMARK_D16_APP_DIR: stagedApp,
      STONEMARK_D16_OUTPUT_DIR: outputPath,
      STONEMARK_D16_TARGET: options.platform,
      ...(macArch ? { STONEMARK_D16_MAC_ARCH: macArch.configArch } : {}),
      ELECTRON_BUILDER_CACHE: cacheRoot,
      CSC_IDENTITY_AUTO_DISCOVERY: options.platform === 'mac' && hasFormalMacIdentity ? 'true' : 'false',
    };
    const builder = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
    const args = options.platform === 'windows'
      ? [builder, '--config', path.join(root, 'release', 'electron-builder.config.cjs'), '--win', 'nsis', '--x64', '--publish', 'never']
      : [builder, '--config', path.join(root, 'release', 'electron-builder.config.cjs'), '--mac', 'dmg', 'zip', ...macArch.cliFlags, '--publish', 'never'];
    if (options.platform === 'mac' && !hasFormalMacIdentity) process.stdout.write('提示：未指定正式 Mac 签名身份，正在生成本地 ad-hoc 签名候选（未公证）。\n');
    if (options.platform === 'mac' && hasFormalMacIdentity && process.env.STONEMARK_MAC_ALLOW_UNNOTARIZED === '1'
      && !(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER)
      && !(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID)
      && !(process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE)) {
      process.stdout.write('提示：此 Mac 候选已签名但明确未公证。\n');
    }
    await run(process.execPath, args, env);
    process.stdout.write(`发行产物已生成：${outputPath}\n`);
  } catch (error) {
    if (outputIdentity) await removeOwnedDirectory(outputPath, d16Root, outputIdentity);
    throw error;
  } finally {
    await removeOwnedDirectory(stage, d16Root, stageIdentity);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
