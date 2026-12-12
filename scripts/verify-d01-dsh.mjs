import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { realpath } from 'node:fs/promises';

const root = process.cwd();
const hosts = path.join(root, '.artifacts', 'd01', 'hosts');
const resultPath = path.join(hosts, 'dsh-verification.json');
const node = path.join(hosts, 'dsh-node', 'node.exe');
const dsh = path.join(hosts, 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const mcp = path.join(root, 'dist', 'mcp-cli', 'main.js');
const serviceMain = path.join(root, 'dist', 'workspace-service', 'main.js');
const pipe = `\\\\.\\pipe\\stonemark-dsh-${process.pid}-${Date.now()}`;
const temporary = await mkdtemp(path.join(hosts, 'dsh-verify-'));
const home = path.join(temporary, 'home');
const cwd = path.join(temporary, 'workspace');
const wrapperPath = path.join(temporary, 'mcp-observer.mjs');
const observedPath = path.join(temporary, 'mcp-observed.json');
await mkdir(path.join(home, 'profiles', 'sdk'), { recursive: true });
await mkdir(cwd, { recursive: true });
await writeFile(wrapperPath, `
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
const methods = [];
const outcomes = [];
const pending = new Map();
let toChild = '';
let fromChild = '';
const persist = () => writeFile(process.env.STONEMARK_D01_OBSERVED, JSON.stringify({ methods, outcomes }), 'utf8').catch(() => {});
const child = spawn(process.env.STONEMARK_D01_NODE, [process.env.STONEMARK_D01_MCP], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env, windowsHide: true });
const parseLines = (state, chunk, handler) => {
  state.value += chunk;
  for (;;) { const i = state.value.indexOf('\\n'); if (i < 0) break; const line = state.value.slice(0, i).trim(); state.value = state.value.slice(i + 1); if (!line) continue; try { handler(JSON.parse(line)); } catch {} }
};
const outState = { value: '' };
child.stdout.setEncoding('utf8');
child.stdout.on('data', chunk => { process.stdout.write(chunk); parseLines(outState, chunk, msg => {
  const key = Object.hasOwn(msg, 'id') ? JSON.stringify(msg.id) : undefined;
  const method = key === undefined ? undefined : pending.get(key);
  if (method) {
    pending.delete(key);
    const outcome = { method };
    if (method === 'tools/list' && Array.isArray(msg.result?.tools)) outcome.toolNames = msg.result.tools.map(tool => tool.name).filter(name => typeof name === 'string');
    if (msg.error) outcome.errorCode = Number.isFinite(msg.error.code) ? msg.error.code : null;
    outcomes.push(outcome);
    void persist();
  }
}); });
const inState = { value: '' };
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { parseLines(inState, chunk, msg => {
  if (typeof msg.method === 'string') {
    methods.push(msg.method);
    if (Object.hasOwn(msg, 'id')) pending.set(JSON.stringify(msg.id), msg.method);
    void persist();
  }
}); child.stdin.write(chunk); });
process.stdin.on('end', () => child.stdin.end());
child.on('exit', code => process.exit(code ?? 0));
`, 'utf8');

const evidence = {
  task: 'D01 DeepSeek Harness SDK 实际启动验证',
  package: '@deepseek-ai/dsh@0.2.2-rc.1',
  results: [],
};
let service;
let sdk;
let wrapper;

function safeEnv(extra = {}) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { ...env, ...extra };
}

