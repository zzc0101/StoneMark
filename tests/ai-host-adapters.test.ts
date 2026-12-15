import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildMacOSSafePath,
  discoverHostCommand,
  hostCandidatePaths,
  isExecutableHostCandidate,
  launchAIHost,
  resolveKnownNpmShim,
  spawnJsonHost,
  type AIHostLaunchInput,
} from '../src/desktop/ai-host-adapters.js';
import { handoffServer } from '../src/desktop/handoff-runtime.js';
import type { HostApproval } from '../src/desktop/ai-host-runtime.js';

async function makeInput(host: AIHostLaunchInput['host'], script: string): Promise<{ input: AIHostLaunchInput; tracePath: string; cleanup: () => Promise<void> }> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-ai-host-'));
  const scriptPath = path.join(directory, 'fixture.js');
  const tracePath = path.join(directory, 'trace.jsonl');
  await writeFile(scriptPath, script, 'utf8');
  return { input: {
    host,
    command: process.execPath,
    args: [scriptPath],
    cwd: process.cwd(),
    env: { ...process.env, STONEMARK_TEST_TRACE: tracePath },
    instruction: '处理测试批次并先领取批次。',
    mcpConfigPath: 'C:\\临时目录\\stonemark.json',
    mcpServer: handoffServer({ execPath: process.execPath, appRoot: 'C:\\应用目录', workspaceId: 'workspace-fixture', pipe: 'pipe-fixture', dataDirectory: 'data-fixture' }),
    previousSessionId: null,
    provider: '测试路由',
    model: '测试模型',
    onApproval: () => undefined,
  }, tracePath, cleanup: async () => await rm(directory, { recursive: true, force: true }) };
}

const codexFixture = String.raw`
const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});
function log(value){fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(value)+'\n')}
rl.on('line',line=>{const m=JSON.parse(line);log(m);if(m.method==='initialize')send({id:m.id,result:{}});else if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-fixture'}}});else if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'thread-fixture',turn:{id:'turn-fixture'}}});send({id:m.id,result:{turn:{id:'turn-fixture'}}});send({id:88,method:'item/fileChange/requestApproval',params:{itemId:'wrong-turn',startedAtMs:1,threadId:'thread-fixture',turnId:'another-turn',reason:'must be declined'}});send({id:89,method:'item/fileChange/requestApproval',params:{itemId:'wrong-thread',startedAtMs:1,threadId:'another-thread',turnId:'turn-fixture',reason:'must be declined'}});send({id:90,method:'item/fileChange/requestApproval',params:{itemId:'file-change',startedAtMs:2,threadId:'thread-fixture',turnId:'turn-fixture',reason:'fixture request'}});}else if(m.id===90){globalThis.approval=m.result;send({method:'turn/completed',params:{threadId:'thread-fixture',turn:{id:'turn-fixture',status:'completed'}}});setTimeout(()=>process.exit(0),40);}else if(m.method==='turn/interrupt'){send({id:m.id,result:{}});setImmediate(()=>process.exit(0));}});rl.on('close',()=>process.exit(0));function send(v){log(v);process.stdout.write(JSON.stringify(v)+'\n')}
`;

const claudeFixture = String.raw`
const rl=require('node:readline').createInterface({input:process.stdin});let asked=false;
process.stdout.write(JSON.stringify({type:'system',subtype:'init',session_id:'claude-session-fixture'})+'\n');
rl.on('line',line=>{const m=JSON.parse(line);if(m.type==='control_request'&&m.request.subtype==='initialize'){process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}})+'\n');}else if(m.type==='user'&&!asked){asked=true;process.stdout.write(JSON.stringify({type:'control_request',request_id:'claude-control-1',request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:'safe.txt'}}})+'\n');}else if(m.type==='control_response'&&m.response.request_id==='claude-control-1'){process.stdout.write(JSON.stringify({type:'result',is_error:false})+'\n');}});
rl.on('close',()=>process.exit(0));
`;

