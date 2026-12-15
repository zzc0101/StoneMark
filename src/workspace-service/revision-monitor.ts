import { createHash } from 'node:crypto';
import { watch as fsWatch, type FSWatcher } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathSchema, projectPagePath, validateProject, type Project } from '../contracts/index.js';
import type { RevisionDraft, RevisionScanStatus } from '../contracts/revisions.js';
import type { WorkspaceObjects } from './objects.js';
import { normalizeSystemRootPath } from './management-key.js';

const manifest = 'stonemark.project.json';
const excluded = new Set(['.stonemark', '.git', '.codex', '.claude', '.deepseek', 'node_modules', '.vscode', '.idea']);
const publicExtensions = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.json', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.ogg', '.wav']);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type StatMark = { dev: bigint; size: bigint; ino: bigint; mtimeNs: bigint; ctimeNs: bigint };
type Captured = { path: string; bytes: Buffer; sha256: string; sizeBytes: number };

export type RevisionMonitorOptions = {
  root: string; expectedProjectId: string; objects: Pick<WorkspaceObjects, 'write'>;
  verifyWorkspace: () => Promise<void>; publish: (draft: RevisionDraft) => void;
  setSaving: (saving: boolean) => void; quietMs?: number; reconcileMs?: number; watch?: boolean;
};

function mark(s: import('node:fs').BigIntStats): StatMark { return { dev:s.dev, size: s.size, ino: s.ino, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs }; }
function same(a: StatMark, b: StatMark): boolean { return a.size === b.size && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs; }
function allowedFile(name: string): boolean { return publicExtensions.has(path.posix.extname(name).toLowerCase()); }
function thisProjectScenario(project:Project,file:string):boolean { return (project.scenarios??[]).some(s=>s.fixturePath===file); }

async function captureFile(root: string, relative: string): Promise<Captured> {
  if (!pathSchema.safeParse(relative).success) throw new Error(`路径不安全：${relative}`);
  let before;
  try { before = await lstat(path.join(root, ...relative.split('/')), { bigint: true }); }
  catch { throw new Error(`必需文件缺失或不可读取：${relative}`); }
  const file = path.join(root, ...relative.split('/'));
  if (!before.isFile() || before.isSymbolicLink()) throw new Error(`文件类型不安全：${relative}`);
  const real = await realpath(file);
  if (real !== file) throw new Error(`文件真实路径不一致：${relative}`);
  const handle = await open(file, 'r');
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || !same(mark(before), mark(opened))) throw new Error(`读取期间文件发生变化：${relative}`);
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    const pathAfter = await lstat(file, { bigint: true });
    if (!same(mark(opened), mark(after)) || !same(mark(after), mark(pathAfter)) || await realpath(file) !== file) throw new Error(`读取期间文件发生变化：${relative}`);
    return { path: relative, bytes, sha256: sha(bytes), sizeBytes: bytes.byteLength };
  } finally { await handle.close(); }
}

function registerPath(paths: Map<string,string>, item: string): void {
  const key=item.toLocaleLowerCase('en-US'); const previous=paths.get(key);
  if(previous && previous!==item) throw new Error(`文件名存在大小写别名：${item}`);
  paths.set(key,item);
}

async function walk(root: string, relative: string, paths: Map<string,string>, explicit: boolean, allowJson: boolean): Promise<void> {
  const folder = relative ? path.join(root, ...relative.split('/')) : root;
  const real = await realpath(folder);
  if (real !== folder) throw new Error(`目录包含链接或路径别名：${relative || '.'}`);
  const entries = await readdir(folder, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || excluded.has(entry.name.toLowerCase())) continue;
    const item = relative ? `${relative}/${entry.name}` : entry.name;
    if (!pathSchema.safeParse(item).success) continue;
    const full = path.join(root, ...item.split('/'));
    const info = await lstat(full, { bigint: true });
    if (info.isSymbolicLink()) { if(explicit) throw new Error(`扫描范围包含符号链接或目录联接：${item}`); else continue; }
    const actual = await realpath(full);
    if (actual !== full) throw new Error(`扫描路径别名：${item}`);
    if (info.isDirectory()) await walk(root, item, paths, explicit, allowJson);
    else if (info.isFile() && allowedFile(entry.name) && (allowJson || path.posix.extname(entry.name).toLowerCase()!=='.json')) {
      registerPath(paths,item);
    }
  }
}

