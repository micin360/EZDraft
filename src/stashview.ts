/**
 * The Odkladiště panel (#355, D-173): the stash of discarded material and omitted scenes in the column next to
 * the script (one panel at a time). Items newest first with a filter; each has an editable title, opens as a
 * small document (a ScriptEditor of its own – the script's element types and keys, its own Zpět / Znovu) and
 * goes back into the script with „Vrátit do scénáře“ (at the caret) or by being dragged onto the script.
 *
 * Moving into the stash, returning, omitting / restoring a scene, renaming and deleting an item are steps of
 * the script's Zpět / Znovu (D-140): the script's change (if any) and the stash's change together.
 */
import type { LostEdit } from './goneedit';
import { STASH_TITLE_MAX, uid, type Project } from './types';
import { ScriptEditor, type StepScripts } from './editor';
import { Revisions } from './revisions';
import type { SmartOptions } from './smarttype';
import { withKeys } from './commands';
import { stableStringify } from './cloud/engine';
import { afterClick, focusView, onceLeft } from './leftbehind';
import { fieldPlace, followProject, syncActive } from './livefield';
import { holdScroll, redrawKeeping, twinOf } from './redraw';
import { isOmittedHeading } from './scenes';
import { scriptLang } from './scriptlang';
import { setSpellcheck, setSpellLang, systemSpellcheck } from './spell/system';
import { typingTarget } from './focusreturn';
import {
  addItem,
  applyStashStep,
  diffStash,
  itemLabel,
  itemParas,
  itemRevBlocks,
  marksToStash,
  omitScene,
  omittedScenes,
  removeItem,
  renameItem,
  returnItem,
  saveItemDoc,
  searchStash,
  stashEntries,
  stashOf,
  STASH_KEYS,
  takeSelection,
  unomitScene,
  type Point,
  type ScriptResult,
  type StashStep,
  knownVersions,
  marksOf,
  plainBlocks,
  versionKey,
  withMarks,
  type MBlock,
} from './stash';
import { clipText } from './shorttext';

export interface StashHost {
  editor: ScriptEditor;
  project(): Project;
  /** The script's revision marks (#835): they go into the stash with the text and come back with it. */
  revisions?: Pick<Revisions, 'stashed' | 'caughtUp'>;
  /** A revision mark of the script changed: it is sent with the text. */
  marked?(): void;
  /** Read-only now (said by the host when refused). */
  refused(): boolean;
  readOnly(): boolean;
  /** The script's typing not yet in the project goes into its own step first (the host's refresh). */
  sync(): void;
  /** The stash changed (drawn, saved and sent). */
  changed(): void;
  say(text: string): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
  showPanel(open: boolean): void;
  restoreCaret(): void;
  /** The script shown (returning an item needs it). */
  showScript(): void;
  smartTyping?(): SmartOptions | null;
}

/** Compared without the revision marks. */
const said = (blocks: readonly MBlock[]) => stableStringify(blocks.map(({ rev: _rev, ...b }) => b));

/** The drag type of a stash item (dragged onto the script). */
export const STASH_DRAG = 'application/x-ezdraft-stash';
/** Said when undo / redo kept a part a collaborator changed meanwhile. */
export const STASH_KEPT_MSG = 'Část odkladiště se mezitím změnila – zůstala, jak je.';
/** Said when an item being edited was returned or deleted meanwhile (by a collaborator). */
export const STASH_GONE_MSG = 'Položka, kterou upravujete, se mezitím vrátila do scénáře nebo smazala – upravený text zůstal v odkladišti jako nová položka.';
/** Items listed at once (the panel stays quick with very many). */
const LIST_MAX = 200;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, title?: string, keys?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (title) {
    const t = withKeys(title, keys);
    b.title = t;
    b.setAttribute('aria-label', t);
  }
  return b;
}

