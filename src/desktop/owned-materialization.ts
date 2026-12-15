import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { idSchema } from '../contracts/index.js';
import type { MaterializationAckInput, MaterializationStatus as WorkspaceMaterializationStatus } from '../contracts/workspace-transfer.js';

export type MaterializationReceipt = {
  operationId: string;
  workspaceId: string;
  revisionId: string;
  targetDirectory: string;
  targetIdentity: string;
  parentDirectory: string;
  parentIdentity: string;
  completionMarkerPath: string;
};

export type MaterializationStatus = WorkspaceMaterializationStatus;

export type MaterializationAck = MaterializationAckInput;

type JournalEntry = {
  operationId: string;
  workspaceId: string;
  revisionId: string;
  root: string;
  rootIdentity: string;
  targetDirectory: string;
  state: 'pending' | 'acking';
  receipt?: MaterializationReceipt;
};

type Journal = { format: 'stonemark-owned-materializations'; version: 1; ownerPid: number; ownerSessionId: string; entries: JournalEntry[] };
type JournalFile = { path: string; journal: Journal };

const ownerSessionPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const identityPattern = /^[0-9]+:[0-9]+$/;

function isContractId(value: unknown): value is string {
  return idSchema.safeParse(value).success;
}

/** 只管理桌面自己登记的原型物化目录；普通workspace transfer目录不会进入此journal。 */
export class OwnedMaterializationJournal {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly journalDirectory: string;
  private readonly journalPrefix: string;
  private readonly activeOperations = new Set<string>();
  private readonly ownerSessionId: string;
  private readonly ownerPid: number;
  private readonly journalPath: string;

  constructor(journalPath: string, private readonly temporaryDirectory: string, owner?: { pid?: number; sessionId?: string }) {
    if (!path.isAbsolute(journalPath) || !path.isAbsolute(temporaryDirectory)) throw new Error('物化清理目录必须是绝对路径');
    this.journalDirectory = path.dirname(journalPath);
    this.journalPrefix = `${path.basename(journalPath, path.extname(journalPath))}.`;
    this.ownerPid = owner?.pid ?? process.pid;
    this.ownerSessionId = owner?.sessionId ?? randomUUID();
    if (!Number.isSafeInteger(this.ownerPid) || this.ownerPid < 1 || !ownerSessionPattern.test(this.ownerSessionId)) throw new Error('物化清理owner无效');
    this.journalPath = path.join(this.journalDirectory, `${this.journalPrefix}${this.ownerPid}.${this.ownerSessionId}.json`);
  }

  getJournalFilePath(): string { return this.journalPath; }

  async create(input: { workspaceId: string; revisionId: string; kind: 'export' | 'inspect' }): Promise<{ operationId: string; root: string; targetDirectory: string }> {
    return await this.serial(async () => {
      const tempRoot = await realpath(this.temporaryDirectory);
      const root = await mkdtemp(path.join(tempRoot, `stonemark-prototype-${input.kind}-`));
      const operationId = randomUUID();
      try {
        if (!isContractId(input.workspaceId) || !/^R[1-9][0-9]*$/.test(input.revisionId)) throw new Error('物化清理登记身份无效');
        const targetDirectory = path.join(root, 'revision');
        const info = await lstat(root, { bigint: true });
        if (!info.isDirectory() || info.isSymbolicLink() || normalize(await realpath(root)) !== normalize(root)) throw new Error('物化临时目录身份无效');
        const journal = await this.read();
        const entry: JournalEntry = {
          operationId, workspaceId: input.workspaceId, revisionId: input.revisionId,
          root, rootIdentity: `${info.dev}:${info.ino}`, targetDirectory, state: 'pending',
        };
        await this.write({ ...journal, entries: [...journal.entries, entry] });
        this.activeOperations.add(operationId);
        return { operationId, root, targetDirectory };
      } catch (error) {
        const info = await lstat(root, { bigint: true }).catch(() => undefined);
        if (info?.isDirectory() && !info.isSymbolicLink() && normalize(await realpath(root).catch(() => '')) === normalize(root)) {
          await rm(root, { recursive: true, force: true }).catch(() => undefined);
        }
        throw error;
      }
    });
  }