const antigravityFixture = String.raw`
const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});
fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify({argv:process.argv.slice(2),mcpConfig:process.env.STONEMARK_MCP_CONFIG})+'\n');
process.stdout.write(JSON.stringify({type:'init',session_id:'agy-session-fixture',turn_id:'agy-turn-1'})+'\n');
process.stdout.write(JSON.stringify({type:'control_request',request_id:'agy-req-1',request:{subtype:'can_use_tool',tool_name:'write_file',input:{path:'orders.html'}}})+'\n');
rl.on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(m)+'\n');if(m.type==='control_response'&&m.response?.request_id==='agy-req-1'){process.stdout.write(JSON.stringify({type:'result',is_error:false,result:'done'})+'\n');setTimeout(()=>process.exit(0),20);}});
rl.on('close',()=>process.exit(0));
`;

const claudeBackgroundFixture = String.raw`
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',line=>{const m=JSON.parse(line);if(m.type==='control_request'&&m.request.subtype==='initialize'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});}else if(m.type==='user'){send({type:'system',subtype:'init',session_id:'claude-background-fixture'});send({type:'system',subtype:'task_started',task_id:'task-1',task_type:'local_agent'});send({type:'system',subtype:'session_state_changed',state:'running'});send({type:'result',is_error:false});setTimeout(()=>send({type:'control_request',request_id:'after-result',request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:'later.txt'}}}),40);}else if(m.type==='control_response'&&m.response.request_id==='after-result'){send({type:'system',subtype:'task_notification',task_id:'task-1'});send({type:'system',subtype:'session_state_changed',state:'idle'});}});
rl.on('close',()=>process.exit(0));function send(v){process.stdout.write(JSON.stringify(v)+'\n')}
`;

const dshFixture = String.raw`
const rl=require('node:readline').createInterface({input:process.stdin});let approvalSent=false,waitRequest=null,sessionId=null;
function send(v){process.stdout.write(JSON.stringify(v)+'\n')}
rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')send({id:m.id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime',version:'fixture'}}});else if(m.method==='session/prompt'){sessionId=m.params.sessionId;send({id:m.id,result:{messageId:'message-1'}});if(!approvalSent){approvalSent=true;send({method:'session.event',params:{sessionId,event:{type:'tool/call',data:{callId:'call-1',name:'write_file',arguments:JSON.stringify({path:'中文目录/file.txt',token:'should-not-leak'})}}}});send({id:90,method:'approval/request',params:{sessionId:'unowned-session',toolName:'write_file',callId:'call-1',reason:'must be rejected'}});send({id:91,method:'approval/request',params:{sessionId,toolName:'write_file',callId:'call-1',reason:'fixture request'}});}}else if(m.method==='session/wait'){waitRequest=m.id;}else if(m.id===91){if(waitRequest!==null)send({id:waitRequest,result:{}});}else if(m.method==='shutdown'){send({id:m.id,result:{}});setTimeout(()=>process.exit(0),20);}});
`;

function approvalWaiter(): { promise: Promise<HostApproval>; resolve: (approval: HostApproval) => void } {
  let resolve!: (approval: HostApproval) => void;
  const promise = new Promise<HostApproval>(done => { resolve = done; });
  return { promise, resolve };
}

function withApprovalTimeout(promise: Promise<HostApproval>): Promise<HostApproval> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('权限请求未到达')), 3000);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function withReadyTimeout(session: Awaited<ReturnType<typeof launchAIHost>>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('宿主初始化超时')), 5000);
    Promise.race([session.ready, session.fault?.then(message => { throw new Error(message); }) ?? new Promise<void>(() => undefined)])
      .then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); });
  });
}

function withExitTimeout(session: Awaited<ReturnType<typeof launchAIHost>>): Promise<Awaited<ReturnType<typeof session.waitForExit>>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('宿主在完成协议任务后未有界退出')), 8000);
    session.waitForExit().then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

async function cleanupSession(session: Awaited<ReturnType<typeof launchAIHost>> | undefined): Promise<void> {
  if (!session) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 7000);
    session.stop().catch(() => undefined).finally(() => { clearTimeout(timer); resolve(); });
  });
}

