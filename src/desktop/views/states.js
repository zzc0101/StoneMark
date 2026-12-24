import { h, button } from '../ui/components.js';
import { navigate } from '../ui/router.js';
import { iconEl } from '../ui/icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgNode(tag, attrs = {}, children = []) {
  const node = document.createElementNS
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child) node.append(child);
  }
  return node;
}

/**
 * 克制的叠石线描 SVG 插画，基于 currentColor 与主题语义变量，兼容宣纸/深松墨双主题。
 */
function renderStateSketch(kind) {
  const baseProps = {
    class: 'c-stone-sketch-svg',
    viewBox: '0 0 160 88',
    width: '160',
    height: '88',
    fill: 'none',
    'aria-hidden': 'true',
  };
  const strokeMain = { stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  const strokeSoft = { stroke: 'currentColor', 'stroke-width': '1.2', 'stroke-dasharray': '3 3', opacity: '0.42', 'stroke-linecap': 'round' };
  const strokeAccent = { stroke: 'var(--clay, #C95B3A)', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

  if (kind === 'empty') {
    return h('div', { class: 'c-quiet-empty-icon', 'aria-hidden': 'true' }, [iconEl('folder', { size: 20 })]);
  }
  if (kind === 'missing') {
    return svgNode('svg', baseProps, [
      svgNode('line', { x1: '24', y1: '72', x2: '136', y2: '72', ...strokeSoft }),
      svgNode('rect', { x: '42', y: '52', width: '64', height: '16', rx: '8', ...strokeMain, opacity: '0.78' }),
      svgNode('rect', { x: '54', y: '34', width: '44', height: '14', rx: '7', ...strokeSoft }),
      svgNode('rect', { x: '74', y: '24', width: '36', height: '14', rx: '7', transform: 'rotate(-8 92 31)', ...strokeAccent }),
      svgNode('path', { d: 'M116 26l6-6M122 26l-6-6', ...strokeAccent, opacity: '0.75' }),
    ]);
  }
  if (kind === 'offline') {
    return svgNode('svg', baseProps, [
      svgNode('line', { x1: '24', y1: '72', x2: '136', y2: '72', ...strokeSoft }),
      svgNode('rect', { x: '34', y: '44', width: '34', height: '24', rx: '8', ...strokeMain, opacity: '0.8' }),
      svgNode('rect', { x: '92', y: '44', width: '34', height: '24', rx: '8', ...strokeMain, opacity: '0.8' }),
      svgNode('path', { d: 'M68 56h7M85 56h7', ...strokeMain, opacity: '0.6' }),
      svgNode('path', { d: 'M77 48l6 16', ...strokeAccent }),
    ]);
  }
  if (kind === 'page-missing') {
    return svgNode('svg', baseProps, [
      svgNode('path', { d: 'M54 18h36l16 16v38a4 4 0 0 1-4 4H54a4 4 0 0 1-4-4V22a4 4 0 0 1 4-4Z', ...strokeMain, opacity: '0.78' }),
      svgNode('path', { d: 'M90 18v16h16', ...strokeMain, opacity: '0.6' }),
      svgNode('rect', { x: '62', y: '46', width: '32', height: '12', rx: '6', ...strokeSoft }),
      svgNode('circle', { cx: '78', cy: '36', r: '3.5', ...strokeAccent }),
    ]);
  }
  if (kind === 'interrupted') {
    return svgNode('svg', baseProps, [
      svgNode('line', { x1: '26', y1: '72', x2: '134', y2: '72', ...strokeSoft }),
      svgNode('rect', { x: '36', y: '48', width: '40', height: '16', rx: '8', ...strokeMain, opacity: '0.82' }),
      svgNode('rect', { x: '86', y: '48', width: '38', height: '16', rx: '8', ...strokeSoft }),
      svgNode('path', { d: 'M76 26v14M84 26v14', ...strokeAccent }),
      svgNode('circle', { cx: '80', cy: '33', r: '14', ...strokeMain, opacity: '0.35' }),
    ]);
  }
  return svgNode('svg', baseProps, [
    svgNode('path', { d: 'M80 18 110 29v18c0 14-12 24-30 29-18-5-30-15-30-29V29l30-11Z', ...strokeMain, opacity: '0.8' }),
    svgNode('path', { d: 'M69 44h22', ...strokeAccent }),
    svgNode('circle', { cx: '80', cy: '44', r: '12', ...strokeSoft }),
  ]);
}

const cards = [
  ['empty', '尚未选择要打开的原型项目', '未选择项目', '从项目列表中选择任意原型即可进入画布预览与标注评审。', '返回项目列表', 'projects', () => navigate('/projects')],
  ['missing', '这个目录不在了', '项目找不到', '原来的目录被移动或重命名。重新选择位置后，评审记录仍会保留。', '重新定位', 'locate', () => { navigate('/projects/manage'); }],
  ['offline', '本机服务没有启动', '服务断开', '画布还能查看；保存标注和验收需要服务连接。', '重试连接', 'refresh', () => void window.stonemarkDesktop?.retry?.()],
  ['page-missing', '登记页面文件缺失', '页面缺失', '该页面已登记，但对应文件当前无法打开。可以检查页面清单或重新选择项目目录。', '查看页面清单', 'projects', () => navigate('/projects/manage')],
  ['interrupted', 'AI 交接中断', '交接中断', '已回报的结果会保留。打开交接页检查未完成的问题。', '查看交接', 'arrow-right', () => navigate('/handoff')],
  ['network', '原型请求被拦截', '网络受限', '请求来源不在允许列表中。确认来源后可到设置检查网络规则。', '查看设置', 'settings', () => navigate('/settings')],
];

export function mountStates(root) {
  const grid = h('div', { class: 'c-states' });
  for (const [kind, title, label, description, action, iconName, onClick] of cards) {
    grid.append(h('article', { class: 'c-statecard', dataset: { stateKind: kind } }, [
      h('div', { class: 'c-state-sketch' }, [
        renderStateSketch(kind),
        h('div', { class: 'c-state-sketch-caption' }, [
          h('b', { text: title }),
          h('span', { text: label }),
        ]),
      ]),
      h('div', { class: 'c-t', text: label }),
      h('div', { class: 'c-d', text: description }),
      h('div', { class: 'c-row' }, button([iconEl(iconName), h('span', { text: action })], { onClick })),
    ]));
  }
  root.replaceChildren(h('div', { class: 'c-states-page' }, [
    h('header', { class: 'c-page-head' }, [
      h('h1', { text: '状态与异常处理' }),
      h('p', { class: 'c-lead', text: '每种异常都会说明原因、影响范围，以及可直接执行的恢复方式。' }),
    ]),
    h('section', { class: 'c-states-content' }, [grid]),
  ]));
}
