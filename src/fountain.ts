/**
 * Fountain (https://fountain.io) import / export.
 * Supports: title page, scene headings (incl. forced "."), action (incl. forced "!"),
 * characters (incl. forced "@", dual dialogue "^"), parentheticals, dialogue,
 * transitions (incl. forced ">"), centered text, synopses ("="), sections ("#"),
 * notes ([[ ]]), boneyard (/* *\/) and page breaks (===).
 * A note alone on its line(s) is a working note of the script (#341, D-165) – read as one, written as one;
 * a note inside a line of text is a ScriptNote on that element (only on an import, #301).
 */
import { Block, ElementType, emptyMeta, TitleMeta, uid } from './types';
import { FOUNTAIN_SCENE_RE, SCENE_RE } from './scenes';
import { dualPairs } from './dual';
import { flatMarks, groupMarks, sliceSpans, type Span, type TextMark } from './textmarks';
import { parseEmphasis, writeEmphasis } from './markcodec';
import { clipText } from './shorttext';

const TITLE_KEYS: Record<string, keyof TitleMeta> = {
  title: 'title',
  credit: 'credit',
  author: 'author',
  authors: 'author',
  source: 'source',
  'draft date': 'draftDate',
  date: 'draftDate',
  contact: 'contact',
};
const KNOWN_KEYS = new Set([...Object.keys(TITLE_KEYS), 'copyright', 'notes', 'revision', 'contact info']);

const hasLetter = (s: string) => /\p{L}/u.test(s);
const isAllCaps = (s: string) => hasLetter(s) && s === s.toUpperCase();
const stripEmphasis = (s: string) => s.replace(/(\*{1,3}|_)(.+?)\1/g, '$2');
/** „INT. DŮM - DEN #12#“ without the number (no pattern: a line of many spaces stays quick, #697). */
const stripSceneNumber = (s: string) => {
  const t = s.trimEnd();
  const k = t.endsWith('#') && t.length > 1 ? t.lastIndexOf('#', t.length - 2) : -1;
  return k < 0 ? s : t.slice(0, k).trimEnd();
};

/** Whether a line is a field of a title page („Title: …“). */
export const isTitleField = (l: string): boolean => {
  const m = /^\s*([A-Za-z][A-Za-z ]*?)\s*:/.exec(l.slice(0, 60));
  return !!m && KNOWN_KEYS.has(m[1].toLowerCase());
};

export function isCharacterCue(t: string): boolean {
  // A cue is short; a long line is never matched by the patterns below (a hostile file, G4).
  if (t.length > 200) return false;
  const name = t
    .replace(/\s*\^$/, '')
    .replace(/\(.*\)\s*$/, '')
    .trim();
  return name.length > 0 && isAllCaps(name);
}

export interface ParsedFountain {
  meta: Partial<TitleMeta>;
  blocks: Block[];
  /** Notes `[[ ]]` with the element they were in (or after) – only with `{ notes: true }` (#301). */
  notes: { blockId: string; text: string }[];
  /** Emphasis of the elements' text (`**bold**`, `*italic*`, `_underline_` – #353, D-175); none = undefined. */
  textMarks?: TextMark[];
}

/** Parts of a TV episode that are acts of their own – only as the whole centred line (no false acts). */
const ACT_NAMES = /^(?:TEASER|COLD OPEN|TAG|PROLOG|PROLOGUE|EPILOG|EPILOGUE)$/i;

/**
 * Centred Fountain text that names an act (#297): „AKT 2“, „1. AKT“, „KONEC AKTU“, „ACT ONE“, „END OF ACT
 * TWO“ – or exactly TEASER, COLD OPEN, TAG, PROLOG(UE), EPILOG(UE) (any case).
 */
export function isActText(t: string): boolean {
  if (ACT_NAMES.test(t.trim().replace(/\s+/g, ' '))) return true;
  return t.length <= 60 && /(?:^|[\s.])(?:AKT|AKTU|ACT)(?=$|[\s.:,])/i.test(t);
}

/** Characters of one imported note. */
const NOTE_MAX = 10_000;
/** The line standing for a working note while the file is read (a control character no file keeps). */
const NOTE_MARK = '\u0001note:';
/** Notes kept from one file (a hostile file must not make millions, G4). */
export const FOUNTAIN_NOTES_MAX = 5_000;

const countNl = (s: string) => {
  let n = 0;
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++;
  return n;
};

