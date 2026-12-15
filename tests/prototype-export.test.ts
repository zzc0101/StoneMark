import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream, unlinkSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, chmod, stat, cp } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { ZipFile } from 'yazl';
import ts from 'typescript';
import { analyzeDependencies, assertTransferDestinationAllowed, createPrototypeBundle, CompletedTransferCache, D14OperationTracker, runRestoreAfterClose, TransferRequestCache, writePrototypeZip } from '../src/desktop/prototype-export.js';
import type { Project } from '../src/contracts/index.js';
import type { FrozenRevision } from '../src/contracts/revisions.js';

test('静态依赖诊断保留外网提示、忽略锚点与data URL并提示缺失资源', () => {
  const diagnostics = analyzeDependencies([
    { path: 'modules/home.html', bytes: Buffer.from('<img src="../images/missing.png"><a href="#top">回到顶部</a><img src="data:image/png;base64,AA=="><script src="https://cdn.example/app.js"></script>') },
  ]);
  assert.deepEqual(diagnostics.map(item => item.code), ['missing-resource', 'external-url']);
});

test('依赖预检覆盖 srcset、CSS import 和静态 JavaScript 引用', () => {
  const diagnostics = analyzeDependencies([
    { path: 'index.html', bytes: Buffer.from('<img srcset="small.png 1x, large.png 2x">') },
    { path: 'site.css', bytes: Buffer.from('@import "theme.css"; .hero { background: url("missing-bg.png") }') },
    { path: 'app.js', bytes: Buffer.from('fetch("/api/data.json"); import("./lazy.js"); fetch(`/remote/data`);') },
  ]);
  assert.deepEqual(diagnostics.map(item => item.message), [
    '固定修订中缺少本地资源：small.png',
    '固定修订中缺少本地资源：large.png',
    '固定修订中缺少本地资源：missing-bg.png',
    '固定修订中缺少本地资源：theme.css',
    '固定修订中缺少本地资源：api/data.json',
    '固定修订中缺少本地资源：lazy.js',
    '固定修订中缺少本地资源：remote/data',
  ]);
});

test('ZIP 保留 macOS 启动脚本的可执行位', async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'stonemark-prototype-mode-')));
  try {
    const archivePath = path.join(temporary, 'mode.zip');
    const bytes = Buffer.from('#!/bin/sh\n');
    await writePrototypeZip([{ path: '启动演示.command', bytes, sizeBytes: bytes.byteLength, mode: 0o100755 }], archivePath);
    const modes = await readZipEntries(archivePath);
    assert.equal(modes.get('启动演示.command')! & 0o777, 0o755);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('ZIP 输出已存在时拒绝覆盖且保留原内容', async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'stonemark-prototype-existing-')));
  try {
    const archivePath = path.join(temporary, 'existing.zip');
    const original = Buffer.from('用户原有文件');
    await writeFile(archivePath, original);
    await assert.rejects(writePrototypeZip([{ path: 'x.txt', bytes: Buffer.from('new'), sizeBytes: 3, mode: 0o100644 }], archivePath));
    assert.deepEqual(await readFile(archivePath), original);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('ZIP 冻结源缺失或哈希变化时拒绝，取消时保留已有目标', async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'stonemark-prototype-source-')));
  try {
    const output = path.join(temporary, 'existing.zip');
    const original = Buffer.from('原有归档');
    await writeFile(output, original);
    const missing = path.join(temporary, 'deleted-source.bin');
    await assert.rejects(writePrototypeZip([{ path: 'project/data.bin', sourcePath: missing, sizeBytes: 4, mode: 0o100644 }], output));
    const source = path.join(temporary, 'source.bin');
    const actual = Buffer.from('changed');
    await writeFile(source, actual);
    await assert.rejects(writePrototypeZip([{ path: 'project/data.bin', sourcePath: source, sizeBytes: actual.byteLength, expectedSha256: '0'.repeat(64), mode: 0o100644 }], output), /哈希/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(writePrototypeZip([{ path: 'project/data.bin', bytes: actual, sizeBytes: actual.byteLength, mode: 0o100644 }], output, controller.signal), /取消/);
    assert.deepEqual(await readFile(output), original);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('yazl 异步源消失会拒绝、清理partial并吸收后续库错误', async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'stonemark-prototype-async-source-')));
  const source = path.join(temporary, 'source.bin');
  const output = path.join(temporary, 'partial.zip');
  const bytes = Buffer.from('异步源内容');
  await writeFile(source, bytes);
  const original = ZipFile.prototype.addFile;
  ZipFile.prototype.addFile = function (...args: Parameters<ZipFile['addFile']>) {
    const result = original.apply(this, args);
    unlinkSync(source);
    return result;
  };
  try {
    await assert.rejects(writePrototypeZip([{ path: 'project/source.bin', sourcePath: source, sizeBytes: bytes.byteLength, mode: 0o100644 }], output));
    await assert.rejects(stat(output), { code: 'ENOENT' });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(ZipFile.prototype.addFile !== original, true);
  } finally {
    ZipFile.prototype.addFile = original;
    await rm(temporary, { recursive: true, force: true });
  }
});

