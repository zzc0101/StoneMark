import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveWindowsPipeHelper } from '../src/workspace-service/windows-helper-path.js';

function temporaryRoot(): string {
  return mkdtempSync(path.join(realpathSync(tmpdir()), 'stonemark-helper-'));
}

test('helper指针按输出哈希解析版本化文件，并兼容固定路径回退', () => {
  const root = temporaryRoot();
  try {
    const here = path.join(root, 'src', 'workspace-service');
    const output = path.join(root, 'dist', 'workspace-service');
    mkdirSync(here, { recursive: true });
    mkdirSync(output, { recursive: true });

    const bytes = Buffer.from('编译后的 helper');
    const outputSha256 = createHash('sha256').update(bytes).digest('hex');
    const fileName = `stonemark-pipe-0123456789abcdef-${outputSha256}.exe`;
    const versioned = path.join(output, fileName);
    writeFileSync(versioned, bytes);
    writeFileSync(path.join(output, 'stonemark-pipe.current.json'), JSON.stringify({
      format: 'stonemark-windows-pipe-helper',
      version: 1,
      fileName,
      outputSha256,
    }));

    assert.equal(resolveWindowsPipeHelper(here), versioned);
    writeFileSync(path.join(output, 'stonemark-pipe.exe'), '旧版兼容 helper');
    assert.equal(resolveWindowsPipeHelper(here), versioned);
    writeFileSync(path.join(versioned, '..', 'stonemark-pipe.current.json'), '{损坏');
    assert.throws(() => resolveWindowsPipeHelper(here), /指针内容无效/);
    unlinkSync(path.join(output, 'stonemark-pipe.current.json'));
    assert.equal(resolveWindowsPipeHelper(here), path.join(output, 'stonemark-pipe.exe'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('不同哈希的helper指针与固定回退均缺失时明确失败', () => {
  const root = temporaryRoot();
  try {
    const here = path.join(root, 'src', 'workspace-service');
    const output = path.join(root, 'dist', 'workspace-service');
    mkdirSync(here, { recursive: true });
    mkdirSync(output, { recursive: true });
    const fileName = `stonemark-pipe-0123456789abcdef-${'a'.repeat(64)}.exe`;
    writeFileSync(path.join(output, fileName), '非对应版本');
    writeFileSync(path.join(output, 'stonemark-pipe.current.json'), JSON.stringify({
      format: 'stonemark-windows-pipe-helper', version: 1, fileName, outputSha256: 'b'.repeat(64),
    }));
    assert.throws(() => resolveWindowsPipeHelper(here), /哈希不匹配/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('helper指针指定链接目标时拒绝跟随读取', (context) => {
  const root = temporaryRoot();
  try {
    const here = path.join(root, 'src', 'workspace-service');
    const output = path.join(root, 'dist', 'workspace-service');
    mkdirSync(here, { recursive: true });
    mkdirSync(output, { recursive: true });

    const external = path.join(root, '外部 helper.exe');
    writeFileSync(external, '外部目标');
    const outputSha256 = createHash('sha256').update('外部目标').digest('hex');
    const fileName = `stonemark-pipe-0123456789abcdef-${outputSha256}.exe`;
    try { symlinkSync(external, path.join(output, fileName), 'file'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        context.skip('当前 Windows 环境不允许创建文件符号链接');
        return;
      }
      throw error;
    }
    writeFileSync(path.join(output, 'stonemark-pipe.current.json'), JSON.stringify({
      format: 'stonemark-windows-pipe-helper', version: 1, fileName, outputSha256,
    }));

    assert.throws(() => resolveWindowsPipeHelper(here), /必须是普通文件/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
