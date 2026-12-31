import { h, button, brandMarkSvg } from './components.js';
import { iconEl } from './icons.js';
import { isEnglish, onLocaleChange } from './i18n.js';

const ONBOARDING_STORAGE_KEY = 'stonemark.onboarding.completed';

function safeStorage() {
  try { return window.localStorage; } catch { return null; }
}

function getStepsCopy(en) {
  if (en) {
    return [
      {
        badge: 'Step 1 of 3 · Preview',
        title: 'Open local HTML prototypes with crisp multi-viewport preview',
        summary: 'Drop in any local HTML prototype folder or try the built-in sample. Switch between Responsive, Desktop (1440×900), and Mobile (390×844) with 25%–300% smooth zoom and pinned demo baselines.',
        highlights: [
          'Zero-reflow canvas zoom & hand panning across desktop and mobile viewports',
          'Automatic immutable revision snapshots prevent live-edit drift during demos',
          'Pin a Demo Baseline so every presentation starts from the exact right screen',
        ],
        visual: 'preview',
      },
      {
        badge: 'Step 2 of 3 · Annotate & Record',
        title: 'Pinpoint issues visually instead of writing long descriptions',
        summary: 'Pick exact elements, draw circles or arrows, capture hover states, or record real user flows and replay them in an isolated session.',
        highlights: [
          'Element picker, area selection, callouts, redaction, and hover quick-capture',
          'Every annotation freezes screenshot, DOM target, viewport, and revision context',
          'Record step-by-step interactions with checkpoints and verify them via replay',
        ],
        visual: 'annotate',
      },
      {
        badge: 'Step 3 of 3 · Collaborate with Agents',
        title: 'Hand off to your local AI Agent and verify every revision',
        summary: 'Send frozen feedback batches to your local Agent (Codex, Claude Code, Antigravity, or DSH) via MCP, compare before/after revisions side by side, and export standalone deliverables.',
        highlights: [
          'When starting UI work from scratch, your Agent guides Logo, Layout, and Palette choices first',
          'Review fixes with visual diff comparison, pass/return decisions, and revision history',
          'Export standalone runnable ZIP prototypes or open local read-only review windows',
        ],
        visual: 'agent',
      },
    ];
  }
  return [
    {
      badge: '第 1 步 / 共 3 步 · 画板预览',
      title: '打开本地 HTML 原型，多视口直观预览',
      summary: '直接导入本地 HTML 原型目录（或先体验内置演示样例），在浮动画板中随时切换自适应、桌面 1440×900 与手机 390×844 视口，支持 25%–300% 零重排缩放。',
      highlights: [
        '桌面与手机视口一键切换，支持指针锚点缩放与抓手自由拖曳',
        '源文件保存自动生成固定修订快照，演示和评审过程中不跑偏',
        '可锁定「演示基线」，每次展示都能一键回到最佳入口状态',
      ],
      visual: 'preview',
    },
    {
      badge: '第 2 步 / 共 3 步 · 标注与录制',
      title: '精准圈注取证，告别反复用文字描述位置',
      summary: '用元素拾取、区域框选、圈注/箭头或悬停态快捷取证直接冻结问题现场，也能录制真实交互流程并独立回放验证。',
      highlights: [
        '支持元素拾取、圈注、箭头、高亮、遮盖与悬停态快捷取证',
        '每条标注自动冻结截图、目标定位、视口尺寸与修订上下文',
        '支持录制交互流程与检查点，在隔离会话中一键回放核验',
      ],
      visual: 'annotate',
    },
    {
      badge: '第 3 步 / 共 3 步 · Agent 协同闭环',
      title: '交给本机 Agent 修改源码，回到石标对比验收',
      summary: '把标注打包成批次交给已接入的本机 Agent（Codex、Claude Code、Antigravity、DSH），修改完成后回到 StoneMark 进行修订对比与通过/退回，并支持独立交付导出。',
      highlights: [
        '在 Agent 中从零做 UI 时，也会逐步引导你先定 Logo、产品布局与配色方案',
        '修改回报后支持修订对比、人工通过/退回与完整历史追溯',
        '支持本机只读分享窗口与独立可运行原型 ZIP 一键导出',
      ],
      visual: 'agent',
    },
  ];
}