test('ZIP 流进行中收到 AbortSignal 会等待关闭并删除partial', async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'stonemark-prototype-abort-')));
  const source = path.join(temporary, 'source.bin');
  const output = path.join(temporary, 'cancelled.zip');
  await writeFile(source, Buffer.alloc(8 * 1024 * 1024, 7));
  const controller = new AbortController();
  const originalEnd = ZipFile.prototype.end;
  ZipFile.prototype.end = function (...args: Parameters<ZipFile['end']>) {
    const result = originalEnd.apply(this, args);
    setImmediate(() => controller.abort());
    return result;
  };
  try {
    await assert.rejects(writePrototypeZip([{ path: 'project/source.bin', sourcePath: source, sizeBytes: 8 * 1024 * 1024, mode: 0o100644 }], output, controller.signal), /取消/);
    await assert.rejects(stat(output), { code: 'ENOENT' });
  } finally {
    ZipFile.prototype.end = originalEnd;
    await rm(temporary, { recursive: true, force: true });
  }
});

test('工作区导出请求按平台路径规范化并稳定复用编号', () => {
  const cache = new TransferRequestCache();
  const first = cache.getOrCreate('workspace-a', 'backup', 'C:\\Exports\\backup.zip', 'win32');
  assert.equal(cache.getOrCreate('workspace-a', 'backup', 'c:\\exports\\BACKUP.ZIP', 'win32'), first);
  assert.notEqual(cache.getOrCreate('workspace-a', 'review', 'C:\\Exports\\backup.zip', 'win32'), first);
  const mac = cache.getOrCreate('workspace-a', 'backup', '/Exports/Backup.zip', 'darwin');
  assert.notEqual(cache.getOrCreate('workspace-a', 'backup', '/exports/backup.zip', 'darwin'), mac);
  const macNfc = cache.getOrCreate('workspace-a', 'backup', '/Exports/caf\u00e9.zip', 'darwin');
  assert.equal(cache.getOrCreate('workspace-a', 'backup', '/Exports/cafe\u0301.zip', 'darwin'), macNfc);
  assert.throws(() => assertTransferDestinationAllowed(true, false), /已存在/);
  assert.doesNotThrow(() => assertTransferDestinationAllowed(true, true));
});

test('D14 在途操作追踪可等待完成并允许超时返回', async () => {
  const tracker = new D14OperationTracker();
  let finish!: () => void;
  const pending = tracker.track(new Promise<void>(resolve => { finish = resolve; }));
  assert.equal(tracker.size, 1);
  assert.equal(await tracker.waitForIdle(1), false);
  finish();
  await pending;
  assert.equal(await tracker.waitForIdle(100), true);
  assert.equal(tracker.size, 0);
});

test('已完成导入请求按规范输入幂等返回并拒绝重用请求编号', () => {
  const cache = new CompletedTransferCache<{ workspaceId: string }>();
  const input = { previewToken: 'preview-a', mode: 'independent' };
  const result = { workspaceId: 'workspace-a' };
  cache.remember('request-a', input, result);
  assert.equal(cache.get('request-a', input), result);
  assert.throws(() => cache.get('request-a', { ...input, mode: 'restore' }), /不同的导入参数/);
});

