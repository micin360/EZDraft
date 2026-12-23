/**
 * The breakdown mode in the script (#349, D-171): text selected in a scene is tagged with a category by its
 * key (1–9, 0 and letters, layout independent: `KeyboardEvent.code`), a button of the Rozpis scény panel or
 * the script's context menu. Tagged text is coloured by its category with the CSS Custom Highlight API (no
 * DOM change inside the contenteditable – the script's text never changes); the colours show while the mode
 * is on or the panel is open.
 *
 * In the mode the script is not typed into (moving, selecting, copying, Zpět / Znovu, Ctrl+K and Esc work);
 * Esc or the panel's button ends it. No global shortcut (owner's decision): the panel and the palette.
 *
 * Every change is one step of the script's Zpět / Znovu (the host records it – the script stays as it is).
 */
import type { BibleEntity, Project } from './types';
import type { ScriptEditor } from './editor';
import type { SceneInfo } from './scenes';
import type { MenuItem } from './contextmenu';
import { allCats, anchoredMarks, BD_CATEGORIES, blockScenes, catInfo, catOf, CUSTOM_COLOR, marksFull, removeMark, setCategory, tagSpan, trimAnchor, type Anchor, type BdCategory } from './breakdowntags';
import { BD_MARKS_MAX } from './types';
import { shortcutLetter } from './keys';

export interface BdModeHost {
  editor: ScriptEditor;
  project(): Project;
  scenes(): SceneInfo[];
  readOnly(): boolean;
  /** Runs a change of the breakdown as one step of the script's Zpět / Znovu; false = nothing changed. */
  step(f: (p: Project) => boolean): boolean;
  say(text: string): void;
  /** The mode was turned on or off (the panel's button follows; the panel opens with the mode). */
  modeChanged(on: boolean): void;
  /** Whether the Rozpis scény panel is open (the colours show with it too). */
  panelOpen(): boolean;
}

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};

/** Name of a category's highlight (`::highlight(bd-props)`); every own category shares one colour. */
export const hlName = (c: Pick<BdCategory, 'id' | 'custom'>): string => (c.custom ? 'bd-custom' : `bd-${c.id}`);

/** The longest text a mark takes (a name of an item, not a paragraph). */
export const QUOTE_MAX = 80;

/**
 * The category of a key in the mode: a digit by its physical key (the number row or the numpad, with or
 * without Shift – a Czech layout types „ě š č …“ there), a letter by the letter the layout types (the key
 * labelled Z on a Czech QWERTZ keyboard is Z, D-134). Null = no category key.
 */
export function catForKey(cats: readonly BdCategory[], e: Pick<KeyboardEvent, 'key' | 'code'>): BdCategory | null {
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
  const letter = shortcutLetter(e).toUpperCase();
  return cats.find((c) => c.key && (/^\d$/.test(c.key) ? c.key === digit : !!letter && c.key === letter)) ?? null;
}

