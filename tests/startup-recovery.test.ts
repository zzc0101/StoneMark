import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  isWorkspaceServiceCommand,
  recoverStaleWorkspaceServiceEndpoint,
} from '../src/desktop/service-bootstrap.js';

test('isWorkspaceServiceCommand 精准识别工作区服务命令并拒绝无关进程', () => {
  assert.equal(
    isWorkspaceServiceCommand('/Applications/StoneMark.app/Contents/MacOS/StoneMark /Applications/StoneMark.app/Contents/Resources/app/dist/workspace-service/main.js'),
    true,
  );
  assert.equal(
    isWorkspaceServiceCommand('node --experimental-sqlite --import tsx src/workspace-service/main.ts --workspace /tmp/demo'),
    true,
  );
  assert.equal(
    isWorkspaceServiceCommand('C:\\StoneMark\\StoneMark.exe C:\\StoneMark\\resources\\app\\dist\\workspace-service\\main.js'),
    true,
  );
  assert.equal(isWorkspaceServiceCommand('/Applications/StoneMark.app/Contents/MacOS/StoneMark'), false);
  assert.equal(isWorkspaceServiceCommand('node /tmp/other-workspace-service/main.js'), false);
  assert.equal(isWorkspaceServiceCommand('/usr/bin/python3 -m http.server'), false);
});

test('recoverStaleWorkspaceServiceEndpoint 仅终止经双重核验的假死工作区服务进程并清理陈旧 socket', async () => {
  const signals: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
  const unlinked: string[] = [];
  const logs: string[] = [];
  let alive = true;
  let socketExists = true;

  const ok = await recoverStaleWorkspaceServiceEndpoint({
    endpoint: '/private/tmp/sm-501/w.sock',
    reason: 'timeout',
    platform: 'darwin',
    currentPid: 1000,
    currentUid: 501,
    statEndpoint: async () => socketExists ? { isSocket: () => true, isSymbolicLink: () => false, uid: 501 } : null,
    unlinkEndpoint: async (target) => { unlinked.push(target); socketExists = false; },
    findEndpointHolderPids: async () => [72904],
    inspectProcess: async (pid) => pid === 72904
      ? { uid: 501, command: '/Applications/StoneMark.app/Contents/MacOS/StoneMark /Applications/StoneMark.app/Contents/Resources/app/dist/workspace-service/main.js' }
      : null,
    sendSignal: (pid, signal) => {
      signals.push({ pid, signal });
      if (signal === 0 && !alive) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
      if (signal === 'SIGKILL') alive = false;
    },
    wait: async () => {},
    gracefulExitTimeoutMs: 5,
    forceKillTimeoutMs: 5,
    log: (msg) => logs.push(msg),
  });

  assert.equal(ok, true);
  assert.ok(signals.some(item => item.pid === 72904 && item.signal === 'SIGTERM'), '应先发送 SIGTERM');
  assert.ok(signals.some(item => item.pid === 72904 && item.signal === 'SIGKILL'), 'SIGTERM 超时后应升级 SIGKILL');
  assert.deepEqual(unlinked, ['/private/tmp/sm-501/w.sock']);
  assert.ok(logs.some(line => line.includes('72904')));
});

