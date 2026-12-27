/**
 * The editor of a research note's text (#352 part B, D-176): a contenteditable that never lets the browser
 * change it on its own – every input is read from `beforeinput` and done on the note's text and spans
 * (notedoc.ts), then drawn again. Only a composition (IME, dead keys) is typed by the browser and read back
 * when it ends. So Zpět / Znovu stay the workspace's (D-140) and the text is always exactly what is saved.
 *
 * Lines are drawn by their kind (a heading, a list item with a bullet, a checklist item with a box, a picture);
 * their marks („# “, „- “, „- [ ] “) are hidden. Bold, italic and underline are drawn by formatdom.ts.
 */
import { alignRuns, htmlRuns, toHtml } from './markcodec';
import { runNodes } from './formatdom';
import { MARK_LIMITS, mergeSpans, shift, shiftMany, sliceSpans, wholeRuns, typingFormat, type Pending, type Span, type StyleKind } from './textmarks';
import { keepsCaret } from './focusreturn';
import { movedCaret } from './livefield';
import { mergeTyped } from './local/mergetext';
import { stripInvisible } from './shorttext';
import { DEFAULT_SCRIPT_LANG } from './scriptlang';
import { setSpellcheck, systemSpellcheck } from './spell/system';
import {
  backspace,
  contentStart,
  coversVisible,
  del,
  enter,
  fitCaret,
  insert,
  kindAt,
  lineAt,
  NOTE_IMAGES_MAX,
  noteImages,
  noteLines,
  noteSpans,
  replace,
  setKind,
  sliceNote,
  toggleDone,
  toggleMark,
  touchedKinds,
  type Edited,
  type LineKind,
  type NoteDoc,
  type SetKind,
} from './notedoc';

/** Keys of the note's text (shown in tooltips and in Soubor ▾ → Rešerše). */
export const NOTE_KEYS = {
  bold: 'Ctrl+B',
  italic: 'Ctrl+I',
  underline: 'Ctrl+U',
  h1: 'Ctrl+Shift+1',
  h2: 'Ctrl+Shift+2',
  h3: 'Ctrl+Shift+3',
  ul: 'Ctrl+Shift+8',
  todo: 'Ctrl+Shift+9',
} as const;
export type NoteCommand = 'bold' | 'italic' | 'underline' | 'h1' | 'h2' | 'h3' | 'ul' | 'todo';

/** Which command of the note's text a key press is (null = not one). Pure: tested in Node. */
export function noteKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean }): NoteCommand | null {
  if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (!e.shiftKey) {
    const k = e.key.toLowerCase();
    // By the letter the layout types; a layout of another script: the physical key.
    const l = /^[a-z]$/.test(k) ? k : /^Key[A-Z]$/.test(e.code ?? '') ? e.code!.slice(3).toLowerCase() : '';
    return l === 'b' ? 'bold' : l === 'i' ? 'italic' : l === 'u' ? 'underline' : null;
  }
  // Digits by the physical key (a Czech layout types „+ě š“ on them – D-081).
  const d = /^(Digit|Numpad)([0-9])$/.exec(e.code ?? '')?.[2];
  return d === '1' ? 'h1' : d === '2' ? 'h2' : d === '3' ? 'h3' : d === '8' ? 'ul' : d === '9' ? 'todo' : null;
}

export interface NoteEditorHost {
  /** The picture of an address (the project's or this window's copy); undefined = not here. */
  image(h: string): string | undefined;
  /** After an edit: `step` = its own step of Zpět (else typing joined with the typing around it). */
  change(d: NoteDoc, step: boolean): void;
  /** Image files dropped or pasted at `pos` (the host fits and inserts them). */
  images(files: File[], pos: number): void;
  /** A message (a refused paste). */
  say(text: string): void;
  readOnly(): boolean;
  /** The place just composed was changed by a collaborator too: `kept` is the text now, `other` the text with theirs. */
  clash?(kept: string, other: string): void;
  /** Longest text. */
  max: number;
  /** The text's language (the project's script language, #535); absent = the default (Czech). */
  lang?(): string;
}

const ACT = new Set(['insertText', 'insertReplacementText', 'insertParagraph', 'insertLineBreak']);

