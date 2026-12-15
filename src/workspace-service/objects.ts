import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink, realpath, chmod, link } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { normalizeSystemRootPath } from './management-key.js';

export type ObjectDescriptor = { sha256: string; sizeBytes: number };
export type ObjectRecovery = { removedStagedFiles: number; missingObjects: string[]; corruptObjects: string[]; orphanObjects: string[] };

export class WorkspaceObjectError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'WorkspaceObjectError'; }
}

const hashBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const validHash = (hash: string) => /^[a-f0-9]{64}$/.test(hash);

async function checkedDirectory(target: string, create: boolean): Promise<string> {
  const absolute = normalizeSystemRootPath(target);
  const parsed = path.parse(absolute);
  let cursor = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      const stat = await lstat(cursor);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new WorkspaceObjectError('对象存储目录包含软链接、目录联接或非目录节点。', 'UNSAFE_DIRECTORY');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (!create) throw new WorkspaceObjectError('对象存储目录不存在。', 'MISSING_DIRECTORY');
      await mkdir(cursor, { mode: 0o700 });
      if (process.platform !== 'win32') await chmod(cursor, 0o700);
    }
  }
  const actual = await realpath(absolute);
  if (actual !== absolute) throw new WorkspaceObjectError('对象存储目录真实路径不匹配。', 'UNSAFE_DIRECTORY');
  return actual;
}

export class WorkspaceObjects {
  private readonly writes = new Map<string, Promise<ObjectDescriptor>>();
  private constructor(private readonly root: string, private readonly objectsDirectory: string, private readonly stagingDirectory: string, private readonly objectIdentity: { dev: number; ino: number }, private readonly stagingIdentity: { dev: number; ino: number }) {}

  static async open(dataDirectory: string): Promise<WorkspaceObjects> {
    const root = await checkedDirectory(dataDirectory, true);
    const objectsDirectory = await checkedDirectory(path.join(root, 'objects'), true);
    const stagingDirectory = await checkedDirectory(path.join(root, 'staging'), true);
    const [objectStat, stagingStat] = await Promise.all([lstat(objectsDirectory), lstat(stagingDirectory)]);
    return new WorkspaceObjects(root, objectsDirectory, stagingDirectory, { dev: objectStat.dev, ino: objectStat.ino }, { dev: stagingStat.dev, ino: stagingStat.ino });
  }

  private async assertDirectory(directory: string, identity: { dev: number; ino: number }): Promise<void> {
    try {
      const stat = await lstat(directory);
      const actual = await realpath(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || actual !== directory || (actual !== this.root && !actual.startsWith(`${this.root}${path.sep}`)) || stat.dev !== identity.dev || stat.ino !== identity.ino) throw new WorkspaceObjectError('对象存储目录锚点已改变或越界。', 'UNSAFE_DIRECTORY');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new WorkspaceObjectError('对象存储目录锚点缺失。', 'UNSAFE_DIRECTORY');
      throw error;
    }
  }

  write(bytes: Uint8Array): Promise<ObjectDescriptor> {
    const sha256 = hashBytes(bytes);
    const existing = this.writes.get(sha256);
    if (existing) return existing.then(descriptor => {
      if (descriptor.sizeBytes !== bytes.byteLength) throw new WorkspaceObjectError('对象哈希冲突导致字节数不匹配。', 'OBJECT_CORRUPT');
      return descriptor;
    });
    const pending = this.writeOne(bytes, sha256);
    this.writes.set(sha256, pending);
    void pending.finally(() => { if (this.writes.get(sha256) === pending) this.writes.delete(sha256); }).catch(() => undefined);
    return pending;
  }

