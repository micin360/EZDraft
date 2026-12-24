/**
 * „Čtená zkouška“ – a table read with the device's synthetic voices (#336, D-163). The logic only, without
 * DOM or speech: what is read next from a place in the script and by whom, how a long paragraph is cut
 * into sentences, which voices may be used (only the device's own – an online voice would send the
 * script's text out), the automatic voices of the characters and the device preferences.
 *
 * Nothing here changes a project. The voices chosen by hand are kept on this device only (D-067, the
 * voices differ between devices), per project.
 */
import type { Block, ElementType } from './types';
import { characterName, isOmittedHeading } from './scenes';
import { clipText, stripInvisible } from './shorttext';

// ------------------------------------------------------------------ what is read

/** What is read besides the narrator's action and the characters' dialogue. */
export interface ReadOptions {
  /** Scene headings and act breaks (default on). */
  heads: boolean;
  /** Parentheticals – read by the narrator (default off, as at a real table read). */
  parens: boolean;
  /** Transitions (default off). */
  trans: boolean;
}

/** One element to read: its text and who reads it (null = the narrator). */
export interface ReadItem {
  index: number;
  blockId: string;
  type: ElementType;
  /** The character's name (as `characterName`) or null for the narrator. */
  speaker: string | null;
  text: string;
}

/** The text as it is spoken: without invisible characters, one line, single spaces. */
export function spokenText(text: string): string {
  return stripInvisible(text).replace(/\s+/g, ' ').trim();
}

/** The character speaking at an element: the cue right before its dialogue block (null = none). */
export function speakerAt(blocks: readonly Block[], index: number): string | null {
  for (let i = index; i >= 0; i--) {
    const t = blocks[i]?.type;
    if (t === 'character') return characterName(blocks[i].text) || null;
    // A working note (D-165) between the cue and its dialogue is not there for the reading.
    if (t !== 'dialogue' && t !== 'parenthetical' && t !== 'note') return null;
  }
  return null;
}

/** Whether an element is read, and by whom; null = skipped (a cue, an empty line, an option off). */
export function readItem(blocks: readonly Block[], index: number, o: ReadOptions): ReadItem | null {
  const b = blocks[index];
  if (!b) return null;
  const text = spokenText(b.text);
  if (!text) return null;
  const item = (speaker: string | null): ReadItem => ({ index, blockId: b.id, type: b.type, speaker, text });
  switch (b.type) {
    case 'character':
      return null; // the cue only says who speaks
    case 'note':
      return null; // a working note (D-165) is never read
    case 'dialogue':
      return item(speakerAt(blocks, index));
    case 'parenthetical':
      return o.parens ? item(null) : null;
    case 'transition':
      return o.trans ? item(null) : null;
    case 'scene':
      // An omitted scene's „OMITTED“ (#355) is no heading to read.
      return o.heads && !isOmittedHeading(blocks[index]) ? item(null) : null;
    case 'act':
      return o.heads ? item(null) : null;
    default:
      // action, shot, general text: the narrator
      return item(null);
  }
}

/**
 * The next element to read at or after `from` (backwards with `dir` -1); `stopAtScene` = not into another
 * scene (the playing one ends at the next scene heading or act break, `from` included). null = nothing more.
 */
export function nextItem(blocks: readonly Block[], from: number, o: ReadOptions, dir: 1 | -1 = 1, stopAtScene = false): ReadItem | null {
  const start = dir === 1 ? Math.max(0, from) : Math.min(from, blocks.length - 1);
  for (let i = start; i >= 0 && i < blocks.length; i += dir) {
    if (stopAtScene && dir === 1 && (blocks[i].type === 'scene' || blocks[i].type === 'act')) return null;
    const it = readItem(blocks, i, o);
    if (it) return it;
  }
  return null;
}

/**
 * Where to go on after an element: its index now (it may have moved – the script is edited while it is
 * read), or, when it was deleted, the place it was at (`lastIndex`).
 */
