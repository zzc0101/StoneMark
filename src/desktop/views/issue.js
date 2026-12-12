import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { confirmDeleteDrafts, formatDeleteDraftsToast, toast } from '../ui/components.js';
import { cleanHistoryText, loadIssue, safeDate, shortHistoryMessage, statusText } from './issue-data.js';
import { pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

export async function mountIssue(root, params, ctx) {
  const reviewId = params.id;
  const batchId = ctx.search.get('batch') || undefined;
  const host = h('div', { class: 'c-issues' });
  root.replaceChildren(host);
  const emptyView = (title, message) => [h('header', { class: 'c-page-head' }, [h('div', { class: 'c-kicker', text: 'ISSUES / 问题详情' }), h('h1', { text: title }), h('p', { class: 'c-lead', text: '问题详情需要一个有效的问题记录。' })]), h('div', { class: 'c-empty c-error-card', role: 'status' }, [h('b', { text: title }), h('span', { text: message }), h('button', { class: 'c-btn c-primary', type: 'button', text: '返回看板', onclick: () => navigate('/board') })])];
  host.append(h('div', { class: 'c-empty c-loading-card' }, [h('b', { text: '准备问题详情' }), h('span', { text: '正在准备问题证据与处理过程。' })]));
  if (!reviewId || reviewId === 'missing') {
    host.replaceChildren(...emptyView('问题详情暂不可用', '影响：找不到对应的问题证据。下一步：返回看板选择一条真实问题。'));
    return;
  }

  try {
    const context = await loadIssue(reviewId, batchId);
    if (!ctx.isCurrent() || ctx.signal.aborted) return;
    const source = context.sourceDraft;
    const issue = context.item;
    const status = issue?.status || context.status;
    const revisionId = context.reviewRevisionId || issue?.reviewRevisionId;
    const expectedBatchId = context.batchId ?? issue?.batchId ?? null;
    host.replaceChildren();

    const catalog = window.stonemarkViewBridge?.snapshot?.().index || {};
    const pageName = pageLabel(source.relocation?.path || source.evidence?.path, catalog);
    const heading = h('header', { class: 'c-page-head c-action-head' }, [
      h('div', { class: 'c-kicker', text: `ISSUES / ${statusText[status] || '问题详情'}` }),
      h('h1', { text: source.fields.expected }),
      h('p', { class: 'c-lead', text: pageName }),
    ]);
    const headActions = h('div', { class: 'c-actions' });
    heading.append(headActions);
    host.append(heading);

    const layout = h('div', { class: 'c-detail' });
    const main = h('div', { class: 'c-main' });
    const side = h('aside', { class: 'c-side' });
    layout.append(main, side);
    host.append(layout);

    const detail = h('section', { class: 'c-card c-pad' });
    detail.append(
      h('h2', { text: '问题说明' }),
      h('h3', { text: '期望' }),
      h('p', { text: source.fields.expected }),
      h('h3', { text: '原来' }),
      h('p', { text: source.fields.actual || '未提供' }),
      h('h3', { text: '复现过程' }),
      h('p', { text: source.fields.reproduction || '未提供' }),
    );
    if (context.evidence) detail.append(h('img', { class: 'c-th-image', src: context.evidence, alt: '提出问题时的现场截图' }));
    main.append(detail);

    const report = h('section', { class: 'c-card c-pad' });
    report.append(h('h2', { text: '修改说明' }));
    report.append(h('p', { text: issue?.report?.note || '暂无处理说明。' }));
    main.append(report);

    const commentCard = h('section', { class: 'c-card c-pad' });
    commentCard.append(h('h2', { text: '评论与补充说明' }));
    const comments = (context.history || []).filter((entry) => entry.kind === 'comment');
    if (comments.length) {
      for (const entry of comments) {
        commentCard.append(h('div', { class: 'c-rstep' }, [h('span', { class: 'c-muted', text: safeDate(entry.at) }), h('span', { text: entry.message || '补充说明' })]));
      }
    } else {
      commentCard.append(h('p', { class: 'c-muted', text: '暂无评论，可补充复验上下文或说明。' }));
    }
    const commentInput = h('textarea', { class: 'c-input', rows: 2, placeholder: '添加评论或补充说明…', 'aria-label': '添加评论' });
    const commentSubmit = h('button', { class: 'c-btn c-sm', type: 'button', text: '发布评论', onclick: async () => {
      const text = commentInput.value.trim();
      if (!text) { commentInput.focus(); return; }
      commentSubmit.disabled = true;
      try {
        await window.stonemarkDesktop.commentFeedbackIssue(reviewId, text);
        if (ctx.isCurrent()) void mountIssue(root, params, ctx);
      } catch {
        commentSubmit.disabled = false;
        showError('评论保存失败，请重试。');
      }
    } });
    commentCard.append(commentInput, h('div', { class: 'c-actions' }, [commentSubmit]));
    main.append(commentCard);

    if (['waitingRevision', 'continuable'].includes(status)) {
      const linkCard = h('section', { class: 'c-card c-pad' });
      linkCard.append(h('h2', { text: '人工关联修订' }), h('p', { class: 'c-muted', text: '手工修改或外部修订完成后，可将本问题关联到指定修订进入待验收。' }));
      const revSelect = h('select', { class: 'c-input', 'aria-label': '选择修订' });
      const revReason = h('input', { class: 'c-input', type: 'text', placeholder: '关联说明（例如：已手工修改完成）', value: '人工确认修改并关联修订' });
      const linkBtn = h('button', { class: 'c-btn c-primary c-sm', type: 'button', text: '关联到所选修订', disabled: true, onclick: async () => {
        const note = revReason.value.trim();
        if (!revSelect.value || !note) return;
        linkBtn.disabled = true;
        try {
          await window.stonemarkDesktop.resolveFeedbackIssue(reviewId, revSelect.value, note, expectedBatchId);
          if (ctx.isCurrent()) void mountIssue(root, params, ctx);
        } catch {
          linkBtn.disabled = false;
          showError('关联修订失败，请确认修订仍可用后重试。');
        }
      } });
      linkCard.append(revSelect, revReason, h('div', { class: 'c-actions' }, [linkBtn]));
      main.append(linkCard);
      void window.stonemarkDesktop?.revisionHistory?.(context.workspaceId, 0).then((hist) => {
        if (!ctx.isCurrent()) return;
        const baseRev = issue?.baseRevisionId || source.evidence?.revisionId || '';
        const revNum = (value) => /^R(\d+)$/.test(String(value || '')) ? Number(String(value).slice(1)) : 0;
        const minNum = revNum(baseRev);
        const allRevs = hist?.revisions || [];
        const eligible = minNum > 0 ? allRevs.filter((r) => revNum(r.revisionId) >= minNum) : allRevs;
        const revs = eligible.length ? eligible : allRevs;
        revSelect.replaceChildren(...revs.map((r) => h('option', { value: r.revisionId, text: r.revisionId })));
        if (revs.length) {
          revSelect.value = revs.some((r) => r.revisionId === hist.latestRevisionId) ? hist.latestRevisionId : revs[0].revisionId;
          linkBtn.disabled = false;
        }
      }).catch(() => undefined);
    }

    const historyPanel = h('section', { class: 'c-card c-pad' });
    historyPanel.append(h('h2', { text: '处理过程' }));
    for (const entry of context.history || []) {
      const label = shortHistoryMessage(entry.kind);
      const cleaned = cleanHistoryText(entry.message || '');
      const text = cleaned && cleaned !== label ? `${label}：${cleaned}` : label;
      historyPanel.append(h('div', { class: 'c-rstep' }, [
        h('span', { class: 'c-muted', text: safeDate(entry.at) }),
        h('span', { text }),
      ]));
    }
    side.append(historyPanel);

    const position = h('section', { class: 'c-card c-pad' });
    position.append(h('h2', { text: '位置与场景' }), h('p', { text: pageName }), h('p', { class: 'c-muted', text: scenarioLabel(scenarioValue(source.evidence), catalog) }));
    if (source.evidence.viewport) {
      const vp = source.evidence.viewport;
      const vpKind = vp.width <= 480 ? '手机视口' : vp.width >= 1200 ? '桌面视口' : '自定义视口';
      position.append(h('p', { class: 'c-muted', text: `${vpKind} · ${vp.width} × ${vp.height}` }));
    }
    side.append(position);

    const actions = h('div', { class: 'c-actions' });
    host.append(actions);
    actions.append(h('button', { class: 'c-btn', type: 'button', text: '打开问题所在页面', onclick: async () => {
      try {
        await window.stonemarkDesktop.openVerificationRevision({ reviewId, batchId: expectedBatchId, revisionId: revisionId || context.targetRevisionId });
        if (ctx.isCurrent()) navigate('/workbench');
      } catch {
        showError('无法打开该问题所在页面。');
      }
    } }));

    if (status === 'draft' || status === 'needsRelocation') {
      actions.append(h('button', { class: 'c-btn', type: 'button', text: '重新定位', onclick: async () => {
        try {
          if (status === 'needsRelocation') await window.stonemarkDesktop.openVerificationRevision({ reviewId, batchId: expectedBatchId, revisionId: context.targetRevisionId });
          navigate(`/workbench/annotate?relocate=${encodeURIComponent(reviewId)}`);
        } catch {
          showError('无法打开重新定位工作台。');
        }
      } }));
    }

    if (status === 'draft') {
      const deleteDraftBtn = h('button', {
        class: 'c-btn c-danger-subtle',
        type: 'button',
        text: '删除草稿',
        dataset: { issueDeleteDraft: reviewId },
        onclick: async (event) => {
          const trigger = event.currentTarget;
          const confirmed = await confirmDeleteDrafts({ count: 1, trigger });
          if (!confirmed || !ctx.isCurrent()) return;
          deleteDraftBtn.disabled = true;
          try {
            const res = await window.stonemarkDesktop.deleteReviewDrafts({ reviewIds: [reviewId] });
            const deletedIds = res?.deletedIds || [];
            const skippedIds = res?.skippedIds || [];
            if (!ctx.isCurrent()) return;
            window.dispatchEvent(new Event('stonemark:issues-updated'));
            await window.stonemarkReview?.refresh?.();
            toast(formatDeleteDraftsToast(deletedIds.length, skippedIds.length));
            if (deletedIds.length > 0) navigate('/board');
            else deleteDraftBtn.disabled = false;
          } catch {
            deleteDraftBtn.disabled = false;
            showError('删除草稿失败，请稍后重试。');
            toast('删除草稿失败，请稍后重试。', { tone: 'error' });
          }
        },
      });
      headActions.append(deleteDraftBtn);
    }

    if (status === 'readyForReview' && revisionId) {
      const reason = h('textarea', { class: 'c-input', rows: 2, placeholder: '请填写退回原因…', 'aria-label': '退回原因', hidden: true });
      const reject = h('button', { class: 'c-btn', type: 'button', text: '退回修改', onclick: async () => {
        if (reason.hidden) { reason.hidden = false; reason.focus(); showError('请填写退回原因后再次点击“退回修改”。'); return; }
        if (!reason.value.trim()) { reason.focus(); showError('退回前请填写原因。'); return; }
        await decide('return', reason.value.trim(), reject, approve);
      } });
      const approve = h('button', { class: 'c-btn c-primary', type: 'button', text: '验收通过', onclick: () => void decide('pass', '人工验收通过', approve, reject) });
      headActions.append(reason, reject, approve);
    }

    if (revisionId) actions.append(h('button', { class: 'c-btn', type: 'button', text: '验收对比', onclick: () => navigate(`/compare?review=${encodeURIComponent(reviewId)}&batch=${encodeURIComponent(expectedBatchId || '')}&revision=${encodeURIComponent(revisionId)}`) }));

    async function decide(decision, note, activeButton, otherButton) {
      activeButton.disabled = true;
      otherButton.disabled = true;
      try {
        await window.stonemarkDesktop.decideFeedbackIssue(reviewId, revisionId, decision, note, expectedBatchId);
        if (ctx.isCurrent()) navigate(`/board?passed=${encodeURIComponent(reviewId)}`);
      } catch {
        activeButton.disabled = false;
        otherButton.disabled = false;
        showError(decision === 'pass' ? '验收未能保存，请刷新后重试。' : '退回未能保存，请重试。');
      }
    }

    function showError(message) {
      let error = host.querySelector('[role="status"]');
      if (!error) { error = h('p', { class: 'c-error', role: 'status' }); host.append(error); }
      error.textContent = message;
    }
  } catch {
    if (ctx.isCurrent()) host.replaceChildren(...emptyView('问题详情读取失败', '影响：问题证据和处理过程暂时不可用。下一步：返回看板重试。'));
  }
}
