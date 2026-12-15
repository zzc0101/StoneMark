import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { lstatSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { pathSchema, projectPagePath, validateProject, type Project } from '../contracts/index.js';
import { normalizeAllowedOrigins } from '../contracts/workspace-settings.js';
import type { PrototypeDiagnostic, PrototypeExportInput } from '../contracts/prototype-export.js';
import type { FrozenRevision, RevisionFile } from '../contracts/revisions.js';

export type PrototypeSourceFile = RevisionFile & { bytes?: Uint8Array };
type RuntimeFile = { relative: string; bytes?: Buffer; sourcePath?: string; sizeBytes: number; executable: boolean };
type AppFile = { relative: string; bytes?: Buffer; sourcePath?: string; sizeBytes: number };
export type PrototypeBundleInput = {
  revision: FrozenRevision;
  project: Project;
  selection: { revisionId: string; entryPageId: string; scenarioId: string | null };
  files: PrototypeSourceFile[];
  materializedDirectory: string;
  runtimeRoot: string;
  appDistRoot: string;
  outputPath: string;
  platform: PrototypeExportInput['platform'];
  allowedOrigins?: string[];
  overwriteExisting?: boolean;
  signal?: AbortSignal;
};

export type PrototypeArchiveEntry = { path: string; bytes?: Uint8Array; sourcePath?: string; sizeBytes: number; mode: number; expectedSha256?: string };

export class TransferRequestCache {
  private readonly requests = new Map<string, string>();
  key(workspaceId: string, kind: string, destinationPath: string, platform: NodeJS.Platform = process.platform): string {
    const resolved = path.resolve(destinationPath).normalize('NFC');
    const target = platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved;
    return `${workspaceId}\0${kind}\0${target}`;
  }
  has(workspaceId: string, kind: string, destinationPath: string, platform: NodeJS.Platform = process.platform): boolean {
    return this.requests.has(this.key(workspaceId, kind, destinationPath, platform));
  }
  getOrCreate(workspaceId: string, kind: string, destinationPath: string, platform: NodeJS.Platform = process.platform): string {
    const key = this.key(workspaceId, kind, destinationPath, platform);
    let requestId = this.requests.get(key);
    if (!requestId) {
      requestId = randomUUID();
      this.requests.set(key, requestId);
      if (this.requests.size > 500) this.requests.delete(this.requests.keys().next().value!);
    }
    return requestId;
  }
}

export class D14OperationTracker {
  private readonly pending = new Set<Promise<unknown>>();
  track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation);
    void operation.finally(() => this.pending.delete(operation)).catch(() => undefined);
    return operation;
  }
  async waitForIdle(timeoutMs: number): Promise<boolean> {
    const snapshot = [...this.pending];
    if (!snapshot.length) return true;
    return await Promise.race([
      Promise.allSettled(snapshot).then(() => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs)),
    ]);
  }
  get size(): number { return this.pending.size; }
}

export class CompletedTransferCache<T> {
  private readonly results = new Map<string, { fingerprint: string; result: T }>();
  get(requestId: string, input: unknown): T | null {
    const existing = this.results.get(requestId);
    if (!existing) return null;
    if (existing.fingerprint !== JSON.stringify(input)) throw new Error('该请求编号已用于不同的导入参数');
    return existing.result;
  }
  remember(requestId: string, input: unknown, result: T): void {
    const fingerprint = JSON.stringify(input);
    const existing = this.results.get(requestId);
    if (existing && existing.fingerprint !== fingerprint) throw new Error('该请求编号已用于不同的导入参数');
    this.results.set(requestId, { fingerprint, result });
    if (this.results.size > 100) this.results.delete(this.results.keys().next().value!);
  }
}

export function assertTransferDestinationAllowed(exists: boolean, knownRequest: boolean): void {
  if (exists && !knownRequest) throw new Error('所选导出文件已存在，请选择新文件名以保护现有数据');
}

export async function runRestoreAfterClose<T>(closeOwned: () => Promise<void>, commit: () => Promise<T>, restoreOnFailure: () => Promise<void>): Promise<T> {
  await closeOwned();
  try { return await commit(); }
  catch (error) { await restoreOnFailure().catch(() => undefined); throw error; }
}