  async register(input: { operationId?: string; workspaceId: string; revisionId: string; root: string; targetDirectory: string }): Promise<string> {
    return await this.serial(async () => {
      const root = await this.validateNewRoot(input.root, input.targetDirectory);
      const operationId = input.operationId ?? randomUUID();
      if (!isContractId(operationId) || !isContractId(input.workspaceId) || !/^R[1-9][0-9]*$/.test(input.revisionId)) throw new Error('物化清理登记身份无效');
      const current = await this.read();
      if (current.entries.some(entry => entry.operationId === operationId)) throw new Error('物化操作编号已被占用');
      const entry: JournalEntry = {
        operationId,
        workspaceId: input.workspaceId,
        revisionId: input.revisionId,
        root,
        rootIdentity: await directoryIdentity(root),
        targetDirectory: path.join(root, 'revision'),
        state: 'pending',
      };
      await this.write({ ...current, entries: [...current.entries, entry] });
      this.activeOperations.add(operationId);
      return operationId;
    });
  }

  async reconcile(
    operationId: string,
    getStatus: (workspaceId: string, operationId: string) => Promise<MaterializationStatus>,
    acknowledge: (workspaceId: string, input: MaterializationAck) => Promise<void>,
  ): Promise<'cleaned' | 'pending' | 'identity-changed' | 'unknown'> {
    if (this.activeOperations.has(operationId)) return 'pending';
    return await this.reconcileAt(this.journalPath, operationId, getStatus, acknowledge);
  }

  /** 由当前导出/预检handler finally调用，结束本地使用后才允许回收。 */
  async finalize(
    operationId: string,
    getStatus: (workspaceId: string, operationId: string) => Promise<MaterializationStatus>,
    acknowledge: (workspaceId: string, input: MaterializationAck) => Promise<void>,
  ): Promise<'cleaned' | 'pending' | 'identity-changed' | 'unknown'> {
    const result = await this.reconcileAt(this.journalPath, operationId, getStatus, acknowledge);
    this.activeOperations.delete(operationId);
    return result;
  }

  private async reconcileAt(
    journalPath: string,
    operationId: string,
    getStatus: (workspaceId: string, operationId: string) => Promise<MaterializationStatus>,
    acknowledge: (workspaceId: string, input: MaterializationAck) => Promise<void>,
  ): Promise<'cleaned' | 'pending' | 'identity-changed' | 'unknown'> {
    return await this.serial(async () => {
      const journal = await this.read(journalPath);
      const entry = journal.entries.find(item => item.operationId === operationId);
      if (!entry) return 'unknown';
      let status: MaterializationStatus;
      try { status = await getStatus(entry.workspaceId, entry.operationId); }
      catch { return 'pending'; }

      if (status.state === 'notFound') {
        if (entry.state === 'acking' && entry.receipt) {
          if (!await this.removeOwnedRoot(entry)) return 'identity-changed';
          await this.removeEntry(entry.operationId, journalPath);
          return 'cleaned';
        }
        const empty = await this.removeEmptyOwnedRoot(entry);
        if (empty === 'identity-changed') return empty;
        if (empty === 'cleaned') await this.removeEntry(entry.operationId, journalPath);
        return empty;
      }
      if (status.state === 'failed') {
        const empty = await this.removeEmptyOwnedRoot(entry);
        if (empty === 'identity-changed') return empty;
        if (empty === 'cleaned') await this.removeEntry(entry.operationId, journalPath);
        return empty;
      }
      if (status.state !== 'complete') return 'pending';

      if (!isCompleteReceipt(status)) return 'identity-changed';
      const receipt = status;
      if (!sameReceipt(entry, receipt) || !await this.verifyCompletion(receipt)) return 'identity-changed';
      const acking: JournalEntry = { ...entry, state: 'acking', receipt };
      await this.replaceEntry(acking, journalPath);
      const ackInput: MaterializationAck = {
        operationId: receipt.operationId,
        targetDirectory: receipt.targetDirectory,
        targetIdentity: receipt.targetIdentity,
        parentDirectory: receipt.parentDirectory,
        parentIdentity: receipt.parentIdentity,
        completionMarkerPath: receipt.completionMarkerPath,
      };
      try { await acknowledge(entry.workspaceId, ackInput); }
      catch { return 'pending'; }
      if (!await this.removeOwnedRoot(acking)) return 'identity-changed';
      await this.removeEntry(entry.operationId, journalPath);
      return 'cleaned';
    });
  }