async function scan(root: string, expectedProjectId: string): Promise<{ project: Project; paths: string[]; manifest: Captured }> {
  const rootStat = await lstat(root, { bigint: true });
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await realpath(root) !== root) throw new Error('授权工作区目录身份不安全');
  const first = await captureFile(root, manifest);
  const project = validateProject(JSON.parse(first.bytes.toString('utf8').replace(/^\uFEFF/, '')));
  if (project.projectId !== expectedProjectId) throw new Error('项目身份与授权工作区不一致');
  const paths = new Set<string>([manifest]);
  const declared = project.modules.flatMap(m => m.pages.map(p => projectPagePath(m.directory, p.path)));
  for (const p of declared) paths.add(p);
  for (const s of project.scenarios ?? []) paths.add(s.fixturePath);
  const roots = new Set<string>(project.modules.map(m => m.directory));
  for (const resource of project.resourceRoots ?? []) roots.add(resource);
  // Flat imports use '.' as a declared module root.
  const scanRoots = project.resourceRoots?.length ? new Set([...roots, 'modules']) : new Set(['.']);
  const found = new Map<string,string>();
  for (const rootPath of scanRoots) {
    const explicit=project.resourceRoots?.includes(rootPath) ?? false;
    if(rootPath!=='.' && rootPath.split('/').some(part=>part.startsWith('.')||excluded.has(part.toLowerCase()))) throw new Error(`资源根位于私有或宿主目录：${rootPath}`);
    let rootStat; try { rootStat=await lstat(path.join(root,...rootPath.split('/')),{bigint:true}); } catch(e) { if(rootPath==='modules'&&!explicit) continue; throw new Error(`声明资源根缺失：${rootPath}`); }
    if(rootStat.isSymbolicLink()) throw new Error(`声明资源根不安全：${rootPath}`);
    const isFile = explicit && rootStat.isFile();
    if (isFile) { registerPath(found,rootPath); continue; }
    if (rootPath === '.') await walk(root, '', found, false, false);
    else {
      if (!pathSchema.safeParse(rootPath).success) throw new Error(`资源根路径不安全：${rootPath}`);
      if(!rootStat.isDirectory()) throw new Error(`声明资源根类型错误：${rootPath}`);
      await walk(root, rootPath, found, explicit, explicit);
    }
  }
  for (const p of paths) {
    if (!pathSchema.safeParse(p).success) throw new Error(`清单声明路径不安全：${p}`);
    if(p.split('/').some(part=>part.startsWith('.')||excluded.has(part.toLowerCase()))) throw new Error(`清单路径位于私有或宿主目录：${p}`);
    const f = path.join(root, ...p.split('/'));
    const info = await lstat(f, { bigint: true });
    if (info.isSymbolicLink() || !info.isFile() || await realpath(f) !== f) throw new Error(`清单声明文件缺失或不安全：${p}`);
    registerPath(found,p);
  }
  return { project, paths: [...found.values()].sort(), manifest:first };
}

