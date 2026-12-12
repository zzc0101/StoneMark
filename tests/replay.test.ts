import assert from 'node:assert/strict';
import test from 'node:test';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import type { ReplayRun, ReplayRunPayload, ReplayStepResult } from '../src/contracts/replay-runs.js';
import { ReplayRuntime, ReplayStepError, resolveReplayValue, validateReplayVariables } from '../src/desktop/replay-runtime.js';

function makeFlow(): RecordedFlowPayload {
  return {
    flowId: 'flow-replay-1', workspaceId: 'workspace-1', name: '回放流程', revisionId: 'R1', entryPageId: 'orders.list',
    scenarioId: null, viewport: { width: 1024, height: 768, scale: 1 }, startMode: 'entry', reconstructible: true, status: 'saved', durationMs: 100,
    steps: [
      { stepId: 'step-1', offsetMs: 10, pageId: 'orders.list', kind: 'click', target: 'orders.open', locator: { kind: 'element', stonemarkId: 'orders.open' } },
      { stepId: 'step-2', offsetMs: 50, pageId: 'orders.detail', kind: 'fill', target: 'orders.reason', locator: { kind: 'element', stonemarkId: 'orders.reason' }, value: '{{reason}}' },
      { stepId: 'step-3', offsetMs: 100, pageId: 'orders.detail', kind: 'check', target: 'orders.result', locator: { kind: 'element', stonemarkId: 'orders.result' }, expected: { visible: true, text: '{{expectedText}}' } },
    ],
  };
}

function runPayload(mode: 'all' | 'step' = 'step'): ReplayRunPayload {
  return {
    runId: 'run-1', workspaceId: 'workspace-1', flow: makeFlow(), flowVersion: 4, revisionId: 'R1', mode,
    status: 'paused', startedAt: '2026-11-18T00:00:00.000Z', finishedAt: null, nextStepIndex: 0, results: [], error: null,
  };
}

function saver() {
  let version = 0;
  const saved: ReplayRunPayload[] = [];
  const save = async (payload: ReplayRunPayload, expectedVersion: number | null): Promise<ReplayRun> => {
    assert.equal(expectedVersion, version || null);
    version += 1;
    saved.push(structuredClone(payload));
    return { ...structuredClone(payload), version, createdAt: '2026-11-18T00:00:00.000Z', updatedAt: '2026-11-18T00:00:01.000Z' };
  };
  return { save, saved, get version() { return version; } };
}

test('单步模式逐步保存，继续全段后按前缀通过', async () => {
  const storage = saver();
  const driven: string[] = [];
  const runtime = new ReplayRuntime(() => undefined);
  await runtime.start(runPayload('step'), storage.save, async (_flow, step) => { driven.push(step.stepId); return { message: '步骤通过' }; }, async () => undefined, { reason: '示例原因', expectedText: '订单已提交' });
  await runtime.next();
  assert.equal(runtime.state?.status, 'paused');
  assert.equal(runtime.state?.nextStepIndex, 1);
  assert.deepEqual(driven, ['step-1']);
  await runtime.run();
  assert.equal(runtime.state?.status, 'passed');
  assert.deepEqual(runtime.state?.results.map((result) => result.status), ['passed', 'passed', 'passed']);
  assert.equal(storage.saved.at(-1)?.nextStepIndex, 3);
});

test('变量缺失会在启动前列出步骤，含预期文字变量', () => {
  assert.throws(() => validateReplayVariables(makeFlow(), { reason: '原因' }), /expectedText.*步骤 3/);
  assert.deepEqual(validateReplayVariables(makeFlow(), { reason: '原因', expectedText: '完成' }), { reason: '原因', expectedText: '完成' });
});

test('中文变量名可用于动作值和检查点文本和值', async () => {
  const flow = makeFlow();
  flow.steps[1] = { ...flow.steps[1]!, value: '{{订单号}}' };
  flow.steps[2] = { ...flow.steps[2]!, expected: { visible: true, text: '已提交 {{订单号}}', value: '{{订单号}}' } };
  const variables = validateReplayVariables(flow, { 订单号: 'STONEMARK-2026' });
  const storage = saver();
  const resolved: string[] = [];
  const runtime = new ReplayRuntime(() => undefined);
  await runtime.start({ ...runPayload('all'), flow }, storage.save, async (_flow, step, passedVariables) => {
    if (step.kind === 'fill') resolved.push(resolveReplayValue(step.value ?? '', passedVariables));
    if (step.kind === 'check') {
      resolved.push(resolveReplayValue(step.expected?.text ?? '', passedVariables));
      resolved.push(resolveReplayValue(step.expected?.value ?? '', passedVariables));
    }
    return { message: '步骤通过' };
  }, async () => undefined, variables);
  await runtime.run();
  assert.equal(runtime.state?.status, 'passed');
  assert.deepEqual(resolved, ['STONEMARK-2026', '已提交 STONEMARK-2026', 'STONEMARK-2026']);
  assert.throws(() => validateReplayVariables({ ...flow, steps: [{ ...flow.steps[1]!, value: '{{订单 号}}' }] }, { 订单号: 'STONEMARK-2026' }), /步骤 1.*名称格式无效/);
});