function renderStepIllustration(kind, en) {
  if (kind === 'preview') {
    return h('div', { class: 'c-onboard-stage c-onboard-stage-preview', 'aria-hidden': 'true' }, [
      h('div', { class: 'c-onboard-mock-topbar' }, [
        h('span', { class: 'c-onboard-mock-pill is-active', text: en ? 'Desktop 1440' : '桌面 1440' }),
        h('span', { class: 'c-onboard-mock-pill', text: en ? 'Mobile 390' : '手机 390' }),
        h('span', { class: 'c-onboard-mock-pill', text: '100%' }),
      ]),
      h('div', { class: 'c-onboard-mock-canvas' }, [
        h('div', { class: 'c-onboard-mock-sidebar' }, [
          h('i', { class: 'c-onboard-mock-dot' }),
          h('span', { class: 'c-onboard-mock-line is-w80' }),
          h('span', { class: 'c-onboard-mock-line is-w60' }),
          h('span', { class: 'c-onboard-mock-line is-w70' }),
        ]),
        h('div', { class: 'c-onboard-mock-main' }, [
          h('div', { class: 'c-onboard-mock-hero' }),
          h('div', { class: 'c-onboard-mock-cards' }, [
            h('div', { class: 'c-onboard-mock-card' }),
            h('div', { class: 'c-onboard-mock-card is-accent' }),
            h('div', { class: 'c-onboard-mock-card' }),
          ]),
        ]),
      ]),
    ]);
  }
  if (kind === 'annotate') {
    return h('div', { class: 'c-onboard-stage c-onboard-stage-annotate', 'aria-hidden': 'true' }, [
      h('div', { class: 'c-onboard-mock-canvas c-onboard-mock-annotate' }, [
        h('div', { class: 'c-onboard-mock-target' }, [
          h('span', { class: 'c-onboard-mock-badge', text: '#1' }),
          h('span', { class: 'c-onboard-mock-target-label', text: en ? 'Primary CTA · Margin +8px' : '主按钮 · 右边距调整 +8px' }),
        ]),
        h('div', { class: 'c-onboard-mock-flow' }, [
          h('span', { class: 'c-onboard-mock-flow-dot' }),
          h('span', { class: 'c-onboard-mock-flow-line' }),
          h('span', { class: 'c-onboard-mock-flow-dot is-done' }),
          h('span', { class: 'c-onboard-mock-flow-line' }),
          h('span', { class: 'c-onboard-mock-flow-dot is-done' }),
        ]),
      ]),
    ]);
  }
  return h('div', { class: 'c-onboard-stage c-onboard-stage-agent', 'aria-hidden': 'true' }, [
    h('div', { class: 'c-onboard-mock-loop' }, [
      h('div', { class: 'c-onboard-mock-node' }, [
        h('strong', { text: en ? 'Design & Review' : '选型与标注' }),
        h('span', { text: en ? 'Logo · Layout · Palette' : 'Logo · 布局 · 配色' }),
      ]),
      h('span', { class: 'c-onboard-mock-arrow', text: '→' }),
      h('div', { class: 'c-onboard-mock-node is-accent' }, [
        h('strong', { text: 'Agent (MCP)' }),
        h('span', { text: 'Codex · Claude · AGY · DSH' }),
      ]),
      h('span', { class: 'c-onboard-mock-arrow', text: '→' }),
      h('div', { class: 'c-onboard-mock-node' }, [
        h('strong', { text: en ? 'Compare & Ship' : '对比验收交付' }),
        h('span', { text: en ? 'Diff · Baseline · ZIP' : '修订对比 · 基线 · 导出' }),
      ]),
    ]),
  ]);
}

