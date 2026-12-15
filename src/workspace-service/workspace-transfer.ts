import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, mkdtemp, rm, unlink, lstat, realpath, open } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Transform } from 'node:stream';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { DatabaseSync } from 'node:sqlite';
import type { TransferManifest, TransferKind } from '../contracts/workspace-transfer.js';
import { filterReviewTransferTables } from './review-transfer-filter.js';

export type SafeZipEntry = { path: string; bytes?: Uint8Array; sourcePath?: string; mode?: number; expectedSha256?: string; expectedSizeBytes?: number };
export type SafeZipReadEntry = { path: string; stagedPath: string; stageDirectory: string; sizeBytes: number; sha256: string; mode: number };
export type SafeZipLimits = { maxEntries?: number; maxEntryBytes?: number; maxTotalBytes?: number };
export const TRANSFER_MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

const transferTables = [
  'workspace_meta', 'batches', 'attempts', 'objects', 'evidence_objects', 'revisions',
  'revision_files', 'demo_baseline', 'review_drafts', 'feedback_batches', 'review_issues',
  'feedback_events', 'feedback_submissions', 'recorded_flows', 'replay_runs', 'published_flows',
  'published_review_targets', 'ai_host_configurations', 'ai_host_runs',
  'workspace_settings',
] as const;

export type SnapshotTransferData = {
  sourceSchemaVersion: number;
  tables: Record<string, unknown[]>;
  referencedHashes: Set<string>;
};

