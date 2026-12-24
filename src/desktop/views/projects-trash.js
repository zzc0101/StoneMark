import { h, button, empty, card, status, promptDialog } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatProjectDisplayName } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

const displayName = (item) => formatProjectDisplayName(item.name || '未命名项目');
const retention = (value) => value ? `删除于 ${new Date(value).toLocaleDateString('zh-CN')}，保留 7 天` : '保留 7 天';

export async function mountProjectsTrash(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-trash-page' });
  const head = h('header', { class: 'c-page-head' }, [h('h1', { text: '回收站' }), h('p', { class: 'c-lead', text: '项目登记会保留 7 天，恢复或永久移除都不会删除源目录。' })]);
  head.append(h('div', { class: 'c-actions c-subpage-actions' }, [
    button([iconEl('arrow-left'), h('span', { text: '返回项目列表' })], { class: 'c-ghost', onClick: () => navigate('/projects') }),
    h('span', { class: 'c-grow' }),
    button([iconEl('settings'), h('span', { text: '项目管理' })], { class: 'c-ghost', onClick: () => navigate('/projects/manage') }),
    button([iconEl('layers'), h('span', { text: '项目模板' })], { class: 'c-ghost', onClick: () => navigate('/projects/templates') }),
  ]));
  page.append(head);
  const content = h('section', { class: 'c-content-block' });
  page.append(content);
  root.replaceChildren(page);
  content.append(h('div', { class: 'c-loading', text: '正在准备回收站…' }));
  try {
    const list = await window.stonemarkDesktop?.listProjectTrash?.() || [];
    if (!ctx.isCurrent?.()) return;
    if (!list.length) { content.replaceChildren(card(empty('回收站为空。移入回收站的项目会在 7 天内保留。', button('打开项目管理', { tone: 'primary', onClick: () => navigate('/projects/manage') })), { class: 'c-trash-card' })); return; }
    const rows = list.map((item) => {
      const restore = button('恢复项目', { tone: 'primary', size: 'sm', onClick: async () => { try { if (typeof window.stonemarkDesktop?.restoreProject !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.restoreProject(item.workspaceId); window.stonemarkReviewMessage?.('项目已恢复，源目录和石标数据均保留。'); mountProjectsTrash(root, params, ctx); } catch { window.stonemarkReviewMessage?.('恢复失败。影响：项目仍在回收站。下一步：检查工作区服务后重试。'); } } });
      const purge = button('永久移除登记', { tone: 'danger', size: 'sm', onClick: async () => { const expected = displayName(item); const typed = await promptDialog({ title: '永久移除项目登记', description: `将永久移除石标中的项目登记（源目录文件不会被删除）。请输入“${expected}”以确认。`, label: '确认项目名称', placeholder: expected, confirmText: '永久移除', confirmTone: 'danger', expectedValue: expected }); if (typed !== expected) return; try { if (typeof window.stonemarkDesktop?.purgeProject !== 'function') throw new Error('项目服务不可用'); await window.stonemarkDesktop.purgeProject(item.workspaceId); window.stonemarkReviewMessage?.('项目登记已永久移除，源目录和石标数据均保留。'); mountProjectsTrash(root, params, ctx); } catch { window.stonemarkReviewMessage?.('永久移除失败。影响：登记仍保留。下一步：检查工作区服务后重试。'); } } });
      return card([h('div', { class: 'c-project-summary' }, [h('h2', { text: displayName(item) }), h('p', { class: 'c-muted', text: retention(item.deletedAt) }), status('源目录保留', 'done')]), h('div', { class: 'c-project-actions' }, [restore, purge])], { class: 'c-trash-card' });
    });
    content.replaceChildren(...rows);
  } catch { content.replaceChildren(h('div', { class: 'c-error', role: 'alert', text: '回收站读取失败。影响：暂时无法恢复项目。下一步：检查工作区服务后重试。' })); }
}