/** The editors by their element (the workspace's keys, tests). */
const BY_EL = new WeakMap<Element, NoteEditor>();
export const editorOf = (el: Element | null | undefined): NoteEditor | undefined => (el ? BY_EL.get(el) : undefined);

export class NoteEditor {
  readonly el: HTMLDivElement;
  private doc: NoteDoc;
  private pending: Pending | null = null;
  private composing = false;
  /** The project's text that came during a composition: merged with it when it ends (#679). */
  private incoming: NoteDoc | null = null;
  /** The selection as last seen in the editor (a menu command run while the focus is elsewhere uses it). */
  private last = { s: 0, e: 0 };
  /** … made from its end to its start. */
  private backward = false;
  /** Where the user was when the focus left (from – to, as selected), with the text then (#781). */
  private kept: { start: number; end: number; value: string } | null = null;
  /** The text dragged from this editor (a drop in it moves the text with its format). */
  private dragged: { s: number; e: number; text: string } | null = null;
  /** The picture elements drawn last, by address – a redraw reuses them (no decoding of big pictures per key). */
  private imgs = new Map<string, HTMLImageElement>();

  constructor(
    doc: NoteDoc,
    private host: NoteEditorHost,
  ) {
    this.doc = { text: doc.text, spans: noteSpans(doc.spans, doc.text.length) };
    const el = document.createElement('div');
    this.el = el;
    BY_EL.set(el, this);
    el.className = 'rs-note-text';
    el.contentEditable = host.readOnly() ? 'false' : 'true';
    el.setAttribute('role', 'textbox');
    el.setAttribute('aria-multiline', 'true');
    // The device's spelling check only in its own language (#535, as #506 – src/spell/system.ts).
    setSpellcheck(el, systemSpellcheck(host.lang?.() ?? DEFAULT_SCRIPT_LANG));
    el.tabIndex = 0;
    el.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
    el.addEventListener('input', () => {
      if (!this.composing) this.syncFromDom();
    });
    el.addEventListener('compositionstart', () => {
      this.composing = true;
    });
    el.addEventListener('compositionend', () => {
      this.composing = false;
      this.syncFromDom();
    });
    el.addEventListener('keydown', (e) => this.onKey(e));
    el.addEventListener('copy', (e) => this.onCopy(e, false));
    el.addEventListener('cut', (e) => this.onCopy(e, true));
    el.addEventListener('paste', (e) => this.onPaste(e));
    el.addEventListener('dragover', (e) => {
      if (!this.host.readOnly() && e.dataTransfer?.types.includes('Files')) e.preventDefault();
    });
    el.addEventListener('drop', (e) => this.onDrop(e));
    el.addEventListener('dragstart', (e) => {
      const { s, e: end } = this.selection();
      this.dragged = s < end ? { s, e: end, text: this.doc.text.slice(s, end) } : null;
      if (this.dragged && e.dataTransfer) {
        const piece = sliceNote(this.doc, s, end);
        e.dataTransfer.setData('text/plain', piece.text);
        if (piece.spans.length) e.dataTransfer.setData('text/html', toHtml([piece]));
      }
    });
    el.addEventListener('dragend', () => (this.dragged = null));
    el.addEventListener('mousedown', () => (this.pending = null));
    el.addEventListener('keyup', () => this.remember());
    el.addEventListener('mouseup', () => this.remember());
    const at = () => {
      const { s, e } = this.selection();
      return this.backward ? { start: e, end: s, value: this.value } : { start: s, end: e, value: this.value };
    };
    const seen = () => void (this.kept = at());
    el.addEventListener('blur', seen);
    keepsCaret(el, {
      seen,
      // (Not `last`: the focus alone has put the caret at the start, and the toolbar has read it there already.)
      back: () => {
        const k = this.kept;
        if (!k) return this.select(this.last.s, this.last.e);
        const [lo, hi] = [Math.min(k.start, k.end), Math.max(k.start, k.end)];
        const s = movedCaret(k.value, this.value, lo, lo !== hi);
        const e = Math.max(s, movedCaret(k.value, this.value, hi));
        if (k.start > k.end) this.select(e, s);
        else this.select(s, e);
      },
      at,
      put: (s, e) => this.select(s, e),
    });
    this.draw();
  }

