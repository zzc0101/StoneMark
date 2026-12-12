import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root=process.cwd();
const out=path.join(root,'.artifacts','d01','hosts');
await mkdir(out,{recursive:true});
const pipe=`\\\\.\\pipe\\stonemark-host-${process.pid}-${Date.now()}`;
const evidence={platform:process.platform,hosts:{}};
function startJsonProcess(command,args,options={}){
 const child=spawn(command,args,{cwd:root,stdio:['pipe','pipe','pipe'],windowsHide:true,...options});
 let buffer='';const lines=[];const errors=[];const waiters=[];
 child.on('error',error=>errors.push(`spawn错误：${error.message}`));
 child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{buffer+=chunk;for(;;){const i=buffer.indexOf('\n');if(i<0)break;const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);try{lines.push(JSON.parse(line))}catch{errors.push(`stdout 非 JSON：${line}`)}for(const wake of waiters.splice(0))wake()}});
 child.stderr.setEncoding('utf8');child.stderr.on('data',x=>errors.push(x));
 let seq=0;
 return {child,lines,errors,request(method,params={}){const id=++seq;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(`等待 ${method} 超时; stdout=${JSON.stringify(lines)}; stderr=${errors.join('')}`)),8000);const poll=()=>{const ix=lines.findIndex(x=>x.id===id);if(ix>=0){clearTimeout(timer);resolve(lines.splice(ix,1)[0])}else if(child.exitCode!==null){clearTimeout(timer);reject(Error(`宿主退出 ${child.exitCode}`))}else waiters.push(poll)};poll()})},notify(method,params={}){child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n')}}
}
async function runCodex(){
 const codex='C:/Program Files/WindowsApps/OpenAI.Codex_26.1111.2228.0_x64__2p2nqsd0c76g0/app/resources/codex.exe';
 const isolated=path.join(out,'codex');await mkdir(isolated,{recursive:true});
 {
  const args=['-c',`mcp_servers.stonemark.command="${process.execPath.replaceAll('\\','/')}"`,'-c',`mcp_servers.stonemark.args=["${path.join(root,'dist/mcp-cli/main.js').replaceAll('\\','/')}"]`,'app-server','--stdio'];
  const h=startJsonProcess(codex,args,{env:{...safeEnv,CODEX_HOME:isolated,STONEMARK_PIPE:pipe}});const result={version:'codex-cli 0.169.0-alpha.11.1'};
  try{result.initialize=await h.request('initialize',{clientInfo:{name:'stonemark-d01-host-check',version:'1.0.0'},capabilities:{}});h.notify('initialized');result.mcpStatus=await h.request('mcpServerStatus/list',{});result.threadStart=await h.request('thread/start',{cwd:path.join(out,'codex'),approvalPolicy:'never',sandbox:'read-only'});const tid=result.threadStart.result?.thread?.id;if(tid){result.threadResume=await h.request('thread/resume',{threadId:tid});result.threadRead=await h.request('thread/read',{threadId:tid,includeTurns:true});}result.authOrTurn='未提交模型任务；隔离 CODEX_HOME 未配置认证。';h.child.stdin.end();await Promise.race([once(h.child,'exit'),new Promise(r=>setTimeout(r,3000))]);result.exitCode=h.child.exitCode;result.stderr=h.errors.join('').slice(0,3000);}catch(e){result.failure=String(e);result.stderr=h.errors.join('').slice(0,3000);h.child.kill()}return result;
 }
}
async function runClaude(){
 const cli=path.join(root,'.artifacts','d01','hosts','claude-runtime','node_modules','@anthropic-ai','claude-code-win32-x64','claude.exe');
 const configDir=path.join(out,'claude','config');await mkdir(configDir,{recursive:true});const config=path.join(out,'claude','mcp.json');
 await writeFile(config,JSON.stringify({mcpServers:{stonemark:{command:process.execPath,args:[path.join(root,'dist/mcp-cli/main.js')],env:{STONEMARK_PIPE:pipe}}}},null,2));
 const result={};
 try{const version=spawn(cli,['--version'],{cwd:out,env:{...safeEnv,CLAUDE_CONFIG_DIR:configDir},stdio:['ignore','pipe','pipe'],windowsHide:true});let stdout='',stderr='';version.stdout.on('data',x=>stdout+=x);version.stderr.on('data',x=>stderr+=x);const [code]=await once(version,'exit');result.version={code,stdout:stdout.trim(),stderr:stderr.slice(0,1000)};
 const list=spawn(cli,['mcp','list'],{cwd:out,env:{...safeEnv,CLAUDE_CONFIG_DIR:configDir},stdio:['ignore','pipe','pipe'],windowsHide:true});stdout='';stderr='';list.stdout.on('data',x=>stdout+=x);list.stderr.on('data',x=>stderr+=x);const [listCode]=await once(list,'exit');result.mcpList={code:listCode,stdout:stdout.slice(0,2500),stderr:stderr.slice(0,1500),note:'仅列出隔离 CLAUDE_CONFIG_DIR 当前配置；MCP 配置文件由后续 --mcp-config 显式加载。'};
 const task=spawn(cli,['--bare','--mcp-config',config,'--strict-mcp-config','--print','--verbose','--output-format','stream-json','只读取 StoneMark 项目约定工具并说明项目 ID，不修改文件。'],{cwd:out,env:{...safeEnv,CLAUDE_CONFIG_DIR:configDir,STONEMARK_PIPE:pipe},stdio:['ignore','pipe','pipe'],windowsHide:true});stdout='';stderr='';task.stdout.on('data',x=>stdout+=x);task.stderr.on('data',x=>stderr+=x);task.on('error',error=>{stderr+=`spawn错误：${error.message}`});const [taskCode]=await Promise.race([once(task,'exit'),new Promise(resolve=>setTimeout(()=>{task.kill();resolve([null])},20000))]);let stream=[];try{stream=stdout.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)).map(item=>item.type==='system'&&item.subtype==='init'?{type:item.type,subtype:item.subtype,session_id:item.session_id,mcp_servers:item.mcp_servers,tools:item.tools.filter(name=>name.startsWith('mcp__stonemark__')),apiKeySource:item.apiKeySource,model:item.model}:item.type==='result'?{type:item.type,subtype:item.subtype,is_error:item.is_error,result:item.result}:null).filter(Boolean)}catch{}result.readOnlyTask={code:taskCode,stream,stderr:stderr.slice(0,2000),bareMode:true};
 }catch(e){result.failure=String(e)}return result;
}

