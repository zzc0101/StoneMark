import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, symlink, open } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { WorkspaceObjects, WorkspaceObjectError } from '../src/workspace-service/objects.js';

const root = path.resolve('.artifacts/d02/objects');
await mkdir(root, { recursive: true });
let sequence = 0;
async function fixture() {
  const directory = await mkdtemp(path.join(root, `case-${++sequence}-`));
  return { directory, objects: await WorkspaceObjects.open(directory) };
}
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

test('完整写入、读取并核验 SHA-256 与字节数', async () => {
  const { objects } = await fixture();
  const bytes = Buffer.from('证据内容\0binary');
  const descriptor = await objects.write(bytes);
  assert.deepEqual(descriptor, { sha256: digest(bytes), sizeBytes: bytes.byteLength });
  assert.deepEqual(await objects.read(descriptor), bytes);
});

test('并发写入同一内容安全去重', async () => {
  const { objects, directory } = await fixture();
  const bytes = Buffer.from('concurrent');
  const results = await Promise.all(Array.from({ length: 8 }, () => objects.write(bytes)));
  assert.ok(results.every(r => r.sha256 === digest(bytes)));
  assert.deepEqual((await readdir(path.join(directory, 'objects'))), [digest(bytes)]);
});

test('暂存残留只清理本服务文件，保留未知文件并报告孤儿对象', async () => {
  const { objects, directory } = await fixture();
  const staged = path.join(directory, 'staging', '.stonemark-object-12345678-1234-1234-1234-123456789abc.part');
  const unknown = path.join(directory, 'staging', 'keep-me.tmp');
  await writeFile(staged, 'partial'); await writeFile(unknown, 'keep');
  const orphan = await objects.write(Buffer.from('unreferenced'));
  const result = await objects.recover([]);
  assert.equal(result.removedStagedFiles, 1);
  assert.deepEqual(result.orphanObjects, [orphan.sha256]);
  assert.equal(await readFile(unknown, 'utf8'), 'keep');
});

test('引用对象缺失或损坏会报告，且损坏内容不会被覆盖', async () => {
  const { objects, directory } = await fixture();
  const lost = await objects.write(Buffer.from('lost'));
  const broken = await objects.write(Buffer.from('broken'));
  await rm(path.join(directory, 'objects', lost.sha256));
  await writeFile(path.join(directory, 'objects', broken.sha256), 'tampered');
  const recovered = await objects.recover([lost, broken]);
  assert.deepEqual(recovered.missingObjects, [lost.sha256]);
  assert.deepEqual(recovered.corruptObjects, [broken.sha256]);
  await assert.rejects(objects.read(lost), (e: WorkspaceObjectError) => e.code === 'OBJECT_MISSING');
  await assert.rejects(objects.write(Buffer.from('broken')), (e: WorkspaceObjectError) => e.code === 'OBJECT_CORRUPT');
  assert.equal(await readFile(path.join(directory, 'objects', broken.sha256), 'utf8'), 'tampered');
  await rm(path.join(directory, 'objects', broken.sha256));
  assert.deepEqual(await objects.write(Buffer.from('broken')), broken);
});

test('对象地址不接受路径注入', async () => {
  const { objects, directory } = await fixture();
  await assert.rejects(objects.read({ sha256: '../outside', sizeBytes: 1 }), (e: WorkspaceObjectError) => e.code === 'INVALID_DESCRIPTOR');
});

test('copyVerified目标已存在时保留原文件内容', async () => {
  const { objects, directory } = await fixture();
  const descriptor = await objects.write(Buffer.from('source object'));
  const destination = path.join(directory, 'existing-destination.bin');
  await writeFile(destination, 'caller data');
  await assert.rejects(objects.copyVerified(descriptor, destination));
  assert.equal(await readFile(destination, 'utf8'), 'caller data');
});

test('流式对象校验不返回完整字节，且导入不会覆盖并发出现的同名对象', async () => {
  const { objects, directory } = await fixture();
  const bytes = Buffer.from('verified stream object');
  const descriptor = await objects.write(bytes);
  await objects.verify(descriptor);

  const sourceDirectory = await mkdtemp(path.join(root, 'import-source-'));
  const sourcePath = path.join(sourceDirectory, descriptor.sha256);
  await writeFile(sourcePath, bytes);
  const destination = path.join(directory, 'objects', descriptor.sha256);
  await rm(destination);
  await writeFile(destination, 'concurrent caller bytes');
  await assert.rejects(objects.importVerified(descriptor, sourcePath));
  assert.equal(await readFile(destination, 'utf8'), 'concurrent caller bytes');
});