  /** The note's text. */
  get value(): string {
    return this.doc.text;
  }
  get spans(): Span[] {
    return this.doc.spans;
  }
  get selectionStart(): number {
    return this.selection().s;
  }
  get selectionEnd(): number {
    return this.selection().e;
  }
  /** The selection: the DOM's while the focus is in the editor, else the last one seen. */
  selection(): { s: number; e: number } {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (sel && sel.rangeCount && this.el.contains(sel.anchorNode) && this.el.contains(sel.focusNode)) {
      const a = this.posOf(sel.anchorNode!, sel.anchorOffset);
      const b = this.posOf(sel.focusNode!, sel.focusOffset);
      this.last = { s: Math.min(a, b), e: Math.max(a, b) };
      this.backward = a > b;
    }
    return { ...this.last };
  }
  private remember() {
    this.selection();
  }

  /** The text and spans set from outside (Zpět, a collaborator's change) – the caret kept where it may stand. */
  set(doc: NoteDoc) {
    const focused = this.el.contains(document.activeElement);
    const { s, e } = this.selection();
    const { backward } = this;
    this.doc = { text: doc.text, spans: noteSpans(doc.spans, doc.text.length) };
    this.draw();
    const [from, to] = [Math.min(s, doc.text.length), Math.min(e, doc.text.length)];
    if (focused) this.select(backward ? to : from, backward ? from : to);
  }

  /**
   * The text as the project has it now (a collaborator's change, #679): shown also while the user writes here – what is
   * typed is in the project already. The caret, the selection and a format switched on stay; an unfinished composition is
   * never touched (merged when it ends). true = drawn again.
   */
  receive(doc: NoteDoc): boolean {
    const d = { text: doc.text, spans: noteSpans(doc.spans, doc.text.length) };
    const same = d.text === this.doc.text && sameSpanList(d.spans, this.doc.spans);
    if (this.composing) {
      this.incoming = same ? null : d;
      return false;
    }
    if (!same) this.take(d);
    return !same;
  }

  private take(d: NoteDoc, at: { s: number; e: number } = this.selection()) {
    const sel = window.getSelection();
    const here = this.el.contains(document.activeElement);
    const back = !!sel?.rangeCount && this.el.contains(sel.anchorNode) && this.el.contains(sel.focusNode) && at.s < at.e && this.posOf(sel.anchorNode!, sel.anchorOffset) > this.posOf(sel.focusNode!, sel.focusOffset);
    const was = this.doc.text;
    const moved = (s: number, e: number) => {
      const from = movedCaret(was, d.text, s, s !== e);
      return { s: from, e: Math.max(from, movedCaret(was, d.text, e)) };
    };
    const { s, e } = moved(at.s, at.e);
    if (this.dragged) {
      const g = moved(this.dragged.s, this.dragged.e);
      this.dragged = d.text.slice(g.s, g.e) === this.dragged.text ? { ...this.dragged, ...g } : null;
    }
    // The focus is elsewhere (a list, a button): a selection left here would point into the old drawing – and set again it
    // would take the focus. The place is kept in `last`.
    if (!here && sel?.rangeCount && this.el.contains(sel.anchorNode)) sel.removeAllRanges();
    this.unticked = null;
    this.doc = d;
    this.draw();
    this.last = { s, e };
    if (here) this.select(back ? e : s, back ? s : e);
  }

  focus() {
    this.el.focus();
    this.select(this.last.s, this.last.e);
  }

  /** Selects [s, e) (a caret when equal). */
  setSelectionRange(s: number, e: number) {
    this.select(s, e);
  }

  /** The kind of the caret's line (the toolbar's state). */
  kindHere(): LineKind {
    return kindAt(this.doc, this.selection().s);
  }
  /** Whether the selection (or the format typing would take) has the kind. */
  hasMark(k: StyleKind): boolean {
    const { s, e } = this.selection();
    if (s === e) return this.pending?.[k] ?? !!typingFormat(this.doc.spans, this.doc.text.length, s)[k];
    return coversVisible(this.doc, s, e, k);
  }