export function indexAfter(blocks: readonly Block[], blockId: string, lastIndex: number): number {
  const i = blocks.findIndex((b) => b.id === blockId);
  return i >= 0 ? i + 1 : Math.min(lastIndex, blocks.length);
}

/** Characters in the order they first speak (their cues), each once. */
export function charactersOf(blocks: readonly Block[]): string[] {
  const seen = new Set<string>();
  for (const b of blocks) {
    if (b.type !== 'character') continue;
    const n = characterName(b.text);
    if (n) seen.add(n);
  }
  return [...seen];
}

/** Longest piece spoken at once (a long utterance is cut off by some engines; a pause resumes a piece). */
export const CHUNK_MAX = 220;

/**
 * The text cut into pieces of whole sentences of at most `max` characters (a sentence longer than that at
 * a comma past half the limit, else at spaces). Short sentences go together – „INT.“ is no sentence of its own.
 */
export function chunks(text: string, max = CHUNK_MAX): string[] {
  const t = spokenText(text);
  if (!t) return [];
  const pieces: string[] = [];
  const sentences = t.match(/[^.!?…]*(?:[.!?…]+["“”»«')\]]*|$)\s*/g) ?? [t];
  for (const s of sentences) {
    const piece = s.trim();
    if (!piece) continue;
    if (piece.length <= max) {
      pieces.push(piece);
      continue;
    }
    // No look-behind (Safari 15 can't parse it): words, cut at a comma past half the limit, else at the limit.
    let cur = '';
    for (const part of piece.split(' ')) {
      if (cur && ((cur + ' ' + part).length > max || (cur.length > max / 2 && /[,;:–—]$/.test(cur)))) {
        pieces.push(cur);
        cur = '';
      }
      // A single word longer than the limit is cut as it is.
      let p = part;
      while (p.length > max) {
        const cut = clipText(p, max);
        pieces.push(cut);
        p = p.slice(cut.length);
      }
      cur = cur ? `${cur} ${p}` : p;
    }
    if (cur) pieces.push(cur);
  }
  // Whole sentences together up to the limit.
  const out: string[] = [];
  for (const p of pieces) {
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.length + 1 + p.length <= max) out[out.length - 1] = `${prev} ${p}`;
    else out.push(p);
  }
  return out;
}

// ------------------------------------------------------------------ voices

/** What the app needs of a SpeechSynthesisVoice. */
export interface VoiceInfo {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly localService: boolean;
  readonly default: boolean;
}

/** A voice and its pitch. */
export interface VoicePick {
  voiceURI: string;
  pitch: number;
}

/** The pitches a voice is told apart by when there are fewer voices than characters (1 = its own). */
export const PITCHES = [1, 0.8, 1.25, 0.9, 1.15, 0.7, 1.35] as const;
/** The pitches offered by hand, low to high. */
export const PITCH_CHOICES: readonly { value: number; label: string }[] = [
  { value: 0.7, label: 'Velmi nízká' },
  { value: 0.8, label: 'Nízká' },
  { value: 0.9, label: 'Nižší' },
  { value: 1, label: 'Normální' },
  { value: 1.15, label: 'Vyšší' },
  { value: 1.25, label: 'Vysoká' },
  { value: 1.35, label: 'Velmi vysoká' },
];

const langOf = (lang: string) => lang.toLowerCase().replace('_', '-').split('-')[0];

/** The voices of the device itself: an online voice (localService false) would send the text out. */
export const deviceVoices = <V extends VoiceInfo>(all: readonly V[]): V[] => all.filter((v) => v.localService !== false);

export interface VoicePool<V extends VoiceInfo = VoiceInfo> {
  /** The voices of the script's language (or, without them, every device voice). */
  pool: V[];
  /** Every device voice (offered by hand). */
  all: V[];
  /** There are voices, but none in the script's language. */
  missingLang: boolean;
  /** There are only online voices (not used). */
  onlineOnly: boolean;
}

/**
 * The voices to read with: the device's voices in the script's language (`lang`, e.g. „cs“), the system's
 * default first; none in that language = every device voice (the default first) and `missingLang`.
 */
export function voicePool<V extends VoiceInfo>(voices: readonly V[], lang: string): VoicePool<V> {
  const all = deviceVoices(voices);
  const want = langOf(lang);
  const byDefault = (a: V, b: V) => Number(b.default) - Number(a.default);
  const inLang = all.filter((v) => langOf(v.lang) === want).sort(byDefault);
  const pool = inLang.length ? inLang : [...all].sort(byDefault);
  return { pool, all, missingLang: all.length > 0 && !inLang.length, onlineOnly: !all.length && voices.length > 0 };
}

/** A stable number of a name (FNV-1a, 32 bits): the same name, the same number, on every device. */
export function nameHash(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The automatic voices (D-163): the narrator gets the first voice of the pool at its own pitch; every
 * character a voice/pitch pair of the rest by its name – never by its place in the script (moving a
 * character changes nothing) and never by a guess of the gender from a name. A name starts at the pair
 * its hash points to and takes the first one used least so far, the names in alphabetical order – so two
 * characters sound alike only when the pairs run out. `keep` = the pairs given while the project is open:
 * kept, so a character added meanwhile never changes another one's voice.
 */
export function autoVoices(
  pool: readonly VoiceInfo[],
  characters: readonly string[],
  keep?: ReadonlyMap<string, VoicePick>,
): { narrator: VoicePick | null; chars: Map<string, VoicePick> } {
  const chars = new Map<string, VoicePick>();
  if (!pool.length) return { narrator: null, chars };
  const narrator = { voiceURI: pool[0].voiceURI, pitch: 1 };
  const pairs: VoicePick[] = [];
  for (const pitch of PITCHES) for (const v of pool) if (!(v.voiceURI === narrator.voiceURI && pitch === 1)) pairs.push({ voiceURI: v.voiceURI, pitch });
  const slot = (p: VoicePick) => pairs.findIndex((x) => x.voiceURI === p.voiceURI && x.pitch === p.pitch);
  const used = pairs.map(() => 0);
  const rest: string[] = [];
  for (const c of new Set(characters)) {
    const k = keep?.get(c);
    const i = k ? slot(k) : -1;
    if (i >= 0) {
      chars.set(c, { ...pairs[i] });
      used[i]++;
    } else rest.push(c);
  }
  for (const c of rest.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const least = Math.min(...used);
    const start = nameHash(c) % pairs.length;
    let i = start;
    for (let n = 0; n < pairs.length; n++, i = (i + 1) % pairs.length) if (used[i] === least) break;
    chars.set(c, { ...pairs[i] });
    used[i]++;
  }
  return { narrator, chars };
}

/** A voice chosen by hand, when the device has it; else the automatic one. */
export function resolvePick(own: VoicePick | undefined, auto: VoicePick | null, voices: readonly VoiceInfo[]): VoicePick | null {
  if (own && voices.some((v) => v.voiceURI === own.voiceURI)) return own;
  if (own && auto) return { voiceURI: auto.voiceURI, pitch: own.pitch };
  return auto;
}

// ------------------------------------------------------------------ device preferences

/** The voices chosen by hand in one project (on this device). */
export interface ProjectVoices {
  /** When last used (ms) – the oldest are forgotten past PROJECTS_MAX. */
  t: number;
  /** Where the project was when last used (`locKeyOf`: „drive:<id>“, „local:<path>“): its voices go with it when the app deletes it. */
  l?: string;
  narrator?: VoicePick;
  chars: Record<string, VoicePick>;
  /**
   * The automatic voices once given (D-163): kept, so a character keeps its voice after the project is
   * opened again even when the characters changed meanwhile. Never chosen by hand („Obnovit automatické“ keeps them).
   */
  auto?: Record<string, VoicePick>;
}

export interface TableReadPrefs extends ReadOptions {
  /** Speech rate, RATES. */
  rate: number;
  /** Go on with the next scene (off = stop at the end of the scene). */
  next: boolean;
  /** Voices by hand per project key (`meta.pid`). */
  projects: Record<string, ProjectVoices>;
}

export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export const PROJECTS_MAX = 50;
export const CHARS_MAX = 500;
const TEXT_MAX = 300;

export const defaultPrefs = (): TableReadPrefs => ({ rate: 1, next: true, heads: true, parens: false, trans: false, projects: {} });

/** An own entry of a plain object (never one it inherits – `constructor`, `__proto__` …). */
export const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const safeKey = (k: string) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && k.length > 0 && k.length <= TEXT_MAX;

function parsePick(raw: unknown): VoicePick | undefined {
  if (!isObj(raw) || typeof raw.voiceURI !== 'string' || !raw.voiceURI || raw.voiceURI.length > TEXT_MAX) return undefined;
  const pitch = PITCH_CHOICES.some((p) => p.value === raw.pitch) ? (raw.pitch as number) : 1;
  return { voiceURI: raw.voiceURI, pitch };
}

const LOC_MAX = 2000;

/** One project's entry, always in the same shape (t, l, narrator, chars, auto). */
const entry = (t: number, l: string | undefined, narrator: VoicePick | undefined, chars: Record<string, VoicePick>, auto: Record<string, VoicePick> | undefined): ProjectVoices => ({
  t,
  ...(l ? { l } : {}),
  ...(narrator ? { narrator } : {}),
  chars,
  ...(auto && Object.keys(auto).length ? { auto } : {}),
});

/** The project has voices chosen by hand. */
export const hasHand = (p: ProjectVoices | undefined): boolean => !!p && (!!p.narrator || Object.keys(p.chars).length > 0);

const hex = (n: number) => n.toString(16).padStart(8, '0');
/**
 * The key of a project without an id by its place (`locKeyOf`): only its automatic voices are kept there
 * (the place can be long – a hash, the entry's `l` tells it apart).
 */
export const locVoicesKey = (loc: string): string | null =>
  loc.length > LOC_MAX ? null :
  `loc:${hex(nameHash(loc))}${hex(nameHash([...loc].reverse().join('')))}`;

/** Keeps the newest PROJECTS_MAX projects. */
function trimProjects(projects: Record<string, ProjectVoices>): Record<string, ProjectVoices> {
  const keys = Object.keys(projects).sort((a, b) => projects[b].t - projects[a].t);
  const out: Record<string, ProjectVoices> = {};
  for (const k of keys.slice(0, PROJECTS_MAX)) out[k] = projects[k];
  return out;
}

/** The stored preferences, validated; anything damaged takes its default (never throws). */
export function parsePrefs(raw: string): TableReadPrefs | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObj(v)) return undefined;
  const d = defaultPrefs();
  const bool = (x: unknown, def: boolean) => (typeof x === 'boolean' ? x : def);
  const out: TableReadPrefs = {
    rate: (RATES as readonly number[]).includes(v.rate as number) ? (v.rate as number) : d.rate,
    next: bool(v.next, d.next),
    heads: bool(v.heads, d.heads),
    parens: bool(v.parens, d.parens),
    trans: bool(v.trans, d.trans),
    projects: {},
  };
  if (isObj(v.projects)) {
    for (const [k, p] of Object.entries(v.projects)) {
      if (!safeKey(k) || !isObj(p)) continue;
      const chars: Record<string, VoicePick> = {};
      let n = 0;
      if (isObj(p.chars)) {
        for (const [name, pick] of Object.entries(p.chars)) {
          const ok = safeKey(name) ? parsePick(pick) : undefined;
          if (ok && n++ < CHARS_MAX) chars[name] = ok;
        }
      }
      const auto: Record<string, VoicePick> = {};
      let a = 0;
      if (isObj(p.auto)) {
        for (const [name, pick] of Object.entries(p.auto)) {
          const ok = safeKey(name) ? parsePick(pick) : undefined;
          if (ok && a++ < CHARS_MAX) auto[name] = ok;
        }
      }
      const narrator = parsePick(p.narrator);
      const l = typeof p.l === 'string' && p.l.length > 0 && p.l.length <= LOC_MAX ? p.l : undefined;
      out.projects[k] = entry(typeof p.t === 'number' && Number.isFinite(p.t) ? p.t : 0, l, narrator, chars, a ? auto : undefined);
    }
    out.projects = trimProjects(out.projects);
  }
  return out;
}

export const writePrefs = (p: TableReadPrefs): string => JSON.stringify({ ...p, projects: trimProjects(p.projects) });

/** The preferences with one project's voices changed (a copy; `pick` undefined = automatic again). */
export function withVoice(prefs: TableReadPrefs, key: string, who: { narrator: true } | { char: string }, pick: VoicePick | undefined, now: number, loc?: string | null): TableReadPrefs {
  if (!safeKey(key)) return prefs;
  const cur = own(prefs.projects, key) ?? { t: now, chars: {} };
  const chars = { ...cur.chars };
  let narrator = cur.narrator;
  if ('narrator' in who) narrator = pick;
  else if (pick) {
    // At most CHARS_MAX characters per project (as parsePrefs keeps); a name objects inherit never.
    if (!safeKey(who.char) || (!own(chars, who.char) && Object.keys(chars).length >= CHARS_MAX)) return prefs;
    chars[who.char] = pick;
  }
  else delete chars[who.char];
  // The same shape as parsePrefs makes.
  const next = entry(now, loc ?? cur.l, narrator, chars, cur.auto);
  const projects = { ...prefs.projects };
  if (!narrator && !Object.keys(chars).length && !cur.auto) delete projects[key];
  else projects[key] = next;
  return { ...prefs, projects: trimProjects(projects) };
}

/**
 * The project's id changed under the open project (a colleague's change, a version without one, the id
 * made after its sharing ended): its hand-chosen voices go over to the new key – only when it has none
 * of its own (a copy). The old key keeps its entry (another copy may still use it). Unchanged = the same object.
 */
export function withMovedKey(prefs: TableReadPrefs, from: string, to: string, now: number): TableReadPrefs {
  const old = own(prefs.projects, from);
  const cur = own(prefs.projects, to);
  // A target with only its automatic voices takes the hand-chosen ones (its automatic ones stay).
  if (from === to || !old || hasHand(cur) || !safeKey(to)) return prefs;
  if (cur && !hasHand(old)) return prefs;
  const next = entry(now, cur?.l ?? old.l, old.narrator, old.chars, cur?.auto ?? old.auto);
  return { ...prefs, projects: trimProjects({ ...prefs.projects, [to]: next }) };
}

/**
 * The preferences with a project's automatic voices (`auto`, name → voice) stored: the ones it has stay
 * (never overwritten – a voice missing for a while or another language of the script changes nothing
 * stored), new names are added up to CHARS_MAX. Nothing new = the same object.
 */
export function withAuto(prefs: TableReadPrefs, key: string, auto: ReadonlyMap<string, VoicePick>, now: number, loc?: string | null): TableReadPrefs {
  if (!safeKey(key)) return prefs;
  const cur = own(prefs.projects, key);
  const was = cur?.auto ?? {};
  const next: Record<string, VoicePick> = { ...was };
  let n = Object.keys(next).length;
  let changed = false;
  for (const [name, p] of auto) {
    // Only what reading back keeps (else it would be written again and again).
    const ok = parsePick(p);
    if (own(was, name) || !ok || ok.pitch !== p.pitch || !safeKey(name) || n >= CHARS_MAX) continue;
    n++;
    next[name] = ok;
    changed = true;
  }
  const l = loc && loc.length <= LOC_MAX ? loc : cur?.l;
  if (!changed && cur && cur.l === l) return prefs;
  if (!changed && !cur && !n) return prefs;
  const e = entry(now, l, cur?.narrator, cur?.chars ?? {}, next);
  return { ...prefs, projects: trimProjects({ ...prefs.projects, [key]: e }) };
}

/** The preferences without a project's hand-chosen voices („Obnovit automatické“); its automatic ones stay. */
export function withoutHand(prefs: TableReadPrefs, key: string): TableReadPrefs {
  const cur = own(prefs.projects, key);
  if (!cur || !hasHand(cur)) return prefs;
  const projects = { ...prefs.projects };
  if (cur.auto) projects[key] = entry(cur.t, cur.l, undefined, {}, cur.auto);
  else delete projects[key];
  return { ...prefs, projects };
}

/** The preferences without the voices of the projects that were at a place (the app deleted it there). */
export function withoutLocation(prefs: TableReadPrefs, loc: string): TableReadPrefs {
  const gone = Object.keys(prefs.projects).filter((k) => prefs.projects[k].l === loc);
  if (!gone.length) return prefs;
  const projects = { ...prefs.projects };
  for (const k of gone) delete projects[k];
  return { ...prefs, projects };
}

/** The preferences without one project's voices (all automatic again). */
export function withoutProject(prefs: TableReadPrefs, key: string): TableReadPrefs {
  const projects = { ...prefs.projects };
  delete projects[key];
  return { ...prefs, projects };
}

// ------------------------------------------------------------------ messages

export type Platform = 'windows' | 'mac' | 'ios' | 'android' | 'other';

/** The platform from the user agent (for the hint where voices are added). */
export function platformOf(ua: string, touchPoints = 0): Platform {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 'ios';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'other';
}

/** The languages of the script (#303) by their name in the system's voice settings. */
const LANG_NAMES: Record<string, { name: string; voice: string }> = {
  cs: { name: 'Čeština', voice: 'český hlas' },
  en: { name: 'Angličtina', voice: 'anglický hlas' },
};
const langName = (lang: string) => LANG_NAMES[langOf(lang)] ?? { name: lang, voice: `hlas jazyka ${lang}` };

/** Where a voice of the script's language is added on the platform. */
export function voiceHint(p: Platform, lang = 'cs'): string {
  const { name, voice } = langName(lang);
  switch (p) {
    case 'windows':
      return `Ve Windows: Nastavení → Čas a jazyk → Řeč → Přidat hlasy → ${name}, potom aplikaci restartujte.`;
    case 'mac':
      return `V macOS: Nastavení systému → Zpřístupnění → Mluvený obsah → Systémový hlas → Spravovat hlasy → ${name}.`;
    case 'ios':
      return `V iPadu: Nastavení → Zpřístupnění → Mluvený obsah → Hlasy → ${name}.`;
    case 'android':
      return `V Androidu: Nastavení → Usnadnění → Převod textu na řeč → nainstalujte ${voice}.`;
    default:
      return `Přidejte ${voice} v nastavení řeči svého systému.`;
  }
}

/** The message before reading: why it can't read, or what voice it reads with instead; null = all well. */
export function voiceMessage(pool: VoicePool, p: Platform, supported = true, lang = 'cs'): { text: string; blocking: boolean } | null {
  if (!supported) return { text: 'Tady čtená zkouška nefunguje – prostředí nemá předčítání textu (Web Speech API).', blocking: true };
  if (pool.onlineOnly)
    return { text: `Na tomto zařízení jsou jen online hlasy, které by text scénáře posílaly na internet – EZDraft je nepoužívá. ${voiceHint(p, lang)}`, blocking: true };
  if (!pool.pool.length) return { text: `Na tomto zařízení nejsou žádné hlasy pro předčítání. ${voiceHint(p, lang)}`, blocking: true };
  if (pool.missingLang) {
    const v = pool.pool[0];
    return { text: `Na tomto zařízení není ${langName(lang).voice} (jazyk scénáře) – čte se hlasem „${v.name}“ (${v.lang}). ${voiceHint(p, lang)}`, blocking: false };
  }
  return null;
}

/** How a voice is named in the app: „Microsoft Jakub (cs-CZ)“. */
export const voiceLabel = (v: Pick<VoiceInfo, 'name' | 'lang'>): string => `${v.name} (${v.lang})`;
