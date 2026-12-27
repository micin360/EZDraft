/**
 * Spelling of the script (#303) – the pure logic: words of a text, the words known without the dictionary
 * (screenplay terms, the Bible's names, the script's characters, the user's learned words), the misspelled
 * places of the script and stepping through them. No DOM, no worker – tested in tests/spell-test.ts.
 */
import type { Block, ProjectBible } from '../types';
import type { ScriptLang } from '../scriptlang';

export interface Token {
  word: string;
  start: number;
  end: number;
}

/** A misspelled place of the script. */
export interface Miss extends Token {
  blockId: string;
  /** Index of the block in the script. */
  index: number;
}

/** Words shorter than this are never checked (initials, single letters). */
export const MIN_WORD = 2;
/** Longer "words" are no words (pasted codes, hashes) – never checked, never sent to the checker. */
export const MAX_WORD = 48;

const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
/** Addresses and e-mails are not words of the script. */
const SKIP = /(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+/giu;
/** A letter run glued to a digit, an underscore or an at sign is a code (B12, MP3, scene_3, a@b), not a word. */
const GLUE = /[\p{N}_@]/u;

/** The words of a text with their offsets (UTF-16, as the editor's ranges). */
export function tokenize(text: string): Token[] {
  const skip: [number, number][] = [];
  for (const m of text.matchAll(SKIP)) skip.push([m.index!, m.index! + m[0].length]);
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (m[0].length < MIN_WORD || m[0].length > MAX_WORD) continue;
    if (GLUE.test(text[start - 1] ?? '') || GLUE.test(text[end] ?? '')) continue;
    if (skip.some(([a, b]) => start < b && end > a)) continue;
    out.push({ word: m[0], start, end });
  }
  return out;
}

/** The form the checker gets: a typographic apostrophe as the dictionaries write it. */
export function checkForm(word: string): string {
  return word.includes('’') ? word.replace(/’/g, "'") : word;
}

/** Words in lower case by language: a script asks about the same ones again and again (#708). */
const lowered = new Map<ScriptLang, Map<string, string>>();
const LOWERED_MAX = 50_000;
function lower(w: string, lang: ScriptLang): string {
  let m = lowered.get(lang);
  if (!m || m.size > LOWERED_MAX) lowered.set(lang, (m = new Map()));
  let l = m.get(w);
  if (l === undefined) m.set(w, (l = checkForm(w).toLocaleLowerCase(lang)));
  return l;
}

/**
 * Screenplay terms that are no dictionary words (scene headings, extensions, transitions) – in both
 * languages, English ones are used in Czech scripts too.
 */
export const SCRIPT_TERMS: readonly string[] = [
  'INT', 'EXT', 'CONT\'D', 'CONT', 'MORE', 'POKR', 'POKRAČ', 'POV', 'MOS', 'OS', 'VO', 'OC',
  'INSERT', 'INTERCUT', 'MONTAGE', 'FLASHBACK', 'SUPER', 'FADE', 'CUT', 'DISSOLVE', 'SMASH', 'MATCH',
  'TO', 'IN', 'OUT', 'DAY', 'NIGHT', 'CONTINUOUS', 'LATER',
];

/** Vowels a Czech name may end in and lose when declined (Kuba → Kubovi, Jana → Janě). */
const CS_END = /[aeiouyáéíóúůýě]$/u;
/** At most this many letters added to a name's stem by a Czech ending (Petr → Petrovi, Kuba → Kubami). */
const CS_SUFFIX = 4;

/**
 * Words the dictionary need not know: screenplay terms, the names of the Bible (characters, locations,
 * props and their aliases), the script's character cues and the learned words. Czech names also in their
 * declined forms (a capitalised word with the name's stem and a short ending).
 */
export class KnownWords {
  private words = new Set<string>();
  private stems = new Set<string>();

  constructor(private lang: ScriptLang) {
    for (const t of SCRIPT_TERMS) this.add(t);
  }

  /** A word (or a phrase – each of its words). */
  add(text: string, name = false) {
    for (const t of tokenize(text)) {
      const w = lower(t.word, this.lang);
      this.words.add(w);
      // A stem of at least 3 letters: a shorter one (Eva → „ev“) would accept many misspelled words.
      const stem = w.replace(CS_END, '');
      if (name && this.lang === 'cs' && stem.length >= 3) this.stems.add(stem);
    }
  }

  has(word: string): boolean {
    const w = lower(word, this.lang);
    if (this.words.has(w)) return true;
    if (!this.stems.size || !/^\p{Lu}/u.test(word)) return false;
    for (let k = w.length - 1; k >= Math.max(3, w.length - CS_SUFFIX); k--) if (this.stems.has(w.slice(0, k))) return true;
    return false;
  }

  get size(): number {
    return this.words.size;
  }
}