export class RevisionMonitor {
  private readonly root: string; private readonly opts: RevisionMonitorOptions;
  private current: RevisionScanStatus = { state: 'pending' };
  private watcher?: FSWatcher; private quietTimer?: NodeJS.Timeout; private reconcileTimer?: NodeJS.Timeout;
  private generation = 0; private closed = false; private started = false; private saving = false;
  private active?: Promise<void>; private queued = false; private lastHash?: string; private rootIdentity?: string;
  constructor(options: RevisionMonitorOptions) { this.opts = options; this.root = normalizeSystemRootPath(options.root); }
  start(): void {
    if (this.started || this.closed) return; this.started = true;
    if (this.opts.watch !== false) try {
      this.watcher = fsWatch(this.root, { recursive: true }, (_event, filename) => {
        if (filename == null) { this.requestRefresh(); return; }
        const rel = String(filename).replace(/\\/g, '/');
        if (rel.split('/').some(part => part.startsWith('.') || excluded.has(part.toLowerCase()))) return;
        this.requestRefresh();
      });
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = undefined; });
    } catch { /* 周期补扫仍有效 */ }
    this.reconcileTimer = setInterval(() => { if (!this.active && !this.quietTimer && !this.closed) this.queueScan(); }, this.opts.reconcileMs ?? 5000);
    this.generation++; this.setSaving(true); this.queueScan();
  }
  status(): RevisionScanStatus { return { ...this.current, error: this.current.error && { ...this.current.error } }; }
  requestRefresh(): void { if (this.closed) return; this.generation++; this.setSaving(true); this.scheduleRefresh(); }
  private scheduleRefresh(): void { if (this.closed) return; if(this.quietTimer) clearTimeout(this.quietTimer); this.quietTimer = setTimeout(() => { this.quietTimer=undefined; if(!this.closed) this.queueScan(); }, this.opts.quietMs ?? 400); }
  private setSaving(value: boolean): void { if (this.saving === value) return; this.saving = value; this.opts.setSaving(value); }
  private queueScan(): void { if (this.closed) return; if (this.active) { this.queued = true; return; } this.active = this.run().finally(() => { this.active = undefined; if (this.queued && !this.closed) { this.queued = false; this.queueScan(); } }); }
  private async run(): Promise<void> {
    const generation = this.generation; this.current = { state: 'scanning' };
    try {
      await this.opts.verifyWorkspace();
      const firstRoot = await lstat(this.root,{bigint:true}); this.rootIdentity = `${firstRoot.dev}:${firstRoot.ino}`;
      const first = await scan(this.root, this.opts.expectedProjectId);
      const firstFiles = new Map<string, {sha256:string;sizeBytes:number}>();
      firstFiles.set(manifest,{sha256:first.manifest.sha256,sizeBytes:first.manifest.sizeBytes});
      for (const p of first.paths) if(p!==manifest) { const f=await captureFile(this.root,p); firstFiles.set(p,{sha256:f.sha256,sizeBytes:f.sizeBytes}); }
      const descriptors=first.paths.map(p=>({path:p,...firstFiles.get(p)!}));
      const contentSha256=this.contentHash(descriptors);
      const needsObjects=contentSha256!==this.lastHash;
      const second = await scan(this.root, this.opts.expectedProjectId);
      if (JSON.stringify(first.paths) !== JSON.stringify(second.paths) || first.project.projectId !== second.project.projectId || first.manifest.sha256!==second.manifest.sha256) throw new Error('扫描期间文件清单发生变化');
      for (let i=0;i<second.paths.length;i++) {
        const p=second.paths[i]!; const file = p===manifest ? second.manifest : await captureFile(this.root, p);
        const firstFile=firstFiles.get(file.path);
        if (!firstFile || file.sha256!==firstFile.sha256 || file.sizeBytes!==firstFile.sizeBytes) throw new Error(`两轮扫描内容不一致：${file.path}`);
        if((thisProjectScenario(first.project,file.path))){let value:unknown;try{value=JSON.parse(file.bytes.toString('utf8').replace(/^\uFEFF/,''));}catch{throw new Error(`场景 fixture JSON 损坏：${file.path}`);}if(!value||Array.isArray(value)||typeof value!=='object')throw new Error(`场景 fixture 必须是 JSON 对象：${file.path}`);}
        if (needsObjects) {
          const stored=await this.opts.objects.write(file.bytes);
          if(stored.sha256!==file.sha256 || stored.sizeBytes!==file.sizeBytes) throw new Error(`对象写入校验失败：${file.path}`);
        }
      }
      if (generation !== this.generation) { this.current = { state: 'pending' }; return; }
      if (contentSha256 !== this.lastHash) {
        if (this.closed) return;
        const currentRoot=await lstat(this.root,{bigint:true}); if(`${currentRoot.dev}:${currentRoot.ino}`!==this.rootIdentity || await realpath(this.root)!==this.root) throw new Error('授权工作区目录身份已变化');
        if (generation !== this.generation || this.closed) return;
        this.opts.publish({ project: first.project, contentSha256, files: descriptors });
        this.lastHash = contentSha256;
      }
      this.current = { state: 'ready' }; if(generation===this.generation) this.setSaving(false);
    } catch (error) {
      this.current = { state: 'error', error: { code: 'REVISION_SCAN_FAILED', message: error instanceof Error ? error.message : '修订扫描失败' } };
      if(generation===this.generation) this.setSaving(false);
    }
  }
  private contentHash(files:Array<{path:string;sha256:string;sizeBytes:number}>):string {
    const content=createHash('sha256'); content.update('stonemark-revision-v1\0');
    for(const f of files){content.update(f.path,'utf8');content.update('\0');content.update(String(f.sizeBytes),'ascii');content.update('\0');content.update(f.sha256,'ascii');content.update('\0');}
    return content.digest('hex');
  }
  async close(): Promise<void> {
    this.closed = true; clearTimeout(this.quietTimer); if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.watcher?.close(); await this.active?.catch(() => undefined);
  }
}
