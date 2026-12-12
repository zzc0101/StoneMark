import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { loadIssue } from './issue-data.js';
import { pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

export async function mountCompare(root, params, ctx) {
  const reviewId = params.id || ctx.search.get('review') || '';
  const batchId = ctx.search.get('batch') || undefined;
  const requestedRevision = ctx.search.get('revision') || '';
  const host = h('div', { class: 'c-issues' });
  root.replaceChildren(host);
  const emptyView = (title, message) => [h('header', { class: 'c-page-head' }, [h('div', { class: 'c-kicker', text: 'ISSUES / 验收对比' }), h('h1', { text: title }), h('p', { class: 'c-lead', text: '验收对比需要一个有效的问题和修订。' })]), h('div', { class: 'c-empty c-error-card', role: 'status' }, [h('b', { text: title }), h('span', { text: message }), h('button', { class: 'c-btn c-primary', type: 'button', text: '返回看板', onclick: () => navigate('/board') })])];
  host.append(h('div', { class: 'c-empty c-loading-card' }, [h('b', { text: '准备验收对比' }), h('span', { text: '正在准备原始现场与修订画面。' })]));
  if (!reviewId || reviewId === 'missing') {
    host.replaceChildren(...emptyView('验收对比暂不可用', '影响：没有可用的问题和修订。下一步：返回看板选择一条真实问题。'));
    return;
  }

  try {
    const context = await loadIssue(reviewId, batchId);
    if (!ctx.isCurrent() || ctx.signal.aborted) return;
    const issue = context.item;
    const revisionId = requestedRevision || context.reviewRevisionId || context.targetRevisionId;
    const expectedBatchId = context.batchId ?? issue?.batchId ?? null;
    const catalog = window.stonemarkViewBridge?.snapshot?.().index || {};
    const pageName = pageLabel(context.sourceDraft.relocation?.path || context.sourceDraft.evidence?.path, catalog);
    host.replaceChildren();
    host.append(
      h('header', { class: 'c-page-head c-action-head' }, [
        h('div', { class: 'c-kicker', text: 'ISSUES / 验收对比' }),
        h('h1', { text: context.sourceDraft.fields.expected }),
        h('p', { class: 'c-lead', text: `${pageName} · ${scenarioLabel(scenarioValue(context.sourceDraft.evidence), catalog)} · 对比提出问题时的现场与所选修订。` }),
      ]),
    );
    const headingActions = h('div', { class: 'c-actions' });
    host.querySelector('.c-page-head').append(headingActions);

    const message = h('p', { class: 'c-error', role: 'status', hidden: true });
    const tools = h('div', { class: 'c-compare-tools' });
    const splitButton = h('button', { type: 'button', text: '并排对比', 'aria-pressed': 'true', onclick: () => setOverlay(false) });
    const overlayButton = h('button', { type: 'button', text: '叠加对比', 'aria-pressed': 'false', onclick: () => setOverlay(true) });
    const modeToggle = h('div', { class: 'c-viewseg', role: 'group', 'aria-label': '对比方式' }, [splitButton, overlayButton]);
    const opacity = h('input', { type: 'range', min: '0.1', max: '0.9', step: '0.05', value: '0.5', 'aria-label': '调整叠加透明度', oninput: event => { if (afterImage) afterImage.style.opacity = event.target.value; } });
    const overlayControl = h('label', { class: 'c-overlay-control', hidden: true }, ['叠加透明度', opacity]);
    tools.append(modeToggle, overlayControl);
    const grid = h('div', { class: 'c-compare-grid' });
    const beforePanel = h('section', { class: 'c-compare-panel' });
    const afterPanel = h('section', { class: 'c-compare-panel' });
    const beforeImages = h('div', { class: 'c-compare-images' });
    const afterImages = h('div', { class: 'c-compare-images' });
    beforePanel.append(h('h2', { text: '提出问题时' }), beforeImages);
    afterPanel.append(h('h2', { text: '选定修订' }), afterImages);
    grid.append(beforePanel, afterPanel);
    host.append(tools, grid, message);
    if (context.evidence) beforeImages.append(h('img', { src: context.evidence, alt: '提出问题时的现场截图' }));
    else beforeImages.append(h('p', { class: 'c-muted', text: '没有可显示的原始现场截图。' }));

    let afterImage = null;
    try {
      const capture = await window.stonemarkDesktop.captureComparison({ reviewId, batchId: expectedBatchId, revisionId });
      if (!ctx.isCurrent() || ctx.signal.aborted) return;
      if (capture?.revisionId && capture.revisionId !== revisionId) {
        afterImages.append(h('p', { class: 'c-muted', text: '该修订没有可显示的画面。' }));
      } else if (capture?.imageDataUrl) {
        afterImage = h('img', { src: capture.imageDataUrl, alt: '指定修订在同一页面场景中的初始画面', 'data-revision-id': capture.revisionId || revisionId });
        afterImages.append(afterImage);
      } else afterImages.append(h('p', { class: 'c-muted', text: '该修订没有可显示的画面。' }));
    } catch {
      afterImages.append(h('p', { class: 'c-muted', text: '该修订没有可显示的画面。' }));
    }

    function setOverlay(enabled) {
      grid.classList.toggle('c-overlay', enabled);
      afterPanel.hidden = enabled;
      splitButton.setAttribute('aria-pressed', String(!enabled));
      overlayButton.setAttribute('aria-pressed', String(enabled));
      overlayControl.hidden = !enabled;
      if (!afterImage) return;
      if (enabled) beforeImages.append(afterImage);
      else afterImages.append(afterImage);
      afterImage.style.opacity = enabled ? opacity.value : '1';
    }

    const diffPanel = h('section', { class: 'c-diff' });
    diffPanel.append(h('h2', { text: '文件变化' }));
    host.append(diffPanel);
    void renderChanges(0);

    const reason = h('textarea', { class: 'c-input', rows: 2, placeholder: '请填写退回原因…', 'aria-label': '退回原因', hidden: true });
    const actions = h('div', { class: 'c-actions' });
    const returnButton = h('button', { class: 'c-btn', type: 'button', text: '退回修改', onclick: () => {
      if (reason.hidden) { reason.hidden = false; reason.focus(); message.textContent = '请填写退回原因后再次点击“退回修改”。'; message.hidden = false; return; }
      void decide('return');
    } });
    const passButton = h('button', { class: 'c-btn c-primary', type: 'button', text: '验收通过', onclick: () => void decide('pass') });
    const backButton = h('button', { class: 'c-btn', type: 'button', text: '返回问题详情', onclick: () => navigate(`/issues/${encodeURIComponent(reviewId)}${expectedBatchId ? `?batch=${encodeURIComponent(expectedBatchId)}` : ''}`) });
    actions.append(backButton);
    if (issue?.status === 'readyForReview' && revisionId) headingActions.append(reason, returnButton, passButton);
    host.append(actions);

    async function decide(decision) {
      const note = decision === 'return' ? reason.value.trim() : '人工验收通过';
      if (decision === 'return' && !note) { reason.focus(); message.textContent = '退回前请填写原因。'; message.hidden = false; return; }
      returnButton.disabled = true;
      passButton.disabled = true;
      try {
        await window.stonemarkDesktop.decideFeedbackIssue(reviewId, revisionId, decision, note, expectedBatchId);
        if (ctx.isCurrent()) navigate(`/board?passed=${encodeURIComponent(reviewId)}`);
      } catch {
        returnButton.disabled = false;
        passButton.disabled = false;
        message.textContent = '验收操作未能保存，请刷新后重试。';
        message.hidden = false;
      }
    }

    async function renderChanges(offset) {
      try {
        const page = await window.stonemarkDesktop.revisionChanges(context.workspaceId, revisionId, context.evidenceRevisionId, offset);
        if (!ctx.isCurrent() || ctx.signal.aborted) return;
        for (const change of page.changes || []) {
          const fileName = String(change.path || '').split('/').filter(Boolean).pop() || '页面文件';
          diffPanel.append(h('p', { text: `${fileName} · ${change.kind === 'added' ? '新增' : change.kind === 'deleted' ? '删除' : '修改'}` }));
        }
        if (offset === 0 && !page.changes?.length) diffPanel.append(h('p', { class: 'c-muted', text: '没有可展示的文件变化。' }));
        if (page.nextOffset !== null && page.nextOffset !== undefined && page.nextOffset > offset) {
          diffPanel.append(h('button', { class: 'c-btn', type: 'button', text: '加载更多变化', onclick: () => void renderChanges(page.nextOffset) }));
        }
      } catch {
        diffPanel.append(h('p', { class: 'c-muted', text: '当前无法读取文件变化。' }));
      }
    }
  } catch {
    if (ctx.isCurrent()) host.replaceChildren(...emptyView('验收对比读取失败', '影响：原始现场或修订画面暂时不可用。下一步：返回看板重试。'));
  }
}
