import type { UpdateBlocker } from '../contracts/updater.js';
import type { WorkspaceServiceStatus } from '../contracts/workspace-service.js';

const ACTIVE_AI_HOST_STATUSES = new Set([
  'starting',
  'running',
  'waitingApproval',
  'stopping',
  'unknown',
]);

export interface UpdateGuardWorkspaceClient {
  requestServiceStatus(): Promise<WorkspaceServiceStatus>;
  listProjectWorkspaces(): Promise<Array<{ workspaceId: string; name?: string }>>;
  requestWorkspaceContext(workspaceId: string): Promise<{
    storage?: { saving?: boolean; activeAttemptId?: string | null };
  }>;
  listAIHostRuns(workspaceId: string, offset: number): Promise<{
    items: Array<{ status?: string }>;
    nextOffset: number | null;
  }>;
}

export interface UpdateGuardDependencies {
  isRecordingActive(): boolean;
  isReplayActive(): boolean;
  isDeliveryActive(): boolean;
  isComparisonActive(): boolean;
  workspaceClient: UpdateGuardWorkspaceClient;
}

export interface UpdateReadinessResult {
  ready: boolean;
  blockers: UpdateBlocker[];
  serviceRunning: boolean;
  servicePid: number | null;
  serviceStatus: WorkspaceServiceStatus | null;
}

function isServiceOfflineError(error: unknown): boolean {
  const err = error as { code?: string; connectionCode?: string } | null;
  if (!err || typeof err !== 'object') return false;
  if (err.connectionCode === 'ENOENT' || err.connectionCode === 'ECONNREFUSED') return true;
  if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') return true;
  return false;
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240);
}

/**
 * 升级前统一安全门禁：
 * 1) 校验桌面端无活动录制、回放、导出备份或对比截图任务；
 * 2) 校验所有已登记工作区无写入中、无活动评审批次且无运行中的 AI 宿主任务；
 * 3) 若服务通信状态不确定则保守阻断，绝不在未知状态下强行覆盖程序。
 */
export async function checkUpdateInstallReadiness(
  deps: UpdateGuardDependencies,
): Promise<UpdateReadinessResult> {
  const blockers: UpdateBlocker[] = [];

  if (deps.isRecordingActive()) {
    blockers.push({
      code: 'RECORDING_ACTIVE',
      scope: 'desktop',
      message: '流程录制正在进行中，请先停止录制后再更新。',
    });
  }
  if (deps.isReplayActive()) {
    blockers.push({
      code: 'REPLAY_ACTIVE',
      scope: 'desktop',
      message: '独立流程回放正在运行，请先停止回放后再更新。',
    });
  }
  if (deps.isDeliveryActive()) {
    blockers.push({
      code: 'DELIVERY_ACTIVE',
      scope: 'desktop',
      message: '正在执行原型导出或工作区备份/恢复，请等待任务结束后再更新。',
    });
  }
  if (deps.isComparisonActive()) {
    blockers.push({
      code: 'COMPARISON_ACTIVE',
      scope: 'desktop',
      message: '正在生成页面修订对比，请稍候完成后再更新。',
    });
  }

  let serviceStatus: WorkspaceServiceStatus | null = null;
  try {
    serviceStatus = await deps.workspaceClient.requestServiceStatus();
  } catch (error) {
    if (isServiceOfflineError(error)) {
      return {
        ready: blockers.length === 0,
        blockers,
        serviceRunning: false,
        servicePid: null,
        serviceStatus: null,
      };
    }
    blockers.push({
      code: 'SERVICE_STATUS_UNKNOWN',
      scope: 'service',
      message: `无法确认本地工作区服务状态，已暂缓更新：${formatErrorMessage(error)}`,
    });
    return {
      ready: false,
      blockers,
      serviceRunning: false,
      servicePid: null,
      serviceStatus: null,
    };
  }

  if (serviceStatus.protocolVersion !== 1 || !serviceStatus.ready || !Number.isInteger(serviceStatus.pid)) {
    blockers.push({
      code: 'SERVICE_STATUS_UNKNOWN',
      scope: 'service',
      message: '本地工作区服务尚未就绪或协议版本异常，已暂缓更新。',
    });
    return {
      ready: false,
      blockers,
      serviceRunning: true,
      servicePid: Number.isInteger(serviceStatus.pid) ? serviceStatus.pid : null,
      serviceStatus,
    };
  }

  try {
    const workspaces = await deps.workspaceClient.listProjectWorkspaces();
    for (const item of workspaces) {
      const workspaceLabel = item.name ? `「${item.name}」` : item.workspaceId;
      const context = await deps.workspaceClient.requestWorkspaceContext(item.workspaceId);
      if (context.storage?.saving) {
        blockers.push({
          code: 'WORKSPACE_SAVING',
          scope: 'workspace',
          workspaceId: item.workspaceId,
          message: `工作区 ${workspaceLabel} 正在写入数据，请等待保存完成后再更新。`,
        });
      }
      if (context.storage?.activeAttemptId) {
        blockers.push({
          code: 'ACTIVE_REVIEW_ATTEMPT',
          scope: 'workspace',
          workspaceId: item.workspaceId,
          message: `工作区 ${workspaceLabel} 存在活动中的 AI 交接评审批次，请先完成或结束该批次。`,
        });
      }

      let offset = 0;
      let hasActiveRun = false;
      while (!hasActiveRun) {
        const page = await deps.workspaceClient.listAIHostRuns(item.workspaceId, offset);
        if (page.items.some((run) => typeof run.status === 'string' && ACTIVE_AI_HOST_STATUSES.has(run.status))) {
          hasActiveRun = true;
          blockers.push({
            code: 'ACTIVE_AI_HOST_RUN',
            scope: 'workspace',
            workspaceId: item.workspaceId,
            message: `工作区 ${workspaceLabel} 存在运行中的 AI 宿主任务，请先等待结束或停止后再更新。`,
          });
          break;
        }
        if (page.nextOffset === null) break;
        if (page.nextOffset <= offset) {
          throw new Error('AI 宿主运行列表分页状态无效');
        }
        offset = page.nextOffset;
      }
    }
  } catch (error) {
    blockers.push({
      code: 'SERVICE_STATUS_UNKNOWN',
      scope: 'service',
      message: `检查工作区空闲状态失败，已暂缓更新：${formatErrorMessage(error)}`,
    });
  }

  return {
    ready: blockers.length === 0,
    blockers,
    serviceRunning: true,
    servicePid: serviceStatus.pid,
    serviceStatus,
  };
}