export function readSnapshotTransferData(snapshotPath: string, kind: TransferKind): SnapshotTransferData {
  const database = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const sourceSchemaVersion = Number((database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (sourceSchemaVersion > 10) throw new Error('工作区数据库版本高于当前支持范围');
    const tables: Record<string, unknown[]> = {};
    for (const table of transferTables) {
      const query = table === 'feedback_batches'
        ? 'SELECT * FROM feedback_batches ORDER BY rowid'
        : `SELECT * FROM ${table}`;
      tables[table] = database.prepare(query).all() as unknown[];
    }
    const selected = kind === 'review'
      ? filterReviewTransferTables(tables)
      : { tables, referencedHashes: backupReferenceHashes(tables), diagnostics: [] };
    return { sourceSchemaVersion, tables: selected.tables, referencedHashes: selected.referencedHashes };
  } finally {
    database.close();
  }
}

function backupReferenceHashes(tables: Record<string, unknown[]>): Set<string> {
  const hashes = new Set<string>();
  for (const row of tables.revision_files as Array<{sha256:string}>) hashes.add(row.sha256);
  for (const row of tables.evidence_objects as Array<{sha256:string}>) hashes.add(row.sha256);
  return hashes;
}

export async function createWorkspaceArchive(
  snapshotPath: string,
  archivePath: string,
  kind: TransferKind,
  objectPaths: Map<string, string>,
  requestId?: string,
  snapshotData?: SnapshotTransferData,
): Promise<TransferManifest> {
  const database = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const data = snapshotData ?? readSnapshotTransferData(snapshotPath, kind);
    const version = data.sourceSchemaVersion;
    const tables = data.tables;
    const referencedHashes = data.referencedHashes;
    const meta = tables.workspace_meta?.[0] as { workspace_id?: string; revision_id?: string | null } | undefined;
    if (!meta?.workspace_id) throw new Error('快照缺少工作区标识');
    const revisions = tables.revisions ?? [];
    const selected = revisions.find(row => (row as { revision_id?: string }).revision_id === meta.revision_id) as { project_json?: string } | undefined;
    if (!selected?.project_json) throw new Error('快照缺少所选项目修订');
    const project = JSON.parse(selected.project_json) as { projectId?: string; name?: string };
    if (!project.projectId || !project.name) throw new Error('快照项目清单无效');
    const metadata = Buffer.from(JSON.stringify({ tables }));
    if(metadata.byteLength>64*1024*1024)throw new Error('归档元数据超过64MiB限制');
    const snapshotObjects = (tables.objects ?? []) as Array<{ sha256: string; size_bytes: number }>;
    if (snapshotObjects.length !== referencedHashes.size || snapshotObjects.some(object => !referencedHashes.has(object.sha256))) {
      throw new Error('归档对象清单与固定快照引用集合不一致');
    }
    if (objectPaths.size !== snapshotObjects.length) throw new Error('对象存储清单与固定快照不一致');
    const manifest: TransferManifest = {
      format: 'stonemark-transfer',
      version: 1,
      kind,
      ...(requestId ? { requestId } : {}),
      sourceSchemaVersion: version,
      workspaceId: meta.workspace_id,
      projectId: project.projectId,
      name: project.name,
      selectedRevisionId: meta.revision_id ?? null,
      baseline: (tables.demo_baseline?.[0] as { payload?: string } | undefined)?.payload
        ? JSON.parse((tables.demo_baseline[0] as { payload: string }).payload)
        : null,
      metadata: { path: 'metadata.json', sha256: createHash('sha256').update(metadata).digest('hex'), sizeBytes: metadata.byteLength },
      objects: [],
      counts: {
        revisions: tables.revisions?.length ?? 0,
        drafts: tables.review_drafts?.length ?? 0,
        batches: tables.feedback_batches?.length ?? 0,
        events: tables.feedback_events?.length ?? 0,
        flows: tables.recorded_flows?.length ?? 0,
        replayRuns: tables.replay_runs?.length ?? 0,
        objects: snapshotObjects.length,
      },
    };
    const entries: SafeZipEntry[] = [
      { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
      { path: 'metadata.json', bytes: metadata },
    ];
    for (const object of snapshotObjects) {
      const sourcePath = objectPaths.get(object.sha256);
      if (!sourcePath) throw new Error('快照引用对象缺失');
      const descriptor = await archiveHash(sourcePath);
      if (descriptor.sha256 !== object.sha256 || descriptor.sizeBytes !== object.size_bytes) throw new Error('对象内容与固定快照摘要或长度不一致');
      entries.push({ path: `objects/${object.sha256}`, sourcePath, expectedSha256: object.sha256, expectedSizeBytes: object.size_bytes });
      manifest.objects.push({ sha256: object.sha256, sizeBytes: object.size_bytes, path: `objects/${object.sha256}` });
    }
    manifest.objects.sort((left, right) => left.sha256.localeCompare(right.sha256));
    const manifestBytes=Buffer.from(JSON.stringify(manifest));
    if (manifestBytes.byteLength > TRANSFER_MANIFEST_MAX_BYTES) throw new Error('归档manifest超过16MiB限制');
    entries[0] = { path: 'manifest.json', bytes: manifestBytes };
    await writeSafeZip(entries, archivePath);
    return manifest;
  } finally {
    database.close();
  }
}

const defaultLimits = { maxEntries: 50000, maxEntryBytes: 4 * 1024 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 * 1024 };
const ownedStages = new Map<string,{dev:number;ino:number}>();
async function removeOwnedStage(stagePath:string):Promise<void>{
  const stage=path.resolve(stagePath);
  const identity=ownedStages.get(stage);
  const canonicalTmp=await realpath(os.tmpdir());
  const samePath=(left:string,right:string)=>process.platform==='win32'?path.resolve(left).toLowerCase()===path.resolve(right).toLowerCase():path.resolve(left)===path.resolve(right);
  if(!identity||!samePath(path.dirname(stage),canonicalTmp))throw new Error('归档暂存目录标识无效');
  const stat=await lstat(stage);
  if(!stat.isDirectory()||stat.isSymbolicLink()||!samePath(await realpath(stage),stage)||stat.dev!==identity.dev||stat.ino!==identity.ino)throw new Error('归档暂存目录身份已变化');
  await rm(stage,{recursive:true,force:false});
  ownedStages.delete(stage);
}
const archiveHash = async (filePath: string): Promise<{ sha256: string; sizeBytes: number }> => {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
    sizeBytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), sizeBytes };
};

export function normalizeTransferPath(value: string): string {
  if (!value || /[\u0000-\u001f\u007f<>"|?*]/.test(value) || value.includes('\\') || value.startsWith('/') || /^[a-z]:/i.test(value)) {
    throw new Error('归档条目路径无效');
  }
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':'))) {
    throw new Error('归档条目路径包含非法部分');
  }
  for (const part of parts) {
    if (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      throw new Error('归档条目路径包含 Windows 保留名称');
    }
  }
  return parts.join('/');
}

