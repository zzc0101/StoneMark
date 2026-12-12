import path from 'node:path';
import { mkdirSync, statSync } from 'node:fs';

function argumentValue(args: readonly string[], switchName: string): string | undefined {
  const prefix = `${switchName}=`;
  const combined = args.find(argument => argument.startsWith(prefix));
  if (combined) return combined.slice(prefix.length) || undefined;
  const index = args.indexOf(switchName);
  if (index < 0) return undefined;
  const value = args[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

export function resolveUserDataPath(args: readonly string[], appDataDirectory: string): string {
  const override = argumentValue(args, '--d01-user-data') ?? argumentValue(args, '--user-data-dir');
  return path.resolve(override ?? path.join(appDataDirectory, 'stonemark-d01'));
}

export function prepareUserDataPath(args: readonly string[], appDataDirectory: string): string {
  const target = resolveUserDataPath(args, appDataDirectory);
  try {
    mkdirSync(target, { recursive: true });
    if (!statSync(target).isDirectory()) throw new Error('目标路径不是目录');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`无法准备应用资料目录：${target}（${detail}）`);
  }
  return target;
}
