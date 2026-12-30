import { h, button, card, empty, status, promptDialog } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { navigate } from '../ui/router.js';

const templateName = (item) => item.name || '未命名模板';

export async function mountProjectsTemplates(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-projects-page' });
  const head = h('header', { class: 'c-page-head' }, [h('h1', { text: '项目模板' }), h('p', { class: 'c-lead', text: '模板来自已登记项目的项目清单结构。创建模板只写入 stonemark.project.json，不复制或移动源文件。' })]);
  head.append(h('div', { class: 'c-actions c-subpage-actions' }, [
    button([iconEl('arrow-left'), h('span', { text: '返回项目列表' })], { class: 'c-ghost', onClick: () => navigate('/projects') }),
    h('span', { class: 'c-grow' }),
    button([iconEl('settings'), h('span', { text: '项目管理' })], { class: 'c-ghost', onClick: () => navigate('/projects/manage') }),
    button([iconEl('trash'), h('span', { text: '回收站' })], { class: 'c-ghost c-trash-entry-btn', onClick: () => navigate('/projects/trash') }),
  ]));
  page.append(head);
  const content = h('section', { class: 'c-content-block' }); page.append(content); root.replaceChildren(page);
  content.append(h('div', { class: 'c-loading', text: '正在准备模板…' }));
  try {
    if (typeof window.stonemarkDesktop?.listProjectTemplates !== 'function') throw new Error('项目服务不可用');
    const list = await window.stonemarkDesktop.listProjectTemplates() || [];
    if (!ctx.isCurrent?.()) return;
    if (!list.length) { content.replaceChildren(card(empty('还没有模板。请在项目管理中保存一个已登记项目。', button('打开项目管理', { tone: 'primary', onClick: () => navigate('/projects/manage') })))); return; }
    const cards = list.map((item) => card([
      h('div', { class: 'c-project-summary' }, [h('h2', { text: templateName(item) }), h('p', { class: 'c-muted', text: item.description || '项目清单结构模板' }), status('仅含清单结构', 'done')]),
      h('div', { class: 'c-project-actions' }, [button('创建项目目录', { tone: 'primary', size: 'sm', onClick: async () => { const destinationDirectory = await promptDialog({ title: '从模板创建项目', description: '选择或输入一个尚未存在的新项目目录路径，石标将在该目录写入模板清单。', label: '目标目录路径', placeholder: '例如：D:\\projects\\my-prototype', confirmText: '创建并打开', pickDirectory: true }); if (!destinationDirectory?.trim()) return; try { if (typeof window.stonemarkDesktop?.initializeProjectTemplate !== 'function') throw new Error('项目服务不可用'); const opened = await window.stonemarkDesktop.initializeProjectTemplate({ templateId: item.templateId, destinationDirectory: destinationDirectory.trim() }); if (!opened) throw new Error('模板服务未返回项目'); await window.stonemarkViewBridge?.adoptWorkspace?.(opened); navigate('/workbench'); } catch { window.stonemarkReviewMessage?.('模板创建失败。影响：未创建项目目录。下一步：确认目标目录不存在且工作区服务可用。'); } } })]),
    ], { class: 'c-project-card' }));
    content.replaceChildren(...cards);
  } catch { content.replaceChildren(h('div', { class: 'c-error', role: 'alert', text: '模板读取失败。影响：暂时无法创建项目。下一步：检查工作区服务后重试。' })); }
}
