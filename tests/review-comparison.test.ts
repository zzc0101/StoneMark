import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import type { Project } from '../src/contracts/index.js';
import type { ReviewVerificationContext } from '../src/contracts/review-verification.js';
import { closeComparisonResources, comparisonAnchor, comparisonScroll, comparisonTarget, comparisonWindowTitle, ComparisonOperationTracker, openCurrentComparisonResource, raceComparisonOperation, restoreComparisonScrollScript } from '../src/desktop/review-comparison.js';

const project = {
  scenarios: [{ id: 'scene-a', name: 'A', entryPageId: 'entry' }],
  modules: [{ directory: 'modules', pages: [{ id: 'page-a', path: 'home.html', name: 'Home' }] }],
} as Project;

function context(overrides: Record<string, unknown> = {}): ReviewVerificationContext {
  return {
    workspaceId: 'workspace-a', reviewId: 'review-a', batchId: 'batch-a', item: null, history: [],
    sourceDraft: { evidence: { revisionId: 'R2', pageId: 'page-a', path: 'modules/home.html', scenarioId: 'scene-a', viewport: { width: 1280, height: 720, scale: 1 } } },
    currentTarget: null, evidenceRevisionId: 'R2', targetRevisionId: 'R3', baseRevisionId: 'R1', reviewRevisionId: 'R3', flowSummaries: [],
    ...overrides,
  } as unknown as ReviewVerificationContext;
}

test('对比定位优先当前确认pageId并固定原场景和视口', () => {
  assert.deepEqual(comparisonTarget(context({ currentTarget: { revisionId: 'R3', pageId: 'page-a', path: 'modules/home.html', scenarioId: 'scene-a' } }), project), {
    evidenceRevisionId: 'R2', scenarioId: 'scene-a', pageId: 'page-a', width: 1280, height: 720,
  });
});

test('仅没有pageId时使用固定HTML路径，已删除pageId不猜路径', () => {
  const pathContext = context({ sourceDraft: { evidence: { revisionId: 'R2', path: 'modules/frozen.html', viewport: { width: 800, height: 600 } } } });
  assert.deepEqual(comparisonTarget(pathContext, project), { evidenceRevisionId: 'R2', scenarioId: null, pagePath: 'modules/frozen.html', width: 800, height: 600 });
  const missing = context({ currentTarget: { revisionId: 'R3', pageId: 'deleted', path: 'modules/home.html', scenarioId: null } });
  assert.throws(() => comparisonTarget(missing, project), /已删除原定位页面/);
});

test('自动对比坚持原证据场景，手动预览可选择明确重定位场景或默认场景', () => {
  const relocated = context({ currentTarget: { revisionId: 'R3', pageId: 'page-a', path: 'modules/home.html', scenarioId: 'scene-b' } });
  const projectWithBoth = { ...project, scenarios: [...project.scenarios!, { id: 'scene-b', name: 'B', entryPageId: 'page-a' }] } as Project;
  assert.equal(comparisonTarget(relocated, projectWithBoth).scenarioId, 'scene-a');
  assert.equal(comparisonTarget(relocated, projectWithBoth, 'currentTarget').scenarioId, 'scene-b');
  const defaultScene = context({ currentTarget: { revisionId: 'R3', pageId: 'page-a', path: 'modules/home.html', scenarioId: null } });
  assert.equal(comparisonTarget(defaultScene, projectWithBoth, 'currentTarget').scenarioId, null);
});

test('拒绝无效视口、越界路径和目标修订缺少的场景', () => {
  assert.throws(() => comparisonTarget(context({ sourceDraft: { evidence: { revisionId: 'R2', path: '../secret.html', viewport: { width: 800, height: 600 } } } }), project), /HTML路径无效/);
  assert.throws(() => comparisonTarget(context({ sourceDraft: { evidence: { revisionId: 'R2', path: 'modules/a.html', scenarioId: 'gone', viewport: { width: 800, height: 600 } } } }), project), /场景不属于目标修订/);
  assert.throws(() => comparisonTarget(context({ sourceDraft: { evidence: { revisionId: 'R2', path: 'modules/a.html', viewport: { width: 0, height: 600 } } } }), project), /视口尺寸无效/);
});

