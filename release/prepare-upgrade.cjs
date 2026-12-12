const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, lstatSync, readFileSync, realpathSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

const INSTALL_ROOT = path.resolve(process.argv[2] ?? '');
const APP_DIRECTORY = path.join(INSTALL_ROOT, 'resources', 'app');
const CLIENT_ENTRY = path.join(APP_DIRECTORY, 'dist', 'workspace-service', 'client.js');
const INSTANCE_ENTRY = path.join(APP_DIRECTORY, 'dist', 'workspace-service', 'main.js');
const activeHostStatuses = new Set(['starting', 'running', 'waitingApproval', 'stopping', 'unknown']);

function stopWithMessage(message) {
  process.stderr.write(`石标安装检查：${message}\n`);
  process.exitCode = 2;
}

function parseWindowsCommandLine(commandLine) {
  const argumentsList = [];
  let cursor = 0;
  while (cursor < commandLine.length) {
    while (/\s/.test(commandLine[cursor] ?? '')) cursor += 1;
    if (cursor >= commandLine.length) break;
    let value = '';
    let quoted = false;
    while (cursor < commandLine.length) {
      if (!quoted && /\s/.test(commandLine[cursor])) break;
      let backslashes = 0;
      while (commandLine[cursor] === '\\') {
        backslashes += 1;
        cursor += 1;
      }
      if (commandLine[cursor] === '"') {
        value += '\\'.repeat(Math.floor(backslashes / 2));
        if (backslashes % 2 === 1) {
          value += '"';
          cursor += 1;
        } else if (quoted && commandLine[cursor + 1] === '"') {
          value += '"';
          cursor += 2;
        } else {
          quoted = !quoted;
          cursor += 1;
        }
      } else {
        value += '\\'.repeat(backslashes);
        if (cursor < commandLine.length) value += commandLine[cursor++];
      }
    }
    argumentsList.push(value);
    while (/\s/.test(commandLine[cursor] ?? '')) cursor += 1;
  }
  return argumentsList;
}

function sameWindowsPath(left, right) {
  return path.win32.resolve(left).toLocaleLowerCase('en-US') === path.win32.resolve(right).toLocaleLowerCase('en-US');
}

function planOwnedServiceStop(processes, maintenancePid, status, expectedEntry = INSTANCE_ENTRY, expectedHelper) {
  const others = processes.filter(item => item.pid !== maintenancePid);
  if (others.length === 0) return { kind: 'none' };

  const appProcesses = others.filter(item => item.kind === 'stonemark');
  const matches = appProcesses.filter(item => {
    const args = parseWindowsCommandLine(item.commandLine);
    return item.pid === status.pid && args.some(argument => sameWindowsPath(argument, expectedEntry));
  });
  if (matches.length !== 1 || appProcesses.length !== 1) {
    return { kind: 'blocked', message: '当前安装目录还有未能确认身份的石标进程；未停止任何进程。' };
  }

  const service = matches[0];
  const helpers = others
    .filter(item => item.kind === 'pipe-helper' && item.parentPid === service.pid
      && expectedHelper && item.executablePath && sameWindowsPath(item.executablePath, expectedHelper))
    .map(item => item.pid)
    .sort((left, right) => left - right);
  if (others.some(item => item.kind !== 'stonemark' && !(item.kind === 'pipe-helper' && item.parentPid === service.pid))) {
    return { kind: 'blocked', message: '发现不属于当前服务的管道 helper；未停止任何进程。' };
  }
  if (helpers.length === 0) return { kind: 'blocked', message: '无法将管道 helper 确认归属到工作区服务；未停止任何进程。' };
  return { kind: 'service', pid: service.pid, instanceId: status.instanceId, helperPids: helpers };
}

