import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FeedbackHost } from '../contracts/review-feedback.js';
import { discoverHostCommand, type HostCommandDiscovery } from './ai-host-adapters.js';
import { dshPluginBundle, type HandoffServer } from './handoff-runtime.js';
import { applicationVersion } from '../shared/app-version.js';

export type AgentId = FeedbackHost;
export const SUPPORTED_AGENT_IDS: readonly AgentId[] = ['codex', 'claude-code', 'antigravity', 'dsh'] as const;

export const AGENT_DISPLAY_NAMES: Record<AgentId, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  dsh: 'DSH',
};

export const AGENT_BINDING_BUNDLE_VERSION = 1;
export const STONEMARK_SKILL_NAME = 'stonemark-ui-workflow';
export const STONEMARK_ANCHOR_ID = 'agent-entry';
export const STONEMARK_MANAGED_MARKER_FILE = '.stonemark-managed.json';

export type ComponentBindingState = 'bound' | 'outdated' | 'unbound' | 'degraded' | 'error';
export type AgentBindingOverallState = 'not_installed' | 'unbound' | 'bound' | 'outdated' | 'error';

export type AgentBindingStatus = {
  agent: AgentId;
  label: string;
  installed: boolean;
  executableAvailable: boolean;
  command: string | null;
  discoveryMessage: string;
  status: AgentBindingOverallState;
  mcpState: ComponentBindingState;
  skillState: ComponentBindingState;
  anchorState: ComponentBindingState;
  mcpPath: string;
  skillLinkPath: string | null;
  canonicalSkillPath: string;
  anchorPath: string;
  userUnbound: boolean;
  lastSyncedAt: string | null;
  message: string;
};

export type AgentBindingSummary = {
  total: number;
  installedCount: number;
  executableCount: number;
  boundCount: number;
  outdatedCount: number;
  anyInstalled: boolean;
  anyExecutable: boolean;
  anyBound: boolean;
  canonicalSkillDir: string;
  canonicalSkillPath: string;
  bundleVersion: number;
};

export type AgentBindingsOverview = {
  agents: AgentBindingStatus[];
  summary: AgentBindingSummary;
};

export type AgentSyncResult = {
  agent: AgentId;
  ok: boolean;
  changed: boolean;
  status: AgentBindingStatus;
  error?: string;
};

export type AgentSyncAllResult = {
  overview: AgentBindingsOverview;
  results: AgentSyncResult[];
};

export type AgentBindingManifest = {
  schemaVersion: 1;
  bundleVersion: number;
  updatedAt: string;
  agents: Partial<Record<AgentId, {
    bound: boolean;
    userUnbound: boolean;
    skillDegraded?: boolean;
    lastSyncedAt: string | null;
    bundleVersion: number;
    mcpHash: string | null;
    skillHash: string | null;
    anchorHash: string | null;
  }>>;
};

export type AgentBindingOptions = {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  manifestPath?: string;
  mcpServer: HandoffServer;
  appVersion?: string;
  discoverCommand?: (agent: AgentId) => Promise<HostCommandDiscovery>;
  /** 仅用于测试受限文件系统下软链/联接失败的优雅降级 */
  createDirectoryLink?: (target: string, linkPath: string, platform: NodeJS.Platform) => void;
};

type JsonRecord = Record<string, unknown>;

const ANCHOR_START_REGEX = /^<!--\s*STONEMARK_MANAGED_START:agent-entry(?:\s+v\d+)?\s*-->$/;
const ANCHOR_END_REGEX = /^<!--\s*STONEMARK_MANAGED_END:agent-entry\s*-->$/;

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function resolveHomeDir(options: Pick<AgentBindingOptions, 'homeDir' | 'env'>): string {
  return options.homeDir?.trim() || options.env?.HOME?.trim() || options.env?.USERPROFILE?.trim() || os.homedir();
}

function resolvePlatform(options: Pick<AgentBindingOptions, 'platform'>): NodeJS.Platform {
  return options.platform ?? process.platform;
}