for (const decision of ['allow', 'deny', 'cancel'] as const) {
  test(`Codex app-server握手和${decision}权限回应`, async () => {
    const waiter = approvalWaiter();
    const fixture = await makeInput('codex', codexFixture);
    let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
    try {
      session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
      await withReadyTimeout(session);
      const approval = await withApprovalTimeout(waiter.promise);
      assert.equal(approval.canAllow, true);
      await session.respondApproval(approval.approvalId, decision);
      const exit = await withExitTimeout(session).catch(async (error: unknown) => {
        const trace = await readFile(fixture.tracePath, 'utf8').catch(() => '无fixture日志');
        throw new Error(`${error instanceof Error ? error.message : '宿主退出失败'}；fixture消息=${trace.slice(0, 5000)}`);
      });
      assert.equal(exit.status, 'succeeded');
      assert.equal(exit.message, 'Codex 已完成任务', '适配器必须消费匹配thread/turn的completed通知');
      assert.equal(session.sessionId, 'thread-fixture');
      const trace = (await readFile(fixture.tracePath, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
      assert.ok(trace.some(message => message.id === 88 && JSON.stringify(message.result) === JSON.stringify({ decision: 'decline' })), '错误turn的审批必须在展示前拒绝');
      assert.ok(trace.some(message => message.id === 89 && JSON.stringify(message.result) === JSON.stringify({ decision: 'decline' })), '错误thread的审批必须在展示前拒绝');
    } finally { await cleanupSession(session); await fixture.cleanup(); }
  });

  test(`Claude stream-json握手和${decision}权限回应`, async () => {
    const waiter = approvalWaiter();
    const fixture = await makeInput('claude-code', claudeFixture);
    let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
    try {
      session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
      await withReadyTimeout(session);
      const approval = await withApprovalTimeout(waiter.promise);
      assert.equal(approval.canAllow, true);
      await session.respondApproval(approval.approvalId, decision);
      const exit = await withExitTimeout(session);
      assert.equal(exit.status, 'succeeded');
      assert.equal(session.sessionId, 'claude-session-fixture');
    } finally { await cleanupSession(session); await fixture.cleanup(); }
  });

  test(`DSH SDK握手和${decision}权限回应`, async () => {
    const waiter = approvalWaiter();
    const fixture = await makeInput('dsh', dshFixture);
    let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
    try {
      session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
      await withReadyTimeout(session);
      const approval = await withApprovalTimeout(waiter.promise);
      assert.equal(approval.canAllow, true);
      assert.match(approval.detail, /调用参数（session\.event）/);
      assert.match(approval.detail, /中文目录\/file\.txt/);
      assert.doesNotMatch(approval.detail, /should-not-leak/);
      await session.respondApproval(approval.approvalId, decision);
      const exit = await withExitTimeout(session);
      assert.equal(exit.status, 'succeeded');
    } finally { await cleanupSession(session); await fixture.cleanup(); }
  });

  test(`Antigravity stream-json握手和${decision}权限回应`, async () => {
    const waiter = approvalWaiter();
    const fixture = await makeInput('antigravity', antigravityFixture);
    let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
    try {
      session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
      await withReadyTimeout(session);
      const approval = await withApprovalTimeout(waiter.promise);
      assert.equal(approval.canAllow, true);
      assert.match(approval.title, /Antigravity 权限请求/);
      assert.match(approval.detail, /write_file/);
      await session.respondApproval(approval.approvalId, decision);
      const exit = await withExitTimeout(session);
      assert.equal(exit.status, 'succeeded');
      assert.equal(session.sessionId, 'agy-session-fixture');
      assert.equal(session.turnId, 'agy-turn-1');
      const trace = (await readFile(fixture.tracePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      assert.equal(trace[0].mcpConfig, 'C:\\临时目录\\stonemark.json');
      assert.ok(trace[0].argv.includes('--output-format'));
      assert.ok(trace[0].argv.includes('stream-json'));
      assert.ok(trace[0].argv.includes('-p'));
    } finally { await cleanupSession(session); await fixture.cleanup(); }
  });
}

test('Claude结果后保持控制通道直至受管后台任务和后续权限请求结束', async () => {
  const waiter = approvalWaiter();
  const fixture = await makeInput('claude-code', claudeBackgroundFixture);
  let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
  try {
    session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
    await withReadyTimeout(session);
    const approval = await withApprovalTimeout(waiter.promise);
    assert.match(approval.title, /Claude 权限请求/);
    await session.respondApproval(approval.approvalId, 'allow');
    const exit = await withExitTimeout(session);
    assert.equal(exit.status, 'succeeded');
  } finally { await cleanupSession(session); await fixture.cleanup(); }
});

test('宿主命令发现拒绝绕过权限确认的参数', async () => {
  const { discoverHostCommand } = await import('../src/desktop/ai-host-adapters.js');
  const result = await discoverHostCommand({ host: 'claude-code', command: process.execPath, args: ['--dangerously-skip-permissions'], provider: null, model: null });
  assert.equal(result.available, false);
  assert.match(result.message, /不能使用跳过审批/);
});

test('Codex 仅展示当前 stonemark 工具表单审批，并按 FIFO 精确回应并发请求', async () => {
  const script = String.raw`
const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});
function send(value){fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(value)+'\n');process.stdout.write(JSON.stringify(value)+'\n')}
rl.on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(m)+'\n');if(m.method==='initialize')send({id:m.id,result:{}});else if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-elicitation'}}});else if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'thread-elicitation',turn:{id:'turn-elicitation'}}});send({id:m.id,result:{turn:{id:'turn-elicitation'}}});send({id:'elicitation-1',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'form',message:'请确认读取项目契约',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'project_get_contract',tool_params:{path:'中文目录/订单.html',api_key:'fixture-secret'}}}});send({id:'elicitation-2',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'form',message:'请确认读取上下文',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'project_get_context',tool_params:{path:'订单.html'}}}});send({id:'wrong-thread',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'other-thread',turnId:'turn-elicitation',mode:'form',message:'wrong thread',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'x'}}});send({id:'wrong-turn',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'old-turn',mode:'form',message:'wrong turn',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'x'}}});send({id:'missing-turn',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',mode:'form',message:'missing turn',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'x'}}});send({id:'other-server',method:'mcpServer/elicitation/request',params:{serverName:'other',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'form',message:'other server',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'x'}}});send({id:'ordinary-form',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'url',message:'ordinary request',url:'https://example.invalid',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'x'}}});send({id:'ordinary-form-no-meta',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'form',message:'ordinary form',requestedSchema:{type:'object',properties:{}}}});send({id:'unknown-tool',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'form',message:'unknown tool',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'other_tool',tool_params:{}}}});}else if(m.id==='elicitation-2'){send({method:'turn/completed',params:{threadId:'thread-elicitation',turn:{id:'turn-elicitation',status:'completed'}}});send({id:'terminal-request',method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-elicitation',turnId:'turn-elicitation',mode:'form',message:'after terminal',_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'x'}}});setTimeout(()=>process.exit(0),30);}else if(m.method==='turn/interrupt'){send({id:m.id,result:{}});setImmediate(()=>process.exit(0));}});
`;
  const fixture = await makeInput('codex', script);
  const approvals: HostApproval[] = [];
  const waiters: Array<(approval: HostApproval) => void> = [];
  const nextApproval = () => new Promise<HostApproval>((resolve) => {
    const existing = approvals.shift();
    if (existing) resolve(existing);
    else waiters.push(resolve);
  });
  const onApproval = (approval: HostApproval) => {
    const resolve = waiters.shift();
    if (resolve) resolve(approval);
    else approvals.push(approval);
  };
  let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
  try {
    session = launchAIHost({ ...fixture.input, onApproval });
    await withReadyTimeout(session);
    const first = await withApprovalTimeout(nextApproval());
    assert.match(first.title, /project_get_contract/);
    assert.match(first.detail, /中文目录\/订单\.html/);
    assert.doesNotMatch(first.detail, /fixture-secret/);
    assert.equal(approvals.length, 0, '第二条并发请求在首条决策前不能覆盖审批面板');
    await session.respondApproval(first.approvalId, 'allow');
    await assert.rejects(session.respondApproval(first.approvalId, 'allow'), /过期/);
    const second = await withApprovalTimeout(nextApproval());
    assert.match(second.title, /project_get_context/);
    await session.respondApproval(second.approvalId, 'deny');
    const exit = await withExitTimeout(session);
    assert.equal(exit.status, 'succeeded');
    const trace = (await readFile(fixture.tracePath, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    const responseFor = (id: string) => trace.find(message => message.id === id && (message.result || message.error));
    assert.deepEqual(responseFor('elicitation-1')?.result, { action: 'accept' });
    assert.deepEqual(responseFor('elicitation-2')?.result, { action: 'decline' });
    assert.deepEqual(responseFor('wrong-thread')?.result, { action: 'decline' });
    assert.deepEqual(responseFor('wrong-turn')?.result, { action: 'decline' });
    assert.deepEqual(responseFor('missing-turn')?.result, { action: 'decline' });
    assert.deepEqual(responseFor('other-server')?.error, { code: -32601, message: '石标仅支持当前运行中 stonemark 工具的表单审批请求' });
    assert.deepEqual(responseFor('ordinary-form')?.error, { code: -32601, message: '石标仅支持当前运行中 stonemark 工具的表单审批请求' });
    assert.deepEqual(responseFor('ordinary-form-no-meta')?.error, { code: -32601, message: '石标仅支持当前运行中 stonemark 工具的表单审批请求' });
    assert.deepEqual(responseFor('unknown-tool')?.error, { code: -32601, message: '石标拒绝缺失、未知或不完整的工具审批请求' });
    assert.deepEqual(responseFor('terminal-request')?.result, { action: 'decline' });
  } finally { await cleanupSession(session); await fixture.cleanup(); }
});

test('Codex 停止时取消当前 MCP 工具审批并使其 id 失效', async () => {
  const script = String.raw`
const fs=require('node:fs');const rl=require('node:readline').createInterface({input:process.stdin});
function send(value){fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(value)+'\n');process.stdout.write(JSON.stringify(value)+'\n')}
rl.on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(m)+'\n');if(m.method==='initialize')send({id:m.id,result:{}});else if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-stop'}}});else if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'thread-stop',turn:{id:'turn-stop'}}});send({id:m.id,result:{turn:{id:'turn-stop'}}});send({id:301,method:'mcpServer/elicitation/request',params:{serverName:'stonemark',threadId:'thread-stop',turnId:'turn-stop',mode:'form',message:'待停止审批',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'project_get_contract',tool_params:{}}}});}else if(m.method==='turn/interrupt'){send({id:m.id,result:{}});setTimeout(()=>process.exit(0),20);}});
`;
  const fixture = await makeInput('codex', script);
  const waiter = approvalWaiter();
  let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
  try {
    session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
    await withReadyTimeout(session);
    const approval = await withApprovalTimeout(waiter.promise);
    await session.stop();
    await assert.rejects(session.respondApproval(approval.approvalId, 'allow'), /过期/);
    const trace = (await readFile(fixture.tracePath, 'utf8')).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    assert.ok(trace.some(message => message.id === 301 && JSON.stringify(message.result) === JSON.stringify({ action: 'cancel' })), '停止必须以原 RPC id 取消等待中的 elicitation');
  } finally { await cleanupSession(session); await fixture.cleanup(); }
});

test('npm命令shim只解析到包名和bin均核实的Node入口', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-npm-shim-'));
  try {
    const shim = path.join(directory, 'claude.cmd');
    const packageDirectory = path.join(directory, 'node_modules', '@anthropic-ai', 'claude-code');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(packageDirectory, { recursive: true }));
    await writeFile(shim, '任意shim内容不用于执行', 'utf8');
    await writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'cli.js' } }), 'utf8');
    await writeFile(path.join(packageDirectory, 'cli.js'), 'process.exit(0)', 'utf8');
    const resolved = await resolveKnownNpmShim('claude-code', shim, ['--example']);
    assert.ok(resolved);
    assert.equal(resolved.command, process.execPath);
    assert.deepEqual(resolved.args.slice(1), ['--example']);

    await writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: '../../outside.js' } }), 'utf8');
    assert.equal(await resolveKnownNpmShim('claude-code', shim, []), null, '不允许bin入口越出已核验包目录');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('npm shim发现结果以Electron Node模式启动Claude CLI', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-npm-launch-'));
  const shim = path.join(directory, 'claude.cmd');
  const packageDirectory = path.join(directory, 'node_modules', '@anthropic-ai', 'claude-code');
  const cliPath = path.join(packageDirectory, 'cli.js');
  let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
  try {
    await import('node:fs/promises').then(({ mkdir }) => mkdir(packageDirectory, { recursive: true }));
    await writeFile(shim, '不执行shim文本', 'utf8');
    await writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'cli.js' } }), 'utf8');
    await writeFile(cliPath, String.raw`
if (process.env.ELECTRON_RUN_AS_NODE !== '1') process.exit(17);
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',line=>{const m=JSON.parse(line);if(m.type==='control_request'&&m.request.subtype==='initialize')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});else if(m.type==='user'){send({type:'system',subtype:'init',session_id:'shim-electron-node'});send({type:'result',is_error:false});setTimeout(()=>process.exit(0),30);}});
function send(v){process.stdout.write(JSON.stringify(v)+'\n')}
`, 'utf8');
    const discovery = await discoverHostCommand({ host: 'claude-code', command: shim, args: [], provider: null, model: null });
    assert.equal(discovery.available, true);
    assert.equal(discovery.command, process.execPath);
    assert.equal(discovery.environment?.ELECTRON_RUN_AS_NODE, '1');
    session = launchAIHost({
      host: 'claude-code', command: discovery.command!, args: discovery.args,
      cwd: directory, env: { ...process.env, ...(discovery.environment ?? {}) },
      instruction: '测试Electron内置Node模式启动。', mcpConfigPath: 'C:\\临时\\mcp.json',
      mcpServer: handoffServer({ execPath: process.execPath, appRoot: directory, workspaceId: 'workspace-fixture', pipe: 'pipe-fixture', dataDirectory: directory }),
      previousSessionId: null, provider: null, model: null, onApproval: () => undefined,
    });
    await withReadyTimeout(session);
    const exit = await withExitTimeout(session);
    assert.equal(exit.status, 'succeeded');
    assert.equal(session.sessionId, 'shim-electron-node');
  } finally {
    await cleanupSession(session);
    await rm(directory, { recursive: true, force: true });
  }
});

