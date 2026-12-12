import type { DemoBaseline, Project } from './index.js';

export type RevisionFile = { path: string; sha256: string; sizeBytes: number };
export type RevisionDraft = { project: Project; contentSha256: string; files: RevisionFile[] };
export type RevisionSummary = { revisionId: string; parentRevisionId: string | null; contentSha256: string; createdAt: string; fileCount: number };
export type RevisionInfo = RevisionSummary & { project: Project };
export type FrozenRevision = RevisionInfo & { files: RevisionFile[] };
export type RevisionScanStatus = { state: 'pending' | 'scanning' | 'ready' | 'error'; error?: { code: string; message: string } };
export type RevisionHistory = { latestRevisionId: string | null; baseline: DemoBaseline | null; revisions: RevisionSummary[]; status: RevisionScanStatus; nextOffset: number | null };
export type RevisionChange = { path: string; kind: 'added' | 'modified' | 'deleted'; beforeSha256: string | null; afterSha256: string | null };
export type RevisionChanges = { fromRevisionId: string | null; toRevisionId: string; changes: RevisionChange[]; nextOffset: number | null };
export type RevisionPreview = {
  sessionId: string;
  origin: string;
  url: string;
  revisionId: string;
  entryPageId: string;
  scenarioId: string | null;
  allowedOrigins: string[];
  diagnostics?: string[];
};
