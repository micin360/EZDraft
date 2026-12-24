/**
 * A view drawn anew around an element that stays (#598, D-211): the focused card of the Beat Board is the very
 * same element after a redraw, so screen readers don't take it for another one and read it whole again. Its
 * ancestors stay too (an element moved in the page loses the focus); everything else is replaced.
 */

/** The elements from `el` up to the child of `root`, outermost first; null = not inside `root`. */
function path(el: Element, root: Element | null): Element[] | null {
  const out: Element[] = [];
  for (let n: Element | null = el; n && n !== root; n = n.parentElement) out.unshift(n);
  return out.length && out[0].parentElement === root ? out : null;
}

/** `el` gets the attributes of `from`; those in `skip` stay as they are. */
function copyAttrs(el: Element, from: Element, skip: readonly string[]) {
  for (const { name } of [...el.attributes]) if (!skip.includes(name) && !from.hasAttribute(name)) el.removeAttribute(name);
  for (const { name, value } of [...from.attributes]) if (!skip.includes(name) && el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/**
 * `root` shows `fresh` instead of its children, `keep` (inside `root`) standing for `its` (inside `fresh`): it
 * gets its content and attributes, except those in `skip`. False = not possible (either is missing, or they
 * don't lie equally deep in the same elements): everything is replaced.
 */
export function swapKeeping(root: Element, fresh: Element[], keep: Element | null, its: Element | null, skip: readonly string[] = []): boolean {
  const old = keep && path(keep, root);
  const now = its && path(its, null);
  if (!old || !now || old.length !== now.length || !fresh.includes(now[0]) || old.some((el, i) => el.tagName !== now[i].tagName)) {
    root.replaceChildren(...fresh);
    return false;
  }
  let into = root;
  let nodes: ChildNode[] = fresh;
  old.forEach((el, i) => {
    const at = nodes.indexOf(now[i] as ChildNode);
    for (const n of [...into.childNodes]) if (n !== el) n.remove();
    for (const n of nodes.slice(0, at)) into.insertBefore(n, el);
    for (const n of nodes.slice(at + 1)) into.append(n);
    nodes = [...now[i].childNodes];
    copyAttrs(el, now[i], el === keep ? skip : []);
    into = el;
  });
  into.replaceChildren(...nodes);
  return true;
}