  private async writeOne(bytes: Uint8Array, sha256: string): Promise<ObjectDescriptor> {
    const descriptor = { sha256, sizeBytes: bytes.byteLength };
    const temp = path.join(this.stagingDirectory, `.stonemark-object-${randomUUID()}.part`);
    const finalPath = path.join(this.objectsDirectory, sha256);
    let handle;
    try {
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
      await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
      handle = await open(temp, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
      const staged = await open(temp, 'r');
      let persisted: Buffer;
      try { persisted = await staged.readFile(); } finally { await staged.close(); }
      if (hashBytes(persisted) !== sha256 || persisted.byteLength !== descriptor.sizeBytes) throw new WorkspaceObjectError('暂存对象校验失败。', 'CORRUPT_STAGING');
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
      await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
      try { await this.verifyExisting(finalPath, descriptor); }
      catch (error) {
        if ((error as WorkspaceObjectError).code !== 'OBJECT_MISSING') throw error;
        await rename(temp, finalPath);
      }
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity).then(() => unlink(temp)).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as WorkspaceObjectError).code !== 'UNSAFE_DIRECTORY') throw error; });
      return descriptor;
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity).then(() => unlink(temp)).catch(() => undefined);
      throw error;
    }
  }

  async read(object: ObjectDescriptor): Promise<Buffer> {
    this.validateDescriptor(object);
    const file = path.join(this.objectsDirectory, object.sha256);
    const bytes = await this.readVerifiedFile(file, object);
    if (bytes.byteLength !== object.sizeBytes || hashBytes(bytes) !== object.sha256) throw new WorkspaceObjectError('已登记对象内容损坏。', 'OBJECT_CORRUPT');
    return bytes;
  }

  async verify(object: ObjectDescriptor): Promise<void> {
    this.validateDescriptor(object);
    await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
    await this.verifyFile(path.join(this.objectsDirectory, object.sha256), object);
  }

  async copyVerified(object: ObjectDescriptor, destination: string): Promise<void> {
    this.validateDescriptor(object);
    await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
    const source = path.join(this.objectsDirectory, object.sha256);
    const sourceStat = await lstat(source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size !== object.sizeBytes) {
      throw new WorkspaceObjectError('对象文件类型或大小与索引不符。', 'OBJECT_CORRUPT');
    }
    const hash = createHash('sha256');
    let size = 0;
    let destinationHandle: Awaited<ReturnType<typeof open>> | undefined;
    let createdIdentity: { dev: number; ino: number } | undefined;
    const verify = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.byteLength;
      hash.update(chunk);
      callback(null, chunk);
    } });
    try {
      destinationHandle = await open(destination, 'wx', 0o600);
      const createdStat = await destinationHandle.stat();
      createdIdentity = { dev: createdStat.dev, ino: createdStat.ino };
      await pipeline(createReadStream(source), verify, destinationHandle.createWriteStream());
      destinationHandle = undefined;
      if (size !== object.sizeBytes || hash.digest('hex') !== object.sha256) {
        throw new WorkspaceObjectError('对象内容摘要与索引不符。', 'OBJECT_CORRUPT');
      }
      await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
    } catch (cause) {
      await destinationHandle?.close().catch(() => undefined);
      if (createdIdentity) {
        const current = await lstat(destination).catch(() => undefined);
        if (current?.isFile() && !current.isSymbolicLink() && current.dev === createdIdentity.dev && current.ino === createdIdentity.ino) {
          await unlink(destination).catch(() => undefined);
        }
      }
      if ((cause as WorkspaceObjectError).code === 'OBJECT_CORRUPT') throw cause;
      throw new WorkspaceObjectError('无法安全复制归档对象。', 'OBJECT_COPY_FAILED');
    }
  }

  async importVerified(object: ObjectDescriptor, sourcePath: string): Promise<void> {
    this.validateDescriptor(object);
    await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
    const sourceStat = await lstat(sourcePath);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size !== object.sizeBytes) {
      throw new WorkspaceObjectError('归档对象文件类型或大小无效。', 'OBJECT_CORRUPT');
    }
    const temporary = path.join(this.stagingDirectory, `.stonemark-object-${randomUUID()}.part`);
    const destination = path.join(this.objectsDirectory, object.sha256);
    const hash = createHash('sha256');
    let size = 0;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    let createdIdentity: { dev: number; ino: number } | undefined;
    const verify = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.byteLength;
      hash.update(chunk);
      callback(null, chunk);
    } });
    try {
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
      handle = await open(temporary, 'wx', 0o600);
      const tempStat = await handle.stat();
      createdIdentity = { dev: tempStat.dev, ino: tempStat.ino };
      await pipeline(createReadStream(sourcePath), verify, handle.createWriteStream());
      handle = undefined;
      if (size !== object.sizeBytes || hash.digest('hex') !== object.sha256) {
        throw new WorkspaceObjectError('归档对象摘要校验失败。', 'OBJECT_CORRUPT');
      }
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
      await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
      try {
        await link(temporary, destination);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
        await this.verifyFile(destination, object);
      }
      await unlink(temporary);
    } catch (cause) {
      await handle?.close().catch(() => undefined);
      if (createdIdentity) {
        const current = await lstat(temporary).catch(() => undefined);
        if (current?.isFile() && !current.isSymbolicLink() && current.dev === createdIdentity.dev && current.ino === createdIdentity.ino) {
          await unlink(temporary).catch(() => undefined);
        }
      }
      if ((cause as WorkspaceObjectError).code) throw cause;
      throw new WorkspaceObjectError('无法安全导入归档对象。', 'OBJECT_IMPORT_FAILED');
    }
  }

  async recover(refs: readonly ObjectDescriptor[]): Promise<ObjectRecovery> {
    const recovery: ObjectRecovery = { removedStagedFiles: 0, missingObjects: [], corruptObjects: [], orphanObjects: [] };
    const referenced = new Map<string, ObjectDescriptor>();
    for (const ref of refs) { this.validateDescriptor(ref); referenced.set(ref.sha256, ref); }
    await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
    for (const entry of await readdir(this.stagingDirectory, { withFileTypes: true })) {
      if (!/^\.stonemark-object-[0-9a-f-]{36}\.part$/i.test(entry.name) || !entry.isFile()) continue;
      const full = path.join(this.stagingDirectory, entry.name);
      const stat = await lstat(full);
      await this.assertDirectory(this.stagingDirectory, this.stagingIdentity);
      if (stat.isFile() && !stat.isSymbolicLink()) { await unlink(full); recovery.removedStagedFiles++; }
    }
    await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
    const existing = new Set<string>();
    for (const entry of await readdir(this.objectsDirectory, { withFileTypes: true })) {
      if (!validHash(entry.name) || !entry.isFile()) continue;
      const full = path.join(this.objectsDirectory, entry.name);
      const stat = await lstat(full);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      existing.add(entry.name);
      const ref = referenced.get(entry.name);
      if (!ref) recovery.orphanObjects.push(entry.name);
      else {
        try { await this.verify(ref); }
        catch (error) {
          const code = (error as WorkspaceObjectError).code;
          if (code === 'OBJECT_CORRUPT') recovery.corruptObjects.push(entry.name);
          if (code === 'OBJECT_MISSING') existing.delete(entry.name);
        }
      }
    }
    for (const hash of referenced.keys()) if (!existing.has(hash)) recovery.missingObjects.push(hash);
    return recovery;
  }

  private validateDescriptor(object: ObjectDescriptor): void {
    if (!object || !validHash(object.sha256) || !Number.isSafeInteger(object.sizeBytes) || object.sizeBytes < 0) throw new WorkspaceObjectError('对象描述无效。', 'INVALID_DESCRIPTOR');
  }

  private async verifyExisting(file: string, descriptor: ObjectDescriptor): Promise<void> {
    await this.verifyFile(file, descriptor);
  }

  private async verifyFile(file: string, descriptor: ObjectDescriptor): Promise<void> {
    const sameFileIdentity = (left: { dev: number; ino: number }, right: { dev: number; ino: number }) =>
      left.ino === right.ino && (process.platform === 'win32' || left.dev === right.dev);
    const assertFile = async () => {
      const stat = await lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== descriptor.sizeBytes) {
        throw new WorkspaceObjectError('对象文件类型或大小与登记信息不符。', 'OBJECT_CORRUPT');
      }
      const actual = await realpath(file);
      if (actual !== file || path.dirname(actual) !== this.objectsDirectory) {
        throw new WorkspaceObjectError('对象真实路径越出对象目录。', 'OBJECT_CORRUPT');
      }
      return stat;
    };

    let before;
    try { before = await assertFile(); }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new WorkspaceObjectError('已登记对象文件缺失。', 'OBJECT_MISSING');
      }
      throw cause;
    }
    const handle = await open(file, 'r');
    const hash = createHash('sha256');
    let size = 0;
    const verify = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.byteLength;
      hash.update(chunk);
      callback(null, chunk);
    } });
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== descriptor.sizeBytes || !sameFileIdentity(opened, before)) {
        throw new WorkspaceObjectError('对象文件在校验期间发生变化。', 'OBJECT_CORRUPT');
      }
      await pipeline(
        createReadStream(file, { fd: handle.fd, autoClose: false }),
        verify,
        new Transform({ transform(_chunk, _encoding, callback) { callback(); } }),
      );
      const after = await assertFile();
      if (!sameFileIdentity(after, before) || size !== descriptor.sizeBytes || hash.digest('hex') !== descriptor.sha256) {
        throw new WorkspaceObjectError('对象摘要与登记信息不符。', 'OBJECT_CORRUPT');
      }
    } finally {
      await handle.close();
    }
  }

  private async readVerifiedFile(file: string, descriptor: ObjectDescriptor): Promise<Buffer> {
    const assertAnchor = async () => {
      await this.assertDirectory(this.objectsDirectory, this.objectIdentity);
      const stat = await lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new WorkspaceObjectError('对象不是安全的普通文件。', 'OBJECT_CORRUPT');
      if (stat.size !== descriptor.sizeBytes) throw new WorkspaceObjectError('对象大小与登记信息不符。', 'OBJECT_CORRUPT');
      const actual = await realpath(file);
      if (path.dirname(actual) !== this.objectsDirectory || actual !== file) throw new WorkspaceObjectError('对象真实路径越出对象目录。', 'OBJECT_CORRUPT');
    };
    try { await assertAnchor(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new WorkspaceObjectError('已登记对象文件缺失。', 'OBJECT_MISSING');
      throw error;
    }
    let handle;
    try {
      handle = await open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== descriptor.sizeBytes) throw new WorkspaceObjectError('对象大小与登记信息不符。', 'OBJECT_CORRUPT');
      const bytes = await handle.readFile();
      await assertAnchor();
      return bytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new WorkspaceObjectError('已登记对象文件缺失。', 'OBJECT_MISSING');
      throw error;
    } finally { await handle?.close(); }
  }
}
