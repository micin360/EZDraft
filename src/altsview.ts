/**
 * Paragraph alternates in the script (#346, D-172): a „⇄ n“ mark in the left page margin of every paragraph
 * with alternates, and the Alternativy panel (the column next to the script, one panel at a time) – the
 * alternates of the paragraph with the caret (save, switch, edit, discard, make the main one) and all the
 * project's alternates with a search, including those of deleted paragraphs.
 *
 * Every change is one step of the script's Zpět / Znovu (D-140): switching changes the paragraph's text and
 * the alternate taken in together; the other changes only the alternates (the script stays as it is).
 * Typing into an alternate is one step until a pause or leaving the field – recorded when the typing starts
 * (its end is kept up to date), so nothing is ever put into the history later (Znovu stays).
 */
import { announce } from './announce';
import type { Project } from './types';
import { ELEMENT_LABELS } from './types';
import type { ScriptEditor } from './editor';
import type { SceneInfo } from './scenes';
import {
  ALT_KEYS,
  altCounts,
  altEntries,
  altsFor,
  altsOf,
  applyAltStep,
  cycleAlt,
  diffAlts,
  discardAlt,
  keepEdit,
  orphanAlts,
  promoteAlt,
  restoreOrphan,
  saveAsAlt,
  searchAlts,
  tooLong,
  TOO_LONG_MSG,
  updateAltText,
  type AltStep,
} from './alts';
import { withKeys } from './commands';
import { noteIds, renewNotes, spansRecord, type Span } from './textmarks';
import { fieldPlace, followProject, syncActive } from './livefield';
import { afterClick, focusView } from './leftbehind';
import { holdScroll, redrawKeeping } from './redraw';
import { marksOf } from './stash';
import { scriptLang } from './scriptlang';
import { setSpellLang } from './spell/system';
import { clipText } from './shorttext';

export interface AltsHost {
  editor: ScriptEditor;
  paperWrap: HTMLElement;
  project(): Project;
  scenes(): SceneInfo[];
  /** Read-only now (said by the host when refused). */
  refused(): boolean;
  readOnly(): boolean;
  /** The script's typing not yet in the project goes into its own step first (the host's refresh). */
  sync(): void;
  /** The alternates changed (drawn, saved and sent). */
  changed(): void;
  say(text: string): void;
  /** The alternate shown instead of `id` (`altTwin` of the engine). */
  twinOf?(id: string): string | null;
  /** The element with the caret (or the last one it was in), else null. */
  caretBlockId(): string | null;
  showPanel(open: boolean): void;
  restoreCaret(): void;
  /** The script shown (the panel and the marks belong to it). */
  showScript(): void;
}

/** Said when undo / redo kept a version a collaborator changed meanwhile. */
export const ALT_KEPT_MSG = 'Alternativa se mezitím změnila – obě verze zůstaly mezi alternativami.';
/** Said when an alternate being typed into was taken into the script or discarded meanwhile. */
export const ALT_GONE_MSG = 'Alternativa, do které píšete, se mezitím přesunula do scénáře nebo zahodila – napsaný text zůstal jako nová alternativa.';
/** Typing into an alternate: one step until this pause (as the research fields). */
const TYPING_MS = 1500;
/** Items listed in „Všechny“ (the panel stays quick with very many). */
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

