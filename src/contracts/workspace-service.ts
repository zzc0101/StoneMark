import type { Project } from './index.js';
import type { WorkspaceSettingsPayload } from './workspace-settings.js';
export type { WorkspaceSettings } from './workspace-settings.js';

export type WorkspaceRecovery = {
  removedStagedFiles: number;
  missingObjects: string[];
  corruptObjects: string[];
  orphanObjects: string[];
};

export type WorkspaceContext = {
  kind: 'workspace' | 'demo';
  instanceId: string;
  workspaceId: string;
  project: Project;
  revisionId: string | null;
  revisions: { revisionId: string; project: Project }[];
  revisionStatus?: import('./revisions.js').RevisionScanStatus;
  storage: {
    sequence: number;
    stableRevisionId: string | null;
    saving: boolean;
    objectCount: number;
    evidenceCount: number;
    batchCount: number;
    activeAttemptId: string | null;
    recovery: WorkspaceRecovery;
  };
};

export type WorkspaceServiceStatus = {
  protocolVersion: 1;
  serviceVersion: string;
  capabilities: string[];
  instanceId: string;
  platform: NodeJS.Platform;
  pid: number;
  ready: boolean;
};

export type WorkspaceDiagnostic = {
  code: string;
  stage: string;
  path: string | null;
  message: string;
};

export type WorkspaceDiagnostics = {
  workspaceId: string;
  sourceDirectory: string | null;
  dataDirectory: string;
  registryPath: string;
  databaseBytes: number;
  walBytes: number;
  shmBytes: number;
  registryBytes: number;
  objectsBytes: number;
  stagingBytes: number;
  totalBytes: number;
  freeBytes: number | null;
  measuredAt: string;
  recovery: WorkspaceRecovery | null;
  revisionStatus: import('./revisions.js').RevisionScanStatus | null;
  diagnostics: WorkspaceDiagnostic[];
};

export type SaveWorkspaceSettingsInput = {
  settings: WorkspaceSettingsPayload;
  expectedVersion: number | null;
};
