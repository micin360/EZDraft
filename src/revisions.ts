/**
 * Revisions Mode (colored pages).
 *
 * While a revision is open and the mode is on, every edit is diffed against the previous text of
 * the element and the inserted characters are attributed to the current revision ([start, end, rev]
 * ranges per element). Deletions mark the whole line. Marks shift with later edits, so text keeps
 * the colour of the revision that wrote it. Revisions are locked in order
 * (White → Blue → Yellow → Green → Pink → Gold → Salmon) and the print module uses the marks for
 * asterisks in the margin and coloured page stripes.
 */
import { Block, BlockRevision, Project, Revision, REVISION_COLORS, revisionColor, uid } from './types';
import type { ScriptEditor } from './editor';
import { formatDate, nowIso } from './identity';
import { ask } from './fileio';

// ------------------------------------------------------------------ pure logic

export function textDiff(a: string, b: string): { p: number; oldEnd: number; newEnd: number } {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { p, oldEnd: a.length - s, newEnd: b.length - s };
}

/** Removes [s, e) from all ranges (splitting where needed). */
export function subtract(marks: [number, number, string][], s: number, e: number): [number, number, string][] {
  const out: [number, number, string][] = [];
  for (const [a, b, r] of marks) {
    if (b <= s || a >= e) out.push([a, b, r]);
    else {
      if (a < s) out.push([a, s, r]);
      if (b > e) out.push([e, b, r]);
    }
  }
  return out;
}

function tidy(marks: [number, number, string][]): [number, number, string][] {
  const sorted = marks.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number, string][] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (last && last[2] === m[2] && last[1] >= m[0]) last[1] = Math.max(last[1], m[1]);
    else out.push([m[0], m[1], m[2]]);
  }
  return out;
}

/**
 * Updates the revision marks of one element after its text changed from `oldText` to `newText`.
 * `rev` = current revision id while Revisions Mode is on, otherwise null (edit is not attributed).
 */
export function applyEdit(br: BlockRevision | undefined, oldText: string, newText: string, rev: string | null): BlockRevision | undefined {
  if (oldText === newText) return br;
  const { p, oldEnd, newEnd } = textDiff(oldText, newText);
  const delta = newText.length - oldText.length;
  const map = (x: number) => (x <= p ? x : x >= oldEnd ? x + delta : p);
  let marks: [number, number, string][] = (br?.m ?? []).map(([a, b, r]) => [map(a), map(b), r] as [number, number, string]);
  let line = br?.l;
  // The inserted text is new: it never inherits an older revision's colour.
  if (newEnd > p) marks = subtract(marks, p, newEnd);
  if (rev) {
    if (newEnd > p) marks.push([p, newEnd, rev]);
    else line = rev; // pure deletion: flag the line
  }
  marks = tidy(marks.filter(([a, b]) => b > a && a < newText.length)).map(([a, b, r]) => [a, Math.min(b, newText.length), r]);
  if (!marks.length && !line) return undefined;
  return line ? { m: marks, l: line } : { m: marks };
}

/** Latest (highest in list order) revision that touched an element, or null. */
export function blockRevision(br: BlockRevision | undefined, order: Map<string, number>): string | null {
  if (!br) return null;
  let best: string | null = null;
  let bestI = -1;
  for (const id of [...br.m.map((m) => m[2]), ...(br.l ? [br.l] : [])]) {
    const i = order.get(id) ?? -1;
    if (i > bestI) {
      bestI = i;
      best = id;
    }
  }
  return best;
}

export function nextRevision(list: Revision[]): Revision {
  const colorIndex = list.length + 1; // White is the original draft, the first revision is Blue
  const round = Math.floor(colorIndex / REVISION_COLORS.length);
  const base = REVISION_COLORS[colorIndex % REVISION_COLORS.length].name;
  return { id: 'r' + uid(), colorIndex, name: round ? `${base} ${round + 1}` : base, date: nowIso(), locked: false };
}

// ------------------------------------------------------------------ UI / editor integration