  async recover(
    workspaceId: string,
    getStatus: (workspaceId: string, operationId: string) => Promise<MaterializationStatus>,
    acknowledge: (workspaceId: string, input: MaterializationAck) => Promise<void>,
  ): Promise<Array<{ operationId: string; result: 'cleaned' | 'pending' | 'identity-changed' }>> {
    const files = await this.listRecoverableJournals();
    const results: Array<{ operationId: string; result: 'cleaned' | 'pending' | 'identity-changed' }> = [];
    for (const file of files) {
      for (const entry of file.journal.entries.filter(item => item.workspaceId === workspaceId)) {
        if (file.path === this.journalPath && this.activeOperations.has(entry.operationId)) continue;
        const result = await this.reconcileAt(file.path, entry.operationId, getStatus, acknowledge);
        if (result !== 'unknown') results.push({ operationId: entry.operationId, result });
      }
    }
    return results;
  }

  async recoverAll(
    getStatus: (workspaceId: string, operationId: string) => Promise<MaterializationStatus>,
    acknowledge: (workspaceId: string, input: MaterializationAck) => Promise<void>,
  ): Promise<Array<{ operationId: string; result: 'cleaned' | 'pending' | 'identity-changed' }>> {
    const files = await this.listRecoverableJournals();
    const results: Array<{ operationId: string; result: 'cleaned' | 'pending' | 'identity-changed' }> = [];
    for (const file of files) {
      for (const entry of file.journal.entries) {
        if (file.path === this.journalPath && this.activeOperations.has(entry.operationId)) continue;
        const result = await this.reconcileAt(file.path, entry.operationId, getStatus, acknowledge);
        if (result !== 'unknown') results.push({ operationId: entry.operationId, result });
      }
    }
    return results;
  }

  async waitForWrites(): Promise<void> { await this.queue.catch(() => undefined); }

  private async listRecoverableJournals(): Promise<JournalFile[]> {
    await mkdir(this.journalDirectory, { recursive: true, mode: 0o700 });
    const names = await readdir(this.journalDirectory);
    const files: JournalFile[] = [];
    for (const name of names) {
      if (!name.startsWith(this.journalPrefix) || !name.endsWith('.json')) continue;
      const filePath = path.join(this.journalDirectory, name);
      let journal: Journal;
      try { journal = await this.read(filePath); } catch { continue; }
      if (filePath !== this.journalPath && ownerMayBeAlive(journal.ownerPid)) continue;
      files.push({ path: filePath, journal });
    }
    return files;
  }