function transferPathKey(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase('en-US');
}

export async function writeSafeZip(entries: SafeZipEntry[], archivePath: string): Promise<void> {
  if(entries.length>defaultLimits.maxEntries)throw new Error(`归档条目超过 ${defaultLimits.maxEntries} 项限制`);
  const normalized = new Set<string>();
  const sourceDescriptors=new Map<string,{sha256:string;sizeBytes:number}>();
  let total = 0;
  for (const entry of entries) {
    const name = normalizeTransferPath(entry.path);
    const key = transferPathKey(name);
    if (normalized.has(key)) throw new Error('归档条目路径重复');
    normalized.add(key);
    if ((entry.bytes === undefined) === (entry.sourcePath === undefined)) throw new Error('ZIP条目必须且只能指定 bytes 或 sourcePath');
    if (entry.mode !== undefined && (entry.mode & 0xf000) !== 0 && (entry.mode & 0xf000) !== 0x8000) throw new Error('ZIP writer 仅允许普通文件权限');
    let size = entry.bytes?.byteLength;
    if (entry.sourcePath) {
      const stat = await lstat(entry.sourcePath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('ZIP源必须是普通文件');
      size = stat.size;
      const descriptor = await archiveHash(entry.sourcePath);
      if (entry.expectedSha256 && descriptor.sha256 !== entry.expectedSha256) throw new Error('ZIP源文件摘要已变化');
      if (entry.expectedSizeBytes !== undefined && descriptor.sizeBytes !== entry.expectedSizeBytes) throw new Error('ZIP源文件长度已变化');
      sourceDescriptors.set(name,descriptor);
    }
    if (size === undefined) throw new Error('ZIP条目缺少数据');
    total += size;
    if (total > defaultLimits.maxTotalBytes) throw new Error(`归档总数据超过 ${defaultLimits.maxTotalBytes} 字节限制`);
    if (size > defaultLimits.maxEntryBytes) throw new Error(`归档条目超过 ${defaultLimits.maxEntryBytes} 字节限制`);
  }
  const absolute = path.resolve(archivePath);
  const parent = path.dirname(absolute);
  await mkdir(parent, { recursive: true });
  const temporary = path.join(parent, `.stonemark-transfer-${randomUUID()}.tmp`);
  const zip = new yazl.ZipFile();
  zip.on('error', cause => {
    const output = zip.outputStream as NodeJS.ReadableStream & { destroy?: (error?: Error) => void };
    output.destroy?.(cause instanceof Error ? cause : new Error('归档写入失败'));
  });
  try {
    for (const entry of entries) {
      const name = normalizeTransferPath(entry.path);
      const options = { mode: entry.mode ?? 0o100644 };
      if (entry.sourcePath) zip.addFile(entry.sourcePath, name, options);
      else zip.addBuffer(Buffer.from(entry.bytes!), name, options);
    }
    zip.end();
    await pipeline(zip.outputStream, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
    if(sourceDescriptors.size){
      const staged=await readSafeZip(temporary);
      try{
        for(const [name,descriptor] of sourceDescriptors){
          const item=staged.find(value=>value.path===name);
          if(!item||item.sha256!==descriptor.sha256||item.sizeBytes!==descriptor.sizeBytes)throw new Error('ZIP源文件在写入期间发生变化');
        }
      }finally{await removeSafeZipStage(staged);}
    }
    try {
      await link(temporary, absolute);
      await unlink(temporary);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw cause;
      const targetHandle=await open(absolute,'wx',0o600);
      const ownedIdentity=await targetHandle.stat();
      try {
        await pipeline(createReadStream(temporary),targetHandle.createWriteStream());
        const [sourceHash,targetHash]=await Promise.all([archiveHash(temporary),archiveHash(absolute)]);
        if(sourceHash.sha256!==targetHash.sha256||sourceHash.sizeBytes!==targetHash.sizeBytes)throw new Error('ZIP独占复制结果校验失败');
        await unlink(temporary);
      } catch (fallbackError) {
        await targetHandle.close().catch(()=>undefined);
        const current=await lstat(absolute).catch(()=>undefined);
        if(current?.isFile()&&!current.isSymbolicLink()&&current.dev===ownedIdentity.dev&&current.ino===ownedIdentity.ino)await unlink(absolute).catch(()=>undefined);
        throw fallbackError;
      }
    }
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw cause;
  }
}

export async function readSafeZip(archivePath: string, limits: SafeZipLimits = {}): Promise<SafeZipReadEntry[]> {
  const maximums = { ...defaultLimits, ...limits };
  const canonicalTmp = await realpath(os.tmpdir());
  const stageDirectory = await mkdtemp(path.join(canonicalTmp, 'stonemark-transfer-'));
  const stageStat=await lstat(stageDirectory);
  const resolvedStage=await realpath(stageDirectory);
  if(!stageStat.isDirectory()||stageStat.isSymbolicLink()||(process.platform==='win32'?resolvedStage.toLowerCase()!==stageDirectory.toLowerCase():resolvedStage!==stageDirectory))throw new Error('归档暂存目录创建失败');
  ownedStages.set(stageDirectory,{dev:stageStat.dev,ino:stageStat.ino});
  const entries: SafeZipReadEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let completed = false;
  let zip: yauzl.ZipFile | undefined;
  try {
    const openedZip = await yauzl.openPromise(path.resolve(archivePath), {
      lazyEntries: true,
      validateEntrySizes: true,
      strictFileNames: true,
      decodeStrings: true,
    });
    zip = openedZip;
    await new Promise<void>((resolve, reject) => {
      openedZip.on('error', reject);
      openedZip.on('end', resolve);
      openedZip.on('entry', entry => {
        void (async () => {
          try {
            if (entries.length >= maximums.maxEntries) throw new Error(`归档条目超过 ${maximums.maxEntries} 项限制`);
            const name = normalizeTransferPath(entry.fileName);
            const key = transferPathKey(name);
            if (seen.has(key)) throw new Error('归档条目存在大小写或 Unicode 归一化重名');
            seen.add(key);
            const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
            const fileType = unixMode & 0xf000;
            if (fileType !== 0 && fileType !== 0x8000) throw new Error('归档包含链接或非普通文件条目');
            if (entry.uncompressedSize > maximums.maxEntryBytes) throw new Error(`归档单条目超过 ${maximums.maxEntryBytes} 字节限制`);
            const stream = await openedZip.openReadStreamPromise(entry);
            const stagedPath = path.resolve(stageDirectory, ...name.split('/'));
            if (!stagedPath.startsWith(`${stageDirectory}${path.sep}`)) throw new Error('归档条目越出暂存目录');
            await mkdir(path.dirname(stagedPath), { recursive: true, mode: 0o700 });
            let size = 0;
            const hash = createHash('sha256');
            const limiter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
              size += chunk.length;
              total += chunk.length;
              if (size > maximums.maxEntryBytes || total > maximums.maxTotalBytes) {
                callback(new Error(`归档解压数据超过 ${maximums.maxTotalBytes} 字节总限制`));
                return;
              }
              hash.update(chunk);
              callback(null, chunk);
            } });
            await pipeline(stream, limiter, createWriteStream(stagedPath, { flags: 'wx', mode: 0o600 }));
            if (size !== entry.uncompressedSize) throw new Error('归档条目实际长度与声明不一致');
            entries.push({ path: name, stagedPath, stageDirectory, sizeBytes: size, sha256: hash.digest('hex'), mode: unixMode });
            openedZip.readEntry();
          } catch (cause) {
            reject(cause);
          }
        })();
      });
      openedZip.readEntry();
    });
    if (entries.length === 0) {
      await removeOwnedStage(stageDirectory);
    }
    completed = true;
    return entries;
  } finally {
    zip?.close();
    if (!completed) {
      await removeOwnedStage(stageDirectory).catch(()=>undefined);
    }
  }
}

export async function removeSafeZipStage(entries: SafeZipReadEntry[]): Promise<void> {
  const first = entries[0];
  if (!first) return;
  await removeOwnedStage(first.stageDirectory);
}

export { archiveHash };

export function readSnapshotObjectRows(snapshotPath: string): Array<{ sha256: string; sizeBytes: number }> {
  const data = readSnapshotTransferData(snapshotPath, 'backup');
  return (data.tables.objects as Array<{sha256:string;size_bytes:number}>)
    .map(row => ({ sha256: row.sha256, sizeBytes: row.size_bytes }));
}