/** The name in a character cue (without its extension: „PETR (V.O.)“ → „PETR“). */
export function cueName(text: string): string {
  return text.replace(/\(.*$/s, '').replace(/\^\s*$/, '').trim();
}

export function knownWords(blocks: readonly Pick<Block, 'type' | 'text'>[], bible: ProjectBible | undefined, learned: Iterable<string>, lang: ScriptLang): KnownWords {
  const k = new KnownWords(lang);
  for (const e of bible?.entities ?? []) {
    k.add(e.name, e.kind !== 'prop');
    for (const a of e.aliases ?? []) k.add(a, e.kind !== 'prop');
  }
  for (const b of blocks) if (b.type === 'character') k.add(cueName(b.text), true);
  for (const w of learned) k.add(w);
  return k;
}

/** What `knownWords` is made of, as one text: the same = the same known words (#708). */
export function knownKey(blocks: readonly Pick<Block, 'type' | 'text'>[], bible: ProjectBible | undefined, learned: Iterable<string>, lang: ScriptLang): string {
  const cues = new Set<string>();
  for (const b of blocks) if (b.type === 'character') cues.add(cueName(b.text));
  return JSON.stringify([lang, (bible?.entities ?? []).map((e) => [e.kind === 'prop', e.name, e.aliases ?? []]), [...cues], [...learned]]);
}

/** The known words, the same object as long as they are the same: `ScriptMisses` keeps its results by it (#708). */
export class KeptKnown {
  private by = '';
  private kept: KnownWords | null = null;

  of(blocks: readonly Pick<Block, 'type' | 'text'>[], bible: ProjectBible | undefined, learned: readonly string[], lang: ScriptLang): KnownWords {
    const by = knownKey(blocks, bible, learned, lang);
    if (!this.kept || by !== this.by) this.kept = knownWords(blocks, bible, learned, lang);
    this.by = by;
    return this.kept;
  }
}

/** The words of a block: tokenize(), or a cached result of it (the app keeps one per element). */
export type Tokens<B> = (b: B) => readonly Token[];

/** The distinct words of the script the dictionary is asked about (not the known ones), in checker form. */
export function wordsToCheck<B extends Pick<Block, 'text'>>(blocks: readonly B[], known: KnownWords, tok: Tokens<B> = (b) => tokenize(b.text)): string[] {
  const out = new Set<string>();
  for (const b of blocks) for (const t of tok(b)) if (!known.has(t.word)) out.add(checkForm(t.word));
  return [...out];
}

/**
 * The misspelled places of the script: `verdict` = the checker's answer for a word in checker form
 * (true = correct, undefined = not known yet – never marked).
 */
export function findMisses<B extends Pick<Block, 'id' | 'text'>>(
  blocks: readonly B[],
  known: KnownWords,
  verdict: (w: string) => boolean | undefined,
  ignored: ReadonlySet<string> = new Set(),
  tok: Tokens<B> = (b) => tokenize(b.text),
): Miss[] {
  const out: Miss[] = [];
  blocks.forEach((b, index) => {
    for (const t of tok(b)) {
      if (known.has(t.word) || (ignored.size && ignored.has(ignoreKey(t.word)))) continue;
      if (verdict(checkForm(t.word)) === false) out.push({ ...t, blockId: b.id, index });
    }
  });
  return out;
}

/** Where the verdicts come from (client.ts); a word's verdict never changes there. */
export interface Verdicts {
  verdict(w: string): boolean | undefined;
}

/**
 * `wordsToCheck` and `findMisses` of the whole script, worked out again only for the paragraphs whose text
 * changed (#708) – for all of them with other known words or another checker.
 */
export class ScriptMisses {
  private kept = new Map<string, { text: string; toks: readonly Token[]; known?: KnownWords; from?: Verdicts; words?: string[]; wrong?: readonly Token[] }>();

  private tok = (b: Pick<Block, 'id' | 'text'>): readonly Token[] => this.of(b).toks;

  private of(b: Pick<Block, 'id' | 'text'>) {
    let k = this.kept.get(b.id);
    if (!k || k.text !== b.text) this.kept.set(b.id, (k = { text: b.text, toks: tokenize(b.text) }));
    return k;
  }

  private at(b: Pick<Block, 'id' | 'text'>, known: KnownWords, from: Verdicts) {
    const k = this.of(b);
    if (k.known !== known || k.from !== from) Object.assign(k, { known, from, words: undefined, wrong: undefined });
    return k;
  }

  /** The words the checker is to be asked about: of the paragraphs without all their verdicts yet. */
  words(blocks: readonly Pick<Block, 'id' | 'text'>[], known: KnownWords, from: Verdicts): string[] {
    const out = new Set<string>();
    for (const b of blocks) {
      const k = this.at(b, known, from);
      if (!k.wrong) for (const w of (k.words ??= wordsToCheck([b], known, this.tok))) out.add(w);
    }
    return [...out];
  }

  misses(blocks: readonly Pick<Block, 'id' | 'text'>[], known: KnownWords, from: Verdicts, ignored: ReadonlySet<string> = new Set()): Miss[] {
    const out: Miss[] = [];
    blocks.forEach((b, index) => {
      const k = this.at(b, known, from);
      let wrong = k.wrong;
      if (!wrong) {
        wrong = findMisses([b], known, (w) => from.verdict(w), undefined, this.tok);
        // Kept once every word has its verdict.
        if ((k.words ??= wordsToCheck([b], known, this.tok)).every((w) => from.verdict(w) !== undefined)) k.wrong = wrong;
      }
      for (const t of wrong) if (!ignored.size || !ignored.has(ignoreKey(t.word))) out.push({ word: t.word, start: t.start, end: t.end, blockId: b.id, index });
    });
    return out;
  }

  /** Forgets the paragraphs that are gone (once there are many of them). */
  tidy(blocks: readonly Pick<Block, 'id'>[]) {
    if (this.kept.size <= blocks.length * 2 + 100) return;
    const ids = new Set(blocks.map((b) => b.id));
    for (const id of [...this.kept.keys()]) if (!ids.has(id)) this.kept.delete(id);
  }
}

/** A place in the script: block index and offset in it. */
export interface Place {
  index: number;
  offset: number;
}

const before = (m: Miss, p: Place) => m.index < p.index || (m.index === p.index && m.start < p.offset);

/**
 * The next (1) / previous (-1) misspelling from a place – one starting at the place itself counts as next –
 * round the end of the script; -1 = none.
 */
export function stepMiss(misses: readonly Miss[], from: Place, dir: 1 | -1): number {
  if (!misses.length) return -1;
  if (dir === 1) {
    const i = misses.findIndex((m) => !before(m, from));
    return i < 0 ? 0 : i;
  }
  for (let i = misses.length - 1; i >= 0; i--) if (before(misses[i], from)) return i;
  return misses.length - 1;
}

/** The key of an ignored word: letter case ignored, as with the learned words. */
export function ignoreKey(word: string): string {
  return checkForm(word).toLowerCase();
}

/**
 * The misspelling the panel is at, found again after the script changed: the same word in the same element
 * nearest to where it was (never an earlier occurrence the user skipped), null = gone.
 */
export function nearestMiss(misses: readonly Miss[], cur: Pick<Miss, 'blockId' | 'word' | 'start'>): Miss | null {
  let best: Miss | null = null;
  for (const m of misses) {
    if (m.blockId !== cur.blockId || m.word !== cur.word || Math.abs(m.start - cur.start) >= 64) continue;
    if (!best || Math.abs(m.start - cur.start) < Math.abs(best.start - cur.start)) best = m;
  }
  return best;
}

/**
 * The replacement keeps the case pattern of the misspelled word: an all-caps word (a scene heading, a cue)
 * stays all caps, a capitalised one capitalised.
 */
export function matchCase(original: string, repl: string, lang: ScriptLang): string {
  const letters = original.replace(/[^\p{L}]/gu, '');
  if (letters.length > 1 && letters === letters.toLocaleUpperCase(lang) && letters !== letters.toLocaleLowerCase(lang)) return repl.toLocaleUpperCase(lang);
  // Capitalised only a plain lower-case suggestion (never „IPhone“ from „iPhone“).
  if (/^\p{Lu}/u.test(original) && repl === repl.toLocaleLowerCase(lang)) return repl[0].toLocaleUpperCase(lang) + repl.slice(1);
  return repl;
}

// ------------------------------------------------------------------ learned words (this device)

/** The learned words of this device (all projects, all languages): a JSON list. */
export const LEARNED_KEY = 'aidraft.spell.learned';
/** At most this many learned words are kept (the oldest go first). */
export const LEARNED_MAX = 5000;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function loadLearned(storage: Store | null): string[] {
  try {
    const v: unknown = JSON.parse(storage?.getItem(LEARNED_KEY) ?? '[]');
    return Array.isArray(v) ? [...new Set(v.filter((w): w is string => typeof w === 'string' && w.length > 0 && w.length <= MAX_WORD))].slice(-LEARNED_MAX) : [];
  } catch {
    return [];
  }
}

/** Saves the list; false when the storage refused it (full, private mode). */
export function saveLearned(storage: Store | null, words: readonly string[]): boolean {
  try {
    if (!storage) return false;
    storage.setItem(LEARNED_KEY, JSON.stringify(words.slice(-LEARNED_MAX)));
    return true;
  } catch {
    return false;
  }
}

/** The list with a word added (once – letter case ignored), the newest last. */
export function withLearned(list: readonly string[], word: string): string[] {
  const w = checkForm(word).trim();
  if (!w || w.length > MAX_WORD) return [...list];
  const low = w.toLowerCase();
  return [...list.filter((x) => x.toLowerCase() !== low), w].slice(-LEARNED_MAX);
}

export function withoutLearned(list: readonly string[], word: string): string[] {
  const low = checkForm(word).toLowerCase();
  return list.filter((x) => x.toLowerCase() !== low);
}
