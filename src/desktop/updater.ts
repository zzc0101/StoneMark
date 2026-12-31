import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  DEFAULT_APP_UPDATE_PREFERENCES,
  DEFAULT_UPDATE_GITHUB_OWNER,
  DEFAULT_UPDATE_GITHUB_REPO,
  appUpdatePreferencesSchema,
  updateReceiptSchema,
  type AppUpdatePreferences,
  type UpdateAvailableInfo,
  type UpdateBlocker,
  type UpdateChannel,
  type UpdateInstallMode,
  type UpdateLastInstallNotice,
  type UpdateProgress,
  type UpdateReceipt,
  type UpdateSnapshot,
  type UpdateSource,
} from '../contracts/updater.js';
import type { UpdateReadinessResult } from './update-guard.js';

const MAX_MANIFEST_BYTES = 1024 * 1024; // 1 MiB
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB
const MAX_REDIRECTS = 10;
const MANIFEST_TIMEOUT_MS = 15_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
const PROGRESS_EMIT_INTERVAL_MS = 150;

const requireFromHere = createRequire(import.meta.url);

export interface ElectronUpdaterAdapter {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  channel: string | null;
  setFeedURL(options: Record<string, unknown>): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(cancellationToken?: unknown): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners?(event?: string): unknown;
}

export interface UpdaterFetchResponse {
  ok: boolean;
  status: number;
  url: string;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

export type UpdaterFetchFn = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    redirect?: 'manual' | 'follow' | 'error';
    signal?: AbortSignal;
  },
) => Promise<UpdaterFetchResponse>;

export interface ElectronNetIncomingMessageLike {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'aborted', listener: () => void): unknown;
}

export interface ElectronNetClientRequestLike {
  setHeader(name: string, value: string): void;
  on(
    event: 'redirect',
    listener: (
      statusCode: number,
      method: string,
      redirectUrl: string,
      responseHeaders: Record<string, string | string[] | undefined>,
    ) => void,
  ): unknown;
  on(event: 'response', listener: (response: ElectronNetIncomingMessageLike) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'abort', listener: () => void): unknown;
  followRedirect(): void;
  abort(): void;
  end(): void;
}

export type ElectronNetRequestFactory = (options: {
  method?: string;
  url: string;
  redirect?: 'follow' | 'error' | 'manual';
}) => ElectronNetClientRequestLike;

function createHeadersAccessor(
  rawHeaders: Record<string, string | string[] | undefined>,
  overrideLocation?: string,
): { get(name: string): string | null } {
  const normalized = new Map<string, string>();
  for (const [key, value] of Object.entries(rawHeaders ?? {})) {
    if (typeof value === 'string') {
      normalized.set(key.toLowerCase(), value);
    } else if (Array.isArray(value) && value.length > 0) {
      normalized.set(key.toLowerCase(), value.join(', '));
    }
  }
  if (typeof overrideLocation === 'string' && overrideLocation.trim()) {
    normalized.set('location', overrideLocation);
  }
  return {
    get(name: string): string | null {
      return normalized.get(name.toLowerCase()) ?? null;
    },
  };
}

function createSignalAbortError(reason: unknown): Error {
  if (reason instanceof Error) {
    if (reason.name === 'AbortError' || reason.message === 'UPDATE_DOWNLOAD_CANCELLED') {
      return reason;
    }
    return Object.assign(new Error(reason.message), { name: 'AbortError' });
  }
  return Object.assign(new Error(typeof reason === 'string' && reason ? reason : '请求已取消'), {
    name: 'AbortError',
  });
}

/**
 * 基于 Electron `net.request` 构造标准 `UpdaterFetchFn`：
 * - 自动继承 Chromium 系统代理与证书配置；
 * - 在 `redirect: 'manual'` 模式下把 3xx 跳转转换成标准响应对象返回给上层逐跳校验，
 *   避免 `electron.net.fetch(..., { redirect: 'manual' })` 直接抛出 `Redirect was cancelled`。
 */
export function createElectronNetRequestFetch(
  requestFactory: ElectronNetRequestFactory,
): UpdaterFetchFn {
  return (input, init) => new Promise<UpdaterFetchResponse>((resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(createSignalAbortError(signal.reason));
      return;
    }

    const redirectMode = init?.redirect ?? 'follow';
    const request = requestFactory({
      method: init?.method ?? 'GET',
      url: input,
      redirect: redirectMode,
    });

    if (init?.headers) {
      for (const [name, value] of Object.entries(init.headers)) {
        request.setHeader(name, value);
      }
    }

    let settled = false;
    let currentUrl = input;
    let abortStream: ((err: Error) => void) | null = null;

    const cleanupSignal = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      const abortErr = createSignalAbortError(signal?.reason);
      cleanupSignal();
      if (!settled) {
        settled = true;
        reject(abortErr);
      } else if (abortStream) {
        abortStream(abortErr);
      }
      try {
        request.abort();
      } catch {
        // 请求可能已结束，安全忽略
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    request.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
      if (settled) return;
      if (redirectMode === 'manual') {
        settled = true;
        cleanupSignal();
        resolve({
          ok: false,
          status: statusCode,
          url: currentUrl,
          headers: createHeadersAccessor(responseHeaders, redirectUrl),
          body: null,
          text: async () => '',
        });
        return;
      }
      if (redirectMode === 'error') {
        settled = true;
        cleanupSignal();
        reject(new Error('更新请求不允许重定向'));
        try {
          request.abort();
        } catch {
          // 忽略中止异常
        }
        return;
      }
      currentUrl = redirectUrl;
      request.followRedirect();
    });

    request.on('response', (incoming) => {
      if (settled) return;
      settled = true;
      const status = incoming.statusCode;
      const headers = createHeadersAccessor(incoming.headers);

      let streamClosed = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          abortStream = (err: Error) => {
            if (streamClosed) return;
            streamClosed = true;
            controller.error(err);
          };

          incoming.on('data', (chunk) => {
            if (streamClosed) return;
            controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          });
          incoming.on('end', () => {
            if (streamClosed) return;
            streamClosed = true;
            cleanupSignal();
            controller.close();
          });
          incoming.on('error', (err) => {
            if (streamClosed) return;
            streamClosed = true;
            cleanupSignal();
            controller.error(err);
          });
          incoming.on('aborted', () => {
            if (streamClosed) return;
            streamClosed = true;
            cleanupSignal();
            controller.error(
              signal?.aborted
                ? createSignalAbortError(signal.reason)
                : new Error('更新网络连接被中断'),
            );
          });
        },
        cancel() {
          streamClosed = true;
          cleanupSignal();
          try {
            request.abort();
          } catch {
            // 忽略中止异常
          }
        },
      });

      resolve({
        ok: status >= 200 && status < 300,
        status,
        url: currentUrl,
        headers,
        body,
        text: async () => {
          const reader = body.getReader();
          const chunks: Buffer[] = [];
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(Buffer.from(value));
            }
          } finally {
            reader.releaseLock();
          }
          return Buffer.concat(chunks).toString('utf8');
        },
      });
    });

    request.on('error', (error) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(error);
    });

    request.on('abort', () => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(
        signal?.aborted
          ? createSignalAbortError(signal.reason)
          : new Error('更新请求被中止'),
      );
    });

    request.end();
  });
}

