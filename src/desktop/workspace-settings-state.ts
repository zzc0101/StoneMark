import type { WorkspaceSettings } from '../contracts/workspace-service.js';
import type { ViewportPreference } from './viewport.js';

const defaultViewport: ViewportPreference = { mode: 'responsive', zoom: 'fit' };

/** 将设置缓存和当前画布视口分开；只有新工作区会话初始化才应用默认视口。 */
export class WorkspaceSettingsState {
  private settings: WorkspaceSettings | null = null;
  private viewport: ViewportPreference = { ...defaultViewport };

  get cached(): WorkspaceSettings | null { return this.settings; }
  get viewportPreference(): ViewportPreference { return this.viewport; }

  remember(settings: WorkspaceSettings): void {
    this.settings = settings;
  }

  initializeSession(settings: WorkspaceSettings, fallbackViewport?: ViewportPreference): ViewportPreference {
    this.settings = settings;
    this.viewport = settings.settings.viewport ?? (fallbackViewport ? { ...fallbackViewport } : { ...defaultViewport });
    return this.viewport;
  }

  clearSession(): void {
    this.settings = null;
    this.viewport = { ...defaultViewport };
  }

  setViewportPreference(viewport: ViewportPreference): void {
    this.viewport = viewport;
  }
}

export function resolveExpectedWorkspaceOwner(
  current: { kind: string; workspaceId?: string },
  expectedWorkspaceId?: unknown,
): string | null {
  if (expectedWorkspaceId === undefined) return current.kind === 'workspace' ? current.workspaceId ?? null : null;
  if (typeof expectedWorkspaceId !== 'string' || current.kind !== 'workspace' || current.workspaceId !== expectedWorkspaceId) {
    throw new Error('工作区请求已变化，请刷新后重试');
  }
  return expectedWorkspaceId;
}

export function canRollbackViewport(input: {
  currentWorkspaceId: string | null;
  expectedWorkspaceId: string;
  currentGeneration: number;
  expectedGeneration: number;
  currentViewport: ViewportPreference;
  appliedViewport: ViewportPreference;
}): boolean {
  return input.currentWorkspaceId === input.expectedWorkspaceId
    && input.currentGeneration === input.expectedGeneration
    && input.currentViewport === input.appliedViewport;
}
