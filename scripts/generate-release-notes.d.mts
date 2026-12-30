export function parseCliArgs(args: string[]): { tag: string; repo: string; output: string };
export function classifyCommitSubject(subject: string): {
  category: 'feat' | 'fix' | 'improve' | 'other';
  summary: string;
};
export function formatReleaseNotes(input: {
  tag: string;
  previousTag?: string | null;
  repo?: string;
  commits: Array<{ hash: string; subject: string }>;
}): string;
export function generateReleaseNotesForTag(options: {
  tag: string;
  repo?: string;
  rootDir?: string;
}): string;
