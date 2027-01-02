/**
 * The project's chat (#357, D-182) – the data and its validation. Pure (no DOM), imports nothing of the app
 * but the short-text rules, so `types.ts` can use it while normalising a project.
 *
 * `Project.chat` = the messages, oldest first. A file without it is UNKNOWN (a file from before the chat):
 * nothing is deleted on its behalf – the first message creates it and marks it partial (`chatPartial`)
 * until the shared document's chat is shown (as research, D-149). In the shared document a message is one
 * item `chat/<id>`; the history is limited (`CHAT_KEEP` – D-083 limits of Firestore Spark): whoever sends
 * a message over it deletes the oldest ones in the same step.
 *
 * A sent message is never edited – only deleted: a deleted one keeps who and when, its text and quotation
 * are gone (`del`), so a reply quoting it shows „Zpráva smazána“. `k: 'report'` = an automatic weekly
 * progress report (its id is the week's, so it is sent once per week whoever sends it – D-182 Q4).
 */
import { cleanShortText, clipGraphemes, stripInvisible } from './shorttext';

/** What a reply quotes: the message, its author and the beginning of its text. */
export interface ChatQuote {
  id: string;
  a: string;
  t: string;
}

export interface ChatMessage {
  id: string;
  /** The author's name (self-stated – D-120). */
  a: string;
  /** The author's account (when signed in) – „mine“, mentions and the right to delete go by it first. */
  u?: string;
  /** The text ('' once deleted). Line breaks kept. */
  t: string;
  /** When it was sent (Unix ms). */
  at: number;
  q?: ChatQuote;
  del?: true;
  /** An automatic message: the weekly progress report. */
  k?: 'report';
}

/** Project options of the chat: the weekly progress report into the chat (off = absent). */
export interface ChatOpts {
  weekly?: true;
}

/** How many messages the shared project keeps (the oldest beyond it are deleted by the next sender). */
export const CHAT_KEEP = 500;
/** More is never read (a crafted file): the newest are kept. */
export const CHAT_READ_MAX = 2000;
export const CHAT_TEXT_MAX = 4000;
export const CHAT_QUOTE_MAX = 300;
export const CHAT_NAME_MAX = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TIME = 8.64e15;

/** Projects whose chat was unknown (an older file) and got its first message before the shared document's: write, never delete. */
export const chatPartial = new WeakSet<object>();

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** A message's text as stored: no invisible or control characters, one kind of line break, at most CHAT_TEXT_MAX characters. */
export function cleanChatText(v: unknown, max = CHAT_TEXT_MAX): string {
  if (typeof v !== 'string') return '';
  let s = v.length > max * 40 ? v.slice(0, max * 40) : v;
  s = stripInvisible(s.replace(/\r\n?/g, '\n').replace(CONTROLS, ''));
  s = clipGraphemes(s, max);
  // Long grapheme clusters (tag flags, ZWJ chains) may be many UTF-16 units each: a hard cap of 2 units per
  // character keeps the shared document small (a message at most ~16 kB), never splitting a surrogate pair.
  if (s.length > max * 2) s = s.slice(0, max * 2).replace(/[\uD800-\uDBFF]$/, '');
  return s.replace(/^\n+|\s+$/g, '');
}

export const okChatId = (v: unknown): string => (typeof v === 'string' && ID_RE.test(v) ? v : '');

export function cleanQuote(v: unknown): ChatQuote | null {
  if (!isObj(v)) return null;
  const id = okChatId(v.id);
  if (!id) return null;
  return { id, a: cleanShortText(typeof v.a === 'string' ? v.a : '', CHAT_NAME_MAX), t: cleanChatText(v.t, CHAT_QUOTE_MAX) };
}

/** A valid message, or null. Idempotent. */
export function cleanChatMessage(v: unknown): ChatMessage | null {
  if (!isObj(v)) return null;
  const id = okChatId(v.id);
  const at = typeof v.at === 'number' && Number.isFinite(v.at) && v.at >= 0 && v.at <= MAX_TIME ? Math.floor(v.at) : -1;
  if (!id || at < 0) return null;
  // One order of the keys (id, a, u, t, at, q, k, del): the same message is the same JSON everywhere.
  const out = { id, a: cleanShortText(typeof v.a === 'string' ? v.a : '', CHAT_NAME_MAX) } as ChatMessage;
  if (typeof v.u === 'string' && UID_RE.test(v.u)) out.u = v.u;
  out.t = '';
  out.at = at;
  const k = v.k === 'report' ? 'report' : undefined;
  if (v.del === true) {
    if (k) out.k = k;
    out.del = true;
    return out;
  }
  out.t = cleanChatText(v.t);
  if (!out.t) return null;
  const q = cleanQuote(v.q);
  if (q) out.q = q;
  if (k) out.k = k;
  return out;
}

/** Oldest first; equal times by id – one order on every device. */
export const chatOrder = (a: ChatMessage, b: ChatMessage): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The chat of a file: unknown (undefined) when the file has none – never „empty“. Sorted, one per id, at most CHAT_READ_MAX (the newest). Idempotent. */
export function cleanChat(raw: unknown): ChatMessage[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: ChatMessage[] = [];
  for (const x of raw.length > CHAT_READ_MAX * 4 ? raw.slice(-CHAT_READ_MAX * 4) : raw) {
    const m = cleanChatMessage(x);
    if (!m || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  out.sort(chatOrder);
  return dropQuotesOfDeleted(out.length > CHAT_READ_MAX ? out.slice(-CHAT_READ_MAX) : out);
}

/** A deleted message's words leave the project: the replies quoting it keep who and which, not the text. */
function dropQuotesOfDeleted(list: ChatMessage[]): ChatMessage[] {
  const gone = new Set(list.filter((m) => m.del).map((m) => m.id));
  if (!gone.size) return list;
  return list.map((m) => (m.q && m.q.t && gone.has(m.q.id) ? { ...m, q: { ...m.q, t: '' } } : m));
}

/** The deleted form of a message (who and when stay). */
export const deletedForm = (m: ChatMessage): ChatMessage => ({ id: m.id, a: m.a, ...(m.u ? { u: m.u } : {}), t: '', at: m.at, ...(m.k ? { k: m.k } : {}), del: true });

/**
 * Merging two files (D-182): a message deleted on either side is deleted in the result – also without a common
 * base (a deletion always wins over a copy with the text); the quotes of it lose their text.
 */
export function chatDeletionsWin(merged: ChatMessage[], ...sides: (ChatMessage[] | undefined)[]): ChatMessage[] {
  const gone = new Set<string>();
  for (const side of sides) for (const m of side ?? []) if (m.del) gone.add(m.id);
  if (!gone.size) return merged;
  return dropQuotesOfDeleted(merged.map((m) => (gone.has(m.id) && !m.del ? deletedForm(m) : m)));
}

/** The chat's options of a file; none set = undefined (off). */
export function cleanChatOpts(raw: unknown): ChatOpts | undefined {
  return isObj(raw) && raw.weekly === true ? { weekly: true } : undefined;
}