test('超长Codex命令显示截断状态并禁止批准', async () => {
  const command = `node -e "${'x'.repeat(1600)}"`;
  const script = String.raw`
const fs=require('node:fs');
const rl=require('node:readline').createInterface({input:process.stdin});
function send(value){process.stdout.write(JSON.stringify(value)+'\n')}
rl.on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(process.env.STONEMARK_TEST_TRACE,JSON.stringify(m)+'\\n');if(m.method==='initialize')send({id:m.id,result:{}});else if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'thread-long'}}});else if(m.method==='turn/start'){send({id:m.id,result:{turn:{id:'turn-long'}}});send({id:93,method:'item/commandExecution/requestApproval',params:{itemId:'item-long',startedAtMs:10,threadId:'thread-long',turnId:'turn-long',command:${JSON.stringify(command)},cwd:'C:\\source'}});}else if(m.id===93){send({method:'turn/completed',params:{threadId:'thread-long',turn:{id:'turn-long',status:'completed'}}});setTimeout(()=>process.exit(0),30);}});
`;
  const fixture = await makeInput('codex', script);
  const waiter = approvalWaiter();
  let session: Awaited<ReturnType<typeof launchAIHost>> | undefined;
  try {
    session = launchAIHost({ ...fixture.input, onApproval: waiter.resolve });
    await withReadyTimeout(session);
    const approval = await withApprovalTimeout(waiter.promise).catch(async (error: unknown) => {
      const trace = await readFile(fixture.tracePath, 'utf8').catch(() => '无fixture日志');
      throw new Error(`${error instanceof Error ? error.message : '未收到审批'}；fixture消息=${trace.slice(0, 5000)}`);
    });
    assert.equal(approval.canAllow, false);
    assert.match(approval.detail, /信息不完整，不能批准/);
    await session.respondApproval(approval.approvalId, 'deny');
    assert.equal((await withExitTimeout(session)).status, 'succeeded');
  } finally { await cleanupSession(session); await fixture.cleanup(); }
});

