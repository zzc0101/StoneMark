import { h, button, enhanceSelect, quietEmpty, promptDialog, confirmDialog, searchInput, toast } from '../ui/components.js';
import { iconEl } from '../ui/icons.js';
import { formatProjectDisplayName } from '../ui/labels.js';
import { navigate } from '../ui/router.js';

const RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const displayName = (item) => formatProjectDisplayName(item.name || '未命名项目');

function remainingDays(deletedAt) {
  if (!deletedAt) return RETENTION_DAYS;
  const ts = Date.parse(deletedAt);
  if (!Number.isFinite(ts)) return RETENTION_DAYS;
  const expireAt = ts + RETENTION_DAYS * DAY_MS;
  return Math.max(0, Math.ceil((expireAt - Date.now()) / DAY_MS));
}

function formatDeletedTime(deletedAt) {
  if (!deletedAt) return '最近移入';
  const date = new Date(deletedAt);
  if (Number.isNaN(date.getTime())) return '最近移入';
  const pad = (n) => String(n).padStart(2, '0');
  return `删除于 ${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatTtlBadge(days) {
  if (days <= 0) return { text: '今天到期', urgent: true };
  if (days <= 2) return { text: `剩余 ${days} 天`, urgent: true };
  return { text: `剩余 ${days} 天`, urgent: false };
}

function directoryStateTag(state) {
  if (state === 'missing') return { text: '原目录已移动或缺失', tone: 'warn' };
  if (state === 'changed') return { text: '目录内容已变更', tone: 'warn' };
  if (state === 'unavailable') return { text: '目录暂不可访问', tone: 'warn' };
  return null;
}

export async function mountProjectsTrash(root, params = {}, ctx = {}) {
  const page = h('div', { class: 'c-trash-page' });
  const countPill = h('span', { class: 'c-trash-count-pill', hidden: true, dataset: { trashCount: '' } });
  const backBtn = button(iconEl('arrow-left'), {
    class: 'c-icon-tool',
    'aria-label': '返回项目列表',
    'data-tooltip': '返回项目列表',
    dataset: { trashBack: '' },
    onClick: () => navigate('/projects'),
  });
  const titleWrap = h('div', { class: 'c-trash-title-wrap' }, [
    backBtn,
    h('h1', { text: '回收站' }),
    countPill,
  ]);

  let items = [];
  let busy = false;

  const restoreAllBtn = button([iconEl('history'), h('span', { text: '全部恢复' })], {
    hidden: true,
    dataset: { trashRestoreAll: '' },
    onClick: async () => {
      if (busy || !items.length) return;
      const ok = await confirmDialog({
        title: '恢复全部项目',
        description: `将恢复回收站中的全部 ${items.length} 个项目到活跃项目列表，本地源目录和评审记录均保持不变。`,
        confirmText: '全部恢复',
        confirmTone: 'primary',
        trigger: restoreAllBtn,
      });
      if (!ok || !ctx.isCurrent?.()) return;
      busy = true;
      syncHeaderActions();
      let restored = 0;
      let failed = 0;
      const targets = [...items];
      for (const item of targets) {
        try {
          if (typeof window.stonemarkDesktop?.restoreProject !== 'function') throw new Error('项目服务不可用');
          await window.stonemarkDesktop.restoreProject(item.workspaceId);
          items = items.filter((entry) => entry.workspaceId !== item.workspaceId);
          restored += 1;
        } catch {
          failed += 1;
        }
      }
      busy = false;
      if (!ctx.isCurrent?.()) return;
      if (restored > 0) window.dispatchEvent(new Event('stonemark:issues-updated'));
      if (failed === 0) {
        toast(`已恢复全部 ${restored} 个项目到活跃列表`);
      } else {
        toast(`已恢复 ${restored} 个项目，${failed} 个恢复失败，请重试。`, { tone: 'error' });
      }
      render();
    },
  });

  const emptyTrashBtn = button([iconEl('trash'), h('span', { text: '清空回收站' })], {
    class: 'c-trash-empty-btn',
    hidden: true,
    dataset: { trashEmptyAll: '' },
    onClick: async () => {
      if (busy || !items.length) return;
      const ok = await confirmDialog({
        title: '清空回收站',
        description: `将永久移除回收站中 ${items.length} 个项目的石标登记记录（不可撤销）。你的本地项目源目录与源码文件不会被删除。`,
        confirmText: '确认清空',
        confirmTone: 'danger',
        trigger: emptyTrashBtn,
      });
      if (!ok || !ctx.isCurrent?.()) return;
      busy = true;
      syncHeaderActions();
      let purged = 0;
      let failed = 0;
      const targets = [...items];
      for (const item of targets) {
        try {
          if (typeof window.stonemarkDesktop?.purgeProject !== 'function') throw new Error('项目服务不可用');
          await window.stonemarkDesktop.purgeProject(item.workspaceId);
          items = items.filter((entry) => entry.workspaceId !== item.workspaceId);
          purged += 1;
        } catch {
          failed += 1;
        }
      }
      busy = false;
      if (!ctx.isCurrent?.()) return;
      if (failed === 0) {
        toast(`已清空回收站（永久移除 ${purged} 条项目登记，本地源码未改动）`);
      } else {
        toast(`已移除 ${purged} 条登记，${failed} 条失败，请重试。`, { tone: 'error' });
      }
      render();
    },
  });

  const head = h('header', { class: 'c-page-head c-projects-head c-trash-head' }, [
    titleWrap,
    h('div', { class: 'c-actions' }, [restoreAllBtn, emptyTrashBtn]),
  ]);

  const content = h('section', { class: 'c-content-block' });
  const notice = h('div', { class: 'c-trash-notice', role: 'note' }, [
    iconEl('info', 'c-trash-notice-icon'),
    h('span', { text: '移入回收站的项目登记会保留 7 天，期间随时可无损恢复；恢复或永久移除均不会删除本地源目录文件。' }),
  ]);

  const searchBox = searchInput({
    placeholder: '搜索已删除项目名称或目录路径…',
    ariaLabel: '搜索回收站项目',
    className: 'c-trash-search',
    onInput: () => renderList(),
  });
  const sortSelect = h('select', { class: 'c-input', 'aria-label': '回收站排序', dataset: { trashSort: '' } }, [
    h('option', { value: 'recent', text: '最近删除' }),
    h('option', { value: 'expiring', text: '即将到期优先' }),
    h('option', { value: 'name', text: '按名称排序' }),
  ]);
  sortSelect.addEventListener('change', () => renderList());
  const sortDropdown = enhanceSelect(sortSelect, { size: 'md', className: 'c-project-sort-dropdown' });
  ctx.cleanup?.(() => sortDropdown.destroy());
  const tools = h('div', { class: 'c-trash-tools', hidden: true }, [searchBox, sortDropdown]);
  const listHost = h('div', { class: 'c-trash-list', 'aria-live': 'polite' });

  content.append(notice, tools, listHost);
  page.append(head, content);
  root.replaceChildren(page);

  function syncHeaderActions() {
    const hasItems = items.length > 0;
    countPill.hidden = !hasItems;
    countPill.textContent = hasItems ? String(items.length) : '';
    restoreAllBtn.hidden = !hasItems;
    emptyTrashBtn.hidden = !hasItems;
    restoreAllBtn.disabled = busy;
    emptyTrashBtn.disabled = busy;
    tools.hidden = !hasItems;
    if (!hasItems) sortDropdown.close();
  }

  function renderList() {
    listHost.replaceChildren();
    if (!items.length) {
      listHost.append(quietEmpty({
        icon: 'trash',
        title: '回收站很干净',
        description: '移除的项目登记会在这里保留 7 天，期间随时可以无损恢复，不会影响本地源码文件。',
        actions: [
          button([iconEl('arrow-left'), h('span', { text: '返回项目列表' })], {
            onClick: () => navigate('/projects'),
          }),
        ],
        dataset: { quietEmpty: 'trash' },
      }));
      return;
    }

    const q = searchBox.input.value.trim().toLocaleLowerCase('zh-CN');
    const filtered = items
      .filter((item) => {
        if (!q) return true;
        const haystack = `${displayName(item)} ${item.directory || ''}`.toLocaleLowerCase('zh-CN');
        return haystack.includes(q);
      })
      .sort((a, b) => {
        if (sortSelect.value === 'name') {
          return displayName(a).localeCompare(displayName(b), 'zh-CN');
        }
        if (sortSelect.value === 'expiring') {
          return remainingDays(a.deletedAt) - remainingDays(b.deletedAt);
        }
        return String(b.deletedAt || '').localeCompare(String(a.deletedAt || ''));
      });

    if (!filtered.length) {
      listHost.append(quietEmpty({
        icon: 'search',
        title: '没有匹配的已删除项目',
        description: '尝试换个关键词或清空筛选条件。',
        actions: [
          button('清空搜索', {
            onClick: () => {
              searchBox.setValue('');
              renderList();
              searchBox.input.focus?.();
            },
          }),
        ],
        compact: true,
      }));
      return;
    }

    for (const item of filtered) {
      const name = displayName(item);
      const ttl = formatTtlBadge(remainingDays(item.deletedAt));
      const stateTag = directoryStateTag(item.state);

      const restoreBtn = button([iconEl('history'), h('span', { text: '恢复项目' })], {
        tone: 'primary',
        size: 'sm',
        dataset: { trashRestore: item.workspaceId },
        onClick: async () => {
          if (busy) return;
          restoreBtn.disabled = true;
          purgeBtn.disabled = true;
          try {
            if (typeof window.stonemarkDesktop?.restoreProject !== 'function') throw new Error('项目服务不可用');
            await window.stonemarkDesktop.restoreProject(item.workspaceId);
            if (!ctx.isCurrent?.()) return;
            items = items.filter((entry) => entry.workspaceId !== item.workspaceId);
            window.dispatchEvent(new Event('stonemark:issues-updated'));
            toast(`已恢复「${name}」到活跃项目列表`);
            render();
          } catch {
            restoreBtn.disabled = false;
            purgeBtn.disabled = false;
            toast('恢复失败，请检查工作区服务后重试。', { tone: 'error' });
          }
        },
      });

      const purgeBtn = button([iconEl('trash'), h('span', { text: '永久移除' })], {
        class: 'c-trash-purge-btn',
        size: 'sm',
        dataset: { trashPurge: item.workspaceId },
        onClick: async () => {
          if (busy) return;
          const typed = await promptDialog({
            title: '永久移除项目登记',
            description: `将永久移除石标中的「${name}」项目登记（不可恢复），本地源目录文件不会被删除。请输入“${name}”以确认。`,
            label: '确认项目名称',
            placeholder: name,
            confirmText: '永久移除',
            confirmTone: 'danger',
            expectedValue: name,
            trigger: purgeBtn,
          });
          if (typed !== name || !ctx.isCurrent?.()) return;
          restoreBtn.disabled = true;
          purgeBtn.disabled = true;
          try {
            if (typeof window.stonemarkDesktop?.purgeProject !== 'function') throw new Error('项目服务不可用');
            await window.stonemarkDesktop.purgeProject(item.workspaceId);
            if (!ctx.isCurrent?.()) return;
            items = items.filter((entry) => entry.workspaceId !== item.workspaceId);
            toast(`已永久移除「${name}」的登记（本地源目录未删除）`);
            render();
          } catch {
            restoreBtn.disabled = false;
            purgeBtn.disabled = false;
            toast('永久移除失败，登记仍保留，请重试。', { tone: 'error' });
          }
        },
      });

      const openDirBtn = item.directory && item.state !== 'missing' && typeof window.stonemarkDesktop?.openProjectDirectory === 'function'
        ? button(iconEl('folder'), {
          class: 'c-icon-tool c-icon-tool-sm c-trash-dir-btn',
          'aria-label': '打开源目录',
          'data-tooltip': '在访达中打开源目录',
          dataset: { trashOpenDir: item.workspaceId },
          onClick: () => {
            void Promise.resolve(window.stonemarkDesktop.openProjectDirectory(item.workspaceId)).catch(() => {
              toast('无法打开源目录，请检查目录是否仍可访问。', { tone: 'error' });
            });
          },
        })
        : null;

      const row = h('article', { class: 'c-trash-item', dataset: { trashItem: item.workspaceId } }, [
        h('div', { class: 'c-trash-item-icon', 'aria-hidden': 'true' }, [iconEl('folder')]),
        h('div', { class: 'c-trash-item-main' }, [
          h('div', { class: 'c-trash-item-top' }, [
            h('h2', { class: 'c-trash-item-title', text: name }),
            h('span', { class: `c-trash-ttl${ttl.urgent ? ' c-urgent' : ''}`, text: ttl.text }),
            stateTag ? h('span', { class: 'c-trash-state-pill', text: stateTag.text }) : null,
          ]),
          item.directory
            ? h('div', { class: 'c-trash-item-path-row' }, [
              h('span', { class: 'c-trash-item-path', text: item.directory, 'data-tooltip': item.directory }),
              openDirBtn,
            ])
            : null,
          h('div', { class: 'c-trash-item-meta' }, [
            iconEl('clock', 'c-trash-meta-icon'),
            h('span', { text: formatDeletedTime(item.deletedAt) }),
          ]),
        ]),
        h('div', { class: 'c-trash-item-actions' }, [restoreBtn, purgeBtn]),
      ]);
      listHost.append(row);
    }
  }

  function render() {
    syncHeaderActions();
    renderList();
  }

  listHost.append(h('div', { class: 'c-loading', text: '正在加载回收站…' }));
  try {
    items = (await window.stonemarkDesktop?.listProjectTrash?.()) || [];
    if (!ctx.isCurrent?.()) return;
    render();
  } catch {
    if (!ctx.isCurrent?.()) return;
    listHost.replaceChildren(h('div', { class: 'c-error', role: 'alert' }, [
      h('strong', { text: '回收站读取失败' }),
      h('p', { text: '暂时无法读取回收站列表，请检查工作区服务后重试。' }),
    ]));
  }
}
