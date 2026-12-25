import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildApplicationMenuTemplate, normalizeAppLocale } from '../src/desktop/app-menu.js';

type I18nModule = {
  normalizeLocale: (v: unknown) => 'zh-CN' | 'en-US';
  translateText: (raw: string, locale?: 'zh-CN' | 'en-US') => string;
  setLocale: (v: unknown, opts?: Record<string, unknown>) => 'zh-CN' | 'en-US';
  getLocale: () => 'zh-CN' | 'en-US';
};

async function importI18n(): Promise<I18nModule> {
  return import('../src/desktop/ui/i18n.js' as string) as Promise<I18nModule>;
}

test('Electron 顶部菜单栏按中英文切换同步生成对应选项卡与语言切换项', () => {
  assert.equal(normalizeAppLocale(undefined), 'zh-CN');
  assert.equal(normalizeAppLocale('zh-CN'), 'zh-CN');
  assert.equal(normalizeAppLocale('en'), 'en-US');
  assert.equal(normalizeAppLocale('en-US'), 'en-US');

  let toggledTo: string | null = null;
  const zhMenu = buildApplicationMenuTemplate('zh-CN', {
    isMac: false,
    onToggleLanguage: (next) => { toggledTo = next; },
  });
  assert.deepEqual(zhMenu.map((item) => item.label), ['文件', '编辑', '视图', '窗口']);
  const zhFileSub = Array.isArray(zhMenu[0]?.submenu) ? zhMenu[0].submenu : [];
  const zhSwitch = zhFileSub.find((item) => typeof item.label === 'string' && item.label.includes('English'));
  assert.ok(zhSwitch?.click, '中文文件菜单应包含切换为英文的入口');
  zhSwitch.click!(undefined as never, undefined as never, undefined as never);
  assert.equal(toggledTo, 'en-US');

  const enMenu = buildApplicationMenuTemplate('en-US', {
    isMac: false,
    onToggleLanguage: (next) => { toggledTo = next; },
  });
  assert.deepEqual(enMenu.map((item) => item.label), ['File', 'Edit', 'View', 'Window']);
  const enFileSub = Array.isArray(enMenu[0]?.submenu) ? enMenu[0].submenu : [];
  const enSwitch = enFileSub.find((item) => typeof item.label === 'string' && item.label.includes('简体中文'));
  assert.ok(enSwitch?.click, '英文 File 菜单应包含切换为简体中文的入口');
  enSwitch.click!(undefined as never, undefined as never, undefined as never);
  assert.equal(toggledTo, 'zh-CN');
});

test('i18n.js 支持核心 UI 词条与动态模板中英翻译，并保持中文原样', async () => {
  const { translateText } = await importI18n();
  assert.equal(translateText('工作台', 'zh-CN'), '工作台');
  assert.equal(translateText('工作台', 'en-US'), 'Workbench');
  assert.equal(translateText('问题看板', 'en-US'), 'Issues');
  assert.equal(translateText('界面语言', 'en-US'), 'Language');
  assert.equal(translateText('桌面 1440 × 900 · 72% · 适应窗口', 'en-US'), 'Desktop 1440 × 900 · 72% · Fit');
  assert.equal(translateText('已选择 2 条问题', 'en-US'), '2 issues selected');
  assert.equal(translateText('交给 Antigravity (3)', 'en-US'), 'Send to Antigravity (3)');
  assert.equal(translateText('19 个可预览页面', 'en-US'), '19 previewable pages');
  assert.equal(translateText('首页', 'en-US'), 'Home');
  assert.equal(translateText('总览', 'en-US'), 'Overview');
  assert.equal(translateText('洞察', 'en-US'), 'Insights');
  assert.equal(translateText('近 7 天', 'en-US'), 'Last 7d');
  assert.equal(translateText('近 14 天', 'en-US'), 'Last 14d');
  assert.equal(translateText('近 28 天评审活跃热力', 'en-US'), '28-Day Review Activity Heatmap');
  assert.equal(translateText('连续活跃 11 天', 'en-US'), '11d streak');
});

test('主进程、preload、侧栏、设置页与打包脚本均已完整接入中英文切换同步', () => {
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  const preloadSource = readFileSync('src/desktop/preload.cjs', 'utf8');
  const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
  const sidebarSource = readFileSync('src/desktop/ui/sidebar.js', 'utf8');
  const settingsSource = readFileSync('src/desktop/views/settings.js', 'utf8');
  const prepareSource = readFileSync('scripts/prepare-app-directory.mjs', 'utf8');

  assert.match(mainSource, /d15:locale-get/u);
  assert.match(mainSource, /d15:locale-set/u);
  assert.match(mainSource, /Menu\.setApplicationMenu/u);
  assert.match(mainSource, /d15:locale-changed/u);
  assert.match(preloadSource, /getLocalePreference/u);
  assert.match(preloadSource, /setLocalePreference/u);
  assert.match(preloadSource, /onLocaleChanged/u);
  assert.match(appSource, /data-locale-toggle[\s\S]*?stonemarkLocale/u);
  assert.match(sidebarSource, /getLocaleToggleMeta/u);
  assert.match(settingsSource, /data-settings-language/u);
  assert.match(prepareSource, /'locales'/u);
});

test('桌面端应用菜单与按键拦截禁用 Cmd+R / Ctrl+R / F5 整窗刷新', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const menu = buildApplicationMenuTemplate(locale, { isMac: true });
    const viewMenu = menu.find((item) => item.label === (locale === 'en-US' ? 'View' : '视图'));
    assert.ok(viewMenu && Array.isArray(viewMenu.submenu));
    const roles = viewMenu.submenu.map((item) => item.role);
    assert.ok(!roles.includes('reload'), `${locale} 视图菜单不应包含 reload`);
    assert.ok(!roles.includes('forceReload'), `${locale} 视图菜单不应包含 forceReload`);
  }
  const mainSource = readFileSync('src/desktop/main.ts', 'utf8');
  assert.match(mainSource, /function isAppReloadKeyInput\(/u);
  assert.match(mainSource, /if\s*\(isAppReloadKeyInput\(input\)\)\s*\{\s*event\.preventDefault\(\);\s*return;\s*\}/u);
});
