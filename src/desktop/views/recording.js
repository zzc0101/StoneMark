import { h, brandMarkSvg, button, card, status, promptDialog, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';
import { formatProjectDisplayName } from '../ui/labels.js';

function renderStoneSketchSvg() {
  return brandMarkSvg({ className: 'c-stone-sketch-svg c-brand-mark-hero', ariaLabel: 'StoneMark' });
}

const stateText = { idle: '未开始', recording: '录制中', paused: '已暂停', stopping: '正在结束', error: '录制出错' };

const ACTION_LABELS = {
  navigate: '跳转',
  click: '点击',
  fill: '输入',
  select: '选择',
  scroll: '滚动',
  wait: '等待',
  check: '检查',
};

const ROLE_LABELS = {
  button: '按钮',
  link: '链接',
  textbox: '输入框',
  combobox: '下拉框',
  listbox: '列表框',
  checkbox: '复选框',
  radio: '单选框',
  tab: '标签页',
  menuitem: '菜单项',
  switch: '开关',
  option: '选项',
};

const TAG_ROLE_FALLBACK = {
  button: '按钮',
  a: '链接',
  input: '输入框',
  textarea: '输入框',
  select: '下拉框',
  label: '标签',
};

function cleanShort(value, maxLen = 28) {
  const str = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!str) return '';
  return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
}