test('大于64MiB的合并对象可流式导入并校验', async () => {
  const { objects, directory } = await fixture();
  const sourceDirectory = await mkdtemp(path.join(root, 'large-merge-source-'));
  const sourcePath = path.join(sourceDirectory, 'large-object.bin');
  const sizeBytes = 65 * 1024 * 1024;
  const chunk = Buffer.alloc(1024 * 1024);
  const hash = createHash('sha256');
  for (let index = 0; index < 65; index++) hash.update(chunk);
  const descriptor = { sha256: hash.digest('hex'), sizeBytes };
  const handle = await open(sourcePath, 'wx');
  try { await handle.truncate(sizeBytes); } finally { await handle.close(); }

  await objects.importVerified(descriptor, sourcePath);
  await objects.verify(descriptor);
  const originalRead = objects.read;
  objects.read = async () => { throw new Error('recover不应加载完整对象缓冲区'); };
  try {
    const recovered = await objects.recover([descriptor]);
    assert.deepEqual(recovered.corruptObjects, []);
    assert.deepEqual(recovered.missingObjects, []);
  } finally {
    objects.read = originalRead;
  }
  const stat = await (await import('node:fs/promises')).stat(path.join(directory, 'objects', descriptor.sha256));
  assert.equal(stat.size, sizeBytes);
});

test('数据目录联接被拒绝', async t => {
  const { directory } = await fixture();
  const target = path.join(directory, 'target'); await mkdir(target);
  const alias = path.join(directory, 'alias');
  try { await symlink(target, alias, 'junction'); }
  catch (error) { t.skip(`当前环境无法创建目录联接：${String(error)}`); return; }
  await assert.rejects(WorkspaceObjects.open(alias), (e: WorkspaceObjectError) => e.code === 'UNSAFE_DIRECTORY');
});

test('暂存目录替换为联接后拒绝清理外部残留', async t => {
  const { objects, directory } = await fixture();
  const original = path.join(directory, 'staging');
  const moved = path.join(directory, 'staging-original');
  const outside = path.join(directory, 'outside-staging');
  await mkdir(outside);
  const externalTemp = path.join(outside, '.stonemark-object-12345678-1234-1234-1234-123456789abc.part');
  await writeFile(externalTemp, 'keep');
  const { rename: move } = await import('node:fs/promises');
  await move(original, moved);
  try { await symlink(outside, original, 'junction'); }
  catch (error) { await move(moved, original); t.skip(`当前权限无法创建目录联接：${String(error)}`); return; }
  await assert.rejects(objects.recover([]), (e: WorkspaceObjectError) => e.code === 'UNSAFE_DIRECTORY');
  assert.equal(await readFile(externalTemp, 'utf8'), 'keep');
});

test('文件软链接对象拒绝读取和覆盖', async t => {
  const bytes = Buffer.from('outside object');
  const hash = digest(bytes);
  const fixtureRoot = path.join(root, `link-target-${++sequence}`);
  await mkdir(fixtureRoot, { recursive: true });
  await writeFile(path.join(fixtureRoot, hash), bytes);
  const { objects: safeObjects, directory: safeDir } = await fixture();
  try { await symlink(path.join(fixtureRoot, hash), path.join(safeDir, 'objects', hash), 'file'); }
  catch (error) { t.skip(`当前权限无法创建文件软链接：${String(error)}`); return; }
  const descriptor = { sha256: hash, sizeBytes: bytes.byteLength };
  await assert.rejects(safeObjects.read(descriptor), (e: WorkspaceObjectError) => e.code === 'OBJECT_CORRUPT');
  assert.deepEqual((await safeObjects.recover([descriptor])).missingObjects, [hash]);
  await assert.rejects(safeObjects.write(bytes), (e: WorkspaceObjectError) => e.code === 'OBJECT_CORRUPT');
});