const safeEnv={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA};
let service;
try {
 service=spawn(process.execPath,['--experimental-sqlite','dist/workspace-service/main.js'],{cwd:root,env:{...safeEnv,STONEMARK_PIPE:pipe,STONEMARK_DATA_DIR:path.join(out,`service-data-${process.pid}`)},stdio:['ignore','ignore','pipe'],windowsHide:true});
 let ready='';
 await Promise.race([
  new Promise((resolve,reject)=>{service.stderr.setEncoding('utf8');service.stderr.on('data',chunk=>{ready+=chunk;if(ready.includes(pipe))resolve()});service.once('error',reject);service.once('exit',code=>reject(Error(`工作区服务退出：${code}; ${ready}`)))}),
  new Promise((_,reject)=>setTimeout(()=>reject(Error('工作区服务启动等待超时')),10000)),
 ]);
 evidence.service={ready:true,endpoint:pipe};
} catch(error) { evidence.service={ready:false,error:String(error)}; }
if(evidence.service.ready){try{evidence.hosts.codex=await runCodex()}catch(e){evidence.hosts.codex={failure:String(e)}}try{evidence.hosts.claudeCode=await runClaude()}catch(e){evidence.hosts.claudeCode={failure:String(e)}}}
else {evidence.hosts.codex={notRun:'工作区服务未就绪'};evidence.hosts.claudeCode={notRun:'工作区服务未就绪'}}
if(service&&!service.killed)service.kill();
await writeFile(path.join(out,'verification.json'),JSON.stringify(evidence,null,2),'utf8');
console.log(JSON.stringify(evidence,null,2));
