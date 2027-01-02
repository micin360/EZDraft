/**
 * ScriptNotes – flag any text in the script with a tagged note.
 *
 *  - notes are anchored to element ids + character offsets + the flagged text, so they follow
 *    the line through edits, saves and new drafts (shown by searching the quoted text; drawing never changes the place, #849)
 *  - flagged text is highlighted with the CSS Custom Highlight API (no DOM changes inside the
 *    contenteditable), and coloured flags are drawn in the page margin
 *  - the side panel lists all notes, filters by tag / draft / resolved, and holds team replies
 *  - tags (name + colour) can be added, renamed, recoloured and removed
 */
import { NoteTag, Project, ScriptNote, uid } from './types';
import type { ScriptEditor } from './editor';
import { authorSlot, formatDate, getAuthor, giveAuthor, nowIso } from './identity';
import type { LostEdit } from './goneedit';
import { renderThread } from './thread';
import { notify } from './fileio';
import { askDelete, goesOn, holdsHere } from './askdelete';
import { aroundField, openModal, typingTarget } from './focusreturn';
import { afterClick } from './leftbehind';
import { redrawKeeping } from './redraw';
import { showText } from './domwrite';
import { clashed, composingIn, fieldPlace, followProject, movedRange, syncActive } from './livefield';
import { mergeTyped } from './local/mergetext';
import { iso, stripInvisible, clipText } from './shorttext';
import { openNotes } from './report';
import { plural } from './workspacestatus';
import { canHighlight, dropHighlight, HL_IN, setHighlight } from './highlights';
import { notePlace } from './research';

export interface ScriptNotesHost {
  editor: ScriptEditor;
  paperWrap: HTMLElement;
  panel: HTMLElement;
  project(): Project;
  /** Note data changed (marks the document dirty). */
  change(): void;
  /** Show / hide the side panel in the layout. */
  showPanel(open: boolean): void;
  /** Number of open (unresolved) notes, for the toolbar badge. */
  count(n: number): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
}

const safe = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '_');