  /** A command of the note's text (keys, the toolbar, Soubor ▾ → Rešerše). */
  command(c: NoteCommand) {
    if (this.host.readOnly()) return;
    const { s, e } = this.selection();
    if (c === 'bold' || c === 'italic' || c === 'underline') {
      if (s === e) {
        // No selection: what is typed next (the toolbar shows it).
        const now = this.pending?.[c] ?? !!typingFormat(this.doc.spans, this.doc.text.length, s)[c];
        this.pending = { ...this.pending, [c]: !now };
        this.el.dispatchEvent(new Event('rs-format'));
        return;
      }
      const d = toggleMark(this.doc, s, e, c);
      return this.apply({ ...d, s, e }, true);
    }
    if (c !== 'todo') return this.apply(setKind(this.doc, s, e, c as SetKind), true);
    // A checklist: ticked, unticked, the third press on the same lines removes it (#486, D-176).
    const again = this.unticked !== null && this.unticked.text === this.doc.text && this.unticked.s === s && this.unticked.e === e;
    const kinds = touchedKinds(this.doc, s, e);
    const untick = !again && kinds.length > 0 && kinds.every((k) => k === 'done');
    this.apply(setKind(this.doc, s, e, 'todo', again), true);
    const now = this.selection();
    this.unticked = untick ? { text: this.doc.text, s: now.s, e: now.e } : null;
  }
  /** The text and selection right after Ctrl+Shift+9 unticked lines (the next press removes the checklist). */
  private unticked: { text: string; s: number; e: number } | null = null;

  /** Text put in over the selection – e.g. a link chosen in the suggestion; one step when `step`. */
  replaceRange(s: number, e: number, text: string, caret?: number, step = true) {
    const r = replace(this.doc, s, e, text, null);
    if (caret !== undefined) r.s = r.e = caret;
    this.apply(r, step);
  }

  /** The note's text with a change done (pictures inserted, a box ticked) – one step. */
  applyDoc(r: Edited) {
    this.apply(r, true);
  }

  // ---------------------------------------------------------------- drawing

  private draw() {
    const { text, spans } = this.doc;
    const lines = noteLines(text);
    const out: HTMLElement[] = [];
    const was = this.imgs;
    this.imgs = new Map();
    this.reuse = was;
    lines.forEach((l, i) => {
      const row = document.createElement('div');
      row.className = `rs-nl rs-nl-${l.kind}`;
      row.dataset.i = String(i);
      if (l.kind === 'img') {
        row.append(this.figure(l.img!, l.alt ?? '', i));
        out.push(row);
        return;
      }
      if (l.kind === 'ul') row.append(deco('•'));
      if (l.kind === 'todo' || l.kind === 'done') {
        const box = document.createElement('span');
        box.className = 'rs-nl-deco';
        box.contentEditable = 'false';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'rs-nl-check';
        cb.checked = l.kind === 'done';
        cb.disabled = this.host.readOnly();
        cb.tabIndex = -1;
        cb.setAttribute('aria-label', l.kind === 'done' ? 'Hotovo – odškrtnout' : 'Zaškrtnout jako hotové');
        cb.title = `Zaškrtnout / odškrtnout (${NOTE_KEYS.todo} na řádku)`;
        cb.addEventListener('mousedown', (e) => e.preventDefault());
        cb.addEventListener('click', (e) => {
          e.preventDefault();
          this.tick(i);
        });
        box.append(cb);
        row.append(box);
      }
      const t = document.createElement('span');
      t.className = 'rs-nl-text';
      const c = contentStart(l);
      const own = text.slice(c, l.end);
      if (own) t.append(...runNodes(wholeRuns(own, sliceSpans(spans, c, l.end))));
      else t.append(document.createElement('br'));
      row.append(t);
      out.push(row);
    });
    this.el.replaceChildren(...out);
    this.el.classList.toggle('rs-empty', !text);
    this.reuse = new Map();
  }
  private reuse = new Map<string, HTMLImageElement>();