function normalizePathForCompare(target: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(target);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function safeRealpath(target: string): string | null {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

function pathExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function atomicWriteFile(filePath: string, content: string, mode?: number): void {
  const directory = path.dirname(filePath);
  mkdirSync(directory, { recursive: true });
  const tempPath = path.join(directory, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tempPath, content, mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' });
    renameSync(tempPath, filePath);
  } catch (error) {
    try { rmSync(tempPath, { force: true }); } catch { /* 忽略临时文件清理失败 */ }
    throw error;
  }
}

function readOptionalText(filePath: string): { exists: boolean; content: string } {
  try {
    return { exists: true, content: readFileSync(filePath, 'utf8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { exists: false, content: '' };
    }
    throw error;
  }
}

export function canonicalSkillPaths(homeDir: string): { dir: string; skillFile: string; markerFile: string } {
  const dir = path.join(homeDir, '.agents', 'skills', STONEMARK_SKILL_NAME);
  return {
    dir,
    skillFile: path.join(dir, 'SKILL.md'),
    markerFile: path.join(dir, STONEMARK_MANAGED_MARKER_FILE),
  };
}

export function buildCanonicalSkillContent(): string {
  return [
    '---',
    `name: ${STONEMARK_SKILL_NAME}`,
    'description: >-',
    '  UI 与原型设计前置引导及 StoneMark（石标）协同闭环规范。当任务涉及 UI 设计、界面原型、视觉方案选择，或需要通过 StoneMark 进行多视口预览、标注反馈与迭代交付时启用。',
    '---',
    '',
    '# StoneMark UI 设计与协同工作流',
    '',
    '本 Skill 定义 AI Agent 与用户在 UI / 原型设计及 StoneMark（石标）协作过程中的标准交互流程。视觉方案的创意表达与审美判断由当前模型与用户共同决定，本规范只负责确保协作步骤清晰、可复用、不跳过关键决策。',
    '',
    '## 一、UI 设计前的现状判别',
    '',
    '每当用户提出新建或改造 UI / 页面 / 原型设计任务时，先检查当前项目目录是否已有产品设计基础（例如已存在的 `stonemark.design.json`、`stonemark.project.json`、设计 Token / 样式体系、现有页面骨架或 Logo 资产）：',
    '',
    '1. **已有产品设计基础**：',
    '   - 严格沿用项目现有的 Logo、布局框架与配色体系继续设计，不要强行推翻或打断用户当前任务。',
    '2. **尚无产品设计基础（全新项目或未定型界面）**：',
    '   - 不要直接硬写一套默认风格开始堆叠完整页面；先以清晰、轻量的步骤引导用户依次确定三项核心方案：',
    '     1. **Logo 方案**：提供多个不同方向或风格供用户选择或微调。',
    '     2. **产品布局方案**：明确信息架构、导航形态与核心内容区域划分，供用户选择。',
    '     3. **产品配色方案**：提供包含主色、强调色、中性层级（以及明暗主题基调）的候选方案供用户选择。',
    '   - 方案确定后，可将确认结果记录在项目中，保证后续多页面设计风格一致。',
    '',
    '## 二、与 StoneMark（石标）的协同配合',
    '',
    '1. **可视化预览与选型对比**：',
    '   - 当生成了可交互的 HTML 选型页或首版界面原型时，主动提示用户可以在 **StoneMark** 中直接打开项目目录，利用多视口（桌面 / 手机）与缩放画板直观对比效果。',
    '2. **精准标注与批次交接**：',
    '   - 当用户需要微调界面细节时，引导用户直接在 StoneMark 画布中通过元素拾取、圈注或流程录制生成冻结反馈批次，无需用文字反复描述界面位置。',
    '   - 处理 StoneMark 交接任务时，优先调用已绑定的 `stonemark` MCP 工具（`project_get_contract`、`project_get_context`、`review_list`、`review_claim_batch`、`review_get`、`evidence_get`、`flow_get`、`review_submit_fix`、`review_finish_attempt`）读取冻结证据、按源目录修改并回报结果。',
    '3. **修订对比与演示交付**：',
    '   - 修改完成后，提示用户回到 StoneMark 进行修订对比验收，并在确认后设置演示基线或导出独立可运行原型包。',
    '',
  ].join('\n');
}

export function buildGlobalAnchorBlock(skillDisplayPath = `~/.agents/skills/${STONEMARK_SKILL_NAME}/SKILL.md`): string {
  return [
    `<!-- STONEMARK_MANAGED_START:${STONEMARK_ANCHOR_ID} v${AGENT_BINDING_BUNDLE_VERSION} -->`,
    '## StoneMark 协作入口',
    `- 涉及 UI / 页面 / 原型设计任务时，先阅读并遵循全局 Skill：\`${skillDisplayPath}\`（若项目尚无 Logo、产品布局与配色设计，先分步引导用户选型，再结合 StoneMark 预览与打磨）。`,
    '- 涉及 StoneMark（石标）评审、标注修改或反馈批次时，优先调用 `stonemark` MCP 工具读取冻结上下文与证据。',
    `<!-- STONEMARK_MANAGED_END:${STONEMARK_ANCHOR_ID} -->`,
  ].join('\n');
}

/**
 * 在 Markdown 全局指令文件中幂等插入或更新 StoneMark 受管锚点块。
 * 若历史残留多段成对锚点块，会自动收敛为唯一一段；若起止标记不配对，则报错中止以避免误删用户内容。
 */
export function upsertManagedMarkdownBlock(existingContent: string, managedBlock: string): { content: string; changed: boolean } {
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const normalizedBlock = managedBlock.replace(/\r?\n/g, eol).trim();
  if (!existingContent.trim()) {
    const next = `${normalizedBlock}${eol}`;
    return { content: next, changed: existingContent !== next };
  }
  const lines = existingContent.split(/\r?\n/);
  const ranges: Array<{ start: number; end: number }> = [];
  let openStart = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (ANCHOR_START_REGEX.test(trimmed)) {
      if (openStart !== -1) {
        throw new Error('检测到未闭合的 StoneMark 受管锚点标记，已中止写入以保护原有指令文件');
      }
      openStart = i;
    } else if (ANCHOR_END_REGEX.test(trimmed)) {
      if (openStart === -1) {
        throw new Error('检测到孤立的 StoneMark 结束锚点标记，已中止写入以保护原有指令文件');
      }
      ranges.push({ start: openStart, end: i });
      openStart = -1;
    }
  }
  if (openStart !== -1) {
    throw new Error('检测到未闭合的 StoneMark 受管锚点标记，已中止写入以保护原有指令文件');
  }

  let nextLines: string[];
  const blockLines = normalizedBlock.split(eol);
  if (ranges.length === 0) {
    const trimmedEnd = [...lines];
    while (trimmedEnd.length > 0 && trimmedEnd[trimmedEnd.length - 1] === '') trimmedEnd.pop();
    nextLines = [...trimmedEnd, '', ...blockLines];
  } else {
    nextLines = [];
    let rangeIndex = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const currentRange = ranges[rangeIndex];
      if (currentRange && i === currentRange.start) {
        if (rangeIndex === 0) {
          nextLines.push(...blockLines);
        }
        i = currentRange.end;
        rangeIndex += 1;
        continue;
      }
      nextLines.push(lines[i]!);
    }
  }

  const collapsed = collapseExtraBlankLines(nextLines);
  const next = `${collapsed.join(eol)}${eol}`;
  return { content: next, changed: next !== existingContent };
}

export function removeManagedMarkdownBlock(existingContent: string): { content: string; changed: boolean } {
  if (!existingContent) return { content: '', changed: false };
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = existingContent.split(/\r?\n/);
  const ranges: Array<{ start: number; end: number }> = [];
  let openStart = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (ANCHOR_START_REGEX.test(trimmed)) {
      if (openStart !== -1) throw new Error('检测到未闭合的 StoneMark 受管锚点标记，已中止清理以保护原有指令文件');
      openStart = i;
    } else if (ANCHOR_END_REGEX.test(trimmed)) {
      if (openStart === -1) throw new Error('检测到孤立的 StoneMark 结束锚点标记，已中止清理以保护原有指令文件');
      ranges.push({ start: openStart, end: i });
      openStart = -1;
    }
  }
  if (openStart !== -1) throw new Error('检测到未闭合的 StoneMark 受管锚点标记，已中止清理以保护原有指令文件');
  if (ranges.length === 0) return { content: existingContent, changed: false };

  const kept: string[] = [];
  let rangeIndex = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const currentRange = ranges[rangeIndex];
    if (currentRange && i === currentRange.start) {
      i = currentRange.end;
      rangeIndex += 1;
      continue;
    }
    kept.push(lines[i]!);
  }
  const collapsed = collapseExtraBlankLines(kept);
  const next = collapsed.length === 0 ? '' : `${collapsed.join(eol)}${eol}`;
  return { content: next, changed: next !== existingContent };
}

