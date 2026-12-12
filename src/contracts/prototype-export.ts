import { z } from 'zod';
import { idSchema } from './index.js';

export const prototypeExportInputSchema = z.object({
  revisionId: z.string().regex(/^R[1-9][0-9]*$/),
  entryPageId: idSchema,
  scenarioId: idSchema.nullable(),
  platform: z.enum(['windows', 'macos', 'both']),
}).strict();
export type PrototypeExportInput = z.infer<typeof prototypeExportInputSchema>;

export type PrototypeDiagnostic = {
  severity: 'warning' | 'error';
  code: 'external-url' | 'missing-resource' | 'missing-fixture' | 'invalid-reference';
  path: string;
  message: string;
};

export type PrototypeExportResult = {
  archivePath: string;
  fileName: string;
  revisionId: string;
  entryPageId: string;
  scenarioId: string | null;
  platform: PrototypeExportInput['platform'];
  diagnostics: PrototypeDiagnostic[];
};
