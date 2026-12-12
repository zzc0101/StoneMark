/** 原型使用的轻量字符图标，调用方须提供可访问名称。 */
export const icons = Object.freeze({
  close: '×', search: '⌕', next: '›', previous: '‹', more: '···',
  check: '✓', plus: '+', arrow: '→', dot: '●', warning: '!',
});

export function icon(name, label) {
  const glyph = icons[name] || icons.more;
  return { glyph, label: label || name };
}
