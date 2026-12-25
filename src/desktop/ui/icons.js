/** 统一 16×16 线性 SVG 图标库（stroke-width=1.5，圆角端点与折角）。 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 原型阶段兼容字符图标表（供历史调用方兼容保留）。 */
export const icons = Object.freeze({
  close: '×',
  search: '⌕',
  next: '›',
  previous: '‹',
  more: '···',
  check: '✓',
  plus: '+',
  arrow: '→',
  dot: '●',
  warning: '!',
});

export function icon(name, label) {
  const glyph = icons[name] || icons.more;
  return { glyph, label: label || name };
}

/**
 * 声明式 16×16 线性图标几何定义。
 * 每项为 [tagName, attrs] 数组，同时用于安全 SVG 字符串与 DOM 节点生成。
 */
const ICON_SHAPES = Object.freeze({
  // 方向与展开
  'chevron-left': [
    ['path', { d: 'M10 3.5 5.5 8l4.5 4.5' }],
  ],
  'chevron-right': [
    ['path', { d: 'M6 3.5 10.5 8 6 12.5' }],
  ],
  'chevron-down': [
    ['path', { d: 'M3.5 6 8 10.5 12.5 6' }],
  ],
  'arrow-left': [
    ['path', { d: 'M13 8H3.5' }],
    ['path', { d: 'M7.5 4 3.5 8l4 4' }],
  ],
  'arrow-right': [
    ['path', { d: 'M3 8h9.5' }],
    ['path', { d: 'M8.5 4 12.5 8l-4 4' }],
  ],
  'arrow-up': [
    ['path', { d: 'M8 13V3.5' }],
    ['path', { d: 'M4 7.5 8 3.5l4 4' }],
  ],
  'arrow-down': [
    ['path', { d: 'M8 3v9.5' }],
    ['path', { d: 'M4 8.5 8 12.5l4-4' }],
  ],
  refresh: [
    ['path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.3-3.4' }],
    ['path', { d: 'M13.2 2.8v2.7h-2.7' }],
  ],
  compare: [
    ['rect', { x: '2.2', y: '3', width: '11.6', height: '10', rx: '1.5' }],
    ['path', { d: 'M8 3v10' }],
    ['path', { d: 'M4.5 6.5h1.5M10 9.5h1.5' }],
  ],
  folder: [
    ['path', { d: 'M2.2 4.5a1.3 1.3 0 0 1 1.3-1.3h2.9l1.3 1.4h4.8a1.3 1.3 0 0 1 1.3 1.3v5.6a1.3 1.3 0 0 1-1.3 1.3H3.5a1.3 1.3 0 0 1-1.3-1.3V4.5Z' }],
  ],

  // 基础操作
  plus: [
    ['path', { d: 'M8 3.2v9.6' }],
    ['path', { d: 'M3.2 8h9.6' }],
  ],
  minus: [
    ['path', { d: 'M3.2 8h9.6' }],
  ],
  close: [
    ['path', { d: 'M4 4l8 8' }],
    ['path', { d: 'M12 4l-8 8' }],
  ],
  more: [
    ['circle', { cx: '3.5', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '8', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '12.5', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
  ],
  ellipsis: [
    ['circle', { cx: '3.5', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '8', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '12.5', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
  ],
  search: [
    ['circle', { cx: '7.2', cy: '7.2', r: '4.5' }],
    ['path', { d: 'M10.6 10.6 13.5 13.5' }],
  ],
  locate: [
    ['circle', { cx: '8', cy: '8', r: '3.8' }],
    ['path', { d: 'M8 1.8v2.1M8 12.1v2.1M1.8 8h2.1M12.1 8h2.1' }],
    ['circle', { cx: '8', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
  ],
  check: [
    ['path', { d: 'M3.2 8.4 6.5 11.7 13 4.8' }],
  ],
  info: [
    ['circle', { cx: '8', cy: '4.8', r: '0.95', fill: 'currentColor', stroke: 'none' }],
    ['path', { d: 'M8 7.6v4.4' }],
  ],
  warning: [
    ['path', { d: 'M8 4.2v4.6' }],
    ['circle', { cx: '8', cy: '11.6', r: '0.95', fill: 'currentColor', stroke: 'none' }],
  ],
  list: [
    ['path', { d: 'M5.6 4.2h7.6M5.6 8h7.6M5.6 11.8h7.6' }],
    ['circle', { cx: '2.9', cy: '4.2', r: '0.85', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '2.9', cy: '8', r: '0.85', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '2.9', cy: '11.8', r: '0.85', fill: 'currentColor', stroke: 'none' }],
  ],
  'list-checks': [
    ['path', { d: 'M2.3 4.8 3.6 6.1 6.1 3.4' }],
    ['path', { d: 'M8 4.8h5.5' }],
    ['path', { d: 'M2.3 10.9 3.6 12.2 6.1 9.5' }],
    ['path', { d: 'M8 10.9h5.5' }],
  ],
  fit: [
    ['path', { d: 'M2.5 5.4V3.5a1 1 0 0 1 1-1h1.9' }],
    ['path', { d: 'M10.6 2.5h1.9a1 1 0 0 1 1 1v1.9' }],
    ['path', { d: 'M13.5 10.6v1.9a1 1 0 0 1-1 1h-1.9' }],
    ['path', { d: 'M5.4 13.5H3.5a1 1 0 0 1-1-1v-1.9' }],
    ['rect', { x: '6', y: '6', width: '4', height: '4', rx: '0.8' }],
  ],
  'zoom-in': [
    ['circle', { cx: '7.2', cy: '7.2', r: '4.5' }],
    ['path', { d: 'M10.6 10.6 13.5 13.5' }],
    ['path', { d: 'M7.2 5.2v4M5.2 7.2h4' }],
  ],
  'zoom-out': [
    ['circle', { cx: '7.2', cy: '7.2', r: '4.5' }],
    ['path', { d: 'M10.6 10.6 13.5 13.5' }],
    ['path', { d: 'M5.2 7.2h4' }],
  ],
  'scroll-page': [
    ['path', { d: 'M8 2.2v11.6' }],
    ['path', { d: 'M5.4 4.8 8 2.2l2.6 2.6' }],
    ['path', { d: 'M5.4 11.2 8 13.8l2.6-2.6' }],
    ['path', { d: 'M2.2 8h2.4M11.4 8h2.4' }],
  ],
  maximize: [
    ['path', { d: 'M9.8 2.5h3.7v3.7' }],
    ['path', { d: 'M13.3 2.7 9.2 6.8' }],
    ['path', { d: 'M6.2 13.5H2.5V9.8' }],
    ['path', { d: 'M2.7 13.3 6.8 9.2' }],
  ],

  // 主题、分享、设置与侧栏
  sun: [
    ['circle', { cx: '8', cy: '8', r: '2.9' }],
    ['path', { d: 'M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.15 1.15M11.25 11.25l1.15 1.15M12.4 3.6l-1.15 1.15M4.75 11.25 3.6 12.4' }],
  ],
  moon: [
    ['path', { d: 'M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8Z' }],
  ],
  globe: [
    ['circle', { cx: '8', cy: '8', r: '5.8' }],
    ['path', { d: 'M2.2 8h11.6' }],
    ['path', { d: 'M8 2.2a8.4 8.4 0 0 1 2.4 5.8A8.4 8.4 0 0 1 8 13.8a8.4 8.4 0 0 1-2.4-5.8A8.4 8.4 0 0 1 8 2.2Z' }],
  ],
  share: [
    ['path', { d: 'M8 2.4v7' }],
    ['path', { d: 'M5.4 5 8 2.4 10.6 5' }],
    ['path', { d: 'M3 9v3a1.6 1.6 0 0 0 1.6 1.6h6.8A1.6 1.6 0 0 0 13 12V9' }],
  ],
  settings: [
    ['path', { d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' }],
    ['circle', { cx: '5.5', cy: '4.5', r: '1.4', fill: 'var(--surface, #F9F4E8)' }],
    ['circle', { cx: '10.5', cy: '8', r: '1.4', fill: 'var(--surface, #F9F4E8)' }],
    ['circle', { cx: '6.8', cy: '11.5', r: '1.4', fill: 'var(--surface, #F9F4E8)' }],
  ],
  'sidebar-toggle': [
    ['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.8' }],
    ['path', { d: 'M6 2.5v11' }],
  ],
  'panel-right': [
    ['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.8' }],
    ['path', { d: 'M10 2.5v11' }],
  ],

  // 设备与视口
  monitor: [
    ['rect', { x: '2', y: '2.5', width: '12', height: '8.5', rx: '1.4' }],
    ['path', { d: 'M6 13.5h4M8 11v2.5' }],
  ],
  laptop: [
    ['rect', { x: '3', y: '3.2', width: '10', height: '7.4', rx: '1.2' }],
    ['path', { d: 'M1.8 12.6h12.4' }],
  ],
  tablet: [
    ['rect', { x: '3.2', y: '2', width: '9.6', height: '12', rx: '1.5' }],
    ['path', { d: 'M7.2 11.8h1.6' }],
  ],
  smartphone: [
    ['rect', { x: '4.5', y: '1.8', width: '7', height: '12.4', rx: '1.5' }],
    ['path', { d: 'M7.2 12h1.6' }],
  ],

  // 版本时间与场景图层
  clock: [
    ['circle', { cx: '8', cy: '8', r: '5.8' }],
    ['path', { d: 'M8 4.8V8l2.2 1.4' }],
  ],
  history: [
    ['path', { d: 'M2.5 8a5.5 5.5 0 1 0 1.4-3.7L2.5 5.6' }],
    ['path', { d: 'M2.5 2.8v2.8h2.8' }],
    ['path', { d: 'M8 5.2V8l2 1.3' }],
  ],
  layers: [
    ['path', { d: 'M8 2.4 13.6 5.4 8 8.4 2.4 5.4 8 2.4Z' }],
    ['path', { d: 'M2.4 8.2 8 11.2 13.6 8.2' }],
    ['path', { d: 'M2.4 10.9 8 13.9 13.6 10.9' }],
  ],

  // 录制与媒体控制
  record: [
    ['circle', { cx: '8', cy: '8', r: '5.5' }],
    ['circle', { cx: '8', cy: '8', r: '2.3', fill: 'currentColor', stroke: 'none' }],
  ],
  play: [
    ['path', { d: 'M5.2 3.5 12.4 8 5.2 12.5V3.5Z' }],
  ],
  pause: [
    ['rect', { x: '4', y: '3.2', width: '2.6', height: '9.6', rx: '0.8' }],
    ['rect', { x: '9.4', y: '3.2', width: '2.6', height: '9.6', rx: '0.8' }],
  ],
  stop: [
    ['rect', { x: '4', y: '4', width: '8', height: '8', rx: '1.3' }],
  ],

  // 评审、AI、版本与编辑
  sparkles: [
    ['path', { d: 'M8 2.2 9.4 6.1 13.3 7.5 9.4 8.9 8 12.8 6.6 8.9 2.7 7.5 6.6 6.1 8 2.2Z' }],
    ['path', { d: 'M12.5 2.4v2M11.5 3.4h2' }],
  ],
  branch: [
    ['circle', { cx: '4.5', cy: '3.6', r: '1.6' }],
    ['circle', { cx: '4.5', cy: '12.4', r: '1.6' }],
    ['circle', { cx: '11.5', cy: '6', r: '1.6' }],
    ['path', { d: 'M4.5 5.2v5.6M11.5 7.6v.4a2.8 2.8 0 0 1-2.8 2.8H6.1' }],
  ],
  image: [
    ['rect', { x: '2.2', y: '3', width: '11.6', height: '10', rx: '1.6' }],
    ['circle', { cx: '5.6', cy: '6.2', r: '1' }],
    ['path', { d: 'M2.8 11.4 6.2 8.2 9 10.8 11 9 13.4 11.4' }],
  ],
  trash: [
    ['path', { d: 'M2.8 4.4h10.4' }],
    ['path', { d: 'M6 4.4V3.1a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.3' }],
    ['path', { d: 'M4.2 4.4l.6 8.1a1.3 1.3 0 0 0 1.3 1.2h3.8a1.3 1.3 0 0 0 1.3-1.2l.6-8.1' }],
    ['path', { d: 'M6.6 7.2v3.8M9.4 7.2v3.8' }],
  ],
  edit: [
    ['path', { d: 'M11.1 2.7a1.5 1.5 0 0 1 2.2 2.2L6.2 12l-3 .8.8-3 7.1-7.1Z' }],
    ['path', { d: 'M9.7 4.1 11.9 6.3' }],
  ],
  copy: [
    ['rect', { x: '5.4', y: '5.4', width: '8', height: '8', rx: '1.4' }],
    ['path', { d: 'M10.6 5.4V3.8A1.4 1.4 0 0 0 9.2 2.4H3.8A1.4 1.4 0 0 0 2.4 3.8v5.4a1.4 1.4 0 0 0 1.4 1.4h1.6' }],
  ],
  external: [
    ['path', { d: 'M9.5 2.8h3.7v3.7' }],
    ['path', { d: 'M13.1 2.9 7.5 8.5' }],
    ['path', { d: 'M11.8 9v2.8a1.4 1.4 0 0 1-1.4 1.4H4.2a1.4 1.4 0 0 1-1.4-1.4V5.6a1.4 1.4 0 0 1 1.4-1.4H7' }],
  ],
  eye: [
    ['path', { d: 'M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z' }],
    ['circle', { cx: '8', cy: '8', r: '1.8' }],
  ],
  hand: [
    ['path', { d: 'M6.2 8.2V3.6a.9.9 0 0 1 1.8 0v3.6' }],
    ['path', { d: 'M8 6.8V2.8a.9.9 0 0 1 1.8 0v4.4' }],
    ['path', { d: 'M9.8 7.2V4.1a.9.9 0 0 1 1.8 0v4.8a4.2 4.2 0 0 1-4.2 4.3h-.6a3.5 3.5 0 0 1-3-1.7L2.5 9.2a.9.9 0 0 1 1.5-1l1.2 1.2' }],
  ],
  annotate: [
    ['path', { d: 'M3 4.2A1.6 1.6 0 0 1 4.6 2.6h6.8A1.6 1.6 0 0 1 13 4.2v5.4a1.6 1.6 0 0 1-1.6 1.6H7.2l-2.9 2.2v-2.2h-.3A1 1 0 0 1 3 10.2V4.2Z' }],
    ['path', { d: 'M5.8 6.4h4.4M5.8 8.6h2.8' }],
  ],
  present: [
    ['rect', { x: '2', y: '2.8', width: '12', height: '8.2', rx: '1.5' }],
    ['path', { d: 'M8 11v2.6M5.4 13.6h5.2' }],
    ['path', { d: 'M6.8 5.4 9.9 6.9 6.8 8.4V5.4Z' }],
  ],
  swap: [
    ['path', { d: 'M3 5.5h9.5' }],
    ['path', { d: 'M9.8 3.2 12.5 5.5 9.8 7.8' }],
    ['path', { d: 'M13 10.5H3.5' }],
    ['path', { d: 'M6.2 8.2 3.5 10.5 6.2 12.8' }],
  ],
  undo: [
    ['path', { d: 'M5.4 4.2 2.6 7l2.8 2.8' }],
    ['path', { d: 'M3.2 7h6.3a3.3 3.3 0 0 1 0 6.6H7.2' }],
  ],
  redo: [
    ['path', { d: 'M10.6 4.2 13.4 7l-2.8 2.8' }],
    ['path', { d: 'M12.8 7H6.5a3.3 3.3 0 0 0 0 6.6h2.3' }],
  ],

  // 标注目标与矢量批注工具图标（统一 16×16, stroke-width=1.5）
  'target-element': [
    ['path', { d: 'M7 12.2H3.8a1.3 1.3 0 0 1-1.3-1.3V3.8a1.3 1.3 0 0 1 1.3-1.3h7.1a1.3 1.3 0 0 1 1.3 1.3V7' }],
    ['path', { d: 'M8.5 8.5 13.6 10.4l-2.3.9-.9 2.3L8.5 8.5Z' }],
  ],
  'text-select': [
    ['path', { d: 'M2.4 4.2h6.8M2.4 8h5.2M2.4 11.8h6.4' }],
    ['path', { d: 'M11 3h2.6M11 13h2.6M12.3 3v10' }],
  ],
  'region-select': [
    ['path', { d: 'M2.5 5.6V3.5a1 1 0 0 1 1-1h2.1' }],
    ['path', { d: 'M10.4 2.5h2.1a1 1 0 0 1 1 1v2.1' }],
    ['path', { d: 'M13.5 10.4v2.1a1 1 0 0 1-1 1h-2.1' }],
    ['path', { d: 'M5.6 13.5H3.5a1 1 0 0 1-1-1v-2.1' }],
    ['path', { d: 'M8 5.8v4.4M5.8 8h4.4' }],
  ],
  'page-full': [
    ['rect', { x: '2.8', y: '2', width: '10.4', height: '12', rx: '1.5' }],
    ['path', { d: 'M2.8 5.4h10.4' }],
    ['path', { d: 'M5.4 8.4h5.2M5.4 11h3.6' }],
  ],
  cursor: [
    ['path', { d: 'M3.6 2.4 12.8 8l-4.1.9-1.8 4.2L3.6 2.4Z' }],
  ],
  'rect-select': [
    ['rect', { x: '2.4', y: '3.2', width: '11.2', height: '9.6', rx: '1.4' }],
  ],
  ellipse: [
    ['ellipse', { cx: '8', cy: '8', rx: '5.8', ry: '4.4' }],
  ],
  'arrow-up-right': [
    ['path', { d: 'M3.5 12.5 12.5 3.5' }],
    ['path', { d: 'M6.2 3.5h6.3v6.3' }],
  ],
  highlighter: [
    ['path', { d: 'M9.8 2.6 13.4 6.2 8.4 11.2 4.8 7.6 9.8 2.6Z' }],
    ['path', { d: 'M4.8 7.6 3.4 10.6 5.4 12.6 8.4 11.2' }],
    ['path', { d: 'M2.4 13.8h11.2' }],
  ],
  type: [
    ['path', { d: 'M3.2 4.2V3h9.6v1.2' }],
    ['path', { d: 'M8 3v10' }],
    ['path', { d: 'M5.8 13h4.4' }],
  ],
  redact: [
    ['rect', { x: '2.2', y: '3.2', width: '11.6', height: '9.6', rx: '1.5' }],
    ['path', { d: 'M6.2 3.2 2.4 7M10.4 3.2 3.2 10.4M13.6 4.2 5.2 12.6M13.6 8.4 9.4 12.6' }],
  ],
  pen: [
    ['path', { d: 'M10.8 2.6a1.6 1.6 0 0 1 2.3 2.3l-6 6-3 .7.7-3 6-6Z' }],
    ['path', { d: 'M2.4 13.4c2.2 0 2.6-1.4 4.8-1.4 1.6 0 2.4 1.4 6.4 1.4' }],
  ],

  // 壳层主导航图标（同样统一 16×16, stroke-width=1.5）
  home: [
    ['path', { d: 'M2.5 7.2 8 2.5l5.5 4.7' }],
    ['path', { d: 'M4 6.2v6.6a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V6.2' }],
    ['path', { d: 'M6.6 13.8V9.6h2.8v4.2' }],
  ],
  projects: [
    ['path', { d: 'M2.2 4.5a1.3 1.3 0 0 1 1.3-1.3h2.9l1.3 1.4h4.8a1.3 1.3 0 0 1 1.3 1.3v5.6a1.3 1.3 0 0 1-1.3 1.3H3.5a1.3 1.3 0 0 1-1.3-1.3V4.5Z' }],
  ],
  workbench: [
    ['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.5' }],
    ['path', { d: 'M2 6h12M6.2 6v7.5' }],
  ],
  board: [
    ['rect', { x: '2', y: '2.5', width: '3.2', height: '10.5', rx: '0.9' }],
    ['rect', { x: '6.4', y: '2.5', width: '3.2', height: '7.2', rx: '0.9' }],
    ['rect', { x: '10.8', y: '2.5', width: '3.2', height: '9', rx: '0.9' }],
  ],
  flows: [
    ['circle', { cx: '4', cy: '4', r: '1.7' }],
    ['circle', { cx: '12', cy: '8', r: '1.7' }],
    ['circle', { cx: '4', cy: '12', r: '1.7' }],
    ['path', { d: 'M5.7 4.6 10.3 7.2M5.7 11.4 10.3 8.8' }],
  ],
  delivery: [
    ['path', { d: 'M8 2.2 13.4 5v6L8 13.8 2.6 11V5L8 2.2Z' }],
    ['path', { d: 'M2.6 5 8 7.8 13.4 5M8 7.8v6' }],
  ],
});

export const ICON_NAMES = Object.freeze(Object.keys(ICON_SHAPES));

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeOpts(optsOrClass) {
  if (typeof optsOrClass === 'string') return { className: optsOrClass };
  return optsOrClass && typeof optsOrClass === 'object' ? optsOrClass : {};
}

const ICON_ALIASES = Object.freeze({
  arrowLeft: 'arrow-left',
  arrowRight: 'arrow-right',
  arrowUp: 'arrow-up',
  arrowDown: 'arrow-down',
  chevronLeft: 'chevron-left',
  chevronRight: 'chevron-right',
  chevronDown: 'chevron-down',
  sidebarToggle: 'sidebar-toggle',
  panelRight: 'panel-right',
  demo: 'sparkles',
  sliders: 'settings',
  desktop: 'monitor',
  mobile: 'smartphone',
  language: 'globe',
  listChecks: 'list-checks',
});

function resolveName(name) {
  if (typeof name !== 'string') return 'more';
  if (Object.prototype.hasOwnProperty.call(ICON_SHAPES, name)) return name;
  const aliased = ICON_ALIASES[name];
  if (aliased && Object.prototype.hasOwnProperty.call(ICON_SHAPES, aliased)) return aliased;
  return 'more';
}

function buildClassName(extra) {
  const trimmed = typeof extra === 'string' ? extra.trim() : '';
  return trimmed ? `c-svg-icon ${trimmed}` : 'c-svg-icon';
}

function createSvgNode(doc, tag) {
  if (typeof doc?.createElementNS === 'function') {
    return doc.createElementNS(SVG_NS, tag);
  }
  return doc.createElement(tag);
}

/**
 * 返回指定图标的 DOM `<svg class="c-svg-icon ...">` 节点。
 * @param {string} name 图标名（见 ICON_NAMES）
 * @param {string|{className?: string, size?: number, strokeWidth?: number, ariaLabel?: string, doc?: Document}} [classNameOrOpts]
 * @returns {SVGSVGElement}
 */
export function iconEl(name, classNameOrOpts = '') {
  const opts = normalizeOpts(classNameOrOpts);
  const doc = opts.doc || globalThis.document;
  const resolved = resolveName(name);
  const size = Number(opts.size) > 0 ? Number(opts.size) : 16;
  const strokeWidth = Number(opts.strokeWidth) > 0 ? Number(opts.strokeWidth) : 1.5;
  const svg = createSvgNode(doc, 'svg');
  svg.setAttribute('class', buildClassName(opts.className));
  svg.setAttribute('data-icon', resolved);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (opts.ariaLabel) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', String(opts.ariaLabel));
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  for (const [tag, attrs] of ICON_SHAPES[resolved]) {
    const child = createSvgNode(doc, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, String(v));
    }
    svg.append(child);
  }
  return svg;
}

/**
 * 返回指定图标的安全 `<svg ...>` 字符串（若 `opts.asNode === true` 则返回 DOM 节点）。
 * @param {string} name 图标名（见 ICON_NAMES）
 * @param {string|{className?: string, size?: number, strokeWidth?: number, ariaLabel?: string, asNode?: boolean, doc?: Document}} [opts]
 * @returns {string|SVGSVGElement}
 */
export function svgIcon(name, opts = {}) {
  const normalized = normalizeOpts(opts);
  if (normalized.asNode) return iconEl(name, normalized);
  const resolved = resolveName(name);
  const size = Number(normalized.size) > 0 ? Number(normalized.size) : 16;
  const strokeWidth = Number(normalized.strokeWidth) > 0 ? Number(normalized.strokeWidth) : 1.5;
  const cls = escapeAttr(buildClassName(normalized.className));
  const a11y = normalized.ariaLabel
    ? ` role="img" aria-label="${escapeAttr(normalized.ariaLabel)}"`
    : ' aria-hidden="true"';
  const body = ICON_SHAPES[resolved]
    .map(([tag, attrs]) => {
      const pairs = Object.entries(attrs)
        .map(([k, v]) => `${k}="${escapeAttr(v)}"`)
        .join(' ');
      return `<${tag} ${pairs}/>`;
    })
    .join('');
  return `<svg class="${cls}" data-icon="${resolved}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${a11y}>${body}</svg>`;
}