function resolveStepPageLabel(pageId, catalog) {
  const pages = Array.isArray(catalog?.pages) ? catalog.pages : [];
  const found = pages.find((page) => (page?.pageId || page?.id) === pageId);
  const rawPath = found?.path || found?.pagePath || '';
  if (rawPath) {
    const file = String(rawPath).split(/[?#]/, 1)[0].split(/[\\/]/).filter(Boolean).pop();
    if (file) return file;
  }
  if (found?.name) return String(found.name).trim();
  if (!pageId) return '';
  const tail = String(pageId).split(/[\\/]/).filter(Boolean).pop();
  return tail || String(pageId);
}

export function describeStep(step, catalog = null) {
  const kind = step?.kind || 'click';
  const action = ACTION_LABELS[kind] || '操作';
  const locator = step?.locator || null;
  const roleKey = String(locator?.role || '').toLowerCase();
  const tagKey = String(locator?.tag || '').toLowerCase();
  const roleLabel = ROLE_LABELS[roleKey] || TAG_ROLE_FALLBACK[tagKey] || '';
  const rawName = cleanShort(locator?.name || locator?.text || step?.target || locator?.stonemarkId || '');
  const quoted = rawName ? `「${rawName}」` : '';
  const page = resolveStepPageLabel(step?.pageId, catalog);

  let target = '';
  if (kind === 'click') {
    if (roleLabel && quoted) target = `${roleLabel}${quoted}`;
    else if (quoted) target = quoted;
    else if (roleLabel) target = `页面${roleLabel}`;
    else target = '页面元素';
  } else if (kind === 'fill') {
    const base = roleLabel && quoted ? `${roleLabel}${quoted}` : quoted ? `输入框${quoted}` : (roleLabel || '输入框');
    const val = cleanShort(step?.value, 24);
    if (val === 'true' || val === 'false') target = `${base}（${val === 'true' ? '勾选' : '取消勾选'}）`;
    else if (val && val !== '示例输入') target = `${base} = ${val}`;
    else target = base;
  } else if (kind === 'select') {
    const base = roleLabel && quoted ? `${roleLabel}${quoted}` : quoted ? `下拉框${quoted}` : '下拉框';
    const val = cleanShort(step?.value, 22);
    target = val ? `${base} → 「${val}」` : base;
  } else if (kind === 'wait') {
    target = `${Number(step?.value) || 0} ms`;
  } else if (kind === 'check') {
    const prefix = quoted ? `${roleLabel}${quoted} ` : '';
    if (step?.expected?.text) target = `${prefix}包含文本「${cleanShort(step.expected.text, 24)}」`;
    else if (step?.expected?.value !== undefined) target = `${prefix}值为「${cleanShort(step.expected.value, 22)}」`;
    else if (step?.expected?.visible === false) target = `${prefix}不可见`;
    else target = `${prefix}可见`;
  } else if (kind === 'scroll') {
    target = `位置 (${step?.value || '0,0'})`;
  } else if (kind === 'navigate') {
    const suffix = cleanShort(step?.value, 26);
    target = suffix ? `页面参数 ${suffix}` : '打开页面';
  } else {
    target = quoted || '页面操作';
  }

  const summary = [action, target, page].filter(Boolean).join(' · ');
  return { kind, action, target, page, summary };
}

export function formatElapsedClock(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export async function mountRecording(root, params = {}, ctx = {}) {
  await window.stonemarkDesktop?.setProductSurface?.('workbench');
  if (!ctx.isCurrent?.()) return;
  const page = h('div', { class: 'c-recording-page c-recording-workbench' });
  const head = h('header', { class: 'c-page-head c-recording-head' }, [
    h('h1', { text: '录制交互流程' }),
    h('p', { class: 'c-lead', text: '在画布中直接操作原型，自动记录关键步骤与检查点。' }),
  ]);
  const stage = h('section', { class: 'c-stage c-recording-stage' }, h('div', { class: 'c-canvas' }, h('div', { class: 'c-artboard c-product-canvas', id: 'c-record-canvas' })));
  const content = h('section', { class: 'c-recording-content c-recording-dock' });
  page.append(head, stage, content);
  root.replaceChildren(page);
  const canvasSlot = stage.querySelector('#c-record-canvas');
  let current = null;
  let editableFlow = null;
  let unsubscribe = null;
  let elapsedBaseMs = 0;
  let elapsedSyncedAt = Date.now();
  let timerNode = null;
  let launchingDemo = false;

  const openLocalDirectory = () => {
    if (typeof window.stonemarkViewBridge?.openProject === 'function') {
      window.stonemarkViewBridge.openProject();
      return;
    }
    navigate('/import');
  };
  const launchDemoProject = async (triggerBtn = null) => {
    if (launchingDemo) return;
    launchingDemo = true;
    if (triggerBtn) triggerBtn.disabled = true;
    try {
      const api = window.stonemarkDesktop;
      if (typeof api?.openDemoProject === 'function') {
        const opened = await api.openDemoProject();
        if (opened) {
          await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
          window.dispatchEvent(new Event('stonemark:issues-updated'));
          const displayName = formatProjectDisplayName(opened.name || opened.index?.project?.name || '') || '订单管理示例';
          toast(`已打开示例项目：${displayName}`);
          navigate('/workbench');
          return;
        }
      }
      if (typeof api?.demo === 'function') {
        const opened = await api.demo('R17');
        if (opened) await window.stonemarkViewBridge?.adoptWorkspace?.(opened);
        toast('已进入示例项目工作台');
        navigate('/workbench');
        return;
      }
      toast('当前环境暂未启用示例项目，已为你跳转到项目模板页。');
      navigate('/projects/templates');
    } catch {
      toast('示例项目启动失败，请重试或直接打开本地目录。', { tone: 'error' });
    } finally {
      launchingDemo = false;
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    }
  };

  const catalog = () => window.stonemarkViewBridge?.snapshot?.()?.index || {};
  const hasWorkspace = () => {
    const snap = window.stonemarkViewBridge?.snapshot?.();
    return Boolean(snap?.context?.kind === 'workspace' && snap?.workspaceId);
  };
  const liveElapsedMs = () => {
    if (current?.status === 'recording') {
      return elapsedBaseMs + Math.max(0, Date.now() - elapsedSyncedAt);
    }
    return elapsedBaseMs;
  };
  const syncClockBase = (state) => {
    elapsedBaseMs = Math.max(0, Number(state?.elapsedMs) || 0);
    elapsedSyncedAt = Date.now();
  };
  const formatTimerLabel = () => {
    const state = current?.status || 'idle';
    const stepsCount = current?.flow?.steps?.length || 0;
    const clock = formatElapsedClock(liveElapsedMs());
    if (state === 'recording') return `REC ${clock} · ${stepsCount} 步`;
    if (state === 'paused') return `已暂停 ${clock} · ${stepsCount} 步`;
    return `${stateText[state] || '录制中'} ${clock} · ${stepsCount} 步`;
  };
  const updateTimerText = () => {
    if (!timerNode || !timerNode.isConnected) return;
    const textEl = timerNode.querySelector('[data-rec-timer-text]');
    if (textEl) textEl.textContent = formatTimerLabel();
  };

  const syncEditable = () => {
    if (current?.flow && !['recording', 'paused', 'stopping', 'idle'].includes(current.status)) {
      if (!editableFlow || editableFlow.flowId !== current.flow.flowId || editableFlow.version !== current.flow.version) {
        editableFlow = JSON.parse(JSON.stringify(current.flow));
      }
    } else if (!current?.flow || current.status === 'idle') {
      editableFlow = null;
    }
  };

  const renderStepHeader = (step) => {
    const info = describeStep(step, catalog());
    return h('div', { class: 'c-step-head' }, [
      h('span', { class: 'c-step-badge', text: info.action }),
      h('strong', { class: 'c-step-target', text: info.target }),
      info.page ? h('span', { class: 'c-step-page', text: info.page }) : null,
    ]);
  };

  const render = () => {
    syncEditable();
    content.replaceChildren();
    timerNode = null;
    const state = current?.status || 'idle';
    const stepCount = editableFlow ? editableFlow.steps.length : (current?.flow?.steps?.length || 0);
    stage.classList.toggle('c-is-recording', state === 'recording');

    const isLive = state === 'recording' || state === 'paused' || state === 'stopping';
    const leadingStatus = isLive
      ? (() => {
        const pill = h('span', { class: `c-rec-timer${state === 'paused' ? ' c-rec-paused' : ''}`, role: 'status', 'aria-live': 'off' }, [
          h('span', { class: 'c-rec-dot', 'aria-hidden': 'true' }),
          h('span', { dataset: { recTimerText: '' }, text: formatTimerLabel() }),
        ]);
        timerNode = pill;
        return pill;
      })()
      : status(stateText[state] || '未开始', state === 'error' ? 'draft' : 'done');

    const bar = h('div', { class: 'c-recording-bar' }, [
      leadingStatus,
      !isLive ? h('span', { class: 'c-muted', text: stepCount ? `${stepCount} 个步骤` : '尚未记录步骤' }) : null,
      h('span', { class: 'c-grow' }),
    ]);
    if (!hasWorkspace()) {
      stage.hidden = true;
      stage.classList.remove('c-is-recording');
      void window.stonemarkViewBridge?.bindCanvas?.(null);
      content.append(h('div', { class: 'c-empty-guide-stage', dataset: { emptyGuide: 'recording' } }, [
        h('section', { class: 'c-card c-empty-guide-card' }, [
          h('div', { class: 'c-empty-guide-art', 'aria-hidden': 'true' }, [renderStoneSketchSvg()]),
          h('h2', { class: 'c-empty-guide-title', text: '打开项目后即可录制交互流程' }),
          h('p', {
            class: 'c-empty-guide-desc c-muted',
            text: '先选择本地 HTML 原型目录，或打开示例项目进入画布，再开始录制关键操作步骤。',
          }),
          h('div', { class: 'c-empty-guide-actions' }, [
            button([iconEl('folder'), h('span', { text: '打开本地目录' })], {
              tone: 'primary',
              dataset: { emptyOpenLocal: '' },
              onClick: openLocalDirectory,
            }),
            button([iconEl('sparkles'), h('span', { text: '体验示例项目' })], {
              disabled: launchingDemo,
              dataset: { emptyDemoLaunch: '' },
              onClick: (event) => void launchDemoProject(event.currentTarget),
            }),
          ]),
        ]),
      ]));
      return;
    }
    stage.hidden = false;
    if (state === 'idle' || !current) {
      bar.append(
        button([iconEl('record'), h('span', { text: '从入口开始录制' })], { tone: 'primary', title: '从项目入口页开始录制，录制完成后支持自动回放', onClick: () => start('entry') }),
        button([iconEl('play'), h('span', { text: '从当前页面开始' })], { title: '从当前停留页面开始补录步骤', onClick: () => start('current') }),
        button([iconEl('arrow-left'), h('span', { text: '返回工作台' })], { title: '返回画布工作台', onClick: () => navigate('/workbench') }),
      );
      content.append(h('div', { class: 'c-recording-dock-card' }, [bar, h('p', { class: 'c-muted c-recording-hint', text: '点击“从入口开始录制”或“从当前页面开始”后，直接在上方画布中操作即可自动记录步骤。' })]));
      return;
    }
    if (isLive) {
      bar.append(
        state === 'recording' ? button([iconEl('pause'), h('span', { text: '暂停' })], { title: '暂停采集步骤', onClick: pause }) : button([iconEl('play'), h('span', { text: '继续录制' })], { tone: 'primary', title: '恢复采集步骤', onClick: resume }),
        button([iconEl('stop'), h('span', { text: '结束并保存' })], { tone: 'primary', title: '结束录制并进入步骤确认', onClick: stop }),
        button([iconEl('close'), h('span', { text: '放弃' })], { title: '放弃本次录制内容', onClick: discard }),
      );
      const steps = current.flow?.steps || [];
      content.append(bar, card([
        h('h2', { text: '已记录的步骤' }),
        steps.length
          ? h('ol', { class: 'c-recording-timeline' }, steps.map((step) => h('li', {}, [
            renderStepHeader(step),
            h('span', { class: 'c-muted', text: step.kind === 'fill' ? '使用示例值代替真实输入' : `已记录 · ${formatElapsedClock(step.offsetMs)}` }),
          ])))
          : h('p', { class: 'c-muted', text: '正在等待你在上方画布中操作…' }),
      ], { class: 'c-recording-card' }));
      return;
    }

    // 录制结束后支持编辑流程名、步骤预期/示例值、增删检查点再保存
    const editorBody = [
      h('h2', { text: state === 'error' ? '录制没有完成' : '确认并编辑流程步骤' }),
      h('p', { class: 'c-muted', text: state === 'error' ? '录制过程中发生错误，已保留可用步骤。可整理后保存或重新开始。' : '保存前可修改流程名称、编辑步骤备注或补充检查点。' }),
    ];
    if (editableFlow) {
      const nameInput = h('input', {
        class: 'c-input',
        type: 'text',
        value: editableFlow.name || '新流程',
        'aria-label': '流程名称',
        placeholder: '输入流程名称',
        onInput: (event) => { editableFlow.name = event.target.value; },
      });
      editorBody.push(h('label', { class: 'c-recording-field' }, [h('span', { text: '流程名称' }), nameInput]));

      const stepList = h('ol', { class: 'c-recording-edit-list' });
      editableFlow.steps.forEach((step, index) => {
        const valueControl = ['fill', 'select', 'wait'].includes(step.kind)
          ? h('input', {
            class: 'c-input c-recording-step-input',
            type: 'text',
            value: step.value || '',
            placeholder: step.kind === 'wait' ? '等待毫秒数（0-30000）' : '示例值或 {{变量名}}',
            'aria-label': `第 ${index + 1} 步值`,
            onInput: (event) => { step.value = event.target.value; },
          })
          : step.kind === 'check'
            ? h('input', {
              class: 'c-input c-recording-step-input',
              type: 'text',
              value: step.expected?.text || '',
              placeholder: '期望出现的文字或 {{变量名}}',
              'aria-label': `第 ${index + 1} 步检查文本`,
              onInput: (event) => { step.expected = { ...(step.expected || { visible: true }), text: event.target.value }; },
            })
            : null;
        const noteControl = h('input', {
          class: 'c-input c-recording-step-input',
          type: 'text',
          value: step.note || '',
          placeholder: '预期说明 / 备注（可选）',
          'aria-label': `第 ${index + 1} 步备注`,
          onInput: (event) => {
            const trimmed = event.target.value.trim();
            if (trimmed) step.note = trimmed;
            else delete step.note;
          },
        });
        const removeBtn = button([iconEl('trash'), h('span', { text: '删除' })], {
          size: 'sm',
          class: 'c-ghost c-danger-text',
          title: '删除该录制步骤',
          onClick: () => {
            editableFlow.steps.splice(index, 1);
            render();
          },
        });
        const info = describeStep(step, catalog());
        stepList.append(h('li', { class: 'c-recording-edit-row' }, [
          h('strong', { text: `${index + 1}. ${info.summary}` }),
          valueControl,
          noteControl,
          removeBtn,
        ]));
      });
      if (!editableFlow.steps.length) stepList.append(h('li', { class: 'c-muted', text: '当前没有步骤，请添加检查点或重新录制。' }));
      editorBody.push(stepList);
    }

    const addCheckpointBtn = editableFlow ? button([iconEl('plus'), h('span', { text: '添加检查点' })], { size: 'sm', onClick: async () => {
      const expectedText = await promptDialog({
        title: '添加页面检查点',
        description: '回放至此步骤时，校验页面中是否出现期望文字。',
        label: '期望出现的文字',
        placeholder: '例如：审核失败 / 保存成功',
        confirmText: '添加检查点',
      });
      if (!expectedText?.trim()) return;
      const lastPage = editableFlow.steps.at(-1)?.pageId || editableFlow.entryPageId;
      editableFlow.steps.push({
        kind: 'check',
        pageId: lastPage,
        stepId: `step-${globalThis.crypto?.randomUUID?.().slice(0, 8) || Date.now()}`,
        offsetMs: editableFlow.durationMs ?? 0,
        expected: { visible: true, text: expectedText.trim() },
        note: `检查文本：${expectedText.trim()}`,
      });
      render();
    } }) : null;

    editorBody.push(h('div', { class: 'c-actions' }, [
      editableFlow ? button([iconEl('check'), h('span', { text: '保存流程' })], { tone: 'primary', disabled: !editableFlow.steps.length, title: '保存当前交互流程', onClick: save }) : null,
      addCheckpointBtn,
      button([iconEl('refresh'), h('span', { text: '重新录制' })], { title: '清空当前步骤并重新开始录制', onClick: () => { current = { status: 'idle', flow: null, elapsedMs: 0 }; syncClockBase(current); editableFlow = null; render(); } }),
      button([iconEl('arrow-left'), h('span', { text: '返回流程页' })], { title: '返回交互流程列表', onClick: () => navigate('/flows') }),
    ]));
    content.append(bar, card(editorBody, { class: 'c-recording-card' }));
  };

  async function ensureCanvasBound() {
    if (!hasWorkspace()) return;
    await window.stonemarkViewBridge?.bindCanvas?.(canvasSlot);
    await window.stonemarkViewBridge?.flushCanvasBounds?.();
  }
  async function start(startMode) {
    try {
      await ensureCanvasBound();
      editableFlow = null;
      current = await window.stonemarkDesktop.startRecording({ startMode });
      syncClockBase(current);
      render();
    } catch {
      current = { status: 'error', flow: null, elapsedMs: 0, error: '服务未完成录制请求' };
      syncClockBase(current);
      window.stonemarkReviewMessage?.('无法开始录制。影响：没有创建录制会话。下一步：确认项目预览已加载后重试。');
      render();
    }
  }
  async function call(action) {
    try {
      current = await action();
      syncClockBase(current);
      render();
    } catch {
      current = { ...(current || {}), status: 'error', error: '服务未完成录制请求' };
      window.stonemarkReviewMessage?.('录制操作未完成。影响：步骤仍停留在当前会话。下一步：重试或结束录制保存已有步骤。');
      render();
    }
  }
  const pause = () => call(() => window.stonemarkDesktop.pauseRecording());
  const resume = () => call(() => window.stonemarkDesktop.resumeRecording());
  const stop = () => call(() => window.stonemarkDesktop.stopRecording());
  async function discard() {
    try { await window.stonemarkDesktop.stopRecording(); } catch { /* 已停止时忽略 */ }
    current = { status: 'idle', flow: null, elapsedMs: 0 };
    syncClockBase(current);
    editableFlow = null;
    render();
  }
  async function save() {
    try {
      const flow = editableFlow || current.flow;
      if (!flow?.name?.trim()) { window.stonemarkReviewMessage?.('请填写流程名称后再保存。'); return; }
      const steps = (flow.steps || []).map((step) => {
        const clean = {
          kind: step.kind,
          pageId: step.pageId,
          stepId: step.stepId,
          offsetMs: Math.min(flow.durationMs ?? 0, Math.max(0, Number(step.offsetMs) || 0)),
        };
        if (step.target !== undefined) clean.target = step.target;
        if (step.value !== undefined) clean.value = step.kind === 'wait' ? String(step.value).trim() : String(step.value);
        if (step.expected !== undefined) clean.expected = step.expected;
        if (step.locator !== undefined) clean.locator = step.locator;
        if (step.evidenceIds !== undefined) clean.evidenceIds = step.evidenceIds;
        if (step.note !== undefined && String(step.note).trim()) clean.note = String(step.note).trim();
        return clean;
      });
      const payload = {
        flowId: flow.flowId,
        workspaceId: flow.workspaceId,
        name: flow.name.trim(),
        revisionId: flow.revisionId,
        entryPageId: flow.entryPageId,
        scenarioId: flow.scenarioId ?? null,
        viewport: flow.viewport,
        startMode: flow.startMode,
        reconstructible: Boolean(flow.reconstructible),
        status: 'saved',
        durationMs: Math.max(0, Number(flow.durationMs) || 0),
        steps,
      };
      const result = await window.stonemarkDesktop.saveRecordedFlow(payload, flow.version ?? null);
      if (!result) throw new Error('未确认');
      toast('流程已保存');
      window.stonemarkReviewMessage?.('流程已保存。');
      navigate('/flows');
    } catch {
      window.stonemarkReviewMessage?.('流程保存失败。影响：流程未出现在流程列表。下一步：检查步骤值与检查点填写后重试保存。');
    }
  }

  const clockInterval = setInterval(() => {
    if (current?.status === 'recording') updateTimerText();
  }, 250);
  clockInterval?.unref?.();

  render();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (!ctx.isCurrent?.()) { clearInterval(clockInterval); return; }
  await ensureCanvasBound();
  const initial = window.stonemarkDesktop?.recordingState?.();
  if (initial?.then) {
    void initial.then((value) => {
      if (ctx.isCurrent?.()) {
        current = value;
        syncClockBase(value);
        render();
        void ensureCanvasBound();
      }
    }).catch(() => { if (ctx.isCurrent?.()) render(); });
  }
  const onStageWheel = (event) => {
    const ctrlOrMeta = (event.ctrlKey || event.metaKey) && !event.altKey;
    const altOnly = event.altKey && !event.ctrlKey && !event.metaKey;
    if (!ctrlOrMeta && !altOnly) return;
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    event.preventDefault();
    void window.stonemarkDesktop?.zoomCanvasByWheel?.({
      deltaY: event.deltaY,
      deltaMode: typeof event.deltaMode === 'number' ? event.deltaMode : 0,
    })?.catch?.(() => undefined);
  };
  stage.addEventListener('wheel', onStageWheel, { passive: false });
  unsubscribe = window.stonemarkDesktop?.onRecordingState?.((value) => {
    current = value;
    syncClockBase(value);
    render();
  });
  ctx.cleanup?.(() => {
    clearInterval(clockInterval);
    stage.removeEventListener('wheel', onStageWheel);
    unsubscribe?.();
    void window.stonemarkViewBridge?.bindCanvas?.(null);
  });
}