export interface ReleaseCapabilities {
  macAutoUpdateCapable: boolean;
  signed: boolean;
  notarized: boolean;
}

export interface UpdateManagerDependencies {
  currentVersion: string;
  platform?: NodeJS.Platform;
  arch?: string;
  appRoot: string;
  userDataDir: string;
  isPackaged: boolean;
  env?: Record<string, string | undefined>;
  githubOwner?: string;
  githubRepo?: string;
  readPreferences(): Promise<AppUpdatePreferences>;
  savePreferences(patch: Partial<AppUpdatePreferences>): Promise<AppUpdatePreferences>;
  checkReadiness(): Promise<UpdateReadinessResult>;
  prepareBeforeInstall(readiness: UpdateReadinessResult): Promise<void>;
  openDownloadedInstaller(filePath: string): Promise<string>;
  openExternalUrl(url: string): Promise<void>;
  quitApplication(): void;
  fetchFn?: UpdaterFetchFn;
  createAutoUpdater?: () => Promise<{
    autoUpdater: ElectronUpdaterAdapter;
    createCancellationToken: () => { cancel(): void };
  }>;
  onStateChange?: (snapshot: UpdateSnapshot) => void;
  log?: (message: string) => void;
}

export interface ParsedMacManifestFile {
  url: string;
  sha512: string;
  size: number | null;
}

export interface ParsedMacManifest {
  version: string;
  releaseDate: string | null;
  releaseNotes: string | null;
  files: ParsedMacManifestFile[];
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

/** 比较两个 SemVer 版本号，返回值 >0 表示 left 更新，<0 表示 right 更新，0 表示相等。 */
export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) {
    throw new Error(`版本号格式无效：${left} / ${right}`);
  }
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const pA = a.prerelease[i];
    const pB = b.prerelease[i];
    if (pA === undefined) return -1;
    if (pB === undefined) return 1;
    if (pA === pB) continue;
    if (typeof pA === 'number' && typeof pB === 'number') return pA - pB;
    if (typeof pA === 'number') return -1;
    if (typeof pB === 'number') return 1;
    return pA < pB ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

export function isLocalTestHttpUrl(parsed: URL): boolean {
  return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
}

