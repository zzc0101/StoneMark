import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { z } from 'zod';
import path from 'node:path';
import { pathSchema, projectPagePath, validateProject, type Project } from '../contracts/index.js';
import type { ProjectImportInput, ProjectIndex, ProjectPageCandidate, ProjectPathStatus, ProjectRegisterInput, ProjectScan } from '../contracts/project-index.js';
import { normalizeSystemRootPath } from './management-key.js';

const manifestName = 'stonemark.project.json';
const ignored = new Set(['.stonemark', '.git', '.codex', '.claude', '.deepseek', 'node_modules']);
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export class ProjectIndexError extends Error {
  constructor(public code: 'MANIFEST_CONFLICT' | 'INVALID_PROJECT_MANIFEST' | 'INVALID_PROJECT_PATH', message: string) { super(message); }
}
function fail(code: ProjectIndexError['code'], message: string): never { throw new ProjectIndexError(code, message); }
function validPath(value: string, allowDot = false): boolean { return (allowDot && value === '.') || pathSchema.safeParse(value).success; }

async function checked(root: string, relative: string, kind: 'file' | 'directory' | 'either' = 'file'): Promise<ProjectPathStatus> {
  if (!validPath(relative, true)) return 'invalid';
  const absoluteRoot = normalizeSystemRootPath(root);
  let current = absoluteRoot;
  try {
    const rootEntry = await lstat(absoluteRoot);
    if (rootEntry.isSymbolicLink()) return 'unsafe';
    const rootReal = await realpath(absoluteRoot);
    if (rootReal !== absoluteRoot) return 'unsafe';
    for (const segment of relative === '.' ? [] : relative.split('/')) {
      if (ignored.has(segment.toLowerCase())) return 'invalid';
      current = path.join(current, segment);
      let entry;
      try { entry = await lstat(current); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
        throw error;
      }
      if (entry.isSymbolicLink()) return 'unsafe';
      const siblings = await readdir(path.dirname(current));
      if (!siblings.includes(segment)) return 'invalid';
      const actual = await realpath(current);
      if (actual !== rootReal && !actual.startsWith(rootReal + path.sep)) return 'unsafe';
    }
    const info = await stat(current);
    if (kind === 'file' && !info.isFile()) return 'invalid';
    if (kind === 'directory' && !info.isDirectory()) return 'invalid';
    return 'present';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}
async function safeManifest(root: string): Promise<Buffer> {
  const normalized = normalizeSystemRootPath(root);
  const status = await checked(normalized, manifestName);
  if (status !== 'present') fail('INVALID_PROJECT_MANIFEST', `项目清单${status === 'missing' ? '缺失' : '不安全或类型错误'}：${manifestName}`);
  return readFile(path.join(normalized, manifestName));
}
function parseManifest(raw: Buffer): { project: Project; manifestVersion: string; object: Record<string, unknown> } {
  try {
    const text = raw.toString('utf8').replace(/^\uFEFF/, '');
    const object = JSON.parse(text) as Record<string, unknown>;
    return { project: validateProject(object), manifestVersion: hash(raw), object };
  } catch (error) { fail('INVALID_PROJECT_MANIFEST', `项目清单无效：${error instanceof Error ? error.message : '无法解析'}`); }
}
export async function readProjectManifest(root: string): Promise<{ project: Project; manifestVersion: string }> {
  const { project, manifestVersion } = parseManifest(await safeManifest(root));
  return { project, manifestVersion };
}

async function walk(root: string, relative: string, limit: { count: number }, output: string[], knownEntries?: import('node:fs').Dirent[]): Promise<void> {
  let entries;
  try { entries = knownEntries ?? await readdir(path.join(root, relative), { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; fail('INVALID_PROJECT_PATH', `无法读取目录：${relative || '.'}`); }
  for (const entry of entries) {
    if (++limit.count > 10000) fail('INVALID_PROJECT_PATH', '目录扫描超过 10000 个条目限制');
    if (ignored.has(entry.name.toLowerCase())) continue;
    const item = relative ? `${relative}/${entry.name}` : entry.name;
    if (!validPath(item)) continue;
    let info;
    try { info = await lstat(path.join(root, item)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      fail('INVALID_PROJECT_PATH', `无法检查路径：${item}`);
    }
    if (info.isSymbolicLink()) continue;
    const actual = await realpath(path.join(root, item));
    const rootReal = await realpath(root);
    if (actual !== rootReal && !actual.startsWith(rootReal + path.sep)) continue;
    if (info.isDirectory()) await walk(root, item, limit, output);
    else if (info.isFile() && entry.name.toLowerCase().endsWith('.html')) output.push(item);
  }
}
function moduleFor(candidate: string, modules: Project['modules']): string {
  const parents = modules.map(m => m.directory).filter(d => d === '.' ? true : candidate.startsWith(`${d}/`)).sort((a,b)=>b.length-a.length);
  if (parents.length) return parents[0]!;
  const parts = candidate.split('/');
  return parts[0] === 'modules' && parts.length > 2 ? `modules/${parts[1]}` : (path.posix.dirname(candidate) || '.');
}
function candidateFor(file: string, modules: Project['modules']): ProjectPageCandidate {
  return { path: file, name: path.posix.basename(file).replace(/\.html$/i, ''), suggestedModuleDirectory: moduleFor(file, modules) };
}
async function scanFiles(root: string, project?: Project): Promise<string[]> {
  const result: string[] = [];
  const dirs = project ? [...new Set([...project.modules.map(m=>m.directory), 'modules'])].sort((a,b)=>a.length-b.length) : ['.'];
  const limit = { count: 0 };
  const visitedRoots: string[] = [];
  for (const dir of dirs) {
    if (!validPath(dir, true)) continue;
    const status = await checked(root, dir, 'directory');
    if (status === 'present') {
      const rel = dir === '.' ? '' : dir;
      if (visitedRoots.some(previous => previous === '.' || rel === previous || rel.startsWith(`${previous}/`))) continue;
      visitedRoots.push(rel || '.');
      await walk(root, rel, limit, result);
    }
  }
  return [...new Set(result)].sort((a,b)=>a.toLocaleLowerCase('en-US').localeCompare(b.toLocaleLowerCase('en-US')));
}
export async function scanProjectDirectory(root: string): Promise<ProjectScan> {
  const manifestStatus = await checked(root, manifestName);
  if (manifestStatus === 'unsafe' || manifestStatus === 'invalid') fail('INVALID_PROJECT_MANIFEST', `项目清单不安全或类型错误：${manifestName}`);
  if (manifestStatus === 'present') return { kind: 'project', index: await getProjectIndex(root) };
  const files = await scanFiles(root);
  const pages = files.map(p=>candidateFor(p, []));
  const entry = pages.find(p=>p.path.toLowerCase()==='index.html') ?? pages.find(p=>path.posix.basename(p.path).toLowerCase()==='index.html') ?? pages[0];
  return { kind: 'html', name: path.basename(root), pages, suggestedEntryPath: entry?.path ?? null };
}
export async function getProjectIndex(root: string): Promise<ProjectIndex> {
  const { project, manifestVersion } = parseManifest(await safeManifest(root));
  const pages: ProjectIndex['pages'] = [];
  for (const module of project.modules) for (const page of module.pages) {
    const relative = projectPagePath(module.directory, page.path);
    const status = await checked(root, relative);
    pages.push({ pageId: page.id, moduleId: module.id, name: page.name, path: relative, status });
  }
  const declared = new Set(pages.map(p=>p.path.toLowerCase()));
  const candidates = (await scanFiles(root, project)).filter(p=>!declared.has(p.toLowerCase())).map(p=>candidateFor(p,project.modules));
  const resources: ProjectIndex['resources'] = [];
  for (const resource of project.resourceRoots ?? []) {
    const status = await checked(root, resource, 'either');
    resources.push({ path: resource, status });
  }
  const scenarios: ProjectIndex['scenarios'] = [];
  for (const scenario of project.scenarios ?? []) {
    let status = await checked(root, scenario.fixturePath);
    if (status === 'present') try {
      const value = JSON.parse((await readFile(path.join(root, scenario.fixturePath))).toString('utf8').replace(/^\uFEFF/, ''));
      if (!value || Array.isArray(value) || typeof value !== 'object') status = 'invalid';
    } catch { status = 'invalid'; }
    scenarios.push({ scenarioId: scenario.id, name: scenario.name, entryPageId: scenario.entryPageId, fixturePath: scenario.fixturePath, status });
  }
  return { project, manifestVersion, pages, candidates, resources, scenarios };
}

const importSchema = z.object({
  name: z.string().trim().min(1), entryPath: z.string().min(1),
  pages: z.array(z.object({ path: z.string(), moduleDirectory: z.string() })).min(1),
});
const registerSchema = z.object({
  manifestVersion: z.string().regex(/^[a-f\d]{64}$/i), path: z.string(),
  moduleDirectory: z.string(), name: z.string().trim().min(1),
});
async function atomicWrite(root: string, object: unknown, before?: () => Promise<void>, initialize = false): Promise<void> {
  const rootPath = normalizeSystemRootPath(root);
  const rootStat = await lstat(rootPath, { bigint: true });
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail('INVALID_PROJECT_PATH', '项目根目录不可用');
  const rootReal = await realpath(rootPath);
  if (rootReal !== rootPath) fail('INVALID_PROJECT_PATH', '项目根目录包含目录联接');
  const rootIdentity = `${rootStat.dev}:${rootStat.ino}`;
  const tempName = `.stonemark-manifest-${randomUUID()}.tmp`;
  const temp = path.join(rootReal, tempName);
  const target = path.join(rootReal, manifestName);
  let handle;
  try {
    handle = await open(temp, 'wx');
    await handle.writeFile(JSON.stringify(object, null, 2) + '\n', 'utf8');
    await handle.sync(); await handle.close(); handle = undefined;
    const currentRoot = await lstat(rootPath, { bigint: true });
    if (currentRoot.isSymbolicLink() || `${currentRoot.dev}:${currentRoot.ino}` !== rootIdentity || await realpath(rootPath) !== rootReal) fail('INVALID_PROJECT_PATH', '项目目录身份已变化');
    await before?.();
    if (initialize) {
      try { await link(temp, target); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('MANIFEST_CONFLICT', '项目清单已由其他进程创建'); throw error; }
      await rm(temp, { force: true });
    } else await rename(temp, target);
  } finally {
    await handle?.close().catch(()=>{});
    try { const current=await lstat(rootPath, { bigint: true }); if (!current.isSymbolicLink() && `${current.dev}:${current.ino}`===rootIdentity && await realpath(rootPath)===rootReal) await rm(temp,{force:true}); } catch { /* 根目录身份变化时不触碰临时路径 */ }
  }
}
function validateSelectedPath(value: string, label: string): void { if (!validPath(value, label === '模块目录')) fail('INVALID_PROJECT_PATH', `${label}不是安全的项目相对路径：${value}`); }
export async function initializeProjectManifest(root: string, input: unknown, beforePublish?: () => Promise<void>): Promise<ProjectIndex> {
  const parsed = importSchema.safeParse(input);
  if (!parsed.success) fail('INVALID_PROJECT_PATH', '初始化参数无效：需要项目名称、入口及页面数组');
  const i = parsed.data as ProjectImportInput;
  if (await checked(root, '.', 'directory') !== 'present') fail('INVALID_PROJECT_PATH', '项目目录不可用');
  if (await checked(root, manifestName) !== 'missing') fail('MANIFEST_CONFLICT', '项目清单已存在或不安全');
  const scan = await scanProjectDirectory(root);
  if (scan.kind !== 'html') fail('MANIFEST_CONFLICT', '目录已成为登记项目');
  const selected = new Set<string>();
  const modules = new Map<string, Project['modules'][number]>();
  const pageIdsByPath = new Map<string, string>();
  for (const item of i.pages) {
    validateSelectedPath(item.path, '页面路径'); validateSelectedPath(item.moduleDirectory, '模块目录');
    if (!item.path.toLowerCase().endsWith('.html') || !item.path.startsWith(item.moduleDirectory === '.' ? '' : `${item.moduleDirectory}/`)) fail('INVALID_PROJECT_PATH', `模块目录与页面路径不匹配：${item.path}`);
    if (!scan.pages.some(p=>p.path.toLowerCase()===item.path.toLowerCase())) fail('INVALID_PROJECT_PATH', `页面不在候选扫描范围：${item.path}`);
    const canonical = item.path.toLowerCase(); if (selected.has(canonical)) fail('INVALID_PROJECT_PATH', `页面路径重复：${item.path}`); selected.add(canonical);
    if (await checked(root,item.path)!=='present') fail('INVALID_PROJECT_PATH', `页面不存在或不安全：${item.path}`);
    const relative = item.moduleDirectory === '.' ? item.path : item.path.slice(item.moduleDirectory.length+1);
    const module = modules.get(item.moduleDirectory) ?? { id:`module-${randomUUID()}`,directory:item.moduleDirectory,pages:[] };
    const pageId = `page-${randomUUID()}`;
    module.pages.push({id:pageId,path:relative,name:path.posix.basename(relative).replace(/\.html$/i,'')}); modules.set(item.moduleDirectory,module);
    pageIdsByPath.set(item.path, pageId);
  }
  if (!selected.has(i.entryPath.toLowerCase())) fail('INVALID_PROJECT_PATH', '入口必须从已选页面中确认');
  const selectedEntry = pageIdsByPath.get(i.entryPath);
  if (!selectedEntry) fail('INVALID_PROJECT_PATH', '入口必须从已选页面中确认');
  const project = {schemaVersion:1,projectId:randomUUID(),name:i.name,entryPageId:selectedEntry,modules:[...modules.values()]};
  validateProject(project);
  await atomicWrite(root,project,beforePublish,true);
  return getProjectIndex(root);
}
export async function registerProjectPageInManifest(root: string, input: unknown, beforePublish?: () => Promise<void>): Promise<ProjectIndex> {
  const parsedInput=registerSchema.safeParse(input);
  if(!parsedInput.success) fail('INVALID_PROJECT_PATH','登记参数无效');
  const i=parsedInput.data as ProjectRegisterInput;
  validateSelectedPath(i.path,'页面路径'); validateSelectedPath(i.moduleDirectory,'模块目录');
  if(!i.path.toLowerCase().endsWith('.html')||!i.path.startsWith(i.moduleDirectory==='.'?'':`${i.moduleDirectory}/`)) fail('INVALID_PROJECT_PATH',`模块目录与页面路径不匹配：${i.path}`);
  const originalRaw=await safeManifest(root); const parsed=parseManifest(originalRaw);
  if(parsed.manifestVersion!==i.manifestVersion) fail('MANIFEST_CONFLICT','项目清单已变化，请重新扫描');
  const scan=await getProjectIndex(root);
  if(!scan.candidates.some(p=>p.path.toLowerCase()===i.path.toLowerCase())) fail('INVALID_PROJECT_PATH',`页面不是未登记候选：${i.path}`);
  if(await checked(root,i.path)!=='present') fail('INVALID_PROJECT_PATH',`页面不存在或不安全：${i.path}`);
  const object=parsed.object as unknown as Project & Record<string, unknown>; const modules=object.modules;
  let target=modules.find(m=>m.directory===i.moduleDirectory);
  if(!target){if(i.moduleDirectory!=='modules'&&!i.moduleDirectory.startsWith('modules/')) fail('INVALID_PROJECT_PATH',`新模块必须位于 modules/ 下：${i.moduleDirectory}`);target={id:`module-${randomUUID()}`,directory:i.moduleDirectory,pages:[]};modules.push(target);}
  const relative=i.moduleDirectory==='.'?i.path:i.path.slice(i.moduleDirectory.length+1);
  target.pages.push({id:`page-${randomUUID()}`,path:relative,name:i.name});
  validateProject(object);
  await atomicWrite(root,object,async()=>{await beforePublish?.();const latest=await safeManifest(root);if(hash(latest)!==i.manifestVersion)fail('MANIFEST_CONFLICT','项目清单在发布前已变化');},false);
  return getProjectIndex(root);
}
