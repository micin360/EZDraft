/**
 * Citations in the script (#284, D-149): the cited text is marked with the CSS Custom Highlight API (no DOM
 * changes inside the contenteditable – the script's text never changes) and a „❝“ mark in the right page
 * margin; the mark's menu shows the citation in the project's style and edits / removes it. „Vložit citaci“
 * (Ctrl/⌘+Shift+K, the script's context menu, Soubor ▾ → Rešerše) picks a source for the selected text.
 *
 * Every change is one step of the script's Zpět / Znovu (the host records it – the script stays as it is).
 */
import type { Citation, Project, Reference } from './types';
import type { ScriptEditor } from './editor';
import { anchorCite, citeOf, citesFull, entryOf, filterRefs, lettersOf, refById, researchOf, addCite, deleteCite, updateCite } from './research';
import { plain } from './citations';
import { refName } from './researchview';
import { showContextMenu, type MenuItem } from './contextmenu';
import { LOCATOR_MAX } from './types';
import { clipText } from './shorttext';
import { tellOver } from './formsave';

export const CITE_KEY = 'Ctrl+Shift+K';

export interface CiteHost {
  editor: ScriptEditor;
  paperWrap: HTMLElement;
  project(): Project;
  readOnly(): boolean;
  /** Runs a change of the research as one step of the script's Zpět / Znovu; false = nothing changed. */
  step(f: (p: Project) => boolean): boolean;
  say(text: string): void;
  /** Shows a source in the Rešerše workspace. */
  openRef(id: string): void;
  /** The Rešerše workspace (to add or import sources). */
  openResearch(): void;
}

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class CiteMarks {
  private marks: HTMLElement;
  private dlg: HTMLDialogElement | null = null;

  constructor(private host: CiteHost) {
    this.marks = h('div', 'cite-marks');
    host.paperWrap.append(this.marks);
  }

  /** Where each citation is now (only those still anchored in a shown element). */
  private anchored(p: Project): { c: Citation; start: number; end: number }[] {
    const out: { c: Citation; start: number; end: number }[] = [];
    for (const c of researchOf(p).cites) {
      const el = this.host.editor.blockEl(c.blockId);
      if (!el) continue;
      const at = anchorCite(el.textContent ?? '', c);
      if (at && at.end > at.start) out.push({ c, ...at });
    }
    return out;
  }

  /** Repaints the marked text and the margin marks (after the script or the research changed, zoom, resize). */
  refresh() {
    const p = this.host.project();
    const list = this.anchored(p);
    const reg = registry();
    if (reg && HL) {
      const ranges: Range[] = [];
      for (const a of list) {
        const r = this.host.editor.rangeFor(a.c.blockId, a.start, a.end);
        if (r && !r.collapsed) ranges.push(r);
      }
      if (ranges.length) reg.set('cite', new HL(...ranges));
      else reg.delete('cite');
    }
    this.renderMarks(p, list);
  }

  private renderMarks(p: Project, list: { c: Citation; start: number; end: number }[]) {
    this.marks.replaceChildren();
    const wrap = this.host.paperWrap;
    const script = this.host.editor.root;
    if (!list.length || !wrap.offsetParent) return;
    const zoom = parseFloat(getComputedStyle(wrap).getPropertyValue('--zoom')) || 1;
    const wr = wrap.getBoundingClientRect();
    const right = script.offsetLeft + script.offsetWidth - 30;
    const letters = lettersOf(p);
    const byBlock = new Map<string, typeof list>();
    for (const a of list) {
      const x = byBlock.get(a.c.blockId);
      if (x) x.push(a);
      else byBlock.set(a.c.blockId, [a]);
    }
    for (const [blockId, items] of byBlock) {
      const r = this.host.editor.rangeFor(blockId, items[0].start, items[0].end);
      const rect = r?.getClientRects()[0] ?? this.host.editor.blockEl(blockId)?.getBoundingClientRect();
      if (!rect) continue;
      const top = (rect.top - wr.top) / zoom;
      items.forEach((a, i) => {
        const ref = refById(p, a.c.ref);
        const label = ref ? `Citace ${citeOf(p, ref, a.c.locator, letters)} – ${refName(ref)}` : 'Citace smazaného zdroje';
        const b = h('button', 'cite-mark', '❝');
        b.type = 'button';
        b.title = label;
        b.setAttribute('aria-label', label);
        b.style.top = `${top}px`;
        b.style.left = `${right - i * 16}px`;
        b.dataset.cite = a.c.id;
        b.addEventListener('pointerdown', (e) => e.preventDefault());
        b.addEventListener('click', () => {
          const br = b.getBoundingClientRect();
          showContextMenu(br.left, br.bottom + 4, this.menu(a.c.id), { opener: b, label: 'Citace' });
        });
        this.marks.append(b);
      });
    }
  }

  /** The menu of a citation: what it is in the project's style, edit, show the source, remove. */
  private menu(id: string): MenuItem[] {
    const p = this.host.project();
    const c = researchOf(p).cites.find((x) => x.id === id);
    if (!c) return [];
    const ref = refById(p, c.ref);
    const ro = this.host.readOnly();
    const items: MenuItem[] = [];
    if (ref) {
      items.push({ label: citeOf(p, ref, c.locator), disabled: true }, { label: clipText(plain(entryOf(p, ref)), 160), disabled: true }, { label: '', separator: true });
      items.push({ label: 'Otevřít zdroj v Rešerši', action: () => this.host.openRef(ref.id) });
    }
    items.push(
      { label: 'Upravit citaci…', disabled: ro, action: () => void this.openDialog(c) },
      {
        label: 'Odstranit citaci',
        danger: true,
        disabled: ro,
        action: () => {
          if (this.host.step((q) => deleteCite(q, id))) this.host.say('Citace odstraněna (text scénáře zůstal). Vrátíte ji přes Zpět (Ctrl+Z).');
        },
      },
    );
    return items;
  }

  /** „Vložit citaci“ for the selected text (a bare caret cites the whole line). */
  insert() {
    if (this.host.readOnly()) return void this.host.say('Projekt je jen pro čtení – citaci teď vložit nejde.');
    const p = this.host.project();
    const anchor = this.host.editor.selectionAnchor();
    if (!anchor || !anchor.quote.trim()) {
      this.host.say(`Nejdřív ve scénáři označte text, ke kterému citace patří (pak ${CITE_KEY}).`);
      return;
    }
    if (!researchOf(p).refs.length) {
      this.host.say('Rešerše zatím nemá žádné zdroje – přidejte nebo importujte je v pracovišti Rešerše (Alt+9).');
      this.host.openResearch();
      return;
    }
    if (citesFull(p)) {
      this.host.say('Scénář už má 10 000 citací – víc jich mít nemůže.');
      return;
    }
    void this.openDialog(null, anchor);
  }

  /** The dialog choosing the source and the place in it (a new citation, or `c` edited). */
  private openDialog(c: Citation | null, anchor?: { blockId: string; start: number; end: number; quote: string }) {
    this.dlg?.remove();
    const quote = (c?.quote ?? anchor?.quote ?? '').trim();
    pickSource(this.host.project(), { edit: !!c, quote, ref: c?.ref, locator: c?.locator }, (r) => {
      this.dlg = null;
      // The project as it is now (#575): the source, the citation or its paragraph may be gone since the dialog opened.
      const p = this.host.project();
      if (r && !refById(p, r.ref)) this.host.say('Zdroj mezitím někdo smazal – citace se nezměnila.');
      else if (r && c) {
        if (!researchOf(p).cites.some((x) => x.id === c.id)) this.host.say('Citaci mezitím někdo odstranil – nic se nezměnilo.');
        // Only what was changed here: the place in the source may be a collaborator's. With another source (chosen here,
        // or there under a place written here) both are the user's – a page belongs to its source (#688).
        else {
          const now = researchOf(p).cites.find((x) => x.id === c.id)!;
          const place = r.locator !== (c.locator ?? '');
          const same = now.ref === r.ref && !place; // (they chose the same source: its place is theirs)
          const mine: { ref?: string; locator?: string } = same ? {} : r.ref !== c.ref || (place && now.ref !== c.ref) ? r : place ? { locator: r.locator } : {};
          // The same field changed by a collaborator under the open dialog (#688): theirs is not lost.
          const over = (['ref', 'locator'] as const).flatMap((f) => {
            const theirs = now[f] ?? '';
            return mine[f] !== undefined && theirs !== (c[f] ?? '') && theirs !== mine[f] ? [{ f, kept: mine[f]!, theirs }] : [];
          });
          if (this.host.step((q) => updateCite(q, c.id, mine)) !== false) for (const { f, kept, theirs } of over) tellOver(this.host.project(), { col: 'rcite', item: c.id, field: f }, kept, theirs);
        }
      } else if (r && anchor) {
        if (!this.host.editor.getBlocks().some((b) => b.id === anchor.blockId)) this.host.say('Odstavec, ke kterému citace patří, mezitím někdo smazal – citace se nevložila.');
        else this.host.step((q) => !!addCite(q, anchor, r.ref, r.locator || undefined));
      }
      this.host.editor.restoreCaret();
    }, (d) => (this.dlg = d));
  }
}

