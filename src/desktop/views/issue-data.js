const issueStatuses = ['draft', 'returned', 'needsRelocation', 'continuable', 'unclaimed', 'processing', 'waitingRevision', 'readyForReview', 'passed'];

export async function findIssueSources(workspaceId) {
  const api = window.stonemarkDesktop;
  if (typeof api?.listGlobalIssues === 'function') {
    try {
      const res = await api.listGlobalIssues();
      if (res && !res.serviceError && Array.isArray(res.items)) {
        const seen = new Set();
        const out = [];
        for (const item of res.items) {
          const key = `${item.workspaceId || ''}:${item.reviewId}`;
          if (!item?.reviewId || seen.has(key)) continue;
          seen.add(key);
          out.push({
            id: item.reviewId,
            title: item.draft?.fields?.expected || '未命名问题',
            status: statusText[item.status] || '',
            workspaceId: item.workspaceId || null,
            projectName: item.projectName || '',
            batchId: item.batchId || null,
          });
        }
        return out;
      }
    } catch { /* 回退到单项目查询 */ }
  }
  const snapshot = window.stonemarkViewBridge?.snapshot?.();
  if (!workspaceId || snapshot?.context?.kind !== 'workspace' || snapshot.workspaceId !== workspaceId || !api?.listFeedbackIssues) return [];
  const desktopContext = await api.context?.().catch(() => null);
  if (desktopContext?.kind !== 'workspace' || desktopContext.workspaceId !== workspaceId) return [];
  const sources = new Map();
  let offset = 0;
  while (offset !== null) {
    const page = await api.listFeedbackIssues(null, offset);
    for (const item of page.items || []) sources.set(item.reviewId, item.draft.fields.expected);
    const next = page.nextOffset;
    if (next === null || next === undefined || next <= offset) break;
    offset = next;
  }
  return [...sources].map(([id, title]) => ({ id, title, workspaceId }));
}

export const statusText = {
  draft: '待处理',
  returned: '已退回',
  needsRelocation: '待重新定位',
  continuable: '待继续处理',
  unclaimed: '排队中',
  processing: 'AI 处理中',
  waitingRevision: '等待修订',
  readyForReview: '待验收',
  passed: '已通过',
};

export async function loadIssue(reviewId, batchId) {
  const api = window.stonemarkDesktop;
  const [context, evidence] = await Promise.all([
    api.getReviewVerification(reviewId, batchId),
    api.getFeedbackEvidence(reviewId, batchId),
  ]);
  return { ...context, evidence, status: context.item?.status || 'draft' };
}

export function safeDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}/${m}/${d} ${hh}:${mm}`;
}

export function cleanHistoryText(message) {
  if (typeof message !== 'string') return '';
  return message.replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'AI 批次 #$1');
}

export function shortHistoryMessage(kind) {
  const labels = {
    created: '提出问题',
    claimed: '开始处理',
    report: '提交处理结果',
    relocated: '重新定位',
    revisionLinked: '关联修订',
    passed: '人工验收通过',
    returned: '退回修改',
    comment: '添加评论',
  };
  return labels[kind] || '状态更新';
}

export function statusOptions() {
  return issueStatuses.map(status => [status, statusText[status]]);
}
