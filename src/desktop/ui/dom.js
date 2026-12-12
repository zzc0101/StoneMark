/** 创建 DOM 元素；文本默认作为文本节点写入，避免把内容解释为 HTML。 */
export function h(tag, props = {}, children = []) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (name === 'class' || name === 'className') element.className = value;
    else if (name === 'text') element.textContent = value ?? '';
    else if (name === 'dataset' && value) Object.assign(element.dataset, value);
    else if (name.startsWith('on') && typeof value === 'function') element.addEventListener(name.slice(2).toLowerCase(), value);
    else if (name === 'style' && value && typeof value === 'object') Object.assign(element.style, value);
    else if (name in element && !name.startsWith('aria-') && !name.startsWith('data-') && name !== 'role') element[name] = value;
    else if (value !== false && value != null) element.setAttribute(name, value === true ? '' : String(value));
  }
  append(element, children);
  return element;
}

function append(parent, children) {
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** 以 DocumentFragment 安全组合节点和文本。 */
export function frag(...children) {
  const fragment = document.createDocumentFragment();
  append(fragment, children);
  return fragment;
}