export async function createPrototypeBundle(input: PrototypeBundleInput): Promise<{ diagnostics: PrototypeDiagnostic[]; sizeBytes: number }> {
  const allowedOrigins = normalizeAllowedOrigins(input.allowedOrigins ?? []);
  const project = validateProject(input.project);
  if (input.selection.revisionId !== input.revision.revisionId) throw new Error('导出选择修订与冻结修订不匹配');
  const entry = project.modules.flatMap(module => module.pages.map(page => ({ page, path: projectPagePath(module.directory, page.path) })))
    .find(item => item.page.id === input.selection.entryPageId);
  if (!entry) throw new Error('所选入口页面不属于冻结修订');
  if (input.selection.scenarioId && !project.scenarios?.some(scene => scene.id === input.selection.scenarioId)) throw new Error('所选场景不属于冻结修订');
  assertFrozenFileList(input.revision.files, input.files);
  const files = await readMaterializedFiles(input.materializedDirectory, input.files);
  const fileMap = new Map(files.map(file => [file.path, file]));
  const frozenManifest = fileMap.get('stonemark.project.json');
  if (!frozenManifest) throw new Error('冻结修订缺少项目清单 stonemark.project.json');
  try {
    const storedProject = validateProject(JSON.parse((await readSourceFile(frozenManifest)).toString('utf8')));
    if (stableJson(storedProject) !== stableJson(project)) throw new Error();
  } catch { throw new Error('冻结项目清单与修订项目定义不一致'); }
  if (!fileMap.has(entry.path)) throw new Error('冻结修订缺少所选入口页面内容');
  if (input.selection.scenarioId) {
    const scenario = project.scenarios!.find(scene => scene.id === input.selection.scenarioId)!;
    const fixtureFile = fileMap.get(scenario.fixturePath);
    if (!fixtureFile) throw new Error(`冻结修订缺少场景数据：${scenario.fixturePath}`);
    try {
      const fixture = JSON.parse((await readSourceFile(fixtureFile)).toString('utf8'));
      if (!fixture || typeof fixture !== 'object' || Array.isArray(fixture)) throw new Error();
    } catch { throw new Error(`场景数据不是有效 JSON object：${scenario.fixturePath}`); }
  }

  const dependencyPaths = new Map(files.map(file => [file.path, Buffer.alloc(0)]));
  const diagnostics: PrototypeDiagnostic[] = [];
  for (const file of files) {
    if (!/\.(?:html?|css|m?js)$/i.test(file.path)) continue;
    if (file.sizeBytes > 8 * 1024 * 1024) {
      diagnostics.push({ severity: 'warning', code: 'invalid-reference', path: file.path, message: '静态依赖扫描跳过了超过 8 MiB 的文本文件；请实际检查该文件的资源引用。' });
      continue;
    }
    diagnostics.push(...analyzeDependencies([{ path: file.path, bytes: await readSourceFile(file) }], dependencyPaths, allowedOrigins));
  }
  const platforms = input.platform === 'both' ? ['win-x64', 'darwin-arm64', 'darwin-x64'] as const
    : input.platform === 'windows' ? ['win-x64'] as const
      : ['darwin-arm64', 'darwin-x64'] as const;
  const entries: PrototypeArchiveEntry[] = [];
  for (const file of files) entries.push({ path: `project/${file.path}`, sourcePath: file.sourcePath, bytes: file.bytes, sizeBytes: file.sizeBytes, mode: 0o100644, expectedSha256: file.sha256 });
  const runtimeMetadata: Record<string, unknown> = {};
  for (const platform of platforms) {
    const runtimeDir = path.join(input.runtimeRoot, 'v24.22.3', platform);
    const nodeName = platform === 'win-x64' ? 'node.exe' : 'node';
    const runtimeFiles = await readRuntimeDirectory(runtimeDir, nodeName);
    for (const file of runtimeFiles) {
      entries.push({ path: `runtime/${platform}/${file.relative}`, sourcePath: file.sourcePath, bytes: file.bytes, sizeBytes: file.sizeBytes, mode: file.executable ? 0o100755 : 0o100644 });
    }
    runtimeMetadata[platform] = JSON.parse(runtimeFiles.find(file => file.relative === 'metadata.json')!.bytes!.toString('utf8'));
  }

  const appFiles = await readPrototypeApp(input.appDistRoot);
  for (const file of appFiles) entries.push({ path: `runtime/app/${file.relative}`, sourcePath: file.sourcePath, bytes: file.bytes, sizeBytes: file.sizeBytes, mode: 0o100644 });
  const runtimePackage = Buffer.from('{"type":"module"}\n', 'utf8');
  entries.push({ path: 'runtime/app/package.json', bytes: runtimePackage, sizeBytes: runtimePackage.byteLength, mode: 0o100644 });
  const selection = {
    format: 'stonemark-prototype', version: 1,
    revisionId: input.revision.revisionId,
    entryPageId: input.selection.entryPageId,
    entryPath: entry.path,
    scenarioId: input.selection.scenarioId,
    project,
    files: files.map(({ path: filePath, sha256, sizeBytes }) => ({ path: filePath, sha256, sizeBytes })),
    platforms,
    runtime: runtimeMetadata,
    network: { allowedOrigins },
    diagnostics,
  };
  const selectionBytes = Buffer.from(`${JSON.stringify(selection, null, 2)}\n`, 'utf8');
  entries.push({ path: 'runtime/selection.json', bytes: selectionBytes, sizeBytes: selectionBytes.byteLength, mode: 0o100644 });
  if (input.platform !== 'macos') { const bytes = Buffer.from(windowsLauncher, 'utf8'); entries.push({ path: '启动演示.cmd', bytes, sizeBytes: bytes.byteLength, mode: 0o100644 }); }
  if (input.platform !== 'windows') { const bytes = Buffer.from(macLauncher, 'utf8'); entries.push({ path: '启动演示.command', bytes, sizeBytes: bytes.byteLength, mode: 0o100755 }); }
  const usage = Buffer.from(usageText(input.platform), 'utf8');
  entries.push({ path: '使用说明.txt', bytes: usage, sizeBytes: usage.byteLength, mode: 0o100644 });
  const temporaryOutput = `${input.outputPath}.${randomUUID()}.tmp`;
  try {
    await writePrototypeZip(entries, temporaryOutput, input.signal);
    if (input.signal?.aborted) throw new Error('原型包导出已取消');
    if (input.overwriteExisting) await rename(temporaryOutput, input.outputPath);
    else {
      await copyFile(temporaryOutput, input.outputPath, fsConstants.COPYFILE_EXCL);
      await rm(temporaryOutput, { force: true });
    }
  } catch (error) {
    await rm(temporaryOutput, { force: true }).catch(() => undefined);
    throw error;
  }
  return { diagnostics, sizeBytes: entries.reduce((total, entryFile) => total + entryFile.sizeBytes, 0) };
}

