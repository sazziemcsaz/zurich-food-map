/** Builds an element. Text always goes in as text, never as HTML. */
export function h(tag, props = {}, ...children) {
  const { class: className, ...rest } = props;
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(rest)) {
    if (k.startsWith('on')) node[k] = v;
    else if (v != null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat(3).filter((c) => c != null && c !== false));
  return node;
}