  private async removeEmptyOwnedRoot(entry: JournalEntry): Promise<'cleaned' | 'pending' | 'identity-changed'> {
    try {
      const root = path.resolve(entry.root);
      const tempRoot = await realpath(this.temporaryDirectory);
      if (normalize(path.dirname(root)) !== normalize(tempRoot) || !/^stonemark-prototype-(?:export|inspect)-/.test(path.basename(root))) return 'identity-changed';
      const info = await lstat(root, { bigint: true }).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(error));
      if (!info) return 'cleaned';
      if (!info.isDirectory() || info.isSymbolicLink() || `${info.dev}:${info.ino}` !== entry.rootIdentity || normalize(await realpath(root)) !== normalize(root)) return 'identity-changed';
      const contents = await readdir(root);
      if (contents.length > 0) return 'pending';
      await rmdir(root);
      return 'cleaned';
    } catch { return 'pending'; }
  }

  private async validateNewRoot(rootInput: string, targetInput: string): Promise<string> {
    const tempRoot = await realpath(this.temporaryDirectory);
    const root = path.resolve(rootInput);
    if (normalize(path.dirname(root)) !== normalize(tempRoot) || !/^stonemark-prototype-(?:export|inspect)-/.test(path.basename(root))) throw new Error('物化临时目录不属于本应用');
    const info = await lstat(root, { bigint: true });
    const realRoot = await realpath(root);
    if (!info.isDirectory() || info.isSymbolicLink() || normalize(realRoot) !== normalize(root)) throw new Error('物化临时目录身份无效');
    if (normalize(path.resolve(targetInput)) !== normalize(path.join(root, 'revision'))) throw new Error('物化目标不属于登记的临时目录');
    return realRoot;
  }

  private async verifyCompletion(receipt: MaterializationReceipt): Promise<boolean> {
    try {
      if (!isContractId(receipt.operationId) || !isContractId(receipt.workspaceId)
        || !identityPattern.test(receipt.targetIdentity) || !identityPattern.test(receipt.parentIdentity)) return false;
      const root = path.resolve(path.dirname(receipt.targetDirectory));
      if (normalize(path.resolve(receipt.parentDirectory)) !== normalize(root)
        || normalize(path.resolve(receipt.completionMarkerPath)) !== normalize(`${receipt.targetDirectory}.stonemark-materialization.json`)) return false;
      const rootInfo = await lstat(root, { bigint: true });
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || `${rootInfo.dev}:${rootInfo.ino}` !== receipt.parentIdentity || normalize(await realpath(root)) !== normalize(root)) return false;
      const targetInfo = await lstat(receipt.targetDirectory, { bigint: true });
      if (!targetInfo.isDirectory() || targetInfo.isSymbolicLink() || `${targetInfo.dev}:${targetInfo.ino}` !== receipt.targetIdentity || normalize(await realpath(receipt.targetDirectory)) !== normalize(receipt.targetDirectory)) return false;
      const markerInfo = await lstat(receipt.completionMarkerPath);
      if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || normalize(await realpath(receipt.completionMarkerPath)) !== normalize(receipt.completionMarkerPath)) return false;
      const marker = JSON.parse(await readFile(receipt.completionMarkerPath, 'utf8')) as Record<string, unknown>;
      return marker.format === 'stonemark-materialization-complete'
        && marker.version === 1
        && marker.operationId === receipt.operationId
        && marker.workspaceId === receipt.workspaceId
        && marker.revisionId === receipt.revisionId
        && normalize(String(marker.targetDirectory)) === normalize(receipt.targetDirectory)
        && marker.targetIdentity === receipt.targetIdentity
        && normalize(String(marker.parentDirectory)) === normalize(receipt.parentDirectory)
        && marker.parentIdentity === receipt.parentIdentity
        && typeof marker.serviceInstanceId === 'string'
        && Number.isSafeInteger(marker.servicePid)
        && typeof marker.completedAt === 'string'
        && Number.isFinite(Date.parse(marker.completedAt));
    } catch { return false; }
  }

  private async removeOwnedRoot(entry: JournalEntry): Promise<boolean> {
    try {
      const root = path.resolve(entry.root);
      const tempRoot = await realpath(this.temporaryDirectory);
      if (normalize(path.dirname(root)) !== normalize(tempRoot) || !/^stonemark-prototype-(?:export|inspect)-/.test(path.basename(root))) return false;
      const info = await lstat(root, { bigint: true }).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(error));
      if (!info) return true;
      if (!info.isDirectory() || info.isSymbolicLink() || `${info.dev}:${info.ino}` !== entry.rootIdentity || normalize(await realpath(root)) !== normalize(root)) return false;
      await rm(root, { recursive: true, force: false });
      return true;
    } catch { return false; }
  }

  private async read(journalPath = this.journalPath): Promise<Journal> {
    try {
      const info = await lstat(journalPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('物化清理journal不是普通文件');
      const parsed = JSON.parse(await readFile(journalPath, 'utf8')) as Journal;
      if (parsed.format !== 'stonemark-owned-materializations' || parsed.version !== 1 || !Number.isSafeInteger(parsed.ownerPid) || !ownerSessionPattern.test(parsed.ownerSessionId) || !Array.isArray(parsed.entries)) throw new Error('物化清理journal格式无效');
      for (const item of parsed.entries) {
        if (!item || !isContractId(item.operationId) || !isContractId(item.workspaceId) || !/^R[1-9][0-9]*$/.test(item.revisionId)
          || typeof item.root !== 'string' || !path.isAbsolute(item.root) || !identityPattern.test(item.rootIdentity)
          || typeof item.targetDirectory !== 'string' || !path.isAbsolute(item.targetDirectory)
          || !['pending', 'acking'].includes(item.state)
          || (item.state === 'acking' && !item.receipt)
          || (item.receipt !== undefined && !sameReceipt(item, item.receipt))) throw new Error('物化清理journal记录无效');
      }
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { format: 'stonemark-owned-materializations', version: 1, ownerPid: this.ownerPid, ownerSessionId: this.ownerSessionId, entries: [] };
      throw error;
    }
  }

  private async write(journal: Journal, journalPath = this.journalPath): Promise<void> {
    await mkdir(path.dirname(journalPath), { recursive: true, mode: 0o700 });
    const temporary = `${journalPath}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(journal)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try { await rename(temporary, journalPath); }
    catch (error) { await rm(temporary, { force: true }).catch(() => undefined); throw error; }
  }

  private async replaceEntry(entry: JournalEntry, journalPath = this.journalPath): Promise<void> {
    const journal = await this.read(journalPath);
    const index = journal.entries.findIndex(item => item.operationId === entry.operationId);
    if (index < 0) throw new Error('物化清理登记已失效');
    const entries = [...journal.entries];
    entries[index] = entry;
    await this.write({ ...journal, entries }, journalPath);
  }

  private async removeEntry(operationId: string, journalPath = this.journalPath): Promise<void> {
    const journal = await this.read(journalPath);
    const entries = journal.entries.filter(item => item.operationId !== operationId);
    if (entries.length === 0) {
      await rm(journalPath, { force: true });
      return;
    }
    await this.write({ ...journal, entries }, journalPath);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function ownerMayBeAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ESRCH';
  }
}

export async function directoryIdentity(directory: string): Promise<string> {
  const info = await lstat(directory, { bigint: true });
  return `${info.dev}:${info.ino}`;
}

function sameReceipt(entry: JournalEntry, receipt: MaterializationReceipt): boolean {
  return receipt.operationId === entry.operationId
    && receipt.workspaceId === entry.workspaceId
    && receipt.revisionId === entry.revisionId
    && normalize(receipt.targetDirectory) === normalize(entry.targetDirectory)
    && normalize(receipt.parentDirectory) === normalize(entry.root)
    && receipt.parentIdentity === entry.rootIdentity
    && normalize(receipt.completionMarkerPath) === normalize(`${entry.targetDirectory}.stonemark-materialization.json`)
    && identityPattern.test(receipt.targetIdentity);
}

function isCompleteReceipt(status: MaterializationStatus): status is MaterializationStatus & MaterializationReceipt {
  return status.state === 'complete'
    && isContractId(status.operationId)
    && isContractId(status.workspaceId)
    && typeof status.revisionId === 'string'
    && typeof status.targetDirectory === 'string'
    && typeof status.targetIdentity === 'string'
    && typeof status.parentDirectory === 'string'
    && typeof status.parentIdentity === 'string'
    && typeof status.completionMarkerPath === 'string';
}

export function isMacSystemRootSymlink(value: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'darwin') return false;
  const resolved = platform === process.platform ? path.resolve(value) : path.posix.resolve(value);
  return resolved === '/tmp' || resolved === '/var' || resolved === '/etc';
}

export async function resolveSafeLocalDirectory(
  directory: string,
  errorMessage = '保存位置必须是普通本地目录',
): Promise<string> {
  const resolved = path.resolve(directory);
  const info = await lstat(resolved);
  const real = await realpath(resolved);
  const allowedSystemLink = isMacSystemRootSymlink(resolved) && info.isSymbolicLink();
  if (allowedSystemLink) {
    const realInfo = await lstat(real);
    if (!realInfo.isDirectory() || realInfo.isSymbolicLink() || !sameLocalPath(real, resolved)) {
      throw new Error(errorMessage);
    }
    return real;
  }
  if (!info.isDirectory() || info.isSymbolicLink() || !sameLocalPath(real, resolved)) {
    throw new Error(errorMessage);
  }
  return real;
}

export function normalizeLocalPath(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const resolved = platform === process.platform ? path.resolve(value) : path.win32.resolve(value);
    return path.win32.normalize(resolved).toLocaleLowerCase('en-US');
  }
  const resolved = platform === process.platform ? path.resolve(value) : path.posix.resolve(value);
  if (platform === 'darwin') {
    const canonical = /^\/(?:var|tmp|etc)(?:\/|$)/.test(resolved) ? `/private${resolved}` : resolved;
    return canonical.normalize('NFC').toLocaleLowerCase('en-US');
  }
  return resolved;
}

export function sameLocalPath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizeLocalPath(left, platform) === normalizeLocalPath(right, platform);
}

function normalize(value: string): string {
  return normalizeLocalPath(value);
}

