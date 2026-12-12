import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { randomInt } from 'node:crypto';
import { projectSchema } from '../src/contracts/index.js';
import { contentSecurityPolicy, createPreviewSession, isPreviewRequestAllowed, listenPreviewServer } from '../src/desktop/preview-server.js';

test('网络策略只允许自身origin与显式登记的HTTP(S)来源', () => {
  const allowed = ['https://api.example.test'];
  assert.equal(isPreviewRequestAllowed('http://127.0.0.1:9000/orders.html', 'http://127.0.0.1:9000', allowed, 'mainFrame'), true);
  assert.equal(isPreviewRequestAllowed('https://api.example.test/v1/orders', 'http://127.0.0.1:9000', allowed, 'xhr'), true);
  assert.equal(isPreviewRequestAllowed('https://api.example.test/redirected', 'http://127.0.0.1:9000', allowed, 'xhr'), true);
  assert.equal(isPreviewRequestAllowed('https://other.example.test/v1/orders', 'http://127.0.0.1:9000', allowed, 'xhr'), false);
  assert.equal(isPreviewRequestAllowed('https://api.example.test/', 'http://127.0.0.1:9000', allowed, 'mainFrame'), false);
  assert.equal(isPreviewRequestAllowed('https://api.example.test/embed', 'http://127.0.0.1:9000', allowed, 'subFrame'), false);
  assert.equal(isPreviewRequestAllowed('file:///secret', 'http://127.0.0.1:9000', allowed, 'xhr'), false);
  assert.equal(isPreviewRequestAllowed('about:blank', 'http://127.0.0.1:9000', allowed, 'mainFrame'), true);
  assert.equal(isPreviewRequestAllowed('about:blank', 'http://127.0.0.1:9000', allowed, 'xhr'), false);
  assert.match(contentSecurityPolicy(allowed), /connect-src 'self' https:\/\/api\.example\.test/);
  for (const directive of ['script-src', 'style-src', 'img-src', 'font-src', 'media-src']) {
    assert.match(contentSecurityPolicy(allowed), new RegExp(`${directive}[^;]*https:\\/\\/api\\.example\\.test`));
  }
  assert.throws(() => contentSecurityPolicy(['https://api.example.test/private']), /HTTP\(S\) origin/);
});

