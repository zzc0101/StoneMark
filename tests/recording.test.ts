import assert from 'node:assert/strict';
import test from 'node:test';
import type { RecordedFlowPayload } from '../src/contracts/recorded-flows.js';
import { createRecordingPayload, makeRecordedStep, recordingEventSchema, RecordingRuntime, safeNavigationValue, withStep } from '../src/desktop/recording-runtime.js';

test('录制起点只保留稳定入口，当前现场标记为不可重建', () => {
  const payload = createRecordingPayload({
    flowId: 'flow-1', workspaceId: 'workspace-1', revisionId: 'R1', entryPageId: 'orders.list',
    scenarioId: null, pageId: 'orders.list', viewport: { width: 1280, height: 800, scale: 1 }, startMode: 'current',
  });
  assert.equal(payload.startMode, 'current');
  assert.equal(payload.reconstructible, false);
  assert.equal(payload.entryPageId, 'orders.list');
  assert.equal('pageId' in payload, false);
});

test('可信交互事件的页面路径贯穿校验并生成不含真实输入的步骤', () => {
  const input = recordingEventSchema.parse({
    type: 'fill', path: 'modules/orders/list.html', value: '示例输入',
    locator: { kind: 'element', stonemarkId: 'orders.search', role: 'textbox', name: '订单搜索', tag: 'input' },
  });
  const step = makeRecordedStep({ stepId: 'step-1', offsetMs: 24, pageId: 'orders.list', event: input });
  assert.equal(step.kind, 'fill');
  assert.equal(step.pageId, 'orders.list');
  assert.equal(step.target, 'orders.search');
  assert.equal(step.value, '示例输入');
  assert.equal(JSON.stringify(step).includes('customer-secret'), false);
});

test('导航保留普通业务查询和片段并拒绝凭据键或其他来源', () => {
  assert.deepEqual(safeNavigationValue('http://127.0.0.1:42000/orders?product=ticket#history', 'http://127.0.0.1:42000'), {
    pagePath: 'orders', value: '?product=ticket#history',
  });
  assert.equal(safeNavigationValue('http://127.0.0.1:42000/orders?access_token=secret', 'http://127.0.0.1:42000'), null);
  assert.equal(safeNavigationValue('http://127.0.0.1:42000/orders?sessionkey=secret', 'http://127.0.0.1:42000'), null);
  assert.equal(safeNavigationValue('http://127.0.0.1:42000/orders#sessiontoken=secret', 'http://127.0.0.1:42000'), null);
  assert.equal(safeNavigationValue('https://example.com/orders', 'http://127.0.0.1:42000'), null);
});

test('checkbox 连续变化保留每次最终布尔状态', () => {
  const first = recordingEventSchema.parse({ type: 'toggle', path: 'orders.html', value: 'false' });
  const second = recordingEventSchema.parse({ type: 'toggle', path: 'orders.html', value: 'true' });
  const steps = [first, second].map((event, index) => makeRecordedStep({
    stepId: `toggle-${index + 1}`, offsetMs: index * 50, pageId: 'orders.list', event,
  }));
  assert.deepEqual(steps.map((step) => step.value), ['false', 'true']);
});

test('步骤按录制时长限制顺序并拒绝无效定位', () => {
  const flow = createRecordingPayload({
    flowId: 'flow-2', workspaceId: 'workspace-1', revisionId: 'R2', entryPageId: 'orders.list',
    scenarioId: null, pageId: 'orders.list', viewport: { width: 1024, height: 768, scale: 1 }, startMode: 'entry',
  });
  const step = makeRecordedStep({
    stepId: 'step-2', offsetMs: 100, pageId: 'orders.list',
    event: { type: 'click', path: 'orders.html', locator: { kind: 'element', role: 'button', name: '打开详情', tag: 'button' } },
  });
  const next = withStep(flow, step);
  assert.equal(next.durationMs, 100);
  assert.equal(next.steps[0]?.locator?.name, '打开详情');
  assert.throws(() => recordingEventSchema.parse({ type: 'fill', path: 'orders.html', value: '用户实际输入' }));
});

test('停止后的流程不会接收之后标注的证据', async () => {
  const states: Array<{ status: string; flow: import('../src/contracts/recorded-flows.js').RecordedFlowPayload | null }> = [];
  let version = 0;
  const runtime = new RecordingRuntime((state) => states.push({ status: state.status, flow: state.flow }));
  const payload = createRecordingPayload({
    flowId: 'flow-3', workspaceId: 'workspace-1', revisionId: 'R1', entryPageId: 'orders.list',
    scenarioId: null, pageId: 'orders.list', viewport: { width: 1280, height: 800, scale: 1 }, startMode: 'entry',
  });
  await runtime.start(payload, 'workspace-1', async (flow) => ({
    ...flow, version: ++version, createdAt: '2026-11-18T00:00:00.000Z', updatedAt: '2026-11-18T00:00:00.000Z',
  }));
  runtime.record(makeRecordedStep({
    stepId: 'step-3', offsetMs: runtime.state.elapsedMs, pageId: 'orders.list',
    event: { type: 'click', path: 'modules/orders/list.html' },
  }));
  await runtime.stop();
  const stateCount = states.length;
  runtime.associateEvidence('orders.list', 'evidence-later');
  assert.equal(states.length, stateCount);
  assert.equal(runtime.state.status, 'stopped');
  assert.equal(runtime.state.flow?.steps[0]?.evidenceIds, undefined);
});

test('画布崩溃后即使保存暂时失败也保留录制步骤，可重试停止并完成草稿', async () => {
  const runtime = new RecordingRuntime(() => {});
  const payload = createRecordingPayload({
    flowId: 'flow-crash-recovery', workspaceId: 'workspace-1', revisionId: 'R4', entryPageId: 'orders.list',
    scenarioId: null, pageId: 'orders.list', viewport: { width: 1280, height: 800, scale: 1 }, startMode: 'entry',
  });
  let version = 0;
  let previewAlive = true;
  let verifyCrashSave = false;
  let failuresRemaining = 0;
  const saved: RecordedFlowPayload[] = [];
  await runtime.start(payload, 'workspace-1', async (flow) => {
    assert.equal(flow.workspaceId, 'workspace-1');
    assert.equal(flow.flowId, 'flow-crash-recovery');
    assert.equal(flow.revisionId, 'R4');
    if (verifyCrashSave) assert.equal(previewAlive, false, '崩溃后保存草稿不能依赖已销毁的预览');
    if (failuresRemaining > 0) {
      failuresRemaining--;
      throw new Error('模拟服务短暂不可用');
    }
    saved.push(flow);
    return {
      ...flow,
      version: ++version,
      createdAt: '2026-11-18T00:00:00.000Z',
      updatedAt: '2026-11-18T00:00:00.000Z',
    };
  });

  verifyCrashSave = true;
  previewAlive = false;
  failuresRemaining = 2;
  runtime.record(makeRecordedStep({
    stepId: 'crash-step-1', offsetMs: runtime.state.elapsedMs, pageId: 'orders.detail',
    event: { type: 'click', path: 'modules/orders/detail.html' },
  }));
  const firstStop = await runtime.stop();
  assert.equal(firstStop.status, 'paused');
  assert.equal(firstStop.flow?.steps.length, 1);
  assert.match(firstStop.error ?? '', /录制已暂停/);

  const recoveredStop = await runtime.stop();
  assert.equal(recoveredStop.status, 'stopped');
  assert.equal(recoveredStop.flow?.steps[0]?.stepId, 'crash-step-1');
  assert.equal(saved.at(-1)?.steps[0]?.stepId, 'crash-step-1');
});