  /** The picture element of an address: the one drawn before when its picture is the same (once per draw). */
  private imgOf(h: string, data: string): HTMLImageElement {
    const old = this.reuse.get(h);
    this.reuse.delete(h);
    const img = old && old.getAttribute('src') === data ? old : document.createElement('img');
    if (img !== old) img.src = data;
    if (!this.imgs.has(h)) this.imgs.set(h, img);
    return img;
  }

  private figure(h: string, alt: string, line: number): HTMLElement {
    const f = document.createElement('figure');
    f.className = 'rs-nl-fig';
    f.contentEditable = 'false';
    const data = this.host.image(h);
    if (data) {
      const img = this.imgOf(h, data);
      img.alt = alt || 'Obrázek v poznámce';
      img.draggable = false;
      f.append(img);
    } else f.append(Object.assign(document.createElement('div'), { className: 'rs-nl-missing', textContent: 'Obrázek tu zatím není (načte se od spolupracovníka, nebo ho projekt ztratil).' }));
    if (alt) f.append(Object.assign(document.createElement('figcaption'), { textContent: alt }));
    if (!this.host.readOnly()) {
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'rs-nl-del';
      x.textContent = '×';
      x.title = 'Odebrat obrázek z poznámky (Zpět ho vrátí)';
      x.setAttribute('aria-label', 'Odebrat obrázek z poznámky');
      x.addEventListener('mousedown', (e) => e.preventDefault());
      x.addEventListener('click', () => {
        const l = noteLines(this.doc.text)[line];
        if (l?.kind === 'img') this.apply(backspace(this.doc, l.end, l.end), true);
      });
      f.append(x);
    }
    return f;
  }

  // ---------------------------------------------------------------- offsets <-> DOM

  private rowOf(n: Node): HTMLElement | null {
    let x: Node | null = n;
    while (x && x !== this.el) {
      if (x instanceof HTMLElement && x.classList.contains('rs-nl')) return x;
      x = x.parentNode;
    }
    return null;
  }

  /** The offset of the text a DOM position stands at. */
  posOf(node: Node, offset: number): number {
    const lines = noteLines(this.doc.text);
    if (node === this.el) {
      const row = this.el.childNodes[offset] as HTMLElement | undefined;
      const i = row ? Number(row.dataset?.i) : NaN;
      return Number.isInteger(i) && lines[i] ? fitCaret(this.doc.text, contentStart(lines[i])) : this.doc.text.length;
    }
    const row = this.rowOf(node);
    const i = row ? Number(row.dataset.i) : NaN;
    const l = Number.isInteger(i) ? lines[i] : undefined;
    if (!row || !l) return this.last.s;
    if (l.kind === 'img') return l.end;
    const t = row.querySelector<HTMLElement>('.rs-nl-text');
    if (!t || !t.contains(node)) {
      // On the row itself: before its text = the content's start, after it = the line's end.
      if (node === row && t) return Array.prototype.indexOf.call(row.childNodes, t) >= offset ? contentStart(l) : l.end;
      return contentStart(l);
    }
    // The characters of the line's text before the position.
    const r = document.createRange();
    r.setStart(t, 0);
    r.setEnd(node, offset);
    const n = r.toString().length;
    return Math.min(l.end, contentStart(l) + n);
  }

  /** The DOM position of an offset of the text. */
  private domAt(pos: number): [Node, number] {
    const lines = noteLines(this.doc.text);
    const p = fitCaret(this.doc.text, pos);
    const i = lineAt(lines, p);
    const l = lines[i];
    const row = this.el.children[i] as HTMLElement | undefined;
    if (!row) return [this.el, this.el.childNodes.length];
    if (l.kind === 'img') return [row, row.childNodes.length];
    const t = row.querySelector<HTMLElement>('.rs-nl-text')!;
    let k = p - contentStart(l);
    const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
    let lastText: Text | null = null;
    for (let x = walker.nextNode(); x; x = walker.nextNode()) {
      const len = (x as Text).length;
      if (k <= len) return [x, k];
      k -= len;
      lastText = x as Text;
    }
    return lastText ? [lastText, lastText.length] : [t, 0];
  }

