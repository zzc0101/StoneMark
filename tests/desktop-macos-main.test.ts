import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApplicationMenuTemplate } from '../src/desktop/app-menu.js';
import { encodeCapturePng, type CapturableNativeImage } from '../src/desktop/capture-png.js';
import {
  isMacSystemRootSymlink,
  normalizeLocalPath,
  resolveSafeLocalDirectory,
  sameLocalPath,
} from '../src/desktop/owned-materialization.js';

function makeFakePngBuffer(width: number, height: number, totalBytes: number): Buffer {
  const bytes = Buffer.alloc(Math.max(24, totalBytes));
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 4, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function makeFakeNativeImage(
  width: number,
  height: number,
  options: { pixelMultiplier?: number; bytesForSize: (w: number, h: number) => number; resizeLog?: Array<{ width?: number; height?: number }> },
): CapturableNativeImage {
  const mult = options.pixelMultiplier ?? 1;
  return {
    getSize: () => ({ width, height }),
    toPNG: () => makeFakePngBuffer(width * mult, height * mult, options.bytesForSize(width * mult, height * mult)),
    resize: (next) => {
      options.resizeLog?.push(next);
      const nextWidth = Math.max(1, next.width ?? width);
      const nextHeight = Math.max(1, next.height ?? height);
      return makeFakeNativeImage(nextWidth, nextHeight, {
        pixelMultiplier: 1,
        bytesForSize: options.bytesForSize,
        resizeLog: options.resizeLog,
      });
    },
  };
}

test('macOS 原生菜单栏包含 appMenu(services)、标准 Edit 项、windowMenu(front) 且中英文同步', () => {
  const zhMenu = buildApplicationMenuTemplate('zh-CN', { isMac: true });
  assert.deepEqual(zhMenu.map((item) => item.label), ['StoneMark', '文件', '编辑', '视图', '窗口']);
  assert.equal(zhMenu[0]?.role, 'appMenu');
  assert.equal(zhMenu[4]?.role, 'windowMenu');

  const zhAppSub = Array.isArray(zhMenu[0]?.submenu) ? zhMenu[0].submenu : [];
  assert.ok(zhAppSub.some((item) => item.role === 'services' && item.label === '服务'));
  assert.ok(zhAppSub.some((item) => item.role === 'about' && item.label === '关于 StoneMark'));
  assert.ok(zhAppSub.some((item) => item.role === 'quit' && item.label === '退出 StoneMark'));

  const zhFileSub = Array.isArray(zhMenu[1]?.submenu) ? zhMenu[1].submenu : [];
  assert.ok(zhFileSub.some((item) => item.accelerator === 'CmdOrCtrl+O'));
  assert.ok(zhFileSub.some((item) => item.role === 'close' && item.label === '关闭窗口'));

  const zhEditSub = Array.isArray(zhMenu[2]?.submenu) ? zhMenu[2].submenu : [];
  assert.ok(zhEditSub.some((item) => item.role === 'pasteAndMatchStyle' && item.label === '粘贴并匹配样式'));
  assert.ok(zhEditSub.some((item) => item.role === 'delete' && item.label === '删除'));

  const zhWindowSub = Array.isArray(zhMenu[4]?.submenu) ? zhMenu[4].submenu : [];
  assert.ok(zhWindowSub.some((item) => item.role === 'zoom' && item.label === '缩放'));
  assert.ok(zhWindowSub.some((item) => item.role === 'front' && item.label === '前置全部窗口'));

  const enMenu = buildApplicationMenuTemplate('en-US', { isMac: true });
  assert.deepEqual(enMenu.map((item) => item.label), ['StoneMark', 'File', 'Edit', 'View', 'Window']);
  const enAppSub = Array.isArray(enMenu[0]?.submenu) ? enMenu[0].submenu : [];
  assert.ok(enAppSub.some((item) => item.role === 'services' && item.label === 'Services'));
  const enEditSub = Array.isArray(enMenu[2]?.submenu) ? enMenu[2].submenu : [];
  assert.ok(enEditSub.some((item) => item.role === 'pasteAndMatchStyle' && item.label === 'Paste and Match Style'));
  assert.ok(enEditSub.some((item) => item.role === 'delete' && item.label === 'Delete'));
  const enWindowSub = Array.isArray(enMenu[4]?.submenu) ? enMenu[4].submenu : [];
  assert.ok(enWindowSub.some((item) => item.role === 'front' && item.label === 'Bring All to Front'));

  const winMenu = buildApplicationMenuTemplate('zh-CN', { isMac: false });
  assert.deepEqual(winMenu.map((item) => item.label), ['文件', '编辑', '视图', '窗口']);
  assert.equal(winMenu[3]?.role, undefined);
});

test('encodeCapturePng 对未超限 PNG 直接返回且不缩放', () => {
  const resizeLog: Array<{ width?: number; height?: number }> = [];
  const image = makeFakeNativeImage(1440, 900, {
    pixelMultiplier: 2,
    bytesForSize: () => 2 * 1024 * 1024,
    resizeLog,
  });
  const encoded = encodeCapturePng(image, { maxBytes: 8 * 1024 * 1024 });
  assert.equal(resizeLog.length, 0);
  assert.equal(encoded.width, 2880);
  assert.equal(encoded.height, 1800);
  assert.equal(encoded.png.byteLength, 2 * 1024 * 1024);
});

test('encodeCapturePng 对 Retina 2x 超 8 MiB 截图渐进降采样并保持宽高与 PNG IHDR 一致', () => {
  const resizeLog: Array<{ width?: number; height?: number }> = [];
  const image = makeFakeNativeImage(1440, 900, {
    pixelMultiplier: 2,
    bytesForSize: (pixelW, pixelH) => pixelW * pixelH * 2,
    resizeLog,
  });
  const encoded = encodeCapturePng(image, { maxBytes: 8 * 1024 * 1024 });
  assert.ok(resizeLog.length >= 1, '超限时应触发渐进降采样');
  assert.ok(encoded.png.byteLength <= 8 * 1024 * 1024);
  assert.equal(encoded.width, encoded.png.readUInt32BE(16));
  assert.equal(encoded.height, encoded.png.readUInt32BE(20));
  assert.equal(encoded.width, 1080);
  assert.equal(encoded.height, 675);
});

test('encodeCapturePng 多次降采样后仍超限时抛出指定错误且不死循环', () => {
  const resizeLog: Array<{ width?: number; height?: number }> = [];
  const stubborn = makeFakeNativeImage(800, 600, {
    bytesForSize: () => 10 * 1024 * 1024,
    resizeLog,
  });
  assert.throws(
    () => encodeCapturePng(stubborn, { maxBytes: 1024, maxSteps: 3, overflowMessage: '比较截图超过 8 MiB' }),
    /比较截图超过 8 MiB/,
  );
  assert.equal(resizeLog.length, 3);

  const tinyLog: Array<{ width?: number; height?: number }> = [];
  const tiny = makeFakeNativeImage(1, 1, {
    bytesForSize: () => 2048,
    resizeLog: tinyLog,
  });
  assert.throws(
    () => encodeCapturePng(tiny, { maxBytes: 1024, maxSteps: 8, overflowMessage: '无法再缩' }),
    /无法再缩/,
  );
  assert.equal(tinyLog.length, 0);
});

test('macOS 系统根软链前缀与 APFS 路径规范化校验正确且不误伤非系统前缀', () => {
  assert.equal(sameLocalPath('/var/folders/ab/cd', '/private/var/folders/ab/cd', 'darwin'), true);
  assert.equal(sameLocalPath('/tmp/Demo/Out', '/private/tmp/demo/out', 'darwin'), true);
  assert.equal(sameLocalPath('/etc/hosts', '/private/etc/hosts', 'darwin'), true);
  assert.equal(sameLocalPath('/varnish/out', '/private/varnish/out', 'darwin'), false);
  assert.equal(sameLocalPath('/tmp-other/out', '/private/tmp-other/out', 'darwin'), false);
  assert.equal(sameLocalPath('/Users/Test/Café'.normalize('NFD'), '/Users/Test/Café'.normalize('NFC'), 'darwin'), true);
  assert.equal(sameLocalPath('/tmp/Demo', '/tmp/demo', 'linux'), false);
  assert.equal(normalizeLocalPath('C:\\Users\\Demo\\Out', 'win32'), normalizeLocalPath('c:\\users\\demo\\out', 'win32'));
  assert.equal(isMacSystemRootSymlink('/tmp', 'darwin'), true);
  assert.equal(isMacSystemRootSymlink('/var', 'darwin'), true);
  assert.equal(isMacSystemRootSymlink('/tmp/sub', 'darwin'), false);
  assert.equal(isMacSystemRootSymlink('/tmp', 'linux'), false);
});

test('resolveSafeLocalDirectory 在系统临时目录放行普通目录并严格拦截符号链接', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'stonemark-safe-dir-'));
  try {
    const realDir = path.join(base, 'normal-dir');
    const targetDir = path.join(base, 'target-dir');
    const nestedInTarget = path.join(targetDir, 'nested');
    await mkdir(realDir);
    await mkdir(nestedInTarget, { recursive: true });
    const symlinkDir = path.join(base, 'symlink-dir');
    await symlink(targetDir, symlinkDir, 'dir');

    const resolvedReal = await resolveSafeLocalDirectory(realDir);
    assert.equal(resolvedReal, await realpath(realDir));

    if (process.platform === 'darwin') {
      const resolvedTmp = await resolveSafeLocalDirectory('/tmp');
      assert.equal(resolvedTmp, await realpath('/tmp'));
    }

    await assert.rejects(resolveSafeLocalDirectory(symlinkDir), /保存位置必须是普通本地目录/);
    await assert.rejects(resolveSafeLocalDirectory(path.join(symlinkDir, 'nested')), /保存位置必须是普通本地目录/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('桌面主进程与子窗口已完成 macOS 生命周期、全屏同步、对话框与防闪白适配', () => {
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  const handoffRuntimeSource = readFileSync('src/desktop/handoff-runtime.ts', 'utf8');
  const comparisonSource = readFileSync('src/desktop/review-comparison.ts', 'utf8');
  const replaySource = readFileSync('src/desktop/replay-desktop.ts', 'utf8');

  assert.match(mainSource, /if \(ipcRegistered\) return;/u);
  assert.match(mainSource, /app\.whenReady\(\)\.then\(async \(\) => \{\s*registerIpc\(\);\s*applyMacDockIcon\(\);/u);
  assert.match(mainSource, /app\.on\('window-all-closed'/u);
  assert.match(mainSource, /app\.on\('activate'/u);
  assert.match(mainSource, /targetWindow\.on\('enter-full-screen'/u);
  assert.match(mainSource, /targetWindow\.on\('leave-full-screen'/u);
  assert.match(mainSource, /app\.dock\.setIcon/u);
  assert.match(mainSource, /handoffSetupInstructions\(host\)/u);
  assert.doesNotMatch(mainSource, /~\/\.gemini\/antigravity\/mcp_config\.json/u);
  assert.match(handoffRuntimeSource, /~\/\.gemini\/config\/mcp_config\.json/u);
  assert.doesNotMatch(handoffRuntimeSource, /~\/\.gemini\/antigravity\/mcp_config\.json/u);

  const openCalls = mainSource.match(/dialog\.showOpenDialog\([^)]+\)/gu) ?? [];
  const saveCalls = mainSource.match(/dialog\.showSaveDialog\([^)]+\)/gu) ?? [];
  assert.ok(openCalls.length >= 6);
  assert.ok(saveCalls.length >= 3);
  for (const call of [...openCalls, ...saveCalls]) {
    assert.match(call, /\bmessage\s*:/u, `macOS 文件对话框缺少 message 字段：${call}`);
  }

  assert.match(comparisonSource, /paintWhenInitiallyHidden:\s*true/u);
  assert.match(comparisonSource, /backgroundColor:/u);
  assert.match(comparisonSource, /encodeCapturePng/u);
  assert.match(replaySource, /backgroundColor:/u);
  assert.match(replaySource, /encodeCapturePng/u);
});
