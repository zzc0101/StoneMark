import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkspaceSettings } from '../src/contracts/workspace-service.js';
import { canRollbackViewport, resolveExpectedWorkspaceOwner, WorkspaceSettingsState } from '../src/desktop/workspace-settings-state.js';
import type { ViewportPreference } from '../src/desktop/viewport.js';

function settings(viewport: ViewportPreference | undefined, version: number): WorkspaceSettings {
  return {
    workspaceId: 'workspace-a',
    version,
    updatedAt: new Date(0).toISOString(),
    settings: {
      network: { allowedOrigins: [] },
      ...(viewport ? { viewport } : {}),
    },
  };
}

test('读取与保存设置只更新缓存，不改变当前画布视口；新会话初始化才采用默认值', () => {
  const state = new WorkspaceSettingsState();
  const currentViewport: ViewportPreference = { mode: 'custom', width: 1280, height: 720, zoom: 75 };
  const savedViewport: ViewportPreference = { mode: 'custom', width: 1440, height: 900, zoom: 'fit' };
  state.setViewportPreference(currentViewport);

  state.remember(settings(savedViewport, 1));
  assert.deepEqual(state.viewportPreference, currentViewport);
  state.remember(settings(savedViewport, 2));
  assert.deepEqual(state.viewportPreference, currentViewport);
  assert.equal(state.cached?.version, 2);

  assert.deepEqual(state.initializeSession(settings(savedViewport, 2)), savedViewport);
  assert.deepEqual(state.viewportPreference, savedViewport);
  state.clearSession();
  assert.deepEqual(state.viewportPreference, { mode: 'responsive', zoom: 'fit' });
});

test('owner不匹配会在设置或视口产生副作用前被拒绝', () => {
  const state = new WorkspaceSettingsState();
  const currentViewport: ViewportPreference = { mode: 'custom', width: 1280, height: 720, zoom: 100 };
  state.setViewportPreference(currentViewport);

  assert.throws(() => resolveExpectedWorkspaceOwner({ kind: 'workspace', workspaceId: 'workspace-b' }, 'workspace-a'), /工作区请求已变化/);
  assert.deepEqual(state.viewportPreference, currentViewport);
  assert.throws(() => resolveExpectedWorkspaceOwner({ kind: 'demo', workspaceId: 'ws-orders-demo' }, 'workspace-a'), /工作区请求已变化/);
  assert.deepEqual(state.viewportPreference, currentViewport);
  assert.equal(resolveExpectedWorkspaceOwner({ kind: 'workspace', workspaceId: 'workspace-a' }, 'workspace-a'), 'workspace-a');
});

test('迟到恢复失败不会回滚新工作区或同工作区后续视口', async () => {
  const state = new WorkspaceSettingsState();
  const appliedByRecovery: ViewportPreference = { mode: 'custom', width: 1280, height: 720, zoom: 75 };
  const previous: ViewportPreference = { mode: 'responsive', zoom: 'fit' };
  state.setViewportPreference(appliedByRecovery);
  let rejectOpen!: (error: Error) => void;
  const opening = new Promise<void>((_resolve, reject) => { rejectOpen = reject; });
  const recovery = opening.catch(() => {
    if (canRollbackViewport({
      currentWorkspaceId: 'workspace-b',
      expectedWorkspaceId: 'workspace-a',
      currentGeneration: 4,
      expectedGeneration: 3,
      currentViewport: state.viewportPreference,
      appliedViewport: appliedByRecovery,
    })) state.setViewportPreference(previous);
  });
  state.initializeSession(settings({ mode: 'custom', width: 1440, height: 900, zoom: 100 }, 1));
  rejectOpen(new Error('旧恢复迟到失败'));
  await recovery;
  assert.deepEqual(state.viewportPreference, { mode: 'custom', width: 1440, height: 900, zoom: 100 });

  const newerViewport: ViewportPreference = { mode: 'custom', width: 1600, height: 900, zoom: 75 };
  state.setViewportPreference(appliedByRecovery);
  let rejectSecondOpen!: (error: Error) => void;
  const secondOpening = new Promise<void>((_resolve, reject) => { rejectSecondOpen = reject; });
  const sameWorkspaceRecovery = secondOpening.catch(() => {
    if (canRollbackViewport({
      currentWorkspaceId: 'workspace-a',
      expectedWorkspaceId: 'workspace-a',
      currentGeneration: 3,
      expectedGeneration: 3,
      currentViewport: state.viewportPreference,
      appliedViewport: appliedByRecovery,
    })) state.setViewportPreference(previous);
  });
  state.setViewportPreference(newerViewport);
  rejectSecondOpen(new Error('旧恢复迟到失败'));
  await sameWorkspaceRecovery;
  assert.deepEqual(state.viewportPreference, newerViewport);
});
