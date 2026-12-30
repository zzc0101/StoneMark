import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  classifyCommitSubject,
  formatReleaseNotes,
  generateReleaseNotesForTag,
} from '../scripts/generate-release-notes.mjs';

test('classifyCommitSubject 正确归类 Conventional Commits 并保留中文摘要', () => {
  assert.deepEqual(classifyCommitSubject('feat(board): 支持已通过问题留痕移出'), {
    category: 'feat',
    summary: '支持已通过问题留痕移出',
  });
  assert.deepEqual(classifyCommitSubject('fix(ui)!: 修复首页排序分段溢出'), {
    category: 'fix',
    summary: '修复首页排序分段溢出',
  });
  assert.deepEqual(classifyCommitSubject('style(desktop): 调整列头数字角标间距'), {
    category: 'improve',
    summary: '调整列头数字角标间距',
  });
  assert.deepEqual(classifyCommitSubject('chore: 清理无用脚本'), {
    category: 'other',
    summary: '清理无用脚本',
  });
});

test('formatReleaseNotes 按中文栏目汇总更新内容、平台安装包与版本对比链接', () => {
  const md = formatReleaseNotes({
    tag: 'v0.1.1',
    previousTag: 'v0.1.0',
    repo: 'zzc0101/StoneMark',
    commits: [
      { hash: 'aaa1111', subject: 'feat(workbench): 支持左右方向键切页' },
      { hash: 'bbb2222', subject: 'fix(board): 修复空列边框不一致' },
      { hash: 'ccc3333', subject: 'Merge pull request #12 from demo' },
      { hash: 'ddd4444', subject: 'refactor(ui): 简化下拉定位逻辑' },
    ],
  });

  assert.match(md, /## 新增功能[\s\S]*- 支持左右方向键切页（`aaa1111`）/u);
  assert.match(md, /## 问题修复[\s\S]*- 修复空列边框不一致（`bbb2222`）/u);
  assert.match(md, /## 优化与调整[\s\S]*- 简化下拉定位逻辑（`ddd4444`）/u);
  assert.doesNotMatch(md, /Merge pull request/u);
  assert.match(md, /StoneMark-0\.1\.1-arm64\.dmg/u);
  assert.match(md, /StoneMark-0\.1\.1-x64\.dmg/u);
  assert.match(md, /StoneMark-0\.1\.1-Setup-x64\.exe/u);
  assert.match(md, /https:\/\/github\.com\/zzc0101\/StoneMark\/compare\/v0\.1\.0\.\.\.v0\.1\.1/u);
});

test('generateReleaseNotesForTag 优先读取 docs/releases/<tag>.md 手工中文说明且 release.yml 已切换为自动正式发布', () => {
  const v010Notes = generateReleaseNotesForTag({ tag: 'v0.1.0' });
  assert.match(v010Notes, /## 主要功能/u);
  assert.match(v010Notes, /StoneMark-0\.1\.0-arm64\.dmg/u);

  const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
  assert.match(workflow, /fetch-depth:\s*0/u);
  assert.match(workflow, /scripts\/generate-release-notes\.mjs/u);
  assert.match(workflow, /--notes-file release-notes\.md/u);
  assert.doesNotMatch(workflow, /--draft\b\s*\\/u);
});