function collapseExtraBlankLines(lines: string[]): string[] {
  const result: string[] = [];
  let blankRun = 0;
  for (const line of lines) {
    if (line.trim() === '') {
      blankRun += 1;
      if (result.length > 0 && blankRun <= 1) result.push('');
    } else {
      blankRun = 0;
      result.push(line);
    }
  }
  while (result.length > 0 && result[result.length - 1] === '') result.pop();
  return result;
}

function inspectManagedMarkdownAnchor(existingContent: string, expectedBlock: string): ComponentBindingState {
  if (!existingContent.trim()) return 'unbound';
  const lines = existingContent.split(/\r?\n/);
  const ranges: Array<{ start: number; end: number }> = [];
  let openStart = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (ANCHOR_START_REGEX.test(trimmed)) {
      if (openStart !== -1) return 'error';
      openStart = i;
    } else if (ANCHOR_END_REGEX.test(trimmed)) {
      if (openStart === -1) return 'error';
      ranges.push({ start: openStart, end: i });
      openStart = -1;
    }
  }
  if (openStart !== -1) return 'error';
  if (ranges.length === 0) return 'unbound';
  if (ranges.length > 1) return 'outdated';
  const actual = lines.slice(ranges[0]!.start, ranges[0]!.end + 1).join('\n').trim();
  const expected = expectedBlock.replace(/\r?\n/g, '\n').trim();
  return actual === expected ? 'bound' : 'outdated';
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function buildCodexMcpTomlSection(server: HandoffServer): string {
  const envEntries = Object.entries(server.env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key} = ${tomlString(value)}`)
    .join('\n');
  const lines = [
    '[mcp_servers.stonemark]',
    `command = ${tomlString(server.command)}`,
    `args = [${server.args.map(tomlString).join(', ')}]`,
  ];
  if (envEntries) {
    lines.push('', '[mcp_servers.stonemark.env]', envEntries);
  }
  return lines.join('\n');
}

function parseTomlHeaderName(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[')) return null;
  // 跳过 [[array]] 表头时不作为 stonemark 单表，但仍然作为新节边界结束之前的表
  const match = trimmed.match(/^\[{1,2}\s*([^\]]+?)\s*\]{1,2}(?:\s*#.*)?$/);
  if (!match) return null;
  return match[1]!.trim();
}

function isStonemarkTomlTable(headerName: string): boolean {
  const normalized = headerName
    .split('.')
    .map((part) => part.trim().replace(/^["']|["']$/g, ''))
    .join('.');
  return normalized === 'mcp_servers.stonemark' || normalized.startsWith('mcp_servers.stonemark.');
}

/**
 * 幂等更新 Codex 的 TOML 配置：精确提取并去重所有 [mcp_servers.stonemark] 及子表，替换为唯一一份最新节。
 */
export function upsertCodexMcpToml(existingContent: string, server: HandoffServer): { content: string; changed: boolean } {
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const sectionText = buildCodexMcpTomlSection(server).replace(/\r?\n/g, eol);
  const sectionLines = sectionText.split(eol);
  if (!existingContent.trim()) {
    const next = `${sectionText}${eol}`;
    return { content: next, changed: next !== existingContent };
  }

  const lines = existingContent.split(/\r?\n/);
  const output: string[] = [];
  let skippingStonemark = false;
  let inserted = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const header = parseTomlHeaderName(line);
    if (header !== null) {
      if (isStonemarkTomlTable(header)) {
        if (!inserted) {
          if (output.length > 0 && output[output.length - 1]!.trim() !== '') output.push('');
          output.push(...sectionLines);
          inserted = true;
        }
        skippingStonemark = true;
        continue;
      }
      if (skippingStonemark) {
        skippingStonemark = false;
        if (output.length > 0 && output[output.length - 1]!.trim() !== '') output.push('');
      }
      output.push(line);
      continue;
    }
    if (!skippingStonemark) {
      output.push(line);
    }
  }

  if (!inserted) {
    if (output.length > 0 && output[output.length - 1]!.trim() !== '') output.push('');
    output.push(...sectionLines);
  }

  const collapsed = collapseExtraBlankLines(output);
  const next = `${collapsed.join(eol)}${eol}`;
  return { content: next, changed: next !== existingContent };
}

export function removeCodexMcpToml(existingContent: string): { content: string; changed: boolean } {
  if (!existingContent.trim()) return { content: existingContent, changed: false };
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = existingContent.split(/\r?\n/);
  const output: string[] = [];
  let skippingStonemark = false;
  let removedAny = false;

  for (const line of lines) {
    const header = parseTomlHeaderName(line);
    if (header !== null) {
      if (isStonemarkTomlTable(header)) {
        skippingStonemark = true;
        removedAny = true;
        continue;
      }
      skippingStonemark = false;
      output.push(line);
      continue;
    }
    if (!skippingStonemark) output.push(line);
  }
  if (!removedAny) return { content: existingContent, changed: false };
  const collapsed = collapseExtraBlankLines(output);
  const next = collapsed.length === 0 ? '' : `${collapsed.join(eol)}${eol}`;
  return { content: next, changed: next !== existingContent };
}

function inspectCodexMcpToml(existingContent: string, server: HandoffServer): ComponentBindingState {
  if (!existingContent.trim()) return 'unbound';
  const lines = existingContent.split(/\r?\n/);
  const captured: string[] = [];
  let insideStonemark = false;
  let stonemarkHeaderCount = 0;

  for (const line of lines) {
    const header = parseTomlHeaderName(line);
    if (header !== null) {
      if (isStonemarkTomlTable(header)) {
        insideStonemark = true;
        if (header.replace(/\s+/g, '').replace(/["']/g, '') === 'mcp_servers.stonemark') {
          stonemarkHeaderCount += 1;
        }
        captured.push(line.trim());
        continue;
      }
      insideStonemark = false;
      continue;
    }
    if (insideStonemark && line.trim() !== '') {
      captured.push(line.trim());
    }
  }

  if (captured.length === 0) return 'unbound';
  if (stonemarkHeaderCount !== 1) return 'outdated';

  const expectedNormalized = buildCodexMcpTomlSection(server)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
  return captured.join('\n') === expectedNormalized ? 'bound' : 'outdated';
}

function normalizeServerForCompare(server: HandoffServer): HandoffServer {
  const sortedEnv = Object.fromEntries(
    Object.entries(server.env).sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    command: server.command,
    args: [...server.args],
    env: sortedEnv,
  };
}

function serversEqual(candidate: unknown, expected: HandoffServer): boolean {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const obj = candidate as Record<string, unknown>;
  if (obj.command !== expected.command) return false;
  if (!Array.isArray(obj.args) || obj.args.length !== expected.args.length) return false;
  for (let i = 0; i < expected.args.length; i += 1) {
    if (obj.args[i] !== expected.args[i]) return false;
  }
  const envObj = obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)
    ? obj.env as Record<string, unknown>
    : {};
  const expectedKeys = Object.keys(expected.env);
  const actualKeys = Object.keys(envObj);
  if (expectedKeys.length !== actualKeys.length) return false;
  return expectedKeys.every((key) => envObj[key] === expected.env[key]);
}

function parseJsonObjectConfig(filePath: string, raw: string, label: string): JsonRecord {
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${label} JSON 格式损坏（${filePath}），已中止写入以避免破坏原有配置`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 顶层必须是 JSON 对象（${filePath}），已中止写入以避免破坏原有配置`);
  }
  return parsed as JsonRecord;
}

function upsertJsonMcpServer(filePath: string, server: HandoffServer, label: string): { changed: boolean } {
  const { exists, content } = readOptionalText(filePath);
  const existing = exists ? parseJsonObjectConfig(filePath, content, label) : {};
  if (existing.mcpServers !== undefined && (!existing.mcpServers || typeof existing.mcpServers !== 'object' || Array.isArray(existing.mcpServers))) {
    throw new Error(`${label} 中的 mcpServers 必须是 JSON 对象（${filePath}），已中止写入以避免破坏原有配置`);
  }
  const existingServers = existing.mcpServers ? { ...(existing.mcpServers as JsonRecord) } : {};
  const normalizedServer = normalizeServerForCompare(server);
  if (serversEqual(existingServers.stonemark, normalizedServer)) {
    return { changed: false };
  }
  const nextConfig: JsonRecord = {
    ...existing,
    mcpServers: {
      ...existingServers,
      stonemark: normalizedServer,
    },
  };
  atomicWriteFile(filePath, `${JSON.stringify(nextConfig, null, 2)}\n`, 0o600);
  return { changed: true };
}

function removeJsonMcpServer(filePath: string, label: string): { changed: boolean } {
  const { exists, content } = readOptionalText(filePath);
  if (!exists || !content.trim()) return { changed: false };
  const existing = parseJsonObjectConfig(filePath, content, label);
  if (!existing.mcpServers || typeof existing.mcpServers !== 'object' || Array.isArray(existing.mcpServers)) {
    return { changed: false };
  }
  const existingServers = { ...(existing.mcpServers as JsonRecord) };
  if (!Object.hasOwn(existingServers, 'stonemark')) return { changed: false };
  delete existingServers.stonemark;
  const nextConfig: JsonRecord = {
    ...existing,
    mcpServers: existingServers,
  };
  atomicWriteFile(filePath, `${JSON.stringify(nextConfig, null, 2)}\n`, 0o600);
  return { changed: true };
}

function inspectJsonMcpServer(filePath: string, server: HandoffServer): ComponentBindingState {
  try {
    const { exists, content } = readOptionalText(filePath);
    if (!exists || !content.trim()) return 'unbound';
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'error';
    const mcpServers = (parsed as JsonRecord).mcpServers;
    if (mcpServers === undefined) return 'unbound';
    if (!mcpServers || typeof mcpServers !== 'object' || Array.isArray(mcpServers)) return 'error';
    const entry = (mcpServers as JsonRecord).stonemark;
    if (entry === undefined) return 'unbound';
    return serversEqual(entry, normalizeServerForCompare(server)) ? 'bound' : 'outdated';
  } catch {
    return 'error';
  }
}

type AgentPaths = {
  configRoot: string;
  mcpPath: string;
  skillLinkPath: string | null;
  anchorPath: string;
};

export function resolveAgentPaths(agent: AgentId, options: Pick<AgentBindingOptions, 'homeDir' | 'env'>): AgentPaths {
  const homeDir = resolveHomeDir(options);
  const env = options.env ?? process.env;
  if (agent === 'codex') {
    const configRoot = path.join(homeDir, '.codex');
    return {
      configRoot,
      mcpPath: path.join(configRoot, 'config.toml'),
      skillLinkPath: path.join(configRoot, 'skills', STONEMARK_SKILL_NAME),
      anchorPath: path.join(configRoot, 'AGENTS.md'),
    };
  }
  if (agent === 'claude-code') {
    const configRoot = path.join(homeDir, '.claude');
    return {
      configRoot,
      mcpPath: path.join(homeDir, '.claude.json'),
      skillLinkPath: path.join(configRoot, 'skills', STONEMARK_SKILL_NAME),
      anchorPath: path.join(configRoot, 'CLAUDE.md'),
    };
  }
  if (agent === 'antigravity') {
    const configRoot = path.join(homeDir, '.gemini');
    const mcpPath = env.STONEMARK_ANTIGRAVITY_MCP_CONFIG_PATH?.trim()
      || path.join(configRoot, 'config', 'mcp_config.json');
    return {
      configRoot,
      mcpPath,
      // Antigravity 原生扫描 ~/.agents/skills/，直接使用全局唯一 Skill 目录，无需额外软链
      skillLinkPath: null,
      anchorPath: path.join(configRoot, 'GEMINI.md'),
    };
  }
  const configRoot = path.join(homeDir, '.dsh');
  return {
    configRoot,
    mcpPath: path.join(configRoot, 'plugins', 'stonemark-dsh-connector', 'cordis.patch.yml'),
    skillLinkPath: path.join(configRoot, 'skills', STONEMARK_SKILL_NAME),
    anchorPath: path.join(configRoot, 'AGENTS.md'),
  };
}

function defaultCreateDirectoryLink(target: string, linkPath: string, platform: NodeJS.Platform): void {
  mkdirSync(path.dirname(linkPath), { recursive: true });
  const linkType = platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(target, linkPath, linkType);
}

function ensureCanonicalSkill(homeDir: string): { changed: boolean; hash: string; skillFile: string; dir: string } {
  const paths = canonicalSkillPaths(homeDir);
  const content = buildCanonicalSkillContent();
  const hash = sha256Text(content);
  mkdirSync(paths.dir, { recursive: true });

  const existing = readOptionalText(paths.skillFile);
  let changed = false;
  if (!existing.exists || existing.content !== content) {
    atomicWriteFile(paths.skillFile, content);
    changed = true;
  }

  const marker = {
    managedBy: 'stonemark',
    skill: STONEMARK_SKILL_NAME,
    bundleVersion: AGENT_BINDING_BUNDLE_VERSION,
    sha256: hash,
  };
  const markerText = `${JSON.stringify(marker, null, 2)}\n`;
  const existingMarker = readOptionalText(paths.markerFile);
  if (!existingMarker.exists || existingMarker.content !== markerText) {
    atomicWriteFile(paths.markerFile, markerText);
    changed = true;
  }

  return { changed, hash, skillFile: paths.skillFile, dir: paths.dir };
}

function inspectCanonicalSkill(homeDir: string): ComponentBindingState {
  const paths = canonicalSkillPaths(homeDir);
  const existing = readOptionalText(paths.skillFile);
  if (!existing.exists) return 'unbound';
  const expected = buildCanonicalSkillContent();
  return existing.content === expected ? 'bound' : 'outdated';
}

function isLinkPointingToCanonical(linkPath: string, canonicalDir: string, platform: NodeJS.Platform): boolean {
  try {
    const info = lstatSync(linkPath);
    if (!info.isSymbolicLink()) return false;
    const rawTarget = readlinkSync(linkPath);
    const resolvedTarget = path.resolve(path.dirname(linkPath), rawTarget);
    const targetReal = safeRealpath(resolvedTarget) ?? resolvedTarget;
    const canonicalReal = safeRealpath(canonicalDir) ?? canonicalDir;
    return normalizePathForCompare(targetReal, platform) === normalizePathForCompare(canonicalReal, platform);
  } catch {
    return false;
  }
}

function ensureAgentSkillMount(
  linkPath: string | null,
  canonicalDir: string,
  platform: NodeJS.Platform,
  createLink: (target: string, linkPath: string, platform: NodeJS.Platform) => void,
): { state: ComponentBindingState; changed: boolean } {
  if (!linkPath) return { state: 'bound', changed: false };
  if (isLinkPointingToCanonical(linkPath, canonicalDir, platform)) {
    return { state: 'bound', changed: false };
  }
  try {
    if (pathExists(linkPath)) {
      const info = lstatSync(linkPath);
      if (info.isSymbolicLink()) {
        rmSync(linkPath, { force: true });
      } else if (info.isDirectory() && pathExists(path.join(linkPath, STONEMARK_MANAGED_MARKER_FILE))) {
        // 旧版受管目录拷贝：安全迁移为指向全局唯一源的软链
        rmSync(linkPath, { recursive: true, force: true });
      } else {
        // 用户自己放置的同名目录或文件：绝不粗暴覆盖，降级由全局指令锚点读取唯一源
        return { state: 'degraded', changed: false };
      }
    }
    createLink(canonicalDir, linkPath, platform);
    return { state: 'bound', changed: true };
  } catch {
    // 受限文件系统或权限不足时优雅降级：实体文件仍在 ~/.agents/skills/ 且全局锚点已指路
    return { state: 'degraded', changed: false };
  }
}

function inspectAgentSkillMount(
  linkPath: string | null,
  homeDir: string,
  platform: NodeJS.Platform,
  skillDegraded = false,
): ComponentBindingState {
  const canonicalState = inspectCanonicalSkill(homeDir);
  if (canonicalState !== 'bound') return canonicalState;
  if (!linkPath) return 'bound';
  const canonicalDir = canonicalSkillPaths(homeDir).dir;
  if (isLinkPointingToCanonical(linkPath, canonicalDir, platform)) return 'bound';
  if (pathExists(linkPath) || skillDegraded) return 'degraded';
  return 'unbound';
}

function removeAgentSkillMount(linkPath: string | null, canonicalDir: string, platform: NodeJS.Platform): boolean {
  if (!linkPath || !pathExists(linkPath)) return false;
  try {
    const info = lstatSync(linkPath);
    if (info.isSymbolicLink() && isLinkPointingToCanonical(linkPath, canonicalDir, platform)) {
      rmSync(linkPath, { force: true });
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

function upsertDshMcpPlugin(mcpPath: string, server: HandoffServer, version: string): { changed: boolean } {
  const pluginDir = path.dirname(mcpPath);
  const manifestPath = path.join(pluginDir, 'package.json');
  const bundle = dshPluginBundle(normalizeServerForCompare(server), version);
  const manifestText = `${JSON.stringify(bundle.packageManifest, null, 2)}\n`;
  let changed = false;

  const existingPatch = readOptionalText(mcpPath);
  if (!existingPatch.exists || existingPatch.content !== bundle.patch) {
    atomicWriteFile(mcpPath, bundle.patch, 0o600);
    changed = true;
  }
  const existingManifest = readOptionalText(manifestPath);
  if (!existingManifest.exists || existingManifest.content !== manifestText) {
    atomicWriteFile(manifestPath, manifestText);
    changed = true;
  }
  return { changed };
}

function inspectDshMcpPlugin(mcpPath: string, server: HandoffServer, version: string): ComponentBindingState {
  try {
    const pluginDir = path.dirname(mcpPath);
    const manifestPath = path.join(pluginDir, 'package.json');
    const existingPatch = readOptionalText(mcpPath);
    const existingManifest = readOptionalText(manifestPath);
    if (!existingPatch.exists && !existingManifest.exists) return 'unbound';
    if (!existingPatch.exists || !existingManifest.exists) return 'outdated';
    const expected = dshPluginBundle(normalizeServerForCompare(server), version);
    const expectedManifest = `${JSON.stringify(expected.packageManifest, null, 2)}\n`;
    return existingPatch.content === expected.patch && existingManifest.content === expectedManifest ? 'bound' : 'outdated';
  } catch {
    return 'error';
  }
}

function removeDshMcpPlugin(mcpPath: string): { changed: boolean } {
  const pluginDir = path.dirname(mcpPath);
  if (!pathExists(pluginDir)) return { changed: false };
  rmSync(pluginDir, { recursive: true, force: true });
  return { changed: true };
}

function defaultManifestPath(homeDir: string): string {
  return path.join(homeDir, '.agents', '.stonemark-agent-bindings.json');
}

function readManifest(manifestPath: string): AgentBindingManifest {
  const fallback: AgentBindingManifest = {
    schemaVersion: 1,
    bundleVersion: AGENT_BINDING_BUNDLE_VERSION,
    updatedAt: new Date(0).toISOString(),
    agents: {},
  };
  try {
    const { exists, content } = readOptionalText(manifestPath);
    if (!exists || !content.trim()) return fallback;
    const parsed = JSON.parse(content) as Partial<AgentBindingManifest>;
    if (!parsed || typeof parsed !== 'object' || !parsed.agents || typeof parsed.agents !== 'object') return fallback;
    return {
      schemaVersion: 1,
      bundleVersion: typeof parsed.bundleVersion === 'number' ? parsed.bundleVersion : AGENT_BINDING_BUNDLE_VERSION,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fallback.updatedAt,
      agents: parsed.agents,
    };
  } catch {
    return fallback;
  }
}

function writeManifest(manifestPath: string, manifest: AgentBindingManifest): void {
  const next: AgentBindingManifest = {
    ...manifest,
    schemaVersion: 1,
    bundleVersion: AGENT_BINDING_BUNDLE_VERSION,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteFile(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 0o600);
}

function hasAgentInstallationDirectory(agent: AgentId, options: Pick<AgentBindingOptions, 'homeDir' | 'env'>): boolean {
  const paths = resolveAgentPaths(agent, options);
  if (agent === 'claude-code') {
    return pathExists(paths.configRoot) || pathExists(paths.mcpPath);
  }
  if (agent === 'antigravity') {
    const homeDir = resolveHomeDir(options);
    return pathExists(path.join(homeDir, '.gemini', 'antigravity'))
      || pathExists(path.join(homeDir, '.gemini', 'config', 'mcp_config.json'));
  }
  return pathExists(paths.configRoot);
}

async function discoverAgent(agent: AgentId, options: AgentBindingOptions): Promise<HostCommandDiscovery> {
  if (options.discoverCommand) return await options.discoverCommand(agent);
  return await discoverHostCommand({ host: agent, command: null, args: [], provider: null, model: null });
}

function computeOverallStatus(
  installed: boolean,
  mcpState: ComponentBindingState,
  skillState: ComponentBindingState,
  anchorState: ComponentBindingState,
): { status: AgentBindingOverallState; message: string } {
  const states = [mcpState, skillState, anchorState];
  if (states.includes('error')) {
    return { status: 'error', message: '检测到配置文件格式异常，请检查对应配置文件后重试同步' };
  }
  const allReady = mcpState === 'bound'
    && (skillState === 'bound' || skillState === 'degraded')
    && anchorState === 'bound';
  if (allReady) {
    return {
      status: 'bound',
      message: skillState === 'degraded'
        ? '已绑定（全局 Skill 已通过指令入口关联）'
        : '已完成绑定（MCP、全局 Skill 与指令入口均已同步）',
    };
  }
  const anyPresent = states.some((s) => s === 'bound' || s === 'outdated' || s === 'degraded');
  if (anyPresent) {
    return { status: 'outdated', message: '绑定配置已过期或不完整，建议同步更新' };
  }
  if (!installed) {
    return { status: 'not_installed', message: '未检测到本机安装该 Agent' };
  }
  return { status: 'unbound', message: '已检测到本机 Agent，尚未绑定 StoneMark' };
}

export async function inspectAgentBinding(agent: AgentId, options: AgentBindingOptions): Promise<AgentBindingStatus> {
  const homeDir = resolveHomeDir(options);
  const platform = resolvePlatform(options);
  const version = options.appVersion ?? applicationVersion();
  const manifestPath = options.manifestPath ?? defaultManifestPath(homeDir);
  const manifest = readManifest(manifestPath);
  const manifestEntry = manifest.agents[agent];
  const paths = resolveAgentPaths(agent, options);
  const canonical = canonicalSkillPaths(homeDir);
  const discovery = await discoverAgent(agent, options);
  const dirDetected = hasAgentInstallationDirectory(agent, options);
  const installed = Boolean(discovery.available || dirDetected);

  let mcpState: ComponentBindingState;
  if (agent === 'codex') {
    const existing = readOptionalText(paths.mcpPath);
    mcpState = existing.exists ? inspectCodexMcpToml(existing.content, options.mcpServer) : 'unbound';
  } else if (agent === 'dsh') {
    mcpState = inspectDshMcpPlugin(paths.mcpPath, options.mcpServer, version);
  } else {
    mcpState = inspectJsonMcpServer(paths.mcpPath, options.mcpServer);
  }

  const skillState = inspectAgentSkillMount(paths.skillLinkPath, homeDir, platform, Boolean(manifestEntry?.skillDegraded));
  const expectedAnchor = buildGlobalAnchorBlock();
  let anchorState: ComponentBindingState = 'unbound';
  try {
    const existingAnchor = readOptionalText(paths.anchorPath);
    anchorState = existingAnchor.exists ? inspectManagedMarkdownAnchor(existingAnchor.content, expectedAnchor) : 'unbound';
  } catch {
    anchorState = 'error';
  }

  const overall = computeOverallStatus(installed, mcpState, skillState, anchorState);

  return {
    agent,
    label: AGENT_DISPLAY_NAMES[agent],
    installed,
    executableAvailable: discovery.available,
    command: discovery.command,
    discoveryMessage: discovery.message,
    status: overall.status,
    mcpState,
    skillState,
    anchorState,
    mcpPath: paths.mcpPath,
    skillLinkPath: paths.skillLinkPath,
    canonicalSkillPath: canonical.skillFile,
    anchorPath: paths.anchorPath,
    userUnbound: Boolean(manifestEntry?.userUnbound),
    lastSyncedAt: manifestEntry?.lastSyncedAt ?? null,
    message: overall.message,
  };
}

export async function inspectAllAgentBindings(options: AgentBindingOptions): Promise<AgentBindingsOverview> {
  const homeDir = resolveHomeDir(options);
  const canonical = canonicalSkillPaths(homeDir);
  const agents = await Promise.all(SUPPORTED_AGENT_IDS.map((agent) => inspectAgentBinding(agent, options)));
  const installedCount = agents.filter((item) => item.installed).length;
  const executableCount = agents.filter((item) => item.executableAvailable).length;
  const boundCount = agents.filter((item) => item.status === 'bound').length;
  const outdatedCount = agents.filter((item) => item.status === 'outdated').length;
  return {
    agents,
    summary: {
      total: agents.length,
      installedCount,
      executableCount,
      boundCount,
      outdatedCount,
      anyInstalled: installedCount > 0,
      anyExecutable: executableCount > 0,
      anyBound: boundCount > 0,
      canonicalSkillDir: canonical.dir,
      canonicalSkillPath: canonical.skillFile,
      bundleVersion: AGENT_BINDING_BUNDLE_VERSION,
    },
  };
}

export async function bindAgent(agent: AgentId, options: AgentBindingOptions): Promise<AgentSyncResult> {
  const homeDir = resolveHomeDir(options);
  const platform = resolvePlatform(options);
  const version = options.appVersion ?? applicationVersion();
  const manifestPath = options.manifestPath ?? defaultManifestPath(homeDir);
  const createLink = options.createDirectoryLink ?? defaultCreateDirectoryLink;
  const paths = resolveAgentPaths(agent, options);

  try {
    let changed = false;

    // 1. 写入/更新全局唯一 Skill 实体（~/.agents/skills/stonemark-ui-workflow/SKILL.md）
    const skillResult = ensureCanonicalSkill(homeDir);
    if (skillResult.changed) changed = true;

    // 2. 按方案 A 为独立目录型 Agent 建立无副本软链/联接（Antigravity 原生发现 ~/.agents/skills/）
    const mountResult = ensureAgentSkillMount(paths.skillLinkPath, skillResult.dir, platform, createLink);
    if (mountResult.changed) changed = true;

    // 3. 幂等写入全局指令文件 3~5 行锚点入口
    const anchorBlock = buildGlobalAnchorBlock();
    const existingAnchor = readOptionalText(paths.anchorPath);
    const updatedAnchor = upsertManagedMarkdownBlock(existingAnchor.content, anchorBlock);
    if (updatedAnchor.changed || !existingAnchor.exists) {
      atomicWriteFile(paths.anchorPath, updatedAnchor.content);
      changed = true;
    }

    // 4. 幂等写入各 Agent 的 MCP 配置（JSON 按键合并 / TOML 区块去重 / DSH 固定插件目录）
    if (agent === 'codex') {
      const existingToml = readOptionalText(paths.mcpPath);
      const updatedToml = upsertCodexMcpToml(existingToml.content, options.mcpServer);
      if (updatedToml.changed || !existingToml.exists) {
        atomicWriteFile(paths.mcpPath, updatedToml.content, 0o600);
        changed = true;
      }
    } else if (agent === 'dsh') {
      const dshResult = upsertDshMcpPlugin(paths.mcpPath, options.mcpServer, version);
      if (dshResult.changed) changed = true;
    } else {
      const jsonResult = upsertJsonMcpServer(paths.mcpPath, options.mcpServer, `${AGENT_DISPLAY_NAMES[agent]} MCP 配置文件`);
      if (jsonResult.changed) changed = true;
    }

    // 5. 更新受管绑定清单
    const manifest = readManifest(manifestPath);
    const now = new Date().toISOString();
    manifest.agents[agent] = {
      bound: true,
      userUnbound: false,
      skillDegraded: mountResult.state === 'degraded',
      lastSyncedAt: now,
      bundleVersion: AGENT_BINDING_BUNDLE_VERSION,
      mcpHash: sha256Text(JSON.stringify(normalizeServerForCompare(options.mcpServer))),
      skillHash: skillResult.hash,
      anchorHash: sha256Text(anchorBlock),
    };
    writeManifest(manifestPath, manifest);

    const status = await inspectAgentBinding(agent, options);
    return { agent, ok: true, changed, status };
  } catch (error) {
    const status = await inspectAgentBinding(agent, options);
    return {
      agent,
      ok: false,
      changed: false,
      status,
      error: error instanceof Error ? error.message : 'Agent 绑定失败',
    };
  }
}

export async function unbindAgent(agent: AgentId, options: AgentBindingOptions): Promise<AgentSyncResult> {
  const homeDir = resolveHomeDir(options);
  const platform = resolvePlatform(options);
  const manifestPath = options.manifestPath ?? defaultManifestPath(homeDir);
  const paths = resolveAgentPaths(agent, options);
  const canonical = canonicalSkillPaths(homeDir);

  try {
    let changed = false;

    // 1. 移除 MCP 配置中的 stonemark 项
    if (agent === 'codex') {
      const existingToml = readOptionalText(paths.mcpPath);
      if (existingToml.exists) {
        const cleaned = removeCodexMcpToml(existingToml.content);
        if (cleaned.changed) {
          atomicWriteFile(paths.mcpPath, cleaned.content, 0o600);
          changed = true;
        }
      }
    } else if (agent === 'dsh') {
      const removed = removeDshMcpPlugin(paths.mcpPath);
      if (removed.changed) changed = true;
    } else {
      const removed = removeJsonMcpServer(paths.mcpPath, `${AGENT_DISPLAY_NAMES[agent]} MCP 配置文件`);
      if (removed.changed) changed = true;
    }

    // 2. 移除全局指令文件中的 StoneMark 锚点块
    const existingAnchor = readOptionalText(paths.anchorPath);
    if (existingAnchor.exists) {
      const cleanedAnchor = removeManagedMarkdownBlock(existingAnchor.content);
      if (cleanedAnchor.changed) {
        atomicWriteFile(paths.anchorPath, cleanedAnchor.content);
        changed = true;
      }
    }

    // 3. 移除该 Agent 的 Skill 软链挂载（绝不误删用户自有目录）
    if (removeAgentSkillMount(paths.skillLinkPath, canonical.dir, platform)) {
      changed = true;
    }

    // 4. 更新清单并标记 userUnbound=true（防止下次自动静默重绑违背用户意愿）
    const manifest = readManifest(manifestPath);
    manifest.agents[agent] = {
      bound: false,
      userUnbound: true,
      skillDegraded: false,
      lastSyncedAt: new Date().toISOString(),
      bundleVersion: AGENT_BINDING_BUNDLE_VERSION,
      mcpHash: null,
      skillHash: null,
      anchorHash: null,
    };
    writeManifest(manifestPath, manifest);

    // 5. 若所有 Agent 均已解除绑定，则一并清理受管的全局唯一 Skill 目录
    const remainingOverview = await inspectAllAgentBindings(options);
    const stillActive = remainingOverview.agents.some(
      (item) => item.agent !== agent && (item.mcpState === 'bound' || item.mcpState === 'outdated' || item.anchorState === 'bound' || item.anchorState === 'outdated'),
    );
    if (!stillActive && pathExists(canonical.markerFile)) {
      rmSync(canonical.dir, { recursive: true, force: true });
      changed = true;
    }

    const status = await inspectAgentBinding(agent, options);
    return { agent, ok: true, changed, status };
  } catch (error) {
    const status = await inspectAgentBinding(agent, options);
    return {
      agent,
      ok: false,
      changed: false,
      status,
      error: error instanceof Error ? error.message : 'Agent 解绑失败',
    };
  }
}

/**
 * 自动同步本机已检测到的 Agent：
 * - autoMode = true（后台静默启动调用）：跳过用户主动解绑过（userUnbound=true）的 Agent；
 * - autoMode = false（用户在设置中点击“手动一键同步”）：为全部已检测到的 Agent 执行幂等绑定/更新。
 */
export async function syncDetectedAgents(
  options: AgentBindingOptions & { autoMode?: boolean },
): Promise<AgentSyncAllResult> {
  const autoMode = options.autoMode ?? false;
  const before = await inspectAllAgentBindings(options);
  const results: AgentSyncResult[] = [];

  for (const item of before.agents) {
    if (!item.installed) continue;
    if (autoMode && item.userUnbound) continue;
    if (item.status === 'bound') {
      results.push({ agent: item.agent, ok: true, changed: false, status: item });
      continue;
    }
    const synced = await bindAgent(item.agent, options);
    results.push(synced);
  }

  const overview = await inspectAllAgentBindings(options);
  return { overview, results };
}
