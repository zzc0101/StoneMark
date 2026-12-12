import net from 'node:net';

const maxLine = 1_048_576;
export function connectPipe(endpoint: string, request: object, timeoutMs = 3000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let data = '';
    let settled = false;
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('连接工作区服务超时')), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk: string) => {
      data += chunk;
      if (Buffer.byteLength(data, 'utf8') > maxLine) finish(new Error('工作区服务响应超出限制'));
      else if (data.includes('\n')) {
        const line = data.slice(0, data.indexOf('\n'));
        try {
          const envelope = JSON.parse(line) as { ok?: boolean; result?: unknown; error?: { message: string; code: string } };
          if (envelope.ok === true && Object.hasOwn(envelope, 'result')) finish(undefined, envelope.result);
          else if (envelope.ok === false && envelope.error) finish(Object.assign(new Error(envelope.error.message), { code: envelope.error.code }));
          else finish(new Error('工作区服务响应包络无效'));
        } catch (error) { finish(error instanceof Error ? error : new Error('工作区服务响应格式无效')); }
      }
    });
    socket.on('end', () => { if (!settled) finish(new Error(data ? '工作区服务响应缺少换行' : '工作区服务提前断开')); });
    socket.on('error', e => finish(new Error(`工作区服务连接失败：${e.message}`)));
  });
}