/** Keys that never change the script: moving and selecting. */
const NAV = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'ContextMenu']);
/** With Ctrl / ⌘: copy, select all, undo / redo, find, the palette, save, print – everything else is blocked. */
const MOD_OK = new Set(['KeyC', 'KeyA', 'KeyZ', 'KeyY', 'KeyF', 'KeyK', 'KeyS', 'KeyP', 'KeyE', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract']);

export class BreakdownMode {
  active = false;
  private shown = new Set<string>();

  constructor(private host: BdModeHost) {
    // The categories' colours for the stylesheet (::highlight(bd-…) in breakdown.css) – one source, the table.
    const css = document.documentElement.style;
    for (const c of BD_CATEGORIES) css.setProperty(`--bd-${c.id}`, c.color);
    css.setProperty('--bd-custom', CUSTOM_COLOR);
    const root = host.editor.root;
    const inScript = (e: Event) => e.target instanceof Node && root.contains(e.target);
    // Capture on the document: before the editor's own handlers (Tab, Enter, Ctrl+digits change the script).
    document.addEventListener('keydown', (e) => this.active && inScript(e) && this.onKey(e), true);
    for (const t of ['beforeinput', 'paste', 'cut', 'drop'] as const)
      document.addEventListener(
        t,
        (e) => {
          if (!this.active || !inScript(e)) return;
          const it = (e as InputEvent).inputType;
          if (it === 'historyUndo' || it === 'historyRedo') return; // the editor's Zpět / Znovu
          e.preventDefault();
          e.stopPropagation();
        },
        true,
      );
  }

  /** Turns the mode on or off. */
  set(on: boolean) {
    if (on && this.host.readOnly()) return void this.host.say('Projekt je jen pro čtení – značky rozpisu teď přidávat nejde.');
    if (on === this.active) return;
    this.active = on;
    this.host.editor.root.classList.toggle('bd-mode', on);
    this.host.modeChanged(on);
    this.refresh();
    if (on) this.host.say('Režim rozpisu: označte text ve scéně a stiskněte klávesu kategorie (1–9, 0, písmena v panelu). Psaní je vypnuté, Esc režim ukončí.');
  }

  toggle() {
    this.set(!this.active);
  }

  /** Repaints the coloured marks (after the script or the breakdown changed, the mode or the panel toggled). */
  refresh() {
    const reg = registry();
    if (!reg || !HL) return;
    const show = this.active || this.host.panelOpen();
    const byName = new Map<string, Range[]>();
    if (show) {
      const p = this.host.project();
      const ents = new Map(p.bible.entities.map((e) => [e.id, e] as const));
      for (const a of anchoredMarks(p)) {
        const e = ents.get(a.m.entityId);
        if (!e) continue;
        const c = catInfo(catOf(e, p.bible), p.bible);
        if (!c) continue;
        const r = this.host.editor.rangeFor(a.m.blockId, a.start, a.end);
        if (!r || r.collapsed) continue;
        const n = hlName(c);
        const l = byName.get(n);
        if (l) l.push(r);
        else byName.set(n, [r]);
      }
    }
    for (const n of this.shown) if (!byName.has(n)) reg.delete(n);
    for (const [n, ranges] of byName) reg.set(n, new HL(...ranges));
    this.shown = new Set(byName.keys());
  }

  private onKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape' && !mod && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      this.set(false);
      return;
    }
    if (NAV.has(e.key) || /^F\d+$/.test(e.key)) return;
    if (mod) {
      // Ctrl/⌘+Shift chords edit the script (odkladiště, alternatives, citations …): only Znovu (Ctrl+Shift+Z) passes.
      if (e.shiftKey && !e.altKey && shortcutLetter(e) !== 'z') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!e.altKey && MOD_OK.has(e.code)) return;
      if (e.code === 'KeyX' || e.code === 'KeyV' || /^(Digit|Numpad)\d$/.test(e.code) || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
      }
      return; // the app's other shortcuts (they do not type)
    }
    if (e.altKey) return; // Alt+digit: the workspaces
    const cat = catForKey(allCats(this.host.project().bible), e);
    e.preventDefault();
    e.stopPropagation();
    if (cat) this.tag(cat.id);
  }

  /** The selection to tag: the selected text, or the word at the caret. Null = nothing usable. */
  private anchor(): Anchor | 'many' | null {
    const ed = this.host.editor;
    const info = ed.selectionInfo();
    if (!info) return null;
    const el = ed.blockEl(info.blockId);
    const text = el?.textContent ?? '';
    // A selection over more elements is clamped by the editor to the first one – refused, never half-tagged.
    const sel = window.getSelection();
    if (el && sel?.rangeCount && !el.contains(sel.getRangeAt(0).endContainer)) return 'many';
    let { start, end } = info;
    if (start > end) [start, end] = [end, start];
    if (start === end) {
      const re = /[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu;
      for (const m of text.matchAll(re)) {
        if (m.index! <= start && start <= m.index! + m[0].length) {
          start = m.index!;
          end = m.index! + m[0].length;
          break;
        }
      }
      if (start === end) return null;
    }
    return { blockId: info.blockId, start, end, quote: text.slice(start, end) };
  }

  /** Tags the selection (or `given`) with a category – one step of Zpět / Znovu. */
  tag(catId: string, given?: Anchor | null) {
    if (this.host.readOnly()) return void this.host.say('Projekt je jen pro čtení – značky rozpisu teď přidávat nejde.');
    const a = given === undefined ? this.anchor() : given;
    if (a === 'many') return void this.host.say('Označte text jen v jednom odstavci – jedna značka patří jednomu prvku scénáře.');
    if (a && a.quote.trim().length > QUOTE_MAX) return void this.host.say(`Označte kratší text (nejvýš ${QUOTE_MAX} znaků) – značka pojmenovává jednu položku rozpisu.`);
    if (!a || !a.quote.trim()) return void this.host.say('Nejdřív ve scénáři označte text (nebo dejte kurzor do slova), který chcete rozepsat.');
    const p = this.host.project();
    if (!blockScenes(p, this.host.scenes()).has(a.blockId)) return void this.host.say('Text před první scénou nepatří k žádné scéně – rozepsat jde jen text ve scéně.');
    if (marksFull(p.bible)) return void this.host.say(`Scénář už má ${BD_MARKS_MAX} značek rozpisu – víc jich mít nemůže.`);
    // The key says what the text is: an item found (or marked here already) in another category moves to this
    // one – in the same step (one item, one category; the panel's ⋯ changes it too).
    const out: { r: ReturnType<typeof tagSpan>; moved: BibleEntity | null } = { r: null, moved: null };
    const ok = this.host.step((q) => {
      out.r = tagSpan(q.bible, a, catId);
      let e = out.r?.entity;
      if (!e) {
        const t = trimAnchor(a);
        const m = t && anchoredMarks(q).find((x) => x.m.blockId === t.blockId && x.start === t.start && x.end === t.end);
        e = m ? q.bible.entities.find((x) => x.id === m.m.entityId) : undefined;
      }
      if (e && catOf(e, q.bible) !== catId && setCategory(q.bible, e.id, catId)) out.moved = e;
      return !!out.r || !!out.moved;
    });
    const cat = catInfo(catId, p.bible);
    const { r, moved } = out;
    if (!ok || (!r && !moved)) return void this.host.say(`Tento text už je označený jako ${cat?.label ?? ''}.`);
    const name = (r?.entity ?? moved)!.name;
    const move = moved ? ` (položka přesunuta do kategorie ${cat?.label ?? ''})` : '';
    this.host.say(`${r ? `„${r.mark.quote}“ → ` : ''}${cat?.label ?? ''}: ${name}${r?.created ? ' (nová položka v Bibli)' : ''}${move}. Vrátíte přes Zpět (Ctrl+Z).`);
  }

  /** Marks under the caret / selection, or over [lo, hi] of an element (for removing them). */
  private marksAt(at?: { blockId: string; lo: number; hi: number }): { id: string; label: string }[] {
    const info = this.host.editor.selectionInfo();
    const where = at ?? (info ? { blockId: info.blockId, lo: Math.min(info.start, info.end), hi: Math.max(info.start, info.end) } : null);
    if (!where) return [];
    const { blockId, lo, hi } = where;
    const p = this.host.project();
    const ents = new Map(p.bible.entities.map((e) => [e.id, e] as const));
    return anchoredMarks(p)
      .filter((a) => a.m.blockId === blockId && a.start <= hi && a.end >= lo)
      .map((a) => {
        const e = ents.get(a.m.entityId);
        const c = e ? catInfo(catOf(e, p.bible), p.bible) : null;
        return { id: a.m.id, label: `„${a.m.quote}“ – ${e?.name ?? ''}${c ? ` (${c.label})` : ''}` };
      });
  }

  /** Items of the script's context menu: „Označit pro rozpis ▸“ (the categories) and removing a mark under the caret. */
  menuItems(anchor: Anchor | null): MenuItem[] {
    const ro = this.host.readOnly();
    const cats = allCats(this.host.project().bible);
    const items: MenuItem[] = [
      {
        label: 'Označit pro rozpis',
        disabled: ro,
        submenu: cats.map((c) => ({ label: c.label, hint: this.active && c.key ? c.key : undefined, action: () => this.tag(c.id, anchor) })),
      },
    ];
    items.push(...this.removeItems(this.marksAt()));
    return items;
  }

  /**
   * A right-click without a selection on a mark drawn in the script (#541): removing the marks at that place of
   * element `blockId` (offset `offset`); none there, or the marks not drawn (mode off, panel closed) = [].
   */
  menuItemsAt(blockId: string, offset: number): MenuItem[] {
    if (!(this.active || this.host.panelOpen())) return [];
    return this.removeItems(this.marksAt({ blockId, lo: offset, hi: offset }));
  }

  private removeItems(marks: { id: string; label: string }[]): MenuItem[] {
    const ro = this.host.readOnly();
    return marks.slice(0, 5).map((m) => ({
      label: `Odebrat značku rozpisu ${m.label}`,
      disabled: ro,
      action: () => {
        if (this.host.step((q) => removeMark(q.bible, m.id))) this.host.say('Značka rozpisu odebrána (text scénáře zůstal). Vrátíte přes Zpět (Ctrl+Z).');
      },
    }));
  }
}
