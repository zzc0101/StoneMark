import { navigate } from './router.js';
import { translateText } from './i18n.js';

const pageItems = [
  ['首页', '/'], ['导入项目', '/import'], ['我的项目', '/projects'], ['项目管理', '/projects/manage'],
  ['回收站', '/projects/trash'], ['工作台', '/workbench'], ['标注', '/workbench/annotate'],
  ['录制流程', '/workbench/record'], ['演示模式', '/present'], ['问题看板', '/board'],
  ['验收对比', '/compare'], ['只读评审', '/share/viewer'],
  ['流程与回放', '/flows'], ['交给 AI', '/handoff'], ['导出与评审包', '/delivery'],
  ['设置与诊断', '/settings'], ['状态与异常', '/states'],
];
let projectItems = [];
let issueItems = [];
let overlay;
let input;
let list;
let activeIndex = 0;
let trigger;
const paletteCanvasOwner = Symbol('command-palette');
let opening = false;

export function setSources(sources = {}) {
  if (Array.isArray(sources.projects)) {
    projectItems = sources.projects.map((project) => [project.name || '最近项目', '/projects', `项目 ${project.path || ''}`]);
  }
  if (Array.isArray(sources.issues)) {
    issueItems = sources.issues.map((issue) => [issue.title, `/issues/${encodeURIComponent(issue.id)}`, '问题']);
  }
}

export async function openPalette() {
  if (opening || (overlay && !overlay.hidden)) return;
  opening = true;
  trigger = document.activeElement;
  try {
    await window.stonemarkReviewCanvas?.suspend(paletteCanvasOwner);
    if (!overlay) createOverlay();
    overlay.hidden = false;
    overlay.classList.add('c-show');
    input.value = '';
    activeIndex = 0;
    renderItems();
    input.focus();
  } finally { opening = false; }
}

export function closePalette() {
  if (!overlay || overlay.hidden) return false;
  overlay.classList.remove('c-show');
  overlay.hidden = true;
  void window.stonemarkReviewCanvas?.restore(paletteCanvasOwner).then(() => {
    if (trigger && trigger !== document.body && trigger.isConnected) trigger.focus?.();
    else void window.stonemarkDesktop?.focusCanvas?.();
  });
  return true;
}

function createOverlay() {
  overlay = document.createElement('div');
  overlay.className = 'c-cmdk';
  overlay.hidden = true;
  overlay.innerHTML = '<div class="c-cmdk-box"><input aria-label="搜索页面、项目或问题" placeholder="搜索页面、项目或问题…" autocomplete="off"><div class="c-cmdk-list" role="listbox"></div><div class="c-cmdk-foot"><span>↑↓ 选择</span><span>回车打开</span><span>Esc 关闭</span></div></div>';
  document.querySelector('.c-app').append(overlay);
  input = overlay.querySelector('input');
  list = overlay.querySelector('.c-cmdk-list');
  input.addEventListener('input', () => { activeIndex = 0; renderItems(); });
  overlay.addEventListener('keydown', handleKeydown);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) closePalette(); });
}

function visibleItems() {
  const query = input.value.trim().toLocaleLowerCase();
  return [...pageItems.map(([name, path]) => [name, path, '页面']), ...projectItems, ...issueItems]
    .filter(([name, path, kind]) => `${name} ${translateText(name)} ${path} ${kind} ${translateText(kind)}`.toLocaleLowerCase().includes(query));
}

function renderItems() {
  const items = visibleItems();
  activeIndex = Math.min(activeIndex, Math.max(items.length - 1, 0));
  list.replaceChildren();
  if (!items.length) { list.textContent = '没有匹配的页面或问题'; return; }
  items.forEach(([name, path, kind], index) => {
    const item = document.createElement('div');
    item.className = `c-cmdk-item${index === activeIndex ? ' c-on' : ''}`;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(index === activeIndex));
    item.dataset.path = path;
    const label = document.createElement('span');
    label.textContent = name;
    item.append(label);
    if (kind) {
      const badge = document.createElement('span');
      badge.className = 'c-g';
      badge.textContent = kind;
      item.append(badge);
    }
    item.addEventListener('click', () => { closePalette(); navigate(path); });
    list.append(item);
  });
}

function handleKeydown(event) {
  if (overlay.hidden) return;
  const items = visibleItems();
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    activeIndex = (activeIndex + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % Math.max(items.length, 1);
    renderItems();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    list.querySelectorAll('[data-path]')[activeIndex]?.click();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closePalette();
  }
}
