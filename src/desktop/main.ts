import { app, BrowserWindow, Menu, View, WebContentsView, ipcMain, shell, dialog, nativeImage, nativeTheme, clipboard, screen } from 'electron';
import { prepareUserDataPath } from './user-data-path.js';
import { attachWindowReadyShow, resolveStartupBackgroundColor, resolveStartupTheme, STARTUP_SHOW_FALLBACK_MS } from './startup-window.js';
import { buildApplicationMenuTemplate, normalizeAppLocale, type AppLocale } from './app-menu.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { readFile, mkdir, writeFile, open as openFile, realpath, lstat, readdir, stat, appendFile, truncate, unlink, rmdir, rename } from 'node:fs/promises';
import { requestWorkspaceContext, requestWorkspaceContract, saveWorkspaceEvidenceObject, getWorkspaceEvidenceObject, listReviewDrafts, getReviewDraft, saveReviewDraft, deleteReviewDrafts, listReviewIssues, getReviewIssue, archivePassedIssues, listFeedbackBatches, getFeedbackBatch, createFeedbackBatch, resumeFeedbackBatch, addFeedbackComment, resolveFeedbackRevision, decideFeedbackIssue, returnUnfinishedFeedbackIssue, finishFeedbackAttempt, listRecordedFlows, getRecordedFlow, saveRecordedFlow, listReplayRuns, getReplayRun, saveReplayRun, listPublishedReviews, getPublishedBatch, getPublishedFlow, getReviewVerification, setRevisionBaseline, inspectProjectDirectory, openProjectDirectory, initializeProjectDirectory, listProjectWorkspaces, listProjectTrash, listArchivedProjectWorkspaces, archiveProjectWorkspace, unarchiveProjectWorkspace, deleteProjectWorkspace, restoreProjectWorkspace, purgeProjectWorkspace, saveProjectTemplate, listProjectTemplates, initializeProjectTemplate, requestProjectIndex, registerProjectPage, relocateProjectWorkspace, requestRevisionHistory, requestRevisionInfo, requestRevisionChanges, requestRevisionRefresh, openRevisionPreview, closeRevisionPreview, materializeRevisionForExport, getMaterializationStatus, ackMaterializationCleanup, exportWorkspacePackage, inspectWorkspacePackage, importWorkspacePackage, requestServiceStatus, getWorkspaceSettings as fetchWorkspaceSettings, saveWorkspaceSettings as persistWorkspaceSettings, getWorkspaceDiagnostics, getGlobalOverview, type WorkspaceContext } from '../workspace-service/client.js';
import { workspaceEndpoint } from '../workspace-service/transport.js';
import { workspaceDataRoot } from '../workspace-service/management-key.js';
import type { ProjectImportInput, ProjectIndex, ProjectRegisterInput, RegisteredWorkspace } from '../contracts/project-index.js';
import { createPreviewSession, isPreviewRequestAllowed, type PreviewRevision } from './preview-server.js';
import { idSchema, pathSchema, projectPagePath, validateProject, type Project, type GlobalOverview } from '../contracts/index.js';
import { compareGlobalOverviewProjects, createEmptyGlobalOverview, isProjectActiveWithin7d, parseGlobalOverviewRangeInput, type GlobalOverviewRangeInput } from '../contracts/global-overview.js';
import { readRecentProject, writeRecentProject } from './recent-projects.js';
import { validateViewport, type ViewportPreference, type ViewportState } from './viewport.js';
import { clampCanvasScale, computeCanvasLayout, computeFitScale, computeWheelZoomScale, computeZoomPanOffset, parseWheelZoomPayload, stepCanvasZoom, type CanvasLayout } from './canvas-zoom.js';
import { computePresentCanvasLayout, computePresentOverlayBounds, resolveDefaultPresentDisplayMode, supportsPresentDeviceToggle, type PresentDisplayMode, type PresentOverlayLayoutRequest, type PresentOverlayMode } from './present-layout.js';
import { ensureWorkspaceService, recoverStaleWorkspaceServiceEndpoint, type StartedServiceHandle } from './service-bootstrap.js';
import { OwnedMaterializationJournal, normalizeLocalPath, resolveSafeLocalDirectory, sameLocalPath } from './owned-materialization.js';
import { encodeCapturePng } from './capture-png.js';
import { capturePreviewRecoveryFromCandidates, describePreviewRendererFailure, makePreviewRecoveryNotice, parsePreviewRecoveryLocation, previewRecoveryBelongsToSession, resolveOrdinaryPreviewDefaults, restorePreviewEntry, restorePreviewLocation, selectPreviewRecoveryForRetry, shouldClearPreviewRecoveryAfterNavigation, type PreviewRecoverySessionIdentity } from './preview-recovery.js';
import { canRollbackViewport, resolveExpectedWorkspaceOwner, WorkspaceSettingsState } from './workspace-settings-state.js';
import { saveWorkspaceSettingsInputSchema, workspaceSettingsPayloadSchema, type WorkspaceSettingsPayload, type WorkspacePreviewExplicitSelection } from '../contracts/workspace-settings.js';
import type { WorkspaceSettings, WorkspaceServiceStatus } from '../contracts/workspace-service.js';
import { limitReviewCandidates, reviewCandidateScript, type ReviewCandidate } from './review-dom.js';
import { deleteReviewDraftsInputSchema, reviewDraftFieldsSchema, type ReviewDraftPayload } from '../contracts/review-drafts.js';
import { advanceReviewCaptureAfterSave, locatorScript, parseReviewSelection, pngDimensions, shouldContinueReviewCapture, targetFromSelection } from './review-runtime.js';
import { archivePassedIssuesInputSchema, createFeedbackBatchInputSchema, feedbackCommentSchema, feedbackDecisionSchema, feedbackReasonSchema, reviewStatusSchema, type ReviewIssue, type ReviewIssuePage, type ReviewStatus } from '../contracts/review-feedback.js';
import { publishedReviewListOptionsSchema } from '../contracts/review-handoff.js';
import { recordedFlowPayloadSchema, type RecordedFlow, type RecordedFlowPage, type RecordedFlowPayload } from '../contracts/recorded-flows.js';
import { RecordingRuntime, createRecordingPayload, makeNavigationStep, makeRecordedStep, recordingEventSchema, safeNavigationValue, type RecordingState } from './recording-runtime.js';
import { replayRunPayloadSchema, type ReplayRun, type ReplayRunPage, type ReplayRunPayload } from '../contracts/replay-runs.js';
import { ReplayRuntime, validateReplayVariables, type ReplayRuntimeState } from './replay-runtime.js';
import { ReplayDesktop } from './replay-desktop.js';
import type { RevisionHistory, RevisionPreview } from '../contracts/revisions.js';
import { feedbackHostSchema, type FeedbackHost } from '../contracts/review-feedback.js';
import { handoffConfiguration, handoffInstructions, handoffServer, handoffSetupInstructions, type HandoffServer } from './handoff-runtime.js';
import { dshPluginBundle } from './handoff-runtime.js';
import { applicationVersion } from '../shared/app-version.js';
import { aiHostConfigurationPayloadSchema, aiHostRunCreateInputSchema, aiHostRunUpdateInputSchema, aiHostRunConfirmExitInputSchema, type AIHostRun, type AIHostConfigurationPayload } from '../contracts/ai-hosts.js';
import { getAIHostConfiguration, saveAIHostConfiguration, listAIHostRuns, getAIHostRun, createAIHostRun, updateAIHostRun, confirmAIHostRunExit } from '../workspace-service/client.js';
import { AIHostRuntime, type AIHostRuntimeState, type HostExit, type HostApproval, createAIHostRunOnce, stableAIHostRunId } from './ai-host-runtime.js';
import { discoverHostCommand, launchAIHost } from './ai-host-adapters.js';
import {
  bindAgent,
  inspectAllAgentBindings,
  syncDetectedAgents,
  unbindAgent,
  type AgentBindingsOverview,
  type AgentBindingStatus,
  type AgentId,
} from './agent-bindings.js';
import { canResumeFrom } from './ai-host-runtime.js';
import { sendPreviewTestInput } from './preview-test-input.js';
import { closeComparisonResources, comparisonAnchor, comparisonScroll, comparisonTarget, comparisonWindowTitle, ComparisonOperationTracker, openCurrentComparisonResource, ReviewComparison } from './review-comparison.js';
import { analyzeDependencies, assertTransferDestinationAllowed, createPrototypeBundle, CompletedTransferCache, D14OperationTracker, runRestoreAfterClose, TransferRequestCache } from './prototype-export.js';
import { prototypeExportInputSchema, type PrototypeDiagnostic, type PrototypeExportInput } from '../contracts/prototype-export.js';
import type { FrozenRevision } from '../contracts/revisions.js';
import { createRequire } from 'node:module';
import {
  appUpdatePreferencesSchema,
  DEFAULT_APP_UPDATE_PREFERENCES,
  type AppUpdatePreferences,
  type UpdateSnapshot,
} from '../contracts/updater.js';
import { checkUpdateInstallReadiness, type UpdateReadinessResult } from './update-guard.js';
import {
  UpdateManager,
  createElectronNetRequestFetch,
  type ElectronNetRequestFactory,
  type UpdaterFetchFn,
} from './updater.js';

type OfflineWorkspaceContext = Omit<WorkspaceContext, 'storage'> & { storage?: WorkspaceContext['storage'] };
type Preview = Awaited<ReturnType<typeof createPreviewSession>>;

if (process.argv.includes('--d01-smoke')) app.disableHardwareAcceleration();

app.setPath('userData', prepareUserDataPath(process.argv, app.getPath('appData')));

const appRoot = app.getAppPath();
const samplesRoot = path.join(appRoot, 'samples');
const assetsRoot = path.join(appRoot, 'assets');
const rootFor = (revision: PreviewRevision) => path.join(samplesRoot, `orders-${revision.toLowerCase()}`);
const serviceLogPath = () => path.join(app.getPath('userData'), 'workspace-service.log');
const themePreferencePath = () => path.join(app.getPath('userData'), 'preferences.json');
const appPreferencesPath = () => path.join(app.getPath('userData'), 'app-preferences.json');
const shareSessionsPath = () => path.join(app.getPath('userData'), 'share-sessions.json');
const recentDeliveriesPath = () => path.join(app.getPath('userData'), 'recent-deliveries.json');
const agentBindingsManifestPath = () => path.join(app.getPath('userData'), 'agent-bindings.json');
const themePreferenceSchema = z.enum(['system', 'light', 'dark']);
const localePreferenceSchema = z.enum(['zh-CN', 'en-US']);
const defaultExportDirSchema = z.union([
  z.null(),
  z.string()
    .refine((value) => !value.includes('\u0000') && value.length <= 4096, { message: '默认导出目录路径无效' })
    .transform((value) => {
      const trimmed = value.trim();
      return trimmed.length === 0 ? null : trimmed;
    }),
]).default(null);
const appOnboardingPreferencesSchema = z.object({
  completed: z.boolean().default(false),
  completedVersion: z.string().nullable().default(null),
  completedAt: z.string().nullable().default(null),
}).default({ completed: false, completedVersion: null, completedAt: null });
export type AppOnboardingPreferences = z.infer<typeof appOnboardingPreferencesSchema>;
export const DEFAULT_APP_ONBOARDING_PREFERENCES: AppOnboardingPreferences = {
  completed: false,
  completedVersion: null,
  completedAt: null,
};
const appPreferencesSchema = z.object({
  defaultViewport: z.object({
    mode: z.enum(['responsive', 'desktop', 'mobile', 'custom']).default('responsive'),
    width: z.number().int().min(240).max(2560).optional(),
    height: z.number().int().min(240).max(2560).optional(),
    zoom: z.union([z.literal('fit'), z.literal(25), z.literal(50), z.literal(75), z.literal(100)]).default('fit'),
  }).default({ mode: 'responsive', zoom: 'fit' }),
  defaultAIHost: feedbackHostSchema.default('codex'),
  startupPage: z.enum(['home', 'projects']).default('home'),
  defaultExportDir: defaultExportDirSchema,
  update: appUpdatePreferencesSchema.default({ ...DEFAULT_APP_UPDATE_PREFERENCES }),
  onboarding: appOnboardingPreferencesSchema,
});
export type AppPreferences = z.infer<typeof appPreferencesSchema>;
export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  defaultViewport: { mode: 'responsive', zoom: 'fit' },
  defaultAIHost: 'codex',
  startupPage: 'home',
  defaultExportDir: null,
  update: { ...DEFAULT_APP_UPDATE_PREFERENCES },
  onboarding: { ...DEFAULT_APP_ONBOARDING_PREFERENCES },
};
export type WorkspaceServiceStatusWithLatency = WorkspaceServiceStatus & { latencyMs: number };
export type OpenDataDirectoryResult = { ok: boolean; path: string; error?: string };
export type OpenServiceLogResult = { ok: boolean; path: string; existed: boolean; error?: string };
export type RestartWorkspaceServiceResult = { ok: boolean; status: WorkspaceServiceStatusWithLatency | null; error?: string };

export function parseAppPreferences(raw: unknown): AppPreferences {
  return appPreferencesSchema.parse(raw ?? {});
}
export function mergeAppPreferences(current: AppPreferences, value: unknown): AppPreferences {
  if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) {
    throw new Error('应用偏好参数无效');
  }
  const input = (value ?? {}) as Record<string, unknown>;
  let nextUpdate: unknown = current.update;
  if (Object.hasOwn(input, 'update') && input.update !== undefined) {
    if (input.update === null || typeof input.update !== 'object' || Array.isArray(input.update)) {
      throw new Error('应用更新偏好参数无效');
    }
    nextUpdate = { ...current.update, ...(input.update as Record<string, unknown>) };
  }
  let nextOnboarding: unknown = current.onboarding;
  if (Object.hasOwn(input, 'onboarding') && input.onboarding !== undefined) {
    if (input.onboarding === null || typeof input.onboarding !== 'object' || Array.isArray(input.onboarding)) {
      throw new Error('首次引导偏好参数无效');
    }
    nextOnboarding = { ...current.onboarding, ...(input.onboarding as Record<string, unknown>) };
  }
  return appPreferencesSchema.parse({
    defaultViewport: input.defaultViewport !== undefined ? input.defaultViewport : current.defaultViewport,
    defaultAIHost: input.defaultAIHost !== undefined ? input.defaultAIHost : current.defaultAIHost,
    startupPage: input.startupPage !== undefined ? input.startupPage : current.startupPage,
    defaultExportDir: Object.hasOwn(input, 'defaultExportDir') && input.defaultExportDir !== undefined
      ? input.defaultExportDir
      : current.defaultExportDir,
    update: nextUpdate,
    onboarding: nextOnboarding,
  });
}
export type SuggestedParentProject = {
  directory: string;
  name: string;
  selectionToken?: string;
  inspection?: Awaited<ReturnType<typeof inspectProjectDirectory>>;
};

export async function findSuggestedParentProject(
  selectedDir: string,
  options: { maxLevels?: number; homeDir?: string } = {},
): Promise<{ directory: string; name: string } | null> {
  if (typeof selectedDir !== 'string' || !selectedDir.trim()) return null;
  const normalizedSelected = path.resolve(selectedDir.trim());
  const resolvedSelected = await realpath(normalizedSelected).catch(() => normalizedSelected);

  // 所选目录自身已包含项目清单时，无需向上提示
  const selfManifestStat = await lstat(path.join(resolvedSelected, 'stonemark.project.json')).catch(() => null);
  if (selfManifestStat) return null;

  const rawHome = options.homeDir !== undefined ? options.homeDir : homedir();
  const normalizedHome = rawHome ? path.resolve(rawHome) : '';
  const resolvedHome = normalizedHome ? await realpath(normalizedHome).catch(() => normalizedHome) : '';
  const maxLevels = Math.max(1, Math.min(10, Math.floor(options.maxLevels ?? 3)));

  let current = resolvedSelected;
  for (let level = 1; level <= maxLevels; level += 1) {
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    if (
      (normalizedHome && sameLocalPath(parent, normalizedHome))
      || (resolvedHome && sameLocalPath(parent, resolvedHome))
    ) {
      break;
    }
    const manifestPath = path.join(parent, 'stonemark.project.json');
    const manifestStat = await lstat(manifestPath).catch(() => null);
    if (manifestStat && manifestStat.isFile() && !manifestStat.isSymbolicLink()) {
      try {
        const raw = await readFile(manifestPath, 'utf8');
        const parsed = JSON.parse(raw) as unknown;
        const project = validateProject(parsed);
        const name = project.name?.trim() || path.basename(parent);
        return { directory: parent, name };
      } catch {
        // 损坏或非法的清单忽略并继续向上检查
      }
    }
    current = parent;
  }
  return null;
}

export async function resolveExportDefaultPath(
  defaultExportDir: string | null | undefined,
  fallbackDir: string,
  suggestedFileName: string,
): Promise<string> {
  if (typeof defaultExportDir === 'string' && defaultExportDir.trim().length > 0) {
    const candidateDir = path.resolve(defaultExportDir.trim());
    try {
      const info = await stat(candidateDir);
      if (info.isDirectory()) return path.join(candidateDir, suggestedFileName);
    } catch {
      // 目录不存在或不可访问时静默回退原有默认目录，不报错
    }
  }
  return path.join(fallbackDir, suggestedFileName);
}
export async function measureServiceStatus(
  fetchStatus: () => Promise<WorkspaceServiceStatus> = requestServiceStatus,
): Promise<WorkspaceServiceStatusWithLatency> {
  const startedAt = performance.now();
  const status = await fetchStatus();
  const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
  return { ...status, latencyMs };
}
export async function openDataDirectoryWithDeps(deps: {
  resolveDataRoot?: () => string;
  ensureDir?: (dir: string) => Promise<void>;
  validateDir?: (dir: string, message?: string) => Promise<string>;
  openPath?: (dir: string) => Promise<string>;
} = {}): Promise<OpenDataDirectoryResult> {
  const resolveRoot = deps.resolveDataRoot ?? workspaceDataRoot;
  const ensureDir = deps.ensureDir ?? (async (dir: string) => {
    const info = await lstat(dir).catch((error) => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(error));
    if (!info) await mkdir(dir, { recursive: true, mode: 0o700 });
  });
  const validateDir = deps.validateDir ?? resolveSafeLocalDirectory;
  const openPath = deps.openPath ?? ((dir: string) => shell.openPath(dir));
  const rawDir = path.resolve(resolveRoot());
  try {
    await ensureDir(rawDir);
    const safeDir = await validateDir(rawDir, '数据目录必须是普通本地目录');
    const openError = await openPath(safeDir);
    if (openError) return { ok: false, path: safeDir, error: openError };
    return { ok: true, path: safeDir };
  } catch (error) {
    return { ok: false, path: rawDir, error: error instanceof Error ? error.message : String(error) };
  }
}
export async function openServiceLogWithDeps(deps: {
  resolveUserDataDir?: () => string;
  resolveLogPath?: () => string;
  validateDir?: (dir: string, message?: string) => Promise<string>;
  showItemInFolder?: (target: string) => void;
  openPath?: (dir: string) => Promise<string>;
} = {}): Promise<OpenServiceLogResult> {
  const userDataDir = path.resolve((deps.resolveUserDataDir ?? (() => app.getPath('userData')))());
  const logPath = path.resolve((deps.resolveLogPath ?? serviceLogPath)());
  const validateDir = deps.validateDir ?? resolveSafeLocalDirectory;
  const showItemInFolder = deps.showItemInFolder ?? ((target: string) => { shell.showItemInFolder(target); });
  const openPath = deps.openPath ?? ((dir: string) => shell.openPath(dir));
  try {
    const info = await lstat(logPath).catch((error) => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(error));
    if (info) {
      if (!info.isFile() || info.isSymbolicLink()) {
        return { ok: false, path: logPath, existed: false, error: '服务日志文件不是普通文件' };
      }
      showItemInFolder(logPath);
      return { ok: true, path: logPath, existed: true };
    }
    const dirInfo = await lstat(userDataDir).catch((error) => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(error));
    if (!dirInfo) await mkdir(userDataDir, { recursive: true, mode: 0o700 });
    const safeDir = await validateDir(userDataDir, '应用数据目录必须是普通本地目录');
    const openError = await openPath(safeDir);
    if (openError) return { ok: false, path: safeDir, existed: false, error: openError };
    return { ok: true, path: safeDir, existed: false };
  } catch (error) {
    return { ok: false, path: logPath, existed: false, error: error instanceof Error ? error.message : String(error) };
  }
}
export async function restartWorkspaceServiceWithDeps(deps: {
  endpoint?: () => string;
  requestStatus?: () => Promise<WorkspaceServiceStatus>;
  recoverStaleEndpoint: (options: { endpoint: string; reason: 'timeout'; status: WorkspaceServiceStatus | null; log: (message: string) => void }) => Promise<boolean>;
  ensureReady: () => Promise<WorkspaceServiceStatus>;
  measureStatus?: () => Promise<WorkspaceServiceStatusWithLatency>;
  refreshWorkspaceContext: () => Promise<{ workspaceId: string }>;
  notifyServiceReady?: (workspaceId: string) => void;
  log?: (message: string) => void;
}): Promise<RestartWorkspaceServiceResult> {
  const log = deps.log ?? logWorkspaceService;
  const endpoint = (deps.endpoint ?? workspaceEndpoint)();
  try {
    log('收到手动重启本地工作区服务请求');
    const priorStatus = await (deps.requestStatus ?? requestServiceStatus)().catch(() => null);
    const cleaned = await deps.recoverStaleEndpoint({
      endpoint,
      reason: 'timeout',
      status: priorStatus,
      log,
    });
    if (!cleaned) {
      const errorMessage = '未能安全停止当前工作区服务实例，请查看服务日志后重试';
      log(errorMessage);
      return { ok: false, status: null, error: errorMessage };
    }
    const readyStatus = await deps.ensureReady();
    const status = deps.measureStatus
      ? await deps.measureStatus()
      : await measureServiceStatus(async () => readyStatus);
    const context = await deps.refreshWorkspaceContext();
    deps.notifyServiceReady?.(context.workspaceId);
    log('本地工作区服务重启完成');
    return { ok: true, status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`重启本地工作区服务失败：${message}`);
    return { ok: false, status: null, error: message };
  }
}
type LocalShareSession = {
  token: string;
  workspaceId: string | null;
  title: string;
  issues: unknown[];
  previewDataUrl: string | null;
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
};
let themePreferenceWrite: Promise<void> = Promise.resolve();
let appPreferencesWrite: Promise<void> = Promise.resolve();
let shareSessionsWrite: Promise<void> = Promise.resolve();
let recentDeliveriesWrite: Promise<void> = Promise.resolve();
const shareWindows = new Set<BrowserWindow>();
async function atomicWriteJson(target: string, payload: unknown): Promise<void> {
  const temporary = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(temporary, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'w' });
  await rename(temporary, target);
}
let currentLocale: AppLocale = 'zh-CN';
async function readUiPreferenceFile(): Promise<{ theme?: unknown; locale?: unknown }> {
  try {
    const raw = JSON.parse(await readFile(themePreferencePath(), 'utf8')) as { theme?: unknown; locale?: unknown };
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
async function readStartupUiPreferences(): Promise<{ theme: 'system' | 'light' | 'dark'; locale: AppLocale }> {
  const raw = await readUiPreferenceFile();
  const parsedTheme = themePreferenceSchema.safeParse(raw.theme);
  const parsedLocale = localePreferenceSchema.safeParse(raw.locale);
  return {
    theme: parsedTheme.success ? parsedTheme.data : 'system',
    locale: parsedLocale.success ? parsedLocale.data : 'zh-CN',
  };
}
async function readThemePreference(): Promise<'system' | 'light' | 'dark'> {
  return (await readStartupUiPreferences()).theme;
}
async function readLocalePreference(): Promise<AppLocale> {
  return (await readStartupUiPreferences()).locale;
}
function broadcastLocaleChanged(locale: AppLocale): void {
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d15:locale-changed', locale);
  for (const viewer of shareWindows) {
    if (!viewer.isDestroyed()) viewer.webContents.send('d15:locale-changed', locale);
  }
  if (productSurface === 'present') {
    if (presentOverlaySyncPayload) presentOverlaySyncPayload = { ...presentOverlaySyncPayload, locale };
    publishPresentOverlayState();
  }
}
let lastOpenProjectShortcutAt = 0;
function dispatchOpenProjectShortcut(): void {
  const now = Date.now();
  if (now - lastOpenProjectShortcutAt < 150) return;
  lastOpenProjectShortcutAt = now;
  if (windowRef && !windowRef.isDestroyed()) {
    if (windowRef.isMinimized()) windowRef.restore();
    if (!windowRef.isVisible()) windowRef.show();
    windowRef.focus();
    windowRef.webContents.send('d05:shortcut', 'open-project');
    return;
  }
  if (process.platform === 'darwin' && !quittingCleanly && initialStartupComplete) {
    void ensureMainWindow().then(() => {
      if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d05:shortcut', 'open-project');
    }).catch(() => undefined);
  }
}
function applyApplicationMenu(locale: AppLocale): void {
  currentLocale = normalizeAppLocale(locale);
  const template = buildApplicationMenuTemplate(currentLocale, {
    onOpenProject: () => {
      dispatchOpenProjectShortcut();
    },
    onToggleLanguage: (nextLocale) => {
      void saveLocalePreference(nextLocale).then((saved) => {
        applyApplicationMenu(saved);
        broadcastLocaleChanged(saved);
      }).catch(() => undefined);
    },
    onCheckForUpdates: () => {
      dispatchCheckForUpdates();
    },
    onZoomStep: (action) => {
      applyCanvasZoomStep(action);
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let updateManagerInstance: UpdateManager | null = null;
let startupUpdateCheckTimer: ReturnType<typeof setTimeout> | null = null;

/** 优先通过 Electron net.request 发请求以继承系统代理并安全支持 manual 重定向，测试 stub 环境下安全回退。 */
function resolveElectronNetFetch(): UpdaterFetchFn {
  try {
    const req = createRequire(import.meta.url);
    const electronMod = req('electron') as {
      net?: {
        request?: ElectronNetRequestFactory;
        fetch?: UpdaterFetchFn;
      };
    };
    if (electronMod?.net && typeof electronMod.net.request === 'function') {
      return createElectronNetRequestFetch((options) => electronMod.net!.request!(options));
    }
    if (electronMod?.net && typeof electronMod.net.fetch === 'function') {
      return (input, init) => electronMod.net!.fetch!(input, init);
    }
  } catch {
    // 非 Electron 测试环境中安全回退
  }
  return (input, init) => globalThis.fetch(input, init) as unknown as ReturnType<UpdaterFetchFn>;
}

function broadcastUpdateState(snapshot: UpdateSnapshot): void {
  if (windowRef && !windowRef.isDestroyed()) {
    windowRef.webContents.send('d17:update-state', snapshot);
  }
}

async function prepareBeforeUpdateInstall(readiness: UpdateReadinessResult): Promise<void> {
  if (startupUpdateCheckTimer) {
    clearTimeout(startupUpdateCheckTimer);
    startupUpdateCheckTimer = null;
  }
  for (const viewer of [...shareWindows]) {
    if (!viewer.isDestroyed()) viewer.close();
  }
  replayStartStopRequested = true;
  await Promise.race([
    Promise.allSettled([
      aiHostRuntime.close(),
      ...ownedSessions.splice(0).map((preview) => preview.close()),
      ...externalRevisionSessions.splice(0).map((close) => close()),
      closeRevisionSession(),
      closeReplaySession(),
      cancelReviewComparisons(),
    ]),
    new Promise((resolve) => setTimeout(resolve, 6000)),
  ]);

  if (readiness.serviceRunning) {
    const stopped = await recoverStaleWorkspaceServiceEndpoint({
      endpoint: workspaceEndpoint(),
      reason: 'incompatible-capabilities',
      status: readiness.serviceStatus,
      log: logWorkspaceService,
    });
    if (!stopped) {
      throw new Error('未能安全停止本地工作区服务，已取消安装以保护数据完整性。请稍后重试。');
    }
  }

  const snapshot = updateManagerInstance?.getSnapshot();
  if (snapshot && (snapshot.installMode === 'windows_nsis' || snapshot.installMode === 'macos_auto')) {
    // 即将由 electron-updater 触发 quitAndInstall，提前置位避免 before-quit 再次拦截。
    quittingCleanly = true;
    closingWindow = true;
  }
}

function ensureUpdateManager(): UpdateManager {
  if (updateManagerInstance) return updateManagerInstance;
  updateManagerInstance = new UpdateManager({
    currentVersion: applicationVersion(),
    platform: process.platform,
    arch: process.arch,
    appRoot,
    userDataDir: app.getPath('userData'),
    isPackaged: Boolean((app as { isPackaged?: boolean }).isPackaged),
    readPreferences: async () => (await readAppPreferences()).update,
    savePreferences: async (patch: Partial<AppUpdatePreferences>) => {
      const saved = await saveAppPreferences({ update: patch });
      return saved.update;
    },
    checkReadiness: async () => await checkUpdateInstallReadiness({
      isRecordingActive: () => recordingIsActive() || recordingStartBusy,
      isReplayActive: () => Boolean(replaySession) || replayStartBusy,
      isDeliveryActive: () => d14AbortControllers.size > 0,
      isComparisonActive: () => Boolean(comparisonSession),
      workspaceClient: {
        requestServiceStatus,
        listProjectWorkspaces,
        requestWorkspaceContext,
        listAIHostRuns: (workspaceId, offset) => listAIHostRuns(workspaceId, offset),
      },
    }),
    prepareBeforeInstall: prepareBeforeUpdateInstall,
    openDownloadedInstaller: async (filePath) => await shell.openPath(filePath),
    openExternalUrl: async (url) => { await shell.openExternal(url); },
    quitApplication: () => { app.quit(); },
    fetchFn: resolveElectronNetFetch(),
    onStateChange: broadcastUpdateState,
    log: logWorkspaceService,
  });
  return updateManagerInstance;
}

function dispatchCheckForUpdates(): void {
  const trigger = () => {
    if (windowRef && !windowRef.isDestroyed()) {
      if (windowRef.isMinimized()) windowRef.restore();
      if (!windowRef.isVisible()) windowRef.show();
      windowRef.focus();
      windowRef.webContents.send('d05:shortcut', 'check-updates');
    }
    void ensureUpdateManager().checkForUpdates({ silent: false }).catch(() => undefined);
  };
  if (windowRef && !windowRef.isDestroyed()) {
    trigger();
    return;
  }
  if (process.platform === 'darwin' && !quittingCleanly && initialStartupComplete) {
    void ensureMainWindow().then(trigger).catch(() => undefined);
  }
}

export type AgentLaunchReadiness = {
  anyInstalled: boolean;
  anyExecutable: boolean;
  anyBound: boolean;
  targetAgent: AgentBindingStatus | null;
  needsReminder: 'none' | 'no_agent_found' | 'target_not_installed' | 'target_not_bound' | 'target_outdated';
  reminderTitle: string;
  reminderMessage: string;
  overview: AgentBindingsOverview;
};

export function evaluateAgentLaunchReadiness(
  overview: AgentBindingsOverview,
  targetAgentId?: AgentId | null,
): AgentLaunchReadiness {
  const targetAgent = targetAgentId
    ? overview.agents.find((item) => item.agent === targetAgentId) ?? null
    : null;
  if (!overview.summary.anyInstalled) {
    return {
      anyInstalled: false,
      anyExecutable: false,
      anyBound: false,
      targetAgent,
      needsReminder: 'no_agent_found',
      reminderTitle: '未检测到本机可用的 Agent',
      reminderMessage: '当前电脑上尚未检测到受支持的 Agent（Codex、Claude Code、Antigravity、DSH）。请先安装任意 Agent，或在「设置 → Agent 接入」中手动配置与同步。',
      overview,
    };
  }
  if (targetAgent && !targetAgent.installed && !targetAgent.executableAvailable) {
    return {
      anyInstalled: overview.summary.anyInstalled,
      anyExecutable: overview.summary.anyExecutable,
      anyBound: overview.summary.anyBound,
      targetAgent,
      needsReminder: 'target_not_installed',
      reminderTitle: `未检测到 ${targetAgent.label}`,
      reminderMessage: `当前批次指定的 Agent（${targetAgent.label}）未在本机检测到。请安装 ${targetAgent.label}，或前往「设置 → Agent 接入」手动指定命令路径并同步绑定。`,
      overview,
    };
  }
  if (targetAgent && targetAgent.status === 'unbound') {
    return {
      anyInstalled: overview.summary.anyInstalled,
      anyExecutable: overview.summary.anyExecutable,
      anyBound: overview.summary.anyBound,
      targetAgent,
      needsReminder: 'target_not_bound',
      reminderTitle: `${targetAgent.label} 尚未绑定 StoneMark`,
      reminderMessage: `已检测到 ${targetAgent.label}，但尚未同步 StoneMark 的 MCP 与全局 Skill 配置。可点击下方「同步并继续」，或前往「设置 → Agent 接入」手动同步。`,
      overview,
    };
  }
  if (targetAgent && (targetAgent.status === 'outdated' || targetAgent.status === 'error')) {
    return {
      anyInstalled: overview.summary.anyInstalled,
      anyExecutable: overview.summary.anyExecutable,
      anyBound: overview.summary.anyBound,
      targetAgent,
      needsReminder: 'target_outdated',
      reminderTitle: `${targetAgent.label} 绑定配置需要更新`,
      reminderMessage: `${targetAgent.label} 的 StoneMark 绑定配置已过期或不完整。建议先同步最新配置再启动执行，或在「设置 → Agent 接入」中手动同步。`,
      overview,
    };
  }
  return {
    anyInstalled: overview.summary.anyInstalled,
    anyExecutable: overview.summary.anyExecutable,
    anyBound: overview.summary.anyBound,
    targetAgent,
    needsReminder: 'none',
    reminderTitle: '',
    reminderMessage: '',
    overview,
  };
}

let startupAgentBindTimer: NodeJS.Timeout | null = null;
let agentBindOperation: Promise<unknown> = Promise.resolve();

function makeGlobalAgentMcpServer(): HandoffServer {
  return handoffServer({
    execPath: process.execPath,
    appRoot,
    pipe: workspaceEndpoint(),
    dataDirectory: process.env.STONEMARK_DATA_DIR,
  });
}

function buildAgentBindingOptions() {
  return {
    mcpServer: makeGlobalAgentMcpServer(),
    manifestPath: agentBindingsManifestPath(),
    appVersion: applicationVersion(),
  };
}

function broadcastAgentBindingsChanged(overview: AgentBindingsOverview): void {
  if (!windowRef || windowRef.isDestroyed()) return;
  try {
    windowRef.webContents.send('d18:agent-bindings-changed', overview);
  } catch { /* 窗口尚未就绪或已销毁时忽略 */ }
}

function runSerializedAgentBinding<T>(operation: () => Promise<T>): Promise<T> {
  const next = agentBindOperation.catch(() => undefined).then(operation);
  agentBindOperation = next.catch(() => undefined);
  return next;
}

function scheduleStartupAgentBindingSync(): void {
  if (process.env.STONEMARK_DISABLE_AUTO_AGENT_BIND === '1') return;
  if (startupAgentBindTimer) clearTimeout(startupAgentBindTimer);
  startupAgentBindTimer = setTimeout(() => {
    startupAgentBindTimer = null;
    if (quittingCleanly) return;
    void runSerializedAgentBinding(async () => {
      const result = await syncDetectedAgents({ ...buildAgentBindingOptions(), autoMode: true });
      broadcastAgentBindingsChanged(result.overview);
    }).catch((error) => {
      logWorkspaceService(`启动自动同步 Agent 绑定失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, 1200);
  startupAgentBindTimer.unref?.();
}

function scheduleStartupUpdateCheck(): void {
  const manager = ensureUpdateManager();
  void manager.initialize().catch(() => undefined);
  if (manager.isAutoCheckDisabledByEnv()) return;
  if (startupUpdateCheckTimer) clearTimeout(startupUpdateCheckTimer);
  startupUpdateCheckTimer = setTimeout(() => {
    startupUpdateCheckTimer = null;
    if (quittingCleanly) return;
    void manager.runStartupSilentCheck().catch(() => undefined);
  }, 10_000);
  startupUpdateCheckTimer.unref?.();
}
async function saveThemePreference(value: unknown): Promise<'system' | 'light' | 'dark'> {
  const theme = themePreferenceSchema.parse(value);
  themePreferenceWrite = themePreferenceWrite.catch(() => undefined).then(async () => {
    const existing = await readUiPreferenceFile();
    const locale = localePreferenceSchema.safeParse(existing.locale).success ? existing.locale : currentLocale;
    await atomicWriteJson(themePreferencePath(), { theme, locale });
  });
  await themePreferenceWrite;
  return theme;
}
async function saveLocalePreference(value: unknown): Promise<AppLocale> {
  const locale = normalizeAppLocale(value);
  themePreferenceWrite = themePreferenceWrite.catch(() => undefined).then(async () => {
    const existing = await readUiPreferenceFile();
    const theme = themePreferenceSchema.safeParse(existing.theme).success ? existing.theme : 'system';
    await atomicWriteJson(themePreferencePath(), { theme, locale });
  });
  await themePreferenceWrite;
  return locale;
}
async function readAppPreferences(): Promise<AppPreferences> {
  try {
    return parseAppPreferences(JSON.parse(await readFile(appPreferencesPath(), 'utf8')));
  } catch {
    return {
      ...DEFAULT_APP_PREFERENCES,
      defaultViewport: { ...DEFAULT_APP_PREFERENCES.defaultViewport },
      update: { ...DEFAULT_APP_PREFERENCES.update },
      onboarding: { ...DEFAULT_APP_ONBOARDING_PREFERENCES },
    };
  }
}
async function saveAppPreferences(value: unknown): Promise<AppPreferences> {
  const current = await readAppPreferences();
  const merged = mergeAppPreferences(current, value);
  appPreferencesWrite = appPreferencesWrite.catch(() => undefined).then(() => atomicWriteJson(appPreferencesPath(), merged));
  await appPreferencesWrite;
  return merged;
}
async function readShareSessions(): Promise<Record<string, LocalShareSession>> {
  try {
    const raw = JSON.parse(await readFile(shareSessionsPath(), 'utf8')) as Record<string, LocalShareSession>;
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
async function writeShareSessions(sessions: Record<string, LocalShareSession>): Promise<void> {
  const entries = Object.entries(sessions).sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0)).slice(0, 40);
  const pruned = Object.fromEntries(entries);
  shareSessionsWrite = shareSessionsWrite.catch(() => undefined).then(() => atomicWriteJson(shareSessionsPath(), pruned));
  await shareSessionsWrite;
}

export type GlobalProjectSummary = {
  workspaceId: string;
  projectId: string;
  projectName: string;
  name: string;
  projectPath: string;
  directory: string;
  state: RegisteredWorkspace['state'];
  lastOpenedAt: string | null;
};

export type GlobalIssueItem = ReviewIssue & {
  workspaceId: string;
  projectName: string;
  projectPath: string;
};

export type GlobalIssuesResult = {
  projects: GlobalProjectSummary[];
  items: GlobalIssueItem[];
  serviceError?: string;
};

export type GlobalFlowItem = RecordedFlow & {
  workspaceId: string;
  projectName: string;
  projectPath: string;
  lastRunStatus: ReplayRun['status'] | null;
  lastRunAt: string | null;
  lastRunId: string | null;
  runCount: number;
};

export type GlobalReplayRunItem = ReplayRun & {
  workspaceId: string;
  projectName: string;
  projectPath: string;
};

export type GlobalFlowsResult = {
  projects: GlobalProjectSummary[];
  flows: GlobalFlowItem[];
  runs: GlobalReplayRunItem[];
  serviceError?: string;
};

export type GlobalDeliveryLastExport = {
  kind: 'prototype' | 'review' | 'backup';
  fileName: string;
  archivePath: string;
  revisionId: string | null;
  platform: string | null;
  exportedAt: string;
};

export type GlobalDeliveryIssueStats = {
  total: number;
  draft: number;
  ai: number;
  readyForReview: number;
  passed: number;
  open: number;
};

export type GlobalDeliveryItem = {
  workspaceId: string;
  projectId: string;
  projectName: string;
  projectPath: string;
  state: RegisteredWorkspace['state'];
  lastOpenedAt: string | null;
  pageCount: number;
  latestRevisionId: string | null;
  latestRevisionCreatedAt: string | null;
  revisionCount: number;
  baselineRevisionId: string | null;
  issues: GlobalDeliveryIssueStats;
  flowsTotal: number;
  lastExport: GlobalDeliveryLastExport | null;
  activeShareCount: number;
  updatedAt: string | null;
  readError?: string;
};

export type GlobalDeliveriesResult = {
  projects: GlobalProjectSummary[];
  items: GlobalDeliveryItem[];
  serviceError?: string;
};

export type GlobalHandoffBatchItem = Awaited<ReturnType<typeof listFeedbackBatches>>['items'][number] & {
  workspaceId: string;
  projectName: string;
  projectPath: string;
};

export type GlobalHandoffsResult = {
  projects: GlobalProjectSummary[];
  items: GlobalHandoffBatchItem[];
  serviceError?: string;
};

export type GlobalViewsAggregationDeps = {
  listWorkspaces: () => Promise<RegisteredWorkspace[]>;
  readRecentProject: (workspaceId: string) => Promise<{ name: string; lastOpenedAt: string } | null>;
  listReviewIssues: (workspaceId: string, status: ReviewStatus | null, offset: number, includeArchived?: boolean) => Promise<ReviewIssuePage>;
  listFeedbackBatches?: (workspaceId: string, offset: number, includeArchived?: boolean) => Promise<Awaited<ReturnType<typeof listFeedbackBatches>>>;
  listRecordedFlows: (workspaceId: string, offset: number) => Promise<RecordedFlowPage>;
  listReplayRuns: (workspaceId: string, flowId: string | null, offset: number) => Promise<ReplayRunPage>;
  requestRevisionHistory: (workspaceId: string, offset: number) => Promise<RevisionHistory>;
  requestProjectIndex: (workspaceId: string) => Promise<ProjectIndex>;
  readRecentDeliveries: () => Promise<Record<string, GlobalDeliveryLastExport>>;
  readShareSessions: () => Promise<Record<string, LocalShareSession>>;
  log?: (message: string) => void;
  now?: () => number;
};

const MAX_GLOBAL_AGGREGATION_PAGES = 100;
const recentDeliverySchema = z.object({
  kind: z.enum(['prototype', 'review', 'backup']),
  fileName: z.string().min(1),
  archivePath: z.string().min(1),
  revisionId: z.string().nullable(),
  platform: z.string().nullable(),
  exportedAt: z.string().min(1),
});

async function readRecentDeliveries(): Promise<Record<string, GlobalDeliveryLastExport>> {
  try {
    const raw = JSON.parse(await readFile(recentDeliveriesPath(), 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return {};
    const valid: Record<string, GlobalDeliveryLastExport> = {};
    for (const [workspaceId, entry] of Object.entries(raw)) {
      const parsed = recentDeliverySchema.safeParse(entry);
      if (parsed.success) valid[workspaceId] = parsed.data;
    }
    return valid;
  } catch {
    return {};
  }
}

async function recordRecentDelivery(workspaceId: string, entry: GlobalDeliveryLastExport): Promise<void> {
  recentDeliveriesWrite = recentDeliveriesWrite.catch(() => undefined).then(async () => {
    const existing = await readRecentDeliveries();
    existing[workspaceId] = entry;
    await atomicWriteJson(recentDeliveriesPath(), existing);
  });
  await recentDeliveriesWrite;
}

function parseOptionalWorkspaceFilter(rawOptions: unknown): string | null {
  if (rawOptions === undefined || rawOptions === null) return null;
  if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) throw new Error('全局查询筛选参数无效');
  const rawWorkspaceId = (rawOptions as Record<string, unknown>).workspaceId;
  if (rawWorkspaceId === undefined || rawWorkspaceId === null || rawWorkspaceId === '') return null;
  if (typeof rawWorkspaceId !== 'string' || !idSchema.safeParse(rawWorkspaceId).success) {
    throw new Error('工作区筛选标识无效');
  }
  return rawWorkspaceId;
}

function parseOptionalIssueStatusFilter(rawOptions: unknown): ReviewStatus | null {
  if (rawOptions === undefined || rawOptions === null) return null;
  if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) throw new Error('全局查询筛选参数无效');
  const rawStatus = (rawOptions as Record<string, unknown>).status;
  if (rawStatus === undefined || rawStatus === null || rawStatus === '') return null;
  const parsed = reviewStatusSchema.safeParse(rawStatus);
  if (!parsed.success) throw new Error('问题状态筛选无效');
  return parsed.data;
}

function parseOptionalIncludeArchived(rawOptions: unknown): boolean {
  if (rawOptions === undefined || rawOptions === null) return false;
  if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) throw new Error('全局查询筛选参数无效');
  const raw = (rawOptions as Record<string, unknown>).includeArchived;
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== 'boolean') throw new Error('归档筛选参数无效');
  return raw;
}

function compareIsoDesc(left: string | null | undefined, right: string | null | undefined): number {
  const leftMs = left ? Date.parse(left) : Number.NEGATIVE_INFINITY;
  const rightMs = right ? Date.parse(right) : Number.NEGATIVE_INFINITY;
  const normLeft = Number.isFinite(leftMs) ? leftMs : Number.NEGATIVE_INFINITY;
  const normRight = Number.isFinite(rightMs) ? rightMs : Number.NEGATIVE_INFINITY;
  if (normRight !== normLeft) return normRight - normLeft;
  return (right ?? '').localeCompare(left ?? '');
}

function latestIsoTimestamp(values: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = value;
    }
  }
  return best;
}

async function collectAllPages<T>(
  fetchPage: (offset: number) => Promise<{ items: T[]; nextOffset: number | null }>,
): Promise<T[]> {
  const collected: T[] = [];
  let offset: number | null = 0;
  for (let pageIndex = 0; pageIndex < MAX_GLOBAL_AGGREGATION_PAGES && offset !== null; pageIndex += 1) {
    const page = await fetchPage(offset);
    collected.push(...(page.items ?? []));
    const next = page.nextOffset;
    if (next === null || next === undefined || next <= offset) break;
    offset = next;
  }
  return collected;
}

async function collectActiveGlobalProjects(
  deps: Pick<GlobalViewsAggregationDeps, 'listWorkspaces' | 'readRecentProject'>,
): Promise<GlobalProjectSummary[]> {
  const entries = await deps.listWorkspaces();
  const activeEntries = entries.filter((entry) => entry.lifecycle === undefined || entry.lifecycle === 'active');
  const summaries = await Promise.all(activeEntries.map(async (entry): Promise<GlobalProjectSummary> => {
    const recent = await deps.readRecentProject(entry.workspaceId).catch(() => null);
    const projectName = entry.name?.trim() || recent?.name?.trim() || entry.projectId;
    return {
      workspaceId: entry.workspaceId,
      projectId: entry.projectId,
      projectName,
      name: projectName,
      projectPath: entry.directory,
      directory: entry.directory,
      state: entry.state,
      lastOpenedAt: recent?.lastOpenedAt ?? null,
    };
  }));
  return summaries.sort((left, right) => {
    const openedCmp = compareIsoDesc(left.lastOpenedAt, right.lastOpenedAt);
    if (openedCmp !== 0) return openedCmp;
    return left.projectName.localeCompare(right.projectName) || left.workspaceId.localeCompare(right.workspaceId);
  });
}

export async function aggregateGlobalIssues(
  deps: Pick<GlobalViewsAggregationDeps, 'listWorkspaces' | 'readRecentProject' | 'listReviewIssues' | 'log'>,
  rawOptions: unknown = {},
): Promise<GlobalIssuesResult> {
  const workspaceFilter = parseOptionalWorkspaceFilter(rawOptions);
  const statusFilter = parseOptionalIssueStatusFilter(rawOptions);
  const includeArchived = parseOptionalIncludeArchived(rawOptions);
  let projects: GlobalProjectSummary[];
  try {
    projects = await collectActiveGlobalProjects(deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log?.(`读取全局问题看板失败：${message}`);
    return { projects: [], items: [], serviceError: message || '工作区服务暂时不可用' };
  }
  const targets = workspaceFilter
    ? projects.filter((project) => project.workspaceId === workspaceFilter)
    : projects;
  const perProject = await Promise.all(targets.map(async (project): Promise<GlobalIssueItem[]> => {
    try {
      const issues = await collectAllPages((offset) => (
        includeArchived
          ? deps.listReviewIssues(project.workspaceId, statusFilter, offset, true)
          : deps.listReviewIssues(project.workspaceId, statusFilter, offset)
      ));
      return issues.map((issue) => ({
        ...issue,
        workspaceId: project.workspaceId,
        projectName: project.projectName,
        projectPath: project.projectPath,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log?.(`读取项目 ${project.workspaceId} 问题列表失败：${message}`);
      return [];
    }
  }));
  const items = perProject
    .flat()
    .sort((left, right) => compareIsoDesc(left.updatedAt, right.updatedAt) || left.reviewId.localeCompare(right.reviewId));
  return { projects, items };
}

export async function aggregateGlobalFlows(
  deps: Pick<GlobalViewsAggregationDeps, 'listWorkspaces' | 'readRecentProject' | 'listRecordedFlows' | 'listReplayRuns' | 'log'>,
  rawOptions: unknown = {},
): Promise<GlobalFlowsResult> {
  const workspaceFilter = parseOptionalWorkspaceFilter(rawOptions);
  let projects: GlobalProjectSummary[];
  try {
    projects = await collectActiveGlobalProjects(deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log?.(`读取全局流程汇总失败：${message}`);
    return { projects: [], flows: [], runs: [], serviceError: message || '工作区服务暂时不可用' };
  }
  const targets = workspaceFilter
    ? projects.filter((project) => project.workspaceId === workspaceFilter)
    : projects;
  const perProject = await Promise.all(targets.map(async (project): Promise<{ flows: GlobalFlowItem[]; runs: GlobalReplayRunItem[] }> => {
    try {
      const [rawFlows, rawRuns] = await Promise.all([
        collectAllPages((offset) => deps.listRecordedFlows(project.workspaceId, offset)),
        collectAllPages((offset) => deps.listReplayRuns(project.workspaceId, null, offset)).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          deps.log?.(`读取项目 ${project.workspaceId} 回放历史失败：${message}`);
          return [] as ReplayRun[];
        }),
      ]);
      const runs: GlobalReplayRunItem[] = rawRuns
        .map((run) => ({
          ...run,
          workspaceId: project.workspaceId,
          projectName: project.projectName,
          projectPath: project.projectPath,
        }))
        .sort((left, right) => compareIsoDesc(left.updatedAt || left.startedAt, right.updatedAt || right.startedAt));
      const runsByFlowId = new Map<string, GlobalReplayRunItem[]>();
      for (const run of runs) {
        const flowId = run.flow?.flowId;
        if (!flowId) continue;
        const bucket = runsByFlowId.get(flowId);
        if (bucket) bucket.push(run);
        else runsByFlowId.set(flowId, [run]);
      }
      const flows: GlobalFlowItem[] = rawFlows.map((flow) => {
        const flowRuns = runsByFlowId.get(flow.flowId) ?? [];
        const latestRun = flowRuns[0] ?? null;
        return {
          ...flow,
          workspaceId: project.workspaceId,
          projectName: project.projectName,
          projectPath: project.projectPath,
          lastRunStatus: latestRun?.status ?? null,
          lastRunAt: latestRun ? (latestRun.updatedAt || latestRun.startedAt) : null,
          lastRunId: latestRun?.runId ?? null,
          runCount: flowRuns.length,
        };
      });
      return { flows, runs };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log?.(`读取项目 ${project.workspaceId} 流程列表失败：${message}`);
      return { flows: [], runs: [] };
    }
  }));
  const flows = perProject
    .flatMap((entry) => entry.flows)
    .sort((left, right) => compareIsoDesc(left.updatedAt, right.updatedAt) || left.flowId.localeCompare(right.flowId));
  const runs = perProject
    .flatMap((entry) => entry.runs)
    .sort((left, right) => compareIsoDesc(left.updatedAt || left.startedAt, right.updatedAt || right.startedAt) || left.runId.localeCompare(right.runId));
  return { projects, flows, runs };
}

export async function aggregateGlobalDeliveries(
  deps: Pick<
    GlobalViewsAggregationDeps,
    'listWorkspaces' | 'readRecentProject' | 'listReviewIssues' | 'listRecordedFlows' | 'requestRevisionHistory' | 'requestProjectIndex' | 'readRecentDeliveries' | 'readShareSessions' | 'log' | 'now'
  >,
  rawOptions: unknown = {},
): Promise<GlobalDeliveriesResult> {
  const workspaceFilter = parseOptionalWorkspaceFilter(rawOptions);
  let projects: GlobalProjectSummary[];
  try {
    projects = await collectActiveGlobalProjects(deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log?.(`读取全局交付总览失败：${message}`);
    return { projects: [], items: [], serviceError: message || '工作区服务暂时不可用' };
  }
  const [recentDeliveries, shareSessions] = await Promise.all([
    deps.readRecentDeliveries().catch(() => ({} as Record<string, GlobalDeliveryLastExport>)),
    deps.readShareSessions().catch(() => ({} as Record<string, LocalShareSession>)),
  ]);
  const nowMs = deps.now ? deps.now() : Date.now();
  const targets = workspaceFilter
    ? projects.filter((project) => project.workspaceId === workspaceFilter)
    : projects;
  const items = await Promise.all(targets.map(async (project): Promise<GlobalDeliveryItem> => {
    const errors: string[] = [];
    const [revisionRes, issuesRes, flowsRes, indexRes] = await Promise.allSettled([
      (async () => {
        let offset: number | null = 0;
        let latestRevisionId: string | null = null;
        let latestRevisionCreatedAt: string | null = null;
        let baselineRevisionId: string | null = null;
        let revisionCount = 0;
        for (let pageIndex = 0; pageIndex < MAX_GLOBAL_AGGREGATION_PAGES && offset !== null; pageIndex += 1) {
          const history = await deps.requestRevisionHistory(project.workspaceId, offset);
          if (pageIndex === 0) {
            latestRevisionId = history.latestRevisionId ?? history.revisions[0]?.revisionId ?? null;
            baselineRevisionId = history.baseline?.revisionId ?? null;
          }
          revisionCount += history.revisions.length;
          if (latestRevisionId && !latestRevisionCreatedAt) {
            const matched = history.revisions.find((rev) => rev.revisionId === latestRevisionId);
            if (matched) latestRevisionCreatedAt = matched.createdAt;
          }
          if (!latestRevisionCreatedAt && pageIndex === 0 && history.revisions[0]) {
            latestRevisionCreatedAt = history.revisions[0].createdAt;
          }
          const next = history.nextOffset;
          if (next === null || next === undefined || next <= offset) break;
          offset = next;
        }
        return { latestRevisionId, latestRevisionCreatedAt, revisionCount, baselineRevisionId };
      })(),
      collectAllPages((offset) => deps.listReviewIssues(project.workspaceId, null, offset, true)),
      collectAllPages((offset) => deps.listRecordedFlows(project.workspaceId, offset)),
      deps.requestProjectIndex(project.workspaceId),
    ]);

    const revisionSummary = revisionRes.status === 'fulfilled'
      ? revisionRes.value
      : (errors.push(`修订历史读取失败：${revisionRes.reason instanceof Error ? revisionRes.reason.message : String(revisionRes.reason)}`),
        { latestRevisionId: null, latestRevisionCreatedAt: null, revisionCount: 0, baselineRevisionId: null });

    const issueList = issuesRes.status === 'fulfilled'
      ? issuesRes.value
      : (errors.push(`问题统计读取失败：${issuesRes.reason instanceof Error ? issuesRes.reason.message : String(issuesRes.reason)}`),
        [] as ReviewIssue[]);

    const flowList = flowsRes.status === 'fulfilled'
      ? flowsRes.value
      : (errors.push(`流程统计读取失败：${flowsRes.reason instanceof Error ? flowsRes.reason.message : String(flowsRes.reason)}`),
        [] as RecordedFlow[]);

    const pageCount = indexRes.status === 'fulfilled'
      ? (indexRes.value.pages?.filter((page) => page.status === 'present').length ?? indexRes.value.pages?.length ?? 0)
      : 0;

    let draft = 0;
    let ai = 0;
    let readyForReview = 0;
    let passed = 0;
    let latestIssueUpdatedAt: string | null = null;
    for (const issue of issueList) {
      if (['draft', 'returned', 'needsRelocation', 'continuable'].includes(issue.status)) draft += 1;
      else if (['unclaimed', 'processing', 'waitingRevision'].includes(issue.status)) ai += 1;
      else if (issue.status === 'readyForReview') readyForReview += 1;
      else if (issue.status === 'passed') passed += 1;
      latestIssueUpdatedAt = latestIsoTimestamp([latestIssueUpdatedAt, issue.updatedAt]);
    }
    const total = issueList.length;
    const open = total - passed;

    const lastExport = recentDeliveries[project.workspaceId] ?? null;
    const activeShareCount = Object.values(shareSessions).filter(
      (session) => session.workspaceId === project.workspaceId && !session.revoked && session.expiresAt > nowMs,
    ).length;
    const updatedAt = latestIsoTimestamp([
      project.lastOpenedAt,
      revisionSummary.latestRevisionCreatedAt,
      latestIssueUpdatedAt,
      lastExport?.exportedAt,
    ]);
    if (errors.length > 0) {
      deps.log?.(`读取项目 ${project.workspaceId} 交付概览部分失败：${errors.join('；')}`);
    }
    return {
      workspaceId: project.workspaceId,
      projectId: project.projectId,
      projectName: project.projectName,
      projectPath: project.projectPath,
      state: project.state,
      lastOpenedAt: project.lastOpenedAt,
      pageCount,
      latestRevisionId: revisionSummary.latestRevisionId,
      latestRevisionCreatedAt: revisionSummary.latestRevisionCreatedAt,
      revisionCount: revisionSummary.revisionCount,
      baselineRevisionId: revisionSummary.baselineRevisionId,
      issues: { total, draft, ai, readyForReview, passed, open },
      flowsTotal: flowList.length,
      lastExport,
      activeShareCount,
      updatedAt,
      ...(errors.length > 0 ? { readError: errors.join('；') } : {}),
    };
  }));
  items.sort((left, right) => {
    const updatedCmp = compareIsoDesc(left.updatedAt, right.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    const openedCmp = compareIsoDesc(left.lastOpenedAt, right.lastOpenedAt);
    if (openedCmp !== 0) return openedCmp;
    return left.projectName.localeCompare(right.projectName) || left.workspaceId.localeCompare(right.workspaceId);
  });
  return { projects, items };
}

export async function aggregateGlobalHandoffs(
  deps: Pick<GlobalViewsAggregationDeps, 'listWorkspaces' | 'readRecentProject' | 'listFeedbackBatches' | 'log'>,
  rawOptions: unknown = {},
): Promise<GlobalHandoffsResult> {
  const workspaceFilter = parseOptionalWorkspaceFilter(rawOptions);
  const includeArchived = parseOptionalIncludeArchived(rawOptions);
  const rawHost = rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
    ? (rawOptions as Record<string, unknown>).host
    : undefined;
  const hostFilter = typeof rawHost === 'string' && rawHost.trim() ? feedbackHostSchema.parse(rawHost.trim()) : null;
  let projects: GlobalProjectSummary[];
  try {
    projects = await collectActiveGlobalProjects(deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log?.(`读取全局 AI 交接列表失败：${message}`);
    return { projects: [], items: [], serviceError: message || '工作区服务暂时不可用' };
  }
  if (!deps.listFeedbackBatches) return { projects, items: [] };
  const listBatches = deps.listFeedbackBatches;
  const targets = workspaceFilter
    ? projects.filter((project) => project.workspaceId === workspaceFilter)
    : projects;
  const perProject = await Promise.all(targets.map(async (project): Promise<GlobalHandoffBatchItem[]> => {
    try {
      const batches = await collectAllPages((offset) => (
        includeArchived
          ? listBatches(project.workspaceId, offset, true)
          : listBatches(project.workspaceId, offset)
      ));
      return batches
        .filter((batch) => !hostFilter || batch.host === hostFilter)
        .map((batch) => ({
          ...batch,
          workspaceId: project.workspaceId,
          projectName: project.projectName,
          projectPath: project.projectPath,
        }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log?.(`读取项目 ${project.workspaceId} 交接批次失败：${message}`);
      return [];
    }
  }));
  const items = perProject
    .flat()
    .sort((left, right) => compareIsoDesc(left.createdAt, right.createdAt) || left.batchId.localeCompare(right.batchId));
  return { projects, items };
}

function buildGlobalViewsDeps(): GlobalViewsAggregationDeps {
  return {
    listWorkspaces: () => listProjectWorkspaces(),
    readRecentProject: (workspaceId) => readRecentProject(recentDirectory(), workspaceId),
    listReviewIssues: (workspaceId, status, offset, includeArchived = false) => listReviewIssues(workspaceId, status, offset, includeArchived),
    listFeedbackBatches: (workspaceId, offset, includeArchived = false) => listFeedbackBatches(workspaceId, offset, includeArchived),
    listRecordedFlows: (workspaceId, offset) => listRecordedFlows(workspaceId, offset),
    listReplayRuns: (workspaceId, flowId, offset) => listReplayRuns(workspaceId, flowId, offset),
    requestRevisionHistory: (workspaceId, offset) => requestRevisionHistory(workspaceId, offset),
    requestProjectIndex: (workspaceId) => requestProjectIndex(workspaceId),
    readRecentDeliveries: () => readRecentDeliveries(),
    readShareSessions: () => readShareSessions(),
    log: logWorkspaceService,
  };
}
let serviceLogQueue: Promise<void> = Promise.resolve();
function logWorkspaceService(message: string): void {
  const line = `${new Date().toISOString()} ${message.replace(/[\r\n\u0000]/g, ' ').slice(0, 700)}\n`;
  serviceLogQueue = serviceLogQueue.catch(() => undefined).then(async () => {
    const target = serviceLogPath();
    await mkdir(path.dirname(target), { recursive: true });
    const info = await stat(target).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(error));
    if (info && info.size + Buffer.byteLength(line) > 1024 * 1024) await truncate(target, 0);
    await appendFile(target, line, { encoding: 'utf8' });
  }).catch(() => undefined);
}
function startWorkspaceServiceProcess(): StartedServiceHandle {
  const entry = path.join(appRoot, 'dist', 'workspace-service', 'main.js');
  if (!existsSync(entry)) throw new Error('随应用提供的工作区服务入口缺失');
  const endpoint = workspaceEndpoint();
  const child = spawn(process.execPath, [entry], {
    cwd: appRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', STONEMARK_PIPE: endpoint },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    let settled = false;
    const finish = (payload: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    child.once('error', error => {
      logWorkspaceService(`工作区服务进程启动失败：${error.message}`);
      finish({ code: null, signal: null, error });
    });
    child.once('exit', (code, signal) => {
      logWorkspaceService(`工作区服务进程已退出 code=${String(code)} signal=${String(signal)}`);
      finish({ code, signal });
    });
  });
  child.once('spawn', () => logWorkspaceService('已启动独立工作区服务进程'));
  child.unref();
  return { exited };
}
async function ensureWorkspaceServiceReady(): Promise<WorkspaceServiceStatus> {
  const endpoint = workspaceEndpoint();
  const result = await ensureWorkspaceService({
    requestStatus: requestServiceStatus,
    startService: startWorkspaceServiceProcess,
    recoverStaleService: async (context) => await recoverStaleWorkspaceServiceEndpoint({
      endpoint,
      reason: context.reason,
      status: context.status,
      log: logWorkspaceService,
    }),
    timeoutMs: 10000,
    retryMs: 100,
  });
  logWorkspaceService(
    result.recoveredStale
      ? '工作区服务握手成功（已接管重启无响应或过旧实例）'
      : result.startedByThisProcess
        ? '工作区服务握手成功（本进程启动）'
        : '工作区服务握手成功（复用已运行实例）',
  );
  return result.status;
}
const ownedSessions: Preview[] = [];
const externalRevisionSessions: (() => Promise<void>)[] = [];
const liveViews = new Set<WebContentsView>();
let windowRef: BrowserWindow;
let canvasClipView: View | null = null;
let mainView: WebContentsView;
let mainPreview: Preview | undefined;
let workspace: OfflineWorkspaceContext;
let startupConnectionError: string | null = null;
const d03Check = process.argv.includes('--d03-check');
const d03Directories = process.argv.filter((argument) => argument.startsWith('--d03-test-directory=')).map((argument) => path.resolve(argument.slice('--d03-test-directory='.length)));
let pendingD03Selection: { token: string; directory: string; suggestedParent?: { token: string; directory: string } | null } | null = null;
let projectPanelVisible = false;
let revisionPreviewSession: { workspaceId: string; sessionId: string } | null = null;
let revisionPreviewGeneration = 0;
let comparisonSession: { workspaceId: string; comparisonId: string; reviewId: string; batchId: string | null; revisionId: string; preview: RevisionPreview; desktop: ReviewComparison | null } | null = null;
let comparisonBusy = false;
let productSurface: 'other' | 'workbench' | 'present' = 'other';
let productEnteredFullscreen = false;
type PresentOverlaySyncPayload = {
  visible?: boolean;
  theme?: 'light' | 'dark';
  locale?: AppLocale;
  pages?: Array<{ pageId: string; name: string; path?: string; moduleName?: string }>;
  currentPageId?: string;
};
let presentOverlayView: WebContentsView | null = null;
let presentDisplayMode: PresentDisplayMode = 'fill';
let presentOverlayLayout: PresentOverlayLayoutRequest = { mode: 'collapsed' };
let presentOverlaySyncPayload: PresentOverlaySyncPayload | null = null;
let presentOverlayLastApplied: { visible: boolean; x: number; y: number; width: number; height: number } | null = null;
let presentOverlayThemePreference: 'system' | 'light' | 'dark' = 'system';
let comparisonGeneration = 0;
const comparisonOperations = new ComparisonOperationTracker();
let workspaceGeneration = 0;
let closingWindow = false;
let ipcRegistered = false;
let initialStartupComplete = false;
let activeStartupBootstrap: Promise<void> | null = null;
let restartServiceInFlight: Promise<RestartWorkspaceServiceResult> | null = null;
let creatingWindow: Promise<void> | null = null;
async function waitForStartupBootstrap(): Promise<void> {
  if (activeStartupBootstrap) await activeStartupBootstrap.catch(() => undefined);
}
const transferExportRequests = new TransferRequestCache();
const exportedArchivePaths = new Set<string>();
const inspectedTransfers = new Map<string, { owner?: string; sourceWorkspaceId: string; generation: number; archivePath: string }>();
const transferImportSelections = new Map<string, { previewToken: string; mode: string; workspaceId?: string; confirmRebind?: boolean; destinationDirectory?: string }>();
const completedTransferImports = new CompletedTransferCache<Awaited<ReturnType<typeof importWorkspacePackage>>>();
const d14Operations = new D14OperationTracker();
const d14AbortControllers = new Set<AbortController>();
let d14MaterializationJournal: OwnedMaterializationJournal | null = null;
type PreviewState = { workspaceId: string; revisionId: string; scenarioId: string | null; pageId: string | null; pageName: string | null; pagePath: string | null; canGoBack: boolean; canGoForward: boolean; entryPageId: string; hasUnsavedInput: boolean };
let requestedCanvasBounds: { x: number; y: number; width: number; height: number } | null = null;
let canvasBoundsReported = false;
let previewState: PreviewState | null = null;
type ActivePreview = { origin: string; workspaceId: string; revisionId: string; scenarioId: string | null; project: Project; entryPageId: string };
let activePreview: ActivePreview | null = null;
const workspaceSettingsState = new WorkspaceSettingsState();
let viewportPreference: ViewportPreference = workspaceSettingsState.viewportPreference;
let viewportState: ViewportState = { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false };
let workbenchZoomScale: number | null = null;
let workbenchPanX = 0;
let workbenchPanY = 0;
let workbenchHandMode = false;
let annotateAdjustActive = false;
let annotateAdjustDragScroll = false;
let panDragAnchor: { cursorX: number; cursorY: number; panX: number; panY: number } | null = null;
let currentEmulationScale = 1;
let currentCropOffsetX = 0;
let currentCropOffsetY = 0;
let lastPublishedViewportKey = '';
function publishViewportState(force = false): void {
  if (!windowRef || windowRef.isDestroyed()) return;
  const key = JSON.stringify(viewportState);
  if (!force && key === lastPublishedViewportKey) return;
  lastPublishedViewportKey = key;
  windowRef.webContents.send('d06:viewport', viewportState);
}
function configureCanvasInputView(): void {
  if (!mainView || mainView.webContents.isDestroyed()) return;
  const activeHandMode = Boolean(workbenchHandMode && !annotateAdjustActive && productSurface !== 'present' && !recordingIsActive() && !recordingStartBusy);
  const activeWorkbenchBrowseMode = Boolean(productSurface === 'workbench' && !annotateAdjustActive && !recordingIsActive() && !recordingStartBusy);
  mainView.webContents.send('d06:configure-canvas', {
    handMode: activeHandMode,
    presentMode: productSurface === 'present',
    workbenchBrowseMode: activeWorkbenchBrowseMode,
    cropOffsetX: currentCropOffsetX,
    cropOffsetY: currentCropOffsetY,
  });
}
function syncAnnotateAdjustModeView(): void {
  if (!mainView || mainView.webContents.isDestroyed()) return;
  mainView.webContents.send('d06:annotate-adjust-mode', {
    active: annotateAdjustActive,
    dragScroll: annotateAdjustActive && annotateAdjustDragScroll,
  });
}
function applyAnnotateAdjustMode(rawInput: unknown): { active: boolean; dragScroll: boolean } {
  const input = rawInput && typeof rawInput === 'object' ? rawInput as Record<string, unknown> : {};
  const nextActive = Boolean(input.active) && productSurface === 'workbench';
  const nextDragScroll = nextActive && Boolean(input.dragScroll);
  const activeChanged = annotateAdjustActive !== nextActive;
  annotateAdjustActive = nextActive;
  annotateAdjustDragScroll = nextDragScroll;
  syncAnnotateAdjustModeView();
  if (activeChanged) configureCanvasInputView();
  return { active: annotateAdjustActive, dragScroll: annotateAdjustDragScroll };
}
function applyClampedMainViewBounds(
  clip: View | null,
  stageBounds: Electron.Rectangle,
  visibleBounds: { x: number; y: number; width: number; height: number },
  cropOffsetX: number,
  cropOffsetY: number,
): boolean {
  currentCropOffsetX = cropOffsetX;
  currentCropOffsetY = cropOffsetY;
  const hasVisibleArea = visibleBounds.width > 0 && visibleBounds.height > 0;
  if (!hasVisibleArea) {
    mainView.setVisible(false);
    configureCanvasInputView();
    return false;
  }
  const physRect = clip
    ? visibleBounds
    : {
      x: stageBounds.x + visibleBounds.x,
      y: stageBounds.y + visibleBounds.y,
      width: visibleBounds.width,
      height: visibleBounds.height,
    };
  mainView.setBounds(physRect);
  configureCanvasInputView();
  return true;
}
function ensureCanvasClipView(): View | null {
  if (!windowRef || windowRef.isDestroyed()) return null;
  if (!canvasClipView) {
    canvasClipView = new View();
    canvasClipView.setBounds({ x: 0, y: 0, width: 1, height: 1 });
    canvasClipView.setVisible(false);
    windowRef.contentView.addChildView(canvasClipView);
  }
  return canvasClipView;
}
function attachMainCanvasView(view: WebContentsView): void {
  const clip = ensureCanvasClipView();
  if (clip) clip.addChildView(view);
  else if (windowRef && !windowRef.isDestroyed()) windowRef.contentView.addChildView(view);
}
function detachMainCanvasView(view: WebContentsView): void {
  if (!windowRef || windowRef.isDestroyed()) return;
  if (canvasClipView) {
    try { canvasClipView.removeChildView(view); return; } catch { /* fall through */ }
  }
  try { windowRef.contentView.removeChildView(view); } catch { /* ignore */ }
}
function resolvedPresentOverlayTheme(): 'light' | 'dark' {
  if (presentOverlaySyncPayload?.theme === 'light' || presentOverlaySyncPayload?.theme === 'dark') {
    return presentOverlaySyncPayload.theme;
  }
  return resolveStartupTheme(presentOverlayThemePreference, nativeTheme.shouldUseDarkColors);
}
function buildPresentOverlayStatePacket() {
  const payload = presentOverlaySyncPayload ?? {};
  return {
    theme: resolvedPresentOverlayTheme(),
    locale: payload.locale ?? currentLocale,
    pages: Array.isArray(payload.pages) ? payload.pages : [],
    currentPageId: typeof payload.currentPageId === 'string' ? payload.currentPageId : (previewState?.pageId ?? ''),
    displayMode: presentDisplayMode,
    canToggleDisplayMode: supportsPresentDeviceToggle(viewportPreference),
  };
}
function publishPresentOverlayState(): void {
  if (!presentOverlayView || presentOverlayView.webContents.isDestroyed()) return;
  presentOverlayView.webContents.send('d05:present-overlay-state', buildPresentOverlayStatePacket());
}
function sendPresentOverlayCommand(command: { type: 'close-popover' | 'reset-mode' }): void {
  if (!presentOverlayView || presentOverlayView.webContents.isDestroyed()) return;
  presentOverlayView.webContents.send('d05:present-overlay-command', command);
}
function updatePresentOverlayBounds(): void {
  if (!presentOverlayView || presentOverlayView.webContents.isDestroyed()) return;
  if (productSurface !== 'present' || !windowRef || windowRef.isDestroyed() || presentOverlaySyncPayload?.visible === false) {
    if (!presentOverlayLastApplied || presentOverlayLastApplied.visible) {
      presentOverlayView.setVisible(false);
      presentOverlayLastApplied = { visible: false, x: 0, y: 0, width: 0, height: 0 };
    }
    return;
  }
  const size = windowRef.getContentBounds();
  if (size.width <= 0 || size.height <= 0) {
    if (!presentOverlayLastApplied || presentOverlayLastApplied.visible) {
      presentOverlayView.setVisible(false);
      presentOverlayLastApplied = { visible: false, x: 0, y: 0, width: 0, height: 0 };
    }
    return;
  }
  const rawStage = requestedCanvasBounds ? clippedCanvasBounds(size, requestedCanvasBounds) : { x: 0, y: 0, width: size.width, height: size.height };
  const stageBounds = rawStage.width > 0 && rawStage.height > 0 ? rawStage : { x: 0, y: 0, width: size.width, height: size.height };
  const overlayBounds = computePresentOverlayBounds(stageBounds, presentOverlayLayout);
  const unchanged = Boolean(
    presentOverlayLastApplied
    && presentOverlayLastApplied.visible
    && presentOverlayLastApplied.x === overlayBounds.x
    && presentOverlayLastApplied.y === overlayBounds.y
    && presentOverlayLastApplied.width === overlayBounds.width
    && presentOverlayLastApplied.height === overlayBounds.height,
  );
  if (unchanged) return;
  presentOverlayView.setBounds(overlayBounds);
  if (!presentOverlayLastApplied || !presentOverlayLastApplied.visible) {
    presentOverlayView.setVisible(true);
  }
  presentOverlayLastApplied = { visible: true, ...overlayBounds };
}
function ensurePresentOverlayView(): WebContentsView | null {
  if (!windowRef || windowRef.isDestroyed()) return null;
  if (presentOverlayView && !presentOverlayView.webContents.isDestroyed()) {
    return presentOverlayView;
  }
  const overlay = new WebContentsView({
    webPreferences: {
      preload: path.join(appRoot, 'src', 'desktop', 'present-overlay-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  overlay.setBackgroundColor('#00000000');
  overlay.setVisible(false);
  const contents = overlay.webContents;
  void contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => { event.preventDefault(); });
  contents.on('did-finish-load', () => {
    if (presentOverlayView !== overlay || contents.isDestroyed()) return;
    publishPresentOverlayState();
    updatePresentOverlayBounds();
  });
  contents.on('render-process-gone', () => {
    if (presentOverlayView === overlay) {
      presentOverlayView = null;
      presentOverlayLastApplied = null;
    }
  });
  ensureCanvasClipView();
  windowRef.contentView.addChildView(overlay);
  presentOverlayView = overlay;
  presentOverlayLastApplied = null;
  void contents.loadFile(path.join(appRoot, 'src', 'desktop', 'present-overlay.html'), {
    query: { theme: resolvedPresentOverlayTheme(), locale: currentLocale },
  }).catch(() => undefined);
  updatePresentOverlayBounds();
  return overlay;
}
function disposePresentOverlayView(): void {
  const overlay = presentOverlayView;
  presentOverlayView = null;
  presentOverlayLayout = { mode: 'collapsed' };
  presentOverlaySyncPayload = null;
  presentOverlayLastApplied = null;
  if (!overlay) return;
  try { overlay.setVisible(false); } catch { /* 忽略销毁态异常 */ }
  if (windowRef && !windowRef.isDestroyed()) {
    try { windowRef.contentView.removeChildView(overlay); } catch { /* 忽略已移除异常 */ }
  }
  if (!overlay.webContents.isDestroyed()) {
    try { overlay.webContents.close(); } catch { /* 忽略已关闭异常 */ }
  }
}
function resetCanvasTransform(clearHandMode = false): void {
  workbenchZoomScale = null;
  workbenchPanX = 0;
  workbenchPanY = 0;
  currentCropOffsetX = 0;
  currentCropOffsetY = 0;
  panDragAnchor = null;
  if (clearHandMode) {
    workbenchHandMode = false;
  }
  configureCanvasInputView();
}
function initializeWorkspaceViewport(settings: WorkspaceSettings, fallbackViewport?: ViewportPreference): void {
  resetCanvasTransform(true);
  viewportPreference = workspaceSettingsState.initializeSession(settings, fallbackViewport);
  viewportState = viewportPreference.mode === 'responsive'
    ? { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false }
    : { mode: viewportPreference.mode, width: viewportPreference.width!, height: viewportPreference.height!, zoom: viewportPreference.zoom, displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false };
  publishViewportState(true);
}
let previewRecovery: { token: string; workspaceId: string; revisionId: string; entryPageId: string; pageId: string | null; pagePath: string; scenarioId: string | null; search: Array<[string, string]>; hash: string; viewport: ViewportPreference; reason: string } | null = null;
let previewRecoveryOwner: PreviewRecoverySessionIdentity | null = null;
let lastKnownPreviewLocation: { workspaceId: string; revisionId: string; origin: string; url: string } | null = null;
let viewportGeneration = 0;
let previewHasUnsavedInput = false;
let viewportQueue: Promise<void> = Promise.resolve();
type RecordingIdentity = { workspaceId: string; revisionId: string; scenarioId: string | null; view: WebContentsView; origin: string; project: Project; flowId: string; lastRecordedAt: Map<string, number> };
let recordingIdentity: RecordingIdentity | null = null;
let recordingStartBusy = false;
type ReplaySession = { workspaceId: string; runId: string; flow: RecordedFlow; project: Project; preview: RevisionPreview | null; desktop: ReplayDesktop | null };
let replaySession: ReplaySession | null = null;
let replayStartBusy = false;
let replayStartStopRequested = false;
const replayRuntime = new ReplayRuntime((state, error) => {
  if (!windowRef || windowRef.isDestroyed()) return;
  windowRef.webContents.send('d10:state', state);
  if (error && state) windowRef.webContents.send('d10:error', { workspaceId: state.workspaceId, runId: state.runId, message: error });
});
const recordingRuntime = new RecordingRuntime((state) => {
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d09:state', state);
  configureRecordingView();
  configureCanvasInputView();
});
const aiHostRuntime = new AIHostRuntime({
  update: async (run, patch) => persistAIHostUpdate(run, patch),
  confirmExit: async (run, exit) => persistAIHostExit(run, exit),
  onState: (state) => {
    if (workspace.kind === 'workspace' && workspace.workspaceId === state.workspaceId && windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d12:state', state);
  },
});
async function persistAIHostUpdate(run: AIHostRun, patch: Partial<Pick<AIHostRun, 'status' | 'sessionId' | 'turnId' | 'pid' | 'message'>>): Promise<AIHostRun> {
  const matches = (current: AIHostRun) => Object.entries(patch).every(([key, value]) => current[key as keyof AIHostRun] === value);
  try {
    return await updateAIHostRun(run.workspaceId, aiHostRunUpdateInputSchema.parse({ runId: run.runId, expectedVersion: run.version, patch }));
  } catch (error) {
    const latest = await getAIHostRun(run.workspaceId, run.runId);
    if (matches(latest)) return latest;
    if (latest.workspaceId !== run.workspaceId || latest.runId !== run.runId || ['succeeded', 'failed', 'stopped'].includes(latest.status)) throw error;
    return await updateAIHostRun(run.workspaceId, aiHostRunUpdateInputSchema.parse({ runId: run.runId, expectedVersion: latest.version, patch }));
  }
}
async function persistAIHostExit(run: AIHostRun, exit: HostExit): Promise<AIHostRun> {
  try {
    return await confirmAIHostRunExit(run.workspaceId, aiHostRunConfirmExitInputSchema.parse({ runId: run.runId, expectedVersion: run.version, ...exit }));
  } catch (error) {
    const latest = await getAIHostRun(run.workspaceId, run.runId);
    if (latest.workspaceId === run.workspaceId && latest.runId === run.runId && latest.status === exit.status && latest.finishedAt) return latest;
    if (latest.workspaceId !== run.workspaceId || latest.runId !== run.runId || ['succeeded', 'failed', 'stopped'].includes(latest.status)) throw error;
    return await confirmAIHostRunExit(run.workspaceId, aiHostRunConfirmExitInputSchema.parse({ runId: run.runId, expectedVersion: latest.version, ...exit }));
  }
}
function recordingIsActive(): boolean { return recordingRuntime.state.status === 'recording' || recordingRuntime.state.status === 'paused'; }
function assertNoActiveRecording(action: string, startingRecording = false): void { if (recordingIsActive() || (recordingStartBusy && !startingRecording)) throw new Error(`请先停止录制，再${action}`); }
function configureRecordingView(): void {
  if (!mainView || mainView.webContents.isDestroyed()) return;
  const status = recordingRuntime.state.status;
  mainView.webContents.send('d09:configure', { enabled: status === 'recording', paused: status !== 'recording' });
}
function publishPreviewState(): void { if (!windowRef || windowRef.isDestroyed() || !mainView || mainView.webContents.isDestroyed()) return; windowRef.webContents.send('d05:preview-state', previewState); }
function stateForCurrentPage(): PreviewState | null {
  if (!mainView || mainView.webContents.isDestroyed() || !activePreview || windowRef?.isDestroyed()) return null;
  const current = mainView.webContents.getURL();
  let pathName: string; let url: URL;
  try { url = new URL(current); if (url.origin !== activePreview.origin) return null; pathName = decodeURIComponent(url.pathname.replace(/^\//, '')); } catch { return null; }
  const pages = activePreview.project.modules.flatMap((module) => module.pages.map((page) => ({ ...page, fullPath: projectPagePath(module.directory, page.path) })));
  if (!pathSchema.safeParse(pathName).success) return null;
  const match = pages.find((page) => page.fullPath === pathName);
  let history: Electron.NavigationHistory;
  try { history = mainView.webContents.navigationHistory; } catch { return null; }
  return { workspaceId: activePreview.workspaceId, revisionId: activePreview.revisionId, scenarioId: activePreview.scenarioId, pageId: match?.id ?? null, pageName: match?.name ?? null, pagePath: pathName, canGoBack: history.canGoBack(), canGoForward: history.canGoForward(), entryPageId: activePreview.entryPageId, hasUnsavedInput: previewHasUnsavedInput };
}
function pageIdForPath(project: Project, pagePath: string): string | null {
  for (const module of project.modules) {
    const page = module.pages.find((candidate) => projectPagePath(module.directory, candidate.path) === pagePath);
    if (page) return page.id;
  }
  return null;
}
function assertRecordingIdentity(identity: RecordingIdentity): void {
  if (recordingIdentity !== identity || workspace.kind !== 'workspace' || workspace.workspaceId !== identity.workspaceId
    || mainView !== identity.view || identity.view.webContents.isDestroyed() || !activePreview
    || activePreview.workspaceId !== identity.workspaceId || activePreview.revisionId !== identity.revisionId
    || activePreview.scenarioId !== identity.scenarioId || activePreview.origin !== identity.origin) {
    throw new Error('录制期间工作区、修订或画布已变化');
  }
}
function queueRecordingEvent(event: Electron.IpcMainEvent, input: unknown): void {
  const identity = recordingIdentity;
  if (!identity || recordingRuntime.state.status !== 'recording' || !mainView || event.sender !== identity.view.webContents
    || event.senderFrame !== identity.view.webContents.mainFrame) return;
  let frameUrl: URL;
  try { frameUrl = new URL(event.senderFrame.url); } catch { return; }
  if (frameUrl.origin !== identity.origin) return;
  const parsed = recordingEventSchema.safeParse(input);
  if (!parsed.success) return;
  try { assertRecordingIdentity(identity); } catch { return; }
  const pageId = pageIdForPath(identity.project, parsed.data.path);
  if (!pageId) return;
  const eventData = parsed.data;
  const key = eventData.type === 'scroll' ? `scroll:${pageId}` : `${eventData.type}:${pageId}:${'locator' in eventData ? eventData.locator?.stonemarkId ?? eventData.locator?.name ?? '' : ''}`;
  const now = Date.now();
  const prior = identity.lastRecordedAt.get(key) ?? 0;
  const minimumInterval = eventData.type === 'scroll' ? 200 : eventData.type === 'fill' || eventData.type === 'select' || eventData.type === 'toggle' ? 300 : 0;
  if (now - prior < minimumInterval) return;
  identity.lastRecordedAt.set(key, now);
  try {
    recordingRuntime.record(makeRecordedStep({ stepId: randomUUID(), offsetMs: recordingRuntime.state.elapsedMs, pageId, event: eventData }));
  } catch (error) {
    if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d09:error', error instanceof Error ? error.message : '记录原型操作失败');
  }
}
function recordMainNavigation(view: WebContentsView): void {
  const identity = recordingIdentity;
  if (!identity || recordingRuntime.state.status !== 'recording' || view !== identity.view || view.webContents.isDestroyed()) return;
  try {
    assertRecordingIdentity(identity);
    const navigation = safeNavigationValue(view.webContents.getURL(), identity.origin);
    if (!navigation) return;
    const pageId = pageIdForPath(identity.project, navigation.pagePath);
    if (!pageId) return;
    recordingRuntime.recordNavigation(makeNavigationStep({ stepId: crypto.randomUUID(), offsetMs: recordingRuntime.state.elapsedMs, pageId, value: navigation.value }));
  } catch { /* 页面在切换期间失效时忽略过期导航通知 */ }
}
async function chooseProjectDirectory(): Promise<string | null> {
  if (d03Check) return d03Directories.shift() ?? null;
  const result = await dialog.showOpenDialog(windowRef, { title: '选择项目目录', message: '选择项目目录', properties: ['openDirectory'] });
  return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
}

function revisionData(revision: PreviewRevision): Project {
  const result = workspace.revisions.find((item) => item.revisionId === revision);
  if (!result) throw new Error(`修订不可用：${revision}`);
  return result.project;
}
function validateScenario(project: Project, scenarioId: string | null): string | null {
  if (!scenarioId) return null;
  if (!project.scenarios?.some((scenario) => scenario.id === scenarioId)) throw new Error(`未声明的演示场景：${scenarioId}`);
  return scenarioId;
}
function entryPageFor(project: Project, scenarioId: string | null): string {
  return scenarioId ? project.scenarios!.find((scenario) => scenario.id === scenarioId)!.entryPageId : project.entryPageId;
}
function requirePreviewLoopbackUrl(value: string, origin: string): string {
  let url: URL; let expected: URL;
  try { url = new URL(value); expected = new URL(origin); } catch { throw new Error('预览地址无效'); }
  const loopback = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (url.protocol !== 'http:' || expected.protocol !== 'http:' || !loopback(url.hostname) || !loopback(expected.hostname) || url.origin !== expected.origin) throw new Error('预览地址不属于已授权的本机演示会话');
  return url.href;
}
function currentCanvasStageBounds(): Electron.Rectangle | null {
  if (!windowRef || windowRef.isDestroyed() || requestedCanvasBounds === null) return null;
  const bounds = clippedCanvasBounds(windowRef.getContentBounds(), requestedCanvasBounds);
  return bounds.width > 0 && bounds.height > 0 ? bounds : null;
}
function currentCanvasCursorAnchor(stage: Electron.Rectangle, explicitX?: number, explicitY?: number): { anchorX: number; anchorY: number } {
  if (explicitX !== undefined && explicitY !== undefined && Number.isFinite(explicitX) && Number.isFinite(explicitY)) {
    return {
      anchorX: Math.max(0, Math.min(stage.width, explicitX)),
      anchorY: Math.max(0, Math.min(stage.height, explicitY)),
    };
  }
  try {
    if (windowRef && !windowRef.isDestroyed()) {
      const pt = screen.getCursorScreenPoint();
      const content = windowRef.getContentBounds();
      const relX = pt.x - content.x - stage.x;
      const relY = pt.y - content.y - stage.y;
      if (relX >= 0 && relX <= stage.width && relY >= 0 && relY <= stage.height) {
        return { anchorX: relX, anchorY: relY };
      }
    }
  } catch { /* fallback to stage center */ }
  return { anchorX: stage.width / 2, anchorY: stage.height / 2 };
}
function workbenchFitScale(boundsWidth: number, boundsHeight: number, targetWidth: number, targetHeight: number): number {
  const padX = boundsWidth > 120 ? 32 : 0;
  const padY = boundsHeight > 120 ? 32 : 0;
  return computeFitScale(boundsWidth - padX, boundsHeight - padY, targetWidth, targetHeight, 1);
}
function currentFitScaleFloor(): number {
  const bounds = currentCanvasStageBounds();
  if (!bounds) return 0.25;
  if (productSurface === 'workbench') {
    const targetW = viewportPreference.mode === 'responsive' ? 1440 : (viewportPreference.width ?? 1440);
    const targetH = viewportPreference.mode === 'responsive' ? 900 : (viewportPreference.height ?? 900);
    return workbenchFitScale(bounds.width, bounds.height, targetW, targetH);
  }
  if (viewportPreference.mode !== 'responsive') {
    const targetW = viewportPreference.width ?? 1440;
    const targetH = viewportPreference.height ?? 900;
    return computeFitScale(bounds.width, bounds.height, targetW, targetH, 1);
  }
  return 0.25;
}
function canAdjustCanvasZoom(): boolean {
  return Boolean(
    windowRef && !windowRef.isDestroyed()
    && mainView && !mainView.webContents.isDestroyed() && mainView.getVisible()
    && requestedCanvasBounds !== null
    && productSurface !== 'present'
    && !recordingIsActive() && !recordingStartBusy,
  );
}
function applyCanvasWheelZoom(rawInput: unknown, fromPreview = false): ViewportState {
  if (!canAdjustCanvasZoom()) return viewportState;
  const payload = parseWheelZoomPayload(rawInput);
  if (!payload) return viewportState;
  const stage = currentCanvasStageBounds();
  if (!stage) return viewportState;
  const minScale = currentFitScaleFloor();
  const baseScale = workbenchZoomScale ?? viewportState.displayScale ?? 1;
  const emulationScale = (fromPreview || payload.fromPreview) ? currentEmulationScale : 1;
  const nextScale = computeWheelZoomScale(baseScale, payload.deltaY, payload.deltaMode, minScale, emulationScale);
  if (workbenchZoomScale !== null && Math.abs(nextScale - workbenchZoomScale) < 1e-6) return viewportState;
  const { anchorX, anchorY } = currentCanvasCursorAnchor(stage, payload.anchorX, payload.anchorY);
  const nextPan = computeZoomPanOffset({
    stageWidth: stage.width,
    stageHeight: stage.height,
    oldScale: baseScale,
    newScale: nextScale,
    oldPanX: workbenchPanX,
    oldPanY: workbenchPanY,
    anchorX,
    anchorY,
  });
  workbenchZoomScale = nextScale;
  workbenchPanX = nextPan.panX;
  workbenchPanY = nextPan.panY;
  setBounds();
  return viewportState;
}
function applyCanvasPan(rawInput: unknown): ViewportState {
  if (!canAdjustCanvasZoom()) return viewportState;
  if (!rawInput || typeof rawInput !== 'object') return viewportState;
  const input = rawInput as Record<string, unknown>;
  const phase = input.phase;
  if (phase === 'start') {
    try {
      const pt = screen.getCursorScreenPoint();
      panDragAnchor = { cursorX: pt.x, cursorY: pt.y, panX: workbenchPanX, panY: workbenchPanY };
    } catch {
      panDragAnchor = null;
    }
    return viewportState;
  }
  if (phase === 'move') {
    if (!panDragAnchor) return viewportState;
    try {
      const pt = screen.getCursorScreenPoint();
      workbenchPanX = panDragAnchor.panX + (pt.x - panDragAnchor.cursorX);
      workbenchPanY = panDragAnchor.panY + (pt.y - panDragAnchor.cursorY);
      setBounds();
    } catch { /* ignore */ }
    return viewportState;
  }
  if (phase === 'end') {
    panDragAnchor = null;
    return viewportState;
  }
  const dx = Number(input.dx);
  const dy = Number(input.dy);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return viewportState;
  if (dx === 0 && dy === 0) return viewportState;
  workbenchPanX += dx;
  workbenchPanY += dy;
  setBounds();
  return viewportState;
}
function applyCanvasHandMode(rawEnabled: unknown): ViewportState {
  const next = Boolean(rawEnabled) && productSurface !== 'present' && !recordingIsActive() && !recordingStartBusy;
  if (workbenchHandMode === next) return viewportState;
  workbenchHandMode = next;
  if (!next) panDragAnchor = null;
  configureCanvasInputView();
  viewportState = { ...viewportState, handMode: workbenchHandMode };
  publishViewportState();
  return viewportState;
}
function applyCanvasRestoreTransform(rawInput: unknown): ViewportState {
  if (!canAdjustCanvasZoom()) return viewportState;
  if (!rawInput || typeof rawInput !== 'object') return viewportState;
  const input = rawInput as Record<string, unknown>;
  const isCustomZoom = Boolean(input.isCustomZoom);
  const rawScale = Number(input.scale);
  const rawPanX = Number(input.panX);
  const rawPanY = Number(input.panY);
  if (isCustomZoom && Number.isFinite(rawScale) && rawScale > 0) {
    workbenchZoomScale = clampCanvasScale(rawScale, currentFitScaleFloor());
  } else if (!isCustomZoom) {
    workbenchZoomScale = null;
  }
  if (Number.isFinite(rawPanX)) workbenchPanX = rawPanX;
  if (Number.isFinite(rawPanY)) workbenchPanY = rawPanY;
  panDragAnchor = null;
  if (typeof input.handMode === 'boolean') {
    workbenchHandMode = input.handMode && productSurface !== 'present' && !recordingIsActive() && !recordingStartBusy;
    configureCanvasInputView();
  }
  setBounds();
  return viewportState;
}
function applyCanvasZoomStep(action: unknown): ViewportState {
  if (!canAdjustCanvasZoom()) return viewportState;
  if (action === 'reset') {
    if (workbenchZoomScale === null && workbenchPanX === 0 && workbenchPanY === 0) return viewportState;
    workbenchZoomScale = null;
    workbenchPanX = 0;
    workbenchPanY = 0;
    panDragAnchor = null;
    setBounds();
    return viewportState;
  }
  if (action !== 'in' && action !== 'out') return viewportState;
  const stage = currentCanvasStageBounds();
  const minScale = currentFitScaleFloor();
  const baseScale = workbenchZoomScale ?? viewportState.displayScale ?? 1;
  const nextScale = stepCanvasZoom(baseScale, action === 'in' ? 1 : -1, minScale);
  if (workbenchZoomScale !== null && Math.abs(nextScale - workbenchZoomScale) < 1e-6) return viewportState;
  if (stage) {
    const nextPan = computeZoomPanOffset({
      stageWidth: stage.width,
      stageHeight: stage.height,
      oldScale: baseScale,
      newScale: nextScale,
      oldPanX: workbenchPanX,
      oldPanY: workbenchPanY,
      anchorX: stage.width / 2,
      anchorY: stage.height / 2,
    });
    workbenchPanX = nextPan.panX;
    workbenchPanY = nextPan.panY;
  }
  workbenchZoomScale = nextScale;
  setBounds();
  return viewportState;
}
function isAppReloadKeyInput(input: Electron.Input): boolean {
  const key = String(input.key || '').toLowerCase();
  if (key === 'f5' && !input.alt) return true;
  if (key === 'r' && (input.meta || input.control) && !input.alt) return true;
  return false;
}

function handleCanvasZoomKeyInput(event: Electron.Event, input: Electron.Input, fromShell = false): boolean {
  if (input.type !== 'keyDown' || (!input.control && !input.meta) || input.alt) return false;
  if (fromShell && productSurface !== 'workbench') return false;
  if (!canAdjustCanvasZoom()) return false;
  if (input.key === '=' || input.key === '+') {
    event.preventDefault();
    applyCanvasZoomStep('in');
    return true;
  }
  if (input.key === '-' || input.key === '_') {
    event.preventDefault();
    applyCanvasZoomStep('out');
    return true;
  }
  if (input.key === '0' && !input.isAutoRepeat) {
    event.preventDefault();
    applyCanvasZoomStep('reset');
    return true;
  }
  return false;
}
function setBounds(): void {
  if (!windowRef || windowRef.isDestroyed() || !mainView || mainView.webContents.isDestroyed()) return;
  const clip = ensureCanvasClipView();
  const size = windowRef.getContentBounds();
  if (process.argv.includes('--d01-smoke')) {
    const smokeRect = { x: 0, y: 120, width: size.width, height: Math.max(0, size.height - 120) };
    clip?.setBounds(smokeRect);
    clip?.setVisible(true);
    mainView.setBounds(clip ? { x: 0, y: 0, width: smokeRect.width, height: smokeRect.height } : smokeRect);
    mainView.setVisible(true);
    return;
  }
  if (requestedCanvasBounds === null) {
    mainView.setVisible(false);
    clip?.setVisible(false);
    updatePresentOverlayBounds();
    return;
  }
  const bounds = clippedCanvasBounds(size, requestedCanvasBounds);
  if (bounds.width <= 0 || bounds.height <= 0) {
    mainView.setVisible(false);
    clip?.setVisible(false);
    updatePresentOverlayBounds();
    return;
  }
  clip?.setBounds(bounds);
  if (productSurface === 'present') {
    const present = computePresentCanvasLayout(bounds, viewportPreference, presentDisplayMode);
    currentEmulationScale = present.layout.emulationScale;
    const visible = applyClampedMainViewBounds(clip, bounds, present.layout.visibleBounds, present.layout.cropOffsetX, present.layout.cropOffsetY);
    viewportState = {
      mode: present.effectiveMode,
      width: present.targetWidth,
      height: present.targetHeight,
      zoom: 'fit',
      displayScale: present.layout.displayScale,
      isCustomZoom: false,
      panX: 0,
      panY: 0,
      isPanned: false,
      handMode: false,
      artboardRect: present.layout.viewBounds,
      stageSize: { width: bounds.width, height: bounds.height },
    };
    void queueViewport(mainView, present.layout, present.responsiveNative, viewportState).catch(reportViewportFailure);
    clip?.setVisible(true);
    mainView.setVisible(visible);
    publishViewportState();
    updatePresentOverlayBounds();
    return;
  }
  if (productSurface === 'workbench') {
    const effectiveMode = viewportPreference.mode === 'responsive' ? 'desktop' : viewportPreference.mode;
    const targetW = viewportPreference.mode === 'responsive' ? 1440 : (viewportPreference.width ?? 1440);
    const targetH = viewportPreference.mode === 'responsive' ? 900 : (viewportPreference.height ?? 900);
    const fitScale = workbenchFitScale(bounds.width, bounds.height, targetW, targetH);
    const requestedDefault = viewportPreference.mode !== 'responsive' && viewportPreference.zoom !== 'fit'
      ? Math.min(Number(viewportPreference.zoom) / 100, fitScale)
      : fitScale;
    const desiredScale = workbenchZoomScale !== null ? clampCanvasScale(workbenchZoomScale, fitScale) : requestedDefault;
    const layout = computeCanvasLayout(bounds, targetW, targetH, desiredScale, workbenchPanX, workbenchPanY);
    workbenchPanX = layout.panX;
    workbenchPanY = layout.panY;
    currentEmulationScale = layout.emulationScale;
    const visible = applyClampedMainViewBounds(clip, bounds, layout.visibleBounds, layout.cropOffsetX, layout.cropOffsetY);
    viewportState = {
      mode: effectiveMode,
      width: targetW,
      height: targetH,
      zoom: viewportPreference.mode === 'responsive' ? 'fit' : viewportPreference.zoom,
      displayScale: layout.displayScale,
      isCustomZoom: workbenchZoomScale !== null,
      panX: layout.panX,
      panY: layout.panY,
      isPanned: layout.panX !== 0 || layout.panY !== 0,
      handMode: workbenchHandMode,
      artboardRect: layout.viewBounds,
      stageSize: { width: bounds.width, height: bounds.height },
    };
    void queueViewport(mainView, layout, false, viewportState).catch(reportViewportFailure);
    clip?.setVisible(true);
    mainView.setVisible(visible);
    if (visible) scheduleProjectCoverCapture(mainView);
    publishViewportState();
    return;
  }
  let viewVisible = true;
  if (viewportPreference.mode === 'responsive') {
    const customZoom = workbenchZoomScale !== null ? clampCanvasScale(workbenchZoomScale) : null;
    if (customZoom === null) {
      workbenchPanX = 0;
      workbenchPanY = 0;
      currentEmulationScale = 1;
      const relRect = { x: 0, y: 0, width: bounds.width, height: bounds.height };
      const layout: CanvasLayout = {
        clipBounds: bounds,
        viewBounds: relRect,
        visibleBounds: relRect,
        cropOffsetX: 0,
        cropOffsetY: 0,
        renderMode: 'emulation',
        viewportWidth: bounds.width,
        viewportHeight: bounds.height,
        displayScale: 1,
        emulationScale: 1,
        zoomFactor: 1,
        panX: 0,
        panY: 0,
      };
      viewVisible = applyClampedMainViewBounds(clip, bounds, relRect, 0, 0);
      viewportState = {
        mode: 'responsive',
        width: bounds.width,
        height: bounds.height,
        zoom: 'fit',
        displayScale: 1,
        isCustomZoom: false,
        panX: 0,
        panY: 0,
        isPanned: false,
        handMode: workbenchHandMode,
        artboardRect: relRect,
        stageSize: { width: bounds.width, height: bounds.height },
      };
      void queueViewport(mainView, layout, true, viewportState).catch((error) => reportViewportFailure(error));
    } else {
      const layout = computeCanvasLayout(bounds, bounds.width, bounds.height, customZoom, workbenchPanX, workbenchPanY);
      workbenchPanX = layout.panX;
      workbenchPanY = layout.panY;
      currentEmulationScale = layout.emulationScale;
      viewVisible = applyClampedMainViewBounds(clip, bounds, layout.visibleBounds, layout.cropOffsetX, layout.cropOffsetY);
      viewportState = {
        mode: 'responsive',
        width: bounds.width,
        height: bounds.height,
        zoom: 'fit',
        displayScale: layout.displayScale,
        isCustomZoom: true,
        panX: layout.panX,
        panY: layout.panY,
        isPanned: layout.panX !== 0 || layout.panY !== 0,
        handMode: workbenchHandMode,
        artboardRect: layout.viewBounds,
        stageSize: { width: bounds.width, height: bounds.height },
      };
      void queueViewport(mainView, layout, false, viewportState).catch((error) => reportViewportFailure(error));
    }
  } else {
    const width = viewportPreference.width!; const height = viewportPreference.height!;
    const fit = computeFitScale(bounds.width, bounds.height, width, height, 1);
    const requested = viewportPreference.zoom === 'fit' ? fit : Number(viewportPreference.zoom) / 100;
    const desiredScale = workbenchZoomScale !== null ? clampCanvasScale(workbenchZoomScale, fit) : Math.min(requested, fit);
    const layout = computeCanvasLayout(bounds, width, height, desiredScale, workbenchPanX, workbenchPanY);
    workbenchPanX = layout.panX;
    workbenchPanY = layout.panY;
    currentEmulationScale = layout.emulationScale;
    viewVisible = applyClampedMainViewBounds(clip, bounds, layout.visibleBounds, layout.cropOffsetX, layout.cropOffsetY);
    viewportState = {
      mode: viewportPreference.mode,
      width,
      height,
      zoom: viewportPreference.zoom,
      displayScale: layout.displayScale,
      isCustomZoom: workbenchZoomScale !== null,
      panX: layout.panX,
      panY: layout.panY,
      isPanned: layout.panX !== 0 || layout.panY !== 0,
      handMode: workbenchHandMode,
      artboardRect: layout.viewBounds,
      stageSize: { width: bounds.width, height: bounds.height },
    };
    void queueViewport(mainView, layout, false, viewportState).catch((error) => reportViewportFailure(error));
  }
  clip?.setVisible(true);
  mainView.setVisible(viewVisible);
  publishViewportState();
}
function reapplyMainCanvasViewport(view: WebContentsView): void {
  if (mainView !== view || view.webContents.isDestroyed()) return;
  (view as WebContentsView & { d06Key?: string }).d06Key = undefined;
  setBounds();
}
function queueViewport(view: WebContentsView, layout: CanvasLayout, responsiveNative: boolean, state: ViewportState): Promise<void> {
  const key = `${layout.renderMode}:${responsiveNative ? 'r' : 'f'}:${layout.viewportWidth}x${layout.viewportHeight}:${layout.emulationScale}:${layout.zoomFactor}:${state.zoom}:${state.isCustomZoom ? 1 : 0}`;
  const keyedView = view as WebContentsView & { d06Key?: string };
  if (keyedView.d06Key === key) return viewportQueue;
  keyedView.d06Key = key;
  const generation = ++viewportGeneration;
  viewportQueue = viewportQueue.catch(() => undefined).then(() => applyViewport(view, layout, responsiveNative, generation));
  return viewportQueue;
}
function reportViewportFailure(error: unknown): void { windowRef?.webContents.send('d06:viewport-error', error instanceof Error ? error.message : `预览尺寸应用失败：${String(error)}`); }
async function applyViewport(view: WebContentsView, layout: CanvasLayout, responsiveNative: boolean, generation: number): Promise<void> {
  if (view.webContents.isDestroyed()) return;
  try {
    if (generation !== viewportGeneration || view !== mainView) return;
    if (layout.renderMode === 'zoom-factor') {
      view.webContents.disableDeviceEmulation();
      view.webContents.setZoomFactor(layout.zoomFactor);
    } else if (responsiveNative) {
      view.webContents.setZoomFactor(1);
      view.webContents.enableDeviceEmulation({
        screenPosition: 'desktop',
        deviceScaleFactor: 0,
        viewSize: { width: layout.viewportWidth, height: layout.viewportHeight },
        scale: 1,
      } as Electron.Parameters);
    } else {
      view.webContents.setZoomFactor(1);
      view.webContents.enableDeviceEmulation({
        screenPosition: 'desktop',
        screenSize: { width: layout.viewportWidth, height: layout.viewportHeight },
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: 0,
        viewSize: { width: layout.viewportWidth, height: layout.viewportHeight },
        scale: layout.emulationScale,
      });
    }
    if (generation === viewportGeneration && view === mainView && view.getVisible()) publishViewportState(true);
  } catch (error) { if (generation === viewportGeneration) throw new Error(`无法应用预览尺寸：${String(error)}`); }
}
function clippedCanvasBounds(size: Electron.Rectangle, requested: { x: number; y: number; width: number; height: number }): Electron.Rectangle {
  const x = Math.max(0, Math.min(size.width, requested.x));
  const y = Math.max(0, Math.min(size.height, requested.y));
  return { x, y, width: Math.max(0, Math.min(size.width - x, requested.width)), height: Math.max(0, Math.min(size.height - y, requested.height)) };
}
function initializeViewBounds(view: WebContentsView): void {
  if (!windowRef || windowRef.isDestroyed()) return;
  const size = windowRef.getContentBounds();
  const safeFullBounds = { x: 0, y: 0, width: Math.max(1, size.width), height: Math.max(1, size.height) };
  const bounds = requestedCanvasBounds ? clippedCanvasBounds(size, requestedCanvasBounds) : safeFullBounds;
  view.setBounds(bounds.width > 0 && bounds.height > 0 ? bounds : safeFullBounds);
  view.setVisible(false);
}
const PROJECT_COVER_MAX_WIDTH = 960;
const PROJECT_COVER_CAPTURE_DEBOUNCE_MS = 450;
const PROJECT_COVER_MIN_INTERVAL_MS = 15_000;
let projectCoverTimer: NodeJS.Timeout | null = null;
const projectCoverLastCapture = new Map<string, { signature: string; at: number }>();

function projectCoversDirectory(): string {
  return path.join(app.getPath('userData'), 'project-covers');
}

function safeCoverFileKey(workspaceId: unknown): string | null {
  if (typeof workspaceId !== 'string') return null;
  const trimmed = workspaceId.trim();
  if (!trimmed || trimmed.length > 160 || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) return null;
  if (!/^[A-Za-z0-9._:-]+$/u.test(trimmed)) return null;
  return trimmed.replace(/:/g, '_');
}

async function readProjectCover(workspaceId: string): Promise<{ dataUrl: string; width: number; height: number; revisionId: string | null; updatedAt: number | null } | null> {
  const key = safeCoverFileKey(workspaceId);
  if (!key) return null;
  const dir = projectCoversDirectory();
  const imgPath = path.join(dir, `${key}.jpg`);
  const metaPath = path.join(dir, `${key}.json`);
  try {
    const [imgBuf, metaRaw] = await Promise.all([
      readFile(imgPath),
      readFile(metaPath, 'utf8').catch(() => ''),
    ]);
    if (!imgBuf.length) return null;
    let meta: { width?: number; height?: number; revisionId?: string | null; updatedAt?: number | null } = {};
    if (metaRaw) {
      try { meta = JSON.parse(metaRaw) as typeof meta; } catch { meta = {}; }
    }
    return {
      dataUrl: `data:image/jpeg;base64,${imgBuf.toString('base64')}`,
      width: Number(meta.width) > 0 ? Number(meta.width) : 0,
      height: Number(meta.height) > 0 ? Number(meta.height) : 0,
      revisionId: typeof meta.revisionId === 'string' && meta.revisionId ? meta.revisionId : null,
      updatedAt: Number.isFinite(meta.updatedAt) ? Number(meta.updatedAt) : null,
    };
  } catch {
    return null;
  }
}

async function deleteProjectCover(workspaceId: unknown): Promise<void> {
  const key = safeCoverFileKey(workspaceId);
  if (!key) return;
  const dir = projectCoversDirectory();
  await Promise.all([
    unlink(path.join(dir, `${key}.jpg`)).catch(() => undefined),
    unlink(path.join(dir, `${key}.json`)).catch(() => undefined),
  ]);
  projectCoverLastCapture.delete(String(workspaceId));
}

function scheduleProjectCoverCapture(view: WebContentsView | null): void {
  if (projectCoverTimer) {
    clearTimeout(projectCoverTimer);
    projectCoverTimer = null;
  }
  if (!view || view !== mainView || view.webContents.isDestroyed()) return;
  const active = activePreview;
  if (!active || active.workspaceId !== workspace.workspaceId || productSurface !== 'workbench') return;
  const key = safeCoverFileKey(active.workspaceId);
  if (!key) return;
  const workspaceId = active.workspaceId;
  const revisionId = active.revisionId || null;
  const pageId = previewState?.pageId || null;
  const entryPageId = workspace.project?.entryPageId || null;
  const signature = `${revisionId ?? ''}:${pageId ?? ''}`;
  const prev = projectCoverLastCapture.get(workspaceId);
  if (prev && prev.signature === signature && Date.now() - prev.at < PROJECT_COVER_MIN_INTERVAL_MS) return;

  projectCoverTimer = setTimeout(() => {
    projectCoverTimer = null;
    void (async () => {
      if (view !== mainView || view.webContents.isDestroyed() || !view.getVisible()) return;
      if (productSurface !== 'workbench' || activePreview?.workspaceId !== workspaceId) return;
      const bounds = view.getBounds();
      if (!(bounds.width >= 120 && bounds.height >= 80)) return;
      const dir = projectCoversDirectory();
      const imgPath = path.join(dir, `${key}.jpg`);
      const metaPath = path.join(dir, `${key}.json`);
      // 若同版本已有封面且当前并非入口页，优先保留入口页封面，避免深层子页覆盖项目首屏代表图
      if (entryPageId && pageId && pageId !== entryPageId) {
        try {
          const existingMeta = JSON.parse(await readFile(metaPath, 'utf8')) as { revisionId?: string | null };
          if (existingMeta?.revisionId && existingMeta.revisionId === revisionId && existsSync(imgPath)) {
            return;
          }
        } catch { /* 尚无封面则允许首次捕获 */ }
      }
      try {
        const rawImage = await view.webContents.capturePage();
        const rawSize = rawImage.getSize();
        if (!(rawSize.width >= 120 && rawSize.height >= 80)) return;
        const resized = rawSize.width > PROJECT_COVER_MAX_WIDTH
          ? rawImage.resize({ width: PROJECT_COVER_MAX_WIDTH, quality: 'good' })
          : rawImage;
        const outSize = resized.getSize();
        const jpeg = resized.toJPEG(86);
        if (!jpeg.length) return;
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const tmpImg = `${imgPath}.${randomUUID()}.tmp`;
        const tmpMeta = `${metaPath}.${randomUUID()}.tmp`;
        await writeFile(tmpImg, jpeg, { mode: 0o600 });
        await rename(tmpImg, imgPath);
        await writeFile(tmpMeta, JSON.stringify({
          width: outSize.width,
          height: outSize.height,
          revisionId,
          updatedAt: Date.now(),
        }), { mode: 0o600 });
        await rename(tmpMeta, metaPath);
        projectCoverLastCapture.set(workspaceId, { signature, at: Date.now() });
      } catch { /* 静默忽略封面缓存失败，不影响主流程 */ }
    })();
  }, PROJECT_COVER_CAPTURE_DEBOUNCE_MS);
}

function syncPreviewState(): void { previewState = stateForCurrentPage(); publishPreviewState(); }
function rememberPreviewLocation(view: WebContentsView, candidateUrl?: string): void {
  const active = activePreview;
  if (!active || view !== mainView || active.workspaceId !== workspace.workspaceId || workspace.kind !== 'workspace'
    || view.webContents.isDestroyed()) return;
  const url = candidateUrl ?? view.webContents.getURL();
  if (!parsePreviewRecoveryLocation(url, active.origin)) return;
  lastKnownPreviewLocation = { workspaceId: active.workspaceId, revisionId: active.revisionId, origin: active.origin, url };
}

function previewRecoveryFromUrl(view: WebContentsView, reason: string, validatedURL?: string): NonNullable<typeof previewRecovery> | null {
  const active = activePreview;
  if (!active || view !== mainView || active.workspaceId !== workspace.workspaceId || workspace.kind !== 'workspace' || view.webContents.isDestroyed()) return null;
  try {
    const remembered = lastKnownPreviewLocation;
    const urlCandidates = [
      validatedURL,
      view.webContents.getURL(),
      remembered?.workspaceId === active.workspaceId && remembered.revisionId === active.revisionId && remembered.origin === active.origin
        ? remembered.url : undefined,
    ].filter((value): value is string => Boolean(value));
    return capturePreviewRecoveryFromCandidates({
      token: randomUUID(),
      workspaceId: active.workspaceId,
      revisionId: active.revisionId,
      entryPageId: active.entryPageId,
      scenarioId: active.scenarioId,
      project: active.project,
      viewport: viewportPreference,
      reason: describePreviewRendererFailure(reason),
      urlCandidates,
      origin: active.origin,
    });
  } catch { return null; }
}
function previewRecoveryIdentity(view: WebContentsView): PreviewRecoverySessionIdentity | null {
  if (view !== mainView || view.webContents.isDestroyed() || !activePreview) return null;
  return {
    viewId: view.webContents.id,
    workspaceId: activePreview.workspaceId,
    revisionId: activePreview.revisionId,
    entryPageId: activePreview.entryPageId,
    scenarioId: activePreview.scenarioId,
  };
}
function previewRecoveryMatchesView(view: WebContentsView): boolean {
  const identity = previewRecoveryIdentity(view);
  return Boolean(identity && previewRecoveryBelongsToSession(previewRecovery, previewRecoveryOwner, identity));
}
function clearPreviewRecoveryForView(view: WebContentsView): void {
  const active = activePreview;
  if (!active || !shouldClearPreviewRecoveryAfterNavigation({
    ownerViewId: previewRecoveryOwner?.viewId ?? null,
    currentViewId: view.webContents.id,
    url: view.webContents.isDestroyed() ? '' : view.webContents.getURL(),
    expectedOrigin: active.origin,
  })) return;
  previewRecovery = null;
  previewRecoveryOwner = null;
  if (windowRef && !windowRef.isDestroyed() && workspace.kind === 'workspace') {
    windowRef.webContents.send('d15:preview-recovery', { available: false, workspaceId: workspace.workspaceId });
  }
}
function publishPreviewRecovery(recovery: NonNullable<typeof previewRecovery>): void {
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== recovery.workspaceId || !windowRef || windowRef.isDestroyed()) return;
  windowRef.webContents.send('d15:preview-recovery', makePreviewRecoveryNotice({
    workspaceId: recovery.workspaceId,
    revisionId: recovery.revisionId,
    entryPageId: recovery.entryPageId,
    pageId: recovery.pageId,
    pagePath: recovery.pagePath,
    scenarioId: recovery.scenarioId,
    viewport: recovery.viewport,
    reason: recovery.reason,
  }));
}
async function handlePreviewRendererGone(view: WebContentsView, reason: string, options: { validatedURL?: string; rendererGone?: boolean } = {}): Promise<void> {
  if (view !== mainView) return;
  const rendererGone = options.rendererGone !== false;
  const recovery = previewRecoveryFromUrl(view, reason, options.validatedURL);
  if (!recovery) return;
  previewRecovery = recovery;
  previewRecoveryOwner = previewRecoveryIdentity(view);
  if (rendererGone) previewHasUnsavedInput = false;
  if (recordingIsActive()) {
    recordingIdentity = null;
    const state = await recordingRuntime.stop();
    if (state.status !== 'stopped') {
      const cause = rendererGone ? '画布已崩溃' : '页面加载失败';
      recovery.reason = state.error
        ? `${cause}，录制步骤仍保留为草稿；请重试停止保存后再恢复画布。`
        : `${cause}，录制步骤已保留为草稿；请停止录制后恢复画布。`;
    }
  }
  publishPreviewRecovery(recovery);
}
function publishPreviewLoading(loading: boolean): void {
  if (!windowRef || windowRef.isDestroyed()) return;
  windowRef.webContents.send('d05:product-preview-signal', { type: 'preview-loading', loading });
}
type CanvasContextActionId = 'annotate-element' | 'annotate-region' | 'reset-view' | 'set-baseline' | 'open-external';
const contextMenuItemSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  label: z.string().trim().min(1).max(200).optional(),
  type: z.enum(['normal', 'separator', 'checkbox', 'radio']).optional(),
  enabled: z.boolean().optional(),
  checked: z.boolean().optional(),
  sublabel: z.string().trim().max(120).optional(),
}).strict().superRefine((item, ctx) => {
  if (item.type !== 'separator') {
    if (!item.id) ctx.addIssue({ code: 'custom', path: ['id'], message: '菜单项缺少 id' });
    if (!item.label) ctx.addIssue({ code: 'custom', path: ['label'], message: '菜单项缺少 label' });
  }
});
const contextMenuAnchorSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
}).strict().nullable().optional();

function buildCanvasContextMenuTemplate(
  locale: AppLocale,
  state: { isWorkspace: boolean; hasRevision: boolean; canResetView: boolean },
  onSelect: (action: CanvasContextActionId) => void,
): Electron.MenuItemConstructorOptions[] {
  const isEn = normalizeAppLocale(locale) === 'en-US';
  return [
    {
      label: isEn ? 'Annotate Element' : '标注此元素',
      enabled: state.isWorkspace,
      click: () => onSelect('annotate-element'),
    },
    {
      label: isEn ? 'Select Region to Annotate' : '框选区域',
      enabled: state.isWorkspace,
      click: () => onSelect('annotate-region'),
    },
    { type: 'separator' },
    {
      label: isEn ? 'Reset View' : '重置视图',
      enabled: state.canResetView,
      click: () => onSelect('reset-view'),
    },
    {
      label: isEn ? 'Set as Presentation Baseline' : '设为演示基线',
      enabled: state.isWorkspace && state.hasRevision,
      click: () => onSelect('set-baseline'),
    },
    { type: 'separator' },
    {
      label: isEn ? 'Open in Browser' : '在浏览器中打开',
      enabled: state.hasRevision,
      click: () => onSelect('open-external'),
    },
  ];
}

function installPreviewStateListeners(view: WebContentsView): void {
  view.webContents.on('context-menu', (event, params) => {
    if (mainView !== view || !windowRef || windowRef.isDestroyed()) return;
    event.preventDefault();
    if (productSurface !== 'workbench') return;
    const state = stateForCurrentPage() ?? previewState;
    const isWorkspace = workspace.kind === 'workspace' && Boolean(workspace.workspaceId);
    const hasRevision = Boolean(state?.revisionId || activePreview?.revisionId);
    const x = Number.isFinite(params?.x) ? Math.round(params.x) : 0;
    const y = Number.isFinite(params?.y) ? Math.round(params.y) : 0;
    const pageId = state?.pageId ?? null;
    const revisionId = state?.revisionId ?? activePreview?.revisionId ?? null;
    const template = buildCanvasContextMenuTemplate(
      currentLocale,
      { isWorkspace, hasRevision, canResetView: canAdjustCanvasZoom() },
      (action) => {
        if (!windowRef || windowRef.isDestroyed()) return;
        windowRef.webContents.send('d05:canvas-context-action', { action, x, y, pageId, revisionId });
      },
    );
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: windowRef });
  });
  view.webContents.on('before-input-event', (event, input) => {
    if (mainView !== view || input.type !== 'keyDown') return;
    if (isAppReloadKeyInput(input)) { event.preventDefault(); return; }
    if (handleCanvasZoomKeyInput(event, input, false)) return;
    if (input.isAutoRepeat) return;
    const isMacNativeOpenShortcut = process.platform === 'darwin' && input.meta && !input.control && !input.shift && !input.alt && input.key.toLowerCase() === 'o';
    if (!isMacNativeOpenShortcut && (input.control || input.meta) && !input.shift && !input.alt && input.key.toLowerCase() === 'o') { event.preventDefault(); dispatchOpenProjectShortcut(); }
    else if ((input.control || input.meta) && input.shift && !input.alt && input.key.toLowerCase() === 'k') { event.preventDefault(); void quickReviewCapture(true); }
    else if (input.key === 'F6') { event.preventDefault(); windowRef.focus(); windowRef.webContents.focus(); windowRef.webContents.send('d05:shortcut', 'focus-workbench'); }
  });
  view.webContents.on('did-start-loading', () => { if (mainView === view) publishPreviewLoading(true); });
  view.webContents.on('did-stop-loading', () => { if (mainView === view) publishPreviewLoading(false); });
  view.webContents.on('did-navigate', (_event, url) => {
    if (mainView === view) {
      clearPreviewRecoveryForView(view);
      rememberPreviewLocation(view, url);
      syncPreviewState();
      recordMainNavigation(view);
      configureCanvasInputView();
      reapplyMainCanvasViewport(view);
    }
  });
  view.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => { if (isMainFrame && mainView === view) { clearPreviewRecoveryForView(view); rememberPreviewLocation(view, url); syncPreviewState(); recordMainNavigation(view); syncAnnotateAdjustModeView(); } });
  view.webContents.on('dom-ready', () => {
    if (mainView === view) {
      configureCanvasInputView();
      syncAnnotateAdjustModeView();
      reapplyMainCanvasViewport(view);
    }
  });
  view.webContents.on('did-finish-load', () => {
    if (mainView === view) {
      publishPreviewLoading(false);
      clearPreviewRecoveryForView(view);
      rememberPreviewLocation(view);
      configureRecordingView();
      configureCanvasInputView();
      syncAnnotateAdjustModeView();
      reapplyMainCanvasViewport(view);
      scheduleProjectCoverCapture(view);
    }
  });
  view.webContents.on('render-process-gone', (_event, details) => { if (mainView === view) publishPreviewLoading(false); void handlePreviewRendererGone(view, details.reason); });
  view.webContents.on('did-fail-load', (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && mainView === view) publishPreviewLoading(false);
    if (isMainFrame && errorCode !== -3 && !previewRecovery && activePreview?.workspaceId === workspace.workspaceId) {
      void handlePreviewRendererGone(view, 'load-failed', { validatedURL, rendererGone: false });
    }
  });
  configureRecordingView();
  configureCanvasInputView();
  syncAnnotateAdjustModeView();
}
type ReviewMode='annotate'|'quick'|'relocate'|'edit';
type ReviewCapture = { editorId:string; mode:ReviewMode; evidence: import('../contracts/index.js').Evidence; captureEvidence:import('../contracts/index.js').Evidence; sourceUrl?:string; image:{dataUrl:string;width:number;height:number}; candidates:ReviewCandidate[]; restoreFocus:boolean; draft?:Awaited<ReturnType<typeof getReviewDraft>> };
let reviewCapture: {editorId:string; mode:ReviewMode; workspaceId:string; reviewId?:string; evidence:import('../contracts/index.js').Evidence; capturedEvidence:import('../contracts/index.js').Evidence; image:Buffer; width:number; height:number; candidates:ReviewCandidate[]; attachments:Map<string,{fileName:string;bytes:Buffer}>; existingAttachments:Map<string,{fileName:string;sizeBytes:number}>; sourceUrl?:string; sourceFrame?:Electron.WebFrameMain; expectedVersion:number|null; draft?:Awaited<ReturnType<typeof getReviewDraft>>; relocation?:ReviewDraftPayload['relocation']; resumeRecordingAfter:boolean } | null = null;
let reviewCaptureBusy=false;
async function beginReviewCapture(mode:'annotate'|'quick'|'relocate', restoreFocus:boolean, reviewId?:string):Promise<ReviewCapture> {
  if(reviewCaptureBusy||reviewCapture)throw new Error('请先结束当前评审编辑');
  reviewCaptureBusy=true;
  let pausedRecording=false;
  let captureCreated=false;
  try {
  if(workspace.kind!=='workspace')throw new Error('请先打开已登记的工作区');
  const workspaceId=workspace.workspaceId,view=mainView,preview=activePreview;
  if (!view || view.webContents.isDestroyed() || !view.getVisible() || !preview) throw new Error('请先打开可见的原型画布');
  if(preview.workspaceId!==workspaceId)throw new Error('预览不属于当前工作区');
  const draft=mode==='relocate'&&reviewId?await getReviewDraft(workspaceId,reviewId):null;
  if(workspace.kind!=='workspace'||workspace.workspaceId!==workspaceId||mainView!==view||activePreview!==preview)throw new Error('打开重新定位草稿期间工作区或画布已变化');
  if(mode==='relocate'&&!draft)throw new Error('待重新定位的草稿不存在');
  const state=stateForCurrentPage(); if (!state) throw new Error('当前页面不属于活动预览');
  const url=view.webContents.getURL(), frame=view.webContents.mainFrame, bounds=view.getBounds();
  if (bounds.width <= 0 || bounds.height <= 0) throw new Error('预览画布尺寸尚未准备好，请稍后重试');
  const [sample,image]=await withUncroppedCanvas(view, () => {
    const samplePromise=(view.webContents.executeJavaScriptInIsolatedWorld(999,[{code:reviewCandidateScript}],true) as Promise<{width:number;height:number;scale:number;scrollX:number;scrollY:number;candidates:ReviewCandidate[]}>).catch(() => ({ width: Math.max(1, viewportState.width || 1440), height: Math.max(1, viewportState.height || 900), scale: viewportState.displayScale || 1, scrollX: 0, scrollY: 0, candidates: [] }));
    const imagePromise=captureVisiblePage(view, true);
    return Promise.all([samplePromise,imagePromise]);
  });
  if (mainView!==view || view.webContents.isDestroyed() || !view.getVisible() || view.webContents.getURL()!==url || activePreview?.workspaceId!==workspaceId || workspace.kind!=='workspace'||workspace.workspaceId!==workspaceId || view.webContents.mainFrame!==frame) throw new Error('取证期间画布或页面发生变化，请重试');
  const encoded=encodeCapturePng(image,{overflowMessage:'截图超过 8 MiB'});
  const png=encoded.png,dimensions=pngDimensions(png),pixelWidth=dimensions.width,pixelHeight=dimensions.height,snapState=stateForCurrentPage(); if (!snapState || snapState.pagePath!==state.pagePath) throw new Error('取证期间页面已变化，请重试');
  pausedRecording=recordingRuntime.pause('annotation');
  const evidence:import('../contracts/index.js').Evidence={evidenceId:`现场-${(await import('node:crypto')).randomUUID()}`,workspaceId,revisionId:snapState.revisionId,...(snapState.pageId?{pageId:snapState.pageId}:{}),path:snapState.pagePath!,scenarioId:snapState.scenarioId??undefined,viewport:{width:sample.width,height:sample.height,scale:viewportState.displayScale},scroll:{x:sample.scrollX,y:sample.scrollY},capturedAt:new Date().toISOString()};
  const candidates=limitReviewCandidates(Array.isArray(sample.candidates)?sample.candidates:[]);
  const editorId=randomUUID(); reviewCapture={editorId,mode,workspaceId,reviewId:draft?.reviewId??reviewId,evidence:draft?.evidence??evidence,capturedEvidence:evidence,image:Buffer.from(png),width:pixelWidth,height:pixelHeight,candidates,attachments:new Map(),existingAttachments:new Map(draft?.attachments.map(a=>[a.evidenceId,{fileName:a.fileName,sizeBytes:a.sizeBytes}])??[]),sourceUrl:url,sourceFrame:frame,expectedVersion:draft?.version??null,draft: draft??undefined,resumeRecordingAfter:pausedRecording};
  captureCreated=true;
  return {editorId,mode,evidence:draft?.evidence??evidence,captureEvidence:evidence,sourceUrl:url,image:{dataUrl:`data:image/png;base64,${png.toString('base64')}`,width:pixelWidth,height:pixelHeight},candidates,restoreFocus,draft: draft??undefined};
  } finally {if(pausedRecording&&!captureCreated)recordingRuntime.resumeAfterAnnotation(true);reviewCaptureBusy=false;}
}
async function quickReviewCapture(restoreFocus:boolean):Promise<void>{
  if(!windowRef||windowRef.isDestroyed()||workspace.kind!=='workspace'||!mainView||mainView.webContents.isDestroyed()||!mainView.getVisible())return;
  try{
    const result=await beginReviewCapture('quick',restoreFocus);
    if(!windowRef||windowRef.isDestroyed()){if(reviewCapture?.editorId===result.editorId)reviewCapture=null;return;}
    try{
      if(restoreFocus){if(mainView&&!mainView.webContents.isDestroyed()&&mainView.getVisible())mainView.webContents.focus();}
      else{windowRef.focus();windowRef.webContents.focus();}
    }catch{/* 焦点切换失败时仍将已捕获结果交给工作台，保留可结束的编辑会话 */}
    if(windowRef.isDestroyed()){if(reviewCapture?.editorId===result.editorId)reviewCapture=null;return;}
    if(reviewCapture?.editorId!==result.editorId)return;
    windowRef.webContents.send('d07:capture-ready',result);
  }catch(error){
    if(windowRef&&!windowRef.isDestroyed())windowRef.webContents.send('d07:capture-error',error instanceof Error?error.message:'快捷取证失败');
  }
}
function disposeView(view: WebContentsView): void {
  if (!liveViews.delete(view)) return;
  if (view.webContents.debugger.isAttached()) { try { view.webContents.debugger.detach(); } catch { /* 视图关闭时忽略已断开的调试会话 */ } }
  if (!view.webContents.isDestroyed()) view.webContents.close();
}
async function withUncroppedCanvas<T>(view: WebContentsView, fn: () => Promise<T>): Promise<T> {
  if (!(currentCropOffsetX > 0 || currentCropOffsetY > 0) || view !== mainView || view.webContents.isDestroyed()) {
    return fn();
  }
  try {
    await view.webContents.executeJavaScript(
      `(() => { document.getElementById('__stonemark_canvas_crop_style')?.remove(); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))); })()`,
      true,
    ).catch(() => undefined);
    return await fn();
  } finally {
    if (view === mainView && !view.webContents.isDestroyed()) {
      configureCanvasInputView();
    }
  }
}
async function captureVisiblePage(view: WebContentsView, alreadyUncropped = false): Promise<Electron.NativeImage> {
  if (!alreadyUncropped) {
    return withUncroppedCanvas(view, () => captureVisiblePage(view, true));
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (view !== mainView || view.webContents.isDestroyed()) throw new Error('预览画布已变化，请重试');
    const bounds = view.getBounds();
    if (!view.getVisible() || bounds.width <= 0 || bounds.height <= 0) {
      lastError = new Error('预览画布尚未准备好');
      continue;
    }
    try { return await view.webContents.capturePage(); }
    catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error('截图连续失败');
}
function createView(partition: string, origin: string, allowedOrigins: string[] = []): WebContentsView {
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, partition, preload: path.join(appRoot, 'src', 'desktop', 'preview-input.cjs') } });
  const contents = view.webContents;
  void contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || view !== mainView || contents !== mainView?.webContents || !windowRef || windowRef.isDestroyed()) return;
    const key = input.key.toLowerCase();
    if (productSurface === 'present' && key === 'escape' && !input.control && !input.meta && !input.alt && !input.shift) {
      event.preventDefault();
      if (presentOverlayLayout.mode === 'directory') {
        sendPresentOverlayCommand({ type: 'close-popover' });
      } else {
        windowRef.webContents.send('d05:shortcut', 'exit-present');
        windowRef.webContents.focus();
      }
    } else if (productSurface !== 'present' && !annotateAdjustActive && workbenchHandMode && key === 'escape' && !input.control && !input.meta && !input.alt && !input.shift) {
      event.preventDefault(); applyCanvasHandMode(false);
    } else if (productSurface !== 'other' && key === 'k' && (input.control || input.meta) && !input.alt && !input.shift) {
      event.preventDefault(); windowRef.webContents.send('d05:shortcut', 'palette'); windowRef.webContents.focus();
    }
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const allowedOrigin = new URL(origin).origin;
  const sameOrigin = (value: string) => { try { return new URL(value).origin === allowedOrigin; } catch { return false; } };
  contents.on('will-navigate', (event, url) => {
    if (!sameOrigin(url)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => { if (!sameOrigin(url)) event.preventDefault(); });
  contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.on('will-download', (event) => event.preventDefault());
  contents.session.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isPreviewRequestAllowed(details.url, origin, allowedOrigins, details.resourceType);
    if (!allowed && view === mainView) {
      try {
        const blocked = new URL(details.url);
        if ((blocked.protocol === 'http:' || blocked.protocol === 'https:') && windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d05:product-preview-signal', { type: 'network-blocked', origin: blocked.origin });
      } catch { /* 无效 URL 不向产品壳发布 */ }
    }
    callback({ cancel: !allowed });
  });
  liveViews.add(view);
  return view;
}
async function openMain(revision: PreviewRevision, scenarioId: string | null, pageId?: string): Promise<void> {
  assertNoActiveRecording('切换演示入口');
  const project = revisionData(revision);
  const scenario = validateScenario(project, scenarioId);
  const page = pageId ? project.modules.flatMap((module) => module.pages.map((item) => ({ ...item, path: projectPagePath(module.directory, item.path) }))).find((item) => item.id === pageId) : undefined;
  if (pageId && !page) throw new Error('演示修订中未登记该页面');
  const nextPreview = await createPreviewSession({ revision, project, root: rootFor(revision) });
  ownedSessions.push(nextPreview);
  const nextView = createView(`stonemark-main-${Date.now()}-${Math.random()}`, nextPreview.origin);
  initializeViewBounds(nextView);
  attachMainCanvasView(nextView);
  publishPreviewLoading(true);
  try { await nextView.webContents.loadURL(nextPreview.urlFor(page?.id ?? entryPageFor(project, scenario), scenario)); }
  catch (error) { detachMainCanvasView(nextView); disposeView(nextView); await nextPreview.close(); throw error; }
  finally { publishPreviewLoading(false); }
  const previousView = mainView;
  const previousPreview = mainPreview;
  const previousRevisionSession = revisionPreviewSession;
  mainView = nextView; mainPreview = nextPreview;
  previewHasUnsavedInput = false;
  activePreview = { origin: nextPreview.origin, workspaceId: workspace.workspaceId, revisionId: revision, scenarioId: scenario, project, entryPageId: pageId ?? entryPageFor(project, scenario) };
  revisionPreviewSession = null;
  installPreviewStateListeners(nextView);
  setBounds(); syncPreviewState();
  if (previousView && !previousView.webContents.isDestroyed()) { detachMainCanvasView(previousView); disposeView(previousView); }
  if (previousPreview) await previousPreview.close();
  if (previousRevisionSession) await closeRevisionPreview(previousRevisionSession.workspaceId, previousRevisionSession.sessionId).catch(() => undefined);
}

function senderIsShell(event: Electron.IpcMainInvokeEvent): void {
  if (!windowRef || event.sender !== windowRef.webContents || event.senderFrame !== windowRef.webContents.mainFrame) throw new Error('拒绝未授权的桌面请求');
}
function senderIsShellOrViewer(event: Electron.IpcMainInvokeEvent): void {
  if (windowRef && event.sender === windowRef.webContents && event.senderFrame === windowRef.webContents.mainFrame) return;
  for (const viewer of shareWindows) {
    if (!viewer.isDestroyed() && event.sender === viewer.webContents && event.senderFrame === viewer.webContents.mainFrame) return;
  }
  throw new Error('拒绝未授权的桌面请求');
}
function requireWorkspaceId(value: unknown): string {
  if (typeof value !== 'string' || value !== workspace.workspaceId || workspace.kind !== 'workspace') throw new Error('工作区请求无效');
  return value;
}
async function loadWorkspaceSettingsForOwner(owner: string, generation = workspaceGeneration): Promise<WorkspaceSettings> {
  const settings = await fetchWorkspaceSettings(owner);
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation) throw new Error('读取工作区设置期间工作区已变化');
  if (settings.workspaceId !== owner) throw new Error('工作区设置归属不匹配');
  workspaceSettingsState.remember(settings);
  return settings;
}
async function saveWorkspaceSettingsForOwner(owner: string, rawInput: unknown, generation = workspaceGeneration): Promise<WorkspaceSettings> {
  const input = saveWorkspaceSettingsInputSchema.parse(rawInput);
  const saved = await persistWorkspaceSettings(owner, input);
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation) throw new Error('保存工作区设置期间工作区已变化');
  if (saved.workspaceId !== owner) throw new Error('保存后的工作区设置归属不匹配');
  workspaceSettingsState.remember(saved);
  return saved;
}
async function saveViewportPreference(owner: string, preference: ViewportPreference, generation = workspaceGeneration): Promise<WorkspaceSettings | null> {
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) return null;
  let current = workspaceSettingsState.cached?.workspaceId === owner ? workspaceSettingsState.cached : await loadWorkspaceSettingsForOwner(owner, generation);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const nextSettings: WorkspaceSettingsPayload = { ...current.settings, viewport: preference };
    try {
      return await saveWorkspaceSettingsForOwner(owner, { settings: nextSettings, expectedVersion: current.version }, generation);
    } catch (error) {
      if (attempt > 0) throw error;
      const latest = await loadWorkspaceSettingsForOwner(owner, generation);
      if (JSON.stringify(latest.settings.viewport) === JSON.stringify(preference)) return latest;
      current = latest;
    }
  }
  return null;
}
async function handoffSourceDirectory(owner: string): Promise<string> {
  const registered = await listProjectWorkspaces();
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('查找源目录期间工作区已变化');
  const source = registered.find((entry) => entry.workspaceId === owner && (entry.state === 'available' || entry.state === 'changed'));
  if (!source) throw new Error('当前工作区没有可用的已登记源目录');
  return source.directory;
}
function makeHandoffConfiguration(owner: string, host: FeedbackHost) {
  const server = handoffServer({ execPath: process.execPath, appRoot, workspaceId: owner, pipe: workspaceEndpoint(), dataDirectory: process.env.STONEMARK_DATA_DIR });
  return { server, ...handoffConfiguration(host, server) };
}
async function makeHandoffInstructions(owner: string, batchId: string, hostOverride?: FeedbackHost, claimRequestId?: string) {
  const batch = await getPublishedBatch(owner, batchId);
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取交接批次期间工作区已变化');
  if (batch.workspaceId !== owner || batch.batchId !== batchId) throw new Error('反馈批次不属于当前工作区');
  const sourceDirectory = await handoffSourceDirectory(owner);
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('查找源目录期间工作区已变化');
  const host = hostOverride ?? batch.host;
  return { sourceDirectory, host, instruction: handoffInstructions({ workspaceId: owner, sourceDirectory, batchId, host, ...(claimRequestId ? { claimRequestId } : {}) }).join('\n\n') };
}
function defaultAIHostConfiguration(host: FeedbackHost): AIHostConfigurationPayload {
  return { host, command: null, args: [], provider: null, model: null };
}
function stateForAIHostRun(run: AIHostRun): AIHostRuntimeState {
  const state = aiHostRuntime.state(run);
  if (!state.owned && !['succeeded', 'failed', 'stopped'].includes(state.run.status)) {
    state.run.status = 'unknown';
    state.run.message = '此运行来自先前应用实例，当前无法控制原进程；确认已结束前请勿启动重复任务';
  }
  return state;
}
function assertAIHostLaunchAllowed(owner: string, runId: string): void {
  if (!aiHostRuntime.canLaunch(runId) || closingWindow || workspace.kind !== 'workspace' || workspace.workspaceId !== owner) {
    throw new Error('应用正在关闭、工作区已切换或宿主运行已取消');
  }
}
async function writeAIHostMcpConfiguration(owner: string, run: AIHostRun, mcpServer?: HandoffServer): Promise<string> {
  const server = mcpServer ?? handoffServer({ execPath: process.execPath, appRoot, workspaceId: owner, pipe: workspaceEndpoint(), dataDirectory: process.env.STONEMARK_DATA_DIR });
  const directory = path.join(app.getPath('userData'), 'ai-host-runs', run.runId);
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, run.host === 'dsh' ? 'stonemark-patch.json' : 'stonemark-mcp.json');
  const content = run.host === 'dsh'
    ? JSON.stringify([{ insert: [{ id: 'mcp-stonemark', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'stonemark', transport: 'stdio', ...server } }] }], null, 2)
    : JSON.stringify({ mcpServers: { stonemark: server } }, null, 2);
  await writeFile(file, content, { encoding: 'utf8', flag: 'w', mode: 0o600 });
  return file;
}
function requireFeedbackId(value:unknown):string {const result=idSchema.safeParse(value); if(!result.success)throw new Error('评审标识无效'); return result.data;}
async function inActiveWorkspace<T>(work:(workspaceId:string)=>Promise<T>):Promise<T>{const id=requireWorkspaceId(workspace.workspaceId),result=await work(id); if(workspace.kind!=='workspace'||workspace.workspaceId!==id)throw new Error('操作期间活动工作区已变化'); return result;}
function assertD14Owner(owner: string, generation: number, phase: string): void {
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || closingWindow) throw new Error(`${phase}期间工作区已变化或应用正在退出`);
}
function ownedMaterializationJournal(): OwnedMaterializationJournal {
  d14MaterializationJournal ??= new OwnedMaterializationJournal(
    path.join(app.getPath('userData'), 'owned-materializations.json'),
    app.getPath('temp'),
  );
  return d14MaterializationJournal;
}
async function reconcileOwnedMaterialization(operationId: string): Promise<void> {
  const result = await ownedMaterializationJournal().finalize(operationId, getMaterializationStatus, ackMaterializationCleanup);
  if (result === 'identity-changed') logWorkspaceService('检测到原型临时目录身份变化，已保留以供安全检查');
}
async function recoverOwnedMaterializations(workspaceId: string): Promise<void> {
  const results = await ownedMaterializationJournal().recover(workspaceId, getMaterializationStatus, ackMaterializationCleanup);
  if (results.some(item => item.result === 'identity-changed')) logWorkspaceService('部分原型临时目录身份已变化，未自动清理');
}
function assertMaterializationReply(result: Awaited<ReturnType<typeof materializeRevisionForExport>>, operationId: string, revisionId: string, root: string, targetDirectory: string): void {
  if (result.operationId !== operationId || result.selection.revisionId !== revisionId || !sameLocalPath(result.directory, targetDirectory)
    || !sameLocalPath(result.parentDirectory, root) || !sameLocalPath(result.completionMarkerPath ?? '', `${targetDirectory}.stonemark-materialization.json`)
    || !/^\d+:\d+$/.test(result.targetIdentity) || !/^\d+:\d+$/.test(result.parentIdentity)) {
    throw new Error('服务完成回执与桌面物化登记不匹配');
  }
}
function assertD14FrozenFiles(revisionFiles: Array<{ path: string; sha256: string; sizeBytes: number }>, materializedFiles: Array<{ path: string; sha256: string; sizeBytes: number }>): void {
  const canonical = (value: string) => value.normalize('NFC').toLocaleLowerCase('en-US');
  const expected = new Map(revisionFiles.map(file => [canonical(file.path), file]));
  const actual = new Map(materializedFiles.map(file => [canonical(file.path), file]));
  if (expected.size !== revisionFiles.length || actual.size !== materializedFiles.length || expected.size !== actual.size) throw new Error('物化冻结文件集合与修订记录不一致');
  for (const [key, item] of expected) {
    const other = actual.get(key);
    if (!other || other.path !== item.path || other.sha256 !== item.sha256 || other.sizeBytes !== item.sizeBytes) throw new Error(`冻结文件记录不匹配：${item.path}`);
  }
}
function trackD14Operation<T>(operation: Promise<T>): Promise<T> {
  return d14Operations.track(operation);
}
async function waitForD14Operations(timeoutMs: number): Promise<boolean> {
  return await d14Operations.waitForIdle(timeoutMs);
}
function registerD14Handler(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>): void {
  ipcMain.handle(channel, (event, ...args) => {
    const controller = new AbortController();
    d14AbortControllers.add(controller);
    const operation = Promise.resolve().then(() => handler(event, ...args, controller.signal));
    return d14Operations.track(operation).finally(() => d14AbortControllers.delete(controller));
  });
}
function requireRevisionId(value: unknown): string {
  if (typeof value !== 'string' || !/^R[1-9][0-9]*$/.test(value)) throw new Error('修订参数无效');
  return value;
}
function diagnosticPreviewUrl(value: string): string | null {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) if (/^(?:ticket|access[_-]?token|refresh[_-]?token|auth(?:orization)?|session(?:id|key|token)?|password|secret|credential)$/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
}
function recentDirectory(): string { return path.join(app.getPath('userData'), 'recent-projects'); }
async function rememberWorkspace(context: OfflineWorkspaceContext): Promise<void> { if (context.kind === 'workspace') await writeRecentProject(recentDirectory(), context.workspaceId, context.project.name); }
async function closeReplaySession(): Promise<void> {
  const session = replaySession;
  if (!session) return;
  const state = replayRuntime.state;
  if (state?.runId === session.runId && (state.status === 'running' || state.status === 'paused')) {
    await replayRuntime.stop().catch(() => undefined);
  }
  if (replaySession === session) replaySession = null;
  session.desktop?.close();
  if (session.preview) await closeRevisionPreview(session.workspaceId, session.preview.sessionId).catch(() => undefined);
}
async function replaceWorkspace(next: OfflineWorkspaceContext, relocated = false): Promise<void> {
  assertNoActiveRecording('切换工作区');
  if (replayStartBusy) throw new Error('回放启动期间不能切换工作区，请稍后重试');
  const same = !relocated && workspace.kind === 'workspace' && next.kind === 'workspace' && workspace.workspaceId === next.workspaceId;
  if (!same) { workspaceGeneration += 1; await cancelReviewComparisons(); await closeReplaySession(); }
  if (!same) await aiHostRuntime.stopAll();
  workspace = next;
  const newWorkspaceGeneration = workspaceGeneration;
  if (same) {
    if (next.kind === 'workspace') void recoverOwnedMaterializations(next.workspaceId).catch(() => undefined);
    return;
  }
  workspaceSettingsState.clearSession();
  resetCanvasTransform(true);
  viewportPreference = workspaceSettingsState.viewportPreference;
  viewportState = { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: false };
  previewRecovery = null;
  previewRecoveryOwner = null;
  recordingIdentity = null;
  recordingRuntime.invalidateWorkspace(next.kind === 'workspace' ? next.workspaceId : '');
  reviewCapture = null;
  revisionPreviewGeneration += 1;
  const oldView = mainView; const oldPreview = mainPreview; const oldRevision = revisionPreviewSession;
  mainView = undefined!; mainPreview = undefined; revisionPreviewSession = null; activePreview = null; previewState = null;
  if (oldView && !oldView.webContents.isDestroyed() && windowRef && !windowRef.isDestroyed()) { detachMainCanvasView(oldView); disposeView(oldView); }
  canvasClipView?.setVisible(false);
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send('d05:preview-state', null);
  if (oldRevision) void closeRevisionPreview(oldRevision.workspaceId, oldRevision.sessionId).catch(() => undefined);
  if (oldPreview) { void oldPreview.close().catch(() => undefined); const index = ownedSessions.indexOf(oldPreview); if (index >= 0) ownedSessions.splice(index, 1); }
  if (next.kind === 'workspace') {
    try {
      const [settings, appPrefs] = await Promise.all([
        loadWorkspaceSettingsForOwner(next.workspaceId, newWorkspaceGeneration),
        readAppPreferences(),
      ]);
      if (workspace.kind === 'workspace' && workspace.workspaceId === next.workspaceId && workspaceGeneration === newWorkspaceGeneration) {
        initializeWorkspaceViewport(settings, validateViewport(appPrefs.defaultViewport));
      }
    }
    catch (error) { startupConnectionError = `工作区设置暂时不可用：${error instanceof Error ? error.message : String(error)}`; }
    void recoverOwnedMaterializations(next.workspaceId).catch(() => undefined);
  }
}
async function closeReviewComparison(): Promise<void> {
  const active = comparisonSession;
  comparisonSession = null;
  if (!active) return;
  await closeComparisonResources(active.desktop, () => closeRevisionPreview(active.workspaceId, active.preview.sessionId));
}
async function cancelReviewComparisons(): Promise<void> {
  comparisonGeneration += 1;
  await closeReviewComparison();
  await comparisonOperations.waitForIdle(4500);
}
async function closeRevisionSession(): Promise<void> {
  revisionPreviewGeneration += 1;
  if (!revisionPreviewSession) return;
  const session = revisionPreviewSession;
  revisionPreviewSession = null;
  await closeRevisionPreview(session.workspaceId, session.sessionId).catch(() => undefined);
}
async function openWorkspaceRevision(revisionId: string, scenarioId: string | null | undefined, external: boolean, pageId?: string, startingRecording = false, pagePath?: string, recoveryToken?: string): Promise<string> {
  if (!external) assertNoActiveRecording('切换修订或场景', startingRecording);
  const generation = external ? revisionPreviewGeneration : ++revisionPreviewGeneration;
  const workspaceId = workspace.workspaceId;
  const info = await requestRevisionInfo(workspaceId, revisionId);
  const scenario = scenarioId === undefined ? undefined : validateScenario(info.project, scenarioId);
  const selectedPage = pageId ? info.project.modules.flatMap((module) => module.pages.map((page) => ({ ...page, fullPath: projectPagePath(module.directory, page.path) }))).find((page) => page.id === pageId) : undefined;
  if (pageId && !selectedPage) throw new Error('修订中未登记该页面');
  const preview = await openRevisionPreview(workspaceId, revisionId, scenario, pageId, pagePath);
  if (external) {
    const previewWorkspaceId = workspaceId;
    try { await shell.openExternal(requirePreviewLoopbackUrl(preview.url, preview.origin)); }
    catch (error) { await closeRevisionPreview(previewWorkspaceId, preview.sessionId).catch(() => undefined); throw error; }
    externalRevisionSessions.push(() => closeRevisionPreview(previewWorkspaceId, preview.sessionId));
    return `已在系统浏览器打开 ${revisionId} 独立演示`;
  }
  if (generation !== revisionPreviewGeneration || closingWindow || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) { await closeRevisionPreview(workspaceId, preview.sessionId).catch(() => undefined); throw new Error('请求已过期，未替换当前画布'); }
  if (!windowRef || windowRef.isDestroyed()) { await closeRevisionPreview(workspaceId, preview.sessionId).catch(() => undefined); throw new Error('窗口已关闭'); }
  const nextView = createView(`stonemark-revision-${Date.now()}-${Math.random()}`, preview.origin, preview.allowedOrigins);
  initializeViewBounds(nextView);
  attachMainCanvasView(nextView);
  publishPreviewLoading(true);
  try { await nextView.webContents.loadURL(preview.url); }
  catch (error) { if (!windowRef.isDestroyed()) detachMainCanvasView(nextView); disposeView(nextView); await closeRevisionPreview(workspaceId, preview.sessionId).catch(() => undefined); throw error; }
  finally { publishPreviewLoading(false); }
  if (generation !== revisionPreviewGeneration || closingWindow || windowRef.isDestroyed() || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) { if (!windowRef.isDestroyed()) detachMainCanvasView(nextView); disposeView(nextView); await closeRevisionPreview(workspaceId, preview.sessionId).catch(() => undefined); throw new Error('请求已过期，未替换当前画布'); }
  const oldView = mainView;
  const oldSession = revisionPreviewSession;
  mainView = nextView;
  if (previewRecovery && previewRecovery.token !== recoveryToken) {
    previewRecovery = null;
    previewRecoveryOwner = null;
    windowRef.webContents.send('d15:preview-recovery', { available: false, workspaceId });
  }
  previewHasUnsavedInput = false;
  const actualScenarioId = preview.scenarioId;
  const actualEntryPageId = preview.entryPageId;
  if (!info.project.modules.some(module => module.pages.some(page => page.id === actualEntryPageId))) {
    detachMainCanvasView(nextView); disposeView(nextView); await closeRevisionPreview(workspaceId, preview.sessionId).catch(() => undefined); throw new Error('服务返回的固定入口页面不属于修订');
  }
  activePreview = { origin: preview.origin, workspaceId, revisionId, scenarioId: actualScenarioId, project: info.project, entryPageId: actualEntryPageId };
  revisionPreviewSession = { workspaceId, sessionId: preview.sessionId };
  previewState = null;
  installPreviewStateListeners(nextView);
  setBounds();
  syncPreviewState();
  if (oldView) { detachMainCanvasView(oldView); disposeView(oldView); }
  if (oldSession) void closeRevisionPreview(oldSession.workspaceId, oldSession.sessionId).catch(() => undefined);
  const oldDemoPreview = mainPreview; mainPreview = undefined;
  if (oldDemoPreview) { void oldDemoPreview.close().catch(() => undefined); const index = ownedSessions.indexOf(oldDemoPreview); if (index >= 0) ownedSessions.splice(index, 1); }
  return `已打开 ${revisionId} 固定修订`;
}
const recordingStartSchema = z.object({ startMode: z.enum(['entry', 'current']) }).strict();
async function startRecording(input: unknown): Promise<RecordingState> {
  const { startMode } = recordingStartSchema.parse(input);
  const workspaceId = requireWorkspaceId(workspace.workspaceId);
  const generation = workspaceGeneration;
  if (reviewCaptureBusy || reviewCapture) throw new Error('请先关闭标注编辑，再开始录制');
  if (recordingIsActive() || recordingStartBusy) throw new Error('请先停止当前录制');
  const originalPreview = activePreview;
  if (!originalPreview || originalPreview.workspaceId !== workspaceId || !mainView || mainView.webContents.isDestroyed() || !mainView.getVisible()) throw new Error('请先打开当前工作区的可见原型画布');
  if (workbenchHandMode) applyCanvasHandMode(false);
  panDragAnchor = null;
  recordingStartBusy = true;
  configureCanvasInputView();
  try {
    if (startMode === 'entry') {
      await openWorkspaceRevision(originalPreview.revisionId, originalPreview.scenarioId, false, originalPreview.entryPageId, true);
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('准备干净录制会话期间工作区已变化');
    }
    const preview = activePreview;
    const view = mainView;
    const page = stateForCurrentPage();
    if (!preview || !view || view.webContents.isDestroyed() || !view.getVisible() || !page || page.workspaceId !== workspaceId || !page.pageId) throw new Error('当前页面未登记，无法创建可定位录制流程');
    const frameUrl = view.webContents.getURL();
    const frame = view.webContents.mainFrame;
    const dimensions = await view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: '({width:Math.round(window.innerWidth),height:Math.round(window.innerHeight)})' }], true) as { width: number; height: number };
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId || activePreview !== preview || mainView !== view || view.webContents.isDestroyed() || !view.getVisible() || view.webContents.getURL() !== frameUrl || view.webContents.mainFrame !== frame) throw new Error('准备录制期间工作区或画布已变化');
    const flowId = `流程-${randomUUID()}`;
    const payload = createRecordingPayload({ flowId, workspaceId, revisionId: preview.revisionId, entryPageId: preview.entryPageId, scenarioId: preview.scenarioId, pageId: page.pageId, viewport: { width: dimensions.width, height: dimensions.height, scale: viewportState.displayScale }, startMode });
    const identity: RecordingIdentity = { workspaceId, revisionId: preview.revisionId, scenarioId: preview.scenarioId, view, origin: preview.origin, project: preview.project, flowId, lastRecordedAt: new Map() };
    recordingIdentity = identity;
    const save = async (flow: RecordedFlowPayload, expectedVersion: number | null): Promise<RecordedFlow> => {
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId || workspaceGeneration !== generation) throw new Error('工作区已变化，不能保存旧录制会话');
      if (flow.workspaceId !== workspaceId || flow.flowId !== flowId || flow.revisionId !== identity.revisionId) throw new Error('录制草稿归属或固定修订不匹配');
      const result = await saveRecordedFlow(workspaceId, flow, expectedVersion);
      if (result.workspaceId !== workspaceId || result.flowId !== flowId || result.revisionId !== identity.revisionId) throw new Error('保存返回的流程归属或固定修订不匹配');
      return result;
    };
    return await recordingRuntime.start(payload, workspaceId, save);
  } finally {
    recordingStartBusy = false;
    configureCanvasInputView();
  }
}
const replayStartSchema = z.object({
  flowId: idSchema,
  sourceBatchId: idSchema.optional(),
  revisionId: z.string().regex(/^R[1-9][0-9]*$/),
  mode: z.enum(['all', 'step']),
  variables: z.record(z.string(), z.string().max(4000)).optional(),
  pace: z.enum(['fast', 'observe']).optional(),
  stepDelayMs: z.number().int().min(0).max(5000).optional(),
}).strict();
function reportReplayDiagnostic(runId: string, stage: string): void {
  if (d03Check) process.stdout.write(`D10_DIAG run=${runId} stage=${stage}\n`);
}
async function startReplay(input: unknown): Promise<ReplayRuntimeState> {
  const options = replayStartSchema.parse(input);
  const workspaceId = requireWorkspaceId(workspace.workspaceId);
  if (replayStartBusy) throw new Error('回放正在启动');
  const currentState = replayRuntime.state;
  if (currentState?.status === 'running' || currentState?.status === 'paused') throw new Error('请先结束当前回放');
  replayStartBusy = true;
  replayStartStopRequested = false;
  let session: ReplaySession | null = null;
  try {
    if (replaySession) await closeReplaySession();
    const storedFlow = options.sourceBatchId
      ? await getPublishedFlow(workspaceId, options.sourceBatchId, options.flowId)
      : await getRecordedFlow(workspaceId, options.flowId);
    if (replayStartStopRequested) return null;
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('读取流程期间工作区已变化');
    const { version: flowVersion, createdAt: _createdAt, updatedAt: _updatedAt, ...flowSource } = storedFlow;
    const flow = recordedFlowPayloadSchema.parse(flowSource);
    if (flow.workspaceId !== workspaceId || flow.flowId !== options.flowId || flow.status !== 'saved') throw new Error('只能回放当前工作区已保存的流程');
    if (!flow.reconstructible) throw new Error('该流程从当前现场补录，缺少可重建的入口，不能自动回放');
    const variables = validateReplayVariables(flow, options.variables);
    const revision = await requestRevisionInfo(workspaceId, options.revisionId);
    if (replayStartStopRequested) return null;
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('读取回放修订期间工作区已变化');
    if (revision.revisionId !== options.revisionId) throw new Error('回放修订返回身份不匹配');
    validateScenario(revision.project, flow.scenarioId);
    if (!revision.project.modules.some((module) => module.pages.some((page) => page.id === flow.entryPageId))) throw new Error('指定修订中找不到流程入口页面');
    const runId = `回放-${randomUUID()}`;
    reportReplayDiagnostic(runId, '独立回放运行即将落盘');
    const now = new Date().toISOString();
    const payload: ReplayRunPayload = replayRunPayloadSchema.parse({
      runId, workspaceId, flow, flowVersion, revisionId: options.revisionId, mode: options.mode,
      ...(options.sourceBatchId ? { sourceBatchId: options.sourceBatchId } : {}),
      status: 'paused', startedAt: now, finishedAt: null, nextStepIndex: 0, results: [], error: null,
    });
    const project = revision.project;
    session = { workspaceId, runId, flow: storedFlow, project, preview: null, desktop: null };
    replaySession = session;
    const save = async (run: ReplayRunPayload, expectedVersion: number | null): Promise<ReplayRun> => {
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('保存回放期间工作区已变化');
      const saved = await saveReplayRun(workspaceId, run, expectedVersion);
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('保存回放期间工作区已变化');
      if (saved.runId !== runId || saved.workspaceId !== workspaceId) throw new Error('保存服务返回的回放归属不匹配');
      return saved;
    };
    const drive = async (activeFlow: Readonly<RecordedFlowPayload>, step: import('../contracts/recorded-flows.js').RecordedStep, _stepVariables: Record<string, string>, signal: AbortSignal) => {
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId || !session?.desktop) throw new Error('独立回放窗口已关闭或工作区已变化');
      const stepIndex = replayRuntime.state?.nextStepIndex ?? activeFlow.steps.findIndex((item) => item.stepId === step.stepId);
      const result = await session.desktop.runStep(step, signal, {
        stepIndex: stepIndex >= 0 ? stepIndex : undefined,
        totalSteps: activeFlow.steps.length,
      });
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('步骤执行期间工作区已变化');
      return result;
    };
    const captureFailure = async (_step: import('../contracts/recorded-flows.js').RecordedStep, _actual?: import('../contracts/replay-runs.js').ReplayStepResult['actual']) => {
      if (replaySession !== session || !session?.desktop || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) return undefined;
      const bytes = await session.desktop.capturePng();
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) return undefined;
      const evidenceId = `回放-${randomUUID()}`;
      await saveWorkspaceEvidenceObject(workspaceId, evidenceId, new Uint8Array(bytes));
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('保存失败截图期间工作区已变化');
      return evidenceId;
    };
    const readCurrent = async (id: string): Promise<ReplayRun> => {
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('读取回放恢复状态期间工作区已变化');
      const current = await getReplayRun(workspaceId, id);
      if (replaySession !== session || workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId) throw new Error('读取回放恢复状态期间工作区已变化');
      return current;
    };
    await replayRuntime.start(payload, save, drive, captureFailure, variables, readCurrent);
    reportReplayDiagnostic(runId, '独立回放运行已落盘');
    if (replayStartStopRequested) return await replayRuntime.stop();
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId || replaySession !== session) throw new Error('启动回放期间工作区已变化');
    try {
      reportReplayDiagnostic(runId, '打开固定修订预览前');
      const preview = await openRevisionPreview(workspaceId, options.revisionId, flow.scenarioId, flow.entryPageId);
      session.preview = preview;
      reportReplayDiagnostic(runId, '固定修订预览已打开');
      if (replayStartStopRequested) { await closeRevisionPreview(workspaceId, preview.sessionId).catch(() => undefined); session.preview = null; return await replayRuntime.stop(); }
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId || replaySession !== session) throw new Error('打开独立回放页面期间工作区已变化');
      const stepDelayMs = options.stepDelayMs ?? (options.pace === 'observe' ? 600 : 0);
      const desktop = await ReplayDesktop.open({
        preview, project, flow: replayRuntime.state?.flow ?? flow, variables,
        stepDelayMs,
        diagnostic: (stage) => reportReplayDiagnostic(runId, stage),
        onClosed: () => { if (replaySession === session) void closeReplaySession(); },
      });
      session.desktop = desktop;
      if (replayStartStopRequested) { desktop.close(); return await replayRuntime.stop(); }
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== workspaceId || replaySession !== session) {
        desktop.close();
        throw new Error('独立回放窗口启动期间工作区已变化');
      }
      if (options.mode === 'all') void replayRuntime.run();
      return replayRuntime.state;
    } catch (error) {
      if (replayStartStopRequested) {
        if (session.desktop) session.desktop.close();
        if (session.preview) { await closeRevisionPreview(workspaceId, session.preview.sessionId).catch(() => undefined); session.preview = null; }
        return await replayRuntime.stop();
      }
      await replayRuntime.failStart(error instanceof Error ? error.message : '独立回放页面启动失败').catch(() => undefined);
      if (replaySession === session) {
        session.desktop?.close();
        if (session.preview) { await closeRevisionPreview(workspaceId, session.preview.sessionId).catch(() => undefined); session.preview = null; }
      }
      return replayRuntime.state;
    }
  } finally {
    replayStartBusy = false;
  }
}
function requireActiveReplayState(): NonNullable<ReplayRuntimeState> {
  const state = replayRuntime.state;
  if (!state) throw new Error('当前没有回放运行');
  if (workspace.kind !== 'workspace' || workspace.workspaceId !== state.workspaceId) throw new Error('回放运行不属于当前工作区');
  return state;
}
function registerIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;
  nativeTheme.on('updated', () => {
    if (productSurface === 'present' && presentOverlayThemePreference === 'system') {
      if (presentOverlaySyncPayload) {
        presentOverlaySyncPayload = {
          ...presentOverlaySyncPayload,
          theme: resolveStartupTheme('system', nativeTheme.shouldUseDarkColors),
        };
      }
      publishPresentOverlayState();
    }
  });
  ipcMain.handle('d13:verification', async (event, reviewInput, batchInput) => {
    senderIsShell(event);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const reviewId = requireFeedbackId(reviewInput);
    const batchId = batchInput === undefined || batchInput === null ? undefined : requireFeedbackId(batchInput);
    const context = await getReviewVerification(owner, reviewId, batchId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取复验资料期间工作区已变化');
    if (context.workspaceId !== owner || context.reviewId !== reviewId || (batchId && context.batchId !== batchId)) throw new Error('复验资料归属不匹配');
    return context;
  });
  ipcMain.handle('d13:published-flow', async (event, batchInput, flowInput) => {
    senderIsShell(event);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const batchId = requireFeedbackId(batchInput);
    const flowId = requireFeedbackId(flowInput);
    const flow = await getPublishedFlow(owner, batchId, flowId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取冻结流程期间工作区已变化');
    if (flow.workspaceId !== owner || flow.flowId !== flowId || flow.status !== 'saved') throw new Error('冻结流程归属或状态不匹配');
    return flow;
  });
  ipcMain.handle('d13:compare', async (event, input) => {
    senderIsShell(event);
    if (comparisonBusy) throw new Error('修订对比正在打开');
    const parsed = z.object({ reviewId: idSchema, batchId: idSchema.nullable().optional(), revisionId: z.string().regex(/^R[1-9][0-9]*$/) }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    comparisonBusy = true;
    const finishOperation = comparisonOperations.begin();
    const generation = ++comparisonGeneration;
    const comparisonId = randomUUID();
    let preview: RevisionPreview | null = null;
    const isCurrent = () => comparisonGeneration === generation && workspace.kind === 'workspace' && workspace.workspaceId === owner && !closingWindow;
    const ensureCurrent = (phase: string) => { if (!isCurrent()) throw new Error(`${phase}期间工作区已变化或应用正在退出`); };
    try {
      await closeReviewComparison();
      ensureCurrent('准备修订对比');
      const context = await getReviewVerification(owner, parsed.reviewId, parsed.batchId ?? undefined);
      ensureCurrent('读取复验对比资料');
      if (context.workspaceId !== owner || context.reviewId !== parsed.reviewId || (parsed.batchId && context.batchId !== parsed.batchId)) throw new Error('复验对比资料归属不匹配');
      const info = await requestRevisionInfo(owner, parsed.revisionId);
      ensureCurrent('读取目标修订');
      const target = comparisonTarget(context, info.project);
      preview = await openCurrentComparisonResource(
        () => openRevisionPreview(owner, parsed.revisionId, target.scenarioId, target.pageId, target.pagePath),
        isCurrent,
        resource => closeRevisionPreview(owner, resource.sessionId),
      );
      const pending = { workspaceId: owner, comparisonId, reviewId: parsed.reviewId, batchId: parsed.batchId ?? null, revisionId: parsed.revisionId, preview, desktop: null as ReviewComparison | null };
      comparisonSession = pending;
      const desktop = await ReviewComparison.open({
        preview, workspaceId: owner, comparisonId, width: target.width, height: target.height, scroll: comparisonScroll(context), anchor: comparisonAnchor(context),
        title: comparisonWindowTitle(parsed.revisionId, target.evidenceRevisionId),
        isCurrent,
        onCreated: created => { pending.desktop = created; if (!isCurrent()) created.close(); },
        onClosed: () => { if (comparisonSession === pending) void closeReviewComparison(); },
      });
      if (!isCurrent() || comparisonSession !== pending) { desktop.close(); throw new Error('对比窗口启动期间工作区已变化'); }
      pending.desktop = desktop;
      preview = null;
      return { workspaceId: owner, comparisonId, evidenceRevisionId: target.evidenceRevisionId, revisionId: parsed.revisionId, viewport: { ...context.sourceDraft.evidence.viewport }, scenarioId: target.scenarioId };
    } catch (error) {
      if (preview) await closeRevisionPreview(owner, preview.sessionId).catch(() => undefined);
      if (comparisonSession?.comparisonId === comparisonId) comparisonSession = null;
      throw error;
    } finally { comparisonBusy = false; finishOperation(); }
  });
  ipcMain.handle('d13:capture-comparison', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ reviewId: idSchema, batchId: idSchema.nullable().optional(), revisionId: z.string().regex(/^R[1-9][0-9]*$/) }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    if (comparisonBusy) throw new Error('修订对比正在打开');
    comparisonBusy = true;
    const finishOperation = comparisonOperations.begin();
    const generation = ++comparisonGeneration;
    const comparisonId = randomUUID();
    let preview: RevisionPreview | null = null;
    const isCurrent = () => comparisonGeneration === generation && workspace.kind === 'workspace' && workspace.workspaceId === owner && !closingWindow;
    try {
      await closeReviewComparison();
      if (!isCurrent()) throw new Error('截图请求期间工作区已变化');
      const context = await getReviewVerification(owner, parsed.reviewId, parsed.batchId ?? undefined);
      if (!isCurrent() || context.workspaceId !== owner || context.reviewId !== parsed.reviewId || (parsed.batchId && context.batchId !== parsed.batchId)) throw new Error('复验对比资料归属不匹配');
      const info = await requestRevisionInfo(owner, parsed.revisionId);
      if (!isCurrent()) throw new Error('读取目标修订期间工作区已变化');
      const target = comparisonTarget(context, info.project);
      preview = await openCurrentComparisonResource(
        () => openRevisionPreview(owner, parsed.revisionId, target.scenarioId, target.pageId, target.pagePath),
        isCurrent,
        resource => closeRevisionPreview(owner, resource.sessionId),
      );
      const pending = { workspaceId: owner, comparisonId, reviewId: parsed.reviewId, batchId: parsed.batchId ?? null, revisionId: parsed.revisionId, preview, desktop: null as ReviewComparison | null };
      comparisonSession = pending;
      const desktop = await ReviewComparison.open({
        preview, workspaceId: owner, comparisonId, width: target.width, height: target.height, scroll: comparisonScroll(context), anchor: comparisonAnchor(context),
        title: comparisonWindowTitle(parsed.revisionId, target.evidenceRevisionId), isCurrent, show: false,
        onCreated: created => { pending.desktop = created; if (!isCurrent()) created.close(); },
        onClosed: () => { if (comparisonSession === pending) void closeReviewComparison(); },
      });
      pending.desktop = desktop;
      preview = null;
      const imageDataUrl = await desktop.capture();
      if (!isCurrent() || comparisonSession !== pending) throw new Error('截图期间工作区或比较页面已变化');
      return { imageDataUrl, revisionId: parsed.revisionId, pageId: target.pageId, pagePath: target.pagePath };
    } finally {
      if (comparisonSession?.comparisonId === comparisonId) await closeReviewComparison();
      if (preview) await closeRevisionPreview(owner, preview.sessionId).catch(() => undefined);
      comparisonBusy = false;
      finishOperation();
    }
  });
  ipcMain.handle('d13:open-revision', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ reviewId: idSchema, batchId: idSchema.nullable().optional(), revisionId: z.string().regex(/^R[1-9][0-9]*$/) }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const context = await getReviewVerification(owner, parsed.reviewId, parsed.batchId ?? undefined);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取复验预览定位期间工作区已变化');
    if (context.workspaceId !== owner || context.reviewId !== parsed.reviewId) throw new Error('复验预览资料归属不匹配');
    const info = await requestRevisionInfo(owner, parsed.revisionId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取手动预览修订期间工作区已变化');
    const target = comparisonTarget(context, info.project, 'currentTarget');
    return await openWorkspaceRevision(parsed.revisionId, target.scenarioId, false, target.pageId, false, target.pagePath);
  });
  ipcMain.handle('d13:set-baseline', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ workspaceId: idSchema, revisionId: z.string().regex(/^R[1-9][0-9]*$/), entryPageId: idSchema, scenarioId: idSchema.nullable() }).strict().parse(input);
    const owner = requireWorkspaceId(parsed.workspaceId);
    const result = await setRevisionBaseline({ ...parsed });
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('设置基线期间工作区已变化');
    if (result.workspaceId !== owner || result.revisionId !== parsed.revisionId || result.entryPageId !== parsed.entryPageId || result.scenarioId !== parsed.scenarioId) throw new Error('基线服务返回身份不匹配');
    return result;
  });
  registerD14Handler('d14:export-prototype', async (event, rawInput, operationSignal) => {
    senderIsShell(event);
    const input: PrototypeExportInput = prototypeExportInputSchema.parse(rawInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    if (workspace.kind !== 'workspace') throw new Error('原型导出需要已登记的真实工作区');
    const generation = workspaceGeneration;
    const [settings, appPrefs] = await Promise.all([
      loadWorkspaceSettingsForOwner(owner, generation),
      readAppPreferences(),
    ]);
    assertD14Owner(owner, generation, '读取原型网络策略');
    const defaultPath = await resolveExportDefaultPath(
      appPrefs.defaultExportDir,
      app.getPath('documents'),
      `StoneMark-${input.revisionId}-${input.platform}.zip`,
    );
    assertD14Owner(owner, generation, '解析原型导出默认目录');
    const output = await dialog.showSaveDialog(windowRef, {
      title: '导出独立原型',
      message: '导出独立原型',
      defaultPath,
      filters: [{ name: 'ZIP 原型包', extensions: ['zip'] }],
    });
    assertD14Owner(owner, generation, '选择原型包保存位置');
    if (output.canceled || !output.filePath) return { cancelled: true };
    let overwriteExisting = false;
    try {
      const existing = await lstat(output.filePath);
      if (!existing.isFile() || existing.isSymbolicLink()) throw new Error('所选导出目标不是普通文件');
      if (process.platform === 'darwin') {
        overwriteExisting = true;
      } else {
        const confirmation = await dialog.showMessageBox(windowRef, {
          type: 'warning',
          title: '确认覆盖原型包',
          message: '所选文件已存在。确认后将替换该文件。',
          buttons: ['替换', '取消'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        assertD14Owner(owner, generation, '确认覆盖原型包');
        if (confirmation.response !== 0) return { cancelled: true };
        overwriteExisting = true;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const staging = await ownedMaterializationJournal().create({ workspaceId: owner, revisionId: input.revisionId, kind: 'export' });
    const { operationId, root: stagingRoot, targetDirectory: materializedPath } = staging;
    try {
      const materialized = await trackD14Operation(materializeRevisionForExport(owner, {
        operationId,
        revisionId: input.revisionId,
        entryPageId: input.entryPageId,
        scenarioId: input.scenarioId,
        destinationDirectory: materializedPath,
      }));
      assertD14Owner(owner, generation, '物化冻结修订');
      assertMaterializationReply(materialized, operationId, input.revisionId, stagingRoot, materializedPath);
      if (materialized.selection.revisionId !== input.revisionId || materialized.selection.entryPageId !== input.entryPageId || materialized.selection.scenarioId !== input.scenarioId) throw new Error('冻结修订服务返回的选择与请求不匹配');
      if (!sameLocalPath(await realpath(materialized.directory), await realpath(materializedPath))) throw new Error('冻结修订物化目录身份不匹配');
      const bundle = await trackD14Operation(createPrototypeBundle({
        revision: materialized.revision as FrozenRevision,
        project: materialized.project as Project,
        selection: materialized.selection,
        files: materialized.files,
        materializedDirectory: materialized.directory,
        runtimeRoot: path.join(assetsRoot, 'runtimes'),
        appDistRoot: path.join(appRoot, 'dist'),
        outputPath: output.filePath,
        platform: input.platform,
        overwriteExisting,
        allowedOrigins: settings.settings.network.allowedOrigins,
        signal: operationSignal as AbortSignal,
      }));
      assertD14Owner(owner, generation, '写入独立原型包');
      exportedArchivePaths.add(normalizeLocalPath(output.filePath));
      await recordRecentDelivery(owner, {
        kind: 'prototype',
        fileName: path.basename(output.filePath),
        archivePath: output.filePath,
        revisionId: input.revisionId,
        platform: input.platform,
        exportedAt: new Date().toISOString(),
      }).catch(() => undefined);
      return {
        archivePath: output.filePath,
        fileName: path.basename(output.filePath),
        revisionId: input.revisionId,
        entryPageId: input.entryPageId,
        scenarioId: input.scenarioId,
        platform: input.platform,
        diagnostics: bundle.diagnostics,
      };
    } finally {
      await reconcileOwnedMaterialization(operationId).catch(() => undefined);
    }
  });
  registerD14Handler('d14:inspect-prototype', async (event, rawInput, _operationSignal) => {
    senderIsShell(event);
    const input: PrototypeExportInput = prototypeExportInputSchema.parse(rawInput);
    if (workspace.kind !== 'workspace') throw new Error('原型预检需要已登记的真实工作区');
    const owner = requireWorkspaceId(workspace.workspaceId);
    const generation = workspaceGeneration;
    const settings = await loadWorkspaceSettingsForOwner(owner, generation);
    assertD14Owner(owner, generation, '读取预检网络策略');
    const staging = await ownedMaterializationJournal().create({ workspaceId: owner, revisionId: input.revisionId, kind: 'inspect' });
    const { operationId, root: stagingRoot, targetDirectory: materializedPath } = staging;
    try {
      const materialized = await trackD14Operation(materializeRevisionForExport(owner, {
        operationId,
        revisionId: input.revisionId,
        entryPageId: input.entryPageId,
        scenarioId: input.scenarioId,
        destinationDirectory: materializedPath,
      }));
      assertD14Owner(owner, generation, '读取预检冻结修订');
      assertMaterializationReply(materialized, operationId, input.revisionId, stagingRoot, materializedPath);
      if (materialized.selection.revisionId !== input.revisionId || materialized.selection.entryPageId !== input.entryPageId || materialized.selection.scenarioId !== input.scenarioId) throw new Error('冻结修订服务返回的选择与请求不匹配');
      if (JSON.stringify(validateProject(materialized.project)) !== JSON.stringify(validateProject(materialized.revision.project))) throw new Error('冻结修订项目定义不一致');
      const materializedRoot = await realpath(materialized.directory);
      if (!sameLocalPath(materializedRoot, await realpath(materializedPath))) throw new Error('冻结物化目录身份不匹配');
      const normalizedMaterializedPrefix = `${normalizeLocalPath(materializedRoot)}${path.sep}`;
      assertD14FrozenFiles(materialized.revision.files, materialized.files);
      const fileMap = new Map(materialized.files.map(file => [file.path, Buffer.alloc(0)]));
      const diagnostics: PrototypeDiagnostic[] = [];
      const manifestPath = path.join(materializedRoot, 'stonemark.project.json');
      const manifestInfo = await lstat(manifestPath);
      if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new Error('冻结项目清单缺失或无效');
      const manifest = await readFile(manifestPath);
      if (createHash('sha256').update(manifest).digest('hex') !== materialized.files.find(file => file.path === 'stonemark.project.json')?.sha256) throw new Error('冻结项目清单哈希不匹配');
      if (JSON.stringify(validateProject(JSON.parse(manifest.toString('utf8')))) !== JSON.stringify(validateProject(materialized.project))) throw new Error('冻结项目清单与修订项目定义不一致');
      for (const file of materialized.files) {
        if (!pathSchema.safeParse(file.path).success) throw new Error(`冻结文件路径无效：${file.path}`);
        const target = path.resolve(materializedRoot, ...file.path.split('/'));
        if (!normalizeLocalPath(target).startsWith(normalizedMaterializedPrefix)) throw new Error(`冻结文件路径越界：${file.path}`);
        const info = await lstat(target);
        if (!info.isFile() || info.isSymbolicLink() || info.size !== file.sizeBytes) throw new Error(`冻结资源不是匹配的普通文件：${file.path}`);
        const actual = await realpath(target);
        if (!normalizeLocalPath(actual).startsWith(normalizedMaterializedPrefix)) throw new Error(`冻结文件真实路径越界：${file.path}`);
        const hash = createHash('sha256');
        let size = 0;
        for await (const chunk of createReadStream(actual)) { size += chunk.length; hash.update(chunk); }
        if (size !== file.sizeBytes || hash.digest('hex') !== file.sha256) throw new Error(`冻结文件校验失败：${file.path}`);
        if (/\.(?:html?|css|m?js)$/i.test(file.path)) {
          if (file.sizeBytes > 8 * 1024 * 1024) diagnostics.push({ severity: 'warning', code: 'invalid-reference', path: file.path, message: '静态依赖扫描跳过了超过 8 MiB 的文本文件；请实际检查该文件的资源引用。' });
          else diagnostics.push(...analyzeDependencies([{ path: file.path, bytes: await readFile(actual) }], fileMap, settings.settings.network.allowedOrigins));
        }
      }
      assertD14Owner(owner, generation, '分析冻结修订依赖');
      return { selection: materialized.selection, diagnostics };
    } finally {
      await reconcileOwnedMaterialization(operationId).catch(() => undefined);
    }
  });
  registerD14Handler('d14:export-workspace', async (event, rawInput) => {
    senderIsShell(event);
    const { kind } = z.object({ kind: z.enum(['backup', 'review']) }).strict().parse(rawInput);
    if (workspace.kind !== 'workspace') throw new Error('工作区导出需要已登记的真实工作区');
    const owner = requireWorkspaceId(workspace.workspaceId);
    const generation = workspaceGeneration;
    const appPrefs = await readAppPreferences();
    assertD14Owner(owner, generation, '读取工作区导出默认目录');
    const defaultPath = await resolveExportDefaultPath(
      appPrefs.defaultExportDir,
      app.getPath('documents'),
      `StoneMark-${owner}-${kind}.zip`,
    );
    assertD14Owner(owner, generation, '解析工作区导出默认目录');
    const dialogTitle = kind === 'backup' ? '导出工作区备份' : '导出评审资料';
    const selected = await dialog.showSaveDialog(windowRef, {
      title: dialogTitle,
      message: kind === 'backup'
        ? '导出工作区备份（请选择新文件名，不会覆盖已有备份）'
        : '导出评审资料（请选择新文件名，不会覆盖已有归档）',
      defaultPath,
      filters: [{ name: 'ZIP 工作区包', extensions: ['zip'] }],
    });
    assertD14Owner(owner, generation, '选择工作区包保存位置');
    if (selected.canceled || !selected.filePath) return { cancelled: true };
    const rawDestination = path.resolve(selected.filePath);
    const parentReal = await resolveSafeLocalDirectory(path.dirname(rawDestination), '所选导出目录必须是普通本地目录');
    const destinationPath = path.join(parentReal, path.basename(rawDestination));
    const knownRequest = transferExportRequests.has(owner, kind, destinationPath);
    try {
      const info = await lstat(destinationPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('所选导出目标不是普通文件');
      assertTransferDestinationAllowed(true, knownRequest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') assertTransferDestinationAllowed(false, knownRequest);
      else throw error;
    }
    const requestId = transferExportRequests.getOrCreate(owner, kind, destinationPath);
    const result = await trackD14Operation(exportWorkspacePackage(owner, { kind, requestId, destinationPath }));
    assertD14Owner(owner, generation, '导出工作区包');
    if (!sameLocalPath(result.archivePath, destinationPath) || result.manifest.workspaceId !== owner || result.manifest.kind !== kind) throw new Error('工作区导出服务返回身份不匹配');
    exportedArchivePaths.add(normalizeLocalPath(result.archivePath));
    await recordRecentDelivery(owner, {
      kind,
      fileName: path.basename(result.archivePath),
      archivePath: result.archivePath,
      revisionId: null,
      platform: null,
      exportedAt: new Date().toISOString(),
    }).catch(() => undefined);
    return result;
  });
  ipcMain.handle('d14:open-export-folder', async (event, archivePath) => {
    senderIsShell(event);
    if (typeof archivePath !== 'string' || !archivePath.trim()) throw new Error('导出文件路径无效');
    const resolved = path.resolve(archivePath);
    if (!exportedArchivePaths.has(normalizeLocalPath(resolved))) throw new Error('仅允许打开本次会话导出的文件位置');
    const info = await lstat(resolved);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('导出文件不存在或不是普通文件');
    shell.showItemInFolder(resolved);
    return true;
  });
  registerD14Handler('d14:inspect-workspace-package', async (event) => {
    senderIsShell(event);
    const owner = workspace.kind === 'workspace' ? workspace.workspaceId : undefined;
    const generation = workspaceGeneration;
    const selected = await dialog.showOpenDialog(windowRef, { title: '检查工作区包', message: '检查工作区包', properties: ['openFile'], filters: [{ name: 'ZIP 工作区包', extensions: ['zip'] }] });
    if (owner) assertD14Owner(owner, generation, '选择待检查工作区包');
    else if (workspaceGeneration !== generation || closingWindow) throw new Error('检查工作区包期间工作区已变化');
    if (selected.canceled || selected.filePaths.length !== 1) return { cancelled: true };
    const result = await trackD14Operation(inspectWorkspacePackage({ archivePath: selected.filePaths[0]!, ...(owner ? { workspaceId: owner } : {}) }));
    if (owner) assertD14Owner(owner, generation, '检查工作区包');
    else if (workspaceGeneration !== generation || closingWindow) throw new Error('检查工作区包期间工作区已变化');
    inspectedTransfers.set(result.previewToken, { owner, sourceWorkspaceId: result.manifest.workspaceId, generation, archivePath: selected.filePaths[0]! });
    return result;
  });
  registerD14Handler('d14:import-workspace-package', async (event, rawInput) => {
    senderIsShell(event);
    const input = z.object({ previewToken: idSchema, requestId: idSchema, mode: z.enum(['independent', 'merge', 'restore']), confirmRebind: z.boolean().optional() }).strict().parse(rawInput);
    const completed = completedTransferImports.get(input.requestId, input);
    if (completed) return completed;
    const inspected = inspectedTransfers.get(input.previewToken);
    if (!inspected) throw new Error('工作区包检查结果已失效，请重新检查文件');
    if (workspaceGeneration !== inspected.generation || (inspected.owner && (workspace.kind !== 'workspace' || workspace.workspaceId !== inspected.owner))) throw new Error('工作区已变化，请重新检查该工作区包');
    const owner = workspace.kind === 'workspace' ? workspace.workspaceId : undefined;
    const generation = workspaceGeneration;
    if (input.mode === 'merge' && !owner) throw new Error('合并导入需要先打开目标工作区');
    if (input.mode === 'restore' && recordingIsActive()) throw new Error('录制期间不能恢复工作区');
    if (input.mode !== 'merge' && recordingIsActive()) throw new Error('录制期间不能替换工作区');
    if (input.mode !== 'merge' && (recordingStartBusy || replayStartBusy)) throw new Error('录制或回放正在启动，请稍后重试');
    if (input.mode !== 'merge' && replayRuntime.state && ['running', 'paused'].includes(replayRuntime.state.status)) throw new Error('回放运行期间不能替换工作区');
    if (input.mode !== 'merge' && owner) {
      const runs = await listAIHostRuns(owner, 0);
      assertD14Owner(owner, generation, '检查受管宿主运行');
      if (runs.items.some(run => ['starting', 'running', 'waitingApproval', 'stopping', 'unknown'].includes(run.status))) throw new Error('仍有受管宿主运行，结束该运行后再导入');
    }
    if (input.mode !== 'merge' && owner && (previewHasUnsavedInput || previewState?.hasUnsavedInput)) {
      const confirmation = await dialog.showMessageBox(windowRef, { type: 'warning', title: '确认替换当前工作区', message: '当前预览包含尚未保存的输入。继续导入会关闭当前画布。', buttons: ['继续导入', '取消'], defaultId: 1, cancelId: 1, noLink: true });
      assertD14Owner(owner, generation, '确认替换当前画布');
      if (confirmation.response !== 0) return { cancelled: true };
    }
    let destinationDirectory: string | undefined;
    if (input.mode !== 'merge') {
      const selectionKey = input.requestId;
      let cached = transferImportSelections.get(selectionKey);
      if (cached && (cached.previewToken !== input.previewToken || cached.mode !== input.mode || cached.workspaceId !== owner || cached.confirmRebind !== input.confirmRebind)) throw new Error('该请求编号已用于不同的导入参数');
      if (!cached?.destinationDirectory) {
        const chosen = await dialog.showOpenDialog(windowRef, { title: '选择新的空目录', message: '选择新的空目录', properties: ['openDirectory', 'createDirectory'] });
        if (owner) assertD14Owner(owner, generation, '选择导入目标目录');
        else if (workspaceGeneration !== generation || closingWindow) throw new Error('选择导入目录期间工作区已变化');
        if (chosen.canceled || chosen.filePaths.length !== 1) return { cancelled: true };
        destinationDirectory = chosen.filePaths[0]!;
        const info = await lstat(destinationDirectory);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('导入目标必须是普通空目录');
        const canonical = await realpath(destinationDirectory);
        if ((await readdir(canonical)).length !== 0) throw new Error('导入目标目录必须为空');
        cached = { previewToken: input.previewToken, mode: input.mode, workspaceId: owner, confirmRebind: input.confirmRebind, destinationDirectory: canonical };
        transferImportSelections.set(selectionKey, cached);
      } else destinationDirectory = cached.destinationDirectory;
    }
    if (owner) assertD14Owner(owner, generation, '提交工作区包');
    else if (workspaceGeneration !== generation || closingWindow) throw new Error('提交工作区包期间工作区已变化');
    let restorePreview: { revisionId: string; scenarioId: string | null; pageId: string } | null = null;
    const sameWorkspaceRestore = input.mode === 'restore' && owner !== undefined && inspected.sourceWorkspaceId === owner;
    let closeForRestore = async () => {};
    if (sameWorkspaceRestore) {
      if (reviewCapture) throw new Error('请先保存或取消当前评审草稿，再恢复工作区');
      if (replayStartBusy || recordingStartBusy || recordingIsActive()) throw new Error('录制或回放期间不能恢复工作区');
      if (activePreview && previewState) restorePreview = { revisionId: previewState.revisionId, scenarioId: previewState.scenarioId, pageId: previewState.pageId ?? activePreview.entryPageId };
      closeForRestore = async () => {
        await cancelReviewComparisons();
        assertD14Owner(owner, generation, '关闭对比预览');
        await closeReplaySession();
        assertD14Owner(owner, generation, '关闭回放预览');
        await closeRevisionSession();
        assertD14Owner(owner, generation, '关闭当前预览');
        for (const close of externalRevisionSessions.splice(0)) { await close().catch(() => undefined); assertD14Owner(owner, generation, '关闭外部预览'); }
      };
    }
    const commitImport = () => trackD14Operation(importWorkspacePackage({
        previewToken: input.previewToken,
        requestId: input.requestId,
        mode: input.mode,
        ...(input.mode === 'merge' && owner ? { workspaceId: owner } : {}),
        ...(destinationDirectory ? { destinationDirectory } : {}),
        ...(input.confirmRebind !== undefined ? { confirmRebind: input.confirmRebind } : {}),
      }));
    const reopenPrevious = async () => {
      if (restorePreview && owner && workspace.kind === 'workspace' && workspace.workspaceId === owner && !closingWindow) {
        await openWorkspaceRevision(restorePreview.revisionId, restorePreview.scenarioId, false, restorePreview.pageId).catch(() => undefined);
      }
    };
    const result = sameWorkspaceRestore
      ? await runRestoreAfterClose(closeForRestore, commitImport, reopenPrevious)
      : await commitImport();
    completedTransferImports.remember(input.requestId, input, result);
    if (owner) assertD14Owner(owner, generation, '完成工作区包导入');
    else if (workspaceGeneration !== generation || closingWindow) throw new Error('完成工作区包导入期间工作区已变化');
    if (input.mode !== 'merge') {
      let next = result.workspace as OfflineWorkspaceContext;
      if (next.kind !== 'workspace') throw new Error('导入服务没有返回可用工作区');
      const registrations = await listProjectWorkspaces();
      if (owner) assertD14Owner(owner, generation, '读取导入工作区目录');
      else if (workspaceGeneration !== generation || closingWindow) throw new Error('读取导入工作区目录期间工作区已变化');
      const registered = registrations.find(entry => entry.workspaceId === next.workspaceId);
      if (!registered || registered.state !== 'available') throw new Error('导入工作区没有可用的本机项目目录');
      next = { ...next, directory: registered.directory } as OfflineWorkspaceContext;
      const relocated = input.mode === 'restore' && owner === next.workspaceId;
      await replaceWorkspace(next, relocated);
      await rememberWorkspace(next);
    }
    inspectedTransfers.delete(input.previewToken);
    transferImportSelections.delete(input.requestId);
    return result;
  });
  ipcMain.handle('d08:list', async (event,status=null,offset=0,includeArchived=false) => { senderIsShell(event); const filter=status??null; if(filter!==null&&!reviewStatusSchema.safeParse(filter).success)throw new Error('问题状态筛选无效'); return inActiveWorkspace(id=>listReviewIssues(id,filter,Number.isSafeInteger(offset)&&offset>=0?offset:0,includeArchived===true)); });
  ipcMain.handle('d08:published-list', async (event,workspaceId,rawOptions={}) => {
    senderIsShellOrViewer(event);
    const requestedId=requireWorkspaceId(workspaceId);
    const options=publishedReviewListOptionsSchema.parse(rawOptions??{});
    return inActiveWorkspace(id=>{ if(id!==requestedId)throw new Error('已发布问题查询工作区不匹配'); return listPublishedReviews(id,options); });
  });
  ipcMain.handle('d08:share-create', async (event, rawInput = {}) => {
    senderIsShell(event);
    const input = z.object({
      workspaceId: z.string().nullable().optional(),
      title: z.string().trim().min(1).max(160).default('项目只读摘要'),
      issues: z.array(z.unknown()).max(200).default([]),
      previewDataUrl: z.string().max(12 * 1024 * 1024).nullable().optional(),
      ttlDays: z.number().int().min(1).max(90).default(7),
    }).parse(rawInput ?? {});
    const now = Date.now();
    const token = randomUUID();
    const session: LocalShareSession = {
      token,
      workspaceId: input.workspaceId ?? (workspace.kind === 'workspace' ? workspace.workspaceId : null),
      title: input.title,
      issues: input.issues,
      previewDataUrl: typeof input.previewDataUrl === 'string' && input.previewDataUrl.startsWith('data:image/') ? input.previewDataUrl : null,
      createdAt: now,
      expiresAt: now + input.ttlDays * 24 * 60 * 60 * 1000,
      revoked: false,
    };
    const sessions = await readShareSessions();
    sessions[token] = session;
    await writeShareSessions(sessions);
    return { token, workspaceId: session.workspaceId, title: session.title, createdAt: session.createdAt, expiresAt: session.expiresAt, revoked: false, issueCount: session.issues.length };
  });
  ipcMain.handle('d08:share-list', async (event, workspaceId?: string | null) => {
    senderIsShell(event);
    const sessions = await readShareSessions();
    return Object.values(sessions)
      .filter((item) => !workspaceId || item.workspaceId === workspaceId)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map(({ previewDataUrl: _preview, issues, ...meta }) => ({ ...meta, issueCount: Array.isArray(issues) ? issues.length : 0 }));
  });
  ipcMain.handle('d08:share-get', async (event, token: unknown) => {
    senderIsShellOrViewer(event);
    if (typeof token !== 'string' || !token.trim()) return null;
    const sessions = await readShareSessions();
    return sessions[token] ?? null;
  });
  ipcMain.handle('d08:share-revoke', async (event, token: unknown) => {
    senderIsShellOrViewer(event);
    if (typeof token !== 'string' || !token.trim()) throw new Error('分享令牌无效');
    const sessions = await readShareSessions();
    const existing = sessions[token];
    if (!existing) throw new Error('未找到对应的只读会话');
    existing.revoked = true;
    await writeShareSessions(sessions);
    return { token, revoked: true };
  });
  ipcMain.handle('d08:share-open-window', async (event, token: unknown) => {
    senderIsShell(event);
    if (typeof token !== 'string' || !token.trim()) throw new Error('分享令牌无效');
    const viewerTheme = await readThemePreference();
    const resolvedViewerTheme = resolveStartupTheme(viewerTheme, nativeTheme.shouldUseDarkColors);
    const viewerBg = resolveStartupBackgroundColor(viewerTheme, nativeTheme.shouldUseDarkColors);
    const viewer = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 740,
      minHeight: 520,
      useContentSize: true,
      show: false,
      backgroundColor: viewerBg,
      title: 'StoneMark',
      icon: path.join(assetsRoot, 'branding', 'stonemark-icon.png'),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(appRoot, 'src', 'desktop', 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    attachWindowReadyShow(viewer, {
      fallbackMs: STARTUP_SHOW_FALLBACK_MS,
      onShown: () => { if (!viewer.isDestroyed()) viewer.webContents.send('d05:window-shown'); },
    });
    viewer.webContents.once('did-finish-load', () => {
      if (!viewer.isDestroyed() && viewer.isVisible()) viewer.webContents.send('d05:window-shown');
    });
    shareWindows.add(viewer);
    viewer.on('closed', () => { shareWindows.delete(viewer); });
    viewer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await viewer.loadFile(path.join(appRoot, 'src', 'desktop', 'shell.html'), {
      query: { theme: resolvedViewerTheme, locale: currentLocale },
      hash: `/share/viewer?token=${encodeURIComponent(token)}`,
    });
    return { opened: true, token };
  });
  ipcMain.handle('d08:share-focus-main', async (event) => {
    senderIsShellOrViewer(event);
    if (windowRef && !windowRef.isDestroyed()) {
      if (windowRef.isMinimized()) windowRef.restore();
      windowRef.show();
      windowRef.focus();
    } else if (process.platform === 'darwin' && !quittingCleanly && initialStartupComplete) {
      await ensureMainWindow();
    }
    return true;
  });
  ipcMain.handle('d08:get', async (event,reviewId) => { senderIsShell(event); return inActiveWorkspace(id=>getReviewIssue(id,requireFeedbackId(reviewId))); });
  ipcMain.handle('d08:evidence', async (event,reviewId,batchId) => {
    senderIsShell(event); const issueId=requireFeedbackId(reviewId),selectedBatch=batchId===undefined||batchId===null?null:requireFeedbackId(batchId);
    return inActiveWorkspace(async id=>{
      const detail=await getReviewIssue(id,issueId); let item=detail.item;
      if(selectedBatch){const batch=await getFeedbackBatch(id,selectedBatch);const frozen=batch.items.find(candidate=>candidate.reviewId===issueId);if(!frozen)throw new Error('该问题不属于指定反馈批次');item=frozen;}
      const evidenceId=item.draft.evidence.screenshot??item.draft.evidence.evidenceId;
      const bytes=Buffer.from(await getWorkspaceEvidenceObject(id,evidenceId)); if(bytes.length>8*1024*1024)throw new Error('截图超过 8 MiB'); pngDimensions(bytes);
      return `data:image/png;base64,${bytes.toString('base64')}`;
    });
  });
  ipcMain.handle('d08:batches', async (event,offset=0,includeArchived=false) => { senderIsShell(event); return inActiveWorkspace(id=>listFeedbackBatches(id,Number.isSafeInteger(offset)&&offset>=0?offset:0,includeArchived===true)); });
  ipcMain.handle('d08:archive-passed', async (event, input, rawWorkspaceId?: unknown) => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    const parsed = archivePassedIssuesInputSchema.parse(input);
    const hasExplicitWorkspace = rawWorkspaceId !== undefined && rawWorkspaceId !== null && rawWorkspaceId !== '';
    if (hasExplicitWorkspace) {
      const targetId = idSchema.parse(rawWorkspaceId);
      if (targetId === 'ws-orders-demo') throw new Error('演示工作区不支持移出问题列表');
      return await archivePassedIssues(targetId, parsed.reviewIds);
    }
    const owner = requireWorkspaceId(workspace.workspaceId);
    const result = await archivePassedIssues(owner, parsed.reviewIds);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('移出已通过问题期间工作区已变化');
    return result;
  });
  ipcMain.handle('d08:batch', async (event,batchId) => { senderIsShell(event); return inActiveWorkspace(id=>getFeedbackBatch(id,requireFeedbackId(batchId))); });
  ipcMain.handle('d08:create', async (event,input) => { senderIsShell(event); const parsed=createFeedbackBatchInputSchema.parse(input); return inActiveWorkspace(id=>createFeedbackBatch(id,parsed)); });
  ipcMain.handle('d08:resume', async (event,batchId) => { senderIsShell(event); return inActiveWorkspace(id=>resumeFeedbackBatch(id,requireFeedbackId(batchId))); });
  ipcMain.handle('d08:comment', async (event,reviewId,text) => { senderIsShell(event); const comment=feedbackCommentSchema.parse(text); return inActiveWorkspace(id=>addFeedbackComment(id,requireFeedbackId(reviewId),comment)); });
  ipcMain.handle('d08:resolve', async (event,reviewId,revisionId,reason,expectedBatchId) => { senderIsShell(event); const rid=revisionId===null?null:requireFeedbackId(revisionId),batch=expectedBatchId===undefined?undefined:expectedBatchId===null?null:requireFeedbackId(expectedBatchId),note=feedbackReasonSchema.parse(reason); return inActiveWorkspace(id=>resolveFeedbackRevision(id,requireFeedbackId(reviewId),rid,note,batch)); });
  ipcMain.handle('d08:decide', async (event,reviewId,revisionId,decision,reason,expectedBatchId) => { senderIsShell(event); const rid=requireFeedbackId(revisionId),batch=expectedBatchId===undefined?undefined:expectedBatchId===null?null:requireFeedbackId(expectedBatchId),action=feedbackDecisionSchema.parse(decision),note=feedbackReasonSchema.parse(reason); return inActiveWorkspace(id=>decideFeedbackIssue(id,requireFeedbackId(reviewId),rid,action,note,batch)); });
  ipcMain.handle('d08:return-unfinished', async (event,reviewId,reason,expectedBatchId) => { senderIsShell(event); const batch=expectedBatchId===undefined?undefined:expectedBatchId===null?null:requireFeedbackId(expectedBatchId),note=feedbackReasonSchema.parse(reason); return inActiveWorkspace(id=>returnUnfinishedFeedbackIssue(id,requireFeedbackId(reviewId),note,batch)); });
  ipcMain.handle('d08:finish', async (event,batchId,attemptId) => { senderIsShell(event); const bid=requireFeedbackId(batchId),aid=requireFeedbackId(attemptId); return inActiveWorkspace(id=>finishFeedbackAttempt(id,bid,aid)); });
  ipcMain.handle('d09:start', async (event, input) => { senderIsShell(event); return await startRecording(input); });
  ipcMain.handle('d09:pause', (event) => { senderIsShell(event); recordingRuntime.pause('user'); return recordingRuntime.state; });
  ipcMain.handle('d09:resume', (event) => { senderIsShell(event); return recordingRuntime.resume(); });
  ipcMain.handle('d09:stop', async (event) => { senderIsShell(event); return await recordingRuntime.stop(); });
  ipcMain.handle('d09:state', (event) => {
    senderIsShell(event);
    const state = recordingRuntime.state;
    if (state.flow && (workspace.kind !== 'workspace' || workspace.workspaceId !== state.flow.workspaceId)) return { status: 'idle', flow: null, elapsedMs: 0 } satisfies RecordingState;
    return state;
  });
  ipcMain.handle('d09:list', async (event, offset = 0) => {
    senderIsShell(event);
    const pageOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    return await inActiveWorkspace((owner) => listRecordedFlows(owner, pageOffset));
  });
  ipcMain.handle('d09:get', async (event, flowId) => {
    senderIsShell(event);
    const id = idSchema.parse(flowId);
    return await inActiveWorkspace((owner) => getRecordedFlow(owner, id));
  });
  ipcMain.handle('d09:save', async (event, input, expectedVersion) => {
    senderIsShell(event);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const flow = recordedFlowPayloadSchema.parse(input);
    if (flow.workspaceId !== owner) throw new Error('流程必须属于当前工作区');
    if (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) throw new Error('流程版本无效');
    const state = recordingRuntime.state;
    if (recordingIsActive() && state.flow?.flowId === flow.flowId) throw new Error('请先停止当前流程录制，再保存编辑');
    const saved = await saveRecordedFlow(owner, flow, expectedVersion);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('保存流程期间工作区已变化');
    recordingRuntime.updateSaved(saved);
    return saved;
  });
  ipcMain.handle('d10:start', async (event, input) => { senderIsShell(event); return await startReplay(input); });
  ipcMain.handle('d10:next', async (event) => {
    senderIsShell(event);
    const state = requireActiveReplayState();
    if (!replaySession?.desktop || replaySession.runId !== state.runId) throw new Error('独立回放窗口已关闭');
    return await replayRuntime.next();
  });
  ipcMain.handle('d10:run', async (event) => {
    senderIsShell(event);
    const state = requireActiveReplayState();
    if (!replaySession?.desktop || replaySession.runId !== state.runId) throw new Error('独立回放窗口已关闭');
    return await replayRuntime.run();
  });
  ipcMain.handle('d10:stop', async (event) => {
    senderIsShell(event);
    if (replayStartBusy) {
      replayStartStopRequested = true;
      return replayRuntime.state ? await replayRuntime.stop() : null;
    }
    requireActiveReplayState();
    return await replayRuntime.stop();
  });
  ipcMain.handle('d10:state', (event) => {
    senderIsShell(event);
    const state = replayRuntime.state;
    if (!state || workspace.kind !== 'workspace' || state.workspaceId !== workspace.workspaceId) return null;
    return state;
  });
  ipcMain.handle('d10:list', async (event, flowId = null, offset = 0) => {
    senderIsShell(event);
    const selectedFlow = flowId === null ? null : idSchema.parse(flowId);
    const pageOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    return await inActiveWorkspace((owner) => listReplayRuns(owner, selectedFlow, pageOffset));
  });
  ipcMain.handle('d10:get', async (event, runId) => {
    senderIsShell(event);
    const id = idSchema.parse(runId);
    return await inActiveWorkspace((owner) => getReplayRun(owner, id));
  });
  ipcMain.handle('d10:evidence', async (event, runId, evidenceId) => {
    senderIsShell(event);
    const run = idSchema.parse(runId);
    const evidence = idSchema.parse(evidenceId);
    return await inActiveWorkspace(async (owner) => {
      const result = await getReplayRun(owner, run);
      if (result.workspaceId !== owner || !result.results.some((step) => step.evidenceId === evidence)) throw new Error('失败截图不属于该工作区回放');
      const bytes = Buffer.from(await getWorkspaceEvidenceObject(owner, evidence));
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取回放截图期间工作区已变化');
      if (bytes.length > 8 * 1024 * 1024) throw new Error('回放截图超过 8 MiB');
      pngDimensions(bytes);
      if (nativeImage.createFromBuffer(bytes).isEmpty()) throw new Error('回放截图 PNG 无效');
      return `data:image/png;base64,${bytes.toString('base64')}`;
    });
  });
  ipcMain.handle('d11:setup', async (event, hostInput) => {
    senderIsShell(event);
    const host = feedbackHostSchema.parse(hostInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const directory = await handoffSourceDirectory(owner);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('生成交接配置期间工作区已变化');
    const { server, ...configuration } = makeHandoffConfiguration(owner, host);
    const instructions = handoffSetupInstructions(host);
    return { workspaceId: owner, host, directory, server, ...configuration, instructions };
  });
  ipcMain.handle('d11:batch', async (event, batchInput) => {
    senderIsShell(event);
    const batchId = idSchema.parse(batchInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const { sourceDirectory, host, instruction } = await makeHandoffInstructions(owner, batchId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('生成批次说明期间工作区已变化');
    return { workspaceId: owner, batchId, host, directory: sourceDirectory, instruction };
  });
  ipcMain.handle('d11:diagnose', async (event) => {
    senderIsShell(event);
    const owner = requireWorkspaceId(workspace.workspaceId);
    try {
      const result = await requestWorkspaceContract();
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('检查服务期间工作区已变化');
      const tools = Array.isArray(result.tools) ? result.tools.filter((tool): tool is string => typeof tool === 'string') : [];
      const contractVersion = Number.isSafeInteger(result.schemaVersion) ? Number(result.schemaVersion) : null;
      const expected = ['review_list', 'review_claim_batch', 'review_get', 'evidence_get', 'flow_get', 'review_submit_fix', 'review_finish_attempt'];
      const compatible = contractVersion === 1 && expected.every((tool) => tools.includes(tool));
      return { workspaceId: owner, status: compatible ? 'connected' : 'incompatible', message: compatible ? '石标本机工作区服务和 MCP 契约检查通过。' : '石标工作区服务可访问，但契约版本或工具集不兼容。', contractVersion, tools };
    } catch (error) {
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('诊断期间工作区已变化');
      return { workspaceId: owner, status: 'error', message: error instanceof Error ? error.message : '无法连接石标工作区服务', contractVersion: null, tools: [] };
    }
  });
  ipcMain.handle('d11:copy', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ kind: z.enum(['configuration', 'instruction']), host: feedbackHostSchema.optional(), batchId: idSchema.optional() }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    let content: string;
    if (parsed.kind === 'configuration') {
      if (!parsed.host) throw new Error('复制配置需要指定宿主');
      content = makeHandoffConfiguration(owner, parsed.host).configuration;
    } else {
      if (!parsed.batchId) throw new Error('复制批次说明需要指定批次');
      content = (await makeHandoffInstructions(owner, parsed.batchId, parsed.host)).instruction;
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('复制说明期间工作区已变化');
    }
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('复制内容期间工作区已变化');
    clipboard.writeText(content);
    return { copied: true };
  });
  ipcMain.handle('d11:export-dsh-plugin', async (event, expectedWorkspaceId) => {
    senderIsShell(event);
    const expectedOwner = idSchema.parse(expectedWorkspaceId);
    const owner = requireWorkspaceId(workspace.workspaceId);
    if (expectedOwner !== owner) throw new Error('DSH 插件导出请求不属于当前工作区');
    const generation = workspaceGeneration;
    const selected = await dialog.showOpenDialog(windowRef, {
      title: '选择 DSH 插件包的保存位置',
      message: '选择 DSH 插件包的保存位置',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (selected.canceled || !selected.filePaths[0]) return { cancelled: true };
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || closingWindow) {
      throw new Error('选择保存位置期间工作区已变化');
    }
    const parentReal = await resolveSafeLocalDirectory(selected.filePaths[0], '保存位置必须是普通本地目录');
    const directory = path.join(parentReal, `StoneMark-DSH-${randomUUID().slice(0, 8)}`);
    await mkdir(directory);
    const ownedInfo = await lstat(directory);
    const ownedReal = await realpath(directory);
    const samePath = sameLocalPath(ownedReal, directory);
    if (!ownedInfo.isDirectory() || ownedInfo.isSymbolicLink() || !samePath) {
      throw new Error('无法安全创建 DSH 插件目录');
    }
    const server = handoffServer({ execPath: process.execPath, appRoot, workspaceId: owner, pipe: workspaceEndpoint(), dataDirectory: process.env.STONEMARK_DATA_DIR });
    const bundle = dshPluginBundle(server, applicationVersion());
    const writtenFiles: Array<{ file: string; dev: number; ino: number; bytes: Buffer }> = [];
    try {
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || closingWindow) {
        throw new Error('生成 DSH 插件期间工作区已变化');
      }
      const patchPath = path.join(directory, 'cordis.patch.yml');
      const patchBytes = Buffer.from(bundle.patch, 'utf8');
      await writeFile(patchPath, patchBytes, { flag: 'wx' });
      const patchInfo = await lstat(patchPath);
      writtenFiles.push({ file: patchPath, dev: patchInfo.dev, ino: patchInfo.ino, bytes: patchBytes });
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || closingWindow) {
        throw new Error('写入 DSH 插件期间工作区已变化');
      }
      const manifestPath = path.join(directory, 'package.json');
      const manifestBytes = Buffer.from(`${JSON.stringify(bundle.packageManifest, null, 2)}\n`, 'utf8');
      await writeFile(manifestPath, manifestBytes, { flag: 'wx' });
      const manifestInfo = await lstat(manifestPath);
      writtenFiles.push({ file: manifestPath, dev: manifestInfo.dev, ino: manifestInfo.ino, bytes: manifestBytes });
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || closingWindow) {
        throw new Error('完成 DSH 插件期间工作区已变化');
      }
      return { cancelled: false, workspaceId: owner, directory, packageName: bundle.packageManifest.name, version: bundle.packageManifest.version };
    } catch (error) {
      const current = await lstat(directory).catch(() => null);
      const currentReal = await realpath(directory).catch(() => null);
      const directoryMatches = current && current.dev === ownedInfo.dev && current.ino === ownedInfo.ino
        && current.isDirectory() && !current.isSymbolicLink() && currentReal
        && sameLocalPath(currentReal, directory);
      if (directoryMatches) {
        for (const item of writtenFiles) {
          const info = await lstat(item.file).catch(() => null);
          if (!info || !info.isFile() || info.isSymbolicLink() || info.dev !== item.dev || info.ino !== item.ino) continue;
          const real = await realpath(item.file).catch(() => null);
          const sameFilePath = Boolean(real && sameLocalPath(real, item.file));
          if (!sameFilePath) continue;
          const currentBytes = await readFile(item.file).catch(() => null);
          if (currentBytes && currentBytes.equals(item.bytes)) await unlink(item.file).catch(() => undefined);
        }
        const remaining = await readdir(directory).catch(() => ['?']);
        if (remaining.length === 0) await rmdir(directory).catch(() => undefined);
      }
      throw error;
    }
  });
  ipcMain.handle('d12:configuration', async (event, hostInput) => {
    senderIsShell(event);
    const host = feedbackHostSchema.parse(hostInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const saved = await getAIHostConfiguration(owner, host);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取宿主配置期间工作区已变化');
    const configuration = saved ?? defaultAIHostConfiguration(host);
    const discovery = await discoverHostCommand(configuration);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('检测宿主命令期间工作区已变化');
    return { workspaceId: owner, configuration: saved ?? configuration, discovery };
  });
  ipcMain.handle('d12:save-configuration', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ configuration: aiHostConfigurationPayloadSchema, expectedVersion: z.number().int().positive().nullable() }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const saved = await saveAIHostConfiguration(owner, parsed.configuration, parsed.expectedVersion);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('保存宿主配置期间工作区已变化');
    return saved;
  });
  ipcMain.handle('d12:start', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ batchId: idSchema, requestId: idSchema, previousRunId: idSchema.nullable().optional() }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const previousRunId = parsed.previousRunId ?? null;
    const runId = stableAIHostRunId(owner, parsed.requestId);
    const priorRequest = await getAIHostRun(owner, runId).catch(() => null);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('检查幂等运行期间工作区已变化');
    if (priorRequest) {
      if (priorRequest.requestId !== parsed.requestId || priorRequest.batchId !== parsed.batchId || priorRequest.previousRunId !== previousRunId) throw new Error('该请求标识已用于不同的宿主运行');
      return { workspaceId: owner, run: stateForAIHostRun(priorRequest).run, created: false };
    }
    const sourceDirectory = await handoffSourceDirectory(owner);
    const batch = await getPublishedBatch(owner, parsed.batchId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('准备宿主运行期间工作区已变化');
    if (batch.workspaceId !== owner || batch.batchId !== parsed.batchId) throw new Error('反馈批次不属于当前工作区');
    const host = batch.host;
    const savedConfiguration = await getAIHostConfiguration(owner, host);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取宿主配置期间工作区已变化');
    const configuration = savedConfiguration ?? defaultAIHostConfiguration(host);
    if (host === 'dsh' && (!configuration.provider || !configuration.model)) throw new Error('DSH 宿主需要先配置 provider 和 model');
    const { instruction } = await makeHandoffInstructions(owner, parsed.batchId, host, parsed.requestId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('生成宿主任务说明期间工作区已变化');
    let previous: AIHostRun | null = null;
    if (previousRunId) {
      previous = await getAIHostRun(owner, previousRunId).catch(() => null);
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取续接运行期间工作区已变化');
      if (!previous || !canResumeFrom(previous, { workspaceId: owner, batchId: parsed.batchId, host, sourceDirectory })) throw new Error('只能续接同工作区、批次、宿主和源目录的已结束会话');
    }
    const createdResult = await createAIHostRunOnce(owner, { requestId: parsed.requestId, batchId: parsed.batchId, host, sourceDirectory, previousRunId },
      async (id) => await getAIHostRun(owner, id).catch(() => null),
      async (payload) => await createAIHostRun(owner, aiHostRunCreateInputSchema.parse(payload)));
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('创建宿主运行期间工作区已变化');
    if (createdResult.run.claimRequestId !== parsed.requestId) throw new Error('宿主运行与本次批次领取请求标识不一致');
    if (!createdResult.created) return { workspaceId: owner, run: createdResult.run, created: false };
    if (closingWindow) {
      await persistAIHostUpdate(createdResult.run, { status: 'unknown', message: '应用关闭前宿主尚未启动，等待用户确认' }).catch(() => undefined);
      throw new Error('应用正在关闭，运行已保留为待确认状态');
    }
    const state = await aiHostRuntime.start(createdResult.run, true, async () => {
      assertAIHostLaunchAllowed(owner, runId);
      const discovery = await discoverHostCommand(configuration);
      assertAIHostLaunchAllowed(owner, runId);
      if (!discovery.available || !discovery.command) throw new Error(discovery.message || '未找到可用的 Agent 命令，请先安装对应 Agent 或前往「设置 → Agent 接入」手动配置与同步');
      const pipe = workspaceEndpoint();
      const mcpServer = handoffServer({ execPath: process.execPath, appRoot, workspaceId: owner, pipe, dataDirectory: process.env.STONEMARK_DATA_DIR });
      const mcpConfigPath = await writeAIHostMcpConfiguration(owner, createdResult.run, mcpServer);
      assertAIHostLaunchAllowed(owner, runId);
      const env = { ...process.env, ...(discovery.environment ?? {}), STONEMARK_WORKSPACE_ID: owner, STONEMARK_PIPE: pipe, ...(process.env.STONEMARK_DATA_DIR ? { STONEMARK_DATA_DIR: process.env.STONEMARK_DATA_DIR } : {}) };
      assertAIHostLaunchAllowed(owner, runId);
      return launchAIHost({ host, command: discovery.command, args: discovery.args, cwd: sourceDirectory, env, instruction, mcpConfigPath, mcpServer, previousSessionId: previous?.sessionId ?? null, provider: configuration.provider, model: configuration.model, onApproval: (approval) => { void aiHostRuntime.setApproval(runId, approval).catch(() => undefined); } });
    });
    return { workspaceId: owner, run: state, created: true };
  });
  ipcMain.handle('d12:list', async (event, input = {}) => {
    senderIsShell(event);
    const parsed = z.object({ batchId: idSchema.optional(), offset: z.number().int().nonnegative().default(0) }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const page = await listAIHostRuns(owner, parsed.offset, parsed.batchId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取宿主运行列表期间工作区已变化');
    return { workspaceId: owner, ...page, items: page.items.map((run) => stateForAIHostRun(run).run) };
  });
  ipcMain.handle('d12:get', async (event, runInput) => {
    senderIsShell(event);
    const runId = idSchema.parse(runInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const run = await getAIHostRun(owner, runId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取宿主运行期间工作区已变化');
    if (run.workspaceId !== owner) throw new Error('宿主运行不属于当前工作区');
    return stateForAIHostRun(run);
  });
  ipcMain.handle('d12:stop', async (event, runInput) => {
    senderIsShell(event);
    const runId = idSchema.parse(runInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const owned = aiHostRuntime.ownedState(runId);
    if (!owned || owned.workspaceId !== owner) throw new Error('当前应用没有拥有该宿主进程');
    const state = await aiHostRuntime.stop(runId);
    if (!state) throw new Error('当前应用没有拥有该宿主进程');
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== state.workspaceId) throw new Error('停止宿主运行期间工作区已变化');
    return stateForAIHostRun(state);
  });
  ipcMain.handle('d12:approval', async (event, input) => {
    senderIsShell(event);
    const parsed = z.object({ runId: idSchema, approvalId: idSchema, decision: z.enum(['allow', 'deny', 'cancel']) }).strict().parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const run = await getAIHostRun(owner, parsed.runId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('读取权限请求期间工作区已变化');
    if (run.workspaceId !== owner) throw new Error('权限请求不属于当前工作区');
    const state = await aiHostRuntime.respondApproval(parsed.runId, parsed.approvalId, parsed.decision);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== state.workspaceId) throw new Error('处理权限请求期间工作区已变化');
    return stateForAIHostRun(state);
  });
  ipcMain.handle('d12:confirm-exit', async (event, runInput) => {
    senderIsShell(event);
    const runId = idSchema.parse(runInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const run = await getAIHostRun(owner, runId);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('确认宿主结束期间工作区已变化');
    if (run.workspaceId !== owner || !['unknown', 'starting', 'running', 'waitingApproval', 'stopping'].includes(run.status)
      || !aiHostRuntime.beginExternalExitConfirmation(runId)) {
      throw new Error('只能确认未由当前应用实例拥有的未完成运行');
    }
    try {
      const finished = await confirmAIHostRunExit(owner, aiHostRunConfirmExitInputSchema.parse({ runId, expectedVersion: run.version, status: 'failed', message: '用户已确认外部宿主结束', exitCode: null }));
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('确认宿主结束期间工作区已变化');
      return stateForAIHostRun(finished);
    } finally {
      aiHostRuntime.finishExternalExitConfirmation(runId);
    }
  });
  ipcMain.handle('d07:begin', async (event, mode, reviewId) => { senderIsShell(event); if (!['annotate','quick','relocate'].includes(mode)) throw new Error('标注模式无效'); return beginReviewCapture(mode, false, typeof reviewId==='string'?reviewId:undefined); });
  ipcMain.handle('d07:open-draft', async (event, reviewId) => {
    senderIsShell(event); if(typeof reviewId!=='string')throw new Error('草稿标识无效');
    if(reviewCaptureBusy||reviewCapture)throw new Error('请先结束当前评审编辑');
    const owner=requireWorkspaceId(workspace.workspaceId); reviewCaptureBusy=true;
    const pausedRecording=recordingRuntime.pause('annotation');
    let editorCreated=false;
    try {
      const draft=await getReviewDraft(owner,reviewId);
      if(workspace.kind!=='workspace'||workspace.workspaceId!==owner)throw new Error('打开草稿期间工作区已变化');
      const bytes=Buffer.from(await getWorkspaceEvidenceObject(owner,draft.evidence.screenshot??draft.evidence.evidenceId));
      if(workspace.kind!=='workspace'||workspace.workspaceId!==owner)throw new Error('读取草稿截图期间工作区已变化');
      const dim=pngDimensions(bytes); if(bytes.length>8*1024*1024)throw new Error('草稿截图超过 8 MiB');
      const image=nativeImage.createFromBuffer(bytes); if(image.isEmpty())throw new Error('草稿截图无法读取');
      if(workspace.kind!=='workspace'||workspace.workspaceId!==owner)throw new Error('打开草稿期间工作区已变化');
      const editorId=randomUUID();
      reviewCapture={editorId,mode:'edit',workspaceId:owner,reviewId:draft.reviewId,evidence:draft.evidence,capturedEvidence:draft.evidence,image:bytes,width:dim.width,height:dim.height,candidates:[],attachments:new Map(),existingAttachments:new Map(draft.attachments.map(a=>[a.evidenceId,{fileName:a.fileName,sizeBytes:a.sizeBytes}])),expectedVersion:draft.version,sourceUrl:mainView?.webContents.getURL(),sourceFrame:mainView?.webContents.mainFrame,draft,resumeRecordingAfter:pausedRecording};
      editorCreated=true;
      return {editorId,mode:'edit',evidence:draft.evidence,captureEvidence:draft.evidence,image:{dataUrl:`data:image/png;base64,${bytes.toString('base64')}`,width:dim.width,height:dim.height},candidates:[],draft,restoreFocus:true};
    } finally {if(pausedRecording&&!editorCreated)recordingRuntime.resumeAfterAnnotation(true);reviewCaptureBusy=false;}
  });
  ipcMain.handle('d07:list', async (event, offset=0) => { senderIsShell(event); const owner=requireWorkspaceId(workspace.workspaceId),result=await listReviewDrafts(owner,Number.isSafeInteger(offset)&&offset>=0?offset:0); if(workspace.kind!=='workspace'||workspace.workspaceId!==owner)throw new Error('读取草稿期间工作区已变化'); return result; });
  ipcMain.handle('d07:save', async (event, input) => {
    senderIsShell(event); const s=reviewCapture;
    if(!input||typeof input!=='object'||Array.isArray(input)||!s||input.editorId!==s.editorId||workspace.kind!=='workspace'||workspace.workspaceId!==s.workspaceId) throw new Error('评审编辑会话无效');
    if(Object.keys(input).some(k=>!['editorId','fields','selection','imageDataUrl','attachmentIds','continueAnnotating'].includes(k)))throw new Error('保存字段无效');
    const continueAnnotating=shouldContinueReviewCapture(s.mode,input.continueAnnotating);
    if(s.sourceUrl&&(mainView?.webContents.getURL()!==s.sourceUrl||mainView?.webContents.mainFrame!==s.sourceFrame))throw new Error('编辑期间页面已变化，请重新确认定位');
    const fields=reviewDraftFieldsSchema.parse(input.fields), selection=parseReviewSelection(input.selection,s.mode==='edit'||s.mode==='relocate'||s.mode==='quick');
    let target=targetFromSelection(selection,s.candidates,s.capturedEvidence.viewport.width,s.capturedEvidence.viewport.height,s.capturedEvidence.scroll);
    if(s.mode==='quick'&&selection===undefined)target={kind:'screenshot'};
    if(s.mode==='edit'&&selection===undefined)target=s.evidence.target;
    if(s.mode==='relocate'&&!target)throw new Error('重新定位时必须确认新目标');
    let imageBytes=s.image, evidence:import('../contracts/index.js').Evidence={...s.evidence,target:target??s.evidence.target,screenshot:s.evidence.screenshot??s.evidence.evidenceId};
    if(input.imageDataUrl!==undefined) { if(typeof input.imageDataUrl!=='string')throw new Error('截图格式无效'); const m=/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(input.imageDataUrl); if(!m||m[1].length>Math.ceil(8*1024*1024*4/3))throw new Error('截图必须是 8 MiB 以内的 PNG'); imageBytes=Buffer.from(m[1],'base64'); if(imageBytes.length>8*1024*1024)throw new Error('截图超过 8 MiB'); const dim=pngDimensions(imageBytes); if(dim.width!==s.width||dim.height!==s.height)throw new Error('编辑截图尺寸必须与取证画面一致'); const decoded=nativeImage.createFromBuffer(imageBytes); if(decoded.isEmpty())throw new Error('截图 PNG 数据无效'); }
    if(imageBytes!==s.image&&s.mode!=='relocate') { const screenshot=`证据-${(await import('node:crypto')).randomUUID()}`; evidence=s.reviewId?{...evidence,screenshot}:{...evidence,evidenceId:screenshot,screenshot}; }
    const refs=input.attachmentIds??[]; if(!Array.isArray(refs)||refs.length>100||refs.some((id:unknown)=>typeof id!=='string'||(!s.attachments.has(id)&&!s.existingAttachments.has(id))))throw new Error('附件不属于当前编辑草稿');
    const attachments=[...refs.map((id:string)=>{const a=s.attachments.get(id),old=s.existingAttachments.get(id); return a?{evidenceId:id,fileName:a.fileName,sizeBytes:a.bytes.length}:{evidenceId:id,fileName:old!.fileName,sizeBytes:old!.sizeBytes};})];
    for(const id of refs){const a=s.attachments.get(id); if(a){await saveWorkspaceEvidenceObject(s.workspaceId,id,new Uint8Array(a.bytes)); if(reviewCapture!==s||workspace.kind!=='workspace'||workspace.workspaceId!==s.workspaceId)throw new Error('保存附件期间工作区已变化');}}
    if(s.mode!=='relocate'){await saveWorkspaceEvidenceObject(s.workspaceId,evidence.screenshot!,imageBytes); if(reviewCapture!==s||workspace.kind!=='workspace'||workspace.workspaceId!==s.workspaceId)throw new Error('保存截图期间工作区已变化');}
    let relocation=s.draft?.relocation;
    if(s.mode==='relocate'){
      const st=stateForCurrentPage(); if(!st||st.workspaceId!==s.workspaceId||st.revisionId!==s.capturedEvidence.revisionId||st.pagePath!==s.capturedEvidence.path)throw new Error('重新定位页面已变化，请重新取证');
      relocation={revisionId:st.revisionId,...(st.pageId?{pageId:st.pageId}:{}),path:st.pagePath!,...(st.scenarioId?{scenarioId:st.scenarioId}:{}),target:target!,confirmedAt:new Date().toISOString()};
      evidence=s.evidence;
    }
    const payload:ReviewDraftPayload={reviewId:s.reviewId??`问题-${(await import('node:crypto')).randomUUID()}`,evidence,fields,attachments,...(relocation?{relocation}:{})};
    if(reviewCapture!==s||workspace.kind!=='workspace'||workspace.workspaceId!==s.workspaceId)throw new Error('保存期间编辑工作区已变化');
    const saved=await saveReviewDraft(s.workspaceId,payload,s.expectedVersion);
    if(reviewCapture!==s||workspace.kind!=='workspace'||workspace.workspaceId!==s.workspaceId)throw new Error('保存期间编辑工作区已变化');
    advanceReviewCaptureAfterSave(s,saved,imageBytes,continueAnnotating);
    if(s.mode==='annotate'||s.mode==='quick')recordingRuntime.associateEvidence(s.capturedEvidence.pageId??null,saved.evidence.evidenceId);
    return saved;
  });
  ipcMain.handle('d07:delete', async (event, input) => {
    senderIsShell(event);
    const parsed = deleteReviewDraftsInputSchema.parse(input);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const result = await deleteReviewDrafts(owner, parsed.reviewIds);
    if (reviewCapture && reviewCapture.workspaceId === owner && reviewCapture.reviewId && result.deletedIds.includes(reviewCapture.reviewId)) {
      if (reviewCapture.mode === 'edit' || reviewCapture.mode === 'relocate') {
        const capture = reviewCapture;
        reviewCapture = null;
        recordingRuntime.resumeAfterAnnotation(capture.resumeRecordingAfter);
      } else {
        reviewCapture.reviewId = undefined;
        reviewCapture.expectedVersion = null;
        reviewCapture.draft = undefined;
        reviewCapture.evidence = { ...reviewCapture.capturedEvidence, evidenceId: `现场-${randomUUID()}` };
        reviewCapture.attachments.clear();
        reviewCapture.existingAttachments.clear();
      }
    }
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner) throw new Error('删除草稿期间工作区已变化');
    return result;
  });
  ipcMain.handle('d07:attach', async (event, editorId) => {
    senderIsShell(event); const s=reviewCapture; if(!s||s.editorId!==editorId||workspace.workspaceId!==s.workspaceId)throw new Error('评审编辑会话无效');
    if(s.attachments.size>=20||[...s.attachments.values()].reduce((n,a)=>n+a.bytes.length,0)>=24*1024*1024)throw new Error('本次可暂存附件数量或总大小已达上限');
    const r=await dialog.showOpenDialog(windowRef,{title:'选择附件',message:'选择附件',properties:['openFile']}); if(r.canceled||!r.filePaths[0])return null; if(reviewCapture!==s||workspace.workspaceId!==s.workspaceId)throw new Error('选择附件期间工作区已变化');
    const handle=await openFile(r.filePaths[0],'r'); let bytes:Buffer;
    try {const st=await handle.stat(); if(!st.isFile()||st.size>8*1024*1024)throw new Error('附件必须是 8 MiB 以内的普通文件'); bytes=await handle.readFile(); if(bytes.length!==st.size||bytes.length>8*1024*1024)throw new Error('附件读取期间大小发生变化');} finally {await handle.close();}
    if([...s.attachments.values()].reduce((n,a)=>n+a.bytes.length,0)+bytes.length>24*1024*1024)throw new Error('本次附件总大小超过 24 MiB');
    if(reviewCapture!==s||workspace.workspaceId!==s.workspaceId)throw new Error('读取附件期间工作区已变化'); const evidenceId=`附件-${(await import('node:crypto')).randomUUID()}`,fileName=path.basename(r.filePaths[0]); s.attachments.set(evidenceId,{fileName,bytes}); return {evidenceId,fileName,sizeBytes:bytes.length};
  });
  ipcMain.handle('d07:save-attachment', async (event, editorId,evidenceId) => {
    senderIsShell(event);
    const s=reviewCapture;
    if(!s||s.editorId!==editorId||!s.reviewId||workspace.workspaceId!==s.workspaceId)return false;
    const meta=s.existingAttachments.get(evidenceId);
    if(!meta)throw new Error('附件尚未关联到当前草稿');
    const a=s.attachments.get(evidenceId);
    const bytes=a?.bytes??Buffer.from(await getWorkspaceEvidenceObject(s.workspaceId,evidenceId));
    if(reviewCapture!==s||workspace.kind!=='workspace'||workspace.workspaceId!==s.workspaceId)return false;
    const r=await dialog.showSaveDialog(windowRef,{title:'保存附件',message:'保存附件',defaultPath:meta.fileName});
    if(r.canceled||!r.filePath)return false;
    const existing=await lstat(r.filePath).catch((error)=>((error as NodeJS.ErrnoException).code==='ENOENT'?null:Promise.reject(error)));
    if(existing&&(!existing.isFile()||existing.isSymbolicLink()))throw new Error('所选保存目标不是普通文件');
    const temporary=`${r.filePath}.${process.pid}.${randomUUID().slice(0,8)}.tmp`;
    await writeFile(temporary,bytes,{flag:'wx',mode:0o600});
    try { await rename(temporary,r.filePath); }
    catch(error) { await unlink(temporary).catch(()=>undefined); throw error; }
    return true;
  });
  ipcMain.handle('d07:locate', async (event, reviewId) => {
    senderIsShell(event); if(typeof reviewId!=='string'||workspace.kind!=='workspace')throw new Error('草稿标识无效');
    const requestedWorkspace=workspace.workspaceId,draft=await getReviewDraft(requestedWorkspace,reviewId); if(workspace.kind!=='workspace'||workspace.workspaceId!==requestedWorkspace)return {status:'unsupported'};
    const state=stateForCurrentPage(); if(!state||!mainView?.getVisible())return {status:'unsupported'};
    const relocation=draft.relocation, target=relocation?.target??draft.evidence.target;
    const wantedPageId=relocation?.pageId??draft.evidence.pageId,wantedPath=relocation?.path??draft.evidence.path;
    const samePage=state.workspaceId===requestedWorkspace&&(wantedPageId?state.pageId===wantedPageId:state.pagePath===wantedPath);
    if(!samePage)return {status:'different-page',...(wantedPageId?{pageId:wantedPageId}:{}),path:wantedPath};
    if(!target?.stonemarkId&&!target?.name&&!target?.text)return {status:'unsupported'};
    const view=mainView,url=view.webContents.getURL();
    const result=await view.webContents.executeJavaScriptInIsolatedWorld(999,[{code:locatorScript(target)}],true);
    if(mainView!==view||view.webContents.isDestroyed()||view.webContents.getURL()!==url||!view.getVisible())return {status:'unsupported'};
    return {status:result,pageId:wantedPageId,path:wantedPath};
  });
  ipcMain.handle('d07:end', (event, editorId) => { senderIsShell(event); const capture=reviewCapture; if (capture && capture.editorId===editorId) { reviewCapture=null; recordingRuntime.resumeAfterAnnotation(capture.resumeRecordingAfter); } return true; });
  ipcMain.handle('d05:verify-canvas-state', (event) => {
    senderIsShell(event);
    const viewAlive = Boolean(mainView && !mainView.webContents.isDestroyed());
    const relBounds = viewAlive ? mainView.getBounds() : null;
    const clipBounds = canvasClipView ? canvasClipView.getBounds() : null;
    const viewRect = relBounds
      ? (clipBounds
        ? { x: clipBounds.x + relBounds.x, y: clipBounds.y + relBounds.y, width: relBounds.width, height: relBounds.height }
        : { x: relBounds.x, y: relBounds.y, width: relBounds.width, height: relBounds.height })
      : null;
    return {
      windowVisible: Boolean(windowRef && !windowRef.isDestroyed() && windowRef.isVisible()),
      windowMinimized: Boolean(windowRef && !windowRef.isDestroyed() && windowRef.isMinimized()),
      requestedRect: requestedCanvasBounds ? { ...requestedCanvasBounds } : null,
      clipRect: clipBounds ? { x: clipBounds.x, y: clipBounds.y, width: clipBounds.width, height: clipBounds.height } : null,
      artboardRect: viewportState.artboardRect
        ? { ...viewportState.artboardRect }
        : (relBounds ? { x: relBounds.x, y: relBounds.y, width: relBounds.width, height: relBounds.height } : null),
      cropOffset: { x: currentCropOffsetX, y: currentCropOffsetY },
      viewRect,
      viewVisible: Boolean(viewAlive && mainView.getVisible()),
      loading: Boolean(viewAlive && mainView.webContents.isLoading()),
      activePageId: previewState?.pageId ?? null,
      webContentsId: viewAlive ? mainView.webContents.id : null,
      url: viewAlive ? diagnosticPreviewUrl(mainView.webContents.getURL()) : null,
      focused: Boolean(viewAlive && mainView.webContents.isFocused()),
      windowFocused: Boolean(windowRef && !windowRef.isDestroyed() && windowRef.isFocused()),
      displayScale: viewportState.displayScale,
      zoomFactor: viewAlive ? mainView.webContents.getZoomFactor() : null,
      isCustomZoom: Boolean(viewportState.isCustomZoom),
      pan: { x: workbenchPanX, y: workbenchPanY },
      handMode: workbenchHandMode,
    };
  });
  if (d03Check) ipcMain.handle('d05:verify-narrow-window', (event, mode) => {
    senderIsShell(event);
    if (mode !== 'wide' && mode !== 'narrow') throw new Error('测试窗口尺寸参数无效');
    if (!windowRef || windowRef.isDestroyed()) throw new Error('测试窗口已关闭');
    if (windowRef.isMaximized()) windowRef.unmaximize();
    const size = mode === 'wide' ? { width: 1100, height: 690 } : { width: 760, height: 620 };
    windowRef.setContentSize(size.width, size.height);
    return windowRef.getContentBounds();
  });
  ipcMain.handle('d05:set-bounds', (event, rect) => { senderIsShell(event); canvasBoundsReported = true; if (rect === null) requestedCanvasBounds = null; else { if (!rect || !['x','y','width','height'].every((key) => Number.isSafeInteger(rect[key])) || rect.width <= 0 || rect.height <= 0) throw new Error('画布区域无效'); requestedCanvasBounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; } setBounds(); return true; });
  ipcMain.handle('d05:set-product-surface', (event, surface) => {
    senderIsShell(event);
    if (!['workbench', 'present', 'other'].includes(surface)) throw new Error('产品视图状态无效');
    if (!windowRef || windowRef.isDestroyed()) throw new Error('桌面窗口已关闭');
    const enteringPresent = surface === 'present' && productSurface !== 'present';
    if (surface === 'present' && !windowRef.isFullScreen()) {
      productEnteredFullscreen = true;
      windowRef.setFullScreen(true);
    } else if (surface !== 'present' && productEnteredFullscreen) {
      productEnteredFullscreen = false;
      windowRef.setFullScreen(false);
    }
    productSurface = surface;
    if (surface !== 'workbench' && (annotateAdjustActive || annotateAdjustDragScroll)) {
      annotateAdjustActive = false;
      annotateAdjustDragScroll = false;
      syncAnnotateAdjustModeView();
    }
    if (surface === 'present') {
      if (enteringPresent) {
        presentDisplayMode = resolveDefaultPresentDisplayMode(viewportPreference);
        presentOverlayLayout = { mode: 'collapsed' };
      }
      if (workbenchHandMode) applyCanvasHandMode(false);
      else configureCanvasInputView();
      ensurePresentOverlayView();
      publishPresentOverlayState();
      setBounds();
      updatePresentOverlayBounds();
    } else {
      disposePresentOverlayView();
      configureCanvasInputView();
      setBounds();
    }
    return true;
  });
  ipcMain.handle('d05:present-overlay-sync', (event, rawPayload) => {
    senderIsShell(event);
    if (!rawPayload || typeof rawPayload !== 'object') return { displayMode: presentDisplayMode };
    const input = rawPayload as Record<string, unknown>;
    const pages = Array.isArray(input.pages)
      ? input.pages.slice(0, 500).map((item) => {
        const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
        return {
          pageId: typeof record.pageId === 'string' ? record.pageId : '',
          name: typeof record.name === 'string' ? record.name : '',
          ...(typeof record.path === 'string' ? { path: record.path } : {}),
          ...(typeof record.moduleName === 'string' ? { moduleName: record.moduleName } : {}),
        };
      }).filter((item) => item.pageId)
      : [];
    const theme = input.theme === 'dark' ? 'dark' : (input.theme === 'light' ? 'light' : undefined);
    const locale = input.locale === 'en-US' ? 'en-US' : (input.locale === 'zh-CN' ? 'zh-CN' : undefined);
    presentOverlaySyncPayload = {
      visible: input.visible !== false,
      ...(theme ? { theme } : {}),
      ...(locale ? { locale } : {}),
      pages,
      currentPageId: typeof input.currentPageId === 'string' ? input.currentPageId : '',
    };
    if (productSurface === 'present') {
      ensurePresentOverlayView();
      publishPresentOverlayState();
      updatePresentOverlayBounds();
    }
    return {
      displayMode: presentDisplayMode,
      canToggleDisplayMode: supportsPresentDeviceToggle(viewportPreference),
    };
  });
  ipcMain.handle('d05:present-overlay-ready', (event) => {
    if (!presentOverlayView || presentOverlayView.webContents.isDestroyed() || event.sender !== presentOverlayView.webContents) {
      throw new Error('仅允许演示悬浮控制栏读取初始状态');
    }
    return buildPresentOverlayStatePacket();
  });
  ipcMain.on('d05:present-overlay-layout', (event, rawLayout) => {
    if (!presentOverlayView || presentOverlayView.webContents.isDestroyed() || event.sender !== presentOverlayView.webContents) return;
    if (!rawLayout || typeof rawLayout !== 'object') return;
    const input = rawLayout as Record<string, unknown>;
    const mode = input.mode;
    if (mode !== 'collapsed' && mode !== 'expanded' && mode !== 'directory') return;
    const width = typeof input.width === 'number' && Number.isFinite(input.width) ? input.width : undefined;
    const height = typeof input.height === 'number' && Number.isFinite(input.height) ? input.height : undefined;
    presentOverlayLayout = {
      mode: mode as PresentOverlayMode,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
    updatePresentOverlayBounds();
  });
  ipcMain.handle('d05:present-overlay-action', (event, rawAction) => {
    if (!presentOverlayView || presentOverlayView.webContents.isDestroyed() || event.sender !== presentOverlayView.webContents) {
      throw new Error('仅允许演示悬浮控制栏触发控制动作');
    }
    if (productSurface !== 'present' || !rawAction || typeof rawAction !== 'object') return false;
    const action = rawAction as Record<string, unknown>;
    const type = action.type;
    if (type === 'toggle-display-mode') {
      presentDisplayMode = presentDisplayMode === 'device' ? 'fill' : 'device';
      if (mainView && !mainView.webContents.isDestroyed()) {
        (mainView as WebContentsView & { d06Key?: string }).d06Key = undefined;
      }
      setBounds();
      publishPresentOverlayState();
      if (windowRef && !windowRef.isDestroyed()) {
        windowRef.webContents.send('d05:present-overlay-action', {
          type: 'display-mode-changed',
          displayMode: presentDisplayMode,
        });
      }
      return true;
    }
    if (!windowRef || windowRef.isDestroyed()) return false;
    if (type === 'prev' || type === 'next' || type === 'annotate' || type === 'exit') {
      windowRef.webContents.send('d05:present-overlay-action', { type });
      return true;
    }
    if (type === 'open-page' && typeof action.pageId === 'string' && action.pageId) {
      windowRef.webContents.send('d05:present-overlay-action', { type: 'open-page', pageId: action.pageId });
      return true;
    }
    return false;
  });
  ipcMain.handle('d05:show-context-menu', async (event, rawItems, rawAnchor) => {
    senderIsShell(event);
    if (!windowRef || windowRef.isDestroyed()) return null;
    const items = z.array(contextMenuItemSchema).max(64).parse(rawItems);
    const anchor = contextMenuAnchorSchema.parse(rawAnchor);
    if (items.length === 0) return null;
    return await new Promise<string | null>((resolve) => {
      let settled = false;
      let selectedId: string | null = null;
      const finish = (value: string | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const template: Electron.MenuItemConstructorOptions[] = items.map((item) => {
        if (item.type === 'separator') return { type: 'separator' };
        const type = item.type ?? 'normal';
        return {
          label: item.label!,
          type,
          enabled: item.enabled !== false,
          ...(type === 'checkbox' || type === 'radio' ? { checked: Boolean(item.checked) } : {}),
          ...(item.sublabel ? { sublabel: item.sublabel } : {}),
          click: () => {
            selectedId = item.id!;
            finish(selectedId);
          },
        };
      });
      const menu = Menu.buildFromTemplate(template);
      const popupOptions: Electron.PopupOptions = {
        window: windowRef,
        callback: () => {
          setImmediate(() => finish(selectedId));
        },
      };
      if (anchor) {
        const bounds = windowRef.getContentBounds();
        popupOptions.x = Math.max(0, Math.min(Math.max(0, bounds.width), Math.round(anchor.x)));
        popupOptions.y = Math.max(0, Math.min(Math.max(0, bounds.height), Math.round(anchor.y)));
      }
      menu.popup(popupOptions);
    });
  });
  ipcMain.handle('d06:set-viewport', async (event, input, expectedWorkspaceId) => {
    senderIsShell(event);
    assertNoActiveRecording('更改视口');
    const owner = resolveExpectedWorkspaceOwner(workspace, expectedWorkspaceId);
    const next = validateViewport(input);
    if (productSurface === 'present') return viewportState;
    const previous = workspaceSettingsState.viewportPreference;
    const previousState = viewportState;
    const previousZoomScale = workbenchZoomScale;
    const previousPanX = workbenchPanX;
    const previousPanY = workbenchPanY;
    const generation = workspaceGeneration;
    workspaceSettingsState.setViewportPreference(next);
    viewportPreference = next;
    resetCanvasTransform(false);
    setBounds();
    const view = mainView;
    try {
      if (view && !view.webContents.isDestroyed() && view.getVisible()) await viewportQueue;
      else viewportState = next.mode === 'responsive'
        ? { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: workbenchHandMode }
        : { mode: next.mode, width: next.width!, height: next.height!, zoom: next.zoom, displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: workbenchHandMode };
      if (!view || view.webContents.isDestroyed() || !view.getVisible()) publishViewportState(true);
      if (workspaceGeneration !== generation || (owner && (workspace.kind !== 'workspace' || workspace.workspaceId !== owner))) throw new Error('应用视口期间工作区已变化');
      if (owner) await saveViewportPreference(owner, next, generation);
      return viewportState;
    } catch (error) {
      if (workspaceGeneration === generation && (!owner || (workspace.kind === 'workspace' && workspace.workspaceId === owner)) && viewportPreference === next) {
        workspaceSettingsState.setViewportPreference(previous);
        viewportPreference = previous;
        viewportState = previousState;
        workbenchZoomScale = previousZoomScale;
        workbenchPanX = previousPanX;
        workbenchPanY = previousPanY;
        setBounds();
      }
      throw error;
    }
  });
  ipcMain.handle('d06:viewport', (event) => { senderIsShell(event); return viewportState; });
  ipcMain.handle('d06:canvas-wheel-zoom', (event, input) => { senderIsShell(event); return applyCanvasWheelZoom(input, false); });
  ipcMain.handle('d06:canvas-zoom-step', (event, action) => { senderIsShell(event); return applyCanvasZoomStep(action); });
  ipcMain.handle('d06:canvas-pan', (event, input) => { senderIsShell(event); return applyCanvasPan(input); });
  ipcMain.handle('d06:canvas-hand-mode', (event, enabled) => { senderIsShell(event); return applyCanvasHandMode(enabled); });
  ipcMain.handle('d06:set-annotate-adjust-mode', (event, input) => { senderIsShell(event); return applyAnnotateAdjustMode(input); });
  ipcMain.handle('d06:canvas-restore-transform', (event, input) => { senderIsShell(event); return applyCanvasRestoreTransform(input); });
  ipcMain.on('d06:annotate-adjust-key', (event, rawInput) => {
    if (!annotateAdjustActive || !mainView || mainView.webContents.isDestroyed() || !windowRef || windowRef.isDestroyed()) return;
    if (event.sender !== mainView.webContents || event.senderFrame !== mainView.webContents.mainFrame) return;
    if (!rawInput || typeof rawInput !== 'object') return;
    const code = (rawInput as Record<string, unknown>).code;
    if (code !== 'Enter' && code !== 'Escape') return;
    windowRef.webContents.send('d06:annotate-adjust-key', { code });
  });
  ipcMain.on('d06:preview-wheel-zoom', (event, input) => {
    if (!mainView || mainView.webContents.isDestroyed() || event.sender !== mainView.webContents) return;
    applyCanvasWheelZoom(input, true);
  });
  ipcMain.on('d06:preview-pan', (event, input) => {
    if (!mainView || mainView.webContents.isDestroyed() || event.sender !== mainView.webContents) return;
    applyCanvasPan(input);
  });
  ipcMain.on('d06:preview-input', (event) => { if (!mainView || event.sender !== mainView.webContents || event.senderFrame !== mainView.webContents.mainFrame) return; if (!previewHasUnsavedInput) { previewHasUnsavedInput = true; syncPreviewState(); } });
  ipcMain.on('d05:present-key', (event, rawInput) => {
    if (productSurface !== 'present' || !mainView || mainView.webContents.isDestroyed() || !windowRef || windowRef.isDestroyed()) return;
    if (event.sender !== mainView.webContents || event.senderFrame !== mainView.webContents.mainFrame) return;
    if (!rawInput || typeof rawInput !== 'object') return;
    const input = rawInput as Record<string, unknown>;
    const code = input.code;
    if (code !== 'ArrowLeft' && code !== 'ArrowRight' && code !== 'Space' && code !== 'PageUp' && code !== 'PageDown') return;
    const shiftKey = Boolean(input.shiftKey);
    const key = code === 'Space' ? 'Space' : code;
    const direction = code === 'ArrowLeft' || code === 'PageUp' || (code === 'Space' && shiftKey) ? 'prev' : 'next';
    windowRef.webContents.send('d05:product-preview-signal', {
      type: 'present-key',
      key,
      code,
      shiftKey,
      direction,
    });
  });
  ipcMain.on('d05:workbench-key', (event, rawInput) => {
    if (
      productSurface !== 'workbench'
      || annotateAdjustActive
      || recordingIsActive()
      || recordingStartBusy
      || !mainView
      || mainView.webContents.isDestroyed()
      || !windowRef
      || windowRef.isDestroyed()
    ) return;
    if (event.sender !== mainView.webContents || event.senderFrame !== mainView.webContents.mainFrame) return;
    if (!rawInput || typeof rawInput !== 'object') return;
    const input = rawInput as Record<string, unknown>;
    const code = input.code;
    if (code !== 'ArrowLeft' && code !== 'ArrowRight') return;
    const direction = code === 'ArrowLeft' ? 'prev' : 'next';
    windowRef.webContents.send('d05:product-preview-signal', {
      type: 'workbench-key',
      key: code,
      code,
      direction,
    });
  });
  ipcMain.on('d09:preview-event', (event, input) => { queueRecordingEvent(event, input); });
  ipcMain.handle('d05:preview-state', (event) => { senderIsShell(event); return previewState; });
  ipcMain.handle('d05:navigate', (event, direction) => { senderIsShell(event); if (!mainView || mainView.webContents.isDestroyed() || (direction !== 'back' && direction !== 'forward')) return false; const history = mainView.webContents.navigationHistory; if (direction === 'back' ? !history.canGoBack() : !history.canGoForward()) return false; direction === 'back' ? history.goBack() : history.goForward(); return true; });
  ipcMain.handle('d05:focus-canvas', (event) => { senderIsShell(event); if (!mainView || mainView.webContents.isDestroyed() || !mainView.getVisible()) return false; mainView.webContents.focus(); return true; });
  ipcMain.handle('d05:open-page', async (event, workspaceId, revisionId, scenarioId, pageId) => {
    senderIsShell(event);
    if (typeof workspaceId !== 'string' || typeof pageId !== 'string') throw new Error('页面导航范围无效');
    if (workspaceId !== workspace.workspaceId || (workspace.kind !== 'workspace' && workspace.kind !== 'demo')) throw new Error('页面导航工作区无效');
    if (!activePreview || workspaceId !== activePreview.workspaceId || revisionId !== activePreview.revisionId || (scenarioId ?? null) !== activePreview.scenarioId) {
      if (workspace.kind === 'demo') { if (revisionId !== 'R17' && revisionId !== 'R18') throw new Error('修订参数无效'); await openMain(revisionId, typeof scenarioId === 'string' ? scenarioId : null, pageId); return true; }
      return openWorkspaceRevision(requireRevisionId(revisionId), typeof scenarioId === 'string' ? scenarioId : null, false, pageId);
    }
    const page = activePreview.project.modules.flatMap((module) => module.pages.map((item) => ({ ...item, path: projectPagePath(module.directory, item.path) }))).find((item) => item.id === pageId);
    if (!page) throw new Error('页面未登记');
    const encoded = page.path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
    const origin = activePreview.origin;
    const scenario = activePreview.scenarioId ? `?stonemarkScenario=${encodeURIComponent(activePreview.scenarioId)}` : '';
    if (!mainView || mainView.webContents.isDestroyed()) throw new Error('当前画布已关闭');
    const current = new URL(mainView.webContents.getURL());
    if (current.origin === origin && decodeURIComponent(current.pathname.replace(/^\//, '')) === page.path) return true;
    await mainView.webContents.loadURL(`${origin}/${encoded}${scenario}`); return true;
  });
  ipcMain.handle('d01:context', (event) => {
    senderIsShell(event);
    return { ...workspace, revisions: workspace.revisions.map((item) => item.revisionId), startupConnectionError };
  });
  ipcMain.handle('d15:service-status', async (event) => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    return await measureServiceStatus();
  });
  ipcMain.handle('d15:open-data-dir', async (event) => {
    senderIsShell(event);
    return await openDataDirectoryWithDeps();
  });
  ipcMain.handle('d15:open-service-log', async (event) => {
    senderIsShell(event);
    return await openServiceLogWithDeps();
  });
  ipcMain.handle('d15:restart-service', async (event): Promise<RestartWorkspaceServiceResult> => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    if (recordingIsActive() || recordingStartBusy) {
      return { ok: false, status: null, error: '录制进行中，请先停止录制再重启本地服务' };
    }
    if (restartServiceInFlight) return await restartServiceInFlight;
    const operation = restartWorkspaceServiceWithDeps({
      endpoint: workspaceEndpoint,
      requestStatus: requestServiceStatus,
      recoverStaleEndpoint: (options) => recoverStaleWorkspaceServiceEndpoint(options),
      ensureReady: ensureWorkspaceServiceReady,
      measureStatus: () => measureServiceStatus(),
      refreshWorkspaceContext: async () => {
        const previous = workspace;
        const previousGeneration = workspaceGeneration;
        const requestedWorkspaceId = previous.kind === 'workspace' ? previous.workspaceId : process.env.STONEMARK_WORKSPACE_ID;
        const fresh = await requestWorkspaceContext(requestedWorkspaceId);
        if (workspaceGeneration === previousGeneration && workspace === previous) {
          startupConnectionError = null;
          if (previous.kind === 'demo' && fresh.kind === 'workspace') {
            await replaceWorkspace(fresh);
            await rememberWorkspace(fresh);
          } else {
            const serviceInstanceChanged = previous.kind === 'workspace' && fresh.kind === 'workspace' && previous.instanceId !== fresh.instanceId;
            let recovery: NonNullable<typeof previewRecovery> | null = null;
            let recoveryIdentity: PreviewRecoverySessionIdentity | null = null;
            if (serviceInstanceChanged && mainView) {
              recoveryIdentity = previewRecoveryIdentity(mainView);
              const captured = previewRecoveryFromUrl(mainView, 'service-restarted');
              recovery = recoveryIdentity ? selectPreviewRecoveryForRetry({
                pending: previewRecovery,
                owner: previewRecoveryOwner,
                current: recoveryIdentity,
                captured,
              }) : captured;
            }
            workspace = fresh;
            if (recovery) {
              previewRecovery = recovery;
              previewRecoveryOwner = recoveryIdentity;
              publishPreviewRecovery(recovery);
            }
            if (fresh.kind === 'workspace') {
              await loadWorkspaceSettingsForOwner(fresh.workspaceId, previousGeneration).catch(() => undefined);
            }
          }
        }
        return { workspaceId: workspace.workspaceId };
      },
      notifyServiceReady: (workspaceId) => {
        if (windowRef && !windowRef.isDestroyed()) {
          windowRef.webContents.send('d05:product-preview-signal', {
            type: 'service-ready',
            ready: true,
            workspaceId,
          });
        }
      },
      log: logWorkspaceService,
    }).finally(() => {
      if (restartServiceInFlight === operation) restartServiceInFlight = null;
    });
    restartServiceInFlight = operation;
    return await operation;
  });
  ipcMain.handle('d15:theme-get', async (event) => { senderIsShellOrViewer(event); return await readThemePreference(); });
  ipcMain.handle('d15:theme-set', async (event, value) => {
    senderIsShell(event);
    const saved = await saveThemePreference(value);
    presentOverlayThemePreference = saved;
    if (productSurface === 'present') {
      if (presentOverlaySyncPayload) {
        presentOverlaySyncPayload = {
          ...presentOverlaySyncPayload,
          theme: resolveStartupTheme(saved, nativeTheme.shouldUseDarkColors),
        };
      }
      publishPresentOverlayState();
    }
    return saved;
  });
  ipcMain.handle('d15:locale-get', async (event) => { senderIsShellOrViewer(event); return await readLocalePreference(); });
  ipcMain.handle('d15:locale-set', async (event, value) => {
    senderIsShell(event);
    const saved = await saveLocalePreference(value);
    applyApplicationMenu(saved);
    broadcastLocaleChanged(saved);
    return saved;
  });
  ipcMain.handle('d15:app-prefs-get', async (event) => { senderIsShell(event); return await readAppPreferences(); });
  ipcMain.handle('d15:app-prefs-set', async (event, value) => {
    senderIsShell(event);
    const saved = await saveAppPreferences(value);
    if (updateManagerInstance) updateManagerInstance.syncPreferences(saved.update);
    if (workspace.kind === 'workspace' && workspaceSettingsState.cached?.workspaceId === workspace.workspaceId && !workspaceSettingsState.cached.settings.viewport && productSurface !== 'present' && !recordingIsActive() && !recordingStartBusy) {
      const next = validateViewport(saved.defaultViewport);
      workspaceSettingsState.setViewportPreference(next);
      viewportPreference = next;
      resetCanvasTransform(false);
      viewportState = next.mode === 'responsive'
        ? { mode: 'responsive', width: 0, height: 0, zoom: 'fit', displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: workbenchHandMode }
        : { mode: next.mode, width: next.width!, height: next.height!, zoom: next.zoom, displayScale: 1, isCustomZoom: false, panX: 0, panY: 0, isPanned: false, handMode: workbenchHandMode };
      setBounds();
      publishViewportState(true);
    }
    return saved;
  });
  const saveSettingsOptionsSchema = z.object({
    allowInactive: z.boolean().optional(),
  }).strict().optional();
  ipcMain.handle('d15:settings-get', async (event, rawWorkspaceId?: unknown) => {
    senderIsShell(event);
    if (rawWorkspaceId === undefined || rawWorkspaceId === null || rawWorkspaceId === '') {
      const owner = requireWorkspaceId(workspace.workspaceId);
      return await loadWorkspaceSettingsForOwner(owner);
    }
    const targetId = idSchema.parse(rawWorkspaceId);
    if (workspace.kind === 'workspace' && workspace.workspaceId === targetId) {
      return await loadWorkspaceSettingsForOwner(targetId);
    }
    const settings = await fetchWorkspaceSettings(targetId);
    if (settings.workspaceId !== targetId) throw new Error('工作区设置归属不匹配');
    return settings;
  });
  ipcMain.handle('d15:settings-save', async (event, input, expectedWorkspaceId, rawOptions) => {
    senderIsShell(event);
    const options = rawOptions === undefined || rawOptions === null
      ? undefined
      : saveSettingsOptionsSchema.parse(rawOptions);
    if (options?.allowInactive) {
      const targetId = idSchema.parse(expectedWorkspaceId);
      if (workspace.kind === 'workspace' && workspace.workspaceId === targetId) {
        return await saveWorkspaceSettingsForOwner(targetId, input, workspaceGeneration);
      }
      const parsedInput = saveWorkspaceSettingsInputSchema.parse(input);
      const saved = await persistWorkspaceSettings(targetId, parsedInput);
      if (saved.workspaceId !== targetId) throw new Error('保存后的工作区设置归属不匹配');
      return saved;
    }
    const owner = resolveExpectedWorkspaceOwner(workspace, expectedWorkspaceId);
    if (!owner) throw new Error('工作区设置需要已登记的真实工作区');
    const generation = workspaceGeneration;
    return await saveWorkspaceSettingsForOwner(owner, input, generation);
  });
  ipcMain.handle('d15:workspace-diagnostics', async (event) => {
    senderIsShell(event);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const generation = workspaceGeneration;
    const diagnostics = await getWorkspaceDiagnostics(owner);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation) throw new Error('读取工作区诊断期间工作区已变化');
    if (diagnostics.workspaceId !== owner) throw new Error('诊断信息归属不匹配');
    return diagnostics;
  });
  ipcMain.handle('d15:global-overview', async (event, rawOptions?: unknown): Promise<GlobalOverview & { serviceError?: string }> => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    let range: GlobalOverviewRangeInput | undefined;
    try {
      range = parseGlobalOverviewRangeInput(rawOptions);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    try {
      const overview = await getGlobalOverview(range);
      const enrichedProjects = await Promise.all(overview.projects.map(async (project) => {
        const recent = await readRecentProject(recentDirectory(), project.workspaceId);
        const fallbackName = (!project.name.trim() || (project.updatedAt === null && project.total === 0 && project.flowsTotal === 0))
          ? recent?.name?.trim()
          : undefined;
        return {
          ...project,
          name: fallbackName || project.name,
          lastOpenedAt: recent?.lastOpenedAt ?? project.lastOpenedAt,
        };
      }));
      enrichedProjects.sort(compareGlobalOverviewProjects);
      const parsedGeneratedAt = Date.parse(overview.generatedAt);
      const nowMs = Number.isFinite(parsedGeneratedAt) ? parsedGeneratedAt : Date.now();
      const projectsActive7d = enrichedProjects.filter((project) => isProjectActiveWithin7d(project, nowMs)).length;
      return {
        ...overview,
        summary: {
          ...overview.summary,
          projectsActive7d,
        },
        projects: enrichedProjects,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logWorkspaceService(`读取全局概览失败：${message}`);
      return {
        ...createEmptyGlobalOverview(),
        serviceError: message || '工作区服务暂时不可用',
      };
    }
  });
  ipcMain.handle('d15:global-issues', async (event, rawOptions = {}): Promise<GlobalIssuesResult> => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    return await aggregateGlobalIssues(buildGlobalViewsDeps(), rawOptions);
  });
  ipcMain.handle('d15:global-flows', async (event, rawOptions = {}): Promise<GlobalFlowsResult> => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    return await aggregateGlobalFlows(buildGlobalViewsDeps(), rawOptions);
  });
  ipcMain.handle('d15:global-deliveries', async (event, rawOptions = {}): Promise<GlobalDeliveriesResult> => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    return await aggregateGlobalDeliveries(buildGlobalViewsDeps(), rawOptions);
  });
  ipcMain.handle('d15:global-handoffs', async (event, rawOptions = {}): Promise<GlobalHandoffsResult> => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    return await aggregateGlobalHandoffs(buildGlobalViewsDeps(), rawOptions);
  });
  ipcMain.handle('d15:resolve-preview-defaults', async (event, rawInput) => {
    senderIsShell(event);
    const parsed = z.object({
      revisionId: z.string().regex(/^R[1-9][0-9]*$/),
      entryPageId: idSchema.nullable().optional(),
      scenarioId: idSchema.nullable().optional(),
    }).strict().parse(rawInput);
    const owner = requireWorkspaceId(workspace.workspaceId);
    const generation = workspaceGeneration;
    const [info, settings] = await Promise.all([
      requestRevisionInfo(owner, parsed.revisionId),
      loadWorkspaceSettingsForOwner(owner, generation),
    ]);
    if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation) throw new Error('解析预览默认值期间工作区已变化');
    if (info.revisionId !== parsed.revisionId) throw new Error('修订信息身份不匹配');
    const explicit: WorkspacePreviewExplicitSelection = {};
    if (Object.hasOwn(parsed, 'entryPageId')) explicit.entryPageId = parsed.entryPageId;
    if (Object.hasOwn(parsed, 'scenarioId')) explicit.scenarioId = parsed.scenarioId;
    const resolved = resolveOrdinaryPreviewDefaults(info.project, settings.settings, explicit);
    const appPrefs = await readAppPreferences();
    return { workspaceId: owner, revisionId: parsed.revisionId, ...resolved, viewport: settings.settings.viewport ?? validateViewport(appPrefs.defaultViewport) };
  });
  ipcMain.handle('d15:recover-preview', async (event, rawMode) => {
    senderIsShell(event);
    const mode = z.enum(['page', 'entry']).parse(rawMode);
    const recovery = previewRecovery;
    if (!recovery) throw new Error('没有可恢复的预览现场');
    const owner = requireWorkspaceId(recovery.workspaceId);
    if (!mainView || !previewRecoveryMatchesView(mainView)) throw new Error('恢复位置已过期，请先重新记录当前预览现场');
    const generation = workspaceGeneration;
    if (recordingIsActive() || recordingStartBusy) throw new Error('录制已保存为草稿，请先结束录制再恢复画布');
    const previousViewport = viewportPreference;
    const previousZoomScale = workbenchZoomScale;
    const previousPanX = workbenchPanX;
    const previousPanY = workbenchPanY;
    const appliedRecoveryViewport = { ...recovery.viewport };
    workspaceSettingsState.setViewportPreference(appliedRecoveryViewport);
    viewportPreference = workspaceSettingsState.viewportPreference;
    resetCanvasTransform(false);
    setBounds();
    try {
      const pageId = mode === 'entry' ? recovery.entryPageId : undefined;
      const pagePath = mode === 'entry' ? undefined : recovery.pagePath;
      const result = await openWorkspaceRevision(recovery.revisionId, recovery.scenarioId, false, pageId, false, pagePath, recovery.token);
      if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || previewRecovery?.token !== recovery.token) throw new Error('恢复预览期间工作区已变化');
      if (!mainView || !activePreview || activePreview.workspaceId !== owner || activePreview.revisionId !== recovery.revisionId
        || activePreview.scenarioId !== recovery.scenarioId) throw new Error('恢复预览期间当前画布已变化');
      if (!activePreview || activePreview.revisionId !== recovery.revisionId
        || !activePreview.project.modules.some(module => module.pages.some(page => page.id === recovery.entryPageId))) {
        throw new Error('原预览入口不属于固定修订，无法恢复入口身份');
      }
      activePreview = restorePreviewEntry(activePreview, recovery.entryPageId, restored => {
        activePreview = restored;
        syncPreviewState();
      });
      if (mode === 'page' && (recovery.search.length > 0 || recovery.hash)) {
        const restoredUrl = restorePreviewLocation(mainView.webContents.getURL(), recovery.search, recovery.hash, activePreview.origin);
        await mainView.webContents.loadURL(restoredUrl);
        if (workspace.kind !== 'workspace' || workspace.workspaceId !== owner || workspaceGeneration !== generation || previewRecovery?.token !== recovery.token) throw new Error('恢复页面状态期间工作区已变化');
      }
      syncPreviewState();
      previewRecovery = null;
      previewRecoveryOwner = null;
      windowRef.webContents.send('d15:preview-recovery', { available: false, workspaceId: owner });
      return { workspaceId: owner, revisionId: recovery.revisionId, pagePath: mode === 'entry' ? null : recovery.pagePath, message: result };
    } catch (error) {
      const currentWorkspaceId = workspace.kind === 'workspace' ? workspace.workspaceId : null;
      if (canRollbackViewport({
        currentWorkspaceId,
        expectedWorkspaceId: owner,
        currentGeneration: workspaceGeneration,
        expectedGeneration: generation,
        currentViewport: workspaceSettingsState.viewportPreference,
        appliedViewport: appliedRecoveryViewport,
      })) {
        workspaceSettingsState.setViewportPreference(previousViewport);
        viewportPreference = previousViewport;
        workbenchZoomScale = previousZoomScale;
        workbenchPanX = previousPanX;
        workbenchPanY = previousPanY;
        setBounds();
      }
      throw error;
    }
  });
  ipcMain.handle('d17:app-version', (event) => {
    senderIsShellOrViewer(event);
    return applicationVersion();
  });
  ipcMain.handle('d17:update-state', async (event) => {
    senderIsShell(event);
    const manager = ensureUpdateManager();
    return await manager.initialize();
  });
  ipcMain.handle('d17:update-check', async (event) => {
    senderIsShell(event);
    return await ensureUpdateManager().checkForUpdates({ silent: false });
  });
  ipcMain.handle('d17:update-download', async (event) => {
    senderIsShell(event);
    return await ensureUpdateManager().downloadUpdate();
  });
  ipcMain.handle('d17:update-cancel', (event) => {
    senderIsShell(event);
    return ensureUpdateManager().cancelDownload();
  });
  ipcMain.handle('d17:update-install', async (event) => {
    senderIsShell(event);
    return await ensureUpdateManager().installUpdate();
  });
  ipcMain.handle('d17:update-quit-manual', (event) => {
    senderIsShell(event);
    ensureUpdateManager().quitForManualInstall();
    return true;
  });
  ipcMain.handle('d17:update-skip', async (event, rawVersion?: unknown) => {
    senderIsShell(event);
    const version = rawVersion === undefined || rawVersion === null ? null : String(rawVersion).trim();
    return await ensureUpdateManager().skipVersion(version);
  });
  ipcMain.handle('d17:update-open-release', async (event) => {
    senderIsShell(event);
    await ensureUpdateManager().openReleasePage();
    return true;
  });
  ipcMain.handle('d18:list-agent-bindings', async (event) => {
    senderIsShell(event);
    return await runSerializedAgentBinding(() => inspectAllAgentBindings(buildAgentBindingOptions()));
  });
  ipcMain.handle('d18:sync-all-agents', async (event) => {
    senderIsShell(event);
    const result = await runSerializedAgentBinding(() => syncDetectedAgents({ ...buildAgentBindingOptions(), autoMode: false }));
    broadcastAgentBindingsChanged(result.overview);
    return result;
  });
  ipcMain.handle('d18:bind-agent', async (event, rawAgent: unknown) => {
    senderIsShell(event);
    const agent = feedbackHostSchema.parse(rawAgent);
    const result = await runSerializedAgentBinding(() => bindAgent(agent, buildAgentBindingOptions()));
    const overview = await runSerializedAgentBinding(() => inspectAllAgentBindings(buildAgentBindingOptions()));
    broadcastAgentBindingsChanged(overview);
    return { ...result, overview };
  });
  ipcMain.handle('d18:unbind-agent', async (event, rawAgent: unknown) => {
    senderIsShell(event);
    const agent = feedbackHostSchema.parse(rawAgent);
    const result = await runSerializedAgentBinding(() => unbindAgent(agent, buildAgentBindingOptions()));
    const overview = await runSerializedAgentBinding(() => inspectAllAgentBindings(buildAgentBindingOptions()));
    broadcastAgentBindingsChanged(overview);
    return { ...result, overview };
  });
  ipcMain.handle('d18:check-agent-launch-readiness', async (event, rawAgent?: unknown) => {
    senderIsShell(event);
    const targetAgent = rawAgent === undefined || rawAgent === null || rawAgent === ''
      ? null
      : feedbackHostSchema.parse(rawAgent);
    const overview = await runSerializedAgentBinding(() => inspectAllAgentBindings(buildAgentBindingOptions()));
    return evaluateAgentLaunchReadiness(overview, targetAgent);
  });
  ipcMain.handle('d04:history', async (event, workspaceId, offset) => { senderIsShell(event); return requestRevisionHistory(requireWorkspaceId(workspaceId), Number.isSafeInteger(offset) && offset >= 0 ? offset : 0); });
  ipcMain.handle('d04:info', async (event, workspaceId, revisionId) => { senderIsShell(event); return requestRevisionInfo(requireWorkspaceId(workspaceId), requireRevisionId(revisionId)); });
  ipcMain.handle('d04:changes', async (event, workspaceId, revisionId, fromRevisionId, offset = 0) => { senderIsShell(event); if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('变更分页参数无效'); return requestRevisionChanges(requireWorkspaceId(workspaceId), requireRevisionId(revisionId), fromRevisionId === null ? null : typeof fromRevisionId === 'string' ? requireRevisionId(fromRevisionId) : undefined, offset); });
  ipcMain.handle('d04:refresh', async (event, workspaceId) => { senderIsShell(event); const id = requireWorkspaceId(workspaceId); await requestRevisionRefresh(id); return requestRevisionHistory(id); });
  ipcMain.handle('d04:open', async (event, workspaceId, revisionId, scenarioId, external, pageId) => { senderIsShell(event); requireWorkspaceId(workspaceId); return openWorkspaceRevision(requireRevisionId(revisionId), typeof scenarioId === 'string' ? scenarioId : null, external === true, typeof pageId === 'string' ? pageId : undefined); });
  ipcMain.handle('d01:open', async (event, revision, scenario) => {
    senderIsShell(event);
    if (revision !== 'R17' && revision !== 'R18') throw new Error('修订参数无效');
    await openMain(revision, typeof scenario === 'string' ? scenario : null);
    return '演示已打开';
  });
  ipcMain.handle('d01:capture', async (event) => {
    senderIsShell(event);
    if (!mainView) throw new Error('当前工作区没有可截图的预览页面');
    const image = await captureVisiblePage(mainView);
    const { png } = encodeCapturePng(image);
    if (workspace.kind === 'demo' && workspace.storage) {
      const { randomUUID } = await import('node:crypto');
      const evidenceId = `现场-${randomUUID()}`;
      await saveWorkspaceEvidenceObject(workspace.workspaceId, evidenceId, new Uint8Array(png));
      workspace = await requestWorkspaceContext(workspace.workspaceId);
      return { evidenceId, storage: workspace.storage };
    }
    const directory = path.join(app.getPath('userData'), 'evidence');
    await mkdir(directory, { recursive: true });
    const target = path.join(directory, `现场-${Date.now()}.png`);
    await writeFile(target, png);
    return target;
  });
  ipcMain.handle('d01:capture-preview-data-url', async (event) => {
    senderIsShell(event);
    if (!mainView || mainView.webContents.isDestroyed() || !mainView.getVisible()) return null;
    const image = await captureVisiblePage(mainView);
    const { png } = encodeCapturePng(image);
    return `data:image/png;base64,${png.toString('base64')}`;
  });
  ipcMain.handle('d01:snapshot-preview-frame', async (event) => {
    senderIsShell(event);
    if (!mainView || mainView.webContents.isDestroyed() || !mainView.getVisible()) return null;
    const bounds = mainView.getBounds();
    if (!(bounds.width > 0 && bounds.height > 0)) return null;
    try {
      const image = await mainView.webContents.capturePage();
      const size = image.getSize();
      if (!(size.width > 0 && size.height > 0)) return null;
      return {
        dataUrl: image.toDataURL(),
        bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      };
    } catch {
      return null;
    }
  });
  ipcMain.handle('d01:capture-shell-data-url', async (event) => {
    senderIsShellOrViewer(event);
    const targetWindow = BrowserWindow.fromWebContents(event.sender) ?? windowRef;
    if (!targetWindow || targetWindow.isDestroyed() || targetWindow.webContents.isDestroyed()) return null;
    const image = await targetWindow.capturePage();
    const { png } = encodeCapturePng(image);
    return `data:image/png;base64,${png.toString('base64')}`;
  });
  ipcMain.handle('d01:set-window-size', async (event, width, height) => {
    senderIsShell(event);
    if (!windowRef || windowRef.isDestroyed() || !Number.isInteger(width) || !Number.isInteger(height) || width < 800 || height < 600 || width > 3840 || height > 2160) throw new Error('窗口尺寸无效');
    windowRef.setSize(width, height);
    return windowRef.getContentBounds();
  });
  ipcMain.handle('d01:external', async (event, revision, scenario) => {
    senderIsShell(event);
    if (revision !== 'R17' && revision !== 'R18') throw new Error('修订参数无效');
    const item = revisionData(revision);
    const selectedScenario = validateScenario(item, typeof scenario === 'string' ? scenario : null);
    const externalPreview = await createPreviewSession({ revision, project: item, root: rootFor(revision) });
    ownedSessions.push(externalPreview);
    await shell.openExternal(requirePreviewLoopbackUrl(externalPreview.urlFor(entryPageFor(item, selectedScenario), selectedScenario), externalPreview.origin));
    return '已在系统浏览器打开独立演示';
  });
  ipcMain.handle('d01:replay', async (event, revision, scenario) => {
    senderIsShell(event);
    if (revision !== 'R17' && revision !== 'R18') throw new Error('修订参数无效');
    const item = revisionData(revision);
    await runReplay(revision, validateScenario(item, typeof scenario === 'string' ? scenario : null));
    return `${revision} 回放已完成`;
  });
  ipcMain.handle('d01:connection-retry', async (event) => {
    senderIsShell(event);
    const previous = workspace;
    const previousGeneration = workspaceGeneration;
    const requestedWorkspaceId = previous.kind === 'workspace' ? previous.workspaceId : process.env.STONEMARK_WORKSPACE_ID;
    const serviceStatus = await ensureWorkspaceServiceReady();
    const fresh = await requestWorkspaceContext(requestedWorkspaceId);
    if (workspaceGeneration !== previousGeneration || workspace !== previous) throw new Error('重试连接期间当前工作区已变化');
    if (previous.kind === 'workspace' && (fresh.kind !== 'workspace' || fresh.workspaceId !== previous.workspaceId)) throw new Error('服务返回了不同工作区，已保留当前工作区和预览');
    const serviceInstanceChanged = previous.kind === 'workspace' && fresh.kind === 'workspace' && previous.instanceId !== fresh.instanceId;
    let recovery: NonNullable<typeof previewRecovery> | null = null;
    let recoveryIdentity: PreviewRecoverySessionIdentity | null = null;
    if (serviceInstanceChanged && mainView) {
      recoveryIdentity = previewRecoveryIdentity(mainView);
      const captured = previewRecoveryFromUrl(mainView, 'service-restarted');
      recovery = recoveryIdentity ? selectPreviewRecoveryForRetry({
        pending: previewRecovery,
        owner: previewRecoveryOwner,
        current: recoveryIdentity,
        captured,
      }) : captured;
    }
    startupConnectionError = null;
    if (previous.kind === 'demo' && fresh.kind === 'workspace') {
      await replaceWorkspace(fresh);
      await rememberWorkspace(fresh);
    } else {
      workspace = fresh;
      if (recovery) {
        previewRecovery = recovery;
        previewRecoveryOwner = recoveryIdentity;
        publishPreviewRecovery(recovery);
      }
      if (fresh.kind === 'workspace') await loadWorkspaceSettingsForOwner(fresh.workspaceId, previousGeneration);
      else if (fresh.revisionId === 'R17' || fresh.revisionId === 'R18') {
        if (!mainPreview) await openMain(fresh.revisionId, fresh.project.defaultScenarioId ?? null);
      }
    }
    return { ready: serviceStatus.ready, workspaceId: workspace.workspaceId, instanceId: workspace.instanceId, revisionId: workspace.revisionId };
  });
  ipcMain.handle('d03:choose-inspect', async (event) => {
    senderIsShell(event);
    pendingD03Selection = null;
    const directory = await chooseProjectDirectory();
    if (!directory) return null;
    const inspection = await inspectProjectDirectory(directory);
    let suggestedParentProject: SuggestedParentProject | null = null;
    let suggestedParentEntry: { token: string; directory: string } | null = null;
    if (inspection.kind !== 'project') {
      const parentCandidate = await findSuggestedParentProject(inspection.directory);
      if (parentCandidate) {
        suggestedParentProject = {
          directory: parentCandidate.directory,
          name: parentCandidate.name,
        };
        try {
          const parentInspection = await inspectProjectDirectory(parentCandidate.directory);
          if (parentInspection.kind === 'project' && parentInspection.selectionToken) {
            suggestedParentEntry = {
              token: parentInspection.selectionToken,
              directory: parentInspection.directory,
            };
            suggestedParentProject = {
              directory: parentInspection.directory,
              name: parentInspection.index?.project?.name?.trim() || parentCandidate.name,
              selectionToken: parentInspection.selectionToken,
              inspection: parentInspection,
            };
          }
        } catch {
          // 预检上级项目失败时保留基础目录与名称提示，不阻断主流程
        }
      }
    }
    pendingD03Selection = {
      token: inspection.selectionToken,
      directory: inspection.directory,
      suggestedParent: suggestedParentEntry,
    };
    return suggestedParentProject ? { ...inspection, suggestedParentProject } : inspection;
  });
  ipcMain.handle('d03:panel', (event, visible) => { senderIsShell(event); projectPanelVisible = Boolean(visible); setBounds(); return true; });
  if (d03Check) {
    ipcMain.handle('d03:test-preview-input', async (event, input) => {
      senderIsShell(event);
      const owner = workspace.kind === 'workspace' ? workspace.workspaceId : null;
      const preview = activePreview;
      const view = mainView;
      const targetWindow = windowRef;
      if (!owner || !preview || preview.workspaceId !== owner || !view || !targetWindow
        || view.webContents.isDestroyed() || targetWindow.isDestroyed() || !view.getVisible()) {
        throw new Error('D03 测试输入仅可用于当前已打开且可见的真实工作区预览');
      }
      const revisionId = preview.revisionId;
      const origin = preview.origin;
      const isCurrent = () => !windowRef.isDestroyed() && !view.webContents.isDestroyed()
        && windowRef === targetWindow && mainView === view && view.getVisible()
        && workspace.kind === 'workspace' && workspace.workspaceId === owner
        && activePreview === preview && preview.workspaceId === owner
        && preview.revisionId === revisionId && preview.origin === origin;
      const result = await sendPreviewTestInput({
        webContents: view.webContents,
        focusWindow: () => { if (!isCurrent()) throw new Error('工作区预览已变化'); targetWindow.focus(); },
        isCurrent,
      }, input);
      if (!isCurrent()) throw new Error('测试输入期间工作区预览已变化');
      return result;
    });
  }
  ipcMain.handle('d03:cancel-selection', (event) => { senderIsShell(event); pendingD03Selection = null; return true; });
  ipcMain.handle('d03:open', async (event, token) => {
    senderIsShell(event);
    assertNoActiveRecording('切换工作区');
    const matched = typeof token === 'string'
      ? (pendingD03Selection?.token === token
          ? { token: pendingD03Selection.token, directory: pendingD03Selection.directory }
          : pendingD03Selection?.suggestedParent?.token === token
            ? pendingD03Selection.suggestedParent
            : null)
      : null;
    if (!matched) throw new Error('目录选择已失效，请重新选择');
    const directory = matched.directory;
    const nextWorkspace = await openProjectDirectory(matched.token);
    pendingD03Selection = null;
    const index = await requestProjectIndex(nextWorkspace.workspaceId);
    await replaceWorkspace(nextWorkspace); await rememberWorkspace(nextWorkspace);
    return { context: { ...workspace, directory }, index, directory };
  });
  ipcMain.handle('d03:initialize', async (event, token, input) => {
    senderIsShell(event);
    assertNoActiveRecording('初始化并切换工作区');
    if (typeof token !== 'string' || pendingD03Selection?.token !== token) throw new Error('目录选择已失效，请重新选择');
    const directory = pendingD03Selection.directory;
    const nextWorkspace = await initializeProjectDirectory(token, input as ProjectImportInput);
    pendingD03Selection = null;
    const index = await requestProjectIndex(nextWorkspace.workspaceId);
    await replaceWorkspace(nextWorkspace); await rememberWorkspace(nextWorkspace);
    return { context: { ...workspace, directory }, index, directory };
  });
  ipcMain.handle('d03:list', async (event) => { senderIsShell(event); await waitForStartupBootstrap(); const entries = await listProjectWorkspaces(); const enriched = await Promise.all(entries.map(async (entry) => { const recent = await readRecentProject(recentDirectory(), entry.workspaceId); return { ...entry, name: recent?.name ?? entry.projectId, lastOpenedAt: recent?.lastOpenedAt ?? null }; })); return enriched.sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '')); });
  ipcMain.handle('d03:project-covers', async (event, workspaceIds) => {
    senderIsShell(event);
    if (!Array.isArray(workspaceIds)) return {};
    const uniqueIds = [...new Set(workspaceIds.filter((id): id is string => typeof id === 'string').slice(0, 100))];
    const entries = await Promise.all(uniqueIds.map(async (id) => [id, await readProjectCover(id)] as const));
    const result: Record<string, Awaited<ReturnType<typeof readProjectCover>>> = {};
    for (const [id, cover] of entries) {
      if (cover) result[id] = cover;
    }
    return result;
  });
  ipcMain.handle('d03:open-project-directory', async (event, workspaceId) => {
    senderIsShell(event);
    if (typeof workspaceId !== 'string' || !workspaceId.trim()) throw new Error('项目标识无效');
    await waitForStartupBootstrap();
    const [activeEntries, archivedEntries, trashEntries] = await Promise.all([
      listProjectWorkspaces().catch(() => []),
      listArchivedProjectWorkspaces().catch(() => []),
      listProjectTrash().catch(() => []),
    ]);
    const target = [...activeEntries, ...archivedEntries, ...trashEntries].find((entry) => entry.workspaceId === workspaceId);
    if (!target?.directory) throw new Error('未找到对应的项目源目录');
    const safeDir = await resolveSafeLocalDirectory(target.directory);
    const errText = await shell.openPath(safeDir);
    if (errText) throw new Error(errText);
    return true;
  });
  ipcMain.handle('d03:list-trash', async (event) => { senderIsShell(event); await waitForStartupBootstrap(); const entries = await listProjectTrash(); const enriched = await Promise.all(entries.map(async (entry) => { const recent = await readRecentProject(recentDirectory(), entry.workspaceId); return { ...entry, name: recent?.name ?? entry.name ?? entry.projectId }; })); return enriched; });
  ipcMain.handle('d03:list-archived', async (event) => { senderIsShell(event); await waitForStartupBootstrap(); return listArchivedProjectWorkspaces(); });
  ipcMain.handle('d03:archive', async (event, workspaceId) => { senderIsShell(event); assertNoActiveRecording('归档项目'); return archiveProjectWorkspace(workspaceId); });
  ipcMain.handle('d03:unarchive', async (event, workspaceId) => { senderIsShell(event); return unarchiveProjectWorkspace(workspaceId); });
  ipcMain.handle('d03:delete', async (event, workspaceId) => { senderIsShell(event); assertNoActiveRecording('移入回收站'); return deleteProjectWorkspace(workspaceId); });
  ipcMain.handle('d03:restore', async (event, workspaceId) => { senderIsShell(event); return restoreProjectWorkspace(workspaceId); });
  ipcMain.handle('d03:purge', async (event, workspaceId) => { senderIsShell(event); await purgeProjectWorkspace(workspaceId); await deleteProjectCover(workspaceId); });
  ipcMain.handle('d03:templates', async (event) => { senderIsShell(event); return listProjectTemplates(); });
  ipcMain.handle('d03:template-save', async (event, input) => { senderIsShell(event); return saveProjectTemplate(input); });
  ipcMain.handle('d03:choose-directory', async (event, title = '选择目录') => {
    senderIsShell(event);
    const dialogTitle = typeof title === 'string' && title.trim() ? title : '选择目录';
    const result = await dialog.showOpenDialog(windowRef, { title: dialogTitle, message: dialogTitle, properties: ['openDirectory', 'createDirectory'] });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });
  ipcMain.handle('d03:template-initialize', async (event, input) => {
    senderIsShell(event);
    assertNoActiveRecording('从模板创建项目');
    const nextWorkspace = await initializeProjectTemplate(input);
    const index = await requestProjectIndex(nextWorkspace.workspaceId);
    await replaceWorkspace(nextWorkspace); await rememberWorkspace(nextWorkspace);
    return { context: workspace, index, directory: typeof input?.destinationDirectory === 'string' ? input.destinationDirectory : null, name: nextWorkspace.project.name };
  });
  ipcMain.handle('d03:index', (event, workspaceId) => { senderIsShell(event); return requestProjectIndex(workspaceId); });
  ipcMain.handle('d03:open-id', async (event, workspaceId) => {
    senderIsShell(event);
    await waitForStartupBootstrap();
    assertNoActiveRecording('切换工作区');
    const entries = await listProjectWorkspaces(); const entry = entries.find((item) => item.workspaceId === workspaceId);
    if (!entry || (entry.state !== 'available' && entry.state !== 'unavailable')) throw new Error('工作区未登记');
    const nextWorkspace = await requestWorkspaceContext(workspaceId);
    if (nextWorkspace.kind !== 'workspace' || nextWorkspace.workspaceId !== workspaceId || !nextWorkspace.project) throw new Error('工作区授权或身份校验失败');
    let index = null;
    try { index = await requestProjectIndex(workspaceId); }
    catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (typeof code === 'string' && /^(WORKSPACE_CHANGED|WORKSPACE_MISMATCH|NOT_AUTHORIZED|UNAUTHORIZED|FORBIDDEN)$/.test(code)) throw error;
      if (!nextWorkspace.project) throw error;
    }
    await replaceWorkspace(nextWorkspace); await rememberWorkspace(nextWorkspace);
    const recent = await readRecentProject(recentDirectory(), workspaceId);
    return { context: workspace, index, directory: entry.directory, name: recent?.name ?? workspace.project.name };
  });
  ipcMain.handle('d03:register', (event, workspaceId, input) => { senderIsShell(event); return registerProjectPage(workspaceId, input as ProjectRegisterInput); });
  ipcMain.handle('d03:relocate', async (event, workspaceId) => {
    senderIsShell(event);
    assertNoActiveRecording('迁移并切换工作区');
    pendingD03Selection = null;
    const directory = await chooseProjectDirectory();
    if (!directory) return null;
    const inspection = await inspectProjectDirectory(directory);
    pendingD03Selection = { token: inspection.selectionToken, directory: inspection.directory };
    const result = await relocateProjectWorkspace(workspaceId, inspection.selectionToken);
    pendingD03Selection = null;
    const index = await requestProjectIndex(workspaceId);
    await replaceWorkspace(result, true); await rememberWorkspace(result);
    return { context: { ...result, directory }, index, directory };
  });
  ipcMain.handle('d03:demo', async (event, revision, scenario) => {
    senderIsShell(event);
    assertNoActiveRecording('切换到内置演示');
    if (replayStartBusy) throw new Error('回放启动期间不能切换到内置演示');
    await closeReplaySession();
    if (revision !== 'R17' && revision !== 'R18') throw new Error('修订参数无效');
    let demoWorkspace: OfflineWorkspaceContext;
    try { demoWorkspace = await requestWorkspaceContext('ws-orders-demo'); } catch { demoWorkspace = await offlineFixture(); }
    if (demoWorkspace.kind !== 'demo') demoWorkspace = await offlineFixture();
    const item = demoWorkspace.revisions.find((entry) => entry.revisionId === revision)?.project;
    if (!item) throw new Error(`内置演示修订不可用：${revision}`);
    const selectedScenario = validateScenario(item, typeof scenario === 'string' ? scenario : null);
    const preview = await createPreviewSession({ revision, project: item, root: rootFor(revision) });
    ownedSessions.push(preview);
    const nextView = createView(`stonemark-main-${Date.now()}`, preview.origin); initializeViewBounds(nextView); attachMainCanvasView(nextView);
    try { await nextView.webContents.loadURL(preview.urlFor(entryPageFor(item, selectedScenario), selectedScenario)); }
    catch (error) { if (!windowRef.isDestroyed()) detachMainCanvasView(nextView); disposeView(nextView); await preview.close(); ownedSessions.splice(ownedSessions.indexOf(preview), 1); throw error; }
    const oldView = mainView; const oldPreview = mainPreview; const oldRevisionSession = revisionPreviewSession;
    revisionPreviewGeneration += 1;
    recordingIdentity = null;
    recordingRuntime.invalidateWorkspace(demoWorkspace.workspaceId);
    workspace = demoWorkspace; mainView = nextView; mainPreview = preview; revisionPreviewSession = null; previewHasUnsavedInput = false; activePreview = { origin: preview.origin, workspaceId: workspace.workspaceId, revisionId: revision, scenarioId: selectedScenario, project: item, entryPageId: entryPageFor(item, selectedScenario) }; installPreviewStateListeners(nextView); configureRecordingView(); setBounds(); syncPreviewState();
    if (oldView) { detachMainCanvasView(oldView); disposeView(oldView); }
    if (oldPreview && oldPreview !== preview) { await oldPreview.close(); ownedSessions.splice(ownedSessions.indexOf(oldPreview), 1); }
    if (oldRevisionSession) await closeRevisionPreview(oldRevisionSession.workspaceId, oldRevisionSession.sessionId).catch(() => undefined);
    return { workspaceId: workspace.workspaceId, revisionId: revision };
  });
}

async function waitReady(view: WebContentsView): Promise<void> {
  await view.webContents.executeJavaScript(`new Promise((resolve,reject)=>{let count=0;const timer=setInterval(()=>{if(document.documentElement.dataset.stonemarkReady==='true'){clearInterval(timer);resolve(true)}else if(document.documentElement.dataset.stonemarkReady==='false'){clearInterval(timer);reject(new Error(document.querySelector('[role="alert"]')?.textContent||'场景启动失败'))}else if(count++>100){clearInterval(timer);reject(new Error('等待页面启动超时'))}},100)})`);
}
async function waitForNavigation(view: WebContentsView, click: () => Promise<unknown>): Promise<void> {
  const contents = view.webContents;
  const loaded = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('等待跨页加载超时')); }, 10000);
    const done = () => { cleanup(); resolve(); };
    const cleanup = () => { clearTimeout(timer); contents.removeListener('did-finish-load', done); contents.removeListener('did-fail-load', fail); };
    const fail = (_event: unknown, code: number, description: string) => { cleanup(); reject(new Error(`页面导航失败 ${code}：${description}`)); };
    contents.once('did-finish-load', done); contents.once('did-fail-load', fail);
  });
  await click();
  await loaded;
  await waitReady(view);
}
async function readReplayState(view: WebContentsView) {
  return await view.webContents.executeJavaScript(`(()=>{const d=document.querySelector('[data-stonemark-id="review.dialog"]');const i=document.querySelector('[data-stonemark-id="review.reason"]');const e=document.querySelector('[data-stonemark-id="review.error"]');return {dialog:!!d?.open,value:i?.value,errorText:e?.textContent?.trim()||'',revision:document.body.dataset.revision}})()`);
}
async function runReplay(revision: PreviewRevision, scenario: string | null): Promise<unknown> {
  const item = revisionData(revision);
  const replayPreview = await createPreviewSession({ revision, project: item, root: rootFor(revision) });
  ownedSessions.push(replayPreview);
  const view = createView(`stonemark-replay-${Date.now()}-${Math.random()}`, replayPreview.origin);
  windowRef.contentView.addChildView(view);
  view.setBounds({ x: Math.max(0, windowRef.getContentBounds().width - 480), y: 130, width: 460, height: 350 });
  try {
    await view.webContents.loadURL(replayPreview.urlFor(entryPageFor(item, scenario), scenario));
    await waitReady(view);
    await waitForNavigation(view, () => view.webContents.executeJavaScript(`document.querySelector('[data-stonemark-id="orders.list.open-detail"]')?.click()`));
    const detailButtonCount = await view.webContents.executeJavaScript(`document.querySelectorAll('[data-stonemark-id="orders.detail.open-review"]').length`);
    if (detailButtonCount !== 1) throw new Error(`回放第 2 步停止：审核按钮匹配 ${detailButtonCount} 个`);
    await view.webContents.executeJavaScript(`document.querySelector('[data-stonemark-id="orders.detail.open-review"]').click()`);
    await view.webContents.executeJavaScript(`(()=>{const input=document.querySelector('[data-stonemark-id="review.reason"]');input.value='D01 验收原因';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await view.webContents.executeJavaScript(`document.querySelector('[data-stonemark-id="review.submit"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const state = await readReplayState(view);
    const failureScenario = scenario === 'review-failure';
    const valid = failureScenario && revision === 'R17'
      ? !state.dialog && state.value === '' && state.errorText.length > 0
      : state.dialog && state.value === 'D01 验收原因' && state.errorText.length > 0;
    if (!valid) throw new Error(`回放检查失败 ${revision}：${JSON.stringify(state)}`);
    return state;
  } finally {
    windowRef.contentView.removeChildView(view);
    disposeView(view);
    await replayPreview.close();
    ownedSessions.splice(ownedSessions.indexOf(replayPreview), 1);
  }
}

async function prepareMainCanvasForIsolation(): Promise<{ url: string; state: unknown }> {
  await openMain('R18', 'review-failure');
  await waitReady(mainView);
  await waitForNavigation(mainView, () => mainView.webContents.executeJavaScript(`document.querySelector('[data-stonemark-id="orders.list.open-detail"]')?.click()`));
  await mainView.webContents.executeJavaScript(`document.querySelector('[data-stonemark-id="orders.detail.open-review"]').click()`);
  await mainView.webContents.executeJavaScript(`(()=>{const input=document.querySelector('[data-stonemark-id="review.reason"]');input.value='主画布待保留输入';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  return { url: mainView.webContents.getURL(), state: await readReplayState(mainView) };
}

async function offlineFixture(): Promise<OfflineWorkspaceContext> {
  const project = JSON.parse(await readFile(path.join(rootFor('R18'), 'stonemark.project.json'), 'utf8')) as Project;
  const previous = JSON.parse(await readFile(path.join(rootFor('R17'), 'stonemark.project.json'), 'utf8')) as Project;
  return { kind: 'demo', workspaceId: '未连接', instanceId: '', revisionId: 'R18', project, revisions: [{ revisionId: 'R17', project: previous }, { revisionId: 'R18', project }], storage: undefined };
}
async function loadOfflineFixture(): Promise<void> { workspace = await offlineFixture(); }
function applyMacDockIcon(): void {
  if (process.platform !== 'darwin' || app.isPackaged || !app.dock) return;
  const iconPath = path.join(assetsRoot, 'branding', 'stonemark-icon.png');
  if (!existsSync(iconPath)) return;
  try {
    const icon = nativeImage.createFromPath(iconPath);
    if (!icon.isEmpty()) app.dock.setIcon(icon);
  } catch { /* 开发态 Dock 图标加载失败时保持默认图标 */ }
}
async function ensureMainWindow(): Promise<void> {
  if (quittingCleanly) return;
  if (windowRef && !windowRef.isDestroyed()) {
    if (windowRef.isMinimized()) windowRef.restore();
    if (!windowRef.isVisible()) windowRef.show();
    windowRef.focus();
    return;
  }
  if (!creatingWindow) {
    creatingWindow = createWindow().finally(() => { creatingWindow = null; });
  }
  await creatingWindow;
}
async function createWindow(): Promise<void> {
  if (quittingCleanly) return;
  closingWindow = false;
  canvasClipView = null;
  panDragAnchor = null;
  requestedCanvasBounds = null;
  canvasBoundsReported = false;
  productSurface = 'other';
  productEnteredFullscreen = false;
  annotateAdjustActive = false;
  annotateAdjustDragScroll = false;
  lastPublishedViewportKey = '';
  const { theme: startupTheme, locale: startupLocale } = await readStartupUiPreferences();
  presentOverlayThemePreference = startupTheme;
  applyApplicationMenu(startupLocale);
  const resolvedTheme = resolveStartupTheme(startupTheme, nativeTheme.shouldUseDarkColors);
  const backgroundColor = resolveStartupBackgroundColor(startupTheme, nativeTheme.shouldUseDarkColors);
  const targetWindow = new BrowserWindow({
    width: 1440, height: 900, minWidth: 740, minHeight: 520, useContentSize: true, show: false, backgroundColor, title: 'StoneMark',
    icon: path.join(assetsRoot, 'branding', 'stonemark-icon.png'),
    webPreferences: { preload: path.join(appRoot, 'src', 'desktop', 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  windowRef = targetWindow;
  attachWindowReadyShow(windowRef, {
    fallbackMs: STARTUP_SHOW_FALLBACK_MS,
    onShown: () => { if (!targetWindow.isDestroyed()) targetWindow.webContents.send('d05:window-shown'); },
  });
  targetWindow.webContents.once('did-finish-load', () => {
    if (!targetWindow.isDestroyed() && targetWindow.isVisible()) targetWindow.webContents.send('d05:window-shown');
  });
  void targetWindow.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
  ensureCanvasClipView();
  targetWindow.webContents.on('before-input-event', (event, input) => {
    if(input.type!=='keyDown')return;
    if(isAppReloadKeyInput(input)){event.preventDefault();return;}
    if(handleCanvasZoomKeyInput(event,input,true))return;
    if(input.isAutoRepeat)return;
    if(productSurface==='present' && input.key==='Escape' && !input.control && !input.meta && !input.alt && !input.shift) {
      if (presentOverlayLayout.mode === 'directory') {
        event.preventDefault();
        sendPresentOverlayCommand({ type: 'close-popover' });
        return;
      }
    }
    if(workbenchHandMode && !annotateAdjustActive && input.key==='Escape' && !input.control && !input.meta && !input.alt && !input.shift) { event.preventDefault(); applyCanvasHandMode(false); return; }
    const isMacNativeOpenShortcut = process.platform === 'darwin' && input.meta && !input.control && !input.shift && !input.alt && input.key.toLowerCase() === 'o';
    if((input.control||input.meta)&&input.shift&&!input.alt&&input.key.toLowerCase()==='k') { event.preventDefault(); void quickReviewCapture(false); }
    else if(!isMacNativeOpenShortcut&&(input.control||input.meta)&&!input.shift&&!input.alt&&input.key.toLowerCase()==='o') { event.preventDefault(); dispatchOpenProjectShortcut(); }
    else if(input.key==='F6') { event.preventDefault(); if(mainView?.getVisible()){mainView.webContents.focus();targetWindow.webContents.send('d05:shortcut','focus-canvas');}else{targetWindow.focus();targetWindow.webContents.send('d05:shortcut','focus-workbench');} }
  });
  targetWindow.on('resize', () => {
    setBounds();
    updatePresentOverlayBounds();
  });
  targetWindow.on('enter-full-screen', () => {
    if (windowRef !== targetWindow) return;
    setBounds();
    updatePresentOverlayBounds();
  });
  targetWindow.on('leave-full-screen', () => {
    if (windowRef !== targetWindow) return;
    setBounds();
    updatePresentOverlayBounds();
    if (productSurface === 'present') {
      productEnteredFullscreen = false;
      if (!targetWindow.isDestroyed()) targetWindow.webContents.send('d05:shortcut', 'exit-present');
    }
  });
  targetWindow.on('close', () => {
    if (windowRef !== targetWindow) return;
    if (process.platform === 'darwin' && !quittingCleanly) {
      closingWindow = true;
      return;
    }
    closingWindow = true;
    for (const viewer of [...shareWindows]) { if (!viewer.isDestroyed()) viewer.close(); }
    if (!quittingCleanly) app.quit();
  });
  targetWindow.on('closed', () => {
    if (windowRef !== targetWindow) return;
    closingWindow = true;
    disposePresentOverlayView();
    canvasClipView = null;
    panDragAnchor = null;
    requestedCanvasBounds = null;
    canvasBoundsReported = false;
    productSurface = 'other';
    productEnteredFullscreen = false;
    annotateAdjustActive = false;
    annotateAdjustDragScroll = false;
    reviewCapture = null;
    revisionPreviewGeneration += 1;
    for (const view of [...liveViews]) disposeView(view);
    mainView = undefined!;
    activePreview = null;
    previewState = null;
    if (mainPreview) {
      const previewToClose = mainPreview;
      mainPreview = undefined;
      const index = ownedSessions.indexOf(previewToClose);
      if (index >= 0) ownedSessions.splice(index, 1);
      void previewToClose.close().catch(() => undefined);
    }
    void closeRevisionSession().catch(() => undefined);
  });
  await targetWindow.loadFile(path.join(appRoot, 'src', 'desktop', 'shell.html'), {
    query: { theme: resolvedTheme, locale: startupLocale },
    hash: d03Check && !process.argv.includes('--stonemark-product') ? 'legacy' : 'product',
  });
  if (targetWindow.isDestroyed() || windowRef !== targetWindow) return;
  if (workspace.kind === 'workspace') { await rememberWorkspace(workspace); return; }
  if (!process.argv.includes('--d01-smoke')) return;
  if (workspace.revisionId !== 'R17' && workspace.revisionId !== 'R18') throw new Error('演示工作区修订无效');
  const activeRevision = workspace.revisionId;
  const item = revisionData(activeRevision);
  mainPreview = await createPreviewSession({ revision: activeRevision, project: item, root: rootFor(activeRevision) });
  ownedSessions.push(mainPreview);
  mainView = createView(`stonemark-main-${Date.now()}`, mainPreview.origin);
  initializeViewBounds(mainView);
  activePreview = { origin: mainPreview.origin, workspaceId: workspace.workspaceId, revisionId: activeRevision, scenarioId: item.defaultScenarioId ?? null, project: item, entryPageId: entryPageFor(item, item.defaultScenarioId ?? null) };
  installPreviewStateListeners(mainView);
  attachMainCanvasView(mainView);
  mainView.setVisible(!projectPanelVisible);
  setBounds();
  const defaultScenario = item.defaultScenarioId ?? null;
  await mainView.webContents.loadURL(mainPreview.urlFor(entryPageFor(item, defaultScenario), defaultScenario)); syncPreviewState();
}
async function smoke(): Promise<void> {
  if (workspace.workspaceId === '未连接') throw new Error('Smoke 要求工作区服务已连接');
  const screenshot = process.env.STONEMARK_D01_SCREENSHOT ?? path.join(app.getPath('userData'), 'd01-smoke.png');
  let stage = '准备主画布';
  try {
  const canvasBefore = await prepareMainCanvasForIsolation();
  const mainScreenshot = await captureVisiblePage(mainView);
  await mkdir(path.dirname(screenshot), { recursive: true });
  await writeFile(screenshot, mainScreenshot.toPNG());
  stage = 'R17 回放';
  const failed = await runReplay('R17', 'review-failure');
  stage = 'R18 回放与截图';
  const passed = await runReplay('R18', 'review-failure');
  stage = '主画布隔离断言';
  const canvasAfter = { url: mainView.webContents.getURL(), state: await readReplayState(mainView) };
  if (JSON.stringify(canvasBefore) !== JSON.stringify(canvasAfter)) throw new Error(`独立回放改变了主画布页面或输入：${JSON.stringify({ canvasBefore, canvasAfter })}`);
  const preview = await createPreviewSession({ revision: 'R18', project: revisionData('R18'), root: rootFor('R18') });
  ownedSessions.push(preview);
  const browserRequest = preview.waitForRequest(15000);
  stage = '打开系统浏览器';
  await shell.openExternal(preview.urlFor(entryPageFor(revisionData('R18'), 'review-failure'), 'review-failure'));
  const browser = await browserRequest;
  if (!browser) throw new Error('未观察到系统浏览器加载演示页');
  process.stdout.write(`D01_SMOKE_OK\nworkspaceId=${workspace.workspaceId}\ninstanceId=${workspace.instanceId}\nchromiumVersion=${process.versions.chrome}\nelectronVersion=${process.versions.electron}\nrevisionAssertions=R17-failed,R18-passed\nmainCanvasIsolated=true\nexternalBrowser=${browser.userAgent} ${browser.path}\nscreenshot=${screenshot}\nchecks=${JSON.stringify({ failed, passed, canvas: canvasAfter })}\n`);
  } catch (error) {
    throw new Error(`${stage}失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
}
app.whenReady().then(async () => {
  registerIpc();
  applyMacDockIcon();
  const requiresBlockingStartup = process.argv.includes('--d01-smoke')
    || process.argv.includes('--d02-check')
    || Boolean(process.env.STONEMARK_WORKSPACE_ID);

  if (!requiresBlockingStartup) {
    await loadOfflineFixture();
    initialStartupComplete = true;
    const startupGeneration = workspaceGeneration;
    const bootstrapPromise = (async () => {
      try {
        await ensureWorkspaceServiceReady();
      } catch (error) {
        startupConnectionError = `工作区服务不可用：${error instanceof Error ? error.message : String(error)}`;
        logWorkspaceService(startupConnectionError);
        return;
      }
      try {
        const fresh = await requestWorkspaceContext(process.env.STONEMARK_WORKSPACE_ID);
        if (workspaceGeneration !== startupGeneration || closingWindow || quittingCleanly) return;
        workspace = fresh;
        startupConnectionError = null;
        if (workspace.kind === 'workspace') {
          try {
            const settings = await loadWorkspaceSettingsForOwner(workspace.workspaceId, startupGeneration);
            initializeWorkspaceViewport(settings);
          } catch (error) {
            startupConnectionError = `工作区设置暂时不可用：${error instanceof Error ? error.message : String(error)}`;
          }
          void recoverOwnedMaterializations(workspace.workspaceId).catch(() => undefined);
          void rememberWorkspace(workspace).catch(() => undefined);
        }
        if (windowRef && !windowRef.isDestroyed()) {
          windowRef.webContents.send('d05:product-preview-signal', {
            type: 'service-ready',
            ready: true,
            workspaceId: workspace.workspaceId,
          });
        }
      } catch (error) {
        startupConnectionError = `工作区上下文暂时不可用：${error instanceof Error ? error.message : String(error)}`;
        logWorkspaceService(startupConnectionError);
      }
    })().finally(() => {
      if (activeStartupBootstrap === bootstrapPromise) activeStartupBootstrap = null;
    });
    activeStartupBootstrap = bootstrapPromise;
    await ensureMainWindow();
    scheduleStartupUpdateCheck();
    scheduleStartupAgentBindingSync();
    return;
  }

  try { await ensureWorkspaceServiceReady(); }
  catch (error) {
    startupConnectionError = `工作区服务不可用：${error instanceof Error ? error.message : String(error)}`;
    logWorkspaceService(startupConnectionError);
    if (process.env.STONEMARK_WORKSPACE_ID && (process.argv.includes('--d02-check') || process.argv.includes('--d01-smoke'))) throw new Error(`指定工作区连接失败：${startupConnectionError}`);
    if (process.argv.includes('--d01-smoke')) throw new Error(`工作区连接失败，smoke 已拒绝离线模式：${startupConnectionError}`);
    await loadOfflineFixture();
    initialStartupComplete = true;
    await ensureMainWindow();
    return;
  }
  try {
    workspace = await requestWorkspaceContext(process.env.STONEMARK_WORKSPACE_ID);
    startupConnectionError = null;
    if (workspace.kind === 'workspace') {
      try {
        const settings = await loadWorkspaceSettingsForOwner(workspace.workspaceId);
        initializeWorkspaceViewport(settings);
      }
      catch (error) { startupConnectionError = `工作区设置暂时不可用：${error instanceof Error ? error.message : String(error)}`; }
      void recoverOwnedMaterializations(workspace.workspaceId).catch(() => undefined);
    }
  } catch (error) {
    if (process.env.STONEMARK_WORKSPACE_ID && (process.argv.includes('--d02-check') || process.argv.includes('--d01-smoke'))) throw new Error(`指定工作区连接失败：${String(error)}`);
    if (process.env.STONEMARK_WORKSPACE_ID) startupConnectionError = `指定工作区连接失败：${String(error)}`;
    if (process.argv.includes('--d01-smoke')) throw new Error(`工作区连接失败，smoke 已拒绝离线模式：${String(error)}`);
    await loadOfflineFixture();
  }
  initialStartupComplete = true;
  await ensureMainWindow();
  if (!process.argv.includes('--d02-check') && !process.argv.includes('--d01-smoke') && !d03Check) {
    scheduleStartupUpdateCheck();
    scheduleStartupAgentBindingSync();
  }
  if (process.argv.includes('--d02-check')) {
    if (workspace.kind !== 'workspace') throw new Error('D02 check 要求 STONEMARK_WORKSPACE_ID 对应已授权的非 demo 工作区');
    process.stdout.write(`D02_CHECK_OK\nworkspaceId=${workspace.workspaceId}\ninstanceId=${workspace.instanceId}\nstorage=${JSON.stringify(workspace.storage)}\n`);
    app.quit();
  } else if (process.argv.includes('--d01-smoke')) {
    const watchdog = setTimeout(() => { process.stderr.write('D01_SMOKE_FAIL\n原因=系统浏览器或回放超过时限\n'); app.exit(1); }, 45000);
    await smoke();
    clearTimeout(watchdog);
    app.quit();
  }
}).catch((error) => {
  const prefix = process.argv.includes('--d01-smoke') ? 'D01_SMOKE_FAIL' : 'D01 启动失败';
  process.stderr.write(`${prefix}\n原因=${String(error)}\n`);
  for (const preview of ownedSessions) void preview.close();
  app.exit(1);
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (quittingCleanly || !initialStartupComplete) return;
  void ensureMainWindow().catch((error) => {
    logWorkspaceService(`重新激活创建主窗口失败：${error instanceof Error ? error.message : String(error)}`);
  });
});
let quittingCleanly = false;
app.on('before-quit', (event) => {
  if (startupUpdateCheckTimer) {
    clearTimeout(startupUpdateCheckTimer);
    startupUpdateCheckTimer = null;
  }
  if (quittingCleanly) return;
  event.preventDefault(); quittingCleanly = true; closingWindow = true;
  for (const viewer of [...shareWindows]) { if (!viewer.isDestroyed()) viewer.close(); }
  for (const controller of d14AbortControllers) controller.abort();
  replayStartStopRequested = true;
  for (const view of [...liveViews]) disposeView(view);
  const cleanup = async () => {
    const d14Settled = await waitForD14Operations(5000);
    if (d14Settled && d14MaterializationJournal) await d14MaterializationJournal.waitForWrites();
    await Promise.race([Promise.allSettled([
      aiHostRuntime.close(),
      ...ownedSessions.splice(0).map((preview) => preview.close()),
      ...externalRevisionSessions.splice(0).map((close) => close()),
      closeRevisionSession(),
      closeReplaySession(),
      cancelReviewComparisons(),
    ]), new Promise((resolve) => setTimeout(resolve, d14Settled ? 7500 : 7000))]);
    app.quit();
  };
  void cleanup();
});
