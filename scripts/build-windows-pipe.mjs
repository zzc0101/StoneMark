import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

if (process.platform !== 'win32') {
  console.log('非 Windows 平台跳过 .NET Framework 管道 helper 构建');
  process.exit(0);
}

const root = process.cwd();
const csc = path.join(process.env.SystemRoot ?? 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const source = path.resolve(root, 'src/workspace-service/pipe-helper.cs');
const out = path.resolve(root, 'dist/workspace-service');
const options = ['/nologo', '/target:exe'];
await mkdir(out, { recursive: true });

const helperFilePattern = /^[a-z0-9]+-pipe(?:\.current\.json|\.exe|-[a-f0-9]{16}-[a-f0-9]{64}\.exe)$/i;
for (const entry of await readdir(out, { withFileTypes: true })) {
  if (entry.isFile() && helperFilePattern.test(entry.name)
    && !entry.name.toLowerCase().startsWith('stonemark-')) {
    await rm(path.join(out, entry.name), { force: true });
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

const sourceSha256 = await sha256File(source);
const compilerSha256 = await sha256File(csc);
const inputFingerprint = createHash('sha256')
  .update(JSON.stringify({ sourceSha256, compilerSha256, options }))
  .digest('hex');
const pointerPath = path.join(out, 'stonemark-pipe.current.json');

try {
  const pointer = JSON.parse(await readFile(pointerPath, 'utf8'));
  if (pointer.format === 'stonemark-windows-pipe-helper' && pointer.version === 1
    && pointer.inputFingerprint === inputFingerprint
    && typeof pointer.fileName === 'string' && typeof pointer.outputSha256 === 'string') {
    const cached = path.join(out, pointer.fileName);
    if (path.dirname(cached) === out && (await stat(cached)).isFile()
      && await sha256File(cached) === pointer.outputSha256) {
      console.log(`Windows 管道 helper 已命中内容缓存：${cached}`);
      process.exit(0);
    }
  }
} catch (error) {
  if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
}

const temporary = path.join(out, `stonemark-pipe-build-${process.pid}-${randomUUID()}.exe`);
const result = spawnSync(csc, [...options, `/out:${temporary}`, source], {
  encoding: 'utf8',
  windowsHide: true,
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) {
  await rm(temporary, { force: true }).catch(() => undefined);
  process.stderr.write(`无法启动 C# 编译器：${result.error.message}\n`);
  process.exit(1);
}
if (result.status !== 0) {
  await rm(temporary, { force: true }).catch(() => undefined);
  process.exit(result.status ?? 1);
}

const outputSha256 = await sha256File(temporary);
const fileName = `stonemark-pipe-${inputFingerprint.slice(0, 16)}-${outputSha256}.exe`;
const versionedPath = path.join(out, fileName);
try {
  await rename(temporary, versionedPath);
} catch (error) {
  if (error?.code !== 'EEXIST' && error?.code !== 'EPERM') throw error;
  if (await sha256File(versionedPath) !== outputSha256) throw new Error('现有版本化 helper 内容不匹配，已保留现有文件');
  await rm(temporary, { force: true });
}

const metadata = {
  format: 'stonemark-windows-pipe-helper',
  version: 1,
  inputFingerprint,
  sourceSha256,
  compilerSha256,
  options,
  outputSha256,
  fileName,
};
const pointerTemporary = `${pointerPath}.${process.pid}-${randomUUID()}.tmp`;
await writeFile(pointerTemporary, `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx' });
try {
  await rename(pointerTemporary, pointerPath);
} catch (error) {
  await rm(pointerTemporary, { force: true }).catch(() => undefined);
  throw error;
}
console.log(`已构建并登记版本化 Windows 管道 helper：${versionedPath}`);
