import { z } from 'zod';
import { idSchema, type Project } from './index.js';
import { validateViewport, type ViewportPreference } from './viewport.js';

const viewportPreferenceSchema = z.object({
  mode: z.enum(['responsive', 'desktop', 'mobile', 'custom']),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  zoom: z.union([z.literal('fit'), z.literal(25), z.literal(50), z.literal(75), z.literal(100)] as const),
}).strict().transform(value => validateViewport(value));

const allowedOriginSchema = z.string().trim().min(1).max(2048).refine(value => {
  if (value.includes('*') || value.includes('?') || value.includes('#') || /[\u0000-\u0020\\]/.test(value)) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return (url.protocol === 'http:' || url.protocol === 'https:')
    && url.username === ''
    && url.password === ''
    && (url.pathname === '' || url.pathname === '/')
    && url.search === ''
    && url.hash === '';
}, '来源必须是无凭据、路径、查询与片段的 HTTP(S) origin');

export function normalizeAllowedOrigin(value: string): string {
  const parsed = allowedOriginSchema.parse(value);
  return new URL(parsed).origin;
}

export function normalizeAllowedOrigins(values: string[]): string[] {
  const unique = new Set<string>();
  for (const value of values) unique.add(normalizeAllowedOrigin(value));
  return [...unique].sort();
}

const networkSettingsSchema = z.object({
  allowedOrigins: z.array(allowedOriginSchema).max(128),
}).strict().transform(network => ({ allowedOrigins: normalizeAllowedOrigins(network.allowedOrigins) }));

export const workspaceSettingsPayloadSchema = z.object({
  defaultEntryPageId: idSchema.optional(),
  defaultScenarioId: idSchema.nullable().optional(),
  viewport: viewportPreferenceSchema.optional(),
  network: networkSettingsSchema,
}).strict();

export type WorkspaceSettingsPayload = z.input<typeof workspaceSettingsPayloadSchema>;
export type NormalizedWorkspaceSettings = z.output<typeof workspaceSettingsPayloadSchema>;

export const workspaceSettingsSchema = z.object({
  workspaceId: idSchema,
  version: z.number().int().positive().nullable(),
  updatedAt: z.string().datetime().nullable(),
  settings: workspaceSettingsPayloadSchema,
}).strict();

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;

export const saveWorkspaceSettingsInputSchema = z.object({
  settings: workspaceSettingsPayloadSchema,
  expectedVersion: z.number().int().positive().nullable(),
}).strict();

export type SaveWorkspaceSettingsInput = z.input<typeof saveWorkspaceSettingsInputSchema>;

export type WorkspacePreviewDefaults = {
  entryPageId: string;
  scenarioId: string | null;
  diagnostics: string[];
};

export type WorkspacePreviewExplicitSelection = {
  entryPageId?: string | null;
  scenarioId?: string | null;
};

/** 根据当前冻结项目计算普通新预览的默认页面和场景。baseline由调用方作为完整元组优先处理。 */
export function resolveWorkspacePreviewDefaults(
  project: Project,
  settings: NormalizedWorkspaceSettings,
  explicit: WorkspacePreviewExplicitSelection = {},
): WorkspacePreviewDefaults {
  const diagnostics: string[] = [];
  const pageIds = new Set(project.modules.flatMap(module => module.pages.map(page => page.id)));
  const scenarios = new Map((project.scenarios ?? []).map(scenario => [scenario.id, scenario]));

  let scenarioId: string | null;
  if (explicit.scenarioId !== undefined) {
    scenarioId = explicit.scenarioId;
    if (scenarioId && !scenarios.has(scenarioId)) {
      throw new Error(`显式场景 ${scenarioId} 不属于所选修订`);
    }
  } else if (settings.defaultScenarioId !== undefined) {
    scenarioId = settings.defaultScenarioId;
    if (scenarioId && !scenarios.has(scenarioId)) {
      diagnostics.push(`工作区默认场景 ${scenarioId} 不属于所选修订，已回落到项目默认场景`);
      scenarioId = project.defaultScenarioId ?? null;
      if (scenarioId && !scenarios.has(scenarioId)) {
        diagnostics.push(`项目默认场景 ${scenarioId} 不属于所选修订，已按无场景打开`);
        scenarioId = null;
      }
    }
  } else {
    scenarioId = project.defaultScenarioId ?? null;
    if (scenarioId && !scenarios.has(scenarioId)) {
      diagnostics.push(`项目默认场景 ${scenarioId} 不属于所选修订，已按无场景打开`);
      scenarioId = null;
    }
  }

  let entryPageId: string;
  if (explicit.entryPageId !== undefined && explicit.entryPageId !== null) {
    entryPageId = explicit.entryPageId;
    if (!pageIds.has(entryPageId)) {
      throw new Error(`显式入口页面 ${entryPageId} 不属于所选修订`);
    }
  } else {
    entryPageId = '';
  }
  if (!entryPageId && settings.defaultEntryPageId) {
    if (pageIds.has(settings.defaultEntryPageId)) entryPageId = settings.defaultEntryPageId;
    else diagnostics.push(`工作区默认入口页面 ${settings.defaultEntryPageId} 不属于所选修订，已回落`);
  }
  if (!entryPageId && scenarioId) {
    const scenario = scenarios.get(scenarioId);
    if (scenario && pageIds.has(scenario.entryPageId)) entryPageId = scenario.entryPageId;
  }
  if (!entryPageId) {
    entryPageId = project.entryPageId;
    if (!pageIds.has(entryPageId)) {
      diagnostics.push(`项目入口页面 ${entryPageId} 不属于所选修订，无法解析预览入口`);
    }
  }

  return { entryPageId, scenarioId, diagnostics };
}
