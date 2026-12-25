import type { MenuItemConstructorOptions } from 'electron';

export type AppLocale = 'zh-CN' | 'en-US';

export function normalizeAppLocale(value: unknown): AppLocale {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'en' || normalized === 'en-us' || normalized.startsWith('en-')) {
      return 'en-US';
    }
  }
  return 'zh-CN';
}

export interface ApplicationMenuActions {
  onOpenProject?: () => void;
  onToggleLanguage?: (nextLocale: AppLocale) => void;
  onCheckForUpdates?: () => void;
  onZoomStep?: (action: 'in' | 'out' | 'reset') => void;
  isMac?: boolean;
}

export function buildApplicationMenuTemplate(
  locale: AppLocale,
  actions: ApplicationMenuActions = {},
): MenuItemConstructorOptions[] {
  const isEn = normalizeAppLocale(locale) === 'en-US';
  const isMac = actions.isMac ?? process.platform === 'darwin';

  const fileSubmenu: MenuItemConstructorOptions[] = [
    {
      label: isEn ? 'Open Project…' : '打开项目…',
      accelerator: 'CmdOrCtrl+O',
      click: () => actions.onOpenProject?.(),
    },
    { type: 'separator' },
    {
      label: isEn ? 'Switch Language: 简体中文' : '切换语言：English',
      click: () => actions.onToggleLanguage?.(isEn ? 'zh-CN' : 'en-US'),
    },
    ...(!isMac
      ? [
          {
            label: isEn ? 'Check for Updates…' : '检查更新…',
            click: () => actions.onCheckForUpdates?.(),
          },
        ]
      : []),
    { type: 'separator' },
    isMac
      ? { label: isEn ? 'Close Window' : '关闭窗口', role: 'close' }
      : { label: isEn ? 'Exit' : '退出', role: 'quit' },
  ];

  const editSubmenu: MenuItemConstructorOptions[] = [
    { label: isEn ? 'Undo' : '撤销', role: 'undo' },
    { label: isEn ? 'Redo' : '重做', role: 'redo' },
    { type: 'separator' },
    { label: isEn ? 'Cut' : '剪切', role: 'cut' },
    { label: isEn ? 'Copy' : '复制', role: 'copy' },
    { label: isEn ? 'Paste' : '粘贴', role: 'paste' },
    ...(isMac
      ? [
          { label: isEn ? 'Paste and Match Style' : '粘贴并匹配样式', role: 'pasteAndMatchStyle' as const },
          { label: isEn ? 'Delete' : '删除', role: 'delete' as const },
        ]
      : []),
    { label: isEn ? 'Select All' : '全选', role: 'selectAll' },
  ];

  const viewSubmenu: MenuItemConstructorOptions[] = [
    { label: isEn ? 'Toggle Developer Tools' : '切换开发者工具', role: 'toggleDevTools' },
    { type: 'separator' },
    {
      label: isEn ? 'Reset Canvas Zoom' : '重置画布缩放',
      click: () => actions.onZoomStep?.('reset'),
    },
    {
      label: isEn ? 'Zoom In Canvas' : '放大画布',
      click: () => actions.onZoomStep?.('in'),
    },
    {
      label: isEn ? 'Zoom Out Canvas' : '缩小画布',
      click: () => actions.onZoomStep?.('out'),
    },
    { type: 'separator' },
    { label: isEn ? 'Toggle Full Screen' : '切换全屏', role: 'togglefullscreen' },
  ];

  const windowSubmenu: MenuItemConstructorOptions[] = isMac
    ? [
        { label: isEn ? 'Minimize' : '最小化', role: 'minimize' },
        { label: isEn ? 'Zoom' : '缩放', role: 'zoom' },
        { type: 'separator' },
        { label: isEn ? 'Bring All to Front' : '前置全部窗口', role: 'front' },
        { type: 'separator' },
        { label: isEn ? 'Close' : '关闭', role: 'close' },
      ]
    : [
        { label: isEn ? 'Minimize' : '最小化', role: 'minimize' },
        { label: isEn ? 'Close' : '关闭', role: 'close' },
      ];

  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      label: 'StoneMark',
      role: 'appMenu',
      submenu: [
        { label: isEn ? 'About StoneMark' : '关于 StoneMark', role: 'about' },
        {
          label: isEn ? 'Check for Updates…' : '检查更新…',
          click: () => actions.onCheckForUpdates?.(),
        },
        { type: 'separator' },
        { label: isEn ? 'Services' : '服务', role: 'services' },
        { type: 'separator' },
        { label: isEn ? 'Hide StoneMark' : '隐藏 StoneMark', role: 'hide' },
        { label: isEn ? 'Hide Others' : '隐藏其他', role: 'hideOthers' },
        { label: isEn ? 'Show All' : '全部显示', role: 'unhide' },
        { type: 'separator' },
        { label: isEn ? 'Quit StoneMark' : '退出 StoneMark', role: 'quit' },
      ],
    });
  }

  template.push(
    { label: isEn ? 'File' : '文件', submenu: fileSubmenu },
    { label: isEn ? 'Edit' : '编辑', submenu: editSubmenu },
    { label: isEn ? 'View' : '视图', submenu: viewSubmenu },
    isMac
      ? { label: isEn ? 'Window' : '窗口', role: 'windowMenu', submenu: windowSubmenu }
      : { label: isEn ? 'Window' : '窗口', submenu: windowSubmenu },
  );

  return template;
}