export function analyzeDependencies(files: Array<{ path: string; bytes: Buffer }>, fileMap = new Map(files.map(file => [file.path, file.bytes])), allowedOrigins: string[] = []): PrototypeDiagnostic[] {
  const normalizedAllowedOrigins = normalizeAllowedOrigins(allowedOrigins);
  const diagnostics: PrototypeDiagnostic[] = [];
  const references = [
    /(?:src|href)\s*=\s*(["'])(.*?)\1/gi,
    /url\(\s*(["']?)(.*?)\1\s*\)/gi,
    /@import\s+(?:url\(\s*)?(["'])(.*?)\1\s*\)?/gi,
    /\bsrcset\s*=\s*(["'])(.*?)\1/gi,
    /(?:fetch|import)\s*\(\s*(["'])(https?:[^"']+|\/[^"']+|\.\.?\/[^"']+)\1/gi,
    /(?:fetch|import)\s*\(\s*`(https?:[^`$]+|\/[^`$]+|\.\.?\/[^`$]+)`/gi,
    /(?:import|export)\s+(?:[^;]*?\s+from\s+)?(["'])([^"']+)\1/gi,
    /new\s+URL\(\s*(["'])([^"']+)\1\s*,\s*import\.meta\.url\s*\)/gi,
  ];
  for (const file of files) {
    if (!/\.(?:html?|css|m?js)$/i.test(file.path)) continue;
    const source = file.bytes.toString('utf8');
    const candidates = [];
    if (/\.(?:html?)$/i.test(file.path)) { candidates.push(references[0], references[3]); }
    if (/\.css$/i.test(file.path)) { candidates.push(references[1], references[2]); }
    if (/\.m?js$/i.test(file.path)) { candidates.push(references[4], references[5], references[6], references[7]); }
    for (const pattern of candidates) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
        const rawValue = match[2] ?? match[1] ?? '';
        const raw = /srcset/i.test(pattern.source) ? rawValue.split(',').map(value => value.trim().split(/\s+/, 1)[0]!).filter(Boolean) : [rawValue.trim()];
        for (const reference of raw) {
          addDependencyDiagnostic(reference, file.path, fileMap, diagnostics, normalizedAllowedOrigins);
        }
      }
    }
  }
  return diagnostics;
}

function addDependencyDiagnostic(raw: string, sourcePath: string, fileMap: Map<string, Buffer>, diagnostics: PrototypeDiagnostic[], allowedOrigins: string[]): void {
      if (!raw || /^(?:#|data:|blob:|mailto:|tel:|javascript:)/i.test(raw)) return;
      if (/^(?:https?:)?\/\//i.test(raw)) {
        if (/^https?:/i.test(raw)) {
          try { if (allowedOrigins.includes(new URL(raw).origin)) return; } catch { /* 保留为外部来源提示 */ }
        }
        diagnostics.push({ severity: 'warning', code: 'external-url', path: sourcePath, message: `页面依赖外部网络资源：${externalReferenceLabel(raw)}` });
        return;
      }
      const clean = raw.split(/[?#]/, 1)[0]!;
      let decoded: string;
      try { decoded = decodeURIComponent(clean); } catch {
        diagnostics.push({ severity: 'warning', code: 'invalid-reference', path: sourcePath, message: `本地资源 URL 编码无效：${raw.slice(0, 300)}` });
        return;
      }
      const target = decoded.startsWith('/')
        ? path.posix.normalize(decoded.slice(1))
        : path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), decoded));
      if (target === '..' || target.startsWith('../') || !pathSchema.safeParse(target).success) {
        diagnostics.push({ severity: 'warning', code: 'invalid-reference', path: sourcePath, message: `本地资源引用越出项目目录：${raw.slice(0, 300)}` });
        return;
      }
      if (!fileMap.has(target)) diagnostics.push({ severity: 'warning', code: 'missing-resource', path: sourcePath, message: `固定修订中缺少本地资源：${target}` });
}

function assertFrozenFileList(revisionFiles: RevisionFile[], materializedFiles: PrototypeSourceFile[]): void {
  const key = (file: RevisionFile) => file.path.normalize('NFC').toLocaleLowerCase('en-US');
  const expected = new Map<string, RevisionFile>();
  for (const file of revisionFiles) {
    if (!pathSchema.safeParse(file.path).success || expected.has(key(file))) throw new Error(`冻结修订文件清单路径无效或重复：${file.path}`);
    expected.set(key(file), file);
  }
  const actual = new Map<string, RevisionFile>();
  for (const file of materializedFiles) {
    if (!pathSchema.safeParse(file.path).success || actual.has(key(file))) throw new Error(`物化冻结文件清单路径无效或重复：${file.path}`);
    actual.set(key(file), file);
  }
  if (expected.size !== actual.size) throw new Error('物化冻结文件集合与修订文件清单不一致');
  for (const [canonical, file] of expected) {
    const materialized = actual.get(canonical);
    if (!materialized || materialized.path !== file.path || materialized.sha256 !== file.sha256 || materialized.sizeBytes !== file.sizeBytes) {
      throw new Error(`物化冻结文件与修订记录不一致：${file.path}`);
    }
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function externalReferenceLabel(value: string): string {
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 300);
  } catch { return '外部 URL'; }
}

async function readMaterializedFiles(directory: string, files: PrototypeSourceFile[]): Promise<Array<{ path: string; sha256: string; sizeBytes: number; sourcePath?: string; bytes?: Buffer }>> {
  const root = await realpath(directory);
  const output = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!pathSchema.safeParse(file.path).success || seen.has(file.path)) throw new Error(`冻结资源路径无效或重复：${file.path}`);
    seen.add(file.path);
    const target = path.resolve(root, ...file.path.split('/'));
    if (!target.startsWith(`${root}${path.sep}`)) throw new Error(`冻结资源路径越界：${file.path}`);
    const originalInfo = await lstat(target);
    if (!originalInfo.isFile() || originalInfo.isSymbolicLink()) throw new Error(`冻结资源不是普通文件：${file.path}`);
    const actual = await realpath(target);
    if (!actual.startsWith(`${root}${path.sep}`)) throw new Error(`冻结资源真实路径越界：${file.path}`);
    const info = await lstat(actual);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`冻结资源不是普通文件：${file.path}`);
    const bytes = file.bytes ? Buffer.from(file.bytes) : undefined;
    const sha256 = bytes ? createHash('sha256').update(bytes).digest('hex') : await hashFile(actual);
    if (info.size !== file.sizeBytes || (bytes && bytes.byteLength !== file.sizeBytes) || sha256 !== file.sha256) throw new Error(`冻结资源校验失败：${file.path}`);
    output.push({ path: file.path, sha256, sizeBytes: file.sizeBytes, ...(bytes ? { bytes } : { sourcePath: actual }) });
  }
  return output;
}

async function readRuntimeDirectory(runtimeDir: string, nodeName: string): Promise<RuntimeFile[]> {
  const expected = new Set([nodeName, 'LICENSE', 'metadata.json']);
  const output: RuntimeFile[] = [];
  for (const relative of expected) {
    const target = path.join(runtimeDir, relative);
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`运行资源不是普通文件：${target}`);
    const bytes = relative === 'metadata.json' ? await readFile(target) : undefined;
    output.push({ relative, ...(bytes ? { bytes } : { sourcePath: target }), sizeBytes: info.size, executable: relative === nodeName && nodeName === 'node' });
  }
  const metadata = JSON.parse(output.find(file => file.relative === 'metadata.json')!.bytes!.toString('utf8')) as { platform?: string; version?: string; nodeSha256?: string; licenseSha256?: string };
  const binary = output.find(file => file.relative === nodeName)!;
  const license = output.find(file => file.relative === 'LICENSE')!;
  const binaryHash = binary.bytes ? createHash('sha256').update(binary.bytes).digest('hex') : await hashFile(binary.sourcePath!);
  const licenseHash = license.bytes ? createHash('sha256').update(license.bytes).digest('hex') : await hashFile(license.sourcePath!);
  if (metadata.platform !== path.basename(runtimeDir) || metadata.version !== 'v24.22.3' || metadata.nodeSha256 !== binaryHash || metadata.licenseSha256 !== licenseHash) throw new Error(`运行时元数据与二进制或许可证不匹配：${runtimeDir}`);
  return output;
}

async function readPrototypeApp(appDistRoot: string): Promise<AppFile[]> {
  const files: AppFile[] = [];
  for (const relative of ['desktop/preview-server.js', 'contracts/index.js', 'contracts/workspace-settings.js', 'contracts/viewport.js']) {
    const source = path.join(appDistRoot, relative);
    const info = await lstat(source);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`原型运行模块不可用：${relative}`);
    files.push({ relative, sourcePath: source, sizeBytes: info.size });
  }
  const zodRoot = path.join(path.dirname(appDistRoot), 'node_modules', 'zod');
  await walkFiles(zodRoot, zodRoot, files, 'node_modules/zod');
  const launcher = Buffer.from(prototypeLauncher, 'utf8');
  files.push({ relative: 'launcher.mjs', bytes: launcher, sizeBytes: launcher.byteLength });
  return files;
}

async function walkFiles(root: string, current: string, output: AppFile[], prefix: string): Promise<void> {
  const info = await lstat(current);
  if (info.isSymbolicLink()) throw new Error(`原型运行模块含符号链接：${current}`);
  if (info.isFile()) { output.push({ relative: `${prefix}/${path.relative(root, current).split(path.sep).join('/')}`, sourcePath: current, sizeBytes: info.size }); return; }
  for (const entry of await import('node:fs/promises').then(fs => fs.readdir(current))) await walkFiles(root, path.join(current, entry), output, prefix);
}

async function readSourceFile(file: { bytes?: Uint8Array; sourcePath?: string }): Promise<Buffer> {
  if (file.bytes) return Buffer.from(file.bytes);
  if (!file.sourcePath) throw new Error('冻结资源缺少可读取内容');
  return await readFile(file.sourcePath);
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function writePrototypeZip(entries: PrototypeArchiveEntry[], outputPath: string, signal?: AbortSignal): Promise<void> {
  const seen = new Set<string>();
  let totalBytes = 0;
  const zip = new ZipFile();
  let firstZipError: Error | null = null;
  let output: ReturnType<typeof createWriteStream> | undefined;
  let pipelineActive = false;
  const onZipError = (error: Error) => {
    firstZipError ??= error;
    if (pipelineActive) output?.destroy(firstZipError);
  };
  zip.on('error', onZipError);
  if (signal?.aborted) { zip.removeListener('error', onZipError); throw new Error('原型包导出已取消'); }
  const sourceChecks: Array<{ path: string; sizeBytes: number; sha256: string; expectedSha256?: string }> = [];
  try {
  for (const entry of entries) {
    const canonical = entry.path.normalize('NFC').toLocaleLowerCase('en-US');
    if (!pathSchema.safeParse(entry.path).success || seen.has(canonical)) throw new Error(`ZIP 条目路径无效或重复：${entry.path}`);
    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) throw new Error(`ZIP 条目大小无效：${entry.path}`);
    totalBytes += entry.sizeBytes;
    if (!Number.isSafeInteger(totalBytes)) throw new Error('ZIP 总大小超出安全整数范围');
    seen.add(canonical);
    if (entry.sourcePath) {
      const info = await lstat(entry.sourcePath);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.sizeBytes) throw new Error(`ZIP 来源文件已变化或不是普通文件：${entry.path}`);
      const sha256 = await hashFile(entry.sourcePath);
      if (entry.expectedSha256 && sha256 !== entry.expectedSha256) throw new Error(`ZIP 来源文件哈希与冻结清单不符：${entry.path}`);
      sourceChecks.push({ path: entry.sourcePath, sizeBytes: entry.sizeBytes, sha256, expectedSha256: entry.expectedSha256 });
      zip.addFile(entry.sourcePath, entry.path, { mode: entry.mode, compress: entry.mode !== 0o100755, mtime: new Date('2024-01-01T00:00:00.000Z') });
    }
    else if (entry.bytes) zip.addBuffer(Buffer.from(entry.bytes), entry.path, { mode: entry.mode, mtime: new Date('2024-01-01T00:00:00.000Z') });
    else throw new Error(`ZIP 条目缺少数据：${entry.path}`);
  }
  zip.end();
  if (firstZipError) throw firstZipError;
  await mkdir(path.dirname(outputPath), { recursive: true });
  if (firstZipError) throw firstZipError;
  output = createWriteStream(outputPath, { flags: 'wx' });
  const createdIdentity: { value: { dev: number; ino: number } | null } = { value: null };
  output.once('open', () => {
    try {
      const info = lstatSync(outputPath);
      if (info.isFile()) createdIdentity.value = { dev: info.dev, ino: info.ino };
    } catch { /* 创建失败由 pipeline 返回 */ }
  });
  let completed = false;
  try {
    if (firstZipError) {
      output.destroy();
      throw firstZipError;
    }
    pipelineActive = true;
    await pipeline(zip.outputStream, output, { signal });
    pipelineActive = false;
    if (firstZipError) throw firstZipError;
    for (const source of sourceChecks) {
      const info = await lstat(source.path);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== source.sizeBytes || await hashFile(source.path) !== source.sha256) throw new Error('ZIP 写入期间冻结来源发生变化');
    }
    if (signal?.aborted) throw new Error('原型包导出已取消');
    completed = true;
  }
  catch (error) {
    pipelineActive = false;
    if (createdIdentity.value) {
      try {
        const current = await lstat(outputPath);
        if (current.dev === createdIdentity.value.dev && current.ino === createdIdentity.value.ino && current.isFile()) await rm(outputPath);
      } catch { /* 不删除无法确认归属的文件 */ }
    }
    if (signal?.aborted) throw new Error('原型包导出已取消', { cause: error });
    throw error;
  } finally {
    pipelineActive = false;
    if (completed) zip.removeListener('error', onZipError);
  }
  } catch (error) {
    (zip.outputStream as NodeJS.ReadableStream & { destroy(error?: Error): void }).destroy();
    throw error;
  }
}

const windowsLauncher = '@echo off\r\n"%~dp0runtime\\win-x64\\node.exe" "%~dp0runtime\\app\\launcher.mjs"\r\nif errorlevel 1 pause\r\n';
const macLauncher = '#!/bin/sh\nDIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nARCH="$(uname -m)"\ncase "$ARCH" in\n  arm64) NODE="$DIR/runtime/darwin-arm64/node" ;;\n  x86_64) NODE="$DIR/runtime/darwin-x64/node" ;;\n  *) echo "不支持的 Mac 处理器：$ARCH"; printf "按回车退出"; read -r _; exit 1 ;;\nesac\n"$NODE" "$DIR/runtime/app/launcher.mjs"\nSTATUS=$?\nif [ "$STATUS" -ne 0 ]; then printf "演示启动失败，按回车退出"; read -r _; fi\nexit "$STATUS"\n';
function usageText(platform: string): string {
  return `石标 StoneMark 独立原型\n\n平台：${platform}\n启动：Windows 双击“启动演示.cmd”；macOS 双击“启动演示.command”。\nmacOS 首次启动如遇系统安全提示（Gatekeeper 拦截未验证开发者），请右键点击“启动演示.command”选择“打开”（或在“系统设置 -> 隐私与安全性”中点击“仍要打开”）。\n\n原型网页使用随包附带的冻结 Node.js 与本地运行模块。启动后会在默认浏览器打开固定修订和场景。关闭启动窗口即可停止本地预览服务。\n\n页面从修订初始状态开始。需要原评审现场状态时，请按评审步骤或附带流程手动复现。运行资源及 Node.js 许可证随包提供。\n`;
}

const prototypeLauncher = `import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPreviewSession } from './desktop/preview-server.js';
import { normalizeAllowedOrigins } from './contracts/workspace-settings.js';
import { pathSchema, validateProject } from './contracts/index.js';
const root = path.dirname(fileURLToPath(import.meta.url));
const bundle = path.resolve(root, '..', '..');
const selection = JSON.parse(await readFile(path.resolve(root, '..', 'selection.json'), 'utf8'));
if (selection.format !== 'stonemark-prototype' || selection.version !== 1 || !/^R[1-9][0-9]*$/.test(selection.revisionId) || !Array.isArray(selection.files) || selection.files.length > 50000) throw new Error('原型选择清单格式无效');
const project = validateProject(selection.project);
const allowedOrigins = normalizeAllowedOrigins(selection.network?.allowedOrigins ?? []);
const files = selection.files;
const fileMap = new Map();
const projectRoot = await realpath(path.join(bundle, 'project'));
for (const file of files) {
  if (!pathSchema.safeParse(file.path).success || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('原型资源清单包含无效条目');
  const key = file.path.normalize('NFC').toLocaleLowerCase('en-US');
  if (fileMap.has(key)) throw new Error('原型资源清单包含重复路径');
  const target = path.resolve(projectRoot, ...file.path.split('/'));
  if (!target.startsWith(projectRoot + path.sep)) throw new Error('原型资源路径越界');
  const original = await lstat(target);
  if (!original.isFile() || original.isSymbolicLink()) throw new Error('原型资源不是普通文件：' + file.path);
  const actual = await realpath(target);
  if (!actual.startsWith(projectRoot + path.sep)) throw new Error('原型资源真实路径越界：' + file.path);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(actual)) { size += chunk.length; hash.update(chunk); }
  if (size !== file.sizeBytes || hash.digest('hex') !== file.sha256) throw new Error('原型文件校验失败：' + file.path);
  fileMap.set(key, { path: actual, sizeBytes: file.sizeBytes, sha256: file.sha256 });
}
if (!fileMap.has('stonemark.project.json')) throw new Error('冻结原型缺少项目清单');
const frozenProject = validateProject(JSON.parse(await readFile(fileMap.get('stonemark.project.json').path, 'utf8')));
if (JSON.stringify(frozenProject) !== JSON.stringify(project)) throw new Error('冻结项目清单与选择信息不一致');
const page = project.modules.flatMap(module => module.pages.map(candidate => ({ page: candidate, path: module.directory === '.' ? candidate.path : module.directory + '/' + candidate.path }))).find(item => item.page.id === selection.entryPageId);
if (!page || page.page.id !== selection.entryPageId || page.path !== selection.entryPath || !fileMap.has(page.path.normalize('NFC').toLocaleLowerCase('en-US'))) throw new Error('固定入口页面不存在');
if (selection.scenarioId !== null) {
  const scenario = project.scenarios.find(item => item.id === selection.scenarioId);
  const fixture = scenario && fileMap.get(scenario.fixturePath.normalize('NFC').toLocaleLowerCase('en-US'));
  if (!scenario || !fixture) throw new Error('固定演示场景或 fixture 不存在');
  try { const parsed = JSON.parse(await readFile(fixture.path, 'utf8')); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(); }
  catch { throw new Error('固定演示场景 fixture 不是有效 JSON object'); }
}
const platform = process.platform === 'win32' ? 'win-x64' : process.platform === 'darwin' && process.arch === 'arm64' ? 'darwin-arm64' : process.platform === 'darwin' && process.arch === 'x64' ? 'darwin-x64' : '';
if (!platform || !selection.platforms.includes(platform)) throw new Error('该原型不包含本机对应的 Node.js 运行时');
const runtimeRoot = path.resolve(root, '..');
const preview = await createPreviewSession({
  revision: selection.revisionId,
  project,
  files: files.map(({ path, sha256, sizeBytes }) => ({ path, sha256, sizeBytes })),
  readObject: async file => {
    const descriptor = fileMap.get(file.path.normalize('NFC').toLocaleLowerCase('en-US'));
    if (!descriptor || descriptor.sha256 !== file.sha256 || descriptor.sizeBytes !== file.sizeBytes) throw new Error('请求的冻结资源不在原型清单中');
    const bytes = await readFile(descriptor.path);
    if (bytes.byteLength !== descriptor.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== descriptor.sha256) throw new Error('原型文件在运行期间发生变化');
    return bytes;
  },
  allowedOrigins,
});
const url = preview.urlFor(selection.entryPageId, selection.scenarioId);
let closing = false;
async function close() { if (closing) return; closing = true; await preview.close(); }
if (process.argv.includes('--self-test')) {
  process.stdout.write('STONEMARK_PROTOTYPE_TEST_URL=' + url + '\\n');
  const request = await preview.waitForRequest(8000);
  if (!request) throw new Error('自测浏览器请求超时');
  process.stdout.write('STONEMARK_PROTOTYPE_REQUEST=' + JSON.stringify({ userAgent: request.userAgent.slice(0, 300), path: request.path.split('?', 1)[0].slice(0, 300) }) + '\\n');
} else {
  let opener;
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\\\Windows';
    opener = spawn(path.join(systemRoot, 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true });
  } else opener = spawn('/usr/bin/open', [url], { detached: true, stdio: 'ignore' });
  opener.once('error', () => {
    process.stderr.write('默认浏览器启动失败，请确认系统默认浏览器可用。\\n');
    void close().finally(() => { process.exitCode = 1; });
  });
  opener.unref();
  const firstRequest = await preview.waitForRequest(8000);
  if (!firstRequest) {
    process.stderr.write('系统未能打开原型页面，请检查默认浏览器后重试。\\n');
    await close();
    process.exitCode = 1;
  } else {
    process.stdout.write('原型页面已在默认浏览器打开。关闭此窗口即可停止预览服务。\\n');
  }
}
process.once('SIGINT', () => { void close().finally(() => process.exit(0)); });
process.once('SIGTERM', () => { void close().finally(() => process.exit(0)); });
process.once('SIGHUP', () => { void close().finally(() => process.exit(0)); });
`;
