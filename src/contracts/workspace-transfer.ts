import { z } from 'zod';
import { idSchema, type Project } from './index.js';
import type { FrozenRevision } from './revisions.js';
import type { WorkspaceContext } from './workspace-service.js';

export const transferKindSchema = z.enum(['backup', 'review']);
export type TransferKind = z.infer<typeof transferKindSchema>;

export const transferCountsSchema = z.object({
  revisions: z.number().int().nonnegative(),
  drafts: z.number().int().nonnegative(),
  batches: z.number().int().nonnegative(),
  events: z.number().int().nonnegative(),
  flows: z.number().int().nonnegative(),
  replayRuns: z.number().int().nonnegative(),
  objects: z.number().int().nonnegative(),
}).strict();
export type TransferCounts = z.infer<typeof transferCountsSchema>;

export const transferManifestSchema = z.object({
  format: z.literal('stonemark-transfer'),
  version: z.literal(1),
  kind: transferKindSchema,
  requestId: idSchema.optional(),
  sourceSchemaVersion: z.number().int().positive(),
  workspaceId: idSchema,
  projectId: idSchema,
  name: z.string().min(1).max(65536),
  selectedRevisionId: idSchema.nullable(),
  baseline: z.unknown().nullable(),
  metadata: z.object({ path: z.literal('metadata.json'), sha256: z.string().regex(/^[a-f0-9]{64}$/), sizeBytes: z.number().int().nonnegative() }).strict(),
  objects: z.array(z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), sizeBytes: z.number().int().nonnegative(), path: z.string().min(1).max(1024) }).strict()).max(49998),
  counts: transferCountsSchema,
}).strict();
export type TransferManifest = z.infer<typeof transferManifestSchema>;

export const exportWorkspacePackageInputSchema = z.object({
  kind: transferKindSchema,
  requestId: idSchema,
  destinationPath: z.string().trim().min(1).max(4096),
}).strict();
export type ExportWorkspacePackageInput = z.infer<typeof exportWorkspacePackageInputSchema>;
export type ExportWorkspacePackageResult = { archivePath: string; sha256: string; sizeBytes: number; manifest: TransferManifest };

export const inspectWorkspacePackageInputSchema = z.object({
  archivePath: z.string().trim().min(1).max(4096),
  workspaceId: idSchema.optional(),
}).strict();
export type InspectWorkspacePackageInput = z.infer<typeof inspectWorkspacePackageInputSchema>;
export type InspectWorkspacePackageResult = {
  previewToken: string;
  manifest: TransferManifest;
  counts: TransferCounts;
  totalBytes: number;
  diagnostics: string[];
  merge: { allowed: boolean; conflicts: string[] };
  restore: { existingWorkspaceId: boolean; requiresConfirmRebind: boolean };
};

export const importWorkspacePackageInputSchema = z.object({
  previewToken: idSchema,
  requestId: idSchema,
  mode: z.enum(['independent', 'merge', 'restore']),
  destinationDirectory: z.string().trim().min(1).max(4096).optional(),
  workspaceId: idSchema.optional(),
  confirmRebind: z.boolean().optional(),
}).strict();
export type ImportWorkspacePackageInput = z.infer<typeof importWorkspacePackageInputSchema>;
export type ImportWorkspacePackageResult = { workspace: WorkspaceContext; mode: ImportWorkspacePackageInput['mode']; counts: TransferCounts; diagnostics?: string[] };

export const materializeRevisionForExportInputSchema = z.object({
  operationId: idSchema.optional(),
  revisionId: idSchema,
  entryPageId: idSchema,
  scenarioId: idSchema.nullable(),
  destinationDirectory: z.string().trim().min(1).max(4096),
}).strict();
export type MaterializeRevisionForExportInput = z.infer<typeof materializeRevisionForExportInputSchema>;
export const materializationStatusSchema = z.object({
  operationId: idSchema,
  state: z.enum(['writing', 'complete', 'failed', 'notFound']),
  workspaceId: idSchema.nullable(),
  revisionId: idSchema.nullable(),
  targetDirectory: z.string().max(4096).nullable(),
  targetIdentity: z.string().max(256).nullable(),
  parentDirectory: z.string().max(4096).nullable(),
  parentIdentity: z.string().max(256).nullable(),
  completionMarkerPath: z.string().max(4096).nullable(),
  message: z.string().max(1000).nullable(),
}).strict();
export type MaterializationStatus = z.infer<typeof materializationStatusSchema>;
export const materializationAckInputSchema = z.object({
  operationId: idSchema,
  targetDirectory: z.string().trim().min(1).max(4096),
  targetIdentity: z.string().min(1).max(256),
  parentDirectory: z.string().trim().min(1).max(4096),
  parentIdentity: z.string().min(1).max(256),
  completionMarkerPath: z.string().trim().min(1).max(4096),
}).strict();
export type MaterializationAckInput = z.infer<typeof materializationAckInputSchema>;
export type MaterializeRevisionForExportResult = {
  revision: FrozenRevision;
  selection: { revisionId: string; entryPageId: string; scenarioId: string | null };
  project: Project;
  files: Array<{ path: string; sha256: string; sizeBytes: number }>;
  directory: string;
  operationId: string;
  completionMarkerPath: string | null;
  targetIdentity: string;
  parentDirectory: string;
  parentIdentity: string;
};
