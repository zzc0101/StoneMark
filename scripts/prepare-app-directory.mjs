import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const desktopAssets = [
  'preload.cjs', 'preview-input.cjs', 'present-overlay-preload.cjs', 'present-overlay.html', 'shell.html', 'renderer.js', 'review-editor.js',
  'feedback-panel.js', 'handoff-panel.js', 'delivery-panel.js', 'ai-host-panel.js',
  'replay-panel.js', 'flow-panel.js', 'verification-panel.js', 'settings-panel.js',
];
const legacyFallbackPackages = ['buffer-crc32', 'pend'];

function packageDirectory(nodeModulesRoot, packageName) {
  return path.join(nodeModulesRoot, ...packageName.split('/'));
}

/** 从 package.json 的 dependencies 递归收集所有已安装的生产依赖（含传递依赖）。 */
async function collectProductionPackages(root, dependencies) {
  const nodeModulesRoot = path.join(root, 'node_modules');
  const queue = Object.keys(dependencies ?? {});
  for (const fallback of legacyFallbackPackages) {
    if (existsSync(packageDirectory(nodeModulesRoot, fallback))) queue.push(fallback);
  }
  const visited = new Set();
  const collected = [];

  while (queue.length > 0) {
    const name = queue.shift();
    if (!name || visited.has(name)) continue;
    const dir = packageDirectory(nodeModulesRoot, name);
    if (!existsSync(dir)) {
      throw new Error(`缺少必需的生产依赖目录：node_modules/${name}`);
    }
    visited.add(name);
    collected.push(name);

    const manifestPath = path.join(dir, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    for (const depName of Object.keys(manifest.dependencies ?? {})) {
      if (!visited.has(depName)) queue.push(depName);
    }
    for (const optName of Object.keys(manifest.optionalDependencies ?? {})) {
      if (!visited.has(optName) && existsSync(packageDirectory(nodeModulesRoot, optName))) {
        queue.push(optName);
      }
    }
  }
  return collected;
}

export async function prepareAppDirectory(root, appDirectory) {
  await mkdir(appDirectory, { recursive: true });
  await cp(path.join(root, 'dist'), path.join(appDirectory, 'dist'), { recursive: true });

  const desktopDirectory = path.join(appDirectory, 'src', 'desktop');
  await mkdir(desktopDirectory, { recursive: true });
  for (const file of desktopAssets) {
    await cp(path.join(root, 'src', 'desktop', file), path.join(desktopDirectory, file));
  }
  for (const directory of ['styles', 'ui', 'views']) {
    const source = path.join(root, 'src', 'desktop', directory);
    const destination = path.join(desktopDirectory, directory);
    await cp(source, destination, { recursive: true });
  }
  const localesSource = path.join(root, 'src', 'desktop', 'locales');
  if (existsSync(localesSource)) {
    await cp(localesSource, path.join(desktopDirectory, 'locales'), { recursive: true });
  }

  for (const revision of ['orders-r17', 'orders-r18']) {
    const destination = path.join(appDirectory, 'samples', revision);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(root, 'samples', revision), destination, { recursive: true });
  }
  for (const asset of ['branding', 'runtimes']) {
    const destination = path.join(appDirectory, 'assets', asset);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(root, 'assets', asset), destination, { recursive: true });
  }

  const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const productionPackages = await collectProductionPackages(root, metadata.dependencies);
  for (const name of productionPackages) {
    const source = packageDirectory(path.join(root, 'node_modules'), name);
    const destination = packageDirectory(path.join(appDirectory, 'node_modules'), name);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(source, destination, { recursive: true });
  }

  await writeFile(path.join(appDirectory, 'package.json'), `${JSON.stringify({
    name: metadata.name,
    productName: metadata.productName,
    version: metadata.version,
    type: 'module',
    main: 'dist/desktop/main.js',
    dependencies: metadata.dependencies,
  }, null, 2)}\n`);
}
