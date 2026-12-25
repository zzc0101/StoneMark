import { h } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { confirmDeleteDrafts, formatDeleteDraftsToast, priority, status as statusBadge, toast, enhanceSelect } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { cleanHistoryText, loadIssue, safeDate, shortHistoryMessage, statusText } from './issue-data.js';
import { formatRevisionLabel, pageLabel, scenarioLabel, scenarioValue } from '../ui/labels.js';

function statusToneFor(state) {
  if (state === 'passed') return 'done';
  if (state === 'readyForReview') return 'review';
  if (['unclaimed', 'processing', 'waitingRevision'].includes(state)) return 'ai';
  return 'draft';
}

const SEVERITY_OPTIONS = [
  ['blocking', '阻塞（高）'],
  ['high', '高优先级'],
  ['normal', '中优先级'],
  ['low', '低优先级'],
];

function severityBadgeInfo(severity) {
  if (severity === 'blocking') return ['阻塞', 'high'];
  if (severity === 'high') return ['高', 'high'];
  if (severity === 'low') return ['低', 'low'];
  return ['中', 'medium'];
}

function isMacPlatform() {
  const plat = window.stonemarkDesktop?.platform || navigator?.platform || '';
  return /mac|darwin/i.test(String(plat));
}

export async function mountIssue(root, params, ctx) {
  const reviewId = params.id;
  const batchId = ctx.search.get('batch') || undefined;
  const host = h('div', { class: 'c-issues' });
  root.replaceChildren(host);
  const cleanupDropdowns = [];
  ctx.cleanup?.(() => {
    for (const dd of cleanupDropdowns) dd?.destroy?.();
    cleanupDropdowns.length = 0;
  });
  const emptyView = (title, message) => [
    h('header', { class: 'c-page-head' }, [
      h('h1', { text: title }),
      h('p', { class: 'c-lead', text: '问题详情需要一个有效的问题记录。' }),
    ]),
    h('div', { class: 'c-empty c-error-card', role: 'status' }, [
      h('b', { text: title }),
      h('span', { text: message }),
      h('button', { class: 'c-btn c-primary', type: 'button', onclick: () => navigate('/board') }, [
        iconEl('arrow-left'),
        h('span', { text: '返回看板' }),
      ]),
    ]),
  ];
  host.append(h('div', { class: 'c-empty c-loading-card' }, [
    h('b', { text: '准备问题详情' }),
    h('span', { text: '正在准备问题证据与处理过程。' }),
  ]));
  if (!reviewId || reviewId === 'missing') {
    host.replaceChildren(...emptyView('问题详情暂不可用', '影响：找不到对应的问题证据。下一步：返回看板选择一条真实问题。'));
    return;
  }

  try {
    const context = await loadIssue(reviewId, batchId);
    if (!ctx.isCurrent() || ctx.signal.aborted) return;
    const source = context.sourceDraft;
    const issue = context.item;
    let currentStatus = issue?.status || context.status;
    let currentRevisionId = context.reviewRevisionId || issue?.reviewRevisionId || '';
    const expectedBatchId = context.batchId ?? issue?.batchId ?? null;
    const draftFields = {
      expected: String(source.fields?.expected || ''),
      actual: String(source.fields?.actual || ''),
      reproduction: String(source.fields?.reproduction || ''),
      severity: ['low', 'normal', 'high', 'blocking'].includes(source.fields?.severity) ? source.fields.severity : 'normal',
    };
    host.replaceChildren();

    const catalog = window.stonemarkViewBridge?.snapshot?.().index || {};
    const pageName = pageLabel(source.relocation?.path || source.evidence?.path, catalog);

    const statusBadgeSlot = h('span', { class: 'c-issue-status-slot', dataset: { issueStatusBadge: '' } }, [
      statusBadge(statusText[currentStatus] || '待处理', statusToneFor(currentStatus)),
    ]);
    const titleEl = h('h1', { text: draftFields.expected });
    const revTagEl = h('span', {
      class: 'c-issue-rev-tag',
      dataset: { issueRevisionTag: '' },
      hidden: !currentRevisionId,
      text: currentRevisionId ? formatRevisionLabel(currentRevisionId) : '',
    });
    const leadEl = h('p', { class: 'c-lead c-issue-lead-row' }, [
      statusBadgeSlot,
      h('span', { text: pageName }),
      revTagEl,
    ]);
    const headActions = h('div', { class: 'c-actions' });
    const heading = h('header', { class: 'c-page-head c-action-head' }, [titleEl, leadEl, headActions]);
    host.append(heading);

    const layout = h('div', { class: 'c-detail' });
    const main = h('div', { class: 'c-main' });
    const side = h('aside', { class: 'c-side' });
    layout.append(main, side);
    host.append(layout);

    // 1. 问题说明卡 + 草稿态就地内联编辑
    const detail = h('section', { class: 'c-card c-pad c-issue-detail-card' });
    const detailReadEl = h('div', { class: 'c-issue-detail-read' });
    const expectedDisplayEl = h('p', { text: draftFields.expected });
    const actualDisplayEl = h('p', { text: draftFields.actual || '未提供' });
    const reproDisplayEl = h('p', { text: draftFields.reproduction || '未提供' });
    const severityBadgeSlot = h('span', { class: 'c-issue-severity-slot' });
    const syncSeverityBadge = () => {
      const [label, level] = severityBadgeInfo(draftFields.severity);
      severityBadgeSlot.replaceChildren(priority(label, level));
    };
    syncSeverityBadge();

    detailReadEl.append(
      h('h3', { text: '期望' }),
      expectedDisplayEl,
      h('h3', { text: '原来' }),
      actualDisplayEl,
      h('h3', { text: '复现过程' }),
      reproDisplayEl,
    );

    let editToggleBtn = null;
    let detailEditEl = null;
    let isEditingDraft = false;

    const detailHead = h('div', { class: 'c-section-title' }, [
      h('div', { class: 'c-issue-detail-title' }, [h('h2', { text: '问题说明' }), severityBadgeSlot]),
    ]);

    if (currentStatus === 'draft') {
      const expectedInput = h('input', {
        class: 'c-input',
        type: 'text',
        value: draftFields.expected,
        placeholder: '输入问题标题或期望结果（必填）',
        'aria-label': '标题与期望结果',
        dataset: { issueEditExpected: '' },
      });
      const actualInput = h('textarea', {
        class: 'c-input',
        rows: 2,
        value: draftFields.actual,
        placeholder: '当前页面表现（可选）',
        'aria-label': '原来表现',
        dataset: { issueEditActual: '' },
      });
      const reproInput = h('textarea', {
        class: 'c-input',
        rows: 3,
        value: draftFields.reproduction,
        placeholder: '复现步骤或补充说明（可选）',
        'aria-label': '补充说明与复现过程',
        dataset: { issueEditReproduction: '' },
      });
      const severitySelect = h('select', {
        class: 'c-input',
        'aria-label': '优先级',
        dataset: { issueEditSeverity: '' },
      }, SEVERITY_OPTIONS.map(([val, label]) => h('option', {
        value: val,
        text: label,
        selected: val === draftFields.severity,
      })));
      severitySelect.value = draftFields.severity;
      const severityDropdown = enhanceSelect(severitySelect, {
        size: 'md',
        className: 'c-dropdown-block',
      });
      cleanupDropdowns.push(severityDropdown);

      const cancelEditBtn = h('button', {
        class: 'c-btn c-sm c-ghost',
        type: 'button',
        dataset: { issueCancelDraft: '' },
        onclick: () => toggleInlineEdit(false),
      }, [iconEl('close'), h('span', { text: '取消' })]);

      const saveEditBtn = h('button', {
        class: 'c-btn c-primary c-sm',
        type: 'button',
        dataset: { issueSaveDraft: '' },
        onclick: () => void saveInlineDraft(),
      }, [iconEl('check'), h('span', { text: '保存修改' })]);

      detailEditEl = h('div', { class: 'c-issue-inline-edit', hidden: true, dataset: { issueInlineEdit: '' } }, [
        h('div', { class: 'c-issue-edit-grid' }, [
          h('label', { class: 'c-issue-edit-field' }, [
            h('span', { text: '标题 / 期望结果' }),
            expectedInput,
          ]),
          h('label', { class: 'c-issue-edit-field' }, [
            h('span', { text: '优先级' }),
            severityDropdown,
          ]),
          h('label', { class: 'c-issue-edit-field' }, [
            h('span', { text: '原来 / 当前现象' }),
            actualInput,
          ]),
          h('label', { class: 'c-issue-edit-field' }, [
            h('span', { text: '复现过程 / 补充说明' }),
            reproInput,
          ]),
        ]),
        h('div', { class: 'c-issue-edit-actions' }, [
          h('span', { class: 'c-comment-hint', text: isMacPlatform() ? '⌘ + Enter 保存 · Esc 取消' : 'Ctrl + Enter 保存 · Esc 取消' }),
          h('div', { class: 'c-actions' }, [cancelEditBtn, saveEditBtn]),
        ]),
      ]);

      const onEditKeyDown = (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          void saveInlineDraft();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          toggleInlineEdit(false);
        }
      };
      for (const ctrl of [expectedInput, actualInput, reproInput, severitySelect, severityDropdown.trigger]) {
        ctrl.addEventListener('keydown', onEditKeyDown);
      }

      function toggleInlineEdit(next) {
        isEditingDraft = Boolean(next);
        if (isEditingDraft) {
          expectedInput.value = draftFields.expected;
          actualInput.value = draftFields.actual;
          reproInput.value = draftFields.reproduction;
          severitySelect.value = draftFields.severity;
          severityDropdown.sync();
        } else {
          severityDropdown.close?.({ restoreFocus: false });
        }
        detailReadEl.hidden = isEditingDraft;
        detailEditEl.hidden = !isEditingDraft;
        if (editToggleBtn) {
          editToggleBtn.hidden = isEditingDraft;
        }
        if (isEditingDraft) expectedInput.focus();
      }

      async function saveInlineDraft() {
        const nextExpected = expectedInput.value.trim();
        if (!nextExpected) {
          showError('标题与期望结果不能为空。');
          expectedInput.focus();
          return;
        }
        const nextFields = {
          expected: nextExpected,
          actual: actualInput.value.trim(),
          reproduction: reproInput.value.trim(),
          severity: ['low', 'normal', 'high', 'blocking'].includes(severitySelect.value) ? severitySelect.value : draftFields.severity,
        };
        saveEditBtn.disabled = true;
        cancelEditBtn.disabled = true;
        let editorId = null;
        try {
          const api = window.stonemarkDesktop;
          let saved = null;
          if (typeof api?.openReviewDraft === 'function' && typeof api?.saveReviewDraft === 'function') {
            const opened = await api.openReviewDraft(reviewId);
            editorId = opened?.editorId || null;
            if (!editorId) throw new Error('无法打开草稿编辑会话');
            const existingAttachmentIds = (opened?.draft?.attachments || source.attachments || [])
              .map((att) => att?.evidenceId)
              .filter(Boolean);
            saved = await api.saveReviewDraft({
              editorId,
              fields: nextFields,
              attachmentIds: existingAttachmentIds,
            });
          } else if (typeof api?.updateReviewDraft === 'function') {
            saved = await api.updateReviewDraft(reviewId, nextFields);
          } else {
            throw new Error('草稿更新接口不可用');
          }
          if (!ctx.isCurrent()) return;
          const applied = saved?.fields || nextFields;
          draftFields.expected = String(applied.expected || nextExpected);
          draftFields.actual = String(applied.actual || '');
          draftFields.reproduction = String(applied.reproduction || '');
          draftFields.severity = ['low', 'normal', 'high', 'blocking'].includes(applied.severity) ? applied.severity : nextFields.severity;

          // 局部刷新 DOM，不整页重建
          titleEl.textContent = draftFields.expected;
          expectedDisplayEl.textContent = draftFields.expected;
          actualDisplayEl.textContent = draftFields.actual || '未提供';
          reproDisplayEl.textContent = draftFields.reproduction || '未提供';
          syncSeverityBadge();
          toggleInlineEdit(false);
          clearError();
          window.dispatchEvent(new Event('stonemark:issues-updated'));
          await window.stonemarkReview?.refresh?.();
          toast('草稿修改已保存');
        } catch {
          showError('草稿修改未能保存，请稍后重试。');
          toast('草稿修改未能保存，请重试。', { tone: 'error' });
        } finally {
          if (editorId && typeof window.stonemarkDesktop?.endReview === 'function') {
            await window.stonemarkDesktop.endReview(editorId).catch(() => undefined);
          }
          saveEditBtn.disabled = false;
          cancelEditBtn.disabled = false;
        }
      }

      editToggleBtn = h('button', {
        class: 'c-btn c-sm c-ghost',
        type: 'button',
        title: '编辑草稿内容',
        dataset: { issueEditDraft: reviewId },
        onclick: () => toggleInlineEdit(true),
      }, [iconEl('edit'), h('span', { text: '编辑草稿' })]);
      detailHead.append(editToggleBtn);
    }

    detail.append(...[detailHead, detailReadEl, detailEditEl].filter(Boolean));
    if (context.evidence) {
      detail.append(h('img', { class: 'c-th-image', src: context.evidence, alt: '提出问题时的现场截图' }));
    }
    main.append(detail);

    // 2. 修改说明卡
    const report = h('section', { class: 'c-card c-pad' });
    const reportNoteEl = h('p', { text: issue?.report?.note || '暂无处理说明。' });
    report.append(h('h2', { text: '修改说明' }), reportNoteEl);
    main.append(report);

    // 右侧处理过程卡（提前构建引用，便于局部无刷追加历史记录）
    const historyPanel = h('section', { class: 'c-card c-pad' });
    const historyList = h('div', { class: 'c-history-steps', dataset: { issueHistoryList: '' } });
    for (const entry of context.history || []) {
      const label = shortHistoryMessage(entry.kind);
      const cleaned = cleanHistoryText(entry.message || '');
      const text = cleaned && cleaned !== label ? `${label}：${cleaned}` : label;
      historyList.append(h('div', { class: 'c-rstep' }, [
        h('span', { class: 'c-muted', text: safeDate(entry.at) }),
        h('span', { text }),
      ]));
    }
    historyPanel.append(h('h2', { text: '处理过程' }), historyList);

    const appendHistoryRow = (kind, rawMessage) => {
      const label = shortHistoryMessage(kind);
      const cleaned = cleanHistoryText(rawMessage || '');
      const text = cleaned && cleaned !== label ? `${label}：${cleaned}` : label;
      historyList.append(h('div', { class: 'c-rstep c-comment-enter' }, [
        h('span', { class: 'c-muted', text: safeDate(new Date().toISOString()) }),
        h('span', { text }),
      ]));
    };

    // 3. 评论与补充说明卡（局部无刷追加 + Cmd/Ctrl+Enter 快捷发送）
    const commentCard = h('section', { class: 'c-card c-pad' });
    const initialComments = (context.history || []).filter((entry) => entry.kind === 'comment');
    let commentCount = initialComments.length;
    const commentCountEl = h('span', {
      class: 'c-comment-count',
      dataset: { issueCommentCount: '' },
      text: `${commentCount} 条`,
    });
    const commentListEl = h('div', { class: 'c-comment-list', dataset: { issueCommentList: '' } });
    let commentEmptyEl = null;

    if (initialComments.length) {
      for (const entry of initialComments) {
        commentListEl.append(h('div', { class: 'c-rstep' }, [
          h('span', { class: 'c-muted', text: safeDate(entry.at) }),
          h('span', { text: entry.message || '补充说明' }),
        ]));
      }
    } else {
      commentEmptyEl = h('p', { class: 'c-muted', text: '暂无评论，可补充复验上下文或说明。' });
      commentListEl.append(commentEmptyEl);
    }

    const shortcutLabel = isMacPlatform() ? '⌘ + Enter 发送' : 'Ctrl + Enter 发送';
    const commentInput = h('textarea', {
      class: 'c-input c-issue-comment-input',
      rows: 3,
      placeholder: '添加评论或补充说明…',
      'aria-label': '添加评论',
      dataset: { issueCommentInput: '' },
    });

    const submitComment = async () => {
      const text = commentInput.value.trim();
      if (!text) {
        commentInput.focus();
        return;
      }
      if (commentSubmit.disabled) return;
      commentSubmit.disabled = true;
      try {
        await window.stonemarkDesktop.commentFeedbackIssue(reviewId, text);
        if (!ctx.isCurrent()) return;
        if (commentEmptyEl) {
          commentEmptyEl.remove();
          commentEmptyEl = null;
        }
        commentListEl.append(h('div', { class: 'c-rstep c-comment-enter', dataset: { issueCommentItem: '' } }, [
          h('span', { class: 'c-muted', text: safeDate(new Date().toISOString()) }),
          h('span', { text }),
        ]));
        commentCount += 1;
        commentCountEl.textContent = `${commentCount} 条`;
        appendHistoryRow('comment', text);
        commentInput.value = '';
        commentSubmit.disabled = false;
        clearError();
        toast('评论已发布');
      } catch (err) {
        commentSubmit.disabled = false;
        const msg = String(err?.message || err || '');
        const isUnpublishedDraft = currentStatus === 'draft' || /REVIEW_ISSUE_NOT_FOUND|not found/i.test(msg);
        const friendly = isUnpublishedDraft
          ? '草稿提交至 AI 交接批次后即可保存评论。'
          : '评论保存失败，请重试。';
        showError(friendly);
        toast(friendly, { tone: 'error' });
      }
    };

    commentInput.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void submitComment();
      }
    });

    const commentSubmit = h('button', {
      class: 'c-btn c-sm',
      type: 'button',
      dataset: { issueCommentSubmit: '' },
      onclick: () => void submitComment(),
    }, [iconEl('plus'), h('span', { text: '发布评论' })]);

    commentCard.append(
      h('div', { class: 'c-section-title' }, [h('h2', { text: '评论与补充说明' }), commentCountEl]),
      commentListEl,
      commentInput,
      h('div', { class: 'c-actions c-issue-comment-actions' }, [
        h('span', { class: 'c-comment-hint', text: shortcutLabel }),
        commentSubmit,
      ]),
    );
    main.append(commentCard);

    // 底部操作栏（提前定义便于关联修订后局部追加对比按钮）
    const actions = h('div', { class: 'c-actions' });
    let decisionMounted = false;
    let compareButtonMounted = false;

    const ensureDecisionControls = () => {
      if (decisionMounted || currentStatus !== 'readyForReview' || !currentRevisionId) return;
      decisionMounted = true;
      const reason = h('textarea', { class: 'c-input', rows: 2, placeholder: '请填写退回原因…', 'aria-label': '退回原因', hidden: true });
      const reject = h('button', {
        class: 'c-btn',
        type: 'button',
        title: '退回修改并说明原因',
        onclick: async () => {
          if (reason.hidden) {
            reason.hidden = false;
            reason.focus();
            showError('请填写退回原因后再次点击“退回修改”。');
            return;
          }
          if (!reason.value.trim()) {
            reason.focus();
            showError('退回前请填写原因。');
            return;
          }
          await decide('return', reason.value.trim(), reject, approve);
        },
      }, [iconEl('undo'), h('span', { text: '退回修改' })]);
      const approve = h('button', {
        class: 'c-btn c-primary',
        type: 'button',
        onclick: () => void decide('pass', '人工验收通过', approve, reject),
      }, [iconEl('check'), h('span', { text: '验收通过' })]);
      headActions.append(reason, reject, approve);
    };

    const ensureCompareButton = () => {
      if (compareButtonMounted || !currentRevisionId) return;
      compareButtonMounted = true;
      actions.append(h('button', {
        class: 'c-btn',
        type: 'button',
        dataset: { issueOpenCompare: '' },
        onclick: () => navigate(`/compare?review=${encodeURIComponent(reviewId)}&batch=${encodeURIComponent(expectedBatchId || '')}&revision=${encodeURIComponent(currentRevisionId)}`),
      }, [iconEl('compare'), h('span', { text: '验收对比' })]));
    };

    // 4. 人工关联修订卡（局部无刷更新，不再整页重建）
    if (['waitingRevision', 'continuable'].includes(currentStatus)) {
      const linkCard = h('section', { class: 'c-card c-pad', dataset: { issueLinkCard: '' } });
      linkCard.append(
        h('h2', { text: '人工关联修订' }),
        h('p', { class: 'c-muted', text: '手工修改或外部修订完成后，可将本问题关联到指定修订进入待验收。' }),
      );
      const revSelect = h('select', { class: 'c-input', 'aria-label': '选择修订' });
      const revDropdown = enhanceSelect(revSelect, {
        size: 'md',
        className: 'c-dropdown-block',
      });
      cleanupDropdowns.push(revDropdown);
      const revReason = h('input', {
        class: 'c-input',
        type: 'text',
        placeholder: '关联说明（例如：已手工修改完成）',
        value: '人工确认修改并关联修订',
      });
      const linkBtn = h('button', {
        class: 'c-btn c-primary c-sm',
        type: 'button',
        disabled: true,
        dataset: { issueLinkSubmit: '' },
        onclick: async () => {
          const selectedRev = revSelect.value;
          const note = revReason.value.trim();
          if (!selectedRev || !note) return;
          linkBtn.disabled = true;
          try {
            await window.stonemarkDesktop.resolveFeedbackIssue(reviewId, selectedRev, note, expectedBatchId);
            if (!ctx.isCurrent()) return;
            // 局部无刷更新状态、修订徽标、历史、修改说明与验收操作
            currentStatus = 'readyForReview';
            currentRevisionId = selectedRev;
            const formattedRev = formatRevisionLabel(selectedRev);
            statusBadgeSlot.replaceChildren(statusBadge(statusText[currentStatus] || '待验收', statusToneFor(currentStatus)));
            revTagEl.textContent = formattedRev;
            revTagEl.hidden = false;
            reportNoteEl.textContent = note;
            appendHistoryRow('revisionLinked', `${formattedRev} · ${note}`);
            revDropdown.destroy?.();
            linkCard.remove();
            ensureDecisionControls();
            ensureCompareButton();
            clearError();
            window.dispatchEvent(new Event('stonemark:issues-updated'));
            toast(`已关联 ${formattedRev}，现可对比验收`);
          } catch {
            linkBtn.disabled = false;
            showError('关联修订失败，请确认修订仍可用后重试。');
            toast('关联修订失败，请重试。', { tone: 'error' });
          }
        },
      }, [iconEl('branch'), h('span', { text: '关联到所选修订' })]);
      linkCard.append(revDropdown, revReason, h('div', { class: 'c-actions' }, [linkBtn]));
      main.append(linkCard);
      void window.stonemarkDesktop?.revisionHistory?.(context.workspaceId, 0).then((hist) => {
        if (!ctx.isCurrent()) return;
        const baseRev = issue?.baseRevisionId || source.evidence?.revisionId || '';
        const revNum = (value) => /^R(\d+)$/.test(String(value || '')) ? Number(String(value).slice(1)) : 0;
        const minNum = revNum(baseRev);
        const allRevs = hist?.revisions || [];
        const eligible = minNum > 0 ? allRevs.filter((r) => revNum(r.revisionId) >= minNum) : allRevs;
        const revs = eligible.length ? eligible : allRevs;
        revSelect.replaceChildren(...revs.map((r) => h('option', {
          value: r.revisionId,
          text: formatRevisionLabel(r.revisionId, {
            isBaseline: r.revisionId === hist?.baselineRevisionId,
            isLatest: r.revisionId === hist?.latestRevisionId,
          }),
        })));
        if (revs.length) {
          revSelect.value = revs.some((r) => r.revisionId === hist.latestRevisionId) ? hist.latestRevisionId : revs[0].revisionId;
          linkBtn.disabled = false;
        }
        revDropdown.sync();
      }).catch(() => undefined);
    }

    side.append(historyPanel);

    const position = h('section', { class: 'c-card c-pad' });
    position.append(
      h('h2', { text: '位置与场景' }),
      h('p', { text: pageName }),
      h('p', { class: 'c-muted', text: scenarioLabel(scenarioValue(source.evidence), catalog) }),
    );
    if (source.evidence.viewport) {
      const vp = source.evidence.viewport;
      const vpKind = vp.width <= 480 ? '手机视口' : vp.width >= 1200 ? '桌面视口' : '自定义视口';
      position.append(h('p', { class: 'c-muted', text: `${vpKind} · ${vp.width} × ${vp.height}` }));
    }
    side.append(position);

    host.append(actions);
    actions.append(h('button', {
      class: 'c-btn',
      type: 'button',
      onclick: async () => {
        try {
          await window.stonemarkDesktop.openVerificationRevision({ reviewId, batchId: expectedBatchId, revisionId: currentRevisionId || context.targetRevisionId });
          if (ctx.isCurrent()) navigate('/workbench');
        } catch {
          showError('无法打开该问题所在页面。');
        }
      },
    }, [iconEl('external'), h('span', { text: '打开问题所在页面' })]));

    if (currentStatus === 'draft' || currentStatus === 'needsRelocation') {
      actions.append(h('button', {
        class: 'c-btn',
        type: 'button',
        onclick: async () => {
          try {
            if (currentStatus === 'needsRelocation') await window.stonemarkDesktop.openVerificationRevision({ reviewId, batchId: expectedBatchId, revisionId: context.targetRevisionId });
            navigate(`/workbench/annotate?relocate=${encodeURIComponent(reviewId)}`);
          } catch {
            showError('无法打开重新定位工作台。');
          }
        },
      }, [iconEl('locate'), h('span', { text: '重新定位' })]));
    }

    if (currentStatus === 'draft') {
      const deleteDraftBtn = h('button', {
        class: 'c-btn c-danger-subtle',
        type: 'button',
        title: '删除草稿',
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
      }, [iconEl('trash'), h('span', { text: '删除草稿' })]);
      headActions.append(deleteDraftBtn);
    }

    ensureDecisionControls();
    ensureCompareButton();

    async function decide(decision, note, activeButton, otherButton) {
      activeButton.disabled = true;
      otherButton.disabled = true;
      try {
        await window.stonemarkDesktop.decideFeedbackIssue(reviewId, currentRevisionId, decision, note, expectedBatchId);
        if (ctx.isCurrent()) navigate(`/board?passed=${encodeURIComponent(reviewId)}`);
      } catch {
        activeButton.disabled = false;
        otherButton.disabled = false;
        showError(decision === 'pass' ? '验收未能保存，请刷新后重试。' : '退回未能保存，请重试。');
      }
    }

    function showError(message) {
      let error = host.querySelector('.c-error[role="status"]');
      if (!error) {
        error = h('p', { class: 'c-error', role: 'status' });
        host.append(error);
      }
      error.textContent = message;
      error.hidden = false;
    }

    function clearError() {
      const error = host.querySelector('.c-error[role="status"]');
      if (error) {
        error.textContent = '';
        error.hidden = true;
      }
    }
  } catch {
    if (ctx.isCurrent()) host.replaceChildren(...emptyView('问题详情读取失败', '影响：问题证据和处理过程暂时不可用。下一步：返回看板重试。'));
  }
}