  private select(s: number, e: number) {
    const sel = window.getSelection();
    this.last = { s: Math.min(s, e), e: Math.max(s, e) };
    this.backward = s > e;
    if (!sel || !this.el.isConnected) return;
    const [an, ao] = this.domAt(s);
    const [fn, fo] = this.domAt(e);
    try {
      sel.setBaseAndExtent(an, ao, fn, fo);
    } catch {
      /* a node gone meanwhile */
    }
  }

  // ---------------------------------------------------------------- edits

  private apply(r: Edited, step: boolean) {
    const over = r.text.length > this.host.max && r.text.length > this.doc.text.length;
    const marks = r.spans.length > MARK_LIMITS.perText && r.spans.length > this.doc.spans.length;
    const pics = noteImages(r.text).length;
    const many = pics > NOTE_IMAGES_MAX && pics > noteImages(this.doc.text).length;
    if (over || marks || many) {
      this.host.say(
        over ? 'Text poznámky je u konce délky – víc se do něj nevejde.' : marks ? 'Text poznámky má už tolik formátování, kolik se do něj vejde.' : `Do jedné poznámky jde vložit nejvýš ${NOTE_IMAGES_MAX} různých obrázků.`,
      );
      // What the browser may have typed meanwhile (a composition) goes; the text stays as it was.
      const { s, e } = this.last;
      this.draw();
      this.select(fitCaret(this.doc.text, Math.min(s, this.doc.text.length)), fitCaret(this.doc.text, Math.min(e, this.doc.text.length)));
      return;
    }
    // A picture added or removed is always a step of its own (never joined with typing).
    if (!step && noteImages(r.text).join() !== noteImages(this.doc.text).join()) step = true;
    const changed = r.text !== this.doc.text || !sameSpanList(r.spans, this.doc.spans);
    this.doc = { text: r.text, spans: r.spans };
    this.draw();
    this.select(fitCaret(r.text, r.s), fitCaret(r.text, r.e));
    if (changed) this.host.change({ text: this.doc.text, spans: this.doc.spans }, step);
  }

  private tick(line: number) {
    if (this.host.readOnly()) return;
    const d = toggleDone(this.doc, line);
    if (!d) return;
    const { s, e } = this.selection();
    this.apply({ ...d, s, e }, true);
  }

  private onBeforeInput(e: InputEvent) {
    if (this.host.readOnly()) return void e.preventDefault();
    const t = e.inputType;
    // A composition is the browser's (read back when it ends).
    if (t === 'insertCompositionText' || e.isComposing || this.composing) return;
    e.preventDefault();
    const { s, e: end } = this.selection();
    const d = this.doc;
    if (t === 'formatBold' || t === 'formatItalic' || t === 'formatUnderline') return this.command(t === 'formatBold' ? 'bold' : t === 'formatItalic' ? 'italic' : 'underline');
    if (!ACT.has(t) && !t.startsWith('delete')) return; // pastes, drops and cuts have their own events; undo is the workspace's
    if (t === 'insertParagraph') return this.apply(enter(d, s, end), true);
    if (t === 'insertLineBreak') return this.apply(insert(d, s, end, '\n'), true);
    if (t === 'insertText' || t === 'insertReplacementText') {
      let data = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      data = stripInvisible(data.replace(/\r\n?/g, '\n'));
      if (!data) return;
      let a = s;
      let b = end;
      // A spelling correction replaces its word (not the selection).
      const r = t === 'insertReplacementText' ? e.getTargetRanges?.()[0] : undefined;
      if (r) {
        a = this.posOf(r.startContainer, r.startOffset);
        b = this.posOf(r.endContainer, r.endOffset);
      }
      const pending = this.pending;
      // The format switched on goes with the typed text; the next characters take it from the one before.
      this.pending = null;
      // Typing on a picture line: a new line after it.
      return this.apply(insert(d, a, b, data, pending), false);
    }
    if (t === 'deleteContentBackward') return this.apply(backspace(d, s, end), false);
    if (t === 'deleteWordBackward') return this.apply(backspace(d, s, end, true), false);
    if (t === 'deleteContentForward') return this.apply(del(d, s, end), false);
    if (t === 'deleteWordForward') return this.apply(del(d, s, end, true), false);
    if (t === 'deleteSoftLineBackward' || t === 'deleteHardLineBackward') {
      if (s !== end) return this.apply(replace(d, s, end, ''), true);
      const lines = noteLines(d.text);
      const l = lines[lineAt(lines, s)];
      return this.apply(s > contentStart(l) ? replace(d, contentStart(l), s, '') : backspace(d, s, s), true);
    }
    if (t === 'deleteSoftLineForward' || t === 'deleteHardLineForward') {
      if (s !== end) return this.apply(replace(d, s, end, ''), true);
      const lines = noteLines(d.text);
      const l = lines[lineAt(lines, s)];
      return this.apply(s < l.end ? { ...replace(d, s, l.end, ''), s, e: s } : del(d, s, s), true);
    }
    if (t === 'deleteByCut' || t === 'deleteByDrag') return;
    if (s !== end) this.apply(replace(d, s, end, ''), true);
  }