/** 严格校验更新 URL：生产环境仅允许 https，测试显式允许本机回环地址；禁止内嵌用户名密码。 */
export function assertSafeUpdateUrl(rawUrl: string, allowLocalHttp: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`更新地址格式无效：${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('更新地址不允许内嵌凭据信息');
  }
  if (parsed.protocol === 'https:') return parsed;
  if (allowLocalHttp && isLocalTestHttpUrl(parsed)) return parsed;
  throw new Error(`不安全的更新协议（仅支持 HTTPS）：${parsed.protocol}`);
}

export function readReleaseCapabilities(appRoot: string, platform: NodeJS.Platform): ReleaseCapabilities {
  if (platform !== 'darwin') {
    return { macAutoUpdateCapable: false, signed: false, notarized: false };
  }
  const capabilitiesPath = path.join(appRoot, 'release-capabilities.json');
  if (!existsSync(capabilitiesPath)) {
    return { macAutoUpdateCapable: false, signed: false, notarized: false };
  }
  try {
    const parsed = JSON.parse(readFileSync(capabilitiesPath, 'utf8')) as {
      format?: unknown;
      version?: unknown;
      macAutoUpdateCapable?: unknown;
      signed?: unknown;
      notarized?: unknown;
    };
    if (parsed.format === 'stonemark-release-capabilities' && parsed.version === 1) {
      return {
        macAutoUpdateCapable: parsed.macAutoUpdateCapable === true,
        signed: parsed.signed === true,
        notarized: parsed.notarized === true,
      };
    }
  } catch {
    // 读取或解析失败时保守回落到受控 DMG 模式
  }
  return { macAutoUpdateCapable: false, signed: false, notarized: false };
}

export function resolveInstallMode(
  platform: NodeJS.Platform,
  capabilities: ReleaseCapabilities,
): UpdateInstallMode {
  if (platform === 'win32') return 'windows_nsis';
  if (platform === 'darwin') {
    return capabilities.macAutoUpdateCapable ? 'macos_auto' : 'macos_dmg_manual';
  }
  return 'unsupported';
}

function loadYamlParser(): (content: string) => unknown {
  const jsYaml = requireFromHere('js-yaml') as { load(input: string): unknown };
  return (content: string) => jsYaml.load(content);
}

/** 解析 electron-builder 生成的标准 latest-mac.yml 清单。 */
export function parseMacUpdateManifest(yamlText: string): ParsedMacManifest {
  const parseYaml = loadYamlParser();
  const raw = parseYaml(yamlText);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('更新清单格式无效');
  }
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim().replace(/^v/i, '') : '';
  if (!parseSemver(version)) {
    throw new Error('更新清单缺少有效版本号');
  }
  const filesInput = Array.isArray(record.files) ? record.files : [];
  const files: ParsedMacManifestFile[] = [];
  for (const item of filesInput) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const url = typeof entry.url === 'string' ? entry.url.trim() : '';
    const sha512 = typeof entry.sha512 === 'string' ? entry.sha512.trim() : '';
    const size = typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size > 0
      ? Math.trunc(entry.size)
      : null;
    if (url && sha512) {
      files.push({ url, sha512, size });
    }
  }
  if (files.length === 0 && typeof record.path === 'string' && typeof record.sha512 === 'string') {
    files.push({
      url: record.path.trim(),
      sha512: record.sha512.trim(),
      size: null,
    });
  }
  const releaseNotes = normalizeReleaseNotes(record.releaseNotes);
  const releaseDate = typeof record.releaseDate === 'string' && record.releaseDate.trim()
    ? record.releaseDate.trim()
    : null;
  return { version, releaseDate, releaseNotes, files };
}

/** 从 latest-mac.yml 的文件列表中按 CPU 架构挑选对应的 DMG 安装包条目。 */
export function selectMacDmgArtifact(
  manifest: ParsedMacManifest,
  arch: string,
): ParsedMacManifestFile | null {
  const dmgFiles = manifest.files.filter((item) => item.url.toLowerCase().endsWith('.dmg'));
  if (dmgFiles.length === 0) return null;
  const normalizedArch = arch.toLowerCase();
  const exact = dmgFiles.find((item) => {
    const lower = item.url.toLowerCase();
    return lower.includes(`-${normalizedArch}.dmg`) || lower.includes(`_${normalizedArch}.dmg`);
  });
  if (exact) return exact;
  const universal = dmgFiles.find((item) => item.url.toLowerCase().includes('universal'));
  if (universal) return universal;
  if (normalizedArch === 'x64') {
    const nonArm = dmgFiles.find((item) => !item.url.toLowerCase().includes('arm64'));
    if (nonArm) return nonArm;
  }
  return dmgFiles.length === 1 ? dmgFiles[0]! : null;
}

function normalizeReleaseNotes(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object' && 'note' in item && typeof (item as { note?: unknown }).note === 'string') {
          return ((item as { note: string }).note).trim();
        }
        return '';
      })
      .filter(Boolean);
    return parts.length > 0 ? parts.join('\n\n') : null;
  }
  return null;
}

function sanitizeArtifactFileName(rawUrl: string, fallbackVersion: string): string {
  const withoutQuery = rawUrl.split('?')[0]?.split('#')[0] ?? '';
  const base = path.posix.basename(withoutQuery);
  if (/^[A-Za-z0-9._-]{1,160}\.dmg$/i.test(base)) return base;
  return `StoneMark-${fallbackVersion}.dmg`;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'UPDATE_DOWNLOAD_CANCELLED');
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 320) : String(error).slice(0, 320);
}

/**
 * 跟随受控 HTTP 重定向：
 * - 最多 MAX_REDIRECTS 跳；
 * - 严禁从 HTTPS 降级跳转到 HTTP；
 * - 每次跳转均重新核验 URL 协议与凭据安全；
 * - 同时保留与初始地址同源的最后一跳地址 `sameOriginFinalUrl`，避免跨域跳转至对象存储签名 URL 后相对安装包路径拼错。
 */
async function fetchWithSafeRedirects(
  fetchFn: UpdaterFetchFn,
  initialUrl: string,
  options: {
    allowLocalHttp: boolean;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  },
): Promise<{ response: UpdaterFetchResponse; finalUrl: URL; sameOriginFinalUrl: URL }> {
  const initialParsed = assertSafeUpdateUrl(initialUrl, options.allowLocalHttp);
  let currentUrl = initialParsed;
  let sameOriginFinalUrl = initialParsed;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchFn(currentUrl.href, {
      method: 'GET',
      headers: options.headers,
      redirect: 'manual',
      signal: options.signal,
    });
    if (isRedirectStatus(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`更新源返回重定向（${response.status}）但缺少 Location 头`);
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error('更新源重定向次数超过安全上限');
      }
      const nextUrl = new URL(location, currentUrl);
      if (currentUrl.protocol === 'https:' && nextUrl.protocol !== 'https:') {
        throw new Error('安全拦截：拒绝从 HTTPS 更新源降级重定向到非 HTTPS 地址');
      }
      currentUrl = assertSafeUpdateUrl(nextUrl.href, options.allowLocalHttp);
      if (currentUrl.origin === initialParsed.origin) {
        sameOriginFinalUrl = currentUrl;
      }
      continue;
    }
    return { response, finalUrl: currentUrl, sameOriginFinalUrl };
  }
  throw new Error('更新源重定向次数超过安全上限');
}

async function readTextWithLimit(
  response: UpdaterFetchResponse,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('更新清单大小超过安全上限');
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('更新清单大小超过安全上限');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw Object.assign(new Error('请求已取消'), { name: 'AbortError' });
      }
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('更新清单大小超过安全上限');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function defaultCreateAutoUpdater(): Promise<{
  autoUpdater: ElectronUpdaterAdapter;
  createCancellationToken: () => { cancel(): void };
}> {
  const mod = requireFromHere('electron-updater') as {
    autoUpdater: ElectronUpdaterAdapter;
    CancellationToken: new () => { cancel(): void };
  };
  return {
    autoUpdater: mod.autoUpdater,
    createCancellationToken: () => new mod.CancellationToken(),
  };
}

export class UpdateManager {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly githubOwner: string;
  private readonly githubRepo: string;
  private readonly capabilities: ReleaseCapabilities;
  private readonly installMode: UpdateInstallMode;
  private readonly updatesDir: string;
  private readonly receiptPath: string;
  private readonly env: Record<string, string | undefined>;

  private state: UpdateSnapshot;
  private preferences: AppUpdatePreferences = { ...DEFAULT_APP_UPDATE_PREFERENCES };
  private initialized = false;
  private checkInFlight: Promise<UpdateSnapshot> | null = null;
  private downloadInFlight: Promise<UpdateSnapshot> | null = null;
  private installInFlight: Promise<UpdateSnapshot> | null = null;

  private activeAbortController: AbortController | null = null;
  private activeEuCancellation: { cancel(): void } | null = null;
  private autoUpdaterInstance: ElectronUpdaterAdapter | null = null;
  private euCreateCancellationToken: (() => { cancel(): void }) | null = null;
  private pendingMacArtifact: {
    version: string;
    fileName: string;
    downloadUrl: string;
    sha512: string;
    size: number | null;
    allowLocalHttp: boolean;
  } | null = null;
  private pendingEuCheckResolve: ((snapshot: UpdateSnapshot) => void) | null = null;
  private pendingEuDownloadResolve: ((snapshot: UpdateSnapshot) => void) | null = null;

  constructor(private readonly deps: UpdateManagerDependencies) {
    this.platform = deps.platform ?? process.platform;
    this.arch = deps.arch ?? process.arch;
    this.env = deps.env ?? process.env;
    this.githubOwner = deps.githubOwner ?? DEFAULT_UPDATE_GITHUB_OWNER;
    this.githubRepo = deps.githubRepo ?? DEFAULT_UPDATE_GITHUB_REPO;
    this.capabilities = readReleaseCapabilities(deps.appRoot, this.platform);
    this.installMode = resolveInstallMode(this.platform, this.capabilities);
    this.updatesDir = path.join(deps.userDataDir, 'updates');
    this.receiptPath = path.join(this.updatesDir, 'receipt.json');

    this.state = {
      currentVersion: deps.currentVersion,
      platform: this.platform,
      arch: this.arch,
      installMode: this.installMode,
      macAutoUpdateCapable: this.capabilities.macAutoUpdateCapable,
      status: 'idle',
      source: DEFAULT_APP_UPDATE_PREFERENCES.source,
      channel: DEFAULT_APP_UPDATE_PREFERENCES.channel,
      customFeedUrl: DEFAULT_APP_UPDATE_PREFERENCES.customFeedUrl,
      autoCheckOnStartup: DEFAULT_APP_UPDATE_PREFERENCES.autoCheckOnStartup,
      skippedVersion: DEFAULT_APP_UPDATE_PREFERENCES.skippedVersion,
      available: null,
      progress: null,
      downloadedPath: null,
      blockers: [],
      error: null,
      lastCheckedAt: null,
      lastInstallNotice: null,
      releasePageUrl: this.defaultReleasesUrl(),
      manualInstallOpened: false,
    };
  }

  private log(message: string): void {
    this.deps.log?.(`[updater] ${message}`);
  }

  private defaultReleasesUrl(version?: string): string {
    const base = `https://github.com/${this.githubOwner}/${this.githubRepo}/releases`;
    return version ? `${base}/tag/v${version.replace(/^v/i, '')}` : base;
  }

  private cloneSnapshot(): UpdateSnapshot {
    return {
      ...this.state,
      available: this.state.available ? { ...this.state.available } : null,
      progress: this.state.progress ? { ...this.state.progress } : null,
      blockers: this.state.blockers.map((item) => ({ ...item })),
      lastInstallNotice: this.state.lastInstallNotice ? { ...this.state.lastInstallNotice } : null,
    };
  }

  private setState(patch: Partial<UpdateSnapshot>): UpdateSnapshot {
    this.state = { ...this.state, ...patch };
    const snapshot = this.cloneSnapshot();
    this.deps.onStateChange?.(snapshot);
    return snapshot;
  }

  public getSnapshot(): UpdateSnapshot {
    return this.cloneSnapshot();
  }

  public isInstalling(): boolean {
    return this.state.status === 'installing';
  }

  /** 初始化：加载偏好设置，并核对上一次升级留下的安装收据与清理旧缓存。 */
  public async initialize(): Promise<UpdateSnapshot> {
    if (this.initialized) return this.getSnapshot();
    this.initialized = true;
    try {
      const prefs = await this.deps.readPreferences();
      this.applyPreferencesToState(prefs);
    } catch (error) {
      this.log(`读取更新偏好失败，已回退默认配置：${formatError(error)}`);
    }
    await this.reconcilePreviousInstallReceipt();
    return this.getSnapshot();
  }

  public syncPreferences(prefs: AppUpdatePreferences): UpdateSnapshot {
    this.applyPreferencesToState(prefs);
    return this.setState({});
  }

  private applyPreferencesToState(prefs: AppUpdatePreferences): void {
    const parsed = appUpdatePreferencesSchema.safeParse(prefs);
    this.preferences = parsed.success ? parsed.data : { ...DEFAULT_APP_UPDATE_PREFERENCES };
    this.state.source = this.preferences.source;
    this.state.channel = this.preferences.channel;
    this.state.customFeedUrl = this.preferences.customFeedUrl;
    this.state.autoCheckOnStartup = this.preferences.autoCheckOnStartup;
    this.state.skippedVersion = this.preferences.skippedVersion;
  }

  public async updatePreferences(patch: Partial<AppUpdatePreferences>): Promise<UpdateSnapshot> {
    const saved = await this.deps.savePreferences(patch);
    this.applyPreferencesToState(saved);
    return this.setState({});
  }

  /** 核对上次安装收据：升级成功自动清理旧安装包；未完成则提示但不自动死循环重装。 */
  public async reconcilePreviousInstallReceipt(): Promise<UpdateLastInstallNotice | null> {
    if (!existsSync(this.receiptPath)) return null;
    try {
      const raw = JSON.parse(await readFile(this.receiptPath, 'utf8'));
      const receipt = updateReceiptSchema.parse(raw);
      const upgraded = compareSemver(this.deps.currentVersion, receipt.targetVersion) >= 0;
      await rm(this.receiptPath, { force: true }).catch(() => undefined);

      if (upgraded) {
        await this.cleanupCachedArtifacts(receipt.artifactPath);
        const notice: UpdateLastInstallNotice = {
          kind: 'upgraded',
          targetVersion: receipt.targetVersion,
          currentVersion: this.deps.currentVersion,
          message: `已成功升级至 v${this.deps.currentVersion}`,
        };
        this.setState({ lastInstallNotice: notice });
        this.log(`确认已升级至 v${this.deps.currentVersion}，已清理旧更新缓存`);
        return notice;
      }

      const notice: UpdateLastInstallNotice = {
        kind: 'incomplete',
        targetVersion: receipt.targetVersion,
        currentVersion: this.deps.currentVersion,
        message: `上次向 v${receipt.targetVersion} 的更新尚未生效，当前仍为 v${this.deps.currentVersion}。可重新检查并安装。`,
      };
      this.setState({ lastInstallNotice: notice });
      this.log(`上次目标版本 v${receipt.targetVersion} 未生效，当前仍为 v${this.deps.currentVersion}`);
      return notice;
    } catch (error) {
      this.log(`读取旧安装收据失败，已移除损坏收据：${formatError(error)}`);
      await rm(this.receiptPath, { force: true }).catch(() => undefined);
      return null;
    }
  }

  private async cleanupCachedArtifacts(specificArtifactPath: string | null): Promise<void> {
    if (specificArtifactPath && specificArtifactPath.startsWith(this.updatesDir)) {
      await rm(specificArtifactPath, { force: true }).catch(() => undefined);
    }
    try {
      const entries = await readdir(this.updatesDir);
      for (const name of entries) {
        if (name.endsWith('.dmg') || name.endsWith('.part')) {
          await rm(path.join(this.updatesDir, name), { force: true }).catch(() => undefined);
        }
      }
    } catch {
      // 目录不存在时静默忽略
    }
  }

  private async writeInstallReceipt(targetVersion: string, artifactPath: string | null): Promise<void> {
    await mkdir(this.updatesDir, { recursive: true });
    const receipt: UpdateReceipt = {
      schema: 1,
      targetVersion,
      previousVersion: this.deps.currentVersion,
      platform: this.platform,
      installMode: this.installMode,
      startedAt: new Date().toISOString(),
      artifactPath,
    };
    const tempPath = `${this.receiptPath}.${process.pid}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    await rename(tempPath, this.receiptPath);
  }

  public isAutoCheckDisabledByEnv(): boolean {
    return this.env.STONEMARK_DISABLE_AUTO_UPDATE === '1';
  }

  /** 启动延迟静默检查：尊重用户开关与测试禁用环境变量，失败不打扰用户。 */
  public async runStartupSilentCheck(): Promise<UpdateSnapshot> {
    await this.initialize();
    if (this.isAutoCheckDisabledByEnv()) {
      this.log('环境变量 STONEMARK_DISABLE_AUTO_UPDATE=1 已禁用自动检查');
      return this.getSnapshot();
    }
    if (!this.preferences.autoCheckOnStartup) {
      this.log('用户已关闭启动自动检查更新');
      return this.getSnapshot();
    }
    if (!this.deps.isPackaged && !this.env.STONEMARK_UPDATE_FEED_URL) {
      this.log('开发运行态且未指定测试更新源，跳过启动静默检查');
      return this.getSnapshot();
    }
    return await this.checkForUpdates({ silent: true });
  }

  private resolveEffectiveFeed(): {
    source: UpdateSource;
    channel: UpdateChannel;
    genericFeedUrl: string | null;
    allowLocalHttp: boolean;
  } {
    const envFeed = (this.env.STONEMARK_UPDATE_FEED_URL || '').trim();
    if (envFeed) {
      const parsed = assertSafeUpdateUrl(envFeed, true);
      return {
        source: 'custom',
        channel: this.preferences.channel,
        genericFeedUrl: parsed.href.replace(/\/+$/, ''),
        allowLocalHttp: isLocalTestHttpUrl(parsed),
      };
    }
    if (this.preferences.source === 'custom') {
      const parsed = assertSafeUpdateUrl(this.preferences.customFeedUrl, false);
      return {
        source: 'custom',
        channel: this.preferences.channel,
        genericFeedUrl: parsed.href.replace(/\/+$/, ''),
        allowLocalHttp: false,
      };
    }
    return {
      source: 'github',
      channel: this.preferences.channel,
      genericFeedUrl: null,
      allowLocalHttp: false,
    };
  }

  private usesElectronUpdaterEngine(): boolean {
    return this.installMode === 'windows_nsis' || this.installMode === 'macos_auto';
  }

  public async checkForUpdates(options: { silent?: boolean } = {}): Promise<UpdateSnapshot> {
    await this.initialize();
    const silent = options.silent === true;

    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getSnapshot();
    }
    if (this.checkInFlight) return await this.checkInFlight;

    if (this.installMode === 'unsupported') {
      return this.setState({
        status: silent ? 'idle' : 'error',
        error: silent ? null : '当前操作系统平台暂不支持应用内自动更新。',
        lastCheckedAt: new Date().toISOString(),
      });
    }

    const operation = (async (): Promise<UpdateSnapshot> => {
      this.setState({
        status: 'checking',
        error: null,
        blockers: [],
        progress: null,
        manualInstallOpened: false,
      });

      try {
        const feed = this.resolveEffectiveFeed();
        if (this.usesElectronUpdaterEngine()) {
          if (!this.deps.isPackaged && !this.env.STONEMARK_UPDATE_FEED_URL && !this.deps.createAutoUpdater) {
            return this.setState({
              status: silent ? 'idle' : 'not_available',
              error: null,
              lastCheckedAt: new Date().toISOString(),
            });
          }
          return await this.checkViaElectronUpdater(feed, silent);
        }
        return await this.checkViaMacDmgManifest(feed, silent);
      } catch (error) {
        const message = `检查更新失败：${formatError(error)}`;
        this.log(message);
        if (silent) {
          return this.setState({
            status: 'idle',
            error: null,
            lastCheckedAt: new Date().toISOString(),
          });
        }
        return this.setState({
          status: 'error',
          error: message,
          lastCheckedAt: new Date().toISOString(),
        });
      }
    })().finally(() => {
      if (this.checkInFlight === operation) this.checkInFlight = null;
    });

    this.checkInFlight = operation;
    return await operation;
  }

  private async ensureElectronUpdaterConfigured(feed: {
    source: UpdateSource;
    channel: UpdateChannel;
    genericFeedUrl: string | null;
  }): Promise<ElectronUpdaterAdapter> {
    if (!this.autoUpdaterInstance) {
      const factory = this.deps.createAutoUpdater ?? defaultCreateAutoUpdater;
      const created = await factory();
      this.autoUpdaterInstance = created.autoUpdater;
      this.euCreateCancellationToken = created.createCancellationToken;
      this.bindElectronUpdaterEvents(this.autoUpdaterInstance);
    }

    const updater = this.autoUpdaterInstance;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = false;
    updater.allowPrerelease = feed.channel === 'beta';
    updater.channel = feed.channel === 'beta' ? 'beta' : 'latest';

    if (feed.genericFeedUrl) {
      updater.setFeedURL({
        provider: 'generic',
        url: feed.genericFeedUrl,
        channel: feed.channel === 'beta' ? 'beta' : 'latest',
      });
    } else {
      updater.setFeedURL({
        provider: 'github',
        owner: this.githubOwner,
        repo: this.githubRepo,
        releaseType: feed.channel === 'beta' ? 'prerelease' : 'release',
      });
    }
    return updater;
  }

  private bindElectronUpdaterEvents(updater: ElectronUpdaterAdapter): void {
    updater.removeAllListeners?.();

    updater.on('update-available', (rawInfo) => {
      const info = (rawInfo ?? {}) as Record<string, unknown>;
      const version = typeof info.version === 'string' ? info.version.trim().replace(/^v/i, '') : '';
      if (!version || !isNewerVersion(version, this.deps.currentVersion)) {
        const snapshot = this.setState({
          status: 'not_available',
          available: null,
          error: null,
          lastCheckedAt: new Date().toISOString(),
        });
        this.resolveEuCheck(snapshot);
        return;
      }
      const files = Array.isArray(info.files) ? info.files as Array<Record<string, unknown>> : [];
      const firstFile = files[0];
      const available: UpdateAvailableInfo = {
        version,
        releaseDate: typeof info.releaseDate === 'string' ? info.releaseDate : null,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        releasePageUrl: this.defaultReleasesUrl(version),
        artifactName: typeof firstFile?.url === 'string' ? path.posix.basename(firstFile.url) : null,
        artifactSize: typeof firstFile?.size === 'number' ? firstFile.size : null,
      };
      const snapshot = this.setState({
        status: 'available',
        available,
        downloadedPath: null,
        progress: null,
        error: null,
        releasePageUrl: available.releasePageUrl ?? this.defaultReleasesUrl(),
        lastCheckedAt: new Date().toISOString(),
      });
      this.resolveEuCheck(snapshot);
    });

    updater.on('update-not-available', () => {
      const snapshot = this.setState({
        status: 'not_available',
        available: null,
        progress: null,
        error: null,
        lastCheckedAt: new Date().toISOString(),
      });
      this.resolveEuCheck(snapshot);
    });

    let lastProgressAt = 0;
    updater.on('download-progress', (rawProgress) => {
      const now = Date.now();
      const info = (rawProgress ?? {}) as Record<string, unknown>;
      const percent = typeof info.percent === 'number' ? Math.max(0, Math.min(100, info.percent)) : 0;
      if (percent < 100 && now - lastProgressAt < PROGRESS_EMIT_INTERVAL_MS) return;
      lastProgressAt = now;
      this.setState({
        status: 'downloading',
        progress: {
          percent: Math.round(percent * 10) / 10,
          transferred: typeof info.transferred === 'number' ? info.transferred : 0,
          total: typeof info.total === 'number' ? info.total : 0,
          bytesPerSecond: typeof info.bytesPerSecond === 'number' ? info.bytesPerSecond : 0,
        },
      });
    });

    updater.on('update-downloaded', (rawInfo) => {
      const info = (rawInfo ?? {}) as Record<string, unknown>;
      const downloadedFile = typeof info.downloadedFile === 'string' ? info.downloadedFile : null;
      const snapshot = this.setState({
        status: 'downloaded',
        downloadedPath: downloadedFile,
        progress: this.state.progress
          ? { ...this.state.progress, percent: 100 }
          : { percent: 100, transferred: 0, total: 0, bytesPerSecond: 0 },
        error: null,
      });
      this.resolveEuDownload(snapshot);
    });

    updater.on('error', (rawError) => {
      const message = formatError(rawError);
      if (/cancel/i.test(message) && this.state.status === 'downloading') {
        const snapshot = this.setState({
          status: this.state.available ? 'available' : 'idle',
          progress: null,
          error: null,
        });
        this.resolveEuDownload(snapshot);
        return;
      }
      const snapshot = this.setState({
        status: 'error',
        error: `更新过程发生错误：${message}`,
      });
      this.resolveEuCheck(snapshot);
      this.resolveEuDownload(snapshot);
    });
  }

  private resolveEuCheck(snapshot: UpdateSnapshot): void {
    const resolver = this.pendingEuCheckResolve;
    this.pendingEuCheckResolve = null;
    resolver?.(snapshot);
  }

  private resolveEuDownload(snapshot: UpdateSnapshot): void {
    const resolver = this.pendingEuDownloadResolve;
    this.pendingEuDownloadResolve = null;
    resolver?.(snapshot);
  }

  private async checkViaElectronUpdater(
    feed: { source: UpdateSource; channel: UpdateChannel; genericFeedUrl: string | null },
    silent: boolean,
  ): Promise<UpdateSnapshot> {
    const updater = await this.ensureElectronUpdaterConfigured(feed);
    const settled = new Promise<UpdateSnapshot>((resolve) => {
      this.pendingEuCheckResolve = resolve;
    });

    await updater.checkForUpdates();
    const snapshot = await Promise.race([
      settled,
      new Promise<UpdateSnapshot>((resolve) => setTimeout(() => resolve(this.getSnapshot()), 500)),
    ]);

    if (
      silent
      && snapshot.status === 'available'
      && snapshot.available
      && this.preferences.skippedVersion === snapshot.available.version
    ) {
      return this.setState({
        status: 'idle',
        available: null,
        error: null,
      });
    }
    return snapshot;
  }

  private async checkViaMacDmgManifest(
    feed: { source: UpdateSource; channel: UpdateChannel; genericFeedUrl: string | null; allowLocalHttp: boolean },
    silent: boolean,
  ): Promise<UpdateSnapshot> {
    const fetchFn = this.resolveFetchFn();
    const manifestName = feed.channel === 'beta' ? 'beta-mac.yml' : 'latest-mac.yml';
    const manifestBaseUrl = feed.genericFeedUrl
      ? feed.genericFeedUrl
      : `https://github.com/${this.githubOwner}/${this.githubRepo}/releases/latest/download`;
    const manifestUrl = `${manifestBaseUrl}/${manifestName}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS);
    let response: UpdaterFetchResponse;
    let artifactBaseUrl: URL;
    try {
      const result = await fetchWithSafeRedirects(fetchFn, manifestUrl, {
        allowLocalHttp: feed.allowLocalHttp,
        headers: {
          Accept: 'text/yaml, text/plain, application/octet-stream, */*',
          'User-Agent': `StoneMark/${this.deps.currentVersion}`,
        },
        signal: controller.signal,
      });
      response = result.response;
      artifactBaseUrl = result.sameOriginFinalUrl;
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 404) {
      this.log(`更新清单返回 404（${manifestUrl}），按无可用更新处理；若使用 GitHub 源请确认仓库公开且对应平台清单已发布`);
      return this.setState({
        status: 'not_available',
        available: null,
        error: null,
        lastCheckedAt: new Date().toISOString(),
      });
    }
    if (!response.ok) {
      throw new Error(`更新清单返回状态码 ${response.status}`);
    }

    const textController = new AbortController();
    const textTimer = setTimeout(() => textController.abort(), MANIFEST_TIMEOUT_MS);
    let yamlText: string;
    try {
      yamlText = await readTextWithLimit(response, MAX_MANIFEST_BYTES, textController.signal);
    } finally {
      clearTimeout(textTimer);
    }

    const manifest = parseMacUpdateManifest(yamlText);
    if (!isNewerVersion(manifest.version, this.deps.currentVersion)) {
      this.pendingMacArtifact = null;
      return this.setState({
        status: 'not_available',
        available: null,
        error: null,
        lastCheckedAt: new Date().toISOString(),
      });
    }

    if (silent && this.preferences.skippedVersion === manifest.version) {
      this.pendingMacArtifact = null;
      return this.setState({
        status: 'idle',
        available: null,
        error: null,
        lastCheckedAt: new Date().toISOString(),
      });
    }

    const artifact = selectMacDmgArtifact(manifest, this.arch);
    if (!artifact) {
      throw new Error(`更新清单中未找到适用于 macOS ${this.arch} 的 DMG 安装包`);
    }

    const downloadUrl = new URL(artifact.url, artifactBaseUrl).href;
    assertSafeUpdateUrl(downloadUrl, feed.allowLocalHttp);
    const fileName = sanitizeArtifactFileName(artifact.url, manifest.version);

    let releaseNotes = manifest.releaseNotes;
    if (!releaseNotes && feed.source === 'github' && !feed.genericFeedUrl) {
      releaseNotes = await this.tryFetchGithubReleaseNotes(fetchFn, manifest.version);
    }

    this.pendingMacArtifact = {
      version: manifest.version,
      fileName,
      downloadUrl,
      sha512: artifact.sha512,
      size: artifact.size,
      allowLocalHttp: feed.allowLocalHttp,
    };

    const available: UpdateAvailableInfo = {
      version: manifest.version,
      releaseDate: manifest.releaseDate,
      releaseNotes,
      releasePageUrl: this.defaultReleasesUrl(manifest.version),
      artifactName: fileName,
      artifactSize: artifact.size,
    };

    return this.setState({
      status: 'available',
      available,
      downloadedPath: null,
      progress: null,
      error: null,
      releasePageUrl: available.releasePageUrl ?? this.defaultReleasesUrl(),
      lastCheckedAt: new Date().toISOString(),
    });
  }

  private async tryFetchGithubReleaseNotes(
    fetchFn: UpdaterFetchFn,
    version: string,
  ): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const apiUrl = `https://api.github.com/repos/${this.githubOwner}/${this.githubRepo}/releases/tags/v${version}`;
      const { response } = await fetchWithSafeRedirects(fetchFn, apiUrl, {
        allowLocalHttp: false,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `StoneMark/${this.deps.currentVersion}`,
        },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const bodyText = await readTextWithLimit(response, MAX_MANIFEST_BYTES, controller.signal);
      const parsed = JSON.parse(bodyText) as { body?: unknown };
      return typeof parsed.body === 'string' && parsed.body.trim() ? parsed.body.trim() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async downloadUpdate(): Promise<UpdateSnapshot> {
    await this.initialize();
    if (this.downloadInFlight) return await this.downloadInFlight;
    if (this.state.status === 'downloaded' && this.state.available) {
      return this.getSnapshot();
    }
    if (!this.state.available) {
      return this.setState({
        status: 'error',
        error: '当前没有可下载的新版本，请先检查更新。',
      });
    }

    const operation = (async (): Promise<UpdateSnapshot> => {
      this.setState({
        status: 'downloading',
        error: null,
        blockers: [],
        progress: {
          percent: 0,
          transferred: 0,
          total: this.state.available?.artifactSize ?? 0,
          bytesPerSecond: 0,
        },
      });

      try {
        if (this.usesElectronUpdaterEngine()) {
          return await this.downloadViaElectronUpdater();
        }
        return await this.downloadViaMacDmg();
      } catch (error) {
        if (isAbortError(error)) {
          this.log('用户已取消更新下载');
          return this.setState({
            status: this.state.available ? 'available' : 'idle',
            progress: null,
            error: null,
          });
        }
        const message = `下载更新失败：${formatError(error)}`;
        this.log(message);
        return this.setState({
          status: 'error',
          progress: null,
          error: message,
        });
      } finally {
        this.activeAbortController = null;
        this.activeEuCancellation = null;
      }
    })().finally(() => {
      if (this.downloadInFlight === operation) this.downloadInFlight = null;
    });

    this.downloadInFlight = operation;
    return await operation;
  }

  private async downloadViaElectronUpdater(): Promise<UpdateSnapshot> {
    if (!this.autoUpdaterInstance || !this.euCreateCancellationToken) {
      throw new Error('更新引擎尚未初始化，请重新检查更新');
    }
    const token = this.euCreateCancellationToken();
    this.activeEuCancellation = token;
    const settled = new Promise<UpdateSnapshot>((resolve) => {
      this.pendingEuDownloadResolve = resolve;
    });
    await this.autoUpdaterInstance.downloadUpdate(token);
    return await Promise.race([
      settled,
      new Promise<UpdateSnapshot>((resolve) => setTimeout(() => resolve(this.getSnapshot()), 500)),
    ]);
  }

  private async downloadViaMacDmg(): Promise<UpdateSnapshot> {
    const artifact = this.pendingMacArtifact;
    if (!artifact) {
      throw new Error('缺少待下载的 macOS 安装包元数据，请重新检查更新');
    }

    await mkdir(this.updatesDir, { recursive: true });
    const targetPath = path.join(this.updatesDir, artifact.fileName);
    const partPath = `${targetPath}.${process.pid}.part`;

    // 若本地已存在且校验完全一致，直接复用避免重复下载。
    if (existsSync(targetPath)) {
      const verifiedExisting = await this.verifyFileIntegrity(targetPath, artifact.sha512, artifact.size);
      if (verifiedExisting) {
        return this.setState({
          status: 'downloaded',
          downloadedPath: targetPath,
          progress: {
            percent: 100,
            transferred: artifact.size ?? 0,
            total: artifact.size ?? 0,
            bytesPerSecond: 0,
          },
          error: null,
        });
      }
      await rm(targetPath, { force: true }).catch(() => undefined);
    }

    const controller = new AbortController();
    this.activeAbortController = controller;
    const fetchFn = this.resolveFetchFn();

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        controller.abort(new Error('下载超时（连接长时间无数据响应）'));
      }, DOWNLOAD_IDLE_TIMEOUT_MS);
    };

    resetIdleTimer();
    try {
      const { response } = await fetchWithSafeRedirects(fetchFn, artifact.downloadUrl, {
        allowLocalHttp: artifact.allowLocalHttp,
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': `StoneMark/${this.deps.currentVersion}`,
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`下载服务器返回状态码 ${response.status}`);
      }
      if (!response.body) {
        throw new Error('下载响应缺少数据流');
      }

      const declaredLength = Number(response.headers.get('content-length') ?? '0');
      const expectedTotal = artifact.size ?? (Number.isFinite(declaredLength) && declaredLength > 0 ? declaredLength : 0);
      if (expectedTotal > MAX_DOWNLOAD_BYTES || declaredLength > MAX_DOWNLOAD_BYTES) {
        throw new Error('安装包体积超出安全上限');
      }

      const hash = createHash('sha512');
      const writer = createWriteStream(partPath, { flags: 'wx' });
      const reader = response.body.getReader();
      let transferred = 0;
      const startedAt = Date.now();
      let lastEmitAt = 0;

      const writeChunk = (chunk: Uint8Array) => new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          writer.off('drain', onDrain);
          reject(err);
        };
        const onDrain = () => {
          writer.off('error', onError);
          resolve();
        };
        writer.once('error', onError);
        if (writer.write(chunk)) {
          writer.off('error', onError);
          resolve();
        } else {
          writer.once('drain', onDrain);
        }
      });

      try {
        while (true) {
          if (controller.signal.aborted) {
            throw Object.assign(new Error('UPDATE_DOWNLOAD_CANCELLED'), { name: 'AbortError' });
          }
          const { done, value } = await reader.read();
          if (done) break;
          resetIdleTimer();
          transferred += value.byteLength;
          if (transferred > MAX_DOWNLOAD_BYTES) {
            throw new Error('下载体积超出安全上限，已中止');
          }
          hash.update(value);
          await writeChunk(value);

          const now = Date.now();
          if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
            lastEmitAt = now;
            const elapsedSeconds = Math.max(0.1, (now - startedAt) / 1000);
            const percent = expectedTotal > 0 ? Math.min(99.9, (transferred / expectedTotal) * 100) : 0;
            this.setState({
              status: 'downloading',
              progress: {
                percent: Math.round(percent * 10) / 10,
                transferred,
                total: expectedTotal,
                bytesPerSecond: Math.round(transferred / elapsedSeconds),
              },
            });
          }
        }
        await new Promise<void>((resolve, reject) => {
          writer.once('error', reject);
          writer.end(() => resolve());
        });
      } catch (streamError) {
        writer.destroy();
        await reader.cancel().catch(() => undefined);
        throw streamError;
      } finally {
        reader.releaseLock();
      }

      if (artifact.size !== null && transferred !== artifact.size) {
        throw new Error(`安装包大小不匹配（预期 ${artifact.size} 字节，实际 ${transferred} 字节）`);
      }
      const actualSha512 = hash.digest('base64');
      if (actualSha512 !== artifact.sha512) {
        throw new Error('安装包 SHA-512 完整性校验失败，已自动清理损坏文件');
      }

      await rename(partPath, targetPath);
      return this.setState({
        status: 'downloaded',
        downloadedPath: targetPath,
        progress: {
          percent: 100,
          transferred,
          total: expectedTotal || transferred,
          bytesPerSecond: 0,
        },
        error: null,
      });
    } catch (error) {
      await rm(partPath, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
    }
  }

  private async verifyFileIntegrity(
    filePath: string,
    expectedSha512: string,
    expectedSize: number | null,
  ): Promise<boolean> {
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.size === 0 || info.size > MAX_DOWNLOAD_BYTES) return false;
      if (expectedSize !== null && info.size !== expectedSize) return false;
      const bytes = await readFile(filePath);
      return createHash('sha512').update(bytes).digest('base64') === expectedSha512;
    } catch {
      return false;
    }
  }

  public cancelDownload(): UpdateSnapshot {
    if (this.state.status !== 'downloading') return this.getSnapshot();
    this.activeAbortController?.abort(Object.assign(new Error('UPDATE_DOWNLOAD_CANCELLED'), { name: 'AbortError' }));
    this.activeEuCancellation?.cancel();
    return this.setState({
      status: this.state.available ? 'available' : 'idle',
      progress: null,
      error: null,
    });
  }

  public async skipVersion(version?: string | null): Promise<UpdateSnapshot> {
    const target = (version ?? this.state.available?.version ?? null);
    const saved = await this.deps.savePreferences({ skippedVersion: target });
    this.applyPreferencesToState(saved);
    if (target && this.state.available?.version === target && this.state.status === 'available') {
      return this.setState({
        status: 'idle',
        available: null,
        error: null,
        blockers: [],
      });
    }
    return this.setState({});
  }

  public async installUpdate(): Promise<UpdateSnapshot> {
    await this.initialize();
    if (this.installInFlight) return await this.installInFlight;

    if (this.state.status !== 'downloaded' && this.state.status !== 'blocked') {
      return this.setState({
        status: 'error',
        error: '更新尚未下载完成，无法启动安装。',
      });
    }
    const available = this.state.available;
    if (!available) {
      return this.setState({
        status: 'error',
        error: '缺少待安装的新版本信息，请重新检查更新。',
      });
    }

    const operation = (async (): Promise<UpdateSnapshot> => {
      this.setState({ status: 'checking_guard', blockers: [], error: null });

      let readiness: UpdateReadinessResult;
      try {
        readiness = await this.deps.checkReadiness();
      } catch (error) {
        const blocker: UpdateBlocker = {
          code: 'SERVICE_STATUS_UNKNOWN',
          scope: 'service',
          message: `升级前安全检查失败：${formatError(error)}`,
        };
        return this.setState({
          status: 'blocked',
          blockers: [blocker],
        });
      }

      if (!readiness.ready) {
        this.log(`升级前门禁拦截：${readiness.blockers.map((b) => b.code).join(', ')}`);
        return this.setState({
          status: 'blocked',
          blockers: readiness.blockers,
        });
      }

      this.setState({ status: 'installing', blockers: [], error: null });

      try {
        await this.writeInstallReceipt(available.version, this.state.downloadedPath);
        await this.deps.prepareBeforeInstall(readiness);

        if (this.usesElectronUpdaterEngine()) {
          if (!this.autoUpdaterInstance) {
            throw new Error('更新引擎未就绪');
          }
          this.autoUpdaterInstance.quitAndInstall(false, true);
          return this.getSnapshot();
        }

        // macOS 无证书模式：校验已下载 DMG 存在后自动挂载打开，引导拖入 Applications。
        if (!this.state.downloadedPath || !existsSync(this.state.downloadedPath)) {
          throw new Error('已下载的 DMG 安装包不存在，请重新下载');
        }
        const openError = await this.deps.openDownloadedInstaller(this.state.downloadedPath);
        if (openError) {
          throw new Error(`无法自动打开 DMG 安装包：${openError}`);
        }
        return this.setState({
          status: 'installing',
          manualInstallOpened: true,
          error: null,
        });
      } catch (error) {
        await rm(this.receiptPath, { force: true }).catch(() => undefined);
        const message = `启动安装失败：${formatError(error)}`;
        this.log(message);
        return this.setState({
          status: 'error',
          error: message,
        });
      }
    })().finally(() => {
      if (this.installInFlight === operation) this.installInFlight = null;
    });

    this.installInFlight = operation;
    return await operation;
  }

  public quitForManualInstall(): void {
    this.deps.quitApplication();
  }

  public async openReleasePage(): Promise<void> {
    const url = this.state.available?.releasePageUrl ?? this.state.releasePageUrl ?? this.defaultReleasesUrl();
    assertSafeUpdateUrl(url, false);
    await this.deps.openExternalUrl(url);
  }

  private resolveFetchFn(): UpdaterFetchFn {
    if (this.deps.fetchFn) return this.deps.fetchFn;
    return async (input, init) => {
      const response = await globalThis.fetch(input, init);
      return response as unknown as UpdaterFetchResponse;
    };
  }
}