test('DSH配置含Node脚本前置参数时仍追加SDK profile', async () => {
  const discovered = await discoverHostCommand({ host: 'dsh', command: process.execPath, args: ['C:\\工具目录\\dsh.js'], provider: 'route', model: 'model' });
  assert.equal(discovered.available, true);
  assert.deepEqual(discovered.args.slice(-2), ['--profile', 'sdk']);
});

test('Antigravity 命令发现附加 stream-json 与 model 参数并拒绝跳过审批参数', async () => {
  const discovered = await discoverHostCommand({ host: 'antigravity', command: process.execPath, args: [], provider: 'google', model: 'pro' });
  assert.equal(discovered.available, true);
  assert.deepEqual(discovered.args, ['--output-format', 'stream-json', '--model', 'pro']);
  assert.match(discovered.message, /Antigravity/);

  const blocked = await discoverHostCommand({ host: 'antigravity', command: process.execPath, args: ['--yolo'], provider: null, model: null });
  assert.equal(blocked.available, false);
  assert.match(blocked.message, /不能使用跳过审批/);
});

test('Windows停止owned宿主时同时停止持续写入的子进程树', { skip: process.platform !== 'win32' }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-host-tree-'));
  const marker = path.join(directory, 'child-marker.txt');
  const childSource = `const fs=require('node:fs');setInterval(()=>fs.appendFileSync(${JSON.stringify(marker)},'x\\n'),40);setTimeout(()=>process.exit(0),7000);`;
  const parentSource = `const {spawn}=require('node:child_process');const rl=require('node:readline').createInterface({input:process.stdin});let child;rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='start'){child=spawn(${JSON.stringify(process.execPath)},['-e',${JSON.stringify(childSource)}],{stdio:'ignore',windowsHide:true});process.stdout.write(JSON.stringify({ready:true})+'\\n');}});setInterval(()=>{},1000);setTimeout(()=>process.exit(0),7000);`;
  const parent = path.join(directory, 'parent.js');
  await writeFile(parent, parentSource, 'utf8');
  const host = spawnJsonHost({ command: process.execPath, args: [parent], cwd: directory, env: process.env });
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('子进程树fixture启动超时')), 3000);
    host.onMessage((message) => {
      if (message.ready === true) { clearTimeout(timer); resolve(); }
    });
  });
  host.notify('start');
  try {
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 160));
    await host.session.stop();
    const exit = await Promise.race([host.session.waitForExit(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500))]);
    assert.equal(host.diagnostics().taskkillExitCode, 0, `taskkill必须成功清理仍存活的owned PID树：${JSON.stringify(host.diagnostics())}`);
    assert.ok(exit, `owned宿主leader应在树清理后退出：${JSON.stringify(host.diagnostics())}`);
    const before = await readFile(marker, 'utf8').catch(() => '');
    await new Promise((resolve) => setTimeout(resolve, 180));
    const after = await readFile(marker, 'utf8').catch(() => '');
    assert.equal(after, before, '被管理子进程不应在终态确认后继续写入');
  } finally {
    await host.session.stop().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 7200));
    await rm(directory, { recursive: true, force: true });
  }
});