/**
 * `open … close` sections cut out of the text (boneyard, notes) in one pass – unclosed ones stay as text (as the
 * patterns did). `found` gets each section's inner text, the line it started on in the text that remains and
 * whether it is alone on its line(s); what it returns takes the section's place (nothing = cut out).
 */
function cutOut(text: string, open: string, close: string, found?: (inner: string, line: number, alone: boolean) => string | void): string {
  const out: string[] = [];
  let at = 0;
  let line = 0;
  for (;;) {
    const s = text.indexOf(open, at);
    if (s < 0) break;
    const e = text.indexOf(close, s + open.length);
    // No close after this open: none after any later open either.
    if (e < 0) break;
    let before = text.slice(at, s);
    // Alone on its line(s): only spaces before it on its first line (never after another section) and after it
    // on its last – read over the spaces only (a hostile line of many sections stays linear).
    let alone = false;
    if (found) {
      let a = s;
      while (a > at && text[a - 1] === ' ') a--;
      let z = e + close.length;
      while (z < text.length && text[z] === ' ') z++;
      alone = (a === 0 || (a > at && text[a - 1] === '\n') || (a === at && at === 0)) && (z === text.length || text[z] === '\n');
    }
    // "jde [[x]] domů" → "jde domů" (one space left).
    if (found && before.endsWith(' ') && text[e + close.length] === ' ') before = before.slice(0, -1);
    out.push(before);
    line += countNl(before);
    const put = found?.(text.slice(s + open.length, e), line, alone);
    if (put) {
      out.push(put);
      line += countNl(put);
    }
    at = e + close.length;
  }
  out.push(text.slice(at));
  return out.join('');
}

