import { h, button, card, empty, status, brandLogo, toast } from '../ui/components.js';
import { formatProjectDisplayName } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

const STORE = 'stonemark.local.share.sessions';
function readSessions() { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return {}; } }
function saveSessions(value) { try { localStorage.setItem(STORE, JSON.stringify(value)); } catch { /* 本机存储不可用时仍允许当前页面回退展示 */ } }
export function createLocalShareSession(summary = {}, ttlDays = 7) {
  const token = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const sessions = readSessions();
  sessions[token] = { summary, createdAt: Date.now(), expiresAt: Date.now() + ttlDays * 24 * 60 * 60 * 1000, revoked: false };
  saveSessions(sessions);
  return token;
}
globalThis.stonemarkCreateLocalShareSession = createLocalShareSession;

export async function mountViewer(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-viewer-page' });
  const content = h('section', { class: 'c-viewer-content' });
  const token = params?.token || new URLSearchParams(location.hash.split('?')[1] || '').get('token');
  let session = null;
  let fromDesktopStore = false;
  if (token && window.stonemarkDesktop?.getShareSession) {
    try {
      const stored = await window.stonemarkDesktop.getShareSession(token);
      if (stored) { session = stored; fromDesktopStore = true; }
    } catch { /* 回退到本机存储 */ }
  }
  if (!session && token) session = readSessions()[token] || null;
  if (!ctx.isCurrent?.()) return;

  const snapshot = window.stonemarkViewBridge?.snapshot?.() || {};
  const summary = session?.summary || session || {};
  const projectName = formatProjectDisplayName(summary.title || snapshot.index?.project?.name || snapshot.project?.name || '当前项目');
  const valid = Boolean(session && !session.revoked && Number(session.expiresAt) > Date.now());
  const isStandaloneWindow = !window.stonemarkViewBridge?.snapshot?.()?.workspaceId && location.hash.startsWith('#/share/viewer');

  const openMain = () => {
    if (isStandaloneWindow && window.stonemarkDesktop?.focusMainWindow) {
      void window.stonemarkDesktop.focusMainWindow();
      window.close();
    } else {
      navigate('/');
    }
  };

  const revokeBtn = valid && token ? button('撤销此会话', { size: 'sm', onClick: async (event) => {
    event.currentTarget.disabled = true;
    try {
      if (fromDesktopStore && window.stonemarkDesktop?.revokeShareSession) await window.stonemarkDesktop.revokeShareSession(token);
      else {
        const all = readSessions();
        if (all[token]) { all[token].revoked = true; saveSessions(all); }
      }
      toast('已撤销此只读评审会话。');
      void mountViewer(root, params, ctx);
    } catch {
      event.currentTarget.disabled = false;
      toast('撤销会话失败，请重试。', { tone: 'error' });
    }
  } }) : null;

  const topbar = h('div', { class: 'c-viewer-topbar' }, [
    brandLogo(),
    h('span', { class: 'c-viewer-project', text: projectName }),
    h('span', { class: 'c-viewer-label', text: '只读评审' }),
    h('div', { class: 'c-viewer-topbar-actions' }, [revokeBtn, button('打开石标', { onClick: openMain })]),
  ]);
  const expiryText = session?.expiresAt ? `有效期至 ${new Date(session.expiresAt).toLocaleDateString('zh-CN')}` : '本机只读会话';
  page.append(
    topbar,
    h('header', { class: 'c-page-head' }, [
      h('h1', { text: '只读评审' }),
      h('p', { class: 'c-lead', text: `本机只读评审会话（${expiryText}）。仅当前设备可访问，可随时撤销。` }),
    ]),
    content,
  );
  root.replaceChildren(page);

  if (!valid) {
    const reason = session?.revoked ? '这个只读会话已被分享者撤销。' : '这个只读会话已失效，请向分享者索取新的会话。';
    content.append(empty(reason, button('打开石标', { tone: 'primary', onClick: openMain })));
    return;
  }

  const reviews = [];
  try {
    let workspaceId = session.workspaceId || window.stonemarkFlowContext?.()?.workspaceId || window.stonemarkViewBridge?.snapshot?.()?.workspaceId;
    if (!workspaceId && typeof window.stonemarkDeliverySnapshot === 'function') workspaceId = (await window.stonemarkDeliverySnapshot())?.workspaceId;
    if (workspaceId && window.stonemarkDesktop?.listPublishedReviews) {
      const result = await window.stonemarkDesktop.listPublishedReviews(workspaceId, { offset: 0 });
      reviews.push(...(result?.items || []));
    }
  } catch { /* 独立窗口未绑定活动工作区时直接使用冻结摘要 */ }

  const title = summary.title || '项目只读摘要';
  const list = h('div', { class: 'c-viewer-issues' });
  const items = reviews.length ? reviews : (summary.issues || []);
  items.forEach((item) => {
    const rawCount = item.attachments?.length || item.draft?.attachments?.length || item.screenshots?.length || item.evidence?.length || 0;
    const evidence = [item.screenshots?.[0], item.attachments?.[0]?.dataUrl, item.draft?.attachments?.[0]?.dataUrl, summary.previewDataUrl].find((value) => typeof value === 'string' && value.startsWith('data:image/')) || null;
    const count = rawCount || (evidence ? 1 : 0);
    const evidenceNode = typeof evidence === 'string' && evidence.startsWith('data:image/')
      ? h('img', { class: 'c-viewer-evidence-thumb', src: evidence, alt: '问题证据缩略图', draggable: 'false' })
      : h('span', { class: 'c-viewer-evidence-empty', text: '暂无截图' });
    list.append(card([
      h('div', { class: 'c-viewer-issue-row' }, [
        h('div', { class: 'c-grow' }, [
          h('h3', { text: item.draft?.fields?.expected || item.title || '评审问题' }),
          h('p', { class: 'c-muted', text: item.draft?.fields?.actual || item.report?.note || '已发布评审资料' }),
        ]),
        evidenceNode,
      ]),
      h('div', { class: 'c-viewer-issue-meta' }, [
        status(item.status === 'passed' ? '已通过' : '待验收', item.status === 'passed' ? 'done' : 'review'),
        h('span', { class: 'c-muted', text: count > 0 ? `${count} 张截图` : '暂无截图' }),
      ]),
    ], { class: 'c-viewer-issue' }));
  });
  if (!list.children.length) list.append(h('p', { class: 'c-muted', text: '当前没有公开问题。' }));

  const preview = h('section', { class: 'c-viewer-preview' });
  preview.append(h('h2', { text: '分享摘要' }));
  if (typeof summary.previewDataUrl === 'string' && summary.previewDataUrl.startsWith('data:image/')) {
    preview.append(h('img', { class: 'c-viewer-preview-image', src: summary.previewDataUrl, alt: '当前页面预览', draggable: 'false' }));
  } else {
    preview.append(empty('当前分享没有可用的页面预览图。', h('span', { class: 'c-muted', text: '仍可查看右侧已发布问题。' })));
  }
  const issuesPanel = card([h('h2', { text: title }), h('p', { class: 'c-muted', text: `只读摘要 · ${expiryText}` }), list], { class: 'c-viewer-card c-viewer-issues-panel' });
  content.append(h('div', { class: 'c-viewer-layout' }, [preview, issuesPanel]));
}