function resolveInstalledPipeHelper(installRoot) {
  const directory = path.join(installRoot, 'resources', 'app', 'dist', 'workspace-service');
  const pointerPath = path.join(directory, 'stonemark-pipe.current.json');
  if (!existsSync(pointerPath)) {
    const fallback = path.join(directory, 'stonemark-pipe.exe');
    const info = lstatSync(fallback);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('旧安装的管道 helper 不是普通文件');
    return realpathSync(fallback);
  }
  const pointerInfo = lstatSync(pointerPath);
  if (!pointerInfo.isFile() || pointerInfo.isSymbolicLink()) throw new Error('旧安装的管道 helper 指针不是普通文件');
  const pointer = JSON.parse(readFileSync(pointerPath, 'utf8'));
  if (pointer.format !== 'stonemark-windows-pipe-helper' || pointer.version !== 1
    || !/^stonemark-pipe-[a-f0-9]{16,64}-[a-f0-9]{64}\.exe$/i.test(pointer.fileName ?? '')
    || !/^[a-f0-9]{64}$/i.test(pointer.outputSha256 ?? '')) throw new Error('旧安装的管道 helper 指针无效');
  const target = path.join(directory, pointer.fileName);
  const info = lstatSync(target);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('旧安装的管道 helper 不是普通文件');
  const realDirectory = realpathSync(directory);
  const realTarget = realpathSync(target);
  if (path.dirname(realTarget).toLocaleLowerCase('en-US') !== realDirectory.toLocaleLowerCase('en-US')) {
    throw new Error('旧安装的管道 helper 路径越界');
  }
  const actualHash = createHash('sha256').update(readFileSync(realTarget)).digest('hex');
  if (actualHash !== pointer.outputSha256.toLowerCase()) throw new Error('旧安装的管道 helper 哈希不匹配');
  return realTarget;
}

function currentInstallProcesses(installRoot, helperPath, runPowerShell = execFileSync) {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding -ArgumentList $false
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$root = [IO.Path]::GetFullPath($env:STONEMARK_D16_INSTALL_ROOT).TrimEnd([char]'\')
$expectedStoneMark = [IO.Path]::GetFullPath((Join-Path $root 'StoneMark.exe'))
$expectedHelper = [IO.Path]::GetFullPath($env:STONEMARK_D16_HELPER_PATH)
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$found = @()
foreach ($process in Get-CimInstance Win32_Process) {
  if (!$process.ExecutablePath) { continue }
  $actualPath = [IO.Path]::GetFullPath($process.ExecutablePath)
  $isApp = ($process.Name -ieq 'StoneMark.exe') -and ($actualPath -ieq $expectedStoneMark)
  $isHelper = $actualPath -ieq $expectedHelper
  if (!$isApp -and !$isHelper) { continue }
  $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction Stop
  if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $currentSid) { continue }
  $found += [pscustomobject]@{
    pid = [int]$process.ProcessId
    parentPid = [int]$process.ParentProcessId
    commandLine = [string]$process.CommandLine
    executablePath = $actualPath
    kind = $(if ($isApp) { 'stonemark' } else { 'pipe-helper' })
  }
}
ConvertTo-Json -InputObject @($found) -Compress -Depth 3
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const stdout = runPowerShell('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
    maxBuffer: 128 * 1024,
    env: { ...process.env, STONEMARK_D16_INSTALL_ROOT: installRoot, STONEMARK_D16_HELPER_PATH: helperPath },
  });
  const result = JSON.parse(stdout.replace(/^\uFEFF/, '').trim() || '[]');
  return Array.isArray(result) ? result : [result];
}

async function assertWorkspaceIdle(client, workspaceId) {
  const context = await client.requestWorkspaceContext(workspaceId);
  if (context.storage?.saving || context.storage?.activeAttemptId) {
    throw new Error('该工作区有正在写入或活动评审任务');
  }
  let offset = 0;
  while (true) {
    const page = await client.listAIHostRuns(workspaceId, offset);
    if (page.items.some(run => activeHostStatuses.has(run.status))) throw new Error('该工作区有活动 AI 宿主任务');
    if (page.nextOffset === null) return;
    if (page.nextOffset <= offset) throw new Error('AI 宿主运行列表分页状态无效');
    offset = page.nextOffset;
  }
}

async function assertAllWorkspacesIdle(client) {
  const registered = await client.listProjectWorkspaces();
  for (const item of registered) await assertWorkspaceIdle(client, item.workspaceId);
}