test('macOS 安全 PATH 扩展去重保序并覆盖常见宿主候选目录', () => {
  const safePath = buildMacOSSafePath(
    '/usr/bin:/bin:/opt/homebrew/bin',
    '/Users/tester',
    ['/custom/host/bin', '/usr/bin'],
  );
  const parts = safePath.split(':');
  assert.equal(parts[0], '/custom/host/bin', '额外目录应排在首位');
  assert.equal(parts.indexOf('/usr/bin'), 1, '保留原 PATH 顺序并去重');
  assert.equal(parts.filter((item) => item === '/opt/homebrew/bin').length, 1, '不应重复出现目录');
  assert.ok(parts.includes('/opt/homebrew/bin'));
  assert.ok(parts.includes('/usr/local/bin'));
  assert.ok(parts.includes('/Users/tester/.local/bin'));
  assert.ok(parts.includes('/Users/tester/.npm-global/bin'));
  assert.ok(parts.includes('/Users/tester/.volta/bin'));
  assert.ok(parts.includes('/Users/tester/.nvm/current/bin'));

  const macEnv = { PATH: '/usr/bin:/bin', HOME: '/Users/tester' };
  const claudePaths = hostCandidatePaths('claude-code', { platform: 'darwin', env: macEnv, homeDir: '/Users/tester' });
  assert.ok(claudePaths.includes('/Users/tester/.local/bin/claude'));
  assert.ok(claudePaths.includes('/opt/homebrew/bin/claude'));

  const codexPaths = hostCandidatePaths('codex', { platform: 'darwin', env: macEnv, homeDir: '/Users/tester' });
  assert.ok(codexPaths.includes('/Applications/Codex.app/Contents/Resources/codex'));
  assert.ok(codexPaths.includes('/Users/tester/Applications/Codex.app/Contents/Resources/codex'));
  assert.ok(codexPaths.includes('/opt/homebrew/bin/codex'));

  const dshPaths = hostCandidatePaths('dsh', { platform: 'darwin', env: macEnv, homeDir: '/Users/tester' });
  assert.ok(dshPaths.includes('/Users/tester/.local/bin/dsh'));
  assert.ok(dshPaths.includes('/opt/homebrew/bin/dsh'));

  const agyPaths = hostCandidatePaths('antigravity', { platform: 'darwin', env: macEnv, homeDir: '/Users/tester' });
  assert.ok(agyPaths.includes('/Applications/Antigravity.app/Contents/Resources/bin/agy'));
  assert.ok(agyPaths.includes('/Users/tester/Applications/Antigravity.app/Contents/Resources/bin/agy'));
  assert.ok(agyPaths.includes('/Users/tester/.gemini/antigravity/bin/agy'));
  assert.ok(agyPaths.includes('/opt/homebrew/bin/agy'));
});