const excerpt = (t: string, n = 140) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${clipText(s, n - 1)}…` : s || '(prázdné)';
};

export class AltsView {
  isOpen = false;
  private tab: 'block' | 'all' = 'block';
  private query = '';
  private marks: HTMLElement;
  /** The paragraph the panel shows (the caret's when it was last in the script). */
  private blockId: string | null = null;
  /** Typing into an alternate: its step (recorded at the start, its end kept up to date), the project and the pause timer. */
  private typing: { id: string; project: Project; step: AltStep; timer: number } | null = null;
  /** Alternates being typed into that were gone and kept as new ones (#346, G4): old id -> new id. */
  private moved = new Map<string, string>();
  /** The panel is to be drawn again (after a click, or once a field is left). */
  private pending = false;
  /** The change being told is the typing here. */
  private own = false;

  constructor(
    private panel: HTMLElement,
    private host: AltsHost,
  ) {
    this.marks = h('div', 'alt-marks');
    host.paperWrap.append(this.marks);
    // The page moves when a side panel opens or the window resizes: the marks follow it.
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.renderMarks()).observe(host.paperWrap);
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      this.open(false);
      this.host.restoreCaret();
    });
    // What waited for a field: drawn once it is left.
    panel.addEventListener('focusout', () => setTimeout(() => this.pending && this.refresh(), 0));
  }

  open(v: boolean, tab?: 'block' | 'all') {
    if (!v) this.endTyping();
    this.isOpen = v;
    if (tab) this.tab = tab;
    this.host.showPanel(v);
    if (v) {
      this.blockId = this.host.caretBlockId() ?? this.blockId;
      this.render();
    }
  }

  toggle() {
    this.open(!this.isOpen);
  }

  /** Another project opened: nothing of the previous one is kept (typing, the paragraph, the search). */
  load() {
    this.endTyping();
    this.moved.clear();
    this.blockId = null;
    this.query = '';
    this.refresh();
  }

  /** The caret moved to another paragraph: the panel follows it (not while typing into an alternate). */
  caret() {
    if (!this.isOpen || this.panel.contains(document.activeElement)) return;
    const id = this.host.caretBlockId();
    if (id && id !== this.blockId) {
      this.blockId = id;
      if (this.tab === 'block') this.render();
    }
  }

  /** After the script or the alternates changed (a collaborator, undo, another project): marks and panel again. */
  refresh() {
    this.renderMarks();
    if (!this.isOpen) return;
    this.pending = true;
    // The typing here: its field has the text already, the rest follows once it is left.
    if (this.own) return syncActive(this.panel);
    // A collaborator's change shows at once, what has the focus stays (#696).
    afterClick(() => this.pending && this.isOpen && this.render(true));
  }

  // ------------------------------------------------------------------ actions (one step each)

  /** Runs a change of the alternates (and maybe of one paragraph) as one step of the script's Zpět / Znovu. */
  private step(f: (p: Project) => { blockId: string; type: Project['blocks'][number]['type']; text: string; fm?: Span[] } | boolean): boolean {
    if (this.host.refused()) return false;
    this.endTyping();
    this.host.sync();
    const p = this.host.project();
    const before = altEntries(p);
    const out = f(p);
    if (!out) return false;
    const step = diffAlts(before, altEntries(p));
    const was = typeof out === 'object' ? p.blocks.find((b) => b.id === out.blockId) : undefined;
    // (A switch goes back only from the very version it put there: a collaborator's one is no part of it, nothing of it
    // is mixed into that – and no alternate goes without the text, #619.)
    const ends = was && typeof out === 'object' ? [{ type: was.type, text: was.text }, { type: out.type, text: out.text }] : [];
    const fits = (now: readonly Project['blocks'][number][]) => {
      const b = now.find((x) => x.id === was!.id);
      return !b || ends.some((x) => x.type === b.type && x.text === b.text);
    };
    const side = step ? { ...this.side(step), ...(was ? { fits } : {}) } : undefined;
    if (typeof out === 'object') {
      // The version's formatting and footnotes (#359); a footnote id another paragraph has meanwhile: renewed.
      const others = this.host.editor.marksById();
      others.delete(out.blockId);
      const fm = out.fm && renewNotes(out.fm, noteIds(others.values()), out.blockId);
      if (!this.host.editor.setBlock(out.blockId, out.type, out.text, side, fm)) return false;
    } else if (side) this.host.editor.recordSide(side);
    else return false;
    this.host.changed();
    return true;
  }

  private side(step: AltStep) {
    const run = (dir: 'undo' | 'redo') => {
      this.endTyping();
      if (applyAltStep(this.host.project(), step, dir, undefined, (id) => this.host.twinOf?.(id) ?? null) === 'kept') this.host.say(ALT_KEPT_MSG);
      this.host.changed();
    };
    return { undo: () => run('undo'), redo: () => run('redo') };
  }

  /** The paragraph with the caret (or the one the panel shows), as the script has it now. */
  private current(id = this.host.caretBlockId() ?? this.blockId) {
    if (!id) return null;
    this.host.sync();
    const b = this.host.project().blocks.find((x) => x.id === id);
    if (!b) return null;
    // With its formatting and footnotes (#359): they go with the version.
    const fm = spansRecord(this.host.editor.marksById().get(id), b.text.length);
    return fm ? { ...b, fm } : { ...b };
  }

  /** „Uložit jako alternativu“: the paragraph's version saved; the script stays. */
  save(id?: string) {
    if (this.host.refused()) return;
    const b = this.current(id);
    if (!b) return this.host.say('Nejdřív klikněte do odstavce scénáře.');
    let err = '';
    const ok = this.step((p) => {
      const r = saveAsAlt(p, b);
      if ('error' in r) err = r.error;
      return !('error' in r);
    });
    if (err) return this.host.say(err);
    if (ok) {
      this.blockId = b.id;
      const n = altsFor(this.host.project(), b.id).length;
      this.host.say(`Uloženo jako alternativa (${n} u odstavce). Přepínání: ${ALT_KEYS.next} / ${ALT_KEYS.prev}.`);
    }
  }

  /** The next / previous alternate into the script (the paragraph's version becomes an alternate). */
  cycle(dir: 1 | -1, id?: string) {
    if (this.host.refused()) return;
    const b = this.current(id);
    if (!b || !this.host.editor.blockEl(b.id)) return this.host.say('Nejdřív klikněte do odstavce scénáře.');
    if (!altsFor(this.host.project(), b.id).length) return this.host.say(`Odstavec nemá žádnou alternativu – uložte ji (${ALT_KEYS.save}).`);
    if (tooLong(b)) return this.host.say(TOO_LONG_MSG);
    this.blockId = b.id;
    this.step((p) => {
      const v = cycleAlt(p, b, dir);
      return v ? { blockId: b.id, ...v } : false;
    });
  }

  private promote(blockId: string, altId: string) {
    const b = this.current(blockId);
    if (!b || !this.host.editor.blockEl(b.id)) return;
    if (tooLong(b)) return this.host.say(TOO_LONG_MSG);
    this.step((p) => {
      const v = promoteAlt(p, b, altId);
      return v ? { blockId: b.id, ...v } : false;
    });
  }

  private discard(altId: string) {
    this.step((p) => discardAlt(p, altId));
  }

  /** An alternate of a deleted paragraph back into the script, after the paragraph with the caret (else at the end). */
  private restore(altId: string) {
    if (this.host.refused()) return;
    this.endTyping();
    this.host.sync();
    const p = this.host.project();
    const before = altEntries(p);
    const blocks = p.blocks.map((b) => ({ ...b }));
    const block = restoreOrphan(p, altId, new Set(blocks.map((b) => b.id)));
    if (!block) return;
    // The script's formatting as it is, the version's with it (#359; a footnote id in the script meanwhile renewed).
    const marks = this.host.editor.getTextMarks(blocks);
    const fm = block.fm && renewNotes(block.fm, noteIds(this.host.editor.marksById().values()), block.id);
    const step = diffAlts(before, altEntries(p));
    const at = blocks.findIndex((b) => b.id === this.host.caretBlockId());
    const { fm: _fm, ...plain } = block;
    blocks.splice(at < 0 ? blocks.length : at + 1, 0, plain);
    this.host.showScript();
    this.host.editor.replaceBlocks(blocks, block.id, false, step ? this.side(step) : undefined, [...marks, ...marksOf([{ ...plain, fm }])]);
    this.blockId = block.id;
    this.tab = 'block';
    this.host.changed();
  }

  /**
   * Typing into an alternate: the project follows at once; the step is recorded when the typing starts and its
   * end follows the typing until a pause or leaving the field. An alternate gone meanwhile (a collaborator took
   * it into the script or discarded it) keeps the typed text as a new alternate – never lost.
   */
  private input(field: { id: string; b: string; type: Project['blocks'][number]['type']; text?: string; fm?: Span[] }, text: string) {
    if (this.host.readOnly()) return;
    const p = this.host.project();
    const altId = this.moved.get(field.id) ?? field.id;
    const key = `alt:${altId}`;
    let t = this.typing;
    if (t && (t.id !== altId || t.project !== p)) {
      this.endTyping();
      t = null;
    }
    if (!altsOf(p).some((a) => a.id === altId)) {
      this.endTyping();
      const before = altEntries(p);
      const kept = keepEdit(p, field, text);
      if (!kept) return;
      this.moved.set(field.id, kept.id);
      const step = diffAlts(before, altEntries(p));
      if (step) this.host.editor.recordSide(this.side(step));
      this.host.say(ALT_GONE_MSG);
      this.changedHere();
      return;
    }
    if (!t) {
      const before = altEntries(p);
      if (!updateAltText(p, altId, text)) return;
      const step = diffAlts(before, altEntries(p));
      if (!step) return;
      t = this.typing = { id: altId, project: p, step, timer: 0 };
      this.host.editor.recordSide(this.side(step));
    } else {
      if (!updateAltText(p, altId, text)) return;
      t.step.after.set(key, altEntries(p).get(key));
    }
    clearTimeout(t.timer);
    t.timer = window.setTimeout(() => this.endTyping(), TYPING_MS);
    this.changedHere();
  }

  /** Tells the host of the typing in the panel's field. */
  private changedHere() {
    this.own = true;
    try {
      this.host.changed();
    } finally {
      this.own = false;
    }
  }

  /** Ends typing into an alternate: the next keystroke starts a step of its own (its step is in the history already). */
  endTyping() {
    const t = this.typing;
    if (!t) return;
    this.typing = null;
    clearTimeout(t.timer);
  }

  // ------------------------------------------------------------------ drawing

  /** The „⇄ n“ marks in the left page margin. */
  renderMarks() {
    this.marks.replaceChildren();
    const p = this.host.project();
    const wrap = this.host.paperWrap;
    if (!altsOf(p).length || !wrap.offsetParent) return;
    const zoom = parseFloat(getComputedStyle(wrap).getPropertyValue('--zoom')) || 1;
    const wr = wrap.getBoundingClientRect();
    const script = this.host.editor.root;
    // Right edge just before the text column (the page's left margin, clear of the scene numbers) – never over the text.
    const left = script.offsetLeft + (parseFloat(getComputedStyle(script).paddingLeft) || 0) - 6;
    for (const [id, n] of altCounts(p)) {
      const el = this.host.editor.blockEl(id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const label = `Alternativy odstavce: ${n}`;
      const b = btn('alt-mark', `⇄ ${n}`, label);
      b.style.top = `${(rect.top - wr.top) / zoom}px`;
      b.style.left = `${left}px`;
      b.dataset.block = id;
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        this.blockId = id;
        this.open(true, 'block');
      });
      this.marks.append(b);
    }
  }

  /** `around` = a collaborator's change: what has the focus stays in the page (redraw.ts). */
  render(around = false) {
    this.pending = false;
    const p = this.host.project();
    const panel = this.panel;
    const active = panel.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const keep = active?.dataset.focus;
    const ro = this.host.readOnly();

    const head = h('div', 'sn-head');
    head.append(h('strong', '', 'Alternativy'), h('span', 'spacer'));
    const close = btn('btn icon panel-close', '×', 'Zavřít panel (Esc)');
    close.addEventListener('click', () => {
      this.open(false);
      this.host.restoreCaret();
    });
    head.append(close);

    const tabs = h('div', 'alt-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of [['block', 'Odstavec'], ['all', 'Všechny']] as const) {
      const t = btn(`btn alt-tab${this.tab === id ? ' on' : ''}`, label);
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(this.tab === id));
      t.dataset.focus = `tab:${id}`;
      t.addEventListener('click', () => {
        this.endTyping();
        this.tab = id;
        this.render();
      });
      tabs.append(t);
    }
    const body = h('div', 'alt-body');
    if (this.tab === 'block') this.renderBlock(body, p, ro);
    else this.renderAll(body, p, ro);
    if (around) {
      const fresh = h('div');
      fresh.append(head, tabs, body);
      const back = holdScroll(panel, '.alt-body', '.alt-item');
      if (redrawKeeping(panel, fresh, () => focusView(panel, 'Alternativy'))) back();
      else this.pending = true; // (its alternate is gone, read-only now: once it is left)
      return;
    }
    panel.replaceChildren(head, tabs, body);
    if (keep) panel.querySelector<HTMLElement>(`[data-focus="${CSS.escape(keep)}"]`)?.focus();
  }

  private renderBlock(body: HTMLElement, p: Project, ro: boolean) {
    const b = this.blockId ? p.blocks.find((x) => x.id === this.blockId) : undefined;
    if (!b) {
      body.append(h('p', 'alt-empty', 'Klikněte do odstavce scénáře – tady uvidíte jeho alternativy.'));
      return;
    }
    const main = h('div', 'alt-main');
    main.append(h('div', 'alt-label', `Ve scénáři · ${ELEMENT_LABELS[b.type]}`), h('div', 'alt-text', excerpt(b.text, 400)));
    body.append(main);
    const own = altsFor(p, b.id);
    const bar = h('div', 'alt-bar');
    const save = btn('btn', 'Uložit jako alternativu', 'Uložit odstavec jako alternativu', ALT_KEYS.save);
    save.dataset.focus = 'save';
    save.disabled = ro;
    save.addEventListener('click', () => this.save(b.id));
    const prev = btn('btn icon', '‹', 'Předchozí alternativa do scénáře', ALT_KEYS.prev);
    prev.dataset.focus = 'prev';
    const next = btn('btn icon', '›', 'Další alternativa do scénáře', ALT_KEYS.next);
    next.dataset.focus = 'next';
    prev.disabled = next.disabled = ro || !own.length;
    prev.addEventListener('click', () => this.cycle(-1, b.id));
    next.addEventListener('click', () => this.cycle(1, b.id));
    bar.append(save, h('span', 'spacer'), prev, next);
    body.append(bar);
    const status = h('p', 'alt-count', own.length ? `Alternativ: ${own.length}` : 'Odstavec zatím nemá žádnou alternativu.');
    body.append(status);
    const list = h('ol', 'alt-list');
    own.forEach((a, i) => {
      const li = h('li', 'alt-item');
      li.dataset.id = a.id;
      const label = [`${i + 1}. ${ELEMENT_LABELS[a.type]}`];
      if (a.src?.k === 'merge') label.push(`ze sloučení${a.src.l ? `: ${a.src.l}` : ''}`);
      li.append(h('div', 'alt-label', label.join(' · ')));
      const ta = h('textarea', 'alt-edit bible-input');
      ta.value = a.text;
      ta.rows = Math.min(8, Math.max(2, a.text.split('\n').length + 1));
      ta.readOnly = ro;
      ta.setAttribute('aria-label', `Alternativa ${i + 1}`);
      // A paragraph of the script (#535, as #506): its language, the device's spelling check only in its own.
      setSpellLang(ta, scriptLang(this.host.project()));
      ta.dataset.focus = `edit:${a.id}`;
      // (The field may stay for long: the alternate as it was last.)
      let last = a;
      const now = () => {
        const x = altsFor(this.host.project(), b.id).find((y) => y.id === a.id);
        if (x) last = x;
        return x;
      };
      ta.addEventListener('input', () => {
        now();
        this.input(last, ta.value);
      });
      followProject(fieldPlace(ta, 'alt', a.id, 'text'), () => now()?.text);
      ta.addEventListener('blur', () => this.endTyping());
      const acts = h('div', 'alt-acts');
      const use = btn('btn', 'Použít jako hlavní', 'Použít jako hlavní – verze ve scénáři se stane alternativou');
      use.dataset.focus = `use:${a.id}`;
      use.disabled = ro;
      use.addEventListener('click', () => this.promote(b.id, a.id));
      const del = btn('btn', 'Zahodit', 'Zahodit alternativu (Zpět ji vrátí)');
      del.dataset.focus = `del:${a.id}`;
      del.disabled = ro;
      del.addEventListener('click', () => this.discard(a.id));
      acts.append(use, del);
      li.append(ta, acts);
      list.append(li);
    });
    body.append(list);
  }

  private countTimer = 0;

  private renderAll(body: HTMLElement, p: Project, ro: boolean) {
    const search = h('input', 'alt-search bible-input');
    search.type = 'search';
    search.placeholder = 'Hledat v alternativách';
    search.setAttribute('aria-label', 'Hledat v alternativách');
    search.value = this.query;
    search.dataset.focus = 'search';
    search.addEventListener('input', () => {
      this.query = search.value;
      this.render();
      // Said after a pause in typing, not every count on the way.
      clearTimeout(this.countTimer);
      this.countTimer = window.setTimeout(() => announce(this.panel.querySelector('.alt-count')?.textContent ?? ''), 500);
      const s = this.panel.querySelector<HTMLInputElement>('.alt-search');
      s?.setSelectionRange(s.value.length, s.value.length);
    });
    body.append(search);
    const found = searchAlts(p, this.query);
    const ids = new Set(p.blocks.map((b) => b.id));
    const index = new Map(p.blocks.map((b, i) => [b.id, i] as const));
    const inScript = found.filter((a) => ids.has(a.b)).sort((a, b) => index.get(a.b)! - index.get(b.b)! || a.o - b.o);
    const orphanIds = new Set(found.filter((a) => !ids.has(a.b)).map((a) => a.id));
    const orphans = orphanAlts(p, ids).filter((a) => orphanIds.has(a.id));
    const total = altsOf(p).length;
    const sum = h('p', 'alt-count', !total ? 'Ve scénáři nejsou žádné alternativy.' : this.query.trim() ? `Nalezeno: ${found.length} z ${total}` : `Alternativ: ${total}`);
    body.append(sum);
    const scenes = this.host.scenes();
    const sceneOf = (i: number) => {
      let label = 'Před první scénou';
      for (const s of scenes) if (s.start <= i) label = `Scéna ${s.label}`;
      return label;
    };
    const list = h('ul', 'alt-list');
    for (const a of inScript.slice(0, LIST_MAX)) {
      const i = index.get(a.b)!;
      const li = h('li', 'alt-item');
      li.dataset.id = a.id;
      const go = btn('alt-go', '', `Přejít na odstavec (${sceneOf(i)})`);
      go.dataset.focus = `go:${a.id}`;
      go.append(h('span', 'alt-label', `${sceneOf(i)} · ${excerpt(p.blocks[i].text, 60)}`), h('span', 'alt-text', excerpt(a.text)));
      go.addEventListener('click', () => {
        this.blockId = a.b;
        this.tab = 'block';
        this.host.showScript();
        this.host.editor.focusBlock(a.b);
        this.render();
      });
      li.append(go);
      list.append(li);
    }
    body.append(list);
    if (inScript.length > LIST_MAX) body.append(h('p', 'alt-count', `… a dalších ${inScript.length - LIST_MAX} – upřesněte hledání.`));
    if (!orphans.length) return;
    body.append(h('h3', 'alt-sub', 'Bez odstavce'), h('p', 'alt-count', 'Alternativy smazaných odstavců – vraťte je do scénáře, nebo zahoďte.'));
    const ol = h('ul', 'alt-list');
    for (const a of orphans.slice(0, LIST_MAX)) {
      const li = h('li', 'alt-item');
      li.dataset.id = a.id;
      li.append(h('div', 'alt-label', ELEMENT_LABELS[a.type]), h('div', 'alt-text', excerpt(a.text, 400)));
      const acts = h('div', 'alt-acts');
      const back = btn('btn', 'Vrátit do scénáře', 'Vrátit do scénáře za odstavec s kurzorem');
      back.dataset.focus = `back:${a.id}`;
      back.disabled = ro;
      back.addEventListener('click', () => this.restore(a.id));
      const del = btn('btn', 'Zahodit', 'Zahodit alternativu (Zpět ji vrátí)');
      del.dataset.focus = `del:${a.id}`;
      del.disabled = ro;
      del.addEventListener('click', () => this.discard(a.id));
      acts.append(back, del);
      li.append(acts);
      ol.append(li);
    }
    body.append(ol);
  }
}
