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

test('首次探测超时且恢复钩子安全清理成功时自动拉起新服务并握手', async () => {
  let checks = 0;
  let starts = 0;
  const reasons: string[] = [];
  const result = await ensureWorkspaceService({
    requestStatus: async () => {
      checks++;
      if (checks === 1) throw Object.assign(new Error('连接工作区服务超时'), { code: 'TIMEOUT' });
      return status(true, { instanceId: 'instance-recovered', pid: 456 });
    },
    recoverStaleService: async (ctx) => {
      reasons.push(ctx.reason);
      return true;
    },
    startService: () => { starts++; },
    timeoutMs: 1000,
    retryMs: 1,
  });
  assert.deepEqual(reasons, ['timeout']);
  assert.equal(starts, 1);
  assert.equal(result.startedByThisProcess, true);
  assert.equal(result.recoveredStale, true);
  assert.equal(result.status.instanceId, 'instance-recovered');
});

test('恢复钩子拒绝清理时绝不启动第二个服务', async () => {
  let starts = 0;
  let recoverCalls = 0;
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => { throw Object.assign(new Error('连接工作区服务超时'), { code: 'TIMEOUT' }); },
    recoverStaleService: async () => { recoverCalls++; return false; },
    startService: () => { starts++; },
    timeoutMs: 500,
    retryMs: 1,
  }), /未启动第二个服务/);
  assert.equal(recoverCalls, 1);
  assert.equal(starts, 0);
});

test('缺少必需能力或持续未就绪超时时通过恢复钩子接管重启，但协议版本不兼容仍拒绝替换', async () => {
  let capChecks = 0;
  let capStarts = 0;
  const capReasons: Array<{ reason: string; pid: number | null }> = [];
  const capResult = await ensureWorkspaceService({
    requestStatus: async () => {
      capChecks++;
      if (capChecks === 1) return status(true, { pid: 888, capabilities: ['workspace-settings'] });
      return status(true, { pid: 999, instanceId: 'instance-upgraded' });
    },
    recoverStaleService: async (ctx) => {
      capReasons.push({ reason: ctx.reason, pid: ctx.status?.pid ?? null });
      return true;
    },
    startService: () => { capStarts++; },
    timeoutMs: 500,
    retryMs: 1,
  });
  assert.deepEqual(capReasons, [{ reason: 'incompatible-capabilities', pid: 888 }]);
  assert.equal(capStarts, 1);
  assert.equal(capResult.recoveredStale, true);
  assert.equal(capResult.status.pid, 999);

  let notReadyRecovered = false;
  let notReadyStarts = 0;
  const notReadyReasons: string[] = [];
  const notReadyResult = await ensureWorkspaceService({
    requestStatus: async () => notReadyRecovered ? status(true, { pid: 1001 }) : status(false, { pid: 777 }),
    recoverStaleService: async (ctx) => {
      notReadyReasons.push(ctx.reason);
      notReadyRecovered = true;
      return true;
    },
    startService: () => { notReadyStarts++; },
    timeoutMs: 25,
    retryMs: 5,
  });
  assert.deepEqual(notReadyReasons, ['not-ready-timeout']);
  assert.equal(notReadyStarts, 1);
  assert.equal(notReadyResult.recoveredStale, true);
  assert.equal(notReadyResult.status.pid, 1001);

  let protoRecover = 0;
  let protoStarts = 0;
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => ({ ...status(), protocolVersion: 2 } as unknown as WorkspaceServiceStatus),
    recoverStaleService: async () => { protoRecover++; return true; },
    startService: () => { protoStarts++; },
  }), /协议版本不兼容/);
  assert.equal(protoRecover, 0);
  assert.equal(protoStarts, 0);
});

test('子进程启动后提前退出时立即中止 10s 轮询；若另一实例抢先就绪则复用成功', async () => {
  const startedAt = Date.now();
  await assert.rejects(ensureWorkspaceService({
    requestStatus: async () => { throw missing(); },
    startService: () => ({
      exited: new Promise(resolve => setTimeout(() => resolve({ code: 1, signal: null }), 15)),
    }),
    timeoutMs: 10_000,
    retryMs: 50,
  }), /提前退出（code=1 signal=null）/);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1500, `子进程秒退应快速中止轮询，实际耗时 ${elapsed}ms`);

  let raceChecks = 0;
  const raceResult = await ensureWorkspaceService({
    requestStatus: async () => {
      raceChecks++;
      if (raceChecks <= 2) throw missing();
      return status(true, { instanceId: 'instance-peer-won' });
    },
    startService: () => ({
      exited: Promise.resolve({ code: 0, signal: null }),
    }),
    timeoutMs: 10_000,
    retryMs: 50,
  });
  assert.equal(raceResult.status.instanceId, 'instance-peer-won');
});
