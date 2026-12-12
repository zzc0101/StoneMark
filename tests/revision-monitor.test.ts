import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RevisionMonitor } from '../src/workspace-service/revision-monitor.js';

async function fixture(fn: (root: string) => Promise<void>) {
  const parent = path.join(process.cwd(), '.artifacts', 'd04'); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, `case-${process.pid}-`));
  try { await fn(root); } finally { const [actual, base] = await Promise.all([realpath(root), realpath(parent)]); const relative = path.relative(base, actual); assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)); await rm(actual, { recursive: true, force: true }); }
}
async function project(root: string) {
  await mkdir(path.join(root, 'modules'), { recursive: true });
  await writeFile(path.join(root, 'stonemark.project.json'), JSON.stringify({ schemaVersion: 1, projectId: 'p', name: 'P', entryPageId: 'home', modules: [{ id: 'm', directory: 'modules', pages: [{ id: 'home', path: 'index.html', name: '主页' }] }] }));
  await writeFile(path.join(root, 'modules', 'index.html'), '<h1>one</h1>');
}
test('稳定快照包含清单和授权公开资源，按内容哈希发布并写入对象', async () => fixture(async root => {
  await project(root); await writeFile(path.join(root, 'modules', 'app.js'), 'const x=1');
  const writes: Buffer[] = []; const drafts: any[] = []; let saving = false;
  const monitor = new RevisionMonitor({ root, expectedProjectId: 'p', objects: { write: async b => { writes.push(Buffer.from(b)); return { sha256: (await import('node:crypto')).createHash('sha256').update(b).digest('hex'), sizeBytes: b.byteLength }; } }, verifyWorkspace: async () => {}, publish: d => drafts.push(d), setSaving: v => { saving = v; }, watch: false, reconcileMs: 25, quietMs: 1 });
  try {
    monitor.start();
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && drafts.length < 1) await new Promise(r => setTimeout(r, 25));
    assert.equal(drafts.length, 1, JSON.stringify({ status: monitor.status(), writeCount: writes.length, draftCount: drafts.length, saving }));
    await monitor.close();
    assert.equal(monitor.status().state, 'ready', JSON.stringify(monitor.status()));
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].files.length, 3);
    assert.equal(writes.length, 3);
    assert.equal(saving, false);
    assert.match(drafts[0].contentSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(drafts[0].files.map((f: any) => f.path), ['modules/app.js', 'modules/index.html', 'stonemark.project.json']);
  } finally {
    await monitor.close();
  }
}));
test('缺失登记页面时报错，恢复后可用轮询发布', async () => fixture(async root => {
  await project(root); await rm(path.join(root, 'modules', 'index.html'));
  const drafts: any[] = []; let firstErrorObserved=false; let monitor:RevisionMonitor|undefined;
  monitor = new RevisionMonitor({ root, expectedProjectId: 'p', objects: { write: async b => ({ sha256: (await import('node:crypto')).createHash('sha256').update(b).digest('hex'), sizeBytes: b.byteLength }) }, verifyWorkspace: async () => {}, publish: d => drafts.push(d), setSaving: saving => {if(!saving&&monitor?.status().state==='error')firstErrorObserved=true;}, watch: false, reconcileMs: 30 });
  try {
    monitor.start();
    let deadline = Date.now() + 10000;
    while (Date.now() < deadline && !firstErrorObserved) await new Promise(r => setTimeout(r, 25));
    assert.equal(firstErrorObserved, true, JSON.stringify(monitor.status()));
    assert.equal(drafts.length, 0);
    await writeFile(path.join(root, 'modules', 'index.html'), '<h1>restored</h1>');
    deadline = Date.now() + 5000;
    while (Date.now() < deadline && drafts.length < 1) await new Promise(r => setTimeout(r, 25));
    assert.equal(drafts.length, 1);
  } finally {
    await monitor!.close();
  }
  assert.equal(monitor!.status().state, 'ready');
}));
test('watch 合并连续多文件保存；对象目录变化不触发新修订，关闭后停止回调', async () => fixture(async root => {
  await project(root); const drafts: any[] = []; let writes = 0;
  const monitor = new RevisionMonitor({ root, expectedProjectId: 'p', objects: { write: async b => { writes++; return { sha256: (await import('node:crypto')).createHash('sha256').update(b).digest('hex'), sizeBytes: b.byteLength }; } }, verifyWorkspace: async () => {}, publish: d => drafts.push(d), setSaving: () => {}, watch: true, quietMs: 100, reconcileMs: 10000 });
  try {
    monitor.start(); for(let i=0;i<80 && monitor.status().state!=='ready';i++) await new Promise(r=>setTimeout(r,25));
    await writeFile(path.join(root,'modules','index.html'),'<h1>two</h1>'); await new Promise(r=>setTimeout(r,35)); await writeFile(path.join(root,'modules','app.css'),'body { color: red }');
    for(let i=0;i<80 && drafts.length<2;i++) await new Promise(r=>setTimeout(r,25));
    assert.equal(drafts.length,2);
    const beforeClose=writes; await monitor.close();
    await writeFile(path.join(root,'modules','index.html'),'<h1>three</h1>'); await new Promise(r=>setTimeout(r,250));
    assert.equal(writes,beforeClose); assert.equal(drafts.length,2);
  } finally { await monitor.close(); }
}));
test('自定义模块内显式 JSON 资源根与嵌套重复根纳入，隐式 JSON 排除', async () => fixture(async root => {
  await mkdir(path.join(root,'modules','alpha','config'),{recursive:true});
  await writeFile(path.join(root,'modules','alpha','index.html'),'<h1>home</h1>');
  await writeFile(path.join(root,'modules','alpha','config','settings.json'),'{}');
  await writeFile(path.join(root,'modules','alpha','private-data.json'),'{}');
  await writeFile(path.join(root,'stonemark.project.json'),JSON.stringify({schemaVersion:1,projectId:'p',name:'P',entryPageId:'home',modules:[{id:'m',directory:'modules/alpha',pages:[{id:'home',path:'index.html',name:'Home'}]}],resourceRoots:['modules/alpha/config','modules/alpha/config/settings.json']}));
  const drafts:any[]=[]; const monitor=new RevisionMonitor({root,expectedProjectId:'p',objects:{write:async b=>({sha256:(await import('node:crypto')).createHash('sha256').update(b).digest('hex'),sizeBytes:b.byteLength})},verifyWorkspace:async()=>{},publish:d=>drafts.push(d),setSaving:()=>{},watch:false,quietMs:1});
  try { monitor.start(); for(let i=0;i<80&&monitor.status().state!=='ready';i++) await new Promise(r=>setTimeout(r,25)); assert.equal(monitor.status().state,'ready',JSON.stringify(monitor.status())); assert.ok(drafts[0].files.some((f:any)=>f.path==='modules/alpha/config/settings.json')); assert.ok(!drafts[0].files.some((f:any)=>f.path==='modules/alpha/private-data.json')); }
  finally { await monitor.close(); }
}));