test('pending load 在关闭时立即释放窗口与预览，迟到加载结果不阻塞下一次请求', async () => {
  let closeWindow!: () => void;
  const closed = new Promise<void>(resolve => { closeWindow = resolve; });
  let finishLoad!: (value: string) => void;
  const pendingLoad = new Promise<string>(resolve => { finishLoad = resolve; });
  const opening = raceComparisonOperation(pendingLoad, closed);
  let windowClosed = false;
  let previewClosed = false;
  await closeComparisonResources({ close: () => { windowClosed = true; closeWindow(); } }, async () => { previewClosed = true; });
  await assert.rejects(opening, /对比窗口已关闭/);
  assert.equal(windowClosed, true);
  assert.equal(previewClosed, true);
  finishLoad('迟到结果');
  assert.equal(await raceComparisonOperation(Promise.resolve('下一次可用'), Promise.resolve(new Promise<void>(() => undefined))), '下一次可用');
});

test('比较窗口标题固定标明目标修订、原证据修订与页面初始状态', () => {
  assert.equal(comparisonWindowTitle('R3', 'R1'), '修订对比 · 目标 R3 · 原证据 R1 · 页面初始状态');
});

test('工作区切换或退出期间迟到创建的预览会关闭，旧操作结束后可启动新对比', async () => {
  const operations = new ComparisonOperationTracker();
  let current = true;
  let resolvePreview!: (value: { sessionId: string }) => void;
  let closedSessionId: string | null = null;
  const pendingPreview = new Promise<{ sessionId: string }>(resolve => { resolvePreview = resolve; });
  const finish = operations.begin();
  const opening = openCurrentComparisonResource(
    () => pendingPreview,
    () => current,
    async preview => { closedSessionId = preview.sessionId; },
  ).finally(finish);
  current = false;
  const drained = operations.waitForIdle(1000);
  resolvePreview({ sessionId: 'late-preview' });
  await assert.rejects(opening, /对比请求已过期/);
  assert.equal(await drained, true);
  assert.equal(closedSessionId, 'late-preview');

  const finishNext = operations.begin();
  finishNext();
  assert.equal(await operations.waitForIdle(1000), true);
});