test('POSIX 可执行候选校验排除目录与无执行权限文件，仅接受可执行普通文件', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-host-exec-'));
  try {
    const subDir = path.join(directory, 'codex');
    await mkdir(subDir);
    const nonExec = path.join(directory, 'claude-no-exec');
    await writeFile(nonExec, '#!/bin/sh\necho hi\n', 'utf8');
    await chmod(nonExec, 0o644);
    const execFile = path.join(directory, 'claude-exec');
    await writeFile(execFile, '#!/bin/sh\necho hi\n', 'utf8');
    await chmod(execFile, 0o755);

    assert.equal(await isExecutableHostCandidate(subDir), false, '目录不得被误判为可执行宿主');
    assert.equal(await isExecutableHostCandidate(nonExec), false, '缺少 X_OK 的普通文件不得通过校验');
    assert.equal(await isExecutableHostCandidate(execFile), true, '具备 X_OK 的普通文件应通过校验');

    const rejected = await discoverHostCommand({ host: 'claude-code', command: nonExec, args: [], provider: null, model: null });
    assert.equal(rejected.available, false);
    const accepted = await discoverHostCommand({ host: 'claude-code', command: execFile, args: [], provider: null, model: null });
    assert.equal(accepted.available, true);
    assert.equal(accepted.command, execFile);
    if (process.platform === 'darwin') {
      assert.ok(accepted.environment?.PATH?.includes(directory), 'macOS 发现结果应注入命中命令目录到 PATH');
      assert.ok(accepted.environment?.PATH?.includes('/opt/homebrew/bin'), 'macOS 发现结果应注入 Homebrew bin 到 PATH');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('POSIX 停止 owned 宿主时通过独立进程组一并清理派生的子进程树，并在 macOS 注入扩展 PATH', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stonemark-posix-tree-'));
  const marker = path.join(directory, 'child-marker.txt');
  const childSource = `const fs=require('node:fs');setInterval(()=>fs.appendFileSync(${JSON.stringify(marker)},'x\\n'),40);setTimeout(()=>process.exit(0),10000);`;
  const parentSource = `const {spawn}=require('node:child_process');const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='start'){spawn(${JSON.stringify(process.execPath)},['-e',${JSON.stringify(childSource)}],{stdio:'ignore'});process.stdout.write(JSON.stringify({ready:true,path:process.env.PATH||''})+'\\n');}});setInterval(()=>{},1000);setTimeout(()=>process.exit(0),10000);`;
  const parent = path.join(directory, 'parent.js');
  await writeFile(parent, parentSource, 'utf8');
  const host = spawnJsonHost({ command: process.execPath, args: [parent], cwd: directory, env: { ...process.env, PATH: '/usr/bin:/bin' } });
  const ready = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('POSIX 子进程树 fixture 启动超时')), 3000);
    host.onMessage((message) => {
      if (message.ready === true) { clearTimeout(timer); resolve(String(message.path ?? '')); }
    });
  });
  host.notify('start');
  try {
    const childPath = await ready;
    if (process.platform === 'darwin') {
      assert.ok(childPath.includes(path.dirname(process.execPath)), 'macOS 子进程应包含宿主二进制目录');
      assert.ok(childPath.includes('/opt/homebrew/bin'), 'macOS 子进程应包含 /opt/homebrew/bin');
    }
    await new Promise((resolve) => setTimeout(resolve, 160));
    await host.session.stop();
    const exit = await Promise.race([host.session.waitForExit(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000))]);
    assert.ok(exit, `POSIX 宿主应在进程组清理后退出：${JSON.stringify(host.diagnostics())}`);
    const before = await readFile(marker, 'utf8').catch(() => '');
    await new Promise((resolve) => setTimeout(resolve, 180));
    const after = await readFile(marker, 'utf8').catch(() => '');
    assert.equal(after, before, '派生的子进程不应在进程组终止后继续写入');
  } finally {
    await host.session.stop().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});
