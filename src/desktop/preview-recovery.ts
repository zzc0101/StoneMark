import { pathSchema, projectPagePath, type Project } from '../contracts/index.js';
import {
  resolveWorkspacePreviewDefaults,
  type NormalizedWorkspaceSettings,
  type WorkspacePreviewExplicitSelection,
} from '../contracts/workspace-settings.js';
import type { ViewportPreference } from '../contracts/viewport.js';

export type PreviewRecoveryLocation = {
  pagePath: string;
  search: Array<[string, string]>;
  hash: string;
};

export type PreviewRecoveryNotice = {
  available: true;
  workspaceId: string;
  revisionId: string;
  entryPageId: string;
  pageId: string | null;
  pagePath: string;
  scenarioId: string | null;
  viewport: ViewportPreference;
  reason: string;
};

export type PreviewRecoverySnapshot = Omit<PreviewRecoveryNotice, 'available'> & {
  token: string;
  search: Array<[string, string]>;
  hash: string;
};

export type PreviewRecoverySessionIdentity = {
  viewId: number;
  workspaceId: string;
  revisionId: string;
  entryPageId: string;
  scenarioId: string | null;
};

/** 只复用来源视图和固定修订身份都仍匹配的待恢复位置。 */
export function previewRecoveryBelongsToSession(
  recovery: PreviewRecoverySnapshot | null,
  owner: PreviewRecoverySessionIdentity | null,
  current: PreviewRecoverySessionIdentity,
): boolean {
  return Boolean(recovery && owner
    && owner.viewId === current.viewId
    && owner.workspaceId === current.workspaceId
    && owner.revisionId === current.revisionId
    && owner.entryPageId === current.entryPageId
    && owner.scenarioId === current.scenarioId
    && recovery.workspaceId === current.workspaceId
    && recovery.revisionId === current.revisionId
    && recovery.entryPageId === current.entryPageId
    && recovery.scenarioId === current.scenarioId);
}

export function selectPreviewRecoveryForRetry<T extends PreviewRecoverySnapshot>(input: {
  pending: T | null;
  owner: PreviewRecoverySessionIdentity | null;
  current: PreviewRecoverySessionIdentity;
  captured: T | null;
}): T | null {
  return previewRecoveryBelongsToSession(input.pending, input.owner, input.current)
    ? input.pending
    : input.captured;
}

export function shouldClearPreviewRecoveryAfterNavigation(input: {
  ownerViewId: number | null;
  currentViewId: number;
  url: string;
  expectedOrigin: string;
}): boolean {
  return input.ownerViewId === input.currentViewId
    && parsePreviewRecoveryLocation(input.url, input.expectedOrigin) !== null;
}

export function restorePreviewEntry<T extends { entryPageId: string }>(
  activePreview: T,
  entryPageId: string,
  publish: (preview: T) => void,
): T {
  const restored = { ...activePreview, entryPageId };
  publish(restored);
  return restored;
}

export function capturePreviewRecoverySnapshot(input: {
  token: string;
  workspaceId: string;
  revisionId: string;
  entryPageId: string;
  scenarioId: string | null;
  project: Project;
  viewport: ViewportPreference;
  reason: string;
  url: string;
  origin: string;
}): PreviewRecoverySnapshot | null {
  const location = parsePreviewRecoveryLocation(input.url, input.origin);
  if (!location) return null;
  const pageId = input.project.modules
    .flatMap(module => module.pages.map(page => ({ id: page.id, path: projectPagePath(module.directory, page.path) })))
    .find(page => page.path === location.pagePath)?.id ?? null;
  return {
    token: input.token,
    workspaceId: input.workspaceId,
    revisionId: input.revisionId,
    entryPageId: input.entryPageId,
    pageId,
    pagePath: location.pagePath,
    scenarioId: input.scenarioId,
    viewport: { ...input.viewport },
    reason: input.reason.slice(0, 100),
    search: location.search,
    hash: location.hash,
  };
}

/** 先尝试Chromium报告的失败导航URL，再使用当前URL和最后成功的固定页面位置。 */
export function capturePreviewRecoveryFromCandidates(
  input: Omit<Parameters<typeof capturePreviewRecoverySnapshot>[0], 'url'> & { urlCandidates: readonly string[] },
): PreviewRecoverySnapshot | null {
  for (const url of input.urlCandidates) {
    const snapshot = capturePreviewRecoverySnapshot({ ...input, url });
    if (snapshot) return snapshot;
  }
  return null;
}

export function describePreviewRendererFailure(reason: string): string {
  if (reason === 'service-restarted') return '工作区服务已重新连接；当前修订和页面位置已保留，确认后可重新打开当前页。';
  if (reason === 'crashed') return '原型画布渲染进程意外崩溃；原修订和页面位置已保留，可重开继续复验。';
  if (reason === 'oom') return '原型画布因内存不足退出；原修订和页面位置已保留，释放内存后可重开。';
  if (reason === 'killed') return '原型画布进程被系统终止；原修订和页面位置已保留，可重开继续复验。';
  if (reason === 'load-failed') return '原型页面加载失败；原修订和页面位置已保留，可重试打开当前页或入口。';
  return '原型画布进程已退出；原修订和页面位置已保留，可重开继续复验。';
}

/** 解析固定预览地址；业务查询只留在主进程恢复状态中。 */
export function parsePreviewRecoveryLocation(value: string, expectedOrigin: string): PreviewRecoveryLocation | null {
  try {
    const url = new URL(value);
    if (url.origin !== expectedOrigin) return null;
    const pagePath = decodeURIComponent(url.pathname.replace(/^\//, ''));
    if (!pathSchema.safeParse(pagePath).success || !/\.html?$/i.test(pagePath)) return null;
    const search = [...url.searchParams.entries()].filter(([key]) => key.toLowerCase() !== 'stonemarkscenario');
    return { pagePath, search, hash: url.hash };
  } catch {
    return null;
  }
}

/** 在新固定会话URL上恢复业务查询与片段，保留新会话自己的场景参数。 */
export function restorePreviewLocation(value: string, search: Array<[string, string]>, hash: string, expectedOrigin: string): string {
  const url = new URL(value);
  if (url.origin !== expectedOrigin) throw new Error('恢复地址不属于原预览会话');
  const scenarioEntries = [...url.searchParams.entries()].filter(([key]) => key.toLowerCase() === 'stonemarkscenario');
  url.search = '';
  for (const [key, item] of scenarioEntries) url.searchParams.append(key, item);
  for (const [key, item] of search) {
    if (key.toLowerCase() !== 'stonemarkscenario') url.searchParams.append(key, item);
  }
  url.hash = hash;
  return url.href;
}

/** 恢复通知仅含定位元数据，不带query/hash。 */
export function makePreviewRecoveryNotice(input: Omit<PreviewRecoveryNotice, 'available'>): PreviewRecoveryNotice {
  return {
    available: true,
    workspaceId: input.workspaceId,
    revisionId: input.revisionId,
    entryPageId: input.entryPageId,
    pageId: input.pageId,
    pagePath: input.pagePath,
    scenarioId: input.scenarioId,
    viewport: { ...input.viewport },
    reason: input.reason,
  };
}

/** 普通预览只按工作区设置和当前修订项目解析；baseline由调用者显式传完整tuple。 */
export function resolveOrdinaryPreviewDefaults(
  project: Project,
  settings: NormalizedWorkspaceSettings,
  explicit?: WorkspacePreviewExplicitSelection,
) {
  return resolveWorkspacePreviewDefaults(project, settings, explicit);
}