  /** What a composition (or a browser's own change) left in the editor, read back into the text. */
  private syncFromDom() {
    const incoming = this.incoming;
    this.incoming = null;
    const lines = noteLines(this.doc.text);
    const parts: string[] = [];
    let ok = true;
    for (const n of Array.from(this.el.childNodes)) {
      const row = n instanceof HTMLElement && n.classList.contains('rs-nl') ? n : null;
      const i = row ? Number(row.dataset.i) : NaN;
      const l = Number.isInteger(i) ? lines[i] : undefined;
      if (!row || !l) {
        // Something the browser put there: its text as a line of its own.
        const t = n.textContent ?? '';
        if (t) parts.push(t);
        else ok = ok && n.nodeName === 'BR';
        continue;
      }
      if (l.kind === 'img') {
        parts.push(this.doc.text.slice(l.start, l.end));
        // Text the browser put on the picture's row (next to its figure): a line of its own after it.
        const extra = Array.from(row.childNodes)
          .filter((x) => !(x instanceof HTMLElement && x.classList.contains('rs-nl-fig')))
          .map((x) => x.textContent ?? '')
          .join('');
        if (extra) parts.push(extra);
        continue;
      }
      const t = row.querySelector('.rs-nl-text')?.textContent ?? '';
      parts.push(this.doc.text.slice(l.start, contentStart(l)) + t);
    }
    const text = stripInvisible(parts.join('\n'));
    const caret = this.caretFromDom(lines, text);
    if (incoming && (!ok || text === this.doc.text)) {
      const at = Math.min(caret, this.doc.text.length);
      return this.take(incoming, { s: at, e: at });
    }
    if (!ok || text === this.doc.text) {
      this.draw();
      this.select(Math.min(caret, this.doc.text.length), Math.min(caret, this.doc.text.length));
      return;
    }
    // The spans moved as typing moves them (the caret tells where among repeated characters).
    const spans = noteSpans(shift(this.doc.spans, this.doc.text, text, this.pending, caret), text.length);
    if (!incoming) return this.apply({ text, spans, s: caret, e: caret }, false);
    // What was composed onto the project's text of now: against the text both started from.
    const old = this.doc;
    const m = mergeTyped(old.text, text, incoming.text, true);
    const over = m.text.length > this.host.max;
    const out = over ? text : m.text;
    const at = movedCaret(text, out, caret);
    const fit = (own: readonly Span[], from: string) => shiftMany(own, from, out);
    this.doc = incoming;
    this.apply({ text: out, spans: noteSpans(mergeSpans(fit(old.spans, old.text), fit(spans, text), fit(incoming.spans, incoming.text), out), out.length), s: at, e: at }, false);
    const other = over ? incoming.text : m.other;
    if (other !== undefined && this.doc.text === out) this.host.clash?.(out, other);
  }