test('登记的loopback来源同时通过预览CSP与资源策略，未登记来源和跨站frame仍被拒', async () => {
  const requested: string[] = [];
  const external = createServer((request, response) => {
    requested.push(request.url ?? '/');
    response.writeHead(200, { 'content-type': request.url?.endsWith('.css') ? 'text/css' : 'application/octet-stream' });
    response.end('本机测试资源');
  });
  await new Promise<void>((resolve, reject) => {
    external.once('error', reject);
    external.listen(0, '127.0.0.1', resolve);
  });
  const address = external.address();
  assert.ok(address && typeof address === 'object');
  const externalOrigin = `http://127.0.0.1:${address.port}`;
  const allowed = [externalOrigin];
  const projectRoot = path.resolve('samples/orders-r18');
  const project = projectSchema.parse(JSON.parse(await readFile(path.join(projectRoot, 'stonemark.project.json'), 'utf8')));
  const preview = await createPreviewSession({ revision: 'R18', project, root: projectRoot, allowedOrigins: allowed });
  try {
    const ticket = await fetch(preview.urlFor('orders.list', null), { redirect: 'manual' });
    const cookie = ticket.headers.get('set-cookie')!.split(';', 1)[0]!;
    const page = await fetch(new URL(ticket.headers.get('location')!, preview.origin), { headers: { cookie } });
    const policy = page.headers.get('content-security-policy')!;
    for (const directive of ['script-src', 'style-src', 'img-src', 'font-src', 'media-src', 'connect-src']) {
      assert.match(policy, new RegExp(`${directive}[^;]*${externalOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }

    for (const [resourceType, resourcePath] of [
      ['stylesheet', '/fixture.css'], ['script', '/fixture.js'], ['image', '/fixture.png'],
      ['font', '/fixture.woff2'], ['media', '/fixture.mp4'], ['xhr', '/api/status'],
    ] as const) {
      assert.equal(isPreviewRequestAllowed(`${externalOrigin}${resourcePath}`, preview.origin, allowed, resourceType), true);
      const response = await fetch(`${externalOrigin}${resourcePath}`);
      assert.equal(response.status, 200);
    }
    const unlistedOrigin = `http://localhost:${address.port}`;
    assert.equal(isPreviewRequestAllowed(`${unlistedOrigin}/fixture.js`, preview.origin, allowed, 'script'), false);
    assert.equal(isPreviewRequestAllowed(`${externalOrigin}/navigate`, preview.origin, allowed, 'mainFrame'), false);
    assert.equal(isPreviewRequestAllowed(`${externalOrigin}/frame`, preview.origin, allowed, 'subFrame'), false);
    assert.deepEqual(requested, ['/fixture.css', '/fixture.js', '/fixture.png', '/fixture.woff2', '/fixture.mp4', '/api/status']);
  } finally {
    await preview.close();
    await new Promise<void>((resolve, reject) => external.close(error => error ? reject(error) : resolve()));
  }
});

test('预览会话可读清单、页面及其资源，拒绝越界与未登记文件', async () => {
  const root = path.resolve('samples/orders-r18');
  const project = projectSchema.parse(JSON.parse(await readFile(path.join(root, 'stonemark.project.json'), 'utf8')));
  const preview = await createPreviewSession({ revision: 'R18', project, root });
  try {
    const previewPort = Number(new URL(preview.origin).port);
    assert.ok(previewPort >= 49152 && previewPort <= 65535, '预览应使用浏览器兼容的高位端口');
    const entry = new URL(preview.urlFor('orders.list', 'review-failure'));
    const laterUrl = preview.urlFor('orders.list', 'review-failure');
    assert.match(laterUrl, /stonemarkScenario=review-failure/);
    assert.match(preview.urlForPath('modules/orders/list.html', 'review-failure'), /modules%2Forders%2Flist.html|modules\/orders\/list.html/);
    assert.throws(() => preview.urlForPath('../outside.html', 'review-failure'), /固定修订中没有该HTML页面/);
    const ticketResponse = await fetch(entry, { redirect: 'manual' }).catch((error: Error & { cause?: unknown }) => { throw new Error(`入口请求失败：${String(error.cause)}`); });
    assert.equal(ticketResponse.status, 302);
    assert.match(ticketResponse.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/);
    assert.equal((await fetch(entry, { redirect: 'manual' })).status, 403);
    const cookie = ticketResponse.headers.get('set-cookie')!.split(';', 1)[0]!;
    const pageUrl = new URL(ticketResponse.headers.get('location')!, preview.origin);
    const entryHit = preview.waitForRequest(1000);
    const page = await fetch(pageUrl, { headers: { cookie } });
    assert.equal((await entryHit)?.path, 'modules/orders/list.html');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /订单列表/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy')!, /form-action 'self'; base-uri 'self'/);
    const drifted = new URL(pageUrl); drifted.searchParams.set('keep', 'yes'); drifted.searchParams.set('stonemarkScenario', 'other');
    const normalized = await fetch(drifted, { headers: { cookie }, redirect: 'manual' });
    assert.equal(normalized.status, 302);
    const normalizedUrl = new URL(normalized.headers.get('location')!, preview.origin);
    assert.equal(normalizedUrl.pathname, pageUrl.pathname);
    assert.equal(normalizedUrl.searchParams.get('keep'), 'yes');
    assert.equal(normalizedUrl.searchParams.get('stonemarkScenario'), 'review-failure');
    const duplicate = new URL(pageUrl); duplicate.searchParams.append('stonemarkScenario', 'other');
    const duplicateResponse = await fetch(duplicate, { headers: { cookie }, redirect: 'manual' });
    assert.equal(duplicateResponse.status, 302);
    assert.deepEqual(new URL(duplicateResponse.headers.get('location')!, preview.origin).searchParams.getAll('stonemarkScenario'), ['review-failure']);
    const second = await createPreviewSession({ revision: 'R18', project, root });
    const secondOrigin = second.origin;
    try {
      assert.notEqual(second.origin, preview.origin, '并行会话应使用各自的端口');
      const secondTicket = await fetch(second.urlFor('orders.list', null), { redirect: 'manual' });
      const secondCookie = secondTicket.headers.get('set-cookie')!.split(';', 1)[0]!;
      const secondPage = new URL(secondTicket.headers.get('location')!, second.origin);
      secondPage.searchParams.set('stonemarkScenario', 'review-failure');
      const secondNormalized = await fetch(secondPage, { headers: { cookie: secondCookie }, redirect: 'manual' });
      assert.equal(secondNormalized.status, 302);
      assert.equal(secondNormalized.headers.get('location'), secondTicket.headers.get('location'));
      assert.equal((await fetch(pageUrl, { headers: { cookie: secondCookie } })).status, 403);
    } finally { await second.close(); }
    await assert.rejects(fetch(secondOrigin), '关闭后的独立预览会话应停止接受请求');
    const style = await fetch(new URL('/shared/stonemark.css', preview.origin), { headers: { cookie } });
    assert.equal(style.status, 200);
    const manifest = await fetch(new URL('/stonemark.project.json', preview.origin), { headers: { cookie } });
    assert.equal(manifest.status, 200);
    assert.equal((await fetch(new URL('/modules/orders/unregistered.html', preview.origin), { headers: { cookie } })).status, 404);
    assert.equal((await fetch(new URL('/%2e%2e/secret', preview.origin), { headers: { cookie } })).status, 404);
    assert.equal((await fetch(new URL('/shared/stonemark.css', preview.origin))).status, 403);
    assert.equal(preview.cookie.name.startsWith('stonemark_'), true);
  } finally { await preview.close(); }
});

class MockPreviewServer extends EventEmitter {
  readonly attemptedPorts: number[] = [];
  private resultIndex = 0;
  constructor(private readonly results: Array<NodeJS.ErrnoException | null>) { super(); }
  listen(port: number): this {
    this.attemptedPorts.push(port);
    const result = this.results[this.resultIndex++];
    queueMicrotask(() => {
      if (result) this.emit('error', result);
      else this.emit('listening');
    });
    return this;
  }
}

test('端口分配覆盖允许边界，冲突后有界重试并清理监听器', async () => {
  const occupied = Object.assign(new Error('端口正被占用'), { code: 'EADDRINUSE' }) as NodeJS.ErrnoException;
  const reserved = Object.assign(new Error('系统保留端口'), { code: 'EACCES' }) as NodeJS.ErrnoException;
  const server = new MockPreviewServer([occupied, reserved, null]);
  const candidates = [49152, 65535, 52800];
  let index = 0;
  const selected = await listenPreviewServer(server as unknown as import('node:http').Server, () => candidates[index++]!, 3);
  assert.equal(selected, 52800);
  assert.deepEqual(server.attemptedPorts, candidates);
  assert.equal(server.listenerCount('error'), 0);
  assert.equal(server.listenerCount('listening'), 0);
});

test('不可重试监听错误立即返回且同步失败不会留下监听器', async () => {
  const invalid = Object.assign(new Error('参数错误'), { code: 'EINVAL' }) as NodeJS.ErrnoException;
  const server = new MockPreviewServer([invalid]);
  await assert.rejects(listenPreviewServer(server as unknown as import('node:http').Server, () => 50000), error => error === invalid);
  assert.deepEqual(server.attemptedPorts, [50000]);
  assert.equal(server.listenerCount('error'), 0);
  assert.equal(server.listenerCount('listening'), 0);

  const synchronous = new MockPreviewServer([]);
  synchronous.listen = function(port: number) {
    this.attemptedPorts.push(port);
    throw invalid;
  };
  await assert.rejects(listenPreviewServer(synchronous as unknown as import('node:http').Server, () => 50001), error => error === invalid);
  assert.equal(synchronous.listenerCount('error'), 0);
  assert.equal(synchronous.listenerCount('listening'), 0);
});

test('高位候选耗尽后以中文失败且不超过重试上限', async () => {
  const occupied = Object.assign(new Error('端口正被占用'), { code: 'EADDRINUSE' }) as NodeJS.ErrnoException;
  const server = new MockPreviewServer(Array.from({ length: 4 }, () => occupied));
  let candidate = 52000;
  await assert.rejects(
    listenPreviewServer(server as unknown as import('node:http').Server, () => candidate++, 4),
    /无法绑定本机预览端口.*已尝试 4 个高位端口/u,
  );
  assert.equal(server.attemptedPorts.length, 4);
  assert.equal(server.listenerCount('error'), 0);
  assert.equal(server.listenerCount('listening'), 0);
  await assert.rejects(listenPreviewServer(new MockPreviewServer([]) as unknown as import('node:http').Server, () => 49151), /超出允许范围/u);

  const defaultLimitServer = new MockPreviewServer(Array.from({ length: 16 }, () => occupied));
  let selectedCount = 0;
  await assert.rejects(
    listenPreviewServer(defaultLimitServer as unknown as import('node:http').Server, () => 53000 + selectedCount++),
    /已尝试 16 个高位端口/u,
  );
  assert.equal(selectedCount, 16);
  assert.equal(defaultLimitServer.listenerCount('error'), 0);
  assert.equal(defaultLimitServer.listenerCount('listening'), 0);
});

test('真实 HTTP 服务器在自有端口冲突后可重新绑定并提供预览请求', async () => {
  const blocker = createServer((_request, response) => response.writeHead(204).end());
  const contender = createServer((request, response) => {
    if (request.headers.host?.startsWith('127.0.0.1:')) response.writeHead(200).end('本机预览已就绪');
    else response.writeHead(421).end();
  });
  const initialErrorListeners = contender.listenerCount('error');
  const initialListeningListeners = contender.listenerCount('listening');
  const close = async (server: ReturnType<typeof createServer>) => {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };

  try {
    let blockedPort: number | undefined;
    for (let attempt = 0; attempt < 64 && blockedPort === undefined; attempt++) {
      const candidate = randomInt(49152, 65536);
      try { blockedPort = await listenPreviewServer(blocker, () => candidate, 1); }
      catch (error) {
        if (!(error instanceof Error) || !error.message.includes('无法绑定本机预览端口')) throw error;
      }
    }
    assert.ok(blockedPort !== undefined, '测试应先成功占用一个自有高位端口');
    const blockedAddress = blocker.address();
    assert.ok(blockedAddress && typeof blockedAddress === 'object');
    assert.equal(blockedAddress.port, blockedPort);

    let candidateCount = 0;
    const contenderPort = await listenPreviewServer(contender, () => {
      candidateCount++;
      return candidateCount === 1 ? blockedPort! : randomInt(49152, 65536);
    });
    assert.notEqual(contenderPort, blockedPort);
    const contenderAddress = contender.address();
    assert.ok(contenderAddress && typeof contenderAddress === 'object');
    assert.equal(contenderAddress.port, contenderPort);
    assert.ok(candidateCount >= 2, '第二台服务器必须实际经历首次端口冲突');
    assert.equal(contender.listenerCount('error'), initialErrorListeners);
    assert.equal(contender.listenerCount('listening'), initialListeningListeners);

    const response = await fetch(`http://127.0.0.1:${contenderPort}/`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '本机预览已就绪');
    const blockerResponse = await fetch(`http://127.0.0.1:${blockedPort}/`);
    assert.equal(blockerResponse.status, 204, '端口占用者应保持监听');
  } finally {
    await close(contender);
    await close(blocker);
  }
});