export function createOnboardingController({ overlayHost, onOpenImport } = {}) {
  const suspendOwner = Symbol('onboarding-modal');
  let maskEl = null;
  let stepIndex = 0;
  let isOpen = false;
  let canvasSuspended = false;
  let keydownHandler = null;
  let localeUnsub = null;

  function markCompleted() {
    try { safeStorage()?.setItem(ONBOARDING_STORAGE_KEY, '1'); } catch { /* ignore */ }
    if (typeof window.stonemarkDesktop?.setAppPreferences === 'function') {
      const save = async () => {
        const version = await Promise.resolve(window.stonemarkDesktop?.getAppVersion?.()).catch(() => null);
        await window.stonemarkDesktop.setAppPreferences({
          onboarding: {
            completed: true,
            completedVersion: typeof version === 'string' && version.trim() ? version.trim() : null,
            completedAt: new Date().toISOString(),
          },
        });
      };
      void save().catch(() => undefined);
    }
  }

  function close({ persist = true } = {}) {
    if (!isOpen) return;
    isOpen = false;
    if (persist) markCompleted();
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
    if (localeUnsub) {
      localeUnsub();
      localeUnsub = null;
    }
    if (maskEl) {
      maskEl.remove();
      maskEl = null;
    }
    if (canvasSuspended) {
      canvasSuspended = false;
      void window.stonemarkReviewCanvas?.restore?.(suspendOwner);
    }
  }

  function renderDialog() {
    if (!maskEl) return;
    const en = isEnglish();
    const steps = getStepsCopy(en);
    const total = steps.length;
    const safeIdx = Math.max(0, Math.min(total - 1, stepIndex));
    stepIndex = safeIdx;
    const current = steps[safeIdx];
    const isFirst = safeIdx === 0;
    const isLast = safeIdx === total - 1;

    const dots = h('div', { class: 'c-onboard-dots', role: 'tablist', 'aria-label': en ? 'Guide steps' : '引导步骤' }, steps.map((item, idx) => h('button', {
      type: 'button',
      role: 'tab',
      class: `c-onboard-dot${idx === safeIdx ? ' is-active' : ''}`,
      'aria-selected': String(idx === safeIdx),
      'aria-label': `${idx + 1} / ${total}`,
      dataset: { onboardStepDot: String(idx) },
      onClick: () => {
        stepIndex = idx;
        renderDialog();
      },
    })));

    const listEl = h('ul', { class: 'c-onboard-list' }, current.highlights.map((text) => h('li', {}, [
      iconEl('check', { size: 14 }),
      h('span', { text }),
    ])));

    const footerActions = [];
    if (!isFirst) {
      footerActions.push(button(en ? 'Previous' : '上一步', {
        dataset: { onboardPrev: '' },
        onClick: () => {
          stepIndex = Math.max(0, stepIndex - 1);
          renderDialog();
        },
      }));
    }
    if (isLast && typeof onOpenImport === 'function') {
      footerActions.push(button(en ? 'Open a Project' : '导入一个项目', {
        dataset: { onboardImport: '' },
        onClick: () => {
          close({ persist: true });
          onOpenImport();
        },
      }));
    }
    footerActions.push(button(isLast ? (en ? 'Get Started' : '开始使用') : (en ? 'Next' : '下一步'), {
      tone: 'primary',
      dataset: { onboardNext: '' },
      onClick: () => {
        if (isLast) {
          close({ persist: true });
          return;
        }
        stepIndex = Math.min(total - 1, stepIndex + 1);
        renderDialog();
      },
    }));

    const dialog = h('section', {
      class: 'c-onboard-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'c-onboard-title',
      dataset: { onboardingStep: String(safeIdx + 1) },
    }, [
      h('header', { class: 'c-onboard-head' }, [
        h('div', { class: 'c-onboard-brand' }, [
          brandMarkSvg({ className: 'c-onboard-brand-mark' }),
          h('div', { class: 'c-onboard-brand-text' }, [
            h('strong', { text: en ? 'Welcome to StoneMark' : '欢迎使用 StoneMark（石标）' }),
            h('span', { text: current.badge }),
          ]),
        ]),
        button(en ? 'Skip' : '跳过引导', {
          size: 'sm',
          class: 'c-ghost',
          dataset: { onboardSkip: '' },
          onClick: () => close({ persist: true }),
        }),
      ]),
      h('div', { class: 'c-onboard-body' }, [
        renderStepIllustration(current.visual, en),
        h('h2', { id: 'c-onboard-title', class: 'c-onboard-title', text: current.title }),
        h('p', { class: 'c-onboard-summary', text: current.summary }),
        listEl,
      ]),
      h('footer', { class: 'c-onboard-foot' }, [
        dots,
        h('div', { class: 'c-onboard-actions' }, footerActions),
      ]),
    ]);

    maskEl.replaceChildren(dialog);
  }

  function open({ startStep = 0 } = {}) {
    if (isOpen) {
      stepIndex = startStep;
      renderDialog();
      return;
    }
    isOpen = true;
    stepIndex = startStep;
    const targetParent = overlayHost || document.querySelector('.c-ui[data-c-ui-overlays]') || document.querySelector('.c-ui') || document.body;
    maskEl = h('div', {
      class: 'c-modal-mask c-show c-onboard-mask',
      dataset: { stonemarkOnboarding: 'true' },
    });
    maskEl.addEventListener('click', (event) => {
      if (event.target === maskEl) close({ persist: true });
    });
    targetParent.append(maskEl);
    if (window.stonemarkReviewCanvas?.suspend) {
      canvasSuspended = true;
      void Promise.resolve(window.stonemarkReviewCanvas.suspend(suspendOwner)).catch(() => { canvasSuspended = false; });
    }
    keydownHandler = (event) => {
      if (!isOpen) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close({ persist: true });
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        const total = getStepsCopy(isEnglish()).length;
        if (stepIndex < total - 1) {
          stepIndex += 1;
          renderDialog();
        }
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (stepIndex > 0) {
          stepIndex -= 1;
          renderDialog();
        }
      }
    };
    document.addEventListener('keydown', keydownHandler, true);
    localeUnsub = onLocaleChange(() => renderDialog());
    renderDialog();
  }

  function maybeAutoOpen(prefs) {
    if (isOpen) return false;
    if (location.hash === '#legacy' || location.hash.startsWith('#/share/viewer')) return false;
    try {
      const params = new URLSearchParams(location.search || '');
      if (params.get('skipOnboarding') === '1') return false;
    } catch { /* ignore */ }
    if (prefs?.onboarding?.completed === true) {
      try { safeStorage()?.setItem(ONBOARDING_STORAGE_KEY, '1'); } catch { /* ignore */ }
      return false;
    }
    // 当主进程明确返回 onboarding.completed === false 时优先以持久化偏好为准；无 IPC 时回退 localStorage
    if (!prefs && safeStorage()?.getItem(ONBOARDING_STORAGE_KEY) === '1') return false;
    open({ startStep: 0 });
    return true;
  }

  return {
    open,
    close,
    maybeAutoOpen,
    isOpen: () => isOpen,
  };
}
