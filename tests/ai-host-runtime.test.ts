import test from 'node:test';
import assert from 'node:assert/strict';
import type { AIHostRun } from '../src/contracts/ai-hosts.js';
import { AIHostRuntime, canResumeFrom, createAIHostRunOnce, stableAIHostRunId } from '../src/desktop/ai-host-runtime.js';

function makeRun(): AIHostRun {
  return {
    runId: 'run-1', requestId: 'request-1', workspaceId: 'workspace-1', batchId: 'batch-1', host: 'codex',
    sourceDirectory: 'C:\\项目 空间\\订单', claimRequestId: 'request-1', previousRunId: null,
    sessionId: null, turnId: null, pid: null, status: 'starting', message: '准备启动', exitCode: null,
    startedAt: new Date().toISOString(), finishedAt: null, version: 1, updatedAt: new Date().toISOString(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

test('幂等重复start不重复创建宿主进程，最终退出由confirmExit持久化', async () => {
  const exit = deferred<{ status: 'succeeded'; message: string; exitCode: number }>();
  const run = makeRun();
  const updates: string[] = [];
  let launches = 0;
  let finalRun = run;
  const runtime = new AIHostRuntime({
    update: async (current, patch) => { updates.push(patch.status ?? 'update'); return { ...current, ...patch, version: current.version + 1 }; },
    confirmExit: async (current, result) => { finalRun = { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 }; return finalRun; },
    onState: () => undefined,
  });
  await runtime.start(run, true, async () => {
    launches += 1;
    return { pid: 1212, waitForExit: () => exit.promise, stop: async () => undefined, respondApproval: async () => undefined };
  });
  await runtime.start(run, false, async () => { launches += 1; throw new Error('不应重启'); });
  assert.equal(launches, 1);
  exit.resolve({ status: 'succeeded', message: '任务完成', exitCode: 0 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(finalRun.status, 'succeeded');
  assert.ok(updates.includes('running'));
});

test('启动阶段stop会等待子进程句柄后停止并保留完成状态', async () => {
  const session = deferred<{ pid: number; waitForExit: () => Promise<{ status: 'stopped'; message: string; exitCode: number }>; stop: () => Promise<void>; respondApproval: () => Promise<void> }>();
  const exit = deferred<{ status: 'stopped'; message: string; exitCode: number }>();
  let stopped = 0;
  let persistedStatus = '';
  const runtime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => { persistedStatus = result.status; return { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 }; },
    onState: () => undefined,
  });
  await runtime.start(makeRun(), true, async () => session.promise);
  await runtime.stop('run-1');
  session.resolve({ pid: 3131, waitForExit: () => exit.promise, stop: async () => { stopped += 1; }, respondApproval: async () => undefined });
  await new Promise((resolve) => setTimeout(resolve, 0));
  exit.resolve({ status: 'stopped', message: '已停止', exitCode: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stopped, 1);
  assert.equal(persistedStatus, 'stopped');
});

test('仅允许相同工作区、批次、宿主、源目录的terminal session续接', () => {
  const previous = { ...makeRun(), status: 'failed' as const, sessionId: 'session-1' };
  assert.equal(canResumeFrom(previous, previous), true);
  assert.equal(canResumeFrom(previous, { ...previous, batchId: 'other-batch' }), false);
  assert.equal(canResumeFrom({ ...previous, status: 'running' }, previous), false);
});

test('桌面start请求使用稳定runId，重复调用和保存回包丢失均不会重新创建', async () => {
  const stored = new Map<string, AIHostRun>();
  let createCount = 0;
  const input = { requestId: 'request-中文-1', batchId: 'batch-1', host: 'codex' as const, sourceDirectory: 'C:\\项目 空间\\订单', previousRunId: null };
  const create = async (payload: Parameters<typeof createAIHostRunOnce>[1] & { runId: string }) => {
    createCount += 1;
    const run: AIHostRun = { ...makeRun(), ...payload, claimRequestId: payload.requestId };
    stored.set(run.runId, run);
    if (createCount === 1) throw new Error('数据库已提交，但调用方未收到回包');
    return { run, created: true };
  };
  const get = async (runId: string) => stored.get(runId) ?? null;
  const first = await createAIHostRunOnce('workspace-1', input, get, create);
  const second = await createAIHostRunOnce('workspace-1', input, get, create);
  assert.equal(first.run.runId, stableAIHostRunId('workspace-1', input.requestId));
  assert.equal(first.created, false);
  assert.equal(second.created, false);
  assert.equal(first.run.runId, second.run.runId);
  assert.equal(createCount, 1);
});

test('进程尚未spawn时仍归运行层管理，可见、可停止且拒绝确认结束', async () => {
  const session = deferred<{
    pid: number;
    waitForExit: () => Promise<{ status: 'stopped'; message: string; exitCode: number }>;
    stop: () => Promise<void>;
    respondApproval: () => Promise<void>;
  }>();
  const runtime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => ({ ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 }),
    onState: () => undefined,
  });
  await runtime.start(makeRun(), true, async () => session.promise);

  const queried = runtime.state(makeRun());
  assert.deepEqual(Object.keys(queried).sort(), ['approval', 'owned', 'run', 'workspaceId']);
  assert.equal(queried.workspaceId, 'workspace-1');
  assert.equal(queried.run.runId, 'run-1');
  assert.equal(queried.owned, true, 'pending launch在创建child前也必须归当前运行层拥有');
  assert.equal(runtime.beginExternalExitConfirmation('run-1'), false, '不能把运行层正在启动的任务当成外部未知任务确认结束');
  const stopped = await runtime.stop('run-1');
  assert.equal(stopped?.status, 'stopping');
  assert.equal(runtime.canLaunch('run-1'), false, '停止后异步launch回调必须能在spawn前识别取消');

  session.resolve({
    pid: 2020,
    waitForExit: async () => ({ status: 'stopped', message: '已停止', exitCode: 1 }),
    stop: async () => undefined,
    respondApproval: async () => undefined,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await runtime.close();
});

test('应用关闭期间create返回后拒绝注册launch，不能再spawn宿主', async () => {
  const created = deferred<AIHostRun>();
  const launchRuntime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => ({ ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 }),
    onState: () => undefined,
  });
  const pendingCreate = created.promise;
  await launchRuntime.close();
  created.resolve(makeRun());
  let spawnCount = 0;
  await assert.rejects(pendingCreate.then((run) => launchRuntime.start(run, true, async () => {
    spawnCount += 1;
    throw new Error('不应到达spawn');
  })), /应用正在关闭/);
  assert.equal(spawnCount, 0);
});

test('旧审批响应完成时保留已经排入的下一条审批', async () => {
  const exit = deferred<{ status: 'succeeded'; message: string; exitCode: number }>();
  const run = makeRun();
  let runtime: AIHostRuntime;
  const second = { approvalId: 'approval-second', title: '第二条工具审批', detail: '只显示第二条', canAllow: true };
  let secondApprovalUpdate: Promise<void> | null = null;
  runtime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => ({ ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 }),
    onState: () => undefined,
  });
  await runtime.start(run, true, async () => ({
    pid: 5151,
    waitForExit: () => exit.promise,
    stop: async () => undefined,
    respondApproval: async (approvalId) => {
      assert.equal(approvalId, 'approval-first');
      secondApprovalUpdate = runtime.setApproval(run.runId, second);
      await secondApprovalUpdate;
    },
  }));
  const first = { approvalId: 'approval-first', title: '第一条工具审批', detail: '只显示第一条', canAllow: true };
  await runtime.setApproval(run.runId, first);
  await runtime.respondApproval(run.runId, first.approvalId, 'allow');
  await secondApprovalUpdate;
  const state = runtime.ownedState(run.runId);
  assert.equal(state?.approval?.approvalId, second.approvalId, '响应旧队首后不能清空下一条新审批');
  assert.equal(state?.run.status, 'waitingApproval', '新审批到达后运行状态仍等待用户决定');
  await runtime.stop(run.runId);
  exit.resolve({ status: 'succeeded', message: '测试完成', exitCode: 0 });
  await runtime.close();
});