  private caretFromDom(lines: ReturnType<typeof noteLines>, text: string): number {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !this.el.contains(sel.focusNode)) return text.length;
    // The row and the offset in its text (the old offsets of rows before it may have changed).
    const row = this.rowOf(sel.focusNode!);
    const t = row?.querySelector('.rs-nl-text');
    if (!row || !t || !t.contains(sel.focusNode)) return text.length;
    let n = 0;
    const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
    for (let x = walker.nextNode(); x && x !== sel.focusNode; x = walker.nextNode()) n += (x as Text).length;
    if (sel.focusNode!.nodeType === 3) n += sel.focusOffset;
    const i = Array.prototype.indexOf.call(this.el.childNodes, row);
    const starts = text.split('\n');
    let at = 0;
    for (let k = 0; k < i && k < starts.length; k++) at += starts[k].length + 1;
    const l = lines[Number(row.dataset.i)];
    return Math.min(text.length, at + (l ? l.pre : 0) + n);
  }

  // ---------------------------------------------------------------- keys, clipboard, drops

  private onKey(e: KeyboardEvent) {
    if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' || e.key === 'PageDown') this.pending = null;
    const c = noteKey(e);
    if (!c) return;
    e.preventDefault();
    e.stopPropagation();
    this.command(c);
  }

  private onCopy(e: ClipboardEvent, cut: boolean) {
    const { s, e: end } = this.selection();
    if (s === end || !e.clipboardData) return;
    e.preventDefault();
    const piece = sliceNote(this.doc, s, end);
    e.clipboardData.setData('text/plain', piece.text);
    if (piece.spans.length) e.clipboardData.setData('text/html', toHtml([piece]));
    if (cut && !this.host.readOnly()) this.apply(replace(this.doc, s, end, ''), true);
  }

  private onPaste(e: ClipboardEvent) {
    e.preventDefault();
    if (this.host.readOnly() || !e.clipboardData) return;
    const { s, e: end } = this.selection();
    const files = Array.from(e.clipboardData.files ?? []).filter((f) => f.type.startsWith('image/'));
    const text = stripInvisible((e.clipboardData.getData('text/plain') ?? '').replace(/\r\n?/g, '\n'));
    // Pictures go in at the selection's start; the selection stays (the host may refuse them).
    if (!text && files.length) return this.host.images(files, s);
    if (!text) return;
    // Formatting from the clipboard's HTML (D-175, markcodec): only bold, italic and underline in a note.
    const runs = htmlRuns(e.clipboardData.getData('text/html') ?? '');
    const spans = runs ? noteSpans(alignRuns(runs, [text])[0] ?? [], text.length) : [];
    this.apply(insert(this.doc, s, end, text, null, spans), true);
  }

  private onDrop(e: DragEvent) {
    if (this.host.readOnly()) return void e.preventDefault();
    const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
    const at = this.dropPos(e);
    e.preventDefault();
    if (files.length) return this.host.images(files, at);
    const text = stripInvisible((e.dataTransfer?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n'));
    const drag = this.dragged;
    this.dragged = null;
    // Text dragged within the editor: moved with its format (a drop into itself does nothing).
    if (drag && this.doc.text.slice(drag.s, drag.e) === drag.text) {
      if (at >= drag.s && at <= drag.e) return;
      const piece = sliceNote(this.doc, drag.s, drag.e);
      const cut = replace(this.doc, drag.s, drag.e, '');
      const to = at > drag.e ? at - (drag.e - drag.s) : at;
      return this.apply(insert(cut, to, to, piece.text, null, piece.spans), true);
    }
    if (!text) return;
    const runs = htmlRuns(e.dataTransfer?.getData('text/html') ?? '');
    const spans = runs ? noteSpans(alignRuns(runs, [text])[0] ?? [], text.length) : [];
    this.apply(insert(this.doc, at, at, text, null, spans), true);
  }

  private dropPos(e: DragEvent): number {
    const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    const p = d.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (p && this.el.contains(p.offsetNode)) return fitCaret(this.doc.text, this.posOf(p.offsetNode, p.offset));
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r && this.el.contains(r.startContainer)) return fitCaret(this.doc.text, this.posOf(r.startContainer, r.startOffset));
    return this.selection().s;
  }
}

function deco(t: string): HTMLElement {
  const s = document.createElement('span');
  s.className = 'rs-nl-deco';
  s.contentEditable = 'false';
  s.textContent = t;
  return s;
}

const sameSpanList = (a: readonly Span[], b: readonly Span[]) => a.length === b.length && a.every((m, i) => m.s === b[i].s && m.e === b[i].e && m.k === b[i].k);