test('对比目标透传原证据滚动位置且生成窗口与内部容器滚动恢复脚本，同时卡片中优先级与对比标注框/徽章布局无错位遮挡', async () => {
  const { readFileSync } = await import('node:fs');
  const script = restoreComparisonScrollScript({ x: 12, y: 480 });
  assert.match(script, /const tx = 12, ty = 480;/u);
  assert.match(script, /window\.scrollTo/u);
  assert.match(script, /best\.scrollTo/u);

  const reviewDomSrc = readFileSync(new URL('../src/desktop/review-dom.ts', import.meta.url), 'utf8');
  assert.match(reviewDomSrc, /overflowY === 'auto' \|\| st\.overflowY === 'scroll'/u, '取证脚本应采集内部主滚动容器偏移');

  const appCss = readFileSync(new URL('../src/desktop/styles/app.css', import.meta.url), 'utf8');
  assert.match(appCss, /\.c-ui \.c-icard>\.c-m\{/u, '卡片元数据行样式必须使用子选择器避免误伤 .c-pri.c-m');

  const issuesCss = readFileSync(new URL('../src/desktop/styles/issues.css', import.meta.url), 'utf8');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-swipe-header\{/u, '卷帘对比版本徽章应放在画布外部独立顶栏');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-compare-media-box\{position:relative;width:100%;/u, '并排对比图片与标注框应共用精确比例包装盒');
  assert.match(issuesCss, /\.c-ui \.c-issues \.c-compare-bbox-label\{[^}]*top:calc\(100% \+ 5px\)/u, '原始标注框标签应外置避免遮挡元素');

  const compareSrc = readFileSync(new URL('../src/desktop/views/compare.js', import.meta.url), 'utf8');
  assert.match(compareSrc, /stage\.append\(header,\s*frame\)/u, '卷帘对比应将版本徽章置于画布外上方');
  assert.match(compareSrc, /applyExactAspectBox/u, '对比画布应按截图真实宽高比贴合以消除标注框偏移');
});

type FakeEl = {
  tagName: string;
  attrs: Record<string, string>;
  style: { overflowY: string; overflowX: string };
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  scrollLeft: number;
  scrollTop: number;
  innerText: string;
  textContent: string;
  parentElement: FakeEl | null;
  baseTop: number;
  baseHeight: number;
  baseWidth: number;
  getAttribute: (name: string) => string | null;
  getBoundingClientRect: () => { left: number; top: number; right: number; bottom: number; width: number; height: number };
  scrollTo: (opts: { left?: number; top?: number } | number, y?: number) => void;
};

function makeFakeEl(spec: {
  tagName: string;
  attrs?: Record<string, string>;
  overflowY?: string;
  overflowX?: string;
  clientWidth?: number;
  clientHeight?: number;
  scrollWidth?: number;
  scrollHeight?: number;
  innerText?: string;
  parentElement?: FakeEl | null;
  baseTop?: number;
  baseHeight?: number;
  baseWidth?: number;
}): FakeEl {
  const el: FakeEl = {
    tagName: spec.tagName.toUpperCase(),
    attrs: spec.attrs ?? {},
    style: { overflowY: spec.overflowY ?? 'visible', overflowX: spec.overflowX ?? 'visible' },
    clientWidth: spec.clientWidth ?? 1000,
    clientHeight: spec.clientHeight ?? 720,
    scrollWidth: spec.scrollWidth ?? spec.clientWidth ?? 1000,
    scrollHeight: spec.scrollHeight ?? spec.clientHeight ?? 720,
    scrollLeft: 0,
    scrollTop: 0,
    innerText: spec.innerText ?? '',
    textContent: spec.innerText ?? '',
    parentElement: spec.parentElement ?? null,
    baseTop: spec.baseTop ?? 0,
    baseHeight: spec.baseHeight ?? 60,
    baseWidth: spec.baseWidth ?? 400,
    getAttribute(name: string) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    getBoundingClientRect() {
      let offsetY = 0;
      let cur = this.parentElement;
      while (cur) {
        offsetY += cur.scrollTop;
        cur = cur.parentElement;
      }
      const top = this.baseTop - offsetY;
      return { left: 40, top, right: 40 + this.baseWidth, bottom: top + this.baseHeight, width: this.baseWidth, height: this.baseHeight };
    },
    scrollTo(opts: { left?: number; top?: number } | number, y?: number) {
      const nextX = typeof opts === 'number' ? opts : (opts.left ?? this.scrollLeft);
      const nextY = typeof opts === 'number' ? (y ?? this.scrollTop) : (opts.top ?? this.scrollTop);
      const maxX = Math.max(0, this.scrollWidth - this.clientWidth);
      const maxY = Math.max(0, this.scrollHeight - this.clientHeight);
      this.scrollLeft = Math.max(0, Math.min(maxX, nextX));
      this.scrollTop = Math.max(0, Math.min(maxY, nextY));
    },
  };
  return el;
}

function runScrollScriptInStub(script: string, opts: {
  innerWidth?: number;
  innerHeight?: number;
  docScrollHeight?: number;
  elements: FakeEl[];
}) {
  const innerWidth = opts.innerWidth ?? 1280;
  const innerHeight = opts.innerHeight ?? 720;
  const docMaxY = Math.max(0, (opts.docScrollHeight ?? innerHeight) - innerHeight);
  const docScroller = {
    scrollWidth: innerWidth,
    scrollHeight: opts.docScrollHeight ?? innerHeight,
  };
  const body = makeFakeEl({ tagName: 'BODY', clientWidth: innerWidth, clientHeight: innerHeight });
  const win = {
    innerWidth,
    innerHeight,
    scrollX: 0,
    scrollY: 0,
    scrollTo(a: { left?: number; top?: number } | number, b?: number) {
      const nextY = typeof a === 'number' ? (b ?? this.scrollY) : (a.top ?? this.scrollY);
      const nextX = typeof a === 'number' ? a : (a.left ?? this.scrollX);
      this.scrollX = Math.max(0, nextX);
      this.scrollY = Math.max(0, Math.min(docMaxY, nextY));
    },
  };
  const documentStub = {
    body,
    documentElement: docScroller,
    scrollingElement: docScroller,
    querySelectorAll(selector: string) {
      if (selector === '[data-stonemark-id]') {
        return opts.elements.filter(el => el.getAttribute('data-stonemark-id') !== null);
      }
      if (selector === '*') return opts.elements;
      const parts = selector.split(',').map(s => s.trim().toLowerCase());
      return opts.elements.filter(el => parts.some(p => {
        if (p === '[role="main"]') return el.getAttribute('role') === 'main';
        return el.tagName.toLowerCase() === p;
      }));
    },
  };
  const sandbox = {
    window: win,
    document: documentStub,
    getComputedStyle: (el: FakeEl) => el.style,
  };
  const res = vm.runInNewContext(script, sandbox) as { mode: string; x: number; y: number };
  return { res, win };
}

test('comparisonAnchor 从原定位提取锚点并准确还原相对视口纵坐标', () => {
  const ctx = context({
    sourceDraft: {
      evidence: {
        revisionId: 'R26',
        pageId: 'page-a',
        path: 'modules/home.html',
        scenarioId: 'scene-a',
        viewport: { width: 1280, height: 720, scale: 1 },
        scroll: { x: 0, y: 600 },
        target: { kind: 'element', tag: 'section', name: '人工审批决策栏', scope: 'main', rect: { x: 380, y: 1020, width: 700, height: 220 } },
      },
    },
  });
  assert.deepEqual(comparisonScroll(ctx), { x: 0, y: 600 });
  assert.deepEqual(comparisonAnchor(ctx), {
    tag: 'section',
    name: '人工审批决策栏',
    scope: 'main',
    desiredViewportY: 420,
    desiredViewportX: 380,
  });
});

test('外层窗口存在 4px 微小溢出时，恢复脚本不被误判阻断，精准滚动到真正可滚的内层主容器', () => {
  const outerShell = makeFakeEl({
    tagName: 'DIV',
    overflowY: 'auto',
    clientWidth: 1280,
    clientHeight: 720,
    scrollHeight: 724,
  });
  const mainContent = makeFakeEl({
    tagName: 'MAIN',
    overflowY: 'auto',
    clientWidth: 1020,
    clientHeight: 680,
    scrollHeight: 2200,
    parentElement: outerShell,
  });
  const script = restoreComparisonScrollScript({ x: 0, y: 640 });
  const { res, win } = runScrollScriptInStub(script, {
    docScrollHeight: 724,
    elements: [outerShell, mainContent],
  });
  assert.equal(res.mode, 'container');
  assert.equal(res.y, 640);
  assert.equal(mainContent.scrollTop, 640);
  assert.equal(outerShell.scrollTop, 0);
  assert.equal(win.scrollY, 0);
});

test('历史问题未记录 scroll (0, 0) 时，通过 anchor 锚点找到目标元素并滚动内层主容器对齐原视口位置', () => {
  const mainContent = makeFakeEl({
    tagName: 'MAIN',
    overflowY: 'auto',
    clientWidth: 1040,
    clientHeight: 720,
    scrollHeight: 2400,
  });
  const decisionCard = makeFakeEl({
    tagName: 'SECTION',
    innerText: '人工审批决策栏 主审人：周航 审批意见（将同步写入审计流水）',
    parentElement: mainContent,
    baseTop: 1120,
    baseHeight: 220,
  });
  const script = restoreComparisonScrollScript(
    { x: 0, y: 0 },
    { tag: 'section', name: '人工审批决策栏', scope: 'main', desiredViewportY: 420 },
  );
  const { res } = runScrollScriptInStub(script, {
    docScrollHeight: 720,
    elements: [mainContent, decisionCard],
  });
  assert.equal(res.mode, 'anchor-container');
  assert.equal(mainContent.scrollTop, 700);
  assert.equal(decisionCard.getBoundingClientRect().top, 420);
});

test('普通长网页由 window 主滚动时，正常滚动 window 到目标位置', () => {
  const script = restoreComparisonScrollScript({ x: 0, y: 850 });
  const { res, win } = runScrollScriptInStub(script, {
    docScrollHeight: 2600,
    elements: [],
  });
  assert.equal(res.mode, 'window');
  assert.equal(res.y, 850);
  assert.equal(win.scrollY, 850);
});
