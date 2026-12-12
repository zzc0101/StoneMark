import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureWorkspaceService } from '../src/desktop/service-bootstrap.js';
import type { WorkspaceServiceStatus } from '../src/contracts/workspace-service.js';

const status = (ready = true, overrides: Partial<WorkspaceServiceStatus> = {}): WorkspaceServiceStatus => ({
  protocolVersion: 1,
  serviceVersion: '测试版',
  capabilities: ['workspace-settings', 'workspace-diagnostics', 'revision-preview-network', 'transfer-v1'],
  instanceId: 'instance-test',
  platform: process.platform,
  pid: 123,
  ready,
  ...overrides,
});

const missing = () => Object.assign(new Error('连接工作区服务失败'), { code: 'CONNECT_FAILED', connectionCode: 'ECONNREFUSED' });

test('复用已就绪且能力兼容的服务，不启动第二个实例', async () => {
  let starts = 0;
  const result = await ensureWorkspaceService({ requestStatus: async () => status(), startService: () => { starts++; } });
  assert.equal(result.status.instanceId, 'instance-test');
  assert.equal(result.startedByThisProcess, false);
  assert.equal(starts, 0);
});

test('服务未就绪时有界轮询同一端点直到就绪', async () => {
  let checks = 0;
  let starts = 0;
  const result = await ensureWorkspaceService({
    requestStatus: async () => status(++checks > 1),
    startService: () => { starts++; },
    timeoutMs: 1000,
    retryMs: 1,
  });
  assert.equal(result.status.ready, true);
  assert.equal(starts, 0);
});

test('明确缺失端点时仅启动一次并等待服务握手', async () => {
  let checks = 0;
  let starts = 0;
  const result = await ensureWorkspaceService({
    requestStatus: async () => { checks++; if (checks === 1) throw missing(); return status(); },
    startService: () => { starts++; },
    timeoutMs: 1000,
    retryMs: 1,
  });
  assert.equal(result.startedByThisProcess, true);
  assert.equal(starts, 1);
});

test('多个窗口同时遇到缺失端点时共用一次服务启动', async () => {
  let checks = 0;
  let starts = 0;
  const options = {
    requestStatus: async () => {
      checks++;
      if (checks === 1) throw missing();
      return status();
    },
    startService: () => { starts++; },
    timeoutMs: 1000,
    retryMs: 1,
  };

  const [first, second] = await Promise.all([
    ensureWorkspaceService(options),
    ensureWorkspaceService(options),
  ]);

  assert.equal(starts, 1);
  assert.equal(first.status.instanceId, 'instance-test');
  assert.equal(second.status.instanceId, 'instance-test');
});

test('超时或协议不兼容时不启动或替换未知服务', async () => {
  let starts = 0;
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => { throw Object.assign(new Error('连接工作区服务超时'), { code: 'TIMEOUT' }); },
    startService: () => { starts++; },
  }), /未启动第二个服务/);
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => ({ ...status(), protocolVersion: 2 } as unknown as WorkspaceServiceStatus),
    startService: () => { starts++; },
  }), /协议版本不兼容/);
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => { throw Object.assign(new Error('连接工作区服务失败'), { code: 'CONNECT_FAILED', connectionCode: 'EACCES' }); },
    startService: () => { starts++; },
  }), /未启动第二个服务/);
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => { throw Object.assign(new Error('未知传输错误'), { code: 'UNKNOWN_TRANSPORT' }); },
    startService: () => { starts++; },
  }), /未启动第二个服务/);
  assert.equal(starts, 0);
});
