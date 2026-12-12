import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let cachedVersion: string | undefined;

export function applicationVersion(): string {
  if (cachedVersion) return cachedVersion;
  const packagePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');
  const metadata = JSON.parse(readFileSync(packagePath, 'utf8')) as { version?: unknown };
  if (typeof metadata.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(metadata.version)) {
    throw new Error('应用 package.json 缺少有效版本号');
  }
  cachedVersion = metadata.version;
  return cachedVersion;
}