test('profile.name 等普通字段不会被敏感目标启发式误拦', () => {
  const flow = makeFlow();
  flow.steps[1] = { ...flow.steps[1]!, target: 'profile.name', locator: { kind: 'element', stonemarkId: 'profile.name', name: 'Profile name' } };
  assert.deepEqual(validateReplayVariables(flow, { reason: '示例名', expectedText: '完成' }), { reason: '示例名', expectedText: '完成' });
});

test('运行时冻结流程快照，状态回包可变但不会改引擎内容', async () => {
  const storage = saver();
  const original = runPayload('step');
  const runtime = new ReplayRuntime(() => undefined);
  await runtime.start(original, storage.save, async () => ({ message: '步骤通过' }), async () => undefined, { reason: '原因', expectedText: '文本' });
  assert.equal(Object.isFrozen(original.flow), false);
  const returned = runtime.state!;
  (returned.flow.steps[0] as { target?: string }).target = 'changed';
  assert.equal(runtime.state?.flow.steps[0]?.target, 'orders.open');
});

test('单步开始后可在未执行步骤上停止', async () => {
  const storage = saver();
  let calls = 0;
  const runtime = new ReplayRuntime(() => undefined);
  await runtime.start(runPayload('step'), storage.save, async () => { calls += 1; return { message: '步骤通过' }; }, async () => undefined, { reason: '原因', expectedText: '文本' });
  await runtime.stop();
  assert.equal(calls, 0);
  assert.equal(runtime.state?.status, 'stopped');
  assert.equal(runtime.state?.results[0]?.status, 'stopped');
});

for (const failure of ['目标不存在', '目标不唯一（匹配 2 个）', '页面文本未达到检查预期']) {
  test(`步骤失败“${failure}”会留下失败结果和证据`, async () => {
    const storage = saver();
    const runtime = new ReplayRuntime(() => undefined);
    await runtime.start(runPayload('step'), storage.save, async () => { throw new ReplayStepError(failure, { visible: false }); }, async () => 'replay-evidence-1', { reason: '原因', expectedText: '文本' });
    await runtime.next();
    assert.equal(runtime.state?.status, 'failed');
    assert.equal(runtime.state?.results.at(-1)?.status, 'failed');
    assert.equal(runtime.state?.results.at(-1)?.evidenceId, 'replay-evidence-1');
  });
}

test('自动保存失败时暂停保留步骤，后续重试可继续', async () => {
  const good = saver();
  let failOnce = true;
  const runtime = new ReplayRuntime(() => undefined);
  const flakySave = async (payload: ReplayRunPayload, expectedVersion: number | null): Promise<ReplayRun> => {
    if (failOnce) { failOnce = false; throw new Error('磁盘暂不可用'); }
    return good.save(payload, expectedVersion);
  };
  await runtime.start(runPayload('step'), flakySave, async () => ({ message: '步骤通过' }), async () => undefined, { reason: '原因', expectedText: '文本' });
  assert.equal(runtime.state?.status, 'paused');
  await runtime.run();
  assert.equal(runtime.state?.status, 'passed');
  assert.equal(runtime.state?.results.length, 3);
});

test('保存已提交但响应丢失时先核对同一快照，再按新版本继续', async () => {
  let version = 0;
  let stored: ReplayRun | null = null;
  let calls = 0;
  const save = async (payload: ReplayRunPayload, expectedVersion: number | null): Promise<ReplayRun> => {
    assert.equal(expectedVersion, version || null);
    version += 1;
    calls += 1;
    stored = { ...structuredClone(payload), version, createdAt: '2026-11-18T00:00:00.000Z', updatedAt: `2026-11-18T00:00:0${version}.000Z` };
    if (calls === 3) throw new Error('服务已提交但响应连接中断');
    return stored;
  };
  const read = async (runId: string): Promise<ReplayRun> => {
    const current = stored as ReplayRun | null;
    if (!current || current.runId !== runId) throw new Error('NOT_FOUND');
    return current;
  };
  const runtime = new ReplayRuntime(() => undefined);
  await runtime.start(runPayload('step'), save, async () => ({ message: '步骤通过' }), async () => undefined, { reason: '原因', expectedText: '文本' }, read);
  await runtime.next();
  assert.equal(runtime.state?.version, version);
  assert.equal(runtime.state?.status, 'paused');
  await runtime.run();
  assert.equal(runtime.state?.status, 'passed');
  const persistedRun = stored as ReplayRun | null;
  assert.ok(persistedRun);
  assert.deepEqual(persistedRun.results.map((result: ReplayStepResult) => result.status), ['passed', 'passed', 'passed']);
});

test('停止会中止正在等待的步骤并保存停止结果', async () => {
  const storage = saver();
  let enteredResolve!: () => void;
  const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
  const runtime = new ReplayRuntime(() => undefined);
  await runtime.start(runPayload('all'), storage.save, async (_flow, _step, _variables, signal) => {
    enteredResolve();
    await new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    return { message: '不可达' };
  }, async () => undefined, { reason: '原因', expectedText: '文本' });
  const running = runtime.run();
  await entered;
  await runtime.stop();
  await running;
  assert.equal(runtime.state?.status, 'stopped');
  assert.equal(runtime.state?.results[0]?.status, 'stopped');
  assert.equal(storage.saved.at(-1)?.status, 'stopped');
});
