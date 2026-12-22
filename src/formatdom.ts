/**
 * Formatted text in the page (#353, D-175): a piece of text with a format is a `<span class="fm fm-b …">` (and
 * `data-hl` for a highlight) – the element's text and every offset stay as they are, only the drawing changes.
 * Used by the editor and by the printed pages. No logic of the marks here (textmarks.ts).
 */
import { STYLE_KINDS, isHlColor, sameFormat, type Format, type Run, type StyleKind } from './textmarks';

export const FM_CLASS = 'fm';
const CLS: Record<StyleKind, string> = { bold: 'fm-b', italic: 'fm-i', underline: 'fm-u', strike: 'fm-s' };

/** Whether a node is a span of formatted text. */
export const isFmSpan = (n: Node | null | undefined): n is HTMLElement => !!n && n.nodeType === 1 && (n as HTMLElement).tagName === 'SPAN' && (n as HTMLElement).classList.contains(FM_CLASS);

/** The class of the character a footnote's mark stands after (#359; the number is drawn by CSS after it). */
export const FN_CLASS = 'fm-fn';

/** A span of formatted text. */
export function fmSpan(t: string, f: Format): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = [FM_CLASS, ...STYLE_KINDS.filter((k) => f[k]).map((k) => CLS[k]), ...(f.fn ? [FN_CLASS] : [])].join(' ');
  if (isHlColor(f.highlight)) s.dataset.hl = f.highlight;
  if (f.fn) {
    s.dataset.fn = f.fn.id;
    s.dataset.fnText = f.fn.text;
  }
  s.textContent = t;
  return s;
}

/** The format a span draws. */
export function spanFormat(el: HTMLElement): Format {
  const f: Format = {};
  for (const k of STYLE_KINDS) if (el.classList.contains(CLS[k])) f[k] = true;
  const hl = el.dataset.hl;
  if (isHlColor(hl)) f.highlight = hl;
  if (el.classList.contains(FN_CLASS) && el.dataset.fn) f.fn = { id: el.dataset.fn, text: el.dataset.fnText ?? '' };
  return f;
}

/** The nodes that draw pieces of text (plain text as text nodes). */
export function runNodes(runs: readonly Run[]): Node[] {
  return runs.map((r) => (STYLE_KINDS.some((k) => r.f[k]) || r.f.highlight || r.f.fn ? fmSpan(r.t, r.f) : document.createTextNode(r.t)));
}

/**
 * The pieces of text an element draws now (`skip`: its other marks without text, e.g. page breaks). null = it
 * holds something else (a node the browser put there).
 */
export function domRuns(el: HTMLElement, skip: (n: Node) => boolean): Run[] | null {
  const out: Run[] = [];
  const push = (t: string, f: Format) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && sameFormat(last.f, f)) last.t += t;
    else out.push({ t, f });
  };
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) push(n.nodeValue ?? '', {});
    else if (isFmSpan(n)) {
      if (Array.from(n.childNodes).some((c) => c.nodeType !== 3)) return null;
      push(n.textContent ?? '', spanFormat(n));
    } else if (n.nodeName === 'BR' || skip(n)) continue;
    else return null;
  }
  return out;
}

/** Whether two lists of pieces draw the same. */
export function sameRuns(a: readonly Run[], b: readonly Run[]): boolean {
  return a.length === b.length && a.every((r, i) => r.t === b[i].t && sameFormat(r.f, b[i].f));
}

/** The text nodes of an element in order (also those inside spans of formatted text). */
export function textNodes(el: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

/**
 * The node of the element's own children before which something goes that must sit right before `t` (a text
 * node): `t` itself, or its span – split there when `t` is not its first text.
 */
export function topBefore(el: HTMLElement, t: ChildNode): ChildNode {
  const p = t.parentNode;
  if (!p || p === el || !isFmSpan(p)) return t;
  if (t === p.firstChild) return p;
  const tail = p.cloneNode(false) as HTMLElement;
  for (let n: Node | null = t; n; ) {
    const next: Node | null = n.nextSibling;
    tail.append(n);
    n = next;
  }
  p.after(tail);
  return tail;
}

/** The next node among the element's own children after a text node (beyond its span). */
export function nextAfter(el: HTMLElement, t: Node): Node | null {
  if (t.nextSibling) return t.nextSibling;
  const p = t.parentNode;
  return p && p !== el && isFmSpan(p) ? p.nextSibling : null;
}

/** The previous node among the element's own children before a text node (beyond its span). */
export function prevBefore(el: HTMLElement, t: Node): Node | null {
  if (t.previousSibling) return t.previousSibling;
  const p = t.parentNode;
  return p && p !== el && isFmSpan(p) ? p.previousSibling : null;
}

/** The text node at the edge of a node: itself, or the last / first text of a span. */
export function edgeText(n: Node | null, last: boolean): Text | null {
  if (!n) return null;
  if (n.nodeType === 3) return n as Text;
  if (isFmSpan(n)) {
    const t = last ? n.lastChild : n.firstChild;
    return t && t.nodeType === 3 ? (t as Text) : null;
  }
  return null;
}
