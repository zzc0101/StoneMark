import { existsSync, lstatSync, realpathSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * 在源码、编译产物和 Electron resources 布局中解析唯一的本机管道 helper。
 * 不搜索 PATH，也不从项目外部挑选可执行文件。
 */
export function resolveWindowsPipeHelper(here: string, resourcesPath?: string): string {
  if (!path.isAbsolute(here)) throw new Error('管道 helper 的模块目录必须是绝对路径');

  const directories = [
    path.resolve(here, '../../dist/workspace-service'),
    path.resolve(here),
  ];
  if (resourcesPath && path.isAbsolute(resourcesPath)) {
    directories.push(path.resolve(resourcesPath, 'app/dist/workspace-service'));
  }

  const candidates: string[] = [];
  for (const directory of directories) {
    const pointerPath = path.join(directory, 'stonemark-pipe.current.json');
    let pointerInfo;
    try { pointerInfo = lstatSync(pointerPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      candidates.push(path.join(directory, 'stonemark-pipe.exe'));
      continue;
    }

    if (!pointerInfo.isFile() || pointerInfo.isSymbolicLink()) throw new Error('管道 helper 指针必须是普通文件');
    let pointer: { format?: string; version?: number; fileName?: string; outputSha256?: string };
    try { pointer = JSON.parse(readFileSync(pointerPath, 'utf8')); }
    catch { throw new Error('管道 helper 指针内容无效'); }
    if (pointer.format !== 'stonemark-windows-pipe-helper' || pointer.version !== 1
      || typeof pointer.fileName !== 'string' || !/^stonemark-pipe-[a-f0-9]{16,64}-[a-f0-9]{64}\.exe$/i.test(pointer.fileName)
      || typeof pointer.outputSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(pointer.outputSha256)) {
      throw new Error('管道 helper 指针字段无效');
    }

    const target = path.join(directory, pointer.fileName);
    if (!existsSync(target)) throw new Error('指针指定的管道 helper 不存在');
    const targetInfo = lstatSync(target);
    if (!targetInfo.isFile() || targetInfo.isSymbolicLink()) throw new Error('指针指定的管道 helper 必须是普通文件');
    const realDirectory = realpathSync(directory);
    const realTarget = realpathSync(target);
    if (path.dirname(realTarget).toLocaleLowerCase('en-US') !== realDirectory.toLocaleLowerCase('en-US')) {
      throw new Error('指针指定的管道 helper 超出应用目录');
    }
    if (hashFile(realTarget) !== pointer.outputSha256.toLowerCase()) throw new Error('指针指定的管道 helper 哈希不匹配');
    candidates.push(realTarget);
  }

  const existing = new Map<string, string>();
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const info = lstatSync(candidate);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('管道 helper 必须是普通文件，不能通过符号链接加载');
    const actual = realpathSync(candidate);
    existing.set(actual.toLocaleLowerCase('en-US'), actual);
  }

  if (existing.size === 0) throw new Error('未找到随应用提供的 Windows 管道 helper');
  if (existing.size > 1) throw new Error('检测到多个不同的 Windows 管道 helper，无法安全确定使用版本');
  return existing.values().next().value!;
}

function hashFile(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}