test('同工作区恢复先关闭自有预览再提交，失败时恢复原预览', async () => {
  const order: string[] = [];
  await assert.rejects(runRestoreAfterClose(
    async () => { order.push('close-owned-preview'); },
    async () => { order.push('commit-restore'); throw new Error('服务拒绝恢复'); },
    async () => { order.push('reopen-original-preview'); },
  ), /服务拒绝恢复/);
  assert.deepEqual(order, ['close-owned-preview', 'commit-restore', 'reopen-original-preview']);
});

test('导出包只带冻结资源与独立运行时，并保留 Mac 启动脚本可执行属性', async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'stonemark-prototype-export-')));
  try {
    const projectDirectory = path.join(temporary, '冻结来源');
    await mkdir(path.join(projectDirectory, 'modules'), { recursive: true });
    const source = Buffer.from('<!doctype html><h1>冻结原型</h1>');
    await writeFile(path.join(projectDirectory, 'modules', 'home.html'), source);
    const project = {
      schemaVersion: 1, projectId: 'prototype-project', name: '独立原型', entryPageId: 'home',
      modules: [{ id: 'main', directory: 'modules', pages: [{ id: 'home', path: 'home.html', name: '首页' }] }],
    } satisfies Project;
    const manifest = Buffer.from(`${JSON.stringify(project, null, 2)}\n`, 'utf8');
    await writeFile(path.join(projectDirectory, 'stonemark.project.json'), manifest);
    const frozenFiles = [
      { path: 'modules/home.html', bytes: source },
      { path: 'stonemark.project.json', bytes: manifest },
    ].map(file => ({ path: file.path, sizeBytes: file.bytes.byteLength, sha256: createHash('sha256').update(file.bytes).digest('hex') }));
    const revision = { revisionId: 'R3', project, files: frozenFiles, contentSha256: '1'.repeat(64), createdAt: new Date().toISOString(), parentRevisionId: null, fileCount: frozenFiles.length } as FrozenRevision;
    const outputPath = path.join(temporary, '独立原型.zip');
    const appRoot = path.join(temporary, '运行模块');
    const appDistRoot = path.join(appRoot, 'dist');
    await mkdir(appRoot, { recursive: true });
    await writeFile(path.join(appRoot, 'package.json'), JSON.stringify({ type: 'module' }));
    for (const relative of ['desktop/preview-server.ts', 'contracts/index.ts', 'contracts/workspace-settings.ts', 'contracts/viewport.ts']) {
      const sourcePath = path.resolve('src', relative);
      const destination = path.join(appDistRoot, relative.replace(/\.ts$/, '.js'));
      await mkdir(path.dirname(destination), { recursive: true });
      const sourceText = await readFile(sourcePath, 'utf8');
      const output = ts.transpileModule(sourceText, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
      await writeFile(destination, output);
    }
    await cp(path.resolve('node_modules/zod'), path.join(appRoot, 'node_modules/zod'), { recursive: true });
    const result = await createPrototypeBundle({
      revision, project,
      selection: { revisionId: 'R3', entryPageId: 'home', scenarioId: null },
      files: frozenFiles,
      materializedDirectory: projectDirectory,
      runtimeRoot: path.resolve('assets/runtimes'),
      appDistRoot,
      outputPath,
      platform: 'windows',
      allowedOrigins: ['https://api.example.test'],
    });
    assert.ok(result.sizeBytes > source.byteLength);
    assert.deepEqual(result.diagnostics, []);
    const entries = await readZipEntries(outputPath);
    assert.ok(entries.has('project/modules/home.html'));
    assert.ok(entries.has('runtime/win-x64/node.exe'));
    assert.ok(entries.has('runtime/app/desktop/preview-server.js'));
    assert.ok(entries.has('runtime/app/contracts/workspace-settings.js'));
    assert.ok(entries.has('runtime/app/contracts/viewport.js'));
    assert.ok(entries.has('runtime/app/node_modules/zod/package.json'));
    assert.ok(entries.has('runtime/app/launcher.mjs'));
    assert.equal(entries.has('启动演示.command'), false);
    assert.ok(entries.has('启动演示.cmd'));
    assert.ok(entries.has('runtime/selection.json'));
    const selection = JSON.parse((await readZipEntry(outputPath, 'runtime/selection.json')).toString('utf8')) as { network: { allowedOrigins: string[] } };
    assert.deepEqual(selection.network.allowedOrigins, ['https://api.example.test']);
    if (process.platform === 'win32') await runPackagedNodeFixture(outputPath, path.join(temporary, '中文 空格 原型'), 'win32');

    const macOutputPath = path.join(temporary, '独立原型-macOS.zip');
    const macResult = await createPrototypeBundle({
      revision, project,
      selection: { revisionId: 'R3', entryPageId: 'home', scenarioId: null },
      files: frozenFiles,
      materializedDirectory: projectDirectory,
      runtimeRoot: path.resolve('assets/runtimes'),
      appDistRoot,
      outputPath: macOutputPath,
      platform: 'macos',
      allowedOrigins: ['https://api.example.test'],
    });
    assert.ok(macResult.sizeBytes > source.byteLength);
    assert.deepEqual(macResult.diagnostics, []);
    const macEntries = await readZipEntries(macOutputPath);
    assert.ok(macEntries.has('runtime/darwin-arm64/node'));
    assert.ok(macEntries.has('runtime/darwin-x64/node'));
    assert.equal(macEntries.get('runtime/darwin-arm64/node')! & 0o777, 0o755);
    assert.equal(macEntries.get('runtime/darwin-x64/node')! & 0o777, 0o755);
    assert.equal(macEntries.get('启动演示.command')! & 0o777, 0o755);
    assert.equal(macEntries.has('启动演示.cmd'), false);
    const macCommandText = (await readZipEntry(macOutputPath, '启动演示.command')).toString('utf8');
    assert.ok(macCommandText.startsWith('#!/bin/sh\n'));
    assert.doesNotMatch(macCommandText, /read -r -p/);
    assert.match(macCommandText, /printf .*; read -r _/);
    const launcherText = (await readZipEntry(macOutputPath, 'runtime/app/launcher.mjs')).toString('utf8');
    assert.match(launcherText, /process\.once\('SIGHUP'/);
    const usage = (await readZipEntry(macOutputPath, '使用说明.txt')).toString('utf8');
    assert.match(usage, /Gatekeeper/);
    if (process.platform === 'darwin') {
      const commandFile = path.join(temporary, 'check-launcher.command');
      await writeFile(commandFile, macCommandText, 'utf8');
      const syntax = spawnSync('/bin/sh', ['-n', commandFile], { encoding: 'utf8' });
      assert.equal(syntax.status, 0, syntax.stderr);
      await runPackagedNodeFixture(macOutputPath, path.join(temporary, '中文 空格 macOS 原型'), 'darwin');
    }
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

async function runPackagedNodeFixture(archivePath: string, target: string, platform: 'win32' | 'darwin'): Promise<void> {
  await extractZip(archivePath, target);
  const node = platform === 'win32'
    ? path.join(target, 'runtime', 'win-x64', 'node.exe')
    : path.join(target, 'runtime', `darwin-${process.arch}`, 'node');
  const launcher = path.join(target, 'runtime', 'app', 'launcher.mjs');
  const child = spawn(node, [launcher, '--self-test'], {
    cwd: target,
    env: platform === 'win32'
      ? { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, PATH: '' }
      : { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PATH: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    const deadline = Date.now() + 8000;
    while (!stdout.includes('STONEMARK_PROTOTYPE_TEST_URL=') && Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`随包 Node 启动器提前退出：${stderr}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const match = stdout.match(/STONEMARK_PROTOTYPE_TEST_URL=(http:\/\/[^\s]+)/);
    assert.ok(match, `随包启动器没有提供本地自测入口：${stderr}`);
    const previewPort = Number(new URL(match[1]!).port);
    assert.ok(previewPort >= 49152 && previewPort <= 65535, '随包原型启动器应使用浏览器兼容的高位端口');
    const entry = await fetch(match[1]!, { redirect: 'manual' });
    assert.equal(entry.status, 302);
    const cookie = entry.headers.get('set-cookie')!.split(';', 1)[0]!;
    const targetUrl = new URL(entry.headers.get('location')!, match[1]!);
    const page = await fetch(targetUrl, { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /冻结原型/);
    const requestDeadline = Date.now() + 2000;
    while (!stdout.includes('STONEMARK_PROTOTYPE_REQUEST=') && Date.now() < requestDeadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.match(stdout, /STONEMARK_PROTOTYPE_REQUEST=.*"path"/);
    assert.equal((await fetch(new URL('/.stonemark/reviews.sqlite3', targetUrl), { headers: { cookie } })).status, 404);
    assert.equal((await fetch(new URL('/runtime/selection.json', targetUrl), { headers: { cookie } })).status, 404);
    if (platform === 'darwin') {
      const exited = once(child, 'exit');
      child.kill('SIGHUP');
      const [code] = await Promise.race([
        exited as Promise<[number | null, NodeJS.Signals | null]>,
        new Promise<[number | null, NodeJS.Signals | null]>((_, reject) => setTimeout(() => reject(new Error('SIGHUP 未触发优雅退出')), 3000)),
      ]);
      assert.equal(code, 0, `收到 SIGHUP 后应优雅退出 0，实际为 ${String(code)}，stderr: ${stderr}`);
    }
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
  }
}

async function extractZip(archivePath: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  const archive = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true, autoClose: true, decodeStrings: true }, (error, zip) => error ? reject(error) : resolve(zip!));
  });
  await new Promise<void>((resolve, reject) => {
    archive.on('entry', entry => {
      const target = path.resolve(destination, ...entry.fileName.split('/'));
      if (!target.startsWith(`${destination}${path.sep}`)) { reject(new Error('测试 ZIP 路径越界')); archive.close(); return; }
      void mkdir(path.dirname(target), { recursive: true }).then(async () => {
        const input = await new Promise<NodeJS.ReadableStream>((streamResolve, streamReject) => archive.openReadStream(entry, (error, stream) => error ? streamReject(error) : streamResolve(stream!)));
        await pipeline(input, createWriteStream(target, { flags: 'wx' }));
        if ((entry.externalFileAttributes >>> 16 & 0o111) !== 0) await chmod(target, 0o755);
        archive.readEntry();
      }).catch(reject);
    });
    archive.on('end', resolve);
    archive.on('error', reject);
    archive.readEntry();
  });
}

async function readZipEntries(file: string): Promise<Map<string, number>> {
  const archive = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (error, zip) => error ? reject(error) : resolve(zip!));
  });
  return await new Promise((resolve, reject) => {
    const entries = new Map<string, number>();
    archive.on('entry', entry => { entries.set(entry.fileName, entry.externalFileAttributes >>> 16); archive.readEntry(); });
    archive.on('end', () => resolve(entries));
    archive.on('error', reject);
    archive.readEntry();
  });
}

async function readZipEntry(file: string, name: string): Promise<Buffer> {
  const archive = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (error, zip) => error ? reject(error) : resolve(zip!));
  });
  return await new Promise((resolve, reject) => {
    archive.on('entry', entry => {
      if (entry.fileName !== name) { archive.readEntry(); return; }
      archive.openReadStream(entry, (error, stream) => {
        if (error || !stream) { reject(error ?? new Error(`ZIP 条目读取失败：${name}`)); return; }
        const chunks: Buffer[] = [];
        stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
        stream.on('error', reject);
        stream.on('end', () => { archive.close(); resolve(Buffer.concat(chunks)); });
      });
    });
    archive.on('end', () => reject(new Error(`ZIP 缺少条目：${name}`)));
    archive.on('error', reject);
    archive.readEntry();
  });
}
