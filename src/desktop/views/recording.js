import { h, button, card, empty, status, promptDialog } from '../ui/components.js';
import { navigate } from '../ui/router.js';
const stateText = { idle: '未开始', recording: '录制中', paused: '已暂停', stopping: '正在结束', error: '录制出错' };
export async function mountRecording(root, params = {}, ctx = {}) {
  await window.stonemarkDesktop?.setProductSurface?.('workbench');
  if (!ctx.isCurrent?.()) return;
  const page = h('div', { class: 'c-recording-page c-recording-workbench' });
  const head = h('header', { class: 'c-page-head c-recording-head' }, [
    h('div', { class: 'c-kicker', text: 'WORKBENCH / 录制流程' }),
    h('h1', { text: '录制一条可回放流程' }),
    h('p', { class: 'c-lead', text: '在上方原型画布中操作，录制只保存原型操作和检查点。真实输入会以示例值代替。' }),
  ]);
  const stage = h('section', { class: 'c-stage c-recording-stage' }, h('div', { class: 'c-canvas' }, h('div', { class: 'c-artboard c-product-canvas', id: 'c-record-canvas' })));
  const content = h('section', { class: 'c-recording-content c-recording-dock' });
  page.append(head, stage, content);
  root.replaceChildren(page);
  const canvasSlot = stage.querySelector('#c-record-canvas');
  let current = null;
  let editableFlow = null;
  let unsubscribe = null;
  const hasWorkspace = () => {
    const snap = window.stonemarkViewBridge?.snapshot?.();
    return Boolean(snap?.context?.kind === 'workspace' && snap?.workspaceId);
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
  const render = () => {
    syncEditable();
    content.replaceChildren();
    const state = current?.status || 'idle';
    const stepCount = editableFlow ? editableFlow.steps.length : (current?.flow?.steps?.length || 0);
    const bar = h('div', { class: 'c-recording-bar' }, [
      status(stateText[state] || '未开始', state === 'recording' ? 'ai' : state === 'error' ? 'draft' : 'done'),
      h('span', { class: 'c-muted', text: stepCount ? `${stepCount} 个步骤` : '尚未记录步骤' }),
      h('span', { class: 'c-grow' }),
    ]);
    if (!hasWorkspace()) {
      stage.hidden = true;
      void window.stonemarkViewBridge?.bindCanvas?.(null);
      content.append(bar, empty('请先打开一个已登记项目的工作区，再开始录制流程。', button('打开项目', { tone: 'primary', onClick: () => navigate('/import') })));
      return;
    }
    stage.hidden = false;
    if (state === 'idle' || !current) {
      bar.append(button('从入口开始录制', { tone: 'primary', onClick: () => start('entry') }), button('从当前页面开始', { onClick: () => start('current') }), button('返回工作台', { onClick: () => navigate('/workbench') }));
      content.append(h('div', { class: 'c-recording-dock-card' }, [bar, h('p', { class: 'c-muted c-recording-hint', text: '点击“从入口开始录制”或“从当前页面开始”后，直接在上方画布里操作即可自动采集步骤。' })]));
      return;
    }
    if (state === 'recording' || state === 'paused' || state === 'stopping') {
      bar.append(
        state === 'recording' ? button('暂停', { onClick: pause }) : button('继续录制', { tone: 'primary', onClick: resume }),
        button('结束并保存', { tone: 'primary', onClick: stop }),
        button('放弃', { onClick: discard }),
      );
      const steps = current.flow?.steps || [];
      content.append(bar, card([
        h('h2', { text: '已记录的步骤' }),
        steps.length
          ? h('ol', { class: 'c-recording-timeline' }, steps.map((step) => h('li', {}, [h('strong', { text: describe(step) }), h('span', { class: 'c-muted', text: step.kind === 'fill' ? '使用示例值' : '已记录' })])))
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
            placeholder: step.kind === 'wait' ? '等待毫秒数（0-30000）' : '示例值',
            'aria-label': `第 ${index + 1} 步值`,
            onInput: (event) => { step.value = event.target.value; },
          })
          : step.kind === 'check'
            ? h('input', {
              class: 'c-input c-recording-step-input',
              type: 'text',
              value: step.expected?.text || '',
              placeholder: '期望出现的文字',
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
        const removeBtn = button('删除', { size: 'sm', onClick: () => {
          editableFlow.steps.splice(index, 1);
          render();
        } });
        stepList.append(h('li', { class: 'c-recording-edit-row' }, [
          h('strong', { text: `${index + 1}. ${describe(step)}` }),
          valueControl,
          noteControl,
          removeBtn,
        ]));
      });
      if (!editableFlow.steps.length) stepList.append(h('li', { class: 'c-muted', text: '当前没有步骤，请添加检查点或重新录制。' }));
      editorBody.push(stepList);
    }

    const addCheckpointBtn = editableFlow ? button('＋ 添加检查点', { size: 'sm', onClick: async () => {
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
      editableFlow ? button('保存流程', { tone: 'primary', disabled: !editableFlow.steps.length, onClick: save }) : null,
      addCheckpointBtn,
      button('重新录制', { onClick: () => { current = { status: 'idle', flow: null }; editableFlow = null; render(); } }),
      button('返回流程页', { onClick: () => navigate('/flows') }),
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
      render();
    } catch {
      current = { status: 'error', flow: null, error: '服务未完成录制请求' };
      window.stonemarkReviewMessage?.('无法开始录制。影响：没有创建录制会话。下一步：确认项目预览已加载后重试。');
      render();
    }
  }
  async function call(action) { try { current = await action(); render(); } catch { current = { ...(current || {}), status: 'error', error: '服务未完成录制请求' }; window.stonemarkReviewMessage?.('录制操作未完成。影响：步骤仍停留在当前会话。下一步：重试或结束录制保存已有步骤。'); render(); } }
  const pause = () => call(() => window.stonemarkDesktop.pauseRecording());
  const resume = () => call(() => window.stonemarkDesktop.resumeRecording());
  const stop = () => call(() => window.stonemarkDesktop.stopRecording());
  async function discard() {
    try { await window.stonemarkDesktop.stopRecording(); } catch { /* 已停止时忽略 */ }
    current = { status: 'idle', flow: null };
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
      window.stonemarkReviewMessage?.('流程已保存。');
      navigate('/flows');
    } catch {
      window.stonemarkReviewMessage?.('流程保存失败。影响：流程未出现在流程列表。下一步：检查步骤值与检查点填写后重试保存。');
    }
  }
  render();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (!ctx.isCurrent?.()) return;
  await ensureCanvasBound();
  const initial = window.stonemarkDesktop?.recordingState?.();
  if (initial?.then) void initial.then((value) => { if (ctx.isCurrent?.()) { current = value; render(); void ensureCanvasBound(); } }).catch(() => { if (ctx.isCurrent?.()) render(); });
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
  unsubscribe = window.stonemarkDesktop?.onRecordingState?.((value) => { current = value; render(); });
  ctx.cleanup?.(() => { stage.removeEventListener('wheel', onStageWheel); unsubscribe?.(); void window.stonemarkViewBridge?.bindCanvas?.(null); });
}
function describe(step) { return ({ navigate: '页面跳转', click: '点击页面元素', fill: '填写输入内容', select: '选择一个选项', scroll: '滚动页面', wait: '等待页面变化', check: '检查页面状态' })[step.kind] || '页面操作'; }
