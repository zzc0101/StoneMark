import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve('assets/runtimes/v24.22.3');

for (const platform of ['win-x64', 'darwin-arm64', 'darwin-x64'] as const) {
  test(`Node.js 随包资源 ${platform} 有固定版本、架构、许可证和哈希`, async () => {
    const directory = path.join(root, platform);
    const metadata = JSON.parse(await readFile(path.join(directory, 'metadata.json'), 'utf8')) as {
      version: string; platform: string; archiveSha256: string; nodeSha256: string; licenseSha256: string; minimumOS: string;
    };
    const binary = await readFile(path.join(directory, platform === 'win-x64' ? 'node.exe' : 'node'));
    const license = await readFile(path.join(directory, 'LICENSE'));
    assert.equal(metadata.version, 'v24.22.3');
    assert.equal(metadata.platform, platform);
    assert.match(metadata.archiveSha256, /^[a-f0-9]{64}$/);
    assert.match(metadata.minimumOS, /Windows 10|macOS 13\.5/);
    assert.equal(createHash('sha256').update(binary).digest('hex'), metadata.nodeSha256);
    assert.equal(createHash('sha256').update(license).digest('hex'), metadata.licenseSha256);
    if (platform === 'win-x64') {
      assert.equal(binary.toString('ascii', 0, 2), 'MZ');
      const peOffset = binary.readUInt32LE(0x3c);
      assert.equal(binary.toString('ascii', peOffset, peOffset + 4), 'PE\0\0');
      assert.equal(binary.readUInt16LE(peOffset + 4), 0x8664);
      if (process.platform === 'win32') {
        const result = spawnSync(path.join(directory, 'node.exe'), ['-p', 'JSON.stringify({version:process.version,arch:process.arch})'], { encoding: 'utf8', windowsHide: true });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), { version: 'v24.22.3', arch: 'x64' });
      }
    } else {
      assert.equal(binary.readUInt32LE(0), 0xfeedfacf);
      assert.equal(binary.readUInt32LE(4), platform === 'darwin-arm64' ? 0x0100000c : 0x01000007);
      if (process.platform === 'darwin' && platform === `darwin-${process.arch}`) {
        const result = spawnSync(path.join(directory, 'node'), ['-p', 'JSON.stringify({version:process.version,arch:process.arch})'], { encoding: 'utf8', windowsHide: true });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), { version: 'v24.22.3', arch: process.arch });
      }
    }
  });
}
