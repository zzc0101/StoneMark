import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const desktopAssets = [
  'preload.cjs', 'preview-input.cjs', 'present-overlay-preload.cjs', 'present-overlay.html', 'shell.html', 'renderer.js', 'review-editor.js',
  'feedback-panel.js', 'handoff-panel.js', 'delivery-panel.js', 'ai-host-panel.js',
  'replay-panel.js', 'flow-panel.js', 'verification-panel.js', 'settings-panel.js',
];
const productionPackages = ['@modelcontextprotocol', 'zod', 'yauzl', 'yazl', 'buffer-crc32', 'pend'];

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

  for (const name of productionPackages) {
    const destination = path.join(appDirectory, 'node_modules', name);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(root, 'node_modules', name), destination, { recursive: true });
  }

  const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  await writeFile(path.join(appDirectory, 'package.json'), `${JSON.stringify({
    name: metadata.name,
    productName: metadata.productName,
    version: metadata.version,
    type: 'module',
    main: 'dist/desktop/main.js',
    dependencies: metadata.dependencies,
  }, null, 2)}\n`);
}