export function parseFountain(src: string, opts: { notes?: boolean; emphasis?: boolean } = {}): ParsedFountain {
  // NOTE_MARK marks a working note's line below: its control character never taken from the file.
  let text = src.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/\u0001/g, '');
  text = cutOut(text, '/*', '*/'); // boneyard
  // A note alone on its line(s) is a working note (#341, D-165): one line that says which, read in place below
  // (it neither ends a speech nor joins the text around it).
  const working: string[] = [];
  // Other notes: out of the text as before (so every element is recognised the same); on an import (#301) kept
  // with the line they were on – then given to the element of that line (or the one before it).
  const found: { text: string; line: number }[] = [];
  text = cutOut(text, '[[', ']]', (n, line, alone) => {
    if (alone) {
      const w = clipText(n.replace(/^\s+|\s+$/g, '').replace(/\n[ ]*(?=\n)/g, '\n'), NOTE_MAX);
      // An empty one is cut out as before (G4); over the cap: cut out too (a hostile file).
      if (!w || working.length >= FOUNTAIN_NOTES_MAX) return;
      working.push(w);
      return `${NOTE_MARK}${working.length - 1}`;
    }
    if (!opts.notes || found.length >= FOUNTAIN_NOTES_MAX) return;
    const t = clipText(n.replace(/\s+/g, ' ').trim(), NOTE_MAX);
    if (t) found.push({ text: t, line });
  });
  const lines = text.split('\n');
  const meta: Partial<TitleMeta> = {};
  let i = 0;

  // ---- Title page ----
  // Working notes before it or among its fields: the first elements of the script (the title page is read).
  const early: string[] = [];
  const isMark = (l: string) => l.trim().startsWith(NOTE_MARK);
  const first = lines.findIndex((l) => l.trim() !== '' && !isMark(l));
  const tm = first >= 0 && lines[first].length <= 1000 ? lines[first].match(/^\s*([A-Za-z][A-Za-z ]*?)\s*:(.*)$/) : null;
  if (tm && KNOWN_KEYS.has(tm[1].toLowerCase())) {
    let key: keyof TitleMeta | null = null;
    for (let k = 0; k < first; k++) if (isMark(lines[k])) early.push(lines[k].trim());
    for (i = first; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim() === '') break;
      if (isMark(l)) {
        early.push(l.trim());
        continue;
      }
      const m = l.length <= 1000 ? l.match(/^([A-Za-z][A-Za-z ]*?)\s*:(.*)$/) : null;
      let value: string;
      if (m && !/^\s/.test(l)) {
        key = Object.prototype.hasOwnProperty.call(TITLE_KEYS, m[1].toLowerCase()) ? TITLE_KEYS[m[1].toLowerCase()] : null;
        value = m[2];
      } else {
        value = l;
      }
      const v = stripEmphasis(value.trim());
      if (key && v) meta[key] = meta[key] ? `${meta[key]}\n${v}` : v;
    }
  }

  // ---- Body ----
  const blocks: Block[] = [];
  const push = (type: ElementType, t: string): Block => {
    const b: Block = { id: uid(), type, text: t };
    blocks.push(b);
    return b;
  };
  let prevBlank = true;
  let inDialogue = false;
  let lastScene: Block | null = null;

  for (const m of early) {
    const k = Number(m.slice(NOTE_MARK.length));
    if (Number.isInteger(k) && k >= 0 && k < working.length) push('note', working[k]);
  }
  // The number of elements once each line is read: a note on that line belongs to the last of them.
  const upTo: number[] = new Array(lines.length).fill(0);
  for (; i < lines.length; upTo[i] = blocks.length, i++) {
    const raw = lines[i];
    const t = raw.trim();
    const last = blocks[blocks.length - 1];

    // A working note (#341): in place – a speech goes on after it; elsewhere its line reads as the empty line it
    // used to leave (D-150: the elements around it are recognised as before).
    if (t.startsWith(NOTE_MARK)) {
      const k = Number(t.slice(NOTE_MARK.length));
      if (Number.isInteger(k) && k >= 0 && k < working.length) push('note', working[k]);
      if (!inDialogue) prevBlank = true;
      continue;
    }

    if (t === '') {
      // A line with two spaces keeps a dialogue block going.
      if (inDialogue && raw.length >= 2 && last?.type === 'dialogue') {
        last.text += '\n';
        continue;
      }
      inDialogue = false;
      prevBlank = true;
      continue;
    }
    // The next line that is no working note's (a cue followed by a note and its speech is still a cue).
    let nx = i + 1;
    while (nx < lines.length && lines[nx].trim().startsWith(NOTE_MARK)) nx++;
    const nextBlank = nx >= lines.length || lines[nx].trim() === '';

    if (inDialogue) {
      if (/^\(.*\)$/.test(t)) push('parenthetical', t);
      else if (last && last.type === 'dialogue') last.text += '\n' + t;
      else push('dialogue', t.replace(/^~\s*/, ''));
      prevBlank = false;
      continue;
    }

    if (/^={3,}$/.test(t)) {
      prevBlank = true;
      continue;
    }
    if (t.startsWith('#')) {
      prevBlank = true;
      continue;
    }
    if (/^=(?!=)/.test(t)) {
      const syn = t.slice(1).trim();
      if (lastScene && syn) lastScene.synopsis = lastScene.synopsis ? `${lastScene.synopsis}\n${syn}` : syn;
      continue;
    }
    if (prevBlank && /^\.[^.]/.test(t)) {
      lastScene = push('scene', stripSceneNumber(t.slice(1).trim()));
      prevBlank = false;
      continue;
    }
    if (prevBlank && SCENE_RE.test(t)) {
      lastScene = push('scene', stripSceneNumber(t));
      prevBlank = false;
      continue;
    }
    if (t.startsWith('>') && t.endsWith('<')) {
      // Centred text: an act break when it names an act (#297, D-153 – „>AKT 2<“, „>END OF ACT ONE<“).
      const c = t.slice(1, -1).trim();
      push(isActText(c) ? 'act' : 'action', c);
      prevBlank = false;
      continue;
    }
    if (t.startsWith('>')) {
      push('transition', t.slice(1).trim());
      prevBlank = false;
      continue;
    }
    if (prevBlank && nextBlank && isAllCaps(t) && t.endsWith(':')) {
      push('transition', t);
      prevBlank = false;
      continue;
    }
    if (t.startsWith('@') || (prevBlank && !nextBlank && !t.startsWith('!') && isCharacterCue(t))) {
      const cue = push('character', t.replace(/^@/, '').replace(/\s*\^$/, '').trim());
      // „^“: the second speech of a dual dialogue (#350, D-170).
      if (/\^\s*$/.test(t)) cue.dual = 1;
      inDialogue = true;
      prevBlank = false;
      continue;
    }

    const a = t.startsWith('!') ? t.slice(1) : t;
    if (!prevBlank && last && last.type === 'action') last.text += '\n' + a;
    else push('action', a);
    prevBlank = false;
  }

  const notes: ParsedFountain['notes'] = [];
  for (const n of found) {
    // Before the first element (title page): the first one.
    const b = blocks[Math.max(0, (upTo[n.line] ?? blocks.length) - 1)];
    if (b) notes.push({ blockId: b.id, text: n.text });
  }
  // Emphasis (#353, D-175): out of the text into formatting, once every element is recognised as before.
  const marks = new Map<string, Span[]>();
  // Only where the export writes it (and escapes literal `*` / `_`): headings, cues, transitions, shots and act
  // breaks keep their text as it is.
  // `emphasis: false` (plain text, Markdown, Word – D-175): asterisks and underscores stay text.
  for (const b of opts.emphasis === false ? [] : blocks) {
    if (b.type !== 'action' && b.type !== 'general' && b.type !== 'dialogue' && b.type !== 'parenthetical') continue;
    const r = parseEmphasis(b.text);
    if (r.text === b.text && !r.spans.length) continue;
    b.text = r.text;
    if (r.spans.length) marks.set(b.id, r.spans);
  }
  const textMarks = marks.size ? flatMarks(marks, blocks) : undefined;
  return { meta, blocks, notes, ...(textMarks ? { textMarks } : {}) };
}