test('stop在异步发现阶段生效后，launch必须在spawn前重新核验并结束为stopped', async () => {
  const discovery = deferred<void>();
  const confirmed = deferred<AIHostRun>();
  const runtime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => {
      const final = { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 };
      confirmed.resolve(final);
      return final;
    },
    onState: () => undefined,
  });
  let spawnCount = 0;
  await runtime.start(makeRun(), true, async () => {
    await discovery.promise;
    if (!runtime.canLaunch('run-1')) throw new Error('运行已取消，停止spawn');
    spawnCount += 1;
    throw new Error('不应到达spawn');
  });
  assert.equal(runtime.state(makeRun()).owned, true);
  await runtime.stop('run-1');
  discovery.resolve();
  const final = await Promise.race([confirmed.promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000))]);
  assert.ok(final);
  assert.equal(final.status, 'stopped');
  assert.equal(spawnCount, 0);
});

test('认证或协议初始化失败不冒报为用户已停止', async () => {
  const ready = deferred<void>();
  const exited = deferred<{ status: 'failed'; message: string; exitCode: number }>();
  const confirmed = deferred<AIHostRun>();
  const runtime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => {
      const final = { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 };
      confirmed.resolve(final);
      return final;
    },
    onState: () => undefined,
  });
  let cleanupStops = 0;
  await runtime.start(makeRun(), true, async () => ({
    pid: 777,
    ready: ready.promise,
    waitForExit: () => exited.promise,
    stop: async () => { cleanupStops += 1; exited.resolve({ status: 'failed', message: '认证失败', exitCode: 1 }); },
    respondApproval: async () => undefined,
  }));
  ready.reject(new Error('宿主认证或协议初始化失败'));
  const final = await Promise.race([confirmed.promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000))]);
  assert.ok(final);
  assert.equal(cleanupStops, 1);
  assert.equal(final.status, 'failed');
  assert.match(final.message, /认证失败/);
});

