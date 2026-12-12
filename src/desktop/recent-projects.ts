import path from 'node:path';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export type RecentProject = { workspaceId: string; name: string; lastOpenedAt: string };
const idPattern = /^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,159}$/u;
function fileFor(directory: string, workspaceId: string): string {
  if (!idPattern.test(workspaceId)) throw new Error('工作区标识无效');
  return path.join(directory, `${Buffer.from(workspaceId).toString('hex')}.json`);
}
export async function readRecentProject(directory: string, workspaceId: string): Promise<RecentProject | null> {
  try {
    const value = JSON.parse(await readFile(fileFor(directory, workspaceId), 'utf8')) as Partial<RecentProject>;
    if (value.workspaceId !== workspaceId || typeof value.name !== 'string' || typeof value.lastOpenedAt !== 'string' || !Number.isFinite(Date.parse(value.lastOpenedAt))) return null;
    return { workspaceId, name: value.name, lastOpenedAt: value.lastOpenedAt };
  } catch { return null; }
}
export async function writeRecentProject(directory: string, workspaceId: string, name: string): Promise<void> {
  let temporary: string | null = null;
  try {
    const target = fileFor(directory, workspaceId);
    await mkdir(directory, { recursive: true });
    temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ workspaceId, name, lastOpenedAt: new Date().toISOString() }), { flag: 'wx' });
    await rename(temporary, target);
  } catch { if (temporary) await unlink(temporary).catch(() => undefined); }
}
