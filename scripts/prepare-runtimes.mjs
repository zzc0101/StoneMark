import { createHash } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = 'v24.22.3';
const licenseSha256 = '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace';
const checksumFileSha256 = '06d17307d84ec057dd2783863f12cb228c9273f9424b330532e4e3699f5d47c9';
const platforms = [
  { key: 'win-x64', archive: `node-${version}-win-x64.zip`, sha256: 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f', prefix: `node-${version}-win-x64`, binary: 'node.exe', kind: 'zip', arch: 'x64', minimumOS: 'Windows 10 x64' },
  { key: 'darwin-arm64', archive: `node-${version}-darwin-arm64.tar.gz`, sha256: 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd', prefix: `node-${version}-darwin-arm64`, binary: 'bin/node', kind: 'tar.gz', arch: 'arm64', minimumOS: 'macOS 13.5 arm64' },
  { key: 'darwin-x64', archive: `node-${version}-darwin-x64.tar.gz`, sha256: '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7', prefix: `node-${version}-darwin-x64`, binary: 'bin/node', kind: 'tar.gz', arch: 'x64', minimumOS: 'macOS 13.5 x64' },
];
const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const cacheDir = path.resolve(option('--cache-dir') ?? path.join(root, '.artifacts/d14/runtime-cache'));
const outputDir = path.resolve(option('--output-dir') ?? path.join(root, 'assets/runtimes'));
const insideRoot = value => { const relative = path.relative(root, value); return relative && !relative.startsWith('..') && !path.isAbsolute(relative); };
if (!insideRoot(outputDir)) throw new Error('运行时输出目录必须位于仓库内');
await mkdir(cacheDir, { recursive: true });
await ensureDirectoryUnderRoot(root, outputDir);
const checksumPath = path.join(cacheDir, 'SHASUMS256.txt');
const licensePath = path.join(cacheDir, 'LICENSE');
await ensureDownload(checksumPath, 'https://nodejs.org/dist/v24.22.3/SHASUMS256.txt', 2 * 1024 * 1024);
await verifyHash(checksumPath, checksumFileSha256, '官方 SHASUMS256.txt');
await ensureDownload(licensePath, `https://raw.githubusercontent.com/nodejs/node/${version}/LICENSE`, 1024 * 1024);
await verifyHash(licensePath, licenseSha256, 'Node.js LICENSE');
const officialChecksums = await readFile(checksumPath, 'utf8');
for (const item of platforms) {
  const source = path.join(cacheDir, item.archive);
  const limit = 60 * 1024 * 1024;
  await ensureDownload(source, `https://nodejs.org/dist/v24.22.3/${item.archive}`, limit);
  await verifyHash(source, item.sha256, item.archive);
  const officialLine = officialChecksums.split(/\r?\n/).find(line => line.endsWith(` ${item.archive}`));
  if (!officialLine || !officialLine.toLowerCase().startsWith(item.sha256)) throw new Error(`官方校验清单未匹配 ${item.archive}`);
  await stageRuntime(item, source);
}
process.stdout.write(`Node.js ${version} 三平台运行资源准备完成：${outputDir}\n`);

async function stageRuntime(item, archivePath) {
  const scratch = await mkdtemp(path.join(outputDir, '.runtime-stage-'));
  try {
  const unpack = path.join(scratch, 'unpacked');
  const stage = path.join(scratch, 'stage');
  await mkdir(unpack);
  await mkdir(stage);
  const listArgs = item.kind === 'zip' ? ['-tf', archivePath] : ['-tzf', archivePath];
  const listing = execFileSync('tar', listArgs, { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const entries = listing.split(/\r?\n/).filter(Boolean);
  if (!entries.length || entries.some(entry => entry.includes('\\') || entry.split('/').some(part => part === '..'))) throw new Error(`${item.archive} 包含不安全归档路径`);
  if (!entries.every(entry => entry === item.prefix || entry.startsWith(`${item.prefix}/`))) throw new Error(`${item.archive} 路径前缀不符合预期`);
  const binaryArchivePath = `${item.prefix}/${item.binary}`;
  execFileSync('tar', item.kind === 'zip'
    ? ['-xf', archivePath, '-C', unpack, binaryArchivePath]
    : ['-xzf', archivePath, '-C', unpack, binaryArchivePath],
  { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const extractedBinary = path.join(unpack, item.prefix, ...item.binary.split('/'));
  const binaryInfo = await lstat(extractedBinary);
  if (!binaryInfo.isFile() || binaryInfo.isSymbolicLink()) throw new Error(`${item.archive} 未包含普通 Node.js 可执行文件`);
  const binaryBytes = await readFile(extractedBinary);
  verifyBinaryArchitecture(binaryBytes, item);
  const executable = path.join(stage, item.key === 'win-x64' ? 'node.exe' : 'node');
  await copyFile(extractedBinary, executable);
  await chmod(executable, 0o755);
  const stagedLicense = path.join(stage, 'LICENSE');
  await copyFile(licensePath, stagedLicense);
  await verifyHash(stagedLicense, licenseSha256, `${item.key} LICENSE`);
  let runtimeCheck = { executed: false, version: null, arch: item.arch };
  const canExecuteLocally = (item.key === 'win-x64' && process.platform === 'win32')
    || (process.platform === 'darwin' && item.key === `darwin-${process.arch}`);
  if (canExecuteLocally) {
    const actual = execFileSync(executable, ['-p', 'JSON.stringify({version:process.version,arch:process.arch})'], { encoding: 'utf8', windowsHide: true }).trim();
    const parsed = JSON.parse(actual);
    if (parsed.version !== version || parsed.arch !== item.arch) throw new Error(`Node.js 运行时自报版本/架构不匹配：${actual}`);
    runtimeCheck = { executed: true, version: parsed.version, arch: parsed.arch };
  }
  const metadata = {
    version,
    platform: item.key,
    officialUrl: `https://nodejs.org/dist/v24.22.3/${item.archive}`,
    archiveSha256: item.sha256,
    nodeFile: path.basename(executable),
    nodeSha256: createHash('sha256').update(binaryBytes).digest('hex'),
    nodeBytes: binaryBytes.byteLength,
    licenseSha256,
    minimumOS: item.minimumOS,
    architectureCheck: { method: item.key === 'win-x64' ? 'PE machine header' : 'Mach-O CPU type', verified: item.arch },
    runtimeCheck,
  };
  await writeFile(path.join(stage, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  const target = path.join(outputDir, version, item.key);
  await ensureDirectoryUnderRoot(outputDir, path.dirname(target));
  const backup = `${target}.old-${process.pid}-${Date.now()}`;
  const targetInfo = await lstat(target).catch(error => error?.code === 'ENOENT' ? undefined : Promise.reject(error));
  if (targetInfo?.isSymbolicLink()) throw new Error(`拒绝覆盖符号链接运行时目录：${target}`);
  if (targetInfo) {
    const existingMetadataPath = path.join(target, 'metadata.json');
    const existingMetadata = JSON.parse(await readFile(existingMetadataPath, 'utf8').catch(() => 'null'));
    if (!existingMetadata || existingMetadata.version !== version || existingMetadata.platform !== item.key || existingMetadata.archiveSha256 !== item.sha256) throw new Error(`拒绝覆盖未识别的运行时目录：${target}`);
    const realTarget = await realpath(target);
    assertInside(outputDir, realTarget);
    await rename(realTarget, backup);
  }
  try { await rename(stage, target); }
  catch (error) { if (targetInfo) await rename(backup, target).catch(() => undefined); throw error; }
  if (targetInfo) await safeRemoveDirectory(outputDir, backup);
  process.stdout.write(`${item.key} Node ${version} 已验证，SHA256 ${metadata.nodeSha256}\n`);
  } finally {
    await safeRemoveDirectory(outputDir, scratch).catch(() => undefined);
  }
}

function verifyBinaryArchitecture(bytes, item) {
  if (item.key === 'win-x64') {
    if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') throw new Error('Windows Node 文件缺少 PE 标头');
    const offset = bytes.readUInt32LE(0x3c);
    if (offset + 6 > bytes.length || bytes.toString('ascii', offset, offset + 4) !== 'PE\0\0' || bytes.readUInt16LE(offset + 4) !== 0x8664) throw new Error('Windows Node 实际架构不是 x64');
    return;
  }
  if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfeedfacf) throw new Error(`${item.key} Node 文件不是 64 位 Mach-O`);
  const cpuType = bytes.readUInt32LE(4);
  const expected = item.arch === 'arm64' ? 0x0100000c : 0x01000007;
  if (cpuType !== expected) throw new Error(`${item.key} Node Mach-O CPU 类型不匹配`);
}

async function ensureDownload(destination, url, maxBytes) {
  const existing = await stat(destination).catch(error => error?.code === 'ENOENT' ? undefined : Promise.reject(error));
  if (existing?.isFile() && existing.size > 0 && existing.size <= maxBytes) return;
  if (existing) await rm(destination, { force: true });
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
  const finalUrl = new URL(response.url);
  if (!response.ok || !['nodejs.org', 'raw.githubusercontent.com'].includes(finalUrl.hostname)) throw new Error(`无法从官方来源下载 ${path.basename(destination)}`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error(`${path.basename(destination)} 下载大小超过限制`);
  if (!response.body) throw new Error(`${path.basename(destination)} 下载响应没有内容`);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`${path.basename(destination)} 下载大小超过限制`);
    }
    chunks.push(Buffer.from(value));
  }
  const bytes = Buffer.concat(chunks, total);
  if (bytes.byteLength === 0) throw new Error(`${path.basename(destination)} 下载大小无效`);
  await writeFile(destination, bytes, { flag: 'wx' });
}

async function verifyHash(file, expected, label) {
  const bytes = await readFile(file);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) throw new Error(`${label} SHA256 不匹配：${actual}`);
}

async function ensureDirectoryUnderRoot(rootPath, targetPath) {
  const realRoot = await realpath(rootPath);
  const absolute = path.resolve(targetPath);
  assertInside(realRoot, absolute);
  const relative = path.relative(realRoot, absolute);
  let cursor = realRoot;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    await mkdir(cursor).catch(error => { if (error?.code !== 'EEXIST') throw error; });
    const info = await lstat(cursor);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`运行时目录必须是普通目录：${cursor}`);
    const actual = await realpath(cursor);
    assertInside(realRoot, actual);
    cursor = actual;
  }
  return cursor;
}

async function safeRemoveDirectory(rootPath, targetPath) {
  const realRoot = await realpath(rootPath);
  const absolute = path.resolve(targetPath);
  assertInside(realRoot, absolute);
  const info = await lstat(absolute).catch(error => error?.code === 'ENOENT' ? undefined : Promise.reject(error));
  if (!info) return;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`拒绝递归清理非普通目录：${absolute}`);
  const actual = await realpath(absolute);
  assertInside(realRoot, actual);
  await rm(actual, { recursive: true, force: true });
}

function assertInside(rootPath, targetPath) {
  const relative = path.relative(rootPath, targetPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    if (relative) throw new Error(`路径越出运行时资源目录：${targetPath}`);
  }
}
