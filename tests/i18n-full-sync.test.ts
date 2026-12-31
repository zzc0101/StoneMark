import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

type I18nModule = {
  normalizeLocale: (v: unknown) => 'zh-CN' | 'en-US';
  translateText: (raw: string, locale?: 'zh-CN' | 'en-US') => string;
  translateKbdText: (raw: string, locale?: 'zh-CN' | 'en-US') => string;
  setLocale: (v: unknown, opts?: Record<string, unknown>) => 'zh-CN' | 'en-US';
  getLocale: () => 'zh-CN' | 'en-US';
  installDomAutoTranslator: (root: any, opts?: Record<string, unknown>) => { refresh: () => void; destroy: () => void };
};

const CJK_RE = /[\u4e00-\u9fff]/u;

class MiniNode {
  nodeType: number;
  tagName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Array<(ev: any) => void>>();
  _value = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  readOnly = false;
  open = false;
  dataset: Record<string, string>;

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = nodeType;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, prop: string) => this.attrs.get(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
      set: (_t, prop: string, val: string) => {
        this.attrs.set(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(val));
        return true;
      },
      deleteProperty: (_t, prop: string) => {
        this.attrs.delete(`data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });
  }

  get parentElement(): MiniNode | null { return this.parentNode; }
  get children(): MiniNode[] { return this.childNodes.filter((c) => c.nodeType === 1); }
  get options(): MiniNode[] { return this.querySelectorAll('option'); }
  get isConnected(): boolean { return true; }
  get nodeValue(): string { return this._value; }
  set nodeValue(val: string) { this._value = String(val ?? ''); }
  get value(): string { return this._value; }
  set value(val: string) { this._value = String(val ?? ''); }
  get className(): string { return this.attrs.get('class') || ''; }
  set className(val: string) { this.attrs.set('class', String(val || '')); }

  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      add: (...names: string[]) => {
        const s = getSet();
        for (const n of names) if (n) s.add(n);
        this.className = [...s].join(' ');
      },
      remove: (...names: string[]) => {
        const s = getSet();
        for (const n of names) s.delete(n);
        this.className = [...s].join(' ');
      },
      contains: (name: string) => getSet().has(name),
      toggle: (name: string, force?: boolean) => {
        const s = getSet();
        const next = force === undefined ? !s.has(name) : Boolean(force);
        if (next) s.add(name);
        else s.delete(name);
        this.className = [...s].join(' ');
        return next;
      },
    };
  }

  get textContent(): string {
    if (this.nodeType === 3) return this._value;
    if (!this.childNodes.length) return this._value;
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    const str = String(val ?? '');
    if (this.nodeType === 3) {
      this._value = str;
      return;
    }
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this._value = '';
    if (str) {
      const txt = new MiniNode('#text', 3);
      txt._value = str;
      txt.parentNode = this;
      this.childNodes.push(txt);
    }
  }

  setAttribute(name: string, val: string) { this.attrs.set(name, String(val)); }
  getAttribute(name: string): string | null { return this.attrs.has(name) ? this.attrs.get(name)! : null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }

  append(...items: Array<MiniNode | string | null | undefined>) {
    for (const item of items) {
      if (item == null) continue;
      if (typeof item === 'string') {
        const txt = new MiniNode('#text', 3);
        txt._value = item;
        txt.parentNode = this;
        this.childNodes.push(txt);
      } else if (item.nodeType === 11) {
        const kids = [...item.childNodes];
        item.childNodes = [];
        for (const k of kids) {
          k.parentNode = this;
          this.childNodes.push(k);
        }
      } else {
        if (item.parentNode) item.remove();
        item.parentNode = this;
        this.childNodes.push(item);
      }
    }
  }

  replaceChildren(...items: Array<MiniNode | string | null | undefined>) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this._value = '';
    this.append(...items);
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.childNodes.some((c) => c.contains(target));
  }

  addEventListener(type: string, fn: (ev: any) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), fn]);
  }

  removeEventListener(type: string, fn: (ev: any) => void) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((f) => f !== fn));
  }

  dispatchEvent(ev: Record<string, any>) {
    const event: Record<string, any> = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  focus() {}
  select() {}
  scrollIntoView() {}
  showModal() { this.open = true; }
  close() { this.open = false; }

  matches(selector: string): boolean {
    if (this.nodeType !== 1) return false;
    return selector.split(',').some((part) => {
      let rest = part.trim();
      if (!rest) return false;
      while (rest.length) {
        const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
        if (tag) {
          if (this.tagName !== tag[0].toUpperCase()) return false;
          rest = rest.slice(tag[0].length);
          continue;
        }
        const id = /^#([a-z0-9_-]+)/i.exec(rest);
        if (id) {
          if (this.getAttribute('id') !== id[1]) return false;
          rest = rest.slice(id[0].length);
          continue;
        }
        const cls = /^\.([a-z0-9_-]+)/i.exec(rest);
        if (cls) {
          if (!this.classList.contains(cls[1])) return false;
          rest = rest.slice(cls[0].length);
          continue;
        }
        const attr = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rest);
        if (attr) {
          const [, k, v] = attr;
          const actual = this.getAttribute(k);
          if (v === undefined ? actual === null : actual !== v) return false;
          rest = rest.slice(attr[0].length);
          continue;
        }
        return false;
      }
      return true;
    });
  }

  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function collectResidualChinese(root: MiniNode, allowed = new Set<string>(['简体中文'])): string[] {
  const hits: string[] = [];
  const walk = (node: MiniNode) => {
    if (node.hidden) return;
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      if (parent && ['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'INPUT'].includes(parent.tagName)) return;
      const text = node.nodeValue.trim();
      if (text && CJK_RE.test(text) && !allowed.has(text)) {
        hits.push(`TEXT<${parent?.tagName || '?'}>: ${text}`);
      }
      return;
    }
    if (node.nodeType === 1) {
      for (const attr of ['placeholder', 'title', 'aria-label', 'data-tooltip']) {
        const val = node.getAttribute(attr)?.trim();
        if (val && CJK_RE.test(val) && !allowed.has(val)) {
          hits.push(`ATTR[${attr}]<${node.tagName}>: ${val}`);
        }
      }
      for (const child of node.childNodes) walk(child);
    }
  };
  walk(root);
  return hits;
}

class StubMutationObserver {
  observe() {}
  disconnect() {}
}

function installMiniDom(overrides: Record<string, any> = {}) {
  const saved = new Map<string, unknown>();
  const keys = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'localStorage',
    'location', 'history', 'CustomEvent', 'Event', 'MutationObserver', 'requestAnimationFrame',
  ];
  for (const k of keys) saved.set(k, (globalThis as any)[k]);

  const docEl = new MiniNode('html');
  const body = new MiniNode('body');
  const uiRoot = new MiniNode('div');
  uiRoot.className = 'c-ui';
  body.append(uiRoot);
  const store = new Map<string, string>();
  const winListeners = new Map<string, Array<(ev: any) => void>>();

  const locationObj = { pathname: '/', search: '', hash: '#/settings' };
  const documentObj: any = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => new MiniNode(tag, 1),
    createElementNS: (_ns: string, tag: string) => new MiniNode(tag, 1),
    createTextNode: (txt: string) => { const n = new MiniNode('#text', 3); n._value = String(txt ?? ''); return n; },
    createDocumentFragment: () => new MiniNode('#fragment', 11),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const windowObj: any = {
    location: locationObj,
    history: {
      state: null,
      replaceState: (_s: any, _t: string, url: string) => {
        const hashIdx = url.indexOf('#');
        if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
      },
      pushState: (_s: any, _t: string, url: string) => {
        const hashIdx = url.indexOf('#');
        if (hashIdx >= 0) locationObj.hash = url.slice(hashIdx);
      },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (ev: any) => void) => {
      winListeners.set(type, [...(winListeners.get(type) || []), fn]);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      winListeners.set(type, (winListeners.get(type) || []).filter((f) => f !== fn));
    },
    dispatchEvent: (ev: any) => {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
      return true;
    },
    stonemarkDesktop: {
      platform: 'darwin',
      getThemePreference: async () => 'light',
      setThemePreference: async () => {},
      setLocalePreference: async () => {},
      getAppPreferences: async () => ({
        defaultViewport: { mode: 'responsive', zoom: 'fit' },
        defaultAIHost: 'codex',
        startupPage: 'home',
        defaultExportDir: null,
      }),
      getServiceStatus: async () => ({ ready: true, version: '0.1.0', latencyMs: 12, platform: 'darwin' }),
      listShareSessions: async () => [],
      ...overrides.desktop,
    },
    stonemarkViewBridge: {
      snapshot: () => ({ context: { kind: 'home' }, workspaceId: null }),
      subscribe: () => () => {},
      bindCanvas: async () => {},
      ...overrides.bridge,
    },
  };

  Object.assign(globalThis, {
    window: windowObj,
    document: documentObj,
    Node: MiniNode,
    Element: MiniNode,
    HTMLElement: MiniNode,
    MutationObserver: StubMutationObserver,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
    },
    location: locationObj,
    history: windowObj.history,
    Event: class SimpleEvent { type: string; constructor(t: string) { this.type = t; } },
    CustomEvent: class SimpleCustomEvent { type: string; detail: any; constructor(t: string, o?: any) { this.type = t; this.detail = o?.detail; } },
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
  });

  return {
    uiRoot,
    windowObj,
    documentObj,
    cleanup() {
      for (const [k, v] of saved.entries()) {
        if (v === undefined) delete (globalThis as any)[k];
        else (globalThis as any)[k] = v;
      }
    },
  };
}

async function importI18n(): Promise<I18nModule> {
  return import('../src/desktop/ui/i18n.js' as string) as Promise<I18nModule>;
}

function collectJsonKeys(obj: Record<string, any>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectJsonKeys(v, path));
    } else {
      keys.push(path);
    }
  }
  return keys.sort();
}

test('zh-CN.json 与 en-US.json 键结构完全一致，且 en-US.json 不残留非预期中文', () => {
  const zh = JSON.parse(readFileSync('src/desktop/locales/zh-CN.json', 'utf8'));
  const en = JSON.parse(readFileSync('src/desktop/locales/en-US.json', 'utf8'));
  assert.deepEqual(collectJsonKeys(en), collectJsonKeys(zh));

  const badEntries: string[] = [];
  const check = (obj: Record<string, any>, prefix = '') => {
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) check(v, path);
      else if (typeof v === 'string' && !['settings.languageZh', 'shell.switchLanguageTip'].includes(path) && CJK_RE.test(v)) {
        badEntries.push(`${path}=${v}`);
      }
    }
  };
  check(en);
  assert.deepEqual(badEntries, [], `en-US.json 存在未翻译中文：${badEntries.join(', ')}`);
});

test('核心新增文案（设置4Tab、侧栏、全局搜索、空态、工作台面包屑、白名单、流程、交付）在 en-US 下无中文残留', async () => {
  const { translateText } = await importI18n();
  const samples = [
    // 设置 4 Tab
    '外观与语言', '跟随系统', '浅色模式', '深色模式', '启动与默认偏好', '启动默认页面',
    '首页（数据看板）', '项目列表', '默认导出目录', '选择目录…', '改为每次询问', '每次导出时询问',
    'MCP 接入与连接诊断', 'Agent 启动参数', '运行连接诊断', '复制配置',
    '全局导航与命令', '工作台画布与评审', '打开命令面板', '快速切换主导航视图',
    '诊断与数据', '运行状态与本机存储', '打开数据目录', '查看服务日志',
    '活跃只读分享链接', '当前没有有效的只读分享链接', '重启本地后台服务', '预览与服务恢复',
    '外观：跟随系统（点击切换浅色）', '外观：浅色模式（点击切换深色）', '外观：深色模式（点击跟随系统）',
    // 侧栏与全局搜索弹窗（含 #81 同步清单）
    '快速搜索…', '快速搜索', '快速搜索（快捷键 ⌘K）', '快速搜索（快捷键 Ctrl+K）',
    '搜索…', '清空搜索', '搜索项目名称…', '搜索问题、项目或页面…',
    '搜索项目、评审问题或输入快捷操作…', '搜索分类筛选', '当前项目页面', '评审问题',
    '没有匹配的项目', '没有匹配的评审问题', '没有匹配的快捷操作', '没有找到匹配的结果',
    '打开本地原型目录', '切换浅色 / 深色外观', '前往系统设置', '导出原型与评审包',
    '延迟捕获（3 秒）', '切分类', '本地原型工作区', '评审问题记录',
    // 全局 5 大导航与空态、工作台、白名单
    '返回项目', '尚未选择要打开的原型项目', '返回项目列表',
    '暂无已关联的项目', '暂无录制流程', '暂无可交付的项目', '前往项目列表 →',
    '点击右上角「打开本地目录」关联第一个 HTML 原型。',
    '当前尚未关联项目，请先在「项目」页打开本地目录。',
    '选择本地 HTML 原型目录即可浏览、标注问题并交接 AI。',
    '选择本地 HTML 原型目录即可开始录制与回放关键路径。',
    '外部访问域名白名单', '保存白名单', '外部访问域名白名单已保存。',
    '可交付项目', '待验收问题', '近期导出记录', '全部项目交付总览',
    // 动态拼接规则
    '交给 Codex（3）', '第 2 版（基线） · 最新', '3 条有效', '5 步 · 已保存',
    '正在执行第 2 / 4 步 · 回放中', '已完成 4 / 4 步 · 通过',
    '问题闭环 3/5（60%）', '活跃项目 (4)', '全部项目（2）', '全部项目总览（2）',
    '有未保存更改（2 项）', '创建于 12/23 10:00 · 有效期至 12/30 10:00',
    '当前已自动识别为 macOS 键位，输入框聚焦时自动避让不冲突。',
    '「ftp://bad」不是有效的 http:// 或 https:// 域名。',
    // 工作台漏翻修复 & data-tooltip & annotate.js 新版词条 & 首页 30 天/自定义日期
    'V 浏览 · H 抓手拖曳 · C 标注 · R 录制 · P 演示模式',
    '刷新服务与存储状态', '在新窗口打开只读分享',
    '动态', '展开最近动态与评审指南', '收起最近动态与评审指南',
    '自适应 · 随画布', '自适应 · 随画布 · 100% · 适应窗口', '正在预览：订单列表', '待处理 · 订单列表', '已退回 · 审核记录',
    '桌面 1440 (1440×900)', '笔记本 1280 (1280×800)', '平板 768 (768×1024)', '手机 390 (390×844)',
    '订单列表 (orders.html)', '第 2 版·基线·最新',
    '拾取', '脱敏', '期望结果', '实际情况', '更多操作', '全选当前页问题', '延迟 3s 捕获',
    '近 30 天', '自定义', '自定义日期范围', '开始日期', '结束日期', '应用', '开始日期不能晚于结束日期',
    '请选择有效的开始日期和结束日期', '自定义日期跨度不能超过 365 天',
    '近 30 天吞吐趋势', '全项目评审吞吐趋势（近 30 天）', '12/01 – 12/23 吞吐趋势',
    // #95 全站纯图标按钮 data-tooltip 清单
    '浏览模式', '抓手模式', '标注模式', '录制流程', '演示模式',
    '缩小画布', '放大画布', '缩放比例预设', '重置视图（适应窗口）', '定位到画布元素', '删除草稿', '交换宽高', '关闭首次引导',
    '预览视口 · 自适应 · 随画布', '预览视口 · 自适应 1280 × 800', '预览视口 · 桌面 1440 × 900',
    '管理项目', '打开源目录', '看板视图', '列表视图', '退出批量选择', '清空选择',
    '全选「待提交」列问题', '全选「AI 处理中」列问题', '全选「待验收」列问题', '全选「已通过」列问题',
    '批量通过选中的待验收问题', '打包选中问题交给 AI 处理', '删除选中的 3 条草稿',
    '删除步骤', '每步间隔 600ms，便于观察页面交互变化', '逐步执行并逐帧检查该流程', '在独立会话中重新回放该流程',
    '刷新交付状态', '展开侧边栏', '收起侧边栏', '快速搜索', '更多操作',
    // #115 标注页翻译修复 + #118 历史版本弹层词条 + #119 annotate 图标工具栏 & /import 上级项目防呆词条
    '标注目标', '拾取元素', '拾取文字', '整页标注',
    '拾取元素或矢量', '矩形框选', '椭圆圈注', '指向箭头', '荧光高亮', '文字批注', '脱敏遮盖', '自由画笔',
    '撤销上一步', '重做上一步', '清除标注', '框选区域',
    '返回浏览模式', '返回浏览模式 (V)', '当前处于标注取证模式', '页面标签', '当前取证上下文', '取证画面',
    '延迟 2s 捕获', '延迟 5s 捕获',
    '检测到上级目录已有完整项目「AgentStudio」',
    '导入子目录可能导致共享样式与脚本加载失败，建议改导入上级完整项目目录。',
    '改导入上级完整项目',
    '已切换至上级完整项目「AgentStudio」',
    '已切换至上级完整项目目录，请确认设置后点击「打开项目」。',
    '切换打开上级项目失败，请重新选择目录。',
    '上级项目',
    '查看与切换原型历史版本', '历史版本', '搜索版本号、时间或摘要…', '基线与最新',
    '设为验收基线', '当前验收基线', '与最新对比', '加载更多历史版本', '正在加载更多版本…',
    '修改本地原型文件后会自动留存新版本，方便随时回看或对比验收', '切到最新版',
    '没有匹配的历史版本', '清空筛选', '共 45 个版本', '共 45+ 个版本', '第 17 版 · 基线',
    '已将 第 17 版 设为验收基线。', '5 分钟前', '2 小时前', '昨天 14:30', '8 个文件',
  ];

  // 验证优先级「高」不被覆盖为 Height，且分享「撤销」仍为 Revoke 而标注「撤销上一步」为 Undo
  assert.equal(translateText('高', 'en-US'), 'High');
  assert.equal(translateText('撤销', 'en-US'), 'Revoke');
  assert.equal(translateText('撤销上一步', 'en-US'), 'Undo');
  assert.equal(translateText('重做上一步', 'en-US'), 'Redo');
  assert.equal(translateText('清除标注', 'en-US'), 'Clear annotations');
  assert.equal(translateText('矩形框选', 'en-US'), 'Rectangle');
  assert.equal(translateText('框选区域', 'en-US'), 'Select area');
  assert.equal(translateText('返回浏览模式 (V)', 'en-US'), 'Back to Browse (V)');
  assert.equal(translateText('当前处于标注取证模式', 'en-US'), 'In annotation capture mode');
  // 验证自定义日期区间中文「至」格式吞吐趋势
  assert.equal(translateText('2026-12-01 至 2026-12-23 吞吐趋势', 'en-US'), '2026-12-01 – 2026-12-23 Throughput Trend');

  for (const zh of samples) {
    const en = translateText(zh, 'en-US');
    assert.equal(CJK_RE.test(en), false, `译文仍残留中文：${zh} -> ${en}`);
    assert.equal(translateText(zh, 'zh-CN'), zh, `zh-CN 模式应保持原样：${zh}`);
  }
});

test('installDomAutoTranslator 保护 <kbd> 不被误翻，并正确处理中文键帽与中英来回切换', async () => {
  const env = installMiniDom();
  try {
    const { installDomAutoTranslator, setLocale } = await importI18n();
    const container = env.documentObj.createElement('div');
    const kbdAscii = env.documentObj.createElement('kbd');
    kbdAscii.textContent = '⌘K';
    const kbdProtected = env.documentObj.createElement('kbd');
    kbdProtected.textContent = '搜索';
    const kbdWheel = env.documentObj.createElement('kbd');
    kbdWheel.textContent = '滚轮';
    const kbdArrows = env.documentObj.createElement('kbd');
    kbdArrows.textContent = '← / → / 空格';
    const spanText = env.documentObj.createElement('span');
    spanText.textContent = '搜索';
    container.append(kbdAscii, kbdProtected, kbdWheel, kbdArrows, spanText);
    env.uiRoot.append(container);

    setLocale('zh-CN', { persist: false, syncIpc: false });
    const translator = installDomAutoTranslator(container);

    setLocale('en-US', { persist: false, syncIpc: false });
    assert.equal(kbdAscii.textContent, '⌘K', 'ASCII 键帽应原样保留');
    assert.equal(kbdProtected.textContent, '搜索', '普通业务词在 <kbd> 中不应被误翻');
    assert.equal(kbdWheel.textContent, 'Wheel', '中文键帽「滚轮」应译为 Wheel');
    assert.equal(kbdArrows.textContent, '← / → / Space', '中文键帽「← / → / 空格」应译为 ← / → / Space');
    assert.equal(spanText.textContent, 'Search', '普通文本节点应正常翻译');

    setLocale('zh-CN', { persist: false, syncIpc: false });
    assert.equal(kbdWheel.textContent, '滚轮', '切回中文应恢复「滚轮」');
    assert.equal(kbdArrows.textContent, '← / → / 空格', '切回中文应恢复「← / → / 空格」');
    assert.equal(spanText.textContent, '搜索', '切回中文应恢复「搜索」');

    // 验证 data-tooltip 属性同样跟随中英文自动翻译与恢复
    const iconBtn = env.documentObj.createElement('button');
    iconBtn.setAttribute('data-tooltip', '刷新服务与存储状态');
    iconBtn.setAttribute('aria-label', '刷新状态');
    container.append(iconBtn);
    setLocale('en-US', { persist: false, syncIpc: false });
    assert.equal(iconBtn.getAttribute('data-tooltip'), 'Refresh service & storage status');
    assert.equal(iconBtn.getAttribute('aria-label'), 'Refresh');
    setLocale('zh-CN', { persist: false, syncIpc: false });
    assert.equal(iconBtn.getAttribute('data-tooltip'), '刷新服务与存储状态');
    assert.equal(iconBtn.getAttribute('aria-label'), '刷新状态');

    translator.destroy();
  } finally {
    env.cleanup();
  }
});

test('设置页 4 个 Tab 在 en-US 模式下渲染后无残留中文，切回 zh-CN 完整恢复且保留当前 Tab', async () => {
  const env = installMiniDom();
  try {
    const { installDomAutoTranslator, setLocale } = await importI18n();
    const { mountSettings } = await import('../src/desktop/views/settings.js' as string);
    const section = env.documentObj.createElement('section');
    env.uiRoot.append(section);

    setLocale('zh-CN', { persist: false, syncIpc: false });
    const translator = installDomAutoTranslator(env.uiRoot);
    const cleanups: Array<() => void> = [];
    await mountSettings(section, {}, {
      search: new URLSearchParams('tab=general'),
      cleanup: (fn: () => void) => cleanups.push(fn),
    });

    for (const tabKey of ['general', 'ai', 'shortcuts', 'diagnostics'] as const) {
      const tabBtn = section.querySelector(`button[data-tab="${tabKey}"]`);
      assert.ok(tabBtn, `应存在 ${tabKey} Tab 按钮`);
      tabBtn!.click();
      await new Promise((r) => setTimeout(r, 15));

      setLocale('en-US', { persist: false, syncIpc: false });
      await new Promise((r) => setTimeout(r, 15));
      translator.refresh();

      assert.equal(
        section.querySelector(`button[data-tab="${tabKey}"]`)?.getAttribute('aria-selected'),
        'true',
        `切到英文时应保留当前 ${tabKey} Tab`,
      );
      const residual = collectResidualChinese(section);
      assert.deepEqual(residual, [], `设置页 ${tabKey} Tab 在 en-US 下存在残留中文：\n${residual.join('\n')}`);

      setLocale('zh-CN', { persist: false, syncIpc: false });
      await new Promise((r) => setTimeout(r, 15));
      translator.refresh();
      assert.equal(
        section.querySelector(`button[data-tab="${tabKey}"]`)?.getAttribute('aria-selected'),
        'true',
        `切回中文时应保留当前 ${tabKey} Tab`,
      );
    }

    assert.match(section.textContent, /诊断与数据/u);
    cleanups.forEach((fn) => fn());
    translator.destroy();
  } finally {
    env.cleanup();
  }
});

test('工作台、项目管理白名单、流程空态与交付 0 基线页在 en-US 下无残留中文并可完整切回中文', async () => {
  const env = installMiniDom({
    desktop: {
      listGlobalFlows: async () => ({ projects: [], flows: [], runs: [] }),
      listGlobalDeliveries: async () => ({ projects: [], items: [] }),
      listProjects: async () => [{ workspaceId: 'ws-1', name: '订单管理示例', directory: '/tmp/demo', state: 'available' }],
      projectIndex: async () => ({
        project: { name: '订单管理示例', modules: [{ id: 'm1', name: 'Orders' }], entryPageId: 'p1', scenarios: [] },
        pages: [{ pageId: 'p1', moduleId: 'm1', name: 'Order List', path: 'orders.html', status: 'present' }],
        candidates: [],
        scenarios: [],
      }),
      getWorkspaceSettings: async () => ({ workspaceId: 'ws-1', version: 1, settings: { network: { allowedOrigins: ['https://cdn.example.com'] }, viewport: { mode: 'responsive', zoom: 'fit' } } }),
      listFeedbackIssues: async () => ({ items: [], nextOffset: null }),
    },
  });
  try {
    const { installDomAutoTranslator, setLocale } = await importI18n();
    const { mountWorkbench } = await import('../src/desktop/views/workbench.js' as string);
    const { mountProjectsManage } = await import('../src/desktop/views/projects-manage.js' as string);
    const { mountFlows } = await import('../src/desktop/views/flows.js' as string);
    const { mountExport } = await import('../src/desktop/views/export.js' as string);

    const translator = installDomAutoTranslator(env.uiRoot);
    setLocale('en-US', { persist: false, syncIpc: false });

    const checkView = async (name: string, mountFn: (el: any, p: any, ctx: any) => Promise<void> | void) => {
      const host = env.documentObj.createElement('section');
      env.uiRoot.replaceChildren(host);
      const cleanups: Array<() => void> = [];
      await mountFn(host, {}, {
        search: new URLSearchParams(),
        isCurrent: () => true,
        cleanup: (fn: () => void) => cleanups.push(fn),
      });
      await new Promise((r) => setTimeout(r, 15));
      translator.refresh();
      const residual = collectResidualChinese(host);
      assert.deepEqual(residual, [], `${name} 在 en-US 下存在残留中文：\n${residual.join('\n')}`);
      setLocale('zh-CN', { persist: false, syncIpc: false });
      translator.refresh();
      assert.equal(CJK_RE.test(host.textContent), true, `${name} 切回 zh-CN 应恢复中文内容`);
      setLocale('en-US', { persist: false, syncIpc: false });
      cleanups.forEach((fn) => fn());
    };

    await checkView('工作台空态', mountWorkbench);
    await checkView('项目管理与白名单', mountProjectsManage);
    await checkView('流程页空态', mountFlows);
    await checkView('交付页0基线', mountExport);

    // 同步校验问题看板与项目列表在 en-US 下无残留中文
    const { mountBoard } = await import('../src/desktop/views/board.js' as string);
    const { mountProjectsList } = await import('../src/desktop/views/projects-list.js' as string);
    env.windowObj.stonemarkDesktop.listGlobalIssues = async () => ({ projects: [], items: [] });
    env.windowObj.stonemarkDesktop.listArchivedProjects = async () => [];
    env.windowObj.stonemarkDesktop.getGlobalOverview = async () => ({ projects: [] });
    await checkView('问题看板四列骨架', mountBoard);
    await checkView('项目列表页', mountProjectsList);

    // 同步校验全局搜索弹窗（⌘K）及其右上角关闭按钮在 en-US 下无残留中文
    const { openPalette, closePalette } = await import('../src/desktop/ui/palette.js' as string);
    const appWrap = env.documentObj.createElement('div');
    appWrap.className = 'c-app';
    env.uiRoot.replaceChildren(appWrap);
    setLocale('en-US', { persist: false, syncIpc: false });
    await openPalette();
    translator.refresh();
    const cmdkCloseBtn = appWrap.querySelector('button.c-cmdk-close[data-cmdk-close]');
    assert.ok(cmdkCloseBtn, '全局搜索弹窗应渲染语义化关闭按钮 button.c-cmdk-close[data-cmdk-close]');
    assert.equal(cmdkCloseBtn!.getAttribute('aria-label'), 'Close', 'en-US 下关闭按钮 aria-label 应翻译为 Close');
    assert.equal(cmdkCloseBtn!.getAttribute('data-tooltip'), 'Close', 'en-US 下关闭按钮 data-tooltip 应翻译为 Close');
    const paletteResidual = collectResidualChinese(appWrap);
    assert.deepEqual(paletteResidual, [], `全局搜索弹窗在 en-US 下存在残留中文：\n${paletteResidual.join('\n')}`);
    setLocale('zh-CN', { persist: false, syncIpc: false });
    translator.refresh();
    assert.equal(cmdkCloseBtn!.getAttribute('aria-label'), '关闭', '切回 zh-CN 后关闭按钮 aria-label 应恢复为「关闭」');
    assert.equal(cmdkCloseBtn!.getAttribute('data-tooltip'), '关闭', '切回 zh-CN 后关闭按钮 data-tooltip 应恢复为「关闭」');
    setLocale('en-US', { persist: false, syncIpc: false });
    closePalette({ restoreFocus: false });

    // 校验工作台打开项目后的面包屑「返回项目」双语切换
    env.windowObj.stonemarkViewBridge.snapshot = () => ({
      context: { kind: 'workspace' },
      workspaceId: 'ws-1',
      index: {
        project: { name: '订单管理示例', modules: [], scenarios: [] },
        pages: [{ pageId: 'p1', name: 'Order List', path: 'orders.html', status: 'present' }],
      },
      preview: { workspaceId: 'ws-1', revisionId: 'R1', pageId: 'p1', pageName: 'Order List' },
      history: { revisions: [{ revisionId: 'R1' }], latestRevisionId: 'R1', baseline: { revisionId: 'R1' } },
    });
    await checkView('工作台面包屑与画布栏', mountWorkbench);

    setLocale('zh-CN', { persist: false, syncIpc: false });
    translator.destroy();
  } finally {
    env.cleanup();
  }
});

test('labels.js 示例页与模块名支持双语，避免英文模式下中英混杂', async () => {
  const { pageLabel, moduleLabel, scenarioLabel } = await import('../src/desktop/ui/labels.js' as string);
  assert.equal(pageLabel('orders.html', null, 'zh-CN'), '订单列表');
  assert.equal(pageLabel('orders.html', null, 'en-US'), 'Order List');
  assert.equal(pageLabel('order-detail.html', null, 'en-US'), 'Order Detail');
  assert.equal(pageLabel('review.html', null, 'en-US'), 'Review History');
  assert.equal(pageLabel('archived.html', null, 'en-US'), 'Archived Orders');
  assert.equal(pageLabel('operations.html', null, 'en-US'), 'Ops Dashboard');
  assert.equal(pageLabel({ name: '订单列表', path: 'orders.html' }, null, 'en-US'), 'Order List');
  assert.equal(moduleLabel('orders', 'zh-CN'), '订单');
  assert.equal(moduleLabel('orders', 'en-US'), 'Orders');
  assert.equal(moduleLabel({ name: '运营' }, 'en-US'), 'Operations');
  assert.equal(moduleLabel('.', 'en-US'), 'Default Module');
  assert.equal(scenarioLabel(null, null, 'en-US'), 'Default Scenario');
});

test('app.js 语言切换回调具备全站实时联动与设置页 ?tab= 保留逻辑，并已挂载全局 Tooltip 与修复窄屏抽屉', () => {
  const appSource = readFileSync('src/desktop/ui/app.js', 'utf8');
  assert.match(appSource, /import \{ install(?:Tooltips|GlobalTooltip) \} from '\.\/tooltip\.js';/u);
  assert.match(appSource, /install(?:Tooltips|GlobalTooltip)\(/u);
  assert.match(appSource, /c-is-no-project/u);
  assert.match(appSource, /Activity.*动态|动态.*Activity/u);
  assert.match(appSource, /sidebarCtrl\.refreshLabels\?\.\(\)/u);
  assert.match(appSource, /syncShellDynamicLabels\(\)/u);
  assert.match(appSource, /refreshPaletteProjects\(\)/u);
  assert.match(appSource, /c-settings-tab\[aria-selected="true"\]/u);
  assert.match(appSource, /autoTranslator\.refresh\(\)/u);
});

test('已通过问题移出列表的新增文案、二次确认弹窗与全组合 toast 在 en-US 下零残留中文', async () => {
  const { translateText } = await importI18n();
  const samples = [
    '移出列表',
    '将已通过问题从列表移除（保留历史统计与留痕）',
    '确认移出列表？',
    '未找到可移出列表的已通过记录',
    '移出列表失败，请稍后重试。',
    '当前环境暂不支持移出列表操作。',
    '清空选择',
    '全选「待提交」列问题',
    '全选「已通过」列问题',
    '将从问题看板列表移除选中的 3 条已通过记录；若对应下发批次中的问题已全部移出，该下发指令也会同步从「AI 交接」默认列表隐藏；历史统计与留痕记录仍会完整保留。',
    '另有 2 条非已通过问题将保留；将从问题看板列表移除选中的 1 条已通过记录；若对应下发批次中的问题已全部移出，该下发指令也会同步从「AI 交接」默认列表隐藏；历史统计与留痕记录仍会完整保留。',
    '未移出记录，保留 2 条非已通过问题',
    '已移出 1 条已通过记录',
    '已移出 3 条已通过记录，同步隐藏 1 个已完成下发批次',
    '已移出 2 条已通过记录，保留 1 条非已通过问题',
    '已移出 4 条已通过记录，同步隐藏 2 个已完成下发批次，保留 3 条非已通过问题',
  ];
  for (const zh of samples) {
    const en = translateText(zh, 'en-US');
    assert.equal(CJK_RE.test(en), false, `en-US 翻译存在残留中文：${zh} -> ${en}`);
    assert.notEqual(en, zh, `en-US 翻译不应原样回退中文：${zh}`);
  }
});
