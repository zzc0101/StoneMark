import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 解析命令行参数。
 * @param {string[]} args
 */
export function parseCliArgs(args) {
  const options = { tag: '', repo: process.env.GITHUB_REPOSITORY || 'zzc0101/StoneMark', output: '' };
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--tag' || token === '--repo' || token === '--output') {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${token} 缺少参数值`);
      if (token === '--tag') options.tag = value.trim();
      else if (token === '--repo') options.repo = value.trim();
      else options.output = value.trim();
      i += 1;
    } else {
      throw new Error(`未知参数：${token}`);
    }
  }
  if (!options.tag) throw new Error('必须通过 --tag 指定版本标签（例如 v0.1.0）');
  return options;
}

/**
 * 解析单条提交信息为分类与可读摘要。
 * @param {string} subject
 * @returns {{ category: 'feat' | 'fix' | 'improve' | 'other', summary: string }}
 */
export function classifyCommitSubject(subject) {
  const trimmed = String(subject || '').trim();
  const match = /^([a-zA-Z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/u.exec(trimmed);
  if (!match) return { category: 'other', summary: trimmed };
  const type = match[1].toLowerCase();
  const summary = match[3].trim();
  if (type === 'feat') return { category: 'feat', summary };
  if (type === 'fix') return { category: 'fix', summary };
  if (type === 'style' || type === 'perf' || type === 'refactor') return { category: 'improve', summary };
  return { category: 'other', summary };
}

/**
 * 根据提交记录组装结构化中文 Release Notes。
 * @param {{
 *   tag: string,
 *   previousTag?: string | null,
 *   repo?: string,
 *   commits: Array<{ hash: string, subject: string }>,
 * }} input
 */
export function formatReleaseNotes({ tag, previousTag = null, repo = 'zzc0101/StoneMark', commits = [] }) {
  const version = tag.replace(/^v/i, '');
  const buckets = {
    feat: [],
    fix: [],
    improve: [],
    other: [],
  };
  for (const item of commits) {
    if (!item?.subject || /^Merge\s/i.test(item.subject)) continue;
    const { category, summary } = classifyCommitSubject(item.subject);
    if (!summary) continue;
    buckets[category].push(`- ${summary}（\`${item.hash}\`）`);
  }

  const lines = [
    `StoneMark（石标）\`${tag}\` 版本更新说明。`,
    '',
  ];

  const sections = [
    ['## 新增功能', buckets.feat],
    ['## 问题修复', buckets.fix],
    ['## 优化与调整', buckets.improve],
    ['## 其他变更', buckets.other],
  ];

  let hasSection = false;
  for (const [heading, items] of sections) {
    if (!items.length) continue;
    hasSection = true;
    lines.push(heading, '', ...items, '');
  }

  if (!hasSection) {
    lines.push('## 更新内容', '', '- 例行构建与维护更新。', '');
  }

  lines.push(
    '## 下载与安装',
    '',
    '请在下方 **Assets** 中按系统架构选择对应安装包：',
    '',
    `- **macOS（Apple Silicon，M1/M2/M3/M4）**：\`StoneMark-${version}-arm64.dmg\``,
    `- **macOS（Intel 芯片）**：\`StoneMark-${version}-x64.dmg\``,
    `- **Windows（64 位）**：\`StoneMark-${version}-Setup-x64.exe\``,
    '- **文件校验清单**：`SHA256SUMS.txt`',
    '',
    '> **macOS 首次打开提示**：若当前安装包未经过 Apple 公证，首次打开遇系统拦截时请在访达中右键「打开」，或安装到 `/Applications` 后在终端执行：',
    '> `xattr -dr com.apple.quarantine /Applications/StoneMark.app`',
    '',
    '---',
    '',
    previousTag
      ? `完整变更对比：https://github.com/${repo}/compare/${previousTag}...${tag}`
      : `完整提交记录：https://github.com/${repo}/commits/${tag}`,
    '',
  );

  return lines.join('\n');
}

function runGit(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function findPreviousTag(tag) {
  try {
    const prev = runGit(['describe', '--tags', '--abbrev=0', `${tag}^`]);
    return prev && prev !== tag ? prev : null;
  } catch {
    return null;
  }
}

function readCommits(range) {
  try {
    const raw = runGit(['log', '--no-merges', '--pretty=format:%h%x1f%s', range]);
    if (!raw) return [];
    return raw.split('\n').map((line) => {
      const [hash, subject] = line.split('\x1f');
      return { hash: (hash || '').trim(), subject: (subject || '').trim() };
    }).filter((item) => item.hash && item.subject);
  } catch {
    return [];
  }
}

/**
 * 为指定 tag 生成发布说明：若存在 docs/releases/<tag>.md 则优先使用，否则基于 Git 历史自动生成中文更新说明。
 */
export function generateReleaseNotesForTag({ tag, repo = 'zzc0101/StoneMark', rootDir = root }) {
  const manualPath = path.join(rootDir, 'docs', 'releases', `${tag}.md`);
  if (existsSync(manualPath)) {
    const content = readFileSync(manualPath, 'utf8').trim();
    if (content) return `${content}\n`;
  }

  const refExists = (() => {
    try {
      runGit(['rev-parse', '--verify', tag]);
      return true;
    } catch {
      return false;
    }
  })();

  const targetRef = refExists ? tag : 'HEAD';
  const previousTag = findPreviousTag(targetRef);
  const range = previousTag ? `${previousTag}..${targetRef}` : targetRef;
  const commits = readCommits(range);
  return formatReleaseNotes({ tag, previousTag, repo, commits });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const options = parseCliArgs(process.argv.slice(2));
  const markdown = generateReleaseNotesForTag(options);
  if (options.output) {
    writeFileSync(path.resolve(options.output), markdown, 'utf8');
  } else {
    process.stdout.write(markdown);
  }
}