function observe(child) {
  let buffer = '';
  const messages = [];
  const stderr = [];
  const waiters = new Set();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (;;) {
      const index = buffer.indexOf('\n');
      if (index < 0) break;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      try { messages.push(JSON.parse(line)); } catch { /* 保留 stdout 协议边界，不记录原文 */ }
      for (const wake of waiters) wake();
      waiters.clear();
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => stderr.push(chunk));
  return {
    messages,
    stderr,
    request(method, params = {}, timeoutMs = 15000) {
      const id = `${Date.now()}-${Math.random()}`;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${method} 请求超时`)), timeoutMs);
        const check = () => {
          const index = messages.findIndex(item => item.id === id);
          if (index >= 0) {
            clearTimeout(timer);
            resolve(messages.splice(index, 1)[0]);
          } else if (child.exitCode !== null) {
            clearTimeout(timer);
            reject(new Error(`${method} 前进程退出，代码 ${child.exitCode}`));
          } else waiters.add(check);
        };
        check();
      });
    },
  };
}

function waitForExit(child, timeoutMs = 10000) {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return Promise.race([
    once(child, 'exit').then(([code]) => code),
    delay(timeoutMs).then(() => null),
  ]);
}

try {
  const patch = [{ insert: [{
    id: 'mcp-stonemark', name: '@deepseek-ai/dsh-mcp-client',
    config: { serverName: 'stonemark', transport: 'stdio', command: node, args: [wrapperPath], env: { STONEMARK_PIPE: pipe, STONEMARK_D01_NODE: process.execPath, STONEMARK_D01_MCP: mcp, STONEMARK_D01_OBSERVED: observedPath } },
  }] }];
  await writeFile(path.join(home, 'profiles', 'sdk', 'cordis.patch.yml'), JSON.stringify(patch), 'utf8');

  service = spawn(process.execPath, ['--experimental-sqlite', serviceMain], { cwd: root, env: safeEnv({ STONEMARK_PIPE: pipe, STONEMARK_DATA_DIR: path.join(temporary, 'service-data') }), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let serviceLog = '';
  service.stderr.setEncoding('utf8');
  service.stderr.on('data', chunk => { serviceLog = (serviceLog + chunk).slice(-4000); });
  const serviceReady = await Promise.race([
    new Promise(resolve => service.stderr.on('data', chunk => { if ((serviceLog + chunk).includes(pipe)) resolve(true); })),
    delay(12000).then(() => false),
  ]);
  evidence.results.push({ check: 'StoneMark 工作区服务', status: serviceReady ? '运行中' : '失败', evidence: serviceReady ? '服务日志报告本次隔离管道' : '启动未就绪或超时' });
  if (!serviceReady) throw new Error('StoneMark 工作区服务启动未就绪');

  sdk = spawn(node, [dsh, '--profile', 'sdk', '--patch', path.join(home, 'profiles', 'sdk', 'cordis.patch.yml')], {
    cwd, env: safeEnv({ DSH_HOME: home }), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const wire = observe(sdk);
  const init = await wire.request('initialize', { cwd, provider: 'deepseek-official', model: 'deepseek-flash' });
  await delay(2500);
  let mcpEvidence = { methods: [], outcomes: [] };
  try { mcpEvidence = JSON.parse(await (await import('node:fs/promises')).readFile(observedPath, 'utf8')); } catch {}
  const toolsReply = mcpEvidence.outcomes.find(outcome => outcome.method === 'tools/list');
  const toolNames = toolsReply?.toolNames ?? [];
  evidence.results.push({ check: 'DSH 实际 MCP 握手与工具发现', status: toolNames.length >= 2 ? '通过' : '失败', evidence: { methods: [...new Set(mcpEvidence.methods)], toolNames, errorCode: toolsReply?.errorCode ?? null } });
  evidence.results.push({ check: 'DSH SDK profile 启动与 initialize', status: init.error ? '失败' : '通过', evidence: init.error ? `JSON-RPC 错误 ${init.error.code}: ${String(init.error.message).slice(0, 300)}` : { serverInfo: init.result?.serverInfo ?? null } });
  if (init.error) {
    const shutdown = await wire.request('shutdown', {}, 8000).catch(error => ({ localError: error.message }));
    evidence.results.push({ check: 'shutdown', status: shutdown.error || shutdown.localError ? '失败' : '已请求', evidence: shutdown.error ? `JSON-RPC 错误 ${shutdown.error.code}: ${String(shutdown.error.message).slice(0, 200)}` : '已向 SDK 发送 shutdown' });
  } else {
    const shutdown = await wire.request('shutdown', {}, 12000);
    const code = await waitForExit(sdk, 12000);
    evidence.results.push({ check: 'shutdown', status: shutdown.error || code !== 0 ? '失败' : '通过', evidence: { response: shutdown.error ? `JSON-RPC 错误 ${shutdown.error.code}` : '收到响应', exitCode: code } });
  }
  evidence.results.push({ check: 'session/resume', status: '未执行', evidence: '未创建持久会话；隔离 DSH_HOME 中没有可恢复的 sessionId' });
  evidence.results.push({ check: '活动任务取消', status: '未执行', evidence: '未提交模型任务，故无活动任务可取消；隔离环境未配置凭证' });
} catch (error) {
  evidence.failure = String(error).slice(0, 500);
} finally {
  for (const child of [sdk, wrapper, service]) {
    if (child && child.exitCode === null) child.kill();
  }
  for (const child of [sdk, wrapper, service]) {
    if (child) await waitForExit(child, 3000);
  }
  const tempReal = await realpath(temporary);
  const hostsReal = await realpath(hosts);
  if (!tempReal.startsWith(`${hostsReal}${path.sep}`)) throw new Error('拒绝清理临时目录：路径不在授权的 hosts 临时目录内');
  await rm(tempReal, { recursive: true, force: true });
  await mkdir(hosts, { recursive: true });
  await writeFile(resultPath, JSON.stringify(evidence, null, 2), 'utf8');
}

console.log(JSON.stringify(evidence, null, 2));
