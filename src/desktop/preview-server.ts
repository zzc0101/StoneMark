import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { realpath, readFile } from 'node:fs/promises';
import { randomBytes, randomInt } from 'node:crypto';
import { pathSchema, projectPagePath, type Project } from '../contracts/index.js';
import { normalizeAllowedOrigins } from '../contracts/workspace-settings.js';

export type PreviewRevision = 'R17' | 'R18';
export type PreviewSession = { revision: string; project: Project; root?: string; files?: {path:string;sha256:string;sizeBytes:number}[]; readObject?:(file:{path:string;sha256:string;sizeBytes:number})=>Promise<Uint8Array>; allowedOrigins?: string[] };
const privateNames = new Set(['.stonemark', '.git', '.codex', '.claude', '.deepseek']);
const previewPortMinimum = 49152;
const previewPortMaximum = 65535;
const previewPortAttempts = 16;

function randomPreviewPort(): number {
  return randomInt(previewPortMinimum, previewPortMaximum + 1);
}

function isRetryablePortError(value: unknown): value is NodeJS.ErrnoException {
  if (!value || typeof value !== 'object') return false;
  const code = (value as NodeJS.ErrnoException).code;
  return code === 'EADDRINUSE' || code === 'EACCES' || code === 'EADDRNOTAVAIL';
}

/** 直接尝试绑定候选端口；不先探测再关闭，避免端口检查与绑定之间的竞争。 */
export async function listenPreviewServer(
  server: Server,
  choosePort: () => number = randomPreviewPort,
  attempts = previewPortAttempts,
): Promise<number> {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > previewPortAttempts) {
    throw new Error('预览端口重试次数无效');
  }
  let lastCode = '未知错误';
  for (let attempt = 0; attempt < attempts; attempt++) {
    const port = choosePort();
    if (!Number.isSafeInteger(port) || port < previewPortMinimum || port > previewPortMaximum) {
      throw new Error('预览端口候选值超出允许范围');
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const onListening = () => {
          server.removeListener('error', onError);
          server.removeListener('listening', onListening);
          resolve();
        };
        const onError = (cause: NodeJS.ErrnoException) => {
          server.removeListener('error', onError);
          server.removeListener('listening', onListening);
          reject(cause);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        try { server.listen(port, '127.0.0.1'); }
        catch (cause) {
          server.removeListener('error', onError);
          server.removeListener('listening', onListening);
          reject(cause);
        }
      });
      return port;
    } catch (cause) {
      if (!isRetryablePortError(cause)) throw cause;
      lastCode = cause.code || lastCode;
    }
  }
  throw new Error(`无法绑定本机预览端口：已尝试 ${attempts} 个高位端口，最后错误为 ${lastCode}。请关闭占用端口的程序后重试。`);
}