const excerpt = (t: string, n = 160) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${clipText(s, n - 1)}…` : s;
};

export class StashView {
  isOpen = false;
  private query = '';
  /** The item open as a small document, its editor and the pending save. */
  private doc: { id: string; editor: ScriptEditor; root: HTMLElement; base: MBlock[] } | null = null;
  /** The document is being shown again from the project (no edit of its own). */
  private saving = false;
  /** The one editor of the small documents (made once – an item opened loads into it). */
  private docEditor: { editor: ScriptEditor; root: HTMLElement; revisions: Revisions } | null = null;
  /** The project as the document's revision marks see it (#835): the revisions of the open one, the marks of the item's paragraphs. */
  private docProject = this.docMarks([]);
  /** The panel is to be drawn again, but a field in it is being written in, or an item dragged. */
  private pending = false;
  private dragging = false;
  /** The change being told is the typing in the item's document. */
  private own = false;

  constructor(
    private panel: HTMLElement,
    private host: StashHost,
  ) {
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      this.open(false);
      this.host.restoreCaret();
    });
    // A key held on „Smazat“ never goes on to the button that got the focus after it (#653).
    panel.addEventListener('keydown', (e) => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target instanceof HTMLButtonElement) e.preventDefault();
    });
    // What waited for a field: drawn once it is left (#653), never under the click that left it.
    panel.addEventListener('focusout', () => setTimeout(() => this.pending && afterClick(() => this.drawPending()), 0));
    // An item dragged onto the script goes back where it is dropped.
    const root = host.editor.root;
    root.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(STASH_DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    root.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData(STASH_DRAG);
      if (!id) return;
      e.preventDefault();
      this.dragging = false;
      this.returnItem(id, host.editor.pointAt(e.clientX, e.clientY));
    });
  }

  open(v: boolean) {
    if (!v) this.closeDoc();
    this.isOpen = v;
    this.pending = this.dragging = false;
    this.host.showPanel(v);
    if (v) this.render();
  }

  toggle() {
    this.open(!this.isOpen);
  }

  /** Another project opened: nothing of the previous one is kept. */
  load() {
    this.closeDoc(false);
    this.query = '';
    this.refresh();
  }

  /** After the script or the stash changed (a collaborator, undo, another project): marks and panel again. */
  refresh() {
    this.markOmitted();
    if (!this.isOpen) return;
    // The script's language may have changed (#535): the open document and the titles follow it at once.
    this.applyLang();
    // Typing in the panel (a title, the filter, an item's document): it stays as it is; a document of an item
    // that is gone keeps its text as a new item.
    // The palette open over a field counts as typing there (src/focusreturn.ts, #535).
    const active = typingTarget();
    if (this.doc && !stashOf(this.host.project()).items.some((x) => x.id === this.doc!.id)) this.keepGoneDoc();
    else this.syncDoc();
    // A title just left (its `change` renames the item): once the focus is where it goes (#636).
    if (onceLeft(this.panel, () => this.refresh())) return;
    this.pending = true;
    // The typing in the document shows itself, the rest follows once it is left.
    if (this.own && this.written(active)) return syncActive(this.panel);
    // The focus is no reason to wait (#653, #696): what has it stays in the page.
    afterClick(() => this.drawPending());
  }

  /** Something is being written there (a title, the filter, an item's document), or the palette is open over the panel. */
  private written(a: Element | null): boolean {
    if (!a || a === this.panel || !this.panel.contains(a)) return false;
    return a !== document.activeElement || a.matches('input') || !!this.doc?.root.contains(a) || !!this.docEditor?.root.contains(a);
  }

  private drawPending() {
    if (this.pending && this.isOpen && !this.dragging) this.render(true);
  }

  /** The headings of omitted scenes marked in the script. */
  private markOmitted() {
    const p = this.host.project();
    const ids = new Set<string>();
    const om = omittedScenes(p);
    for (const b of p.blocks) if (om.has(b.id) && isOmittedHeading(b)) ids.add(b.id);
    this.host.editor.applyOmitted(ids);
  }

  // ------------------------------------------------------------------ actions (one step each)

  /** Runs a change of the stash (and maybe of the script) as one step of the script's Zpět / Znovu. */
  private step(f: (p: Project, script: MBlock[]) => ScriptResult | boolean): boolean {
    if (this.host.refused()) return false;
    this.saveDoc();
    this.host.sync();
    const p = this.host.project();
    const before = stashEntries(p);
    // The paragraphs with their formatting and footnotes (#359): they go into the stash and come back with them.
    const out = f(p, withMarks(this.host.editor.getBlocks(), this.host.editor.marksById(), p.revisions.marks));
    if (out === false) return false;
    if (typeof out === 'object' && 'error' in out) {
      this.host.say(out.error);
      return false;
    }
    const step = diffStash(before, stashEntries(p));
    const revs = typeof out === 'object' ? out.revs : undefined;
    const into = revs?.away ? 'redo' : 'undo';
    /** The marks of what goes into the stash now (of `into`), before the step's other parts change them. */
    let hand: (() => void) | null = null;
    const look = (dir: 'undo' | 'redo', on?: StepScripts) => {
      if (dir !== into || !revs?.same || !on) return;
      this.host.revisions?.caughtUp(new Set(revs.same.map((x) => x.id)), on.now);
      hand = marksToStash(this.host.project(), revs.same, on.now);
    };
    const handed = () => {
      hand?.();
      hand = null;
    };
    const side = step ? this.side(step, handed) : undefined;
    if (typeof out === 'object') {
      this.host.showScript();
      const first = side && { undo: side.undo, redo: (on?: StepScripts) => (look('redo', on), side.redo()) };
      this.host.editor.replaceBlocks(plainBlocks(out.script), undefined, false, first, marksOf(out.script), out.move, () => {
        const done = revs && this.host.revisions?.stashed(revs);
        if (!done) return null;
        const told = (changed: boolean) => void (changed && this.host.marked?.());
        told(done.changed);
        return { undo: (on) => (look('undo', on), told(done.undo(on))), redo: (on) => told(done.redo(on)) };
      });
      this.host.editor.selectRange(out.focus.id, out.focus.offset, out.focus.offset);
    } else if (side) this.host.editor.recordSide(side);
    else return false;
    this.host.changed();
    return true;
  }

  private side(step: StashStep, done: () => void) {
    const run = (dir: 'undo' | 'redo') => {
      this.saveDoc();
      const p = this.host.project();
      if (applyStashStep(p, step, dir) === 'kept') this.host.say(STASH_KEPT_MSG);
      done();
      // The step removed the open item (undone move, redone return): its text is where the step put it.
      if (this.doc && !stashOf(p).items.some((x) => x.id === this.doc!.id)) this.doc = null;
      this.host.changed();
    };
    return { undo: () => run('undo'), redo: () => run('redo') };
  }

  /** The selection in the script (a caret: its paragraph) moved into a new item. */
  take() {
    const pts = this.host.editor.selectionPoints();
    if (!pts) {
      this.host.say('Klikněte do scénáře nebo označte text, který chcete odložit.');
      return;
    }
    const ok = this.step((p, script) => takeSelection(p, script, pts.a, pts.b));
    if (!ok) return;
    this.host.say(`Přesunuto do odkladiště. Zpět vrátí (Ctrl+Z).`);
    if (!this.isOpen) this.open(true);
    else this.render();
  }

  /** The scene with this heading omitted: its content into the stash, OMITTED in the script. */
  omit(headingId: string) {
    if (this.step((p, script) => omitScene(p, script, headingId))) this.host.say('Scéna je vypuštěná – obsah je v odkladišti. Obnovit ji jde z menu scény nebo z odkladiště.');
  }

  /** The omitted scene with this heading restored. */
  unomit(headingId: string) {
    this.step((p, script) => unomitScene(p, script, headingId));
  }

  /** Whether the scene with this heading is omitted (its content in the stash). */
  isOmitted(headingId: string): boolean {
    return omittedScenes(this.host.project()).has(headingId);
  }

  /** An item back into the script at a place (the caret when none). */
  returnItem(id: string, at?: Point | null) {
    const place = at ?? this.caret();
    if (this.doc?.id === id) this.closeDoc();
    this.step((p, script) => returnItem(p, script, id, place));
  }

  private caret(): Point | null {
    const pts = this.host.editor.selectionPoints();
    return pts ? pts.b : null;
  }

  private remove(id: string, del: HTMLElement) {
    del.focus(); // (Safari gives a clicked button no focus: the neighbour is found from it)
    if (this.doc?.id === id) this.closeDoc(false);
    if (this.step((p) => removeItem(p, id))) this.host.say('Položka je smazaná. Zpět ji vrátí (Ctrl+Z).');
  }

  private rename(id: string, title: string) {
    // An item gone meanwhile: its title is not lost (#571; its text: keepGoneDoc).
    if (!stashOf(this.host.project()).items.some((x) => x.id === id)) return this.host.lost?.('stash', { id }, 'title', title);
    this.step((p) => renameItem(p, id, title));
  }

  // ------------------------------------------------------------------ an item's small document

  /** The paragraphs of the document with their formatting, footnotes (#359) and revision marks (#835). */
  private docBlocks(e: ScriptEditor): MBlock[] {
    return withMarks(e.getBlocks(), e.marksById(), this.docProject.revisions.marks);
  }
  private docMarks(blocks: readonly MBlock[]): Project {
    const now = () => this.host.project().revisions;
    const revisions: Project['revisions'] = {
      get active() {
        return now().active;
      },
      get current() {
        return now().current;
      },
      get list() {
        return now().list;
      },
      marks: Object.fromEntries(blocks.flatMap((b) => (b.rev ? [[b.id, b.rev]] : []))),
    };
    return { revisions } as Project;
  }

  private openDoc(id: string) {
    this.closeDoc();
    if (!this.docEditor) {
      const root = this.newDocRoot();
      const editor = new ScriptEditor(root, {
        change: () => this.saveDoc(),
        caret: () => {},
        smartTyping: () => this.host.smartTyping?.() ?? null,
        // The revision marks as in the script (#835): what is written here is new, the rest keeps its own.
        beforeStep: () => void revisions.track(editor.getBlocks()),
        textMoved: (move) => {
          const rev = revisions.moveText(move);
          return { undo: (on) => void rev.undo(on), redo: (on) => void rev.redo(on) };
        },
        // Cut and pasted in the item (#804): its paragraphs have their ids again, unless they are in the script or in another item.
        cutOut: (paras) => {
          const marks = revisions.cutOut(new Map(paras.map((x) => [x.id, x.text])));
          const free = (x: string) => {
            const p = this.host.project();
            return !p.blocks.some((b) => b.id === x) && !stashOf(p).paras.some((b) => b.id === x && b.s !== this.doc?.id);
          };
          const back = (ids: ReadonlySet<string>) => {
            const own = marks.back(ids);
            return { undo: (on?: StepScripts) => void own.undo(on), redo: (on?: StepScripts) => void own.redo(on) };
          };
          return { free, cut: { undo: (on) => void marks.undo(on), redo: () => {} }, back, place: () => {}, home: () => {} };
        },
      });
      const revisions: Revisions = new Revisions({ editor, paperWrap: h('div'), project: () => this.docProject, change: () => {} });
      this.docEditor = { editor, root, revisions };
    }
    const { editor, root, revisions } = this.docEditor;
    this.applyLang();
    const base = itemRevBlocks(this.host.project(), id);
    this.doc = null; // loading is no edit
    this.docProject = this.docMarks(base);
    editor.load(plainBlocks(base), marksOf(base));
    revisions.accept(editor.getBlocks());
    editor.setReadOnly(this.host.readOnly());
    this.doc = { id, editor, root, base };
  }

  /**
   * The open document's edits into the project at once (as alternates' – nothing waits to be lost when a
   * collaborator's change comes); not a step of the script's history (the document has its own). Only what was
   * changed here since it was loaded is written (saveItemDoc): a collaborator's edit of another paragraph stays
   * and is shown in the document.
   */
  private saveDoc() {
    const d = this.doc;
    if (!d || this.saving || this.host.readOnly()) return;
    const p = this.host.project();
    if (!stashOf(p).items.some((x) => x.id === d.id)) {
      this.keepGoneDoc();
      return;
    }
    this.docEditor?.revisions.track(d.editor.getBlocks());
    const mine = this.docBlocks(d.editor);
    const changed = saveItemDoc(p, d.id, d.base, mine);
    this.syncDoc(mine);
    if (!changed) return;
    this.own = true;
    try {
      this.host.changed();
    } finally {
      this.own = false;
    }
  }

  /** The document shows the item as the project has it (a collaborator's change); its base is that. */
  private syncDoc(shown = this.doc && this.docBlocks(this.doc.editor)) {
    const d = this.doc;
    if (!d || !shown) return;
    const now = itemRevBlocks(this.host.project(), d.id);
    d.base = now;
    const { marks } = this.docProject.revisions;
    const same = said(now) === said(shown);
    if (same && now.every((b) => JSON.stringify(b.rev) === JSON.stringify(marks[b.id]))) return;
    this.saving = true;
    try {
      if (!same) d.editor.applyExternal(plainBlocks(now), true, marksOf(now));
      for (const b of now) {
        if (b.rev) marks[b.id] = b.rev;
        else delete marks[b.id];
      }
      this.docEditor?.revisions.accept(d.editor.getBlocks());
    } finally {
      this.saving = false;
    }
  }

  /** The document of an item that is gone (returned or deleted by a collaborator): its text stays as a new item. */
  private keepGoneDoc() {
    const d = this.doc;
    if (!d) return;
    this.doc = null;
    this.docEditor?.revisions.track(d.editor.getBlocks());
    const blocks = this.docBlocks(d.editor).filter((b) => b.text.trim());
    if (!blocks.length || this.host.readOnly()) return;
    const p = this.host.project();
    // Only when something of it is nowhere else (a returned item's text is in the script).
    // With their formatting and footnotes (#359): a change of only those is text nowhere else too.
    const known = knownVersions(p);
    if (blocks.every((b) => known.has(versionKey(b.text, b.fm)))) return;
    const r = addItem(p, blocks.map((b) => ({ ...b, id: uid() })));
    if ('error' in r) {
      this.host.say(`${r.error} Text položky, kterou jste upravovali, je jen v otevřeném okně – zkopírujte si ho.`);
      return;
    }
    this.host.say(STASH_GONE_MSG);
    this.host.changed();
  }

  private closeDoc(save = true) {
    if (save) this.saveDoc();
    this.doc = null;
  }

  /** Typing into an item's document ends (another project, the panel closed). */
  endTyping() {
    this.saveDoc();
  }

  // ------------------------------------------------------------------ drawing

  /** `around` = a collaborator's change: what has the focus stays in the page (redraw.ts). */
  private render(around = false) {
    const p = this.host.project();
    const ro = this.host.readOnly();
    const focus = document.activeElement as HTMLElement | null;
    const keepFilter = focus?.classList.contains('stash-filter');
    this.pending = false;
    const back = this.focusPlace();
    const scroll = this.panel.querySelector('.stash-list')?.scrollTop ?? 0;
    const openId = this.doc?.id ?? null;
    // The open document is kept as it is (its editor and caret) – moved into the new list.
    const docRoot = this.doc?.root ?? null;
    // (Drawn around, it stays where it is until the new list is in the page: another element stands for it.)
    const stand = around && docRoot && this.panel.contains(docRoot) ? h('div', docRoot.className) : null;
    if (stand) stand.dataset.together = '';

    const head = h('div', 'sn-head');
    head.append(h('strong', '', 'Odkladiště'), h('span', 'spacer'));
    const close = btn('btn icon panel-close', '×', 'Zavřít panel (Esc)');
    close.dataset.act = 'close';
    close.addEventListener('click', () => {
      this.open(false);
      this.host.restoreCaret();
    });
    head.append(close);

    const bar = h('div', 'stash-bar');
    const take = btn('btn stash-take', 'Odložit výběr', 'Přesunout výběr ve scénáři do odkladiště', STASH_KEYS.take);
    take.dataset.act = 'take';
    take.disabled = ro;
    take.addEventListener('mousedown', (e) => e.preventDefault()); // the script keeps its selection
    take.addEventListener('click', () => this.take());
    const filter = h('input', 'bible-input stash-filter');
    filter.type = 'search';
    filter.placeholder = 'Hledat v odkladišti';
    filter.setAttribute('aria-label', 'Hledat v odkladišti');
    filter.value = this.query;
    filter.addEventListener('input', () => {
      this.query = filter.value;
      // (The field may stay while the list is drawn again.)
      const now = this.panel.querySelector<HTMLElement>('.stash-list');
      if (now) this.renderList(now, this.host.project(), this.host.readOnly(), this.doc?.id ?? null, this.doc?.root ?? null);
    });
    bar.append(take, filter);

    const list = h('ul', 'stash-list');
    this.renderList(list, p, ro, openId, stand ?? docRoot);
    const help = h('p', 'stash-help', 'Položku vrátíte do scénáře tlačítkem (na místo kurzoru) nebo ji přetáhněte do textu. Vypustit scénu jde z menu scény v panelu scén nebo z palety (Ctrl+K).');
    if (around) {
      const fresh = h('div');
      fresh.append(head, bar, list, help);
      const a = typingTarget();
      const inside = !!a && a !== this.panel && this.panel.contains(a);
      const twin = inside ? (twinOf(a, this.panel, fresh) as HTMLButtonElement | null) : null;
      // (A button that is gone: below, the focus to its neighbour.)
      if (!inside || this.written(a) || (twin && !twin.disabled)) {
        const hold = holdScroll(this.panel, '.stash-list', '.stash-item');
        if (!redrawKeeping(this.panel, fresh)) {
          this.pending = true; // (its item is gone, read-only now: once it is left)
          return;
        }
        if (stand?.isConnected && docRoot) stand.replaceWith(docRoot);
        hold();
        return;
      }
      if (stand && docRoot) stand.replaceWith(docRoot);
    }
    this.panel.replaceChildren(head, bar, list, help);
    list.scrollTop = scroll;
    if (keepFilter) {
      filter.focus();
      filter.setSelectionRange(filter.value.length, filter.value.length);
    } else back?.();
  }

  private itemsDrawn(): HTMLElement[] {
    return [...this.panel.querySelectorAll<HTMLElement>('.stash-item')];
  }

  /**
   * Where the focus is in the panel now; the result puts it back after drawing: on the same button – or, its item
   * gone, on the neighbour (the next one, else the one before), else on the panel itself (#653, as #620).
   */
  private focusPlace(): (() => void) | null {
    const a = document.activeElement;
    if (!(a instanceof HTMLElement) || a === this.panel || !this.panel.contains(a)) return null;
    const act = a.dataset.act;
    const drawn = this.itemsDrawn();
    const at = drawn.findIndex((x) => x.contains(a));
    const id = drawn[at]?.dataset.id;
    const near = [...drawn.slice(at + 1), ...drawn.slice(0, Math.max(at, 0)).reverse()].map((x) => x.dataset.id);
    return () => {
      const now = this.itemsDrawn();
      const item = (i: string | undefined) => now.find((x) => x.dataset.id === i);
      const same = id === undefined ? this.panel : item(id);
      const to = act && same?.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
      if (to && !to.disabled) return to.focus({ preventScroll: true });
      // „Upravit“ of the neighbour: a second press of „Smazat“ never deletes the next one, Ctrl+Z is the script's.
      const next = same && id !== undefined ? same : id === undefined ? undefined : near.map(item).find(Boolean);
      const edit = next?.querySelector<HTMLElement>('[data-act="toggle"]');
      if (edit) edit.focus();
      else focusView(this.panel, 'Odkladiště');
    };
  }

  private renderList(list: HTMLElement, p: Project, ro: boolean, openId: string | null, docRoot: HTMLElement | null) {
    const items = searchStash(p, this.query);
    list.replaceChildren();
    if (!stashOf(p).items.length) {
      list.append(h('li', 'stash-empty', `Odkladiště je prázdné. Označte ve scénáři text a stiskněte ${STASH_KEYS.take} – přesune se sem.`));
      return;
    }
    if (!items.length) {
      list.append(h('li', 'stash-empty', 'Nic neodpovídá hledání.'));
      return;
    }
    for (const it of items.slice(0, LIST_MAX)) {
      const li = h('li', 'stash-item');
      li.dataset.id = it.id;
      // Dragged onto the script by its grip (the item's title and document stay selectable with the mouse).
      const grip = h('span', 'stash-grip', '⠿');
      grip.draggable = !ro;
      grip.title = 'Přetáhněte do scénáře – položka se vloží tam, kam ji pustíte';
      grip.setAttribute('aria-hidden', 'true');
      grip.addEventListener('dragstart', (e) => {
        if (!e.dataTransfer) return;
        e.dataTransfer.setData(STASH_DRAG, it.id);
        e.dataTransfer.setData('text/plain', itemLabel(p, it));
        e.dataTransfer.effectAllowed = 'move';
        this.dragging = true; // (its grip taken away, the drag would end)
      });
      grip.addEventListener('dragend', () => {
        this.dragging = false;
        this.drawPending();
      });
      const title = h('input', 'bible-input stash-title');
      title.value = it.title;
      title.placeholder = itemLabel(p, { ...it, title: '' });
      title.readOnly = ro;
      title.setAttribute('aria-label', 'Název položky (nepovinný)');
      setSpellcheck(title, systemSpellcheck(scriptLang(p)));
      title.addEventListener('change', () => this.rename(it.id, title.value));
      followProject(fieldPlace(title, 'stash', it.id, 'title'), () => stashOf(this.host.project()).items.find((x) => x.id === it.id)?.title, undefined, { max: STASH_TITLE_MAX });
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') title.blur();
      });
      const paras = itemParas(p, it.id);
      const when = new Date(it.at || Date.now()).toLocaleString('cs', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
      const meta = h('div', 'stash-meta', `${it.omit ? 'Vypuštěná scéna · ' : ''}${when} · ${paras.length} ${paras.length === 1 ? 'odstavec' : paras.length >= 2 && paras.length <= 4 ? 'odstavce' : 'odstavců'}`);
      const text = paras.map((x) => x.text).join(' ');
      const prev = h('div', 'stash-preview', excerpt(text) || '(bez textu)');
      const acts = h('div', 'stash-actions');
      const isOpen = openId === it.id;
      const toggle = btn('btn', isOpen ? 'Zavřít' : 'Upravit', isOpen ? 'Zavřít text položky' : 'Otevřít text položky k úpravám');
      toggle.dataset.act = 'toggle';
      toggle.setAttribute('aria-expanded', String(isOpen));
      // Restored in place only while its heading reads OMITTED (a rewritten heading is never overwritten).
      const restore = !!it.omit && p.blocks.some((b) => b.id === it.omit && isOmittedHeading(b));
      const back = btn('btn', restore ? 'Obnovit scénu' : 'Vrátit do scénáře', restore ? 'Vrátit obsah scény na její místo s původním záhlavím' : 'Vložit položku do scénáře na místo kurzoru (nebo ji přetáhněte do textu)');
      back.dataset.act = 'back';
      back.disabled = ro;
      back.addEventListener('mousedown', (e) => e.preventDefault()); // the caret in the script stays
      back.addEventListener('click', () => this.returnItem(it.id));
      const del = btn('btn danger', 'Smazat', it.omit && restore ? 'Smazat položku (vypuštěná scéna zůstane ve scénáři jako OMITTED); Zpět ji vrátí' : 'Smazat položku; Zpět ji vrátí');
      del.dataset.act = 'del';
      del.disabled = ro;
      del.addEventListener('click', () => this.remove(it.id, del));
      acts.append(toggle, back, del);
      const top = h('div', 'stash-top');
      top.append(grip, title);
      li.append(top, meta);
      if (!isOpen) li.append(prev);
      li.append(acts);
      if (isOpen && docRoot) li.append(docRoot);
      toggle.addEventListener('click', () => {
        if (this.doc?.id === it.id) this.closeDoc();
        else this.openDoc(it.id);
        this.render();
        if (this.doc?.id === it.id) this.doc.editor.focusStart();
      });
      list.append(li);
    }
    if (items.length > LIST_MAX) list.append(h('li', 'stash-empty', `… a dalších ${items.length - LIST_MAX} – upřesněte hledání.`));
  }

  /**
   * The language of the item's document and of the titles (#535, as #506 – src/spell/system.ts): the script's,
   * the device's spelling check only when it is the device's language. The document's editor is made once and
   * kept for every item – so set on each opening and refresh, never only when it is made.
   */
  private applyLang() {
    const lang = scriptLang(this.host.project());
    const on = systemSpellcheck(lang);
    const root = this.docEditor?.root;
    // Written only when they differ (setSpellcheck): this runs on every keystroke in the document.
    if (root) setSpellLang(root, lang);
    for (const t of this.panel.querySelectorAll<HTMLInputElement>('.stash-title')) setSpellcheck(t, on);
  }

  private newDocRoot(): HTMLElement {
    const root = h('div', 'stash-doc script screenplay');
    root.contentEditable = 'true';
    root.dataset.together = ''; // kept whole when the panel is drawn around it (redraw.ts)
    root.setAttribute('role', 'textbox');
    root.setAttribute('aria-multiline', 'true');
    root.setAttribute('aria-label', 'Text položky odkladiště');
    return root;
  }
}
