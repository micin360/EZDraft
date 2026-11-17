/** Collaborators' cursors and selections in the script, plus avatars in the toolbar. */
import type { ScriptEditor } from '../editor';
import type { Peer } from './transport';

function div(cls: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
}

export class CursorLayer {
  private layer: HTMLElement;
  private peers: Peer[] = [];

  constructor(
    private editor: ScriptEditor,
    private wrap: HTMLElement,
  ) {
    this.layer = div('peer-layer');
    wrap.append(this.layer);
  }

  set(peers: Peer[]) {
    this.peers = peers;
    this.render();
  }

  clear() {
    this.peers = [];
    this.layer.replaceChildren();
  }

  render() {
    this.layer.replaceChildren();
    if (!this.peers.length || !this.wrap.offsetParent) return;
    const zoom = parseFloat(getComputedStyle(this.wrap).getPropertyValue('--zoom')) || 1;
    const wr = this.wrap.getBoundingClientRect();
    const pos = (r: DOMRect) => ({ left: (r.left - wr.left) / zoom, top: (r.top - wr.top) / zoom, width: r.width / zoom, height: r.height / zoom });

    for (const p of this.peers) {
      const c = p.cursor;
      if (!c) continue;
      const el = this.editor.blockEl(c.blockId);
      if (!el) continue;
      const len = el.textContent?.length ?? 0;
      const start = Math.min(c.start, len);
      const end = Math.min(c.end, len);
      if (end > start) {
        const r = this.editor.rangeFor(c.blockId, start, end);
        for (const rect of Array.from(r?.getClientRects() ?? [])) {
          const s = div('peer-sel');
          const q = pos(rect);
          Object.assign(s.style, { left: `${q.left}px`, top: `${q.top}px`, width: `${q.width}px`, height: `${q.height}px`, background: p.color });
          this.layer.append(s);
        }
      }
      const caretRange = this.editor.rangeFor(c.blockId, end, end);
      let rect = caretRange?.getClientRects()[0];
      if (!rect) {
        const b = el.getBoundingClientRect();
        rect = new DOMRect(b.left, b.top, 0, Math.min(b.height, 18));
      }
      const q = pos(rect);
      const caret = div('peer-caret');
      Object.assign(caret.style, { left: `${q.left - 1}px`, top: `${q.top}px`, height: `${Math.max(q.height, 14)}px`, background: p.color });
      const tag = div('peer-tag', p.name);
      tag.style.background = p.color;
      caret.append(tag);
      this.layer.append(caret);
    }
  }
}

export function renderAvatars(host: HTMLElement, peers: Peer[]) {
  // One avatar per person (a person may be connected from two windows).
  const people = new Map<string, Peer>();
  for (const p of peers) if (!people.has(p.uid)) people.set(p.uid, p);
  host.replaceChildren(
    ...[...people.values()].map((p) => {
      const a = document.createElement('span');
      a.className = 'avatar';
      a.style.setProperty('--ring', p.color);
      a.title = `${p.name}${p.view === 'editor' ? '' : p.view === 'beats' ? ' (Beat Board)' : ' (nástěnka)'}`;
      if (p.photo) {
        const img = document.createElement('img');
        img.src = p.photo;
        img.alt = p.name;
        img.referrerPolicy = 'no-referrer';
        a.append(img);
      } else {
        a.textContent = p.name
          .split(/\s+/)
          .map((w) => w[0] ?? '')
          .join('')
          .slice(0, 2)
          .toUpperCase();
      }
      return a;
    }),
  );
  host.hidden = people.size === 0;
}