function contentType(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (/\.(?:js|mjs|cjs)$/.test(lower)) return 'text/javascript; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (/\.png$/.test(lower)) return 'image/png';
  if (/\.(?:jpg|jpeg)$/.test(lower)) return 'image/jpeg';
  if (/\.gif$/.test(lower)) return 'image/gif';
  if (/\.webp$/.test(lower)) return 'image/webp';
  if (/\.avif$/.test(lower)) return 'image/avif';
  if (/\.ico$/.test(lower)) return 'image/x-icon';
  if (lower.endsWith('.woff2')) return 'font/woff2';
  if (lower.endsWith('.woff')) return 'font/woff';
  if (/\.(?:ttf|otf)$/.test(lower)) return lower.endsWith('.ttf') ? 'font/ttf' : 'font/otf';
  if (/\.mp4$/.test(lower)) return 'video/mp4';
  if (/\.webm$/.test(lower)) return 'video/webm';
  if (/\.mp3$/.test(lower)) return 'audio/mpeg';
  if (/\.ogg$/.test(lower)) return 'audio/ogg';
  if (/\.wav$/.test(lower)) return 'audio/wav';
  return 'application/octet-stream';
}
function declared(project: Project, relative: string): boolean {
  if (relative === 'stonemark.project.json') return true;
  if (project.modules.some((module) => module.pages.some((page) => projectPagePath(module.directory, page.path) === relative))) return true;
  return (project.resourceRoots ?? []).some((root) => relative === root || relative.startsWith(`${root}/`));
}
function decodePath(pathname: string): string | null {
  try {
    const decoded = decodeURIComponent(pathname.replace(/^\//, ''));
    const segments = decoded.split('/');
    if (!decoded || decoded.includes('\\') || decoded.startsWith('/') || /^[a-z]:/i.test(decoded)) return null;
    if (segments.some((segment) => !segment || segment === '.' || segment === '..' || privateNames.has(segment.toLowerCase()))) return null;
    return decoded;
  } catch { return null; }
}

export async function createPreviewSession(input: PreviewSession): Promise<{
  urlFor(pageId: string, scenarioId: string | null): string;
  urlForPath(relative: string, scenarioId: string | null): string;
  origin: string;
  cookie: { name: string; value: string };
  allowedOrigins: string[];
  close(): Promise<void>;
  waitForRequest(timeoutMs?: number): Promise<{ userAgent: string; path: string } | null>;
}> {
  const allowedOrigins = normalizeAllowedOrigins(input.allowedOrigins ?? []);
  const root = input.root ? await realpath(input.root) : undefined;
  const frozenFiles = new Map((input.files ?? []).map(file => [file.path, file]));
  if (!root && (!input.readObject || !frozenFiles.size)) throw new Error('固定修订资源不可用');
  const cookie = { name: `stonemark_${randomBytes(10).toString('hex')}`, value: randomBytes(32).toString('hex') };
  const entryTicket = randomBytes(32).toString('hex');
  let ticketConsumed = false;
  let origin = '';
  let resolveHit: (value: { userAgent: string; path: string } | null) => void = () => undefined;
  let hitTimer: ReturnType<typeof setTimeout> | undefined;
  let hitPromise: Promise<{ userAgent: string; path: string } | null> | null = null;
  let selectedEntry: { relative: string; scenarioId: string | null } | undefined;
  const securityHeaders = {
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
  const cookieHeader = `${cookie.name}=${cookie.value}; HttpOnly; SameSite=Strict; Path=/`;
  const server: Server = createServer(async (request, response) => {
    try {
      if (!origin || request.headers.host !== new URL(origin).host) { response.writeHead(421, securityHeaders).end(); return; }
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { ...securityHeaders, allow: 'GET, HEAD' }).end(); return; }
      const url = new URL(request.url ?? '/', origin);
      if (request.method === 'GET' && url.pathname === '/' && !ticketConsumed && entryTicket && url.searchParams.get('ticket') === entryTicket) {
        ticketConsumed = true;
        const entry = selectedEntry;
        if (!entry) { response.writeHead(404, securityHeaders).end('预览入口未选择'); return; }
        const destination = new URL(`/${entry.relative.split('/').map(encodeURIComponent).join('/')}`, origin);
        if (entry.scenarioId) destination.searchParams.set('stonemarkScenario', entry.scenarioId);
        response.writeHead(302, { ...securityHeaders, location: `${destination.pathname}${destination.search}`, 'set-cookie': cookieHeader }).end();
        return;
      }
      const sessionValue = request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${cookie.name}=`))?.slice(cookie.name.length + 1);
      if (sessionValue !== cookie.value) { response.writeHead(403, securityHeaders).end('拒绝访问'); return; }
      const relative = decodePath(url.pathname);
      if (!relative || !pathSchema.safeParse(relative).success || (root ? !declared(input.project, relative) : !frozenFiles.has(relative))) { response.writeHead(404, securityHeaders).end('文件未登记'); return; }
      if (/\.html?$/i.test(relative)) {
        const chosen = selectedEntry?.scenarioId ?? null;
        const requested = url.searchParams.getAll('stonemarkScenario');
        if ((chosen && (requested.length !== 1 || requested[0] !== chosen)) || (!chosen && requested.length > 0)) {
          url.searchParams.delete('stonemarkScenario');
          if (chosen) url.searchParams.set('stonemarkScenario', chosen);
          response.writeHead(302, { ...securityHeaders, location: `${url.pathname}${url.search}`, 'set-cookie': cookieHeader }).end();
          return;
        }
      }
      let body: Buffer;
      if (root) {
        const target = path.resolve(root, ...relative.split('/'));
        if (!target.startsWith(`${root}${path.sep}`)) { response.writeHead(403).end(); return; }
        const actual = await realpath(target);
        if (!actual.startsWith(`${root}${path.sep}`)) { response.writeHead(403).end('路径越界'); return; }
        const actualRelative = path.relative(root, actual).split(path.sep);
        if (actualRelative.some((segment) => privateNames.has(segment.toLowerCase()))) { response.writeHead(403).end('禁止访问私有目录'); return; }
        body = await readFile(actual);
      } else {
        const file = frozenFiles.get(relative);
        if (!file || !input.readObject) { response.writeHead(404).end('文件未登记'); return; }
        const bytes = Buffer.from(await input.readObject(file));
        if (bytes.byteLength !== file.sizeBytes) { response.writeHead(404).end('固定修订资源不可用'); return; }
        body = bytes;
      }
      response.writeHead(200, {
        ...securityHeaders, 'content-type': contentType(relative), 'set-cookie': cookieHeader,
        'content-security-policy': contentSecurityPolicy(allowedOrigins),
      }).end(request.method === 'HEAD' ? undefined : body);
      if (hitPromise && request.method === 'GET' && relative === selectedEntry?.relative && relative.toLowerCase().endsWith('.html')) {
        if (hitTimer) clearTimeout(hitTimer);
        resolveHit({ userAgent: request.headers['user-agent'] ?? '', path: relative });
      }
    } catch { response.writeHead(404, securityHeaders).end('文件不可用'); }
  });
  await listenPreviewServer(server);
  const address = server.address() as { port: number };
  origin = `http://127.0.0.1:${address.port}`;
  const pagePath = (pageId: string) => {
    for (const module of input.project.modules) {
      const page = module.pages.find((item) => item.id === pageId);
      if (page) return projectPagePath(module.directory, page.path);
    }
    throw new Error(`项目清单未声明页面：${pageId}`);
  };
  let ticketUrlUsed = false;
  const urlForRelative = (relative: string, scenarioId: string | null) => {
    if (!pathSchema.safeParse(relative).success || !/\.html?$/i.test(relative) || (root ? !declared(input.project, relative) : !frozenFiles.has(relative))) throw new Error(`固定修订中没有该HTML页面：${relative}`);
    if (scenarioId && !input.project.scenarios?.some((item) => item.id === scenarioId)) throw new Error(`演示场景已删除或未登记：${scenarioId}`);
    if (!ticketUrlUsed) {
      selectedEntry = { relative, scenarioId };
      ticketUrlUsed = true;
      const entry = new URL('/', origin);
      entry.searchParams.set('ticket', entryTicket);
      return entry.href;
    }
    if (!selectedEntry || selectedEntry.scenarioId !== scenarioId) throw new Error('预览场景已固定，切换场景请新建预览会话');
    const url = new URL(`/${relative.split('/').map(encodeURIComponent).join('/')}`, origin);
    if (selectedEntry.scenarioId) url.searchParams.set('stonemarkScenario', selectedEntry.scenarioId);
    return url.href;
  };
  return {
    origin, cookie, allowedOrigins,
    urlFor(pageId, scenarioId) {
      return urlForRelative(pagePath(pageId), scenarioId);
    },
    urlForPath(relative, scenarioId) { return urlForRelative(relative, scenarioId); },
    waitForRequest(timeoutMs = 5000) {
      hitPromise ??= new Promise((resolve) => { resolveHit = resolve; hitTimer = setTimeout(() => resolve(null), timeoutMs); });
      return hitPromise;
    },
    close() { if (hitTimer) clearTimeout(hitTimer); resolveHit(null); return new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }); },
  };
}

export function contentSecurityPolicy(allowedOrigins: string[]): string {
  const origins = normalizeAllowedOrigins(allowedOrigins);
  const sources = ["'self'", ...origins].join(' ');
  return `default-src 'self'; img-src ${sources} data:; style-src ${sources} 'unsafe-inline'; script-src ${sources} 'unsafe-inline'; font-src ${sources} data:; media-src ${sources} data:; connect-src ${sources}; form-action 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'`;
}

export function isPreviewRequestAllowed(urlValue: string, previewOrigin: string, allowedOrigins: string[], resourceType?: string): boolean {
  if (urlValue === 'about:blank') return resourceType === 'mainFrame';
  let requestOrigin: string;
  let ownOrigin: string;
  try {
    const url = new URL(urlValue);
    const origin = new URL(previewOrigin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    requestOrigin = url.origin;
    ownOrigin = origin.origin;
  } catch { return false; }
  if (requestOrigin === ownOrigin) return true;
  if (resourceType === 'mainFrame' || resourceType === 'subFrame') return false;
  return normalizeAllowedOrigins(allowedOrigins).includes(requestOrigin);
}
