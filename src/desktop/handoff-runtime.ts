import path from 'node:path';
import type { FeedbackHost } from '../contracts/review-feedback.js';

export type HandoffServer = {
  command: string;
  args: string[];
  env: Record<string, string>;
};

export type HandoffConfiguration = {
  configuration: string;
  configurationFormat: 'toml' | 'json';
};

export type DshPluginBundle = {
  packageManifest: {
    name: 'stonemark-dsh-connector';
    version: string;
    private: true;
    dsh: { bundle: { patch: 'cordis.patch.yml' } };
  };
  patch: string;
};

export function handoffServer(input: {
  execPath: string;
  appRoot: string;
  workspaceId?: string;
  pipe: string;
  dataDirectory?: string;
}): HandoffServer {
  const env: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    ...(input.workspaceId ? { STONEMARK_WORKSPACE_ID: input.workspaceId } : {}),
    STONEMARK_PIPE: input.pipe,
  };
  if (input.dataDirectory) env.STONEMARK_DATA_DIR = input.dataDirectory;
  const joinPath = /^[A-Za-z]:\\/.test(input.appRoot) || (input.appRoot.includes('\\') && !input.appRoot.includes('/'))
    ? path.win32.join
    : path.join;
  return {
    command: input.execPath,
    args: [joinPath(input.appRoot, 'dist', 'mcp-cli', 'main.js')],
    env,
  };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function handoffConfiguration(host: FeedbackHost, server: HandoffServer): HandoffConfiguration {
  if (host === 'codex') {
    const envEntries = Object.entries(server.env).map(([key, value]) => `${key} = ${tomlString(value)}`).join('\n');
    return {
      configuration: `[mcp_servers.stonemark]\ncommand = ${tomlString(server.command)}\nargs = [${server.args.map(tomlString).join(', ')}]\n\n[mcp_servers.stonemark.env]\n${envEntries}\n`,
      configurationFormat: 'toml',
    };
  }
  if (host === 'claude-code' || host === 'antigravity') {
    return {
      configuration: JSON.stringify({ mcpServers: { stonemark: server } }, null, 2),
      configurationFormat: 'json',
    };
  }
  return {
    configuration: JSON.stringify(dshCordisPatch(server, 'mcp-stonemark'), null, 2),
    configurationFormat: 'json',
  };
}

function dshCordisPatch(server: HandoffServer, id: string) {
  return [{ insert: [{ id, name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'stonemark', transport: 'stdio', ...server } }] }];
}

export function dshPluginBundle(server: HandoffServer, version: string): DshPluginBundle {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('石标版本号无效，无法生成 DSH 插件包');
  const patch = JSON.stringify(dshCordisPatch(server, 'stonemark-local-connector'), null, 2) + '\n';
  return {
    packageManifest: {
      name: 'stonemark-dsh-connector',
      version,
      private: true,
      dsh: { bundle: { patch: 'cordis.patch.yml' } },
    },
    patch,
  };
}

export function handoffSetupInstructions(host: FeedbackHost): string[] {
  if (host === 'antigravity') {
    return [
      '将 JSON 配置合并到 ~/.gemini/config/mcp_config.json（或在 Antigravity 菜单 “... > MCP Servers” 中添加，也可使用 agy mcp add 管理；通过 StoneMark 点击“启动 AI 宿主”时也会自动同步该配置）。',
      '每次处理批次前先读取项目契约和工作区上下文，再领取对应批次。',
    ];
  }
  return [
    '将配置复制到宿主提供的 MCP 设置中。',
    '每次处理批次前先读取项目契约和工作区上下文，再领取对应批次。',
  ];
}

export function handoffInstructions(input: {
  workspaceId: string;
  sourceDirectory: string;
  batchId: string;
  host: FeedbackHost;
  claimRequestId?: string;
}): string[] {
  return [
    `请为 石标工作区 ${input.workspaceId} 处理反馈批次 ${input.batchId}。你使用的宿主是 ${input.host}，源项目的完整路径为 ${JSON.stringify(input.sourceDirectory)}。`,
    input.claimRequestId
      ? `开始前先读取 project_get_contract 和 project_get_context，核对工作区与项目约定。然后必须调用 review_claim_batch，精确参数为 ${JSON.stringify({ workspaceId: input.workspaceId, batchId: input.batchId, requestId: input.claimRequestId })}；不要换用其它 requestId。以服务返回的 baseRevisionId 作为本次工作的基准修订。`
      : '开始前先读取 project_get_contract 和 project_get_context，核对工作区与项目约定。随后调用 review_claim_batch，并以服务返回的 baseRevisionId 作为本次工作的基准修订。',
    '处理每个问题时，调用 review_get 查看冻结证据、已确认定位、原修订、目标修订、基准修订和历史记录；若 history 中存在人工补充说明（kind: "comment"），请优先结合最新补充说明与原始截图执行修改。需要查看原图时调用 evidence_get；需要了解已发布流程时用 flow_get 分页读取。',
    '只有定位唯一且页面含义吻合时，才修改源目录里的项目文件。目标缺失或有歧义时，提交 needsRelocation 并说明原因，不要猜测目标。',
    '完成后根据源文件最终内容的 SHA-256 调用 review_submit_fix；需要结束领取时再调用 review_finish_attempt。石标中保存的是固定快照，实际修改的是上述源目录。',
    '请勿自动提交、推送或部署。修复结果由用户后续人工通过或退回。不要在步骤或说明中写入访问凭据或敏感输入。',
  ];
}