export interface RevisionsHost {
  editor: ScriptEditor;
  paperWrap: HTMLElement;
  project(): Project;
  change(): void;
}

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};
const safe = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '_');

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class Revisions {
  private last = new Map<string, string>();
  private layer: HTMLElement;
  private styleEl: HTMLStyleElement;
  private names = new Set<string>();
  private dlg: HTMLDialogElement;

  constructor(private host: RevisionsHost) {
    this.layer = h('div', 'rev-layer');
    host.paperWrap.append(this.layer);
    this.styleEl = h('style');
    document.head.append(this.styleEl);
    this.dlg = h('dialog', 'rev-dialog');
    this.dlg.addEventListener('click', (e) => e.target === this.dlg && this.dlg.close());
    document.body.append(this.dlg);
  }

  /** Accepts the current text as the baseline (after load or remote changes) without marking anything. */
  accept(blocks: Block[]) {
    this.last = new Map(blocks.map((b) => [b.id, b.text]));
  }

  /**
   * Attributes local edits since the last call. Returns true when marks changed. `attribute` false:
   * the marks only move with the text (a change that isn't a revision, e.g. a conflict marker removed).
   */
  track(blocks: Block[], attribute = true): boolean {
    const rs = this.host.project().revisions;
    const rev = attribute && rs.active && rs.current ? rs.current : null;
    let changed = false;
    for (const b of blocks) {
      const old = this.last.get(b.id) ?? '';
      if (old === b.text) continue;
      // A working note is no part of the script (#341, D-165): never a revision – its marks only move.
      const next = applyEdit(rs.marks[b.id], old, b.text, b.type === 'note' ? null : rev);
      if (JSON.stringify(next) !== JSON.stringify(rs.marks[b.id])) {
        if (next) rs.marks[b.id] = next;
        else delete rs.marks[b.id];
        changed = true;
      }
    }
    this.accept(blocks);
    return changed;
  }

  currentRevision(): Revision | undefined {
    const rs = this.host.project().revisions;
    return rs.list.find((r) => r.id === rs.current);
  }

  order(): Map<string, number> {
    return new Map(this.host.project().revisions.list.map((r, i) => [r.id, i]));
  }

  /** Highlights revised text and draws asterisks in the right margin. */
  paint() {
    const p = this.host.project();
    const rs = p.revisions;
    this.styleEl.textContent = rs.list
      .map((r) => `::highlight(rev-${safe(r.id)}) { background-color: ${revisionColor(r).paper}; text-decoration: underline 1px ${revisionColor(r).mark}; }`)
      .join('\n');

    const reg = registry();
    if (reg && HL) {
      const per = new Map<string, Range[]>();
      for (const [blockId, br] of Object.entries(rs.marks)) {
        if (this.host.editor.blockEl(blockId)?.dataset.type === 'note') continue; // a working note (D-165)
        for (const [a, b, r] of br.m) {
          const range = this.host.editor.rangeFor(blockId, a, b);
          if (!range || range.collapsed) continue;
          const name = `rev-${safe(r)}`;
          if (!per.has(name)) per.set(name, []);
          per.get(name)!.push(range);
        }
      }
      for (const n of this.names) if (!per.has(n)) reg.delete(n);
      const order = this.order();
      for (const [n, ranges] of per) {
        const hl = new HL(...ranges);
        // Later revisions win where ranges touch.
        hl.priority = order.get(rs.list.find((r) => `rev-${safe(r.id)}` === n)?.id ?? '') ?? 0;
        reg.set(n, hl);
      }
      this.names = new Set(per.keys());
    }
    this.paintAsterisks();
  }

  paintAsterisks() {
    const p = this.host.project();
    const rs = p.revisions;
    this.layer.replaceChildren();
    const wrap = this.host.paperWrap;
    const script = this.host.editor.root;
    if (!rs.list.length || !wrap.offsetParent) return;
    const zoom = parseFloat(getComputedStyle(wrap).getPropertyValue('--zoom')) || 1;
    const wr = wrap.getBoundingClientRect();
    const left = script.offsetLeft + script.offsetWidth - 52;
    const order = this.order();
    for (const [blockId, br] of Object.entries(rs.marks)) {
      const el = this.host.editor.blockEl(blockId);
      if (!el || el.dataset.type === 'note') continue; // a working note: no asterisk (D-165)
      const revId = blockRevision(br, order);
      const r = rs.list.find((x) => x.id === revId);
      if (!r) continue;
      const rects = this.host.editor.rangeFor(blockId, 0, el.textContent?.length ?? 0)?.getClientRects();
      const first = rects && rects.length ? rects[0] : el.getBoundingClientRect();
      const star = h('span', 'rev-star', '*');
      star.style.top = `${(first.top - wr.top) / zoom}px`;
      star.style.left = `${left}px`;
      star.style.color = revisionColor(r).mark;
      star.title = `${r.name} revize`;
      this.layer.append(star);
    }
  }

  // ------------------------------------------------------------------ commands

  setActive(on: boolean) {
    const rs = this.host.project().revisions;
    if (on && !rs.current) {
      const r = nextRevision(rs.list);
      rs.list.push(r);
      rs.current = r.id;
    }
    rs.active = on && !!rs.current;
    this.host.change();
  }

  lockAndNext() {
    const rs = this.host.project().revisions;
    const cur = this.currentRevision();
    if (cur) cur.locked = true;
    const r = nextRevision(rs.list);
    rs.list.push(r);
    rs.current = r.id;
    rs.active = true;
    this.host.change();
  }

  async clearAll(): Promise<boolean> {
    if (!(await ask('Vymazat všechny revize a jejich barevné značky? Text scénáře zůstane beze změny.'))) return false;
    const p = this.host.project();
    p.revisions = { active: false, current: null, list: [], marks: {} };
    this.host.change();
    return true;
  }

  /** Dialog with the revision list, mode switch and lock button. */
  openDialog(onDone: () => void) {
    const rs = this.host.project().revisions;
    const d = this.dlg;
    const cur = this.currentRevision();
    const next = nextRevision(rs.list);
    const form = h('form');
    form.method = 'dialog';
    form.append(h('h2', '', 'Revize (barevné stránky)'));
    form.append(
      h(
        'p',
        'muted small',
        'Se zapnutým revizním režimem se veškerý nově psaný nebo upravený text označí barvou aktuální revize a v okraji dostane hvězdičku. Pořadí barev: Bílá → Modrá → Žlutá → Zelená → Růžová → Zlatá → Lososová.',
      ),
    );

    const toggle = h('label', 'rev-toggle');
    const cb = h('input');
    cb.type = 'checkbox';
    cb.checked = rs.active;
    toggle.append(cb, h('span', '', cur ? `Revizní režim – píšete do revize: ${cur.name}` : `Revizní režim (začne revize ${next.name})`));
    cb.addEventListener('change', () => {
      this.setActive(cb.checked);
      this.openDialog(onDone);
      onDone();
    });
    form.append(toggle);

    const list = h('div', 'rev-list');
    const white = h('div', 'rev-item');
    white.append(h('span', 'rev-chip'), h('strong', '', 'Bílá'), h('span', 'muted small', 'původní verze'));
    (white.firstChild as HTMLElement).style.background = REVISION_COLORS[0].paper;
    list.append(white);
    const counts = new Map<string, number>();
    const notes = new Set(this.host.project().blocks.filter((b) => b.type === 'note').map((b) => b.id));
    for (const [id, br] of Object.entries(rs.marks)) if (!notes.has(id)) for (const [, , r] of br.m) counts.set(r, (counts.get(r) ?? 0) + 1);
    for (const r of rs.list) {
      const row = h('div', 'rev-item' + (r.id === rs.current ? ' current' : ''));
      const chip = h('span', 'rev-chip');
      chip.style.background = revisionColor(r).paper;
      chip.style.borderColor = revisionColor(r).mark;
      const state = r.locked ? '🔒 uzamčená' : r.id === rs.current ? (rs.active ? '✏️ právě se píše' : 'otevřená (režim vypnutý)') : '';
      row.append(chip, h('strong', '', r.name), h('span', 'muted small', `${formatDate(r.date)} · ${counts.get(r.id) ?? 0} úprav · ${state}`));
      list.append(row);
    }
    form.append(list);

    const actions = h('div', 'dlg-actions');
    const lock = h('button', 'btn', cur ? `Zamknout „${cur.name}“ a začít „${next.name}“` : `Začít revizi „${next.name}“`);
    lock.type = 'button';
    lock.addEventListener('click', () => {
      if (cur) this.lockAndNext();
      else this.setActive(true);
      this.openDialog(onDone);
      onDone();
    });
    const clear = h('button', 'btn danger', 'Vymazat revize');
    clear.type = 'button';
    clear.disabled = !rs.list.length;
    clear.addEventListener('click', async () => {
      if (await this.clearAll()) {
        this.openDialog(onDone);
        onDone();
      }
    });
    const close = h('button', 'btn primary', 'Hotovo');
    close.value = 'close';
    actions.append(clear, h('span', 'spacer'), lock, close);
    form.append(actions);
    d.replaceChildren(form);
    if (!d.open) d.showModal();
  }
}