test('recoverStaleWorkspaceServiceEndpoint 面对无关进程、其他用户、当前进程或软链 socket 时严格拒绝清理', async () => {
  const sendCalls: number[] = [];
  const unlinkCalls: string[] = [];
  const base = {
    endpoint: '/private/tmp/sm-501/w.sock',
    reason: 'timeout' as const,
    platform: 'darwin' as const,
    currentPid: 1000,
    currentUid: 501,
    statEndpoint: async () => ({ isSocket: () => true, isSymbolicLink: () => false, uid: 501 }),
    unlinkEndpoint: async (target: string) => { unlinkCalls.push(target); },
    sendSignal: (pid: number) => { sendCalls.push(pid); },
    wait: async () => {},
  };

  // 1) 无关命令进程
  assert.equal(await recoverStaleWorkspaceServiceEndpoint({
    ...base,
    findEndpointHolderPids: async () => [2001],
    inspectProcess: async () => ({ uid: 501, command: '/usr/bin/ssh-agent -l' }),
  }), false);

  // 2) 非当前用户进程
  assert.equal(await recoverStaleWorkspaceServiceEndpoint({
    ...base,
    findEndpointHolderPids: async () => [2002],
    inspectProcess: async () => ({ uid: 0, command: 'node /app/dist/workspace-service/main.js' }),
  }), false);

  // 3) 当前进程自身
  assert.equal(await recoverStaleWorkspaceServiceEndpoint({
    ...base,
    findEndpointHolderPids: async () => [1000],
    inspectProcess: async () => ({ uid: 501, command: 'node /app/dist/workspace-service/main.js' }),
  }), false);

  // 4) 软链接 socket
  assert.equal(await recoverStaleWorkspaceServiceEndpoint({
    ...base,
    statEndpoint: async () => ({ isSocket: () => true, isSymbolicLink: () => true, uid: 501 }),
    findEndpointHolderPids: async () => [],
    inspectProcess: async () => null,
  }), false);

  // 5) 非当前用户拥有的 socket
  assert.equal(await recoverStaleWorkspaceServiceEndpoint({
    ...base,
    statEndpoint: async () => ({ isSocket: () => true, isSymbolicLink: () => false, uid: 999 }),
    findEndpointHolderPids: async () => [],
    inspectProcess: async () => null,
  }), false);

  assert.equal(sendCalls.length, 0, '拒绝分支绝不能发送任何终止信号');
  assert.equal(unlinkCalls.length, 0, '拒绝分支绝不能删除 socket');
});

test('recoverStaleWorkspaceServiceEndpoint 支持清理无持有者的孤儿死 socket，并兼容 Windows 保守策略', async () => {
  const unlinked: string[] = [];
  const cleanedOrphan = await recoverStaleWorkspaceServiceEndpoint({
    endpoint: '/private/tmp/sm-501/w.sock',
    reason: 'timeout',
    platform: 'darwin',
    currentPid: 1000,
    currentUid: 501,
    statEndpoint: async () => ({ isSocket: () => true, isSymbolicLink: () => false, uid: 501 }),
    unlinkEndpoint: async (target) => { unlinked.push(target); },
    findEndpointHolderPids: async () => [],
    inspectProcess: async () => null,
  });
  assert.equal(cleanedOrphan, true);
  assert.deepEqual(unlinked, ['/private/tmp/sm-501/w.sock']);

  // Windows 无 status.pid 时保守拒绝
  assert.equal(await recoverStaleWorkspaceServiceEndpoint({
    endpoint: '\\\\.\\pipe\\stonemark-workspace-test',
    reason: 'timeout',
    platform: 'win32',
    currentPid: 1000,
    status: null,
  }), false);
});

test('主进程启动加速、单次偏好读取、假死接管与 global-overview 5s 超时及 serviceError 契约回归检查', () => {
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  const clientSource = readFileSync('src/workspace-service/client.ts', 'utf8');

  // 1) getGlobalOverview 默认超时 5000ms（支持可选时间范围参数）
  assert.match(clientSource, /export async function getGlobalOverview\(\s*options\?:\s*GlobalOverviewRangeInput\s*\|\s*number,\s*timeoutMs = 5_000,?\s*\)/u);

  // 2) d15:global-overview 记录日志并返回带 serviceError 的降级结构
  assert.match(mainSource, /ipcMain\.handle\('d15:global-overview'[\s\S]*?logWorkspaceService\(`读取全局概览失败：\$\{message\}`\);[\s\S]*?\.\.\.createEmptyGlobalOverview\(\),\s*serviceError:/u);

  // 3) createWindow 合并 preferences.json 读取
  assert.match(mainSource, /const \{ theme: startupTheme, locale: startupLocale \} = await readStartupUiPreferences\(\);/u);

  // 4) 正常 GUI 启动路径先建窗并后台并行握手，保留 smoke/d02 串行兼容
  assert.match(mainSource, /const requiresBlockingStartup = process\.argv\.includes\('--d01-smoke'\)/u);
  assert.match(mainSource, /if \(!requiresBlockingStartup\)[\s\S]*?activeStartupBootstrap = bootstrapPromise;\s*await ensureMainWindow\(\);/u);

  // 5) 接入 recoverStaleWorkspaceServiceEndpoint 与子进程早退 StartedServiceHandle
  assert.match(mainSource, /function startWorkspaceServiceProcess\(\): StartedServiceHandle/u);
  assert.match(mainSource, /recoverStaleService:\s*async \(context\) => await recoverStaleWorkspaceServiceEndpoint/u);
});