export function hasTitlePage(meta: TitleMeta): boolean {
  return !!(meta.title.trim() || meta.author.trim() || meta.contact.trim() || meta.subtitle?.trim() || meta.contactR?.trim());
}

/** The word an image paragraph is written as in Fountain (#359, D-177): „[[Obrázek: caption]]“. */
export const FOUNTAIN_IMAGE = 'Obrázek';
/** The start of a footnote's note in Fountain (#359, D-177): „[[Poznámka pod čarou 1: …]]“. */
export const FOUNTAIN_FOOTNOTE = 'Poznámka pod čarou';

/**
 * Where bold, italic and underline don't go into Fountain, as the export's notice names it (#521): only action,
 * general text, dialogue and the inside of a parenthetical's brackets have them (D-175) – elsewhere the marks
 * would change what the element is.
 */
const LEFT_IN: Partial<Record<ElementType, string>> = {
  scene: 'v záhlaví scény',
  character: 've jménu postavy',
  parenthetical: 'v poznámce v závorce bez úplných závorek',
  transition: 'v přechodu',
  shot: 'v záběru',
  act: 'v novém aktu',
  note: 'v pracovní poznámce',
  image: 'v popisku obrázku',
};
const STYLE_NAMES = { bold: 'tučné', italic: 'kurzíva', underline: 'podtržení' } as const;
type Emphasis = keyof typeof STYLE_NAMES;

/** What a Fountain export left out of the formatting (#521) – collected by `toFountain` as it writes. */
export interface FountainLeft {
  strike: boolean;
  highlight: boolean;
  styles: Set<Emphasis>;
  where: Set<ElementType>;
}

