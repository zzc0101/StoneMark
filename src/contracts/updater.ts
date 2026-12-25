import { z } from 'zod';

export const DEFAULT_UPDATE_GITHUB_OWNER = 'zzc0101';
export const DEFAULT_UPDATE_GITHUB_REPO = 'StoneMark';

export const updateSourceSchema = z.enum(['github', 'custom']);
export type UpdateSource = z.infer<typeof updateSourceSchema>;

export const updateChannelSchema = z.enum(['stable', 'beta']);
export type UpdateChannel = z.infer<typeof updateChannelSchema>;

export const updateStatusSchema = z.enum([
  'idle',
  'checking',
  'not_available',
  'available',
  'downloading',
  'downloaded',
  'checking_guard',
  'blocked',
  'installing',
  'error',
]);
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

export const updateInstallModeSchema = z.enum([
  'windows_nsis',
  'macos_auto',
  'macos_dmg_manual',
  'unsupported',
]);
export type UpdateInstallMode = z.infer<typeof updateInstallModeSchema>;

const customFeedUrlSchema = z
  .string()
  .max(2048, '自定义更新源地址过长')
  .transform((value) => value.trim())
  .refine((value) => {
    if (!value) return true;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  }, { message: '自定义更新源必须为有效的 HTTPS 地址，且不能包含内嵌凭据' });

const skippedVersionSchema = z.union([
  z.null(),
  z.string()
    .transform((value) => value.trim().replace(/^v/i, ''))
    .refine((value) => value === '' || /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value), {
      message: '版本号格式无效',
    })
    .transform((value) => (value === '' ? null : value)),
]).default(null);

export const appUpdatePreferencesSchema = z.object({
  autoCheckOnStartup: z.boolean().default(true),
  channel: updateChannelSchema.default('stable'),
  source: updateSourceSchema.default('github'),
  customFeedUrl: customFeedUrlSchema.default(''),
  skippedVersion: skippedVersionSchema,
}).superRefine((value, ctx) => {
  if (value.source === 'custom' && !value.customFeedUrl) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['customFeedUrl'],
      message: '选择自定义镜像源时必须填写 HTTPS 地址',
    });
  }
});

export type AppUpdatePreferences = z.infer<typeof appUpdatePreferencesSchema>;

export const DEFAULT_APP_UPDATE_PREFERENCES: AppUpdatePreferences = {
  autoCheckOnStartup: true,
  channel: 'stable',
  source: 'github',
  customFeedUrl: '',
  skippedVersion: null,
};

export interface UpdateBlocker {
  code:
    | 'RECORDING_ACTIVE'
    | 'REPLAY_ACTIVE'
    | 'DELIVERY_ACTIVE'
    | 'COMPARISON_ACTIVE'
    | 'WORKSPACE_SAVING'
    | 'ACTIVE_REVIEW_ATTEMPT'
    | 'ACTIVE_AI_HOST_RUN'
    | 'SERVICE_STATUS_UNKNOWN';
  scope: 'desktop' | 'workspace' | 'service';
  workspaceId?: string;
  message: string;
}

export interface UpdateProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface UpdateAvailableInfo {
  version: string;
  releaseDate: string | null;
  releaseNotes: string | null;
  releasePageUrl: string | null;
  artifactName: string | null;
  artifactSize: number | null;
}

export interface UpdateLastInstallNotice {
  kind: 'upgraded' | 'incomplete';
  targetVersion: string;
  currentVersion: string;
  message: string;
}

export const updateReceiptSchema = z.object({
  schema: z.literal(1),
  targetVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  previousVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  platform: z.string().min(1),
  installMode: updateInstallModeSchema,
  startedAt: z.string().min(1),
  artifactPath: z.string().nullable(),
});
export type UpdateReceipt = z.infer<typeof updateReceiptSchema>;

export interface UpdateSnapshot {
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  installMode: UpdateInstallMode;
  macAutoUpdateCapable: boolean;
  status: UpdateStatus;
  source: UpdateSource;
  channel: UpdateChannel;
  customFeedUrl: string;
  autoCheckOnStartup: boolean;
  skippedVersion: string | null;
  available: UpdateAvailableInfo | null;
  progress: UpdateProgress | null;
  downloadedPath: string | null;
  blockers: UpdateBlocker[];
  error: string | null;
  lastCheckedAt: string | null;
  lastInstallNotice: UpdateLastInstallNotice | null;
  releasePageUrl: string;
  manualInstallOpened: boolean;
}