async function main() {
  if (process.platform !== 'win32' || !path.isAbsolute(INSTALL_ROOT) || !process.argv[2]) {
    stopWithMessage('只支持检查 Windows 当前安装目录。');
    return;
  }
  if (!existsSync(path.join(INSTALL_ROOT, 'StoneMark.exe'))) return;

  let helperPath;
  try {
    helperPath = resolveInstalledPipeHelper(INSTALL_ROOT);
  } catch {
    stopWithMessage('无法核验旧安装的管道 helper 指针和文件身份。');
    return;
  }

  let processes;
  try {
    processes = currentInstallProcesses(INSTALL_ROOT, helperPath);
  } catch {
    stopWithMessage('无法读取当前用户下石标程序的完整路径和进程所有者。');
    return;
  }
  if (processes.every(item => item.pid === process.pid)) return;

  let client;
  try {
    client = await import(pathToFileURL(CLIENT_ENTRY).href);
  } catch {
    stopWithMessage('旧安装缺少可用的工作区服务管理接口。');
    return;
  }

  let status;
  let plan;
  try {
    status = await client.requestServiceStatus();
    if (status.protocolVersion !== 1 || !status.ready || !Number.isInteger(status.pid) || !status.instanceId) {
      throw new Error('服务协议版本或就绪状态不匹配');
    }
    await assertAllWorkspacesIdle(client);
    plan = planOwnedServiceStop(processes, process.pid, status, INSTANCE_ENTRY, helperPath);
    if (plan.kind === 'blocked') throw new Error(plan.message);
    if (plan.kind === 'none') return;
  } catch (error) {
    stopWithMessage(error instanceof Error ? error.message : '无法确认工作区和任务状态；服务保持运行。');
    return;
  }

  try {
    const currentStatus = await client.requestServiceStatus();
    if (currentStatus.instanceId !== plan.instanceId || currentStatus.pid !== plan.pid || !currentStatus.ready) {
      stopWithMessage('工作区服务实例在检查期间发生变化，请重试安装。');
      return;
    }
    await assertAllWorkspacesIdle(client);
    const latestProcesses = currentInstallProcesses(INSTALL_ROOT, helperPath);
    const latestPlan = planOwnedServiceStop(latestProcesses, process.pid, currentStatus, INSTANCE_ENTRY, helperPath);
    if (latestPlan.kind !== 'service' || latestPlan.pid !== plan.pid
      || latestPlan.instanceId !== plan.instanceId
      || JSON.stringify(latestPlan.helperPids) !== JSON.stringify(plan.helperPids)) {
      stopWithMessage('进程集合或管道 helper 在检查期间发生变化；未停止任何进程。');
      return;
    }
    process.kill(plan.pid, 'SIGTERM');
  } catch {
    stopWithMessage('无法停止已核验的空闲工作区服务；未尝试结束其他进程。');
    return;
  }

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    await delay(250);
    try {
      const remaining = currentInstallProcesses(INSTALL_ROOT, helperPath).filter(item => item.pid !== process.pid);
      if (!remaining.some(item => item.pid === plan.pid)
        && !remaining.some(item => plan.helperPids.includes(item.pid))) {
        try {
          await client.requestServiceStatus();
          stopWithMessage('旧服务进程已退出，但原通信端点仍有服务响应。');
          return;
        } catch (error) {
          if (!['ENOENT', 'ECONNREFUSED'].includes(error?.connectionCode)) {
            stopWithMessage('旧服务进程已退出，但无法确认本机通信端点已释放。');
            return;
          }
        }
        return;
      }
      if (remaining.some(item => item.kind === 'stonemark' && item.pid !== plan.pid)
        || remaining.some(item => item.kind === 'pipe-helper' && !plan.helperPids.includes(item.pid))) {
        stopWithMessage('停止服务后出现其他石标进程；未继续处理未知进程。');
        return;
      }
    } catch {
      stopWithMessage('无法确认旧服务及其管道 helper 已退出。');
      return;
    }
  }
  stopWithMessage('旧工作区服务未在时限内退出；请稍后重试安装。');
}

module.exports = {
  parseWindowsCommandLine,
  planOwnedServiceStop,
  resolveInstalledPipeHelper,
  currentInstallProcesses,
  assertWorkspaceIdle,
  assertAllWorkspacesIdle,
};
if (require.main === module) {
  const watchdog = setTimeout(() => {
    stopWithMessage('升级安全检查超过时限；当前状态不确定，请检查旧服务后重试。');
    process.exit(2);
  }, 90000);
  watchdog.unref();
  main()
    .catch(error => stopWithMessage(error instanceof Error ? error.message : '安装前安全检查失败。'))
    .finally(() => clearTimeout(watchdog));
}