/**
 * The dialog choosing a source of the research and the place in it (D-149; also for citations in the text of
 * cards and Bible entries – D-194): `done` gets the chosen source and place when the dialog closes (null =
 * cancelled). `quote` = the cited text shown above (none = not shown); `opened` gets the dialog.
 */
export function pickSource(
  p: Pick<Project, 'research'>,
  opts: { edit?: boolean; quote?: string; ref?: string; locator?: string },
  done: (r: { ref: string; locator: string } | null) => void,
  opened?: (d: HTMLDialogElement) => void,
): void {
  {
    const resolve = done;
    let result: { ref: string; locator: string } | null = null;
    const d = h('dialog', 'prompt-dialog cite-dialog');
    const form = h('form');
    form.method = 'dialog';
    const title = h('h2', '', opts.edit ? 'Upravit citaci' : 'Vložit citaci');
    const quote = (opts.quote ?? '').trim();
    const cited = quote ? h('p', 'muted small cite-quote', `Citovaný text: „${quote.length > 120 ? `${clipText(quote, 120)}…` : quote}“`) : null;
    const search = h('input', 'bible-input');
    search.type = 'search';
    search.placeholder = 'Hledat zdroj (autor, název, rok)…';
    search.setAttribute('aria-label', 'Hledat zdroj');
    const list = h('select', 'bible-input cite-list');
    list.size = 8;
    list.setAttribute('aria-label', 'Zdroj');
    const fill = () => {
      const keep = list.value || opts.ref || '';
      list.replaceChildren();
      for (const r of filterRefs(p, search.value)) {
        const o = h('option', '', refName(r)) as HTMLOptionElement;
        o.value = r.id;
        list.append(o);
      }
      list.value = keep;
      if (list.selectedIndex < 0 && list.options.length) list.selectedIndex = 0;
    };
    fill();
    search.addEventListener('input', fill);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && list.options.length) {
        e.preventDefault();
        list.focus();
      }
    });
    const loc = h('input', 'bible-input');
    loc.maxLength = LOCATOR_MAX;
    loc.placeholder = 'např. 12, kap. 3';
    loc.value = opts.locator ?? '';
    const locLabel = h('label', 'rs-field');
    locLabel.append(h('span', 'rs-label', 'Místo ve zdroji (strana)'), loc);
    const preview = h('p', 'cite-preview');
    preview.setAttribute('aria-live', 'polite');
    const paint = () => {
      const r: Reference | undefined = refById(p, list.value);
      preview.textContent = r ? `V textu: ${citeOf(p, r, loc.value)}` : '';
    };
    list.addEventListener('change', paint);
    loc.addEventListener('input', paint);
    paint();
    const actions = h('div', 'dlg-actions');
    const cancel = h('button', 'btn', 'Zrušit');
    cancel.type = 'button';
    cancel.addEventListener('click', () => d.close());
    const ok = h('button', 'btn primary', opts.edit ? 'Uložit' : 'Vložit citaci');
    ok.value = 'ok';
    actions.append(cancel, ok);
    form.append(title, ...(cited ? [cited] : []), search, list, locLabel, preview, actions);
    d.append(form);
    form.addEventListener('submit', (e) => {
      const by = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (by && by !== ok) return;
      if (!list.value) {
        e.preventDefault();
        return;
      }
      result = { ref: list.value, locator: loc.value.trim() };
    });
    let closed = false;
    d.addEventListener('close', () => {
      if (closed) return;
      closed = true;
      d.remove();
      resolve(result);
    });
    document.body.append(d);
    opened?.(d);
    d.showModal();
    search.focus();
  }
}

