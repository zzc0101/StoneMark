import { h, button, card, empty, status, timeline } from '../ui/components.js';
import { navigate } from '../ui/router.js';
const labels = { saved: '已保存', draft: '草稿' }; const replayLabels = { passed: '通过', failed: '失败', stopped: '已停止', running: '回放中', paused: '已暂停' };
export async function mountFlows(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-flows-page' }); const head = h('header', { class: 'c-page-head' }, [h('div', { class: 'c-kicker', text: 'FLOWS / 流程与回放' }), h('h1', { text: '把一次操作存下来，随时重走一遍' }), h('p', { class: 'c-lead', text: '流程记录原型操作和检查点，回放会在独立会话中运行。' })]); head.append(h('div', { class: 'c-actions' }, [button('录制新流程', { onClick: () => navigate('/workbench/record') })])); page.append(head); const content = h('section', { class: 'c-flows-content' }); page.append(content); root.replaceChildren(page); let flows = []; let runs = []; let revisions = []; let selectedRevision = ''; let selected = null; let currentRun = null; const evidenceCache = new Map();
  try {
    const snap = window.stonemarkViewBridge?.snapshot?.() || {};
    if (snap.workspaceId && window.stonemarkDesktop?.revisionHistory) {
      const hist = await window.stonemarkDesktop.revisionHistory(snap.workspaceId, 0).catch(() => null);
      revisions = hist?.revisions || [];
      selectedRevision = snap.preview?.revisionId || hist?.latestRevisionId || revisions[0]?.revisionId || '';
    }
    let offset = 0; do { const result = await window.stonemarkDesktop.listRecordedFlows(offset); flows.push(...(result.items || [])); offset = result.nextOffset; } while (offset != null); const allRuns = []; for (const flow of flows) { let runOffset = 0; do { const result = await window.stonemarkDesktop.listReplayRuns(flow.flowId, runOffset); allRuns.push(...(result.items || [])); runOffset = result.nextOffset; } while (runOffset != null); } runs = allRuns; if (!ctx.isCurrent?.()) return; selected = flows[0] || null; render();
  } catch { content.append(h('p', { class: 'c-error', role: 'alert', text: '流程读取失败。请确认工作区服务可用后重试。' })); }
  function render() {
    content.replaceChildren();
    if (!flows.length) { content.append(empty('还没有已保存流程。先在工作台录制一条流程。', button('开始录制', { tone: 'primary', onClick: () => navigate('/workbench/record') }))); return; }
    const list = h('aside', { class: 'c-flow-list', 'aria-label': '流程列表' });
    for (const flow of flows) {
      const lastRun = runs.find((item) => item.flow.flowId === flow.flowId);
      const item = h('button', { class: `c-flow-item${selected?.flowId === flow.flowId ? ' c-on' : ''}`, type: 'button', 'aria-pressed': String(selected?.flowId === flow.flowId), onClick: () => { selected = flow; currentRun = null; render(); } });
      item.append(h('strong', { text: flow.name }), h('span', { class: 'c-muted', text: `${flow.steps.length} 步 · ${labels[flow.status] || '流程'}` }));
      item.append(lastRun ? status(replayLabels[lastRun.status] || '已运行', lastRun.status === 'failed' ? 'draft' : lastRun.status === 'passed' ? 'done' : 'ai') : h('span', { class: 'c-muted', text: '尚未回放' })); list.append(item);
    }
    const main = h('main', { class: 'c-flow-detail' });
    const activeRun = currentRun || runs.find((item) => item.flow.flowId === selected.flowId) || null;
    const revSelect = revisions.length
      ? h('select', { class: 'c-input', style: { width: 'auto' }, 'aria-label': '回放目标修订', onChange: (event) => { selectedRevision = event.target.value; } }, revisions.map((r) => h('option', { value: r.revisionId, text: `修订 ${r.revisionId}`, selected: r.revisionId === selectedRevision })))
      : null;
    const canReplay = Boolean(selected.reconstructible);
    const replay = button('重新回放', { tone: 'primary', disabled: !canReplay, title: canReplay ? '在独立会话中重新回放该流程' : '从当前现场补录的流程缺少可重建入口，需从入口开始录制才可自动回放', onClick: () => startReplay(selected, 'all') });
    const stepReplay = button('单步回放', { disabled: !canReplay, title: canReplay ? '逐步执行该流程' : '从当前现场补录的流程不支持自动回放', onClick: () => startReplay(selected, 'step') });
    const runReplay = button('继续运行', { onClick: () => controlReplay('run'), disabled: !currentRun || !['paused', 'running'].includes(currentRun.status) });
    const nextReplay = button('下一步', { onClick: () => controlReplay('step'), disabled: !currentRun || currentRun.mode !== 'step' || currentRun.status !== 'paused' });
    const stopReplay = button('停止回放', { onClick: () => controlReplay('stop'), disabled: !currentRun || !['paused', 'running'].includes(currentRun.status) });
    main.append(card(h('div', { class: 'c-flow-detail-head' }, [h('div', {}, [h('h2', { text: selected.name }), h('p', { class: 'c-muted', text: `${selected.steps.length} 个步骤 · ${selected.status === 'saved' ? '已保存' : '草稿'}${canReplay ? '' : ' · 现场补录（不可自动回放）'}` })]), h('span', { class: 'c-grow' }), revSelect, replay, stepReplay, runReplay, nextReplay, stopReplay]), { class: 'c-flow-card' }));
    const steps = h('ol', { class: 'c-step-list' });
    selected.steps.forEach((step, index) => {
      const result = activeRun?.results?.[index];
      const body = h('div', { class: 'c-grow' }, [
        h('strong', { text: describe(step) }),
        result ? h('span', { class: 'c-muted', text: ` · ${replayLabels[result.status] || '已执行'}` }) : h('span', { class: 'c-muted', text: ' · 待执行' }),
      ]);
      if (result?.status === 'failed') {
        body.append(h('p', { class: 'c-error', text: result.message || '这一步未通过。可以查看现场截图并重新回放。' }));
        if (result.evidenceId && activeRun?.runId && window.stonemarkDesktop?.getReplayEvidence) {
          const cacheKey = `${activeRun.runId}:${result.evidenceId}`;
          const previewHost = h('div');
          if (evidenceCache.has(cacheKey)) previewHost.append(h('img', { class: 'c-step-evidence', src: evidenceCache.get(cacheKey), alt: `第 ${index + 1} 步失败现场截图` }));
          const viewShot = button(evidenceCache.has(cacheKey) ? '收起失败截图' : '查看失败截图', { size: 'sm', onClick: async (event) => {
            if (previewHost.children.length) { previewHost.replaceChildren(); event.currentTarget.textContent = '查看失败截图'; return; }
            event.currentTarget.disabled = true;
            try {
              const dataUrl = evidenceCache.get(cacheKey) || await window.stonemarkDesktop.getReplayEvidence(activeRun.runId, result.evidenceId);
              if (dataUrl) {
                evidenceCache.set(cacheKey, dataUrl);
                previewHost.replaceChildren(h('img', { class: 'c-step-evidence', src: dataUrl, alt: `第 ${index + 1} 步失败现场截图` }));
                event.currentTarget.textContent = '收起失败截图';
              }
            } catch { window.stonemarkReviewMessage?.('失败截图读取失败，请重试。'); }
            finally { event.currentTarget.disabled = false; }
          } });
          body.append(viewShot, previewHost);
        }
      }
      const row = h('li', { class: result?.status === 'failed' ? 'c-step-fail' : '' }, [h('span', { class: 'c-step-no', text: String(index + 1) }), body]);
      steps.append(row);
    });
    main.append(card([h('h2', { text: '步骤' }), steps], { class: 'c-flow-card' }));
    const history = runs.filter((item) => item.flow.flowId === selected.flowId).map((item) => ({ time: new Date(item.updatedAt || item.startedAt).toLocaleString('zh-CN'), text: `${replayLabels[item.status] || '已运行'} · ${item.results.length} 步` }));
    main.append(card([h('h2', { text: '回放历史' }), history.length ? timeline(history) : h('p', { class: 'c-muted', text: '尚未回放过。' })], { class: 'c-flow-card' })); content.append(h('div', { class: 'c-flows-layout' }, [list, main]));
  }
  async function startReplay(flow, mode) { try { const snapshot = window.stonemarkViewBridge?.snapshot?.() || {}; const revisionId = selectedRevision || snapshot.preview?.revisionId || revisions[0]?.revisionId; if (!revisionId) throw new Error('当前没有可用修订'); currentRun = await window.stonemarkDesktop.startReplay({ flowId: flow.flowId, revisionId, mode, variables: {} }); if (currentRun?.runId) runs = [currentRun, ...runs.filter((item) => item.runId !== currentRun.runId)]; render(); } catch { window.stonemarkReviewMessage?.(flow?.reconstructible === false ? '该流程从当前现场补录，缺少可重建入口，不能自动回放。' : '无法开始回放。影响：没有创建独立回放会话。下一步：先打开项目画布并重试。'); } }
  async function controlReplay(action) { try { currentRun = action === 'step' ? await window.stonemarkDesktop.stepReplay() : action === 'run' ? await window.stonemarkDesktop.runReplay() : await window.stonemarkDesktop.stopReplay(); render(); } catch (error) { window.stonemarkReviewMessage?.('回放操作未完成。影响：当前回放状态未改变。下一步：稍后重试或停止回放。'); } }
  const unsub = window.stonemarkDesktop?.onReplayState?.((run) => {
    currentRun = run;
    if (run?.runId) runs = [run, ...runs.filter((item) => item.runId !== run.runId)];
    if (ctx.isCurrent?.()) render();
  }); ctx.cleanup?.(() => unsub?.());
}
function describe(step) { return ({ navigate: '页面跳转', click: '点击页面元素', fill: '填写输入内容', select: '选择一个选项', scroll: '滚动页面', wait: '等待页面变化', check: '检查页面状态' })[step.kind] || '页面操作'; }