const list = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} a ${xs[xs.length - 1]}` : xs[0]);

/**
 * The formatting a Fountain export leaves out (#521), said once the file is written (as `fdxLeftOut` for FDX):
 * strikethrough and highlights (Fountain has neither) and bold, italic and underline where Fountain doesn't
 * write them (D-175). The text itself always goes in. Null = nothing left out.
 */
export function fountainLeftOut(blocks: Block[], marks?: readonly TextMark[]): string | null {
  const left: FountainLeft = { strike: false, highlight: false, styles: new Set(), where: new Set() };
  // What the export writes is what is said: the same writer, its text not needed here.
  toFountain(emptyMeta(), blocks, groupMarks(marks), left);
  const out: string[] = [];
  if (left.strike) out.push('Přeškrtnutí se do Fountainu nepřenáší (Fountain ho nezná) – text se přenese bez něj, přeškrtnutí zůstává v projektu.');
  if (left.highlight) out.push('Zvýraznění barvou se do Fountainu nepřenáší (Fountain ho nezná) – zůstává v projektu.');
  if (left.styles.size) {
    const styles = (Object.keys(STYLE_NAMES) as Emphasis[]).filter((k) => left.styles.has(k)).map((k) => STYLE_NAMES[k]);
    const where = (Object.keys(LEFT_IN) as ElementType[]).filter((t) => left.where.has(t)).map((t) => LEFT_IN[t]!);
    const what = list(styles);
    const many = styles.length > 1;
    out.push(`${what[0].toUpperCase()}${what.slice(1)} ${list(where)} se do Fountainu ${many ? 'nepřenášejí' : 'nepřenáší'} (formát se ve Fountainu zapisuje jen v akci, obecném textu, replice a uvnitř závorek poznámky) – ${many ? 'zůstávají' : 'zůstává'} v projektu.`);
  }
  return out.length ? out.join(' ') : null;
}

/**
 * `marks`: the formatting of the elements by id (#353, D-175) – bold, italic and underline as Fountain emphasis
 * in action, general text, dialogue and parentheticals (elsewhere it would hide what the element is).
 */
export function toFountain(meta: TitleMeta, blocks: Block[], marks?: ReadonlyMap<string, readonly Span[]>, left?: FountainLeft): string {
  const out: string[] = [];
  /** The formatting of an element not written (#521): strikethrough and highlights always, emphasis `where` it isn't. */
  const lose = (spans: readonly Span[] | undefined, where: ElementType | null) => {
    if (!left || !spans) return;
    for (const m of spans) {
      if (m.e <= m.s) continue;
      if (m.k === 'strike') left.strike = true;
      else if (m.k === 'highlight') left.highlight = true;
      else if (where && m.k !== 'footnote') {
        left.styles.add(m.k);
        left.where.add(where);
      }
    }
  };

  if (hasTitlePage(meta)) {
    const tp: [string, string][] = [
      // Fountain has no subtitle: its second line of the title (#344).
      ['Title', meta.subtitle?.trim() ? `${meta.title}\n${meta.subtitle}` : meta.title],
      ['Credit', meta.credit],
      ['Author', meta.author],
      ['Source', meta.source],
      ['Draft date', meta.draftDate],
      // One contact block in Fountain: the right one under the left one (#344).
      ['Contact', [meta.contact, meta.contactR ?? ''].filter((c) => c.trim()).join('\n')],
    ];
    for (const [k, v] of tp) {
      if (!v || !v.trim()) continue;
      const ls = v.trim().split('\n');
      if (ls.length === 1) out.push(`${k}: ${ls[0]}`);
      else {
        out.push(`${k}:`);
        for (const l of ls) out.push('    ' + l.trim());
      }
    }
    out.push('');
  }

  const speech = (t: ElementType | undefined) => t === 'character' || t === 'parenthetical' || t === 'dialogue';
  // The right speeches of dual dialogues (#350, D-170): „^“ after the cue.
  const right = new Set(dualPairs(blocks).map((d) => d.mid));
  let prev: ElementType | undefined;
  // Footnotes (#359, D-177): Fountain has none – each a note of its own after its paragraph (after a speech:
  // after the whole speech, a blank line would end it), numbered as printed.
  let fnNo = 0;
  let fnPending: string[] = [];
  const flushNotes = () => {
    if (!fnPending.length) return;
    for (const n of fnPending) out.push('', n);
    fnPending = [];
  };
  const footnotesOf = (id: string) => {
    for (const m of (marks?.get(id) ?? []).filter((x) => x.k === 'footnote').sort((x, y) => x.e - y.e)) {
      // „]]“ in it can't close the note, nor a „]“ at its end.
      const t = (m.n?.text ?? '').replace(/\s+/g, ' ').trim().replace(/\]\]/g, '] ]').replace(/\]$/, '] ');
      fnNo++;
      if (t) fnPending.push(`[[${FOUNTAIN_FOOTNOTE} ${fnNo}: ${t}]]`);
    }
  };
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k];
    // An image paragraph (#359, D-177): Fountain has no pictures – a note saying where one is, with its caption.
    if (b.type === 'image') {
      flushNotes();
      if (out.length && out[out.length - 1] !== '') out.push('');
      const cap = b.text.replace(/\s+/g, ' ').trim().replace(/\]\]/g, '] ]');
      out.push(`[[${FOUNTAIN_IMAGE}${cap ? `: ${cap}` : ''}]]`);
      lose(marks?.get(b.id), 'image');
      footnotesOf(b.id);
      prev = b.type;
      continue;
    }
    const text = b.text.replace(/\s+$/, '');
    if (!text.trim()) continue;
    const spans = marks?.get(b.id);
    // Always through the writer: a literal `*` / `_` that would read as emphasis is escaped (never lost on import).
    const em = (t: string) => writeEmphasis(t, spans?.length ? sliceSpans(spans as Span[], 0, t.length) : []);
    // A working note inside a speech stays in it (no blank line – that would end the speech).
    let next: ElementType | undefined;
    if (b.type === 'note' && speech(prev)) {
      for (let j = k + 1; j < blocks.length && !next; j++) if (blocks[j].text.trim() && blocks[j].type !== 'note') next = blocks[j].type;
    }
    const inSpeech = b.type === 'note' && speech(prev) && (next === 'dialogue' || next === 'parenthetical');
    if (b.type !== 'note') prev = b.type;
    const spaced = b.type !== 'dialogue' && b.type !== 'parenthetical' && !inSpeech;
    // Not between the two speeches of a dual dialogue either (its right cue „^“ follows the left speech).
    if (spaced && !right.has(k)) flushNotes();
    if (spaced && out.length && out[out.length - 1] !== '') out.push('');
    if (b.type !== 'note') footnotesOf(b.id);
    // Emphasis is written in these (where it can be read back – D-175), elsewhere it is left out.
    const written = b.type === 'action' || b.type === 'general' || b.type === 'dialogue';
    if (b.type !== 'parenthetical') lose(spans, written ? null : b.type);

    switch (b.type) {
      case 'scene': {
        const up = text.toUpperCase().replace(/\n/g, ' ');
        // GAMEPLAY./CINEMATIC. are not standard Fountain prefixes -> force them with "." for other apps.
        out.push(FOUNTAIN_SCENE_RE.test(up) ? up : '.' + up);
        if (b.synopsis?.trim()) {
          out.push('');
          for (const l of b.synopsis.trim().split('\n')) out.push('= ' + l);
        }
        break;
      }
      case 'action':
      case 'general': {
        const ls = em(text).split('\n');
        const f = ls[0].trim();
        if (SCENE_RE.test(f) || isAllCaps(f) || /^[!@#~.>=[]/.test(f)) ls[0] = '!' + ls[0];
        out.push(...ls);
        break;
      }
      case 'character': {
        const up = text.toUpperCase().replace(/\n/g, ' ').trim();
        const cue = isCharacterCue(up) && !SCENE_RE.test(up) ? up : '@' + up;
        out.push(right.has(k) ? `${cue} ^` : cue);
        break;
      }
      case 'parenthetical': {
        let p = text.replace(/\n/g, ' ').trim();
        // Emphasis only inside the brackets (they must stay the first and last character).
        const lead = text.length - text.replace(/^\s+/, '').length;
        const whole = p.length === text.length - lead && p.startsWith('(') && p.endsWith(')');
        lose(spans, whole ? null : 'parenthetical');
        if (whole) p = `(${writeEmphasis(p.slice(1, -1), spans?.length ? sliceSpans(spans as Span[], lead + 1, lead + p.length - 1) : [])})`;
        else p = writeEmphasis(p, []);
        if (!p.startsWith('(')) p = '(' + p;
        if (!p.endsWith(')')) p += ')';
        out.push(p);
        break;
      }
      case 'dialogue':
        out.push(...em(text).split('\n').map((l) => (l.trim() === '' ? '  ' : l)));
        break;
      case 'transition': {
        const up = text.toUpperCase().replace(/\n/g, ' ').trim();
        out.push(/TO:$/.test(up) ? up : '> ' + up);
        break;
      }
      // Fountain has no shot (#297, D-153): forced action in capitals, read back as action. Every paragraph
      // of it forced (G4: a capital line after an empty one would be read as a character).
      case 'shot':
        // Read back as action: literal `*` / `_` escaped like the action's.
        out.push(...writeEmphasis(text.toUpperCase(), []).split('\n').map((l, i, ls) => (l.trim() && (i === 0 || !ls[i - 1].trim()) ? '!' + l : l)));
        break;
      // An act break: centred text (read back as an act break when it names an act).
      case 'act':
        out.push('>' + text.toUpperCase().replace(/\n/g, ' ').trim() + '<');
        break;
      // A working note (#341, D-165): a Fountain note alone on its lines – other apps don't print it either.
      // Blank lines inside it keep two spaces (a blank line ends nothing then); „]]“ in it can't close it.
      case 'note':
        out.push(`[[${text.replace(/\]\]/g, '] ]').replace(/\n(?=\n)/g, '\n  ')}]]`);
        break;
    }
  }
  flushNotes();
  return out.join('\n') + '\n';
}
