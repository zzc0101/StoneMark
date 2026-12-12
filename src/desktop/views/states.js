import { h, button } from '../ui/components.js';
import { navigate } from '../ui/router.js';

const cards = [
  ['还没有项目', '第一次打开', '还没有打开过项目。选一个 HTML 目录，或者从最近项目继续。', '打开项目', () => window.stonemarkViewBridge?.openProject()],
  ['这个目录不在了', '项目找不到', '原来的目录被移动或重命名。重新选择位置后，评审记录仍会保留。', '重新定位', () => { navigate('/projects/manage'); }],
  ['本机服务没有启动', '服务断开', '画布还能查看；保存标注和验收需要服务连接。', '重试连接', () => void window.stonemarkDesktop?.retry?.()],
  ['登记页面文件缺失', '页面缺失', '该页面已登记，但对应文件当前无法打开。可以检查页面清单或重新选择项目目录。', '查看页面清单', () => navigate('/projects/manage')],
  ['AI 交接中断', '交接中断', '已回报的结果会保留。打开交接页检查未完成的问题。', '查看交接', () => navigate('/handoff')],
  ['原型请求被拦截', '网络受限', '请求来源不在允许列表中。确认来源后可到设置检查网络规则。', '查看设置', () => navigate('/settings')],
];

export function mountStates(root) {
  const grid = h('div', { class: 'c-states' });
  for (const [title, label, description, action, onClick] of cards) {
    grid.append(h('article', { class: 'c-statecard' }, [
      h('div', { class: 'c-thumb2' }, [h('b', { text: title }), h('span', { text: '异常场景示例' })]),
      h('div', { class: 'c-t', text: label }),
      h('div', { class: 'c-d', text: description }),
      h('div', { class: 'c-row' }, button(action, { onClick })),
    ]));
  }
  root.replaceChildren(h('div', { class: 'c-states-page' }, [
    h('header', { class: 'c-page-head' }, [
      h('div', { class: 'c-kicker', text: 'STATES / 状态与异常' }),
      h('h1', { text: '每一种“不对劲”，都说清发生了什么、下一步做什么' }),
      h('p', { class: 'c-lead', text: '异常提示会说明发生了什么、会影响什么，以及接下来可以做什么。' }),
    ]),
    h('section', { class: 'c-states-content' }, [grid]),
  ]));
}