function rgba(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return `rgba(245, 196, 81, ${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  return b;
}

export class ScriptNotes {
  private flags: HTMLElement;
  private styleEl: HTMLStyleElement;
  private listEl: HTMLElement;
  private chipsEl: HTMLElement;
  private searchEl: HTMLInputElement;
  private resolvedEl: HTMLInputElement;
  private draftEl: HTMLSelectElement;
  private countEl: HTMLElement;
  private noteDlg: HTMLDialogElement;
  private tagDlg: HTMLDialogElement;
  private active: string | null = null;
  private filter = new Set<string>();
  private expanded = new Set<string>();
  private orphans = new Set<string>();
  private changedText = new Set<string>();
  private hlNames = new Set<string>();
  isOpen = false;

  constructor(private host: ScriptNotesHost) {
    this.flags = h('div', 'sn-flags');
    host.paperWrap.append(this.flags);
    this.styleEl = h('style');
    this.styleEl.id = 'sn-style';
    document.head.append(this.styleEl);

    const p = host.panel;
    p.innerHTML = `
      <div class="sn-head">
        <strong>ScriptNotes</strong><span class="sn-count"></span><span class="spacer"></span>
        <button type="button" class="btn primary sn-add">+ Poznámka</button>
        <button type="button" class="btn sn-tags">Štítky</button>
        <button type="button" class="btn icon sn-close panel-close" aria-label="Zavřít panel (Esc)">×</button>
      </div>
      <div class="sn-filters">
        <div class="sn-chips" role="group" aria-label="Filtrovat podle štítku"></div>
        <input type="search" class="sn-search" placeholder="Hledat v poznámkách…" aria-label="Hledat v poznámkách" />
        <div class="sn-row">
          <select class="sn-draft" aria-label="Verze"></select>
          <label class="sn-check"><input type="checkbox" class="sn-resolved" /> Vyřešené</label>
        </div>
      </div>
      <div class="sn-list"></div>`;
    this.listEl = p.querySelector('.sn-list')!;
    this.chipsEl = p.querySelector('.sn-chips')!;
    this.searchEl = p.querySelector('.sn-search')!;
    this.resolvedEl = p.querySelector('.sn-resolved')!;
    this.draftEl = p.querySelector('.sn-draft')!;
    this.countEl = p.querySelector('.sn-count')!;
    p.querySelector('.sn-add')!.addEventListener('click', () => this.addFromSelection());
    p.querySelector('.sn-tags')!.addEventListener('click', () => this.openTagManager());
    p.querySelector('.sn-close')!.addEventListener('click', () => this.open(false));
    this.searchEl.addEventListener('input', () => this.renderList());
    this.resolvedEl.addEventListener('change', () => this.renderList());
    this.draftEl.addEventListener('change', () => this.renderList());
    // Keep the editor selection when pressing "+ Poznámka".
    p.querySelector('.sn-add')!.addEventListener('pointerdown', (e) => e.preventDefault());

    this.noteDlg = this.buildNoteDialog();
    this.tagDlg = this.buildTagDialog();
  }

  // ------------------------------------------------------------------ public API

  open(v: boolean) {
    this.isOpen = v;
    this.host.showPanel(v);
    if (v) this.renderList();
    requestAnimationFrame(() => this.layout());
  }

  toggle() {
    this.open(!this.isOpen);
  }

  /** Opens the panel on a note and selects its text (a notification – #357). */
  reveal(id: string) {
    this.focusNote(id, true);
  }

  /** The note's open dialog brought up to the project. */
  private followNote: (() => void) | null = null;

  /** Find the notes' words, repaint highlights and flags, update the panel. Call after the script changed. */
  refresh() {
    const p = this.host.project();
    this.findPlaces(p);
    this.updateStyles(p.noteTags);
    this.paint(p);
    this.renderFlags(p);
    if (this.isOpen) this.renderList();
    if (this.noteDlg.open) this.followNote?.();
    // The tags as they are now (#572), around what has the focus (#696).
    if (this.tagDlg.open) afterClick(() => this.tagDlg.open && this.renderTagRows(true));
    this.host.count(p.notes.filter((n) => !n.resolved).length);
  }

  /** Repositions the margin flags (zoom / resize). */
  layout() {
    this.renderFlags(this.host.project());
  }

  addFromSelection(given?: { blockId: string; start: number; end: number; quote: string } | null) {
    const anchor = given ?? this.host.editor.selectionAnchor();
    if (!anchor) {
      void notify('Nejdřív klikněte do řádku nebo označte text ve scénáři, ke kterému chcete poznámku připnout.');
      return;
    }
    this.openNoteDialog(null, anchor);
  }

  /** A new note with `text` written already, at the caret, else at the script's beginning; `saved` = it was made. */
  addWritten(text: string, saved: () => void) {
    const { editor } = this.host;
    const first = editor.blockOrder().keys().next().value;
    const quote = first === undefined ? '' : (editor.blockEl(first)?.textContent ?? '');
    const anchor = editor.selectionAnchor() ?? (first === undefined ? null : { blockId: first, start: 0, end: quote.length, quote });
    if (anchor) this.openNoteDialog(null, anchor, { text, saved });
  }

  // ------------------------------------------------------------------ anchoring & painting

  private tagOf(n: ScriptNote, tags = this.host.project().noteTags): NoteTag {
    return tags.find((t) => t.id === n.tag) ?? tags[0] ?? { id: 'none', name: 'Poznámka', color: '#f5c451' };
  }

  /** Where a note is shown now; the place in the project stays as it is. */
  private placeNow(n: ScriptNote) {
    return notePlace(this.host.editor.blockEl(n.blockId)?.textContent ?? '', n);
  }

  /** The user edited a note: it is saved where it is shown (#849). */
  private settle(n: ScriptNote) {
    if (!n.quote || !this.host.editor.blockEl(n.blockId)) return;
    const { start, end, lost } = this.placeNow(n);
    if (!lost) Object.assign(n, { start, end });
  }

  private findPlaces(p: Project) {
    this.orphans.clear();
    this.changedText.clear();
    for (const n of p.notes) {
      if (!this.host.editor.blockEl(n.blockId)) this.orphans.add(n.id);
      // The flagged words were rewritten: the note is shown on the line.
      else if (this.placeNow(n).lost) this.changedText.add(n.id);
    }
  }

  private updateStyles(tags: NoteTag[]) {
    showText(
      this.styleEl,
      tags.map((t) => `${HL_IN}::highlight(sn-${safe(t.id)}) { background-color: ${rgba(t.color, 0.3)}; }`).join('\n') +
        `\n${HL_IN}::highlight(sn-active) { background-color: rgba(255, 196, 0, 0.6); }`,
    );
  }

  private paint(p: Project) {
    if (!canHighlight()) return;
    const per = new Map<string, Range[]>();
    const active: Range[] = [];
    for (const n of p.notes) {
      if (n.resolved || this.orphans.has(n.id)) continue;
      const { start, end } = this.placeNow(n);
      const r = this.host.editor.rangeFor(n.blockId, start, end);
      if (!r || r.collapsed) continue;
      const name = `sn-${safe(this.tagOf(n, p.noteTags).id)}`;
      if (!per.has(name)) per.set(name, []);
      per.get(name)!.push(r);
      if (n.id === this.active) active.push(r.cloneRange());
    }
    for (const name of this.hlNames) if (!per.has(name)) dropHighlight(name);
    dropHighlight('sn-active');
    for (const [name, ranges] of per) setHighlight(name, ranges);
    if (active.length) setHighlight('sn-active', active, 1);
    this.hlNames = new Set(per.keys());
  }

  private renderFlags(p: Project) {
    const flags: HTMLElement[] = [];
    // All measured first, written at once (#708): a flag put in between makes the next one lay the page out again.
    const done = () => (flags.length || this.flags.firstChild) && this.flags.replaceChildren(...flags);
    const wrap = this.host.paperWrap;
    const script = this.host.editor.root;
    if (!p.notes.length || !wrap.offsetParent) return void done();
    const zoom = parseFloat(getComputedStyle(wrap).getPropertyValue('--zoom')) || 1;
    const wr = wrap.getBoundingClientRect();
    // Left page margin: always on screen, even when the paper is wider than the pane (split view).
    const left = script.offsetLeft + 14;
    const byBlock = new Map<string, ScriptNote[]>();
    for (const n of p.notes) {
      if (n.resolved || this.orphans.has(n.id)) continue;
      if (!byBlock.has(n.blockId)) byBlock.set(n.blockId, []);
      byBlock.get(n.blockId)!.push(n);
    }
    for (const [blockId, notes] of byBlock) {
      const { start, end } = this.placeNow(notes[0]);
      const r = this.host.editor.rangeFor(blockId, start, end);
      const rect = r?.getClientRects()[0] ?? this.host.editor.blockEl(blockId)?.getBoundingClientRect();
      if (!rect) continue;
      const top = (rect.top - wr.top) / zoom;
      notes.forEach((n, i) => {
        const tag = this.tagOf(n, p.noteTags);
        const f = btn('sn-flag' + (n.id === this.active ? ' active' : ''), '', `${tag.name}: ${n.text || n.quote}`);
        f.title = `${tag.name} – ${n.text || n.quote}${n.author ? ` (${n.author})` : ''}`;
        f.style.top = `${top + 1}px`;
        f.style.left = `${left + i * 14}px`;
        f.style.setProperty('--tag', tag.color);
        f.addEventListener('pointerdown', (e) => e.preventDefault());
        f.addEventListener('click', () => this.focusNote(n.id, false));
        flags.push(f);
      });
    }
    done();
  }

  private focusNote(id: string, jump: boolean) {
    const p = this.host.project();
    const n = p.notes.find((x) => x.id === id);
    if (!n) return;
    this.active = id;
    if (!this.isOpen) this.open(true);
    if (jump && !this.orphans.has(id)) {
      const { start, end } = this.placeNow(n);
      this.host.editor.selectRange(n.blockId, start, end);
    }
    this.paint(p);
    this.renderFlags(p);
    this.renderList();
    this.listEl.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------------ panel

  /** Draws the list again; a reply being written keeps its text (its draft), the focus and the caret (#572). */
  private renderList() {
    const a = document.activeElement;
    const field = (a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement) && this.listEl.contains(a) ? a : null;
    const id = field?.closest<HTMLElement>('[data-id]')?.dataset.id;
    const sel = field ? [field.selectionStart ?? 0, field.selectionEnd ?? 0] : [0, 0];
    const dir = field?.selectionDirection ?? undefined;
    // A button of a note: the focus goes to the same one again (its note deleted: nowhere, as before – #696).
    const acts = a instanceof HTMLButtonElement && this.listEl.contains(a) ? a.closest('.sn-actions') : null;
    const of = acts?.closest<HTMLElement>('[data-id]')?.dataset.id;
    const at = acts ? [...acts.querySelectorAll('button')].indexOf(a as HTMLButtonElement) : -1;
    this.drawList(id);
    if (of) this.listEl.querySelectorAll<HTMLElement>(`[data-id="${CSS.escape(of)}"] .sn-actions button`)[at]?.focus({ preventScroll: true });
    if (!field || !id) return;
    const again = this.listEl.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-id="${CSS.escape(id)}"] .${field.classList[0]}`);
    if (!again) return;
    again.focus({ preventScroll: true });
    again.setSelectionRange(sel[0], sel[1], dir);
  }

  /** `writing` = the note a reply is being written to: it stays in the list, whatever the filter says (#572). */
  private drawList(writing?: string) {
    const p = this.host.project();
    const tags = p.noteTags;
    const open = p.notes.filter((n) => !n.resolved).length;
    this.countEl.textContent = p.notes.length ? `${openNotes(open)} / ${p.notes.length}` : '';

    // Tag filter chips
    this.chipsEl.replaceChildren(
      ...tags.map((t) => {
        const c = btn('sn-chip', `${t.name} ${p.notes.filter((n) => this.tagOf(n, tags).id === t.id && !n.resolved).length}`);
        c.style.setProperty('--tag', t.color);
        c.setAttribute('aria-pressed', String(this.filter.has(t.id)));
        c.addEventListener('click', () => {
          if (this.filter.has(t.id)) this.filter.delete(t.id);
          else this.filter.add(t.id);
          this.renderList();
        });
        return c;
      }),
    );

    // Draft filter
    const drafts = [...new Set(p.notes.map((n) => n.draft).filter(Boolean))];
    const key = drafts.join('\u0000');
    if (this.draftEl.dataset.key !== key) {
      const cur = this.draftEl.value;
      this.draftEl.dataset.key = key;
      this.draftEl.replaceChildren(new Option('Všechny verze', ''), ...drafts.map((d) => new Option(d, d)));
      this.draftEl.value = drafts.includes(cur) ? cur : '';
    }

    const q = this.searchEl.value.trim().toLocaleLowerCase('cs');
    const draft = this.draftEl.value;
    const order = this.host.editor.blockOrder();
    const at = new Map(p.notes.map((n) => [n.id, this.orphans.has(n.id) ? n.start : this.placeNow(n).start]));
    const notes = p.notes
      .filter(
        (n) =>
          n.id === writing ||
          (!this.filter.size || this.filter.has(this.tagOf(n, tags).id)) &&
          (this.resolvedEl.checked || !n.resolved) &&
          (!draft || n.draft === draft) &&
          (!q || [n.text, n.quote, n.author, ...n.replies.map((r) => r.text)].join(' ').toLocaleLowerCase('cs').includes(q)),
      )
      .sort((a, b) => (order.get(a.blockId) ?? 1e9) - (order.get(b.blockId) ?? 1e9) || at.get(a.id)! - at.get(b.id)!);

    if (!notes.length) {
      const empty = h(
        'p',
        'sn-empty',
        p.notes.length
          ? 'Žádná poznámka neodpovídá filtru.'
          : 'Zatím žádné poznámky. Označte text ve scénáři a stiskněte „+ Poznámka“ (Ctrl+Shift+M), nebo klikněte pravým tlačítkem na označený text.',
      );
      this.listEl.replaceChildren(empty);
      return;
    }
    this.listEl.replaceChildren(...notes.map((n) => this.renderItem(n, tags)));
  }

  private renderItem(n: ScriptNote, tags: NoteTag[]): HTMLElement {
    const tag = this.tagOf(n, tags);
    const item = h('article', 'sn-item');
    item.dataset.id = n.id;
    item.style.setProperty('--tag', tag.color);
    item.classList.toggle('resolved', n.resolved);
    item.classList.toggle('active', n.id === this.active);

    const top = h('div', 'sn-item-top');
    top.append(h('span', 'sn-tag', tag.name));
    if (n.draft) top.append(h('span', 'sn-badge', n.draft));
    if (n.resolved) top.append(h('span', 'sn-badge ok', 'Vyřešeno'));
    if (this.orphans.has(n.id)) top.append(h('span', 'sn-badge warn', 'Řádek smazán'));
    else if (this.changedText.has(n.id)) top.append(h('span', 'sn-badge warn', 'Text se změnil'));
    item.append(top);
    if (n.quote) item.append(h('blockquote', 'sn-quote', n.quote.length > 180 ? clipText(n.quote, 180) + '…' : n.quote));
    if (n.text) item.append(h('div', 'sn-text', n.text));
    item.append(h('div', 'sn-meta', [n.author || 'Anonym', formatDate(n.created)].filter(Boolean).join(' · ')));

    const actions = h('div', 'sn-actions');
    const disc = btn('btn', `Diskuse (${n.replies.length})`);
    disc.setAttribute('aria-expanded', String(this.expanded.has(n.id)));
    disc.addEventListener('click', () => {
      if (this.expanded.has(n.id)) this.expanded.delete(n.id);
      else this.expanded.add(n.id);
      this.renderList();
    });
    const edit = btn('btn', 'Upravit');
    edit.addEventListener('click', () => this.openNoteDialog(n));
    const res = btn('btn', n.resolved ? 'Znovu otevřít' : 'Vyřešit');
    res.addEventListener('click', () => {
      const now = this.noteNow(n.id);
      if (!now) return;
      now.resolved = !n.resolved;
      this.settle(now);
      this.host.change();
      this.refresh();
    });
    const del = btn('btn danger', 'Smazat');
    del.addEventListener('click', () => void this.deleteNote(n));
    actions.append(disc, edit, res, del);
    item.append(actions);

    if (this.expanded.has(n.id)) {
      const t = h('div', 'sn-thread');
      renderThread(t, {
        comments: n.replies,
        placeholder: 'Odpovědět… (Ctrl+Enter odešle)',
        draftKey: `note:${n.id}`,
        onChange: () => {
          const now = this.noteNow(n.id);
          if (now) this.settle(now);
          this.host.change();
          disc.textContent = `Diskuse (${n.replies.length})`;
        },
      });
      item.append(t);
    }

    item.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button, textarea, input, .sn-thread')) return;
      this.focusNote(n.id, true);
    });
    return item;
  }

  private async deleteNote(n: ScriptNote) {
    // A reply a collaborator sends while asking is not deleted unseen (#575).
    const now = () => this.host.project().notes.find((x) => x.id === n.id);
    const answer = await askDelete({
      now: () => {
        const x = now();
        return x && [x.text, x.replies];
      },
      text: () => `Smazat poznámku „${iso(Array.from((now() ?? n).text || n.quote).slice(0, 80).join(''))}“ včetně diskuse?`,
      readOnly: () => document.body.classList.contains('read-only'),
    });
    if (!goesOn(answer, notify)) return;
    const p = this.host.project();
    p.notes = p.notes.filter((x) => x.id !== n.id);
    if (this.active === n.id) this.active = null;
    this.host.change();
    this.refresh();
  }

  /**
   * The note / tag as the project has it now (#572, as the Natáčení in #564): a collaborator's edit replaces the
   * lists while a dialog here is open – what is written never goes into the object it was opened with, which
   * nothing saves any more. Undefined = deleted meanwhile.
   */
  private noteNow(id: string): ScriptNote | undefined {
    return this.host.project().notes.find((x) => x.id === id);
  }
  private tagNow(id: string): NoteTag | undefined {
    return this.host.project().noteTags.find((x) => x.id === id);
  }

  // ------------------------------------------------------------------ note dialog

  private buildNoteDialog(): HTMLDialogElement {
    const d = h('dialog', 'sn-dialog');
    d.setAttribute('aria-labelledby', 'sn-note-title');
    d.innerHTML = `
      <form method="dialog">
        <h2 id="sn-note-title" class="sn-dlg-title"></h2>
        <blockquote class="sn-quote sn-dlg-quote"></blockquote>
        <div class="sn-dlg-tags" role="radiogroup" aria-label="Štítek"></div>
        <label>Poznámka <textarea name="text" rows="4" placeholder="Co je potřeba udělat, změnit nebo probrat?"></textarea></label>
        <label class="sn-dlg-author">Vaše jméno (uvidí ho tým u poznámek i v seznamu konfliktů) <input name="author" autocomplete="name" /></label>
        <div class="dlg-actions">
          <button type="button" class="btn" value="cancel">Zrušit</button>
          <button class="btn primary" value="save">Uložit</button>
        </div>
      </form>`;
    d.addEventListener('click', (e) => e.target === d && d.close());
    // Zrušit is a plain button (Enter in a field saves, never cancels).
    d.querySelector('button[value="cancel"]')?.addEventListener('click', () => d.close('cancel'));
    document.body.append(d);
    return d;
  }

  private openNoteDialog(note: ScriptNote | null, anchor?: { blockId: string; start: number; end: number; quote: string }, given?: { text: string; saved(): void }) {
    const here = holdsHere(notify);
    const p = this.host.project();
    const d = this.noteDlg;
    const form = d.querySelector('form')!;
    const text = form.elements.namedItem('text') as HTMLTextAreaElement;
    const author = form.elements.namedItem('author') as HTMLInputElement;
    const authorRow = d.querySelector<HTMLElement>('.sn-dlg-author')!;
    let tag = note ? this.tagOf(note).id : (p.noteTags[0]?.id ?? '');
    if (!this.followNote) text.addEventListener('compositionend', () => this.followNote?.()); // (the dialog is one)
    // As opened: saving writes only what was changed here (a collaborator's change of the other stays).
    const was = { text: note?.text ?? '', tag };
    const tagWas = note?.tag; // as stored (a tag that is gone shows as another one)
    /** Collaborator's versions of a place written differently here (recorded when it is saved). */
    const others: string[] = [];
    // A collaborator's change of the text shows in the open dialog, merged with what is written (#679).
    this.followNote = () => {
      const now = note && this.noteNow(note.id);
      if (!now || now.text === was.text || composingIn(text)) return;
      const m = mergeTyped(was.text, text.value, now.text);
      if (m.other !== undefined && !others.includes(m.other)) others.push(m.other);
      const [old, s, e, dir] = [text.value, text.selectionStart, text.selectionEnd, text.selectionDirection];
      text.value = m.text;
      text.setSelectionRange(...movedRange(old, m.text, s, e), dir);
      was.text = now.text;
    };

    d.querySelector('.sn-dlg-title')!.textContent = note ? 'Upravit ScriptNote' : 'Nová ScriptNote';
    const quote = note?.quote ?? anchor?.quote ?? '';
    const q = d.querySelector<HTMLElement>('.sn-dlg-quote')!;
    q.textContent = quote || '(celý řádek)';
    text.value = note?.text ?? given?.text ?? '';
    author.value = getAuthor();
    let who = authorSlot(); // whose name is asked for
    authorRow.hidden = !!getAuthor() || !!note;

    const tagsEl = d.querySelector<HTMLElement>('.sn-dlg-tags')!;
    const drawTags = () =>
      tagsEl.replaceChildren(
        ...this.host.project().noteTags.map((t) => {
          const c = btn('sn-chip', t.name);
          c.style.setProperty('--tag', t.color);
          c.setAttribute('role', 'radio');
          c.setAttribute('aria-checked', String(t.id === tag));
          c.setAttribute('aria-pressed', String(t.id === tag));
          c.addEventListener('click', () => {
            tag = t.id;
            drawTags();
          });
          return c;
        }),
      );
    drawTags();

    form.onsubmit = (e) => {
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (submitter?.value !== 'save') return;
      if (!here()) return e.preventDefault(); // (#775: the text stays to be copied)
      if (!note && !getAuthor() && (authorRow.hidden || who !== authorSlot())) {
        // Another account signed in since it was opened, without a name: asked now.
        e.preventDefault();
        author.value = '';
        authorRow.hidden = false;
        who = authorSlot();
        return author.focus();
      }
      if (!authorRow.hidden && author.value.trim()) giveAuthor(author.value);
      if (note) {
        const now = this.noteNow(note.id);
        if (now) {
          // The same field changed by a collaborator while the dialog was open (#679): both, or theirs into the conflicts.
          const place = (field: string) => ({ col: 'notes', item: note.id, field });
          const theirs = { text: now.text, tag: now.tag };
          this.followNote?.();
          if (text.value !== was.text) {
            const m = mergeTyped(was.text, stripInvisible(text.value).trim(), theirs.text); // D-120
            now.text = m.text;
            for (const other of m.other === undefined ? others : [...others, m.other]) clashed({ place: place('text'), kept: m.text, other });
          }
          if (tag !== was.tag) {
            now.tag = tag;
            if (theirs.tag !== tagWas) clashed({ place: place('tag'), kept: tag, other: theirs.tag });
          }
          if (now.text !== theirs.text || now.tag !== theirs.tag) this.settle(now);
          this.active = note.id;
        } else {
          const old = { ...note, text: was.text };
          this.host.lost?.('notes', old, 'text', text.value); // deleted meanwhile (#571)
        }
      } else if (anchor) {
        const n: ScriptNote = {
          id: uid(),
          ...anchor,
          tag,
          text: stripInvisible(text.value).trim(),
          author: getAuthor(),
          created: nowIso(),
          draft: p.meta.draftDate.trim() || 'Koncept',
          resolved: false,
          replies: [],
        };
        this.host.project().notes.push(n);
        this.active = n.id;
        given?.saved();
      }
      this.host.change();
      if (!this.isOpen) this.open(true);
      this.refresh();
    };
    openModal(d);
    text.focus();
  }

  // ------------------------------------------------------------------ tag manager

  private tagsPending = false;

  private buildTagDialog(): HTMLDialogElement {
    const d = h('dialog', 'sn-dialog');
    d.setAttribute('aria-labelledby', 'sn-tags-title');
    d.innerHTML = `
      <form method="dialog">
        <h2 id="sn-tags-title">Štítky ScriptNotes</h2>
        <p class="muted small">Barva a název se okamžitě projeví ve scénáři i v panelu.</p>
        <div class="sn-tag-rows"></div>
        <button type="button" class="btn sn-tag-add">+ Přidat štítek</button>
        <div class="dlg-actions"><button class="btn primary" value="close">Hotovo</button></div>
      </form>`;
    d.addEventListener('click', (e) => e.target === d && d.close());
    d.querySelector('.sn-tag-add')!.addEventListener('click', () => {
      const p = this.host.project();
      p.noteTags.push({ id: 't' + uid(), name: 'Nový štítek', color: '#9a9ca8' });
      this.host.change();
      this.renderTagRows();
      this.refresh();
      d.querySelector<HTMLInputElement>('.sn-tag-row:last-child input[type=text]')?.select();
    });
    d.addEventListener('focusout', () => setTimeout(() => afterClick(() => this.tagsPending && d.open && this.renderTagRows(true)), 0));
    document.body.append(d);
    return d;
  }

  private openTagManager() {
    this.renderTagRows();
    openModal(this.tagDlg);
  }

  /** `around` = a collaborator's change: what has the focus stays in the page (redraw.ts). */
  private renderTagRows(around = false) {
    const p = this.host.project();
    const rows = this.tagDlg.querySelector<HTMLElement>('.sn-tag-rows')!;
    const fresh = h('div');
    fresh.append(
      ...p.noteTags.map((t) => {
        const row = h('div', 'sn-tag-row');
        row.dataset.id = t.id;
        const color = h('input');
        color.type = 'color';
        color.value = /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#9a9ca8';
        color.setAttribute('aria-label', `Barva štítku ${t.name}`);
        let shown = t.color;
        color.addEventListener('input', () => {
          const now = this.tagNow(t.id);
          if (!now) return;
          const theirs = now.color;
          now.color = color.value;
          this.host.change();
          this.refresh();
          if (theirs !== shown) clashed({ kept: color.value, other: theirs }); // written over a collaborator's (#688)
          shown = color.value;
        });
        const name = h('input');
        name.type = 'text';
        name.value = t.name;
        name.setAttribute('aria-label', 'Název štítku');
        name.addEventListener('input', () => {
          const now = this.tagNow(t.id);
          if (!now) return; // deleted meanwhile (a tag is no item of the conflict list)
          now.name = stripInvisible(name.value); // D-120
          this.host.change();
          this.refresh();
        });
        followProject(fieldPlace(name, 'f', 'noteTags', `noteTags[${t.id}].name`), () => this.tagNow(t.id)?.name);
        const countNow = () => {
          const q = this.host.project();
          return q.notes.filter((n) => this.tagOf(n, q.noteTags).id === t.id).length;
        };
        const count = countNow();
        const del = btn('btn danger', 'Smazat', `Smazat štítek ${t.name}`);
        del.dataset.key = 'del';
        del.disabled = p.noteTags.length <= 1;
        del.addEventListener('click', async () => {
          const others = () => this.host.project().noteTags.filter((x) => x.id !== t.id);
          const to = others()[0];
          if (!to) return;
          if (countNow()) {
            // The notes only move; the name a collaborator gives the tag meanwhile would be lost (#575).
            const answer = await askDelete({
              now: () => this.tagNow(t.id)?.name,
              text: () => {
                const count = countNow();
                return `Štítek „${iso(this.tagNow(t.id)!.name)}“ má ${plural(count, 'poznámku', 'poznámky', 'poznámek')}. ${count === 1 ? 'Přesune' : 'Přesunou'} se pod „${iso((this.tagNow(to.id) ?? to).name)}“. Pokračovat?`;
              },
              readOnly: () => document.body.classList.contains('read-only'),
            });
            if (!goesOn(answer, notify)) return;
          }
          // The tags and notes as they are now (#572): a collaborator may have changed them while asking.
          const q = this.host.project();
          const rest = others();
          const target = rest.find((x) => x.id === to.id) ?? rest[0];
          if (!target) return;
          for (const n of q.notes) if (this.tagOf(n, q.noteTags).id === t.id) n.tag = target.id;
          q.noteTags = rest;
          this.filter.delete(t.id);
          this.host.change();
          aroundField(() => this.renderTagRows());
          this.refresh();
        });
        row.append(color, name, h('span', 'sn-tag-count', String(count)), del);
        return row;
      }),
    );
    if (!around) rows.replaceChildren(...fresh.childNodes);
    // (False = the tag written in is gone: drawn once the field is left.)
    else this.tagsPending = !redrawKeeping(rows, fresh, () => this.tagDlg.querySelector<HTMLElement>('.sn-tag-add')?.focus());
    // (A colour being picked is left alone: it shows the project's once it is left.)
    const a = typingTarget(this.tagDlg);
    if (around && a instanceof HTMLInputElement && a.type === 'color' && rows.contains(a)) this.tagsPending = true;
  }
}