test('服务状态更新失败后保留unknown与owner，重试确认而不误记stopped', async () => {
  const exited = deferred<{ status: 'failed'; message: string; exitCode: number }>();
  const confirmed = deferred<AIHostRun>();
  let failRunningUpdate = true;
  let confirmCalls = 0;
  const runtime = new AIHostRuntime({
    update: async (current, patch) => {
      if (patch.status === 'running' && failRunningUpdate) { failRunningUpdate = false; throw new Error('工作区服务暂时断开'); }
      return { ...current, ...patch, version: current.version + 1 };
    },
    confirmExit: async (current, result) => {
      confirmCalls += 1;
      if (confirmCalls === 1) throw new Error('工作区服务暂时断开');
      const final = { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 };
      confirmed.resolve(final);
      return final;
    },
    onState: () => undefined,
  });
  await runtime.start(makeRun(), true, async () => ({
    pid: 888,
    waitForExit: () => exited.promise,
    stop: async () => { exited.resolve({ status: 'failed', message: '宿主已清理退出', exitCode: 1 }); },
    respondApproval: async () => undefined,
  }));
  const unknown = await new Promise<boolean>((resolve) => {
    const interval = setInterval(() => {
      if (runtime.state(makeRun()).run.status === 'unknown') {
        clearInterval(interval);
        clearTimeout(timeout);
        resolve(true);
      }
    }, 10);
    const timeout = setTimeout(() => { clearInterval(interval); resolve(false); }, 2000);
  });
  assert.ok(unknown);
  assert.equal(runtime.state(makeRun()).owned, true, '服务短暂断开时仍保持owned，避免允许用户误确认外部结束');
  assert.equal(runtime.state(makeRun()).run.status, 'unknown');
  const final = await Promise.race([confirmed.promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500))]);
  assert.ok(final);
  assert.equal(final.status, 'failed');
  assert.equal(confirmCalls, 2);
});

test('停止状态写入失败也会停止本机进程并在退出后确认终态', async () => {
  const exited = deferred<{ status: 'stopped'; message: string; exitCode: number }>();
  const confirmed = deferred<AIHostRun>();
  let stopCalls = 0;
  const runtime = new AIHostRuntime({
    update: async (current, patch) => {
      if (patch.status === 'stopping') throw new Error('工作区服务暂时断开');
      return { ...current, ...patch, version: current.version + 1 };
    },
    confirmExit: async (current, result) => {
      const final = { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 };
      confirmed.resolve(final);
      return final;
    },
    onState: () => undefined,
  });
  await runtime.start(makeRun(), true, async () => ({
    pid: 889,
    waitForExit: () => exited.promise,
    stop: async () => { stopCalls += 1; exited.resolve({ status: 'stopped', message: '进程树已停止', exitCode: 1 }); },
    respondApproval: async () => undefined,
  }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await runtime.stop('run-1');
  assert.equal(stopCalls, 1, '服务更新失败不能跳过本机停止信号');
  const final = await Promise.race([confirmed.promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000))]);
  assert.ok(final);
  assert.equal(final.status, 'stopped');
  assert.equal(runtime.state(makeRun()).owned, false);
});

test('无会话启动失败且首次终态确认失败时会自动重试并释放owner', async () => {
  const confirmed = deferred<AIHostRun>();
  let confirmCalls = 0;
  const runtime = new AIHostRuntime({
    update: async (current, patch) => ({ ...current, ...patch, version: current.version + 1 }),
    confirmExit: async (current, result) => {
      confirmCalls += 1;
      if (confirmCalls === 1) throw new Error('服务提交暂时失败');
      const final = { ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 };
      confirmed.resolve(final);
      return final;
    },
    onState: () => undefined,
  });
  await runtime.start(makeRun(), true, async () => { throw new Error('无效的CLI入口'); });
  const final = await Promise.race([confirmed.promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000))]);
  assert.ok(final);
  assert.equal(final.status, 'failed');
  assert.equal(confirmCalls, 2);
  assert.equal(runtime.state(makeRun()).owned, false);
});

test('stop先发本机停止信号，不等待服务端stopping写入', async () => {
  const updateGate = deferred<void>();
  const exited = deferred<{ status: 'stopped'; message: string; exitCode: number }>();
  let stopCalled = false;
  const runtime = new AIHostRuntime({
    update: async (current, patch) => {
      if (patch.status === 'stopping') await updateGate.promise;
      return { ...current, ...patch, version: current.version + 1 };
    },
    confirmExit: async (current, result) => ({ ...current, ...result, status: result.status, finishedAt: new Date().toISOString(), version: current.version + 1 }),
    onState: () => undefined,
  });
  await runtime.start(makeRun(), true, async () => ({
    pid: 890, waitForExit: () => exited.promise,
    stop: async () => { stopCalled = true; exited.resolve({ status: 'stopped', message: '已停止', exitCode: 1 }); },
    respondApproval: async () => undefined,
  }));
  await new Promise(resolve => setTimeout(resolve, 0));
  const stopping = runtime.stop('run-1');
  assert.equal(stopCalled, true);
  updateGate.resolve();
  await stopping;
});
