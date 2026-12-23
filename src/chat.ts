/**
 * The project's chat (#357, D-182) – pure logic: sending (with the history limit), deleting, quoting, steps
 * of Zpět / Znovu, who may delete, mentions (@jméno, @všichni) and the id of the weekly report.
 * The data and its validation are in chatdata.ts.
 */
import { stableStringify } from './cloud/engine';
import { CHAT_KEEP, CHAT_QUOTE_MAX, chatOrder, chatPartial, cleanChatMessage, cleanChatText, deletedForm, type ChatMessage, type ChatQuote } from './chatdata';
import { clipGraphemes } from './shorttext';
import type { Project } from './types';
import type { WorkPerson } from './workdata';
import { samePerson } from './work';

/** The messages, oldest first (a project without a chat: none). */
export function chatOf(p: Pick<Project, 'chat'>): readonly ChatMessage[] {
  return p.chat ?? [];
}

/** The project's chat as a list it owns (a project without one gets one – shared messages are written, never deleted). */
function ensureChat(p: Project): ChatMessage[] {
  if (!p.chat) {
    p.chat = [];
    chatPartial.add(p);
  }
  return p.chat;
}

/** The author of a message as a person (for „mine“ and the right to delete). */
export const authorOf = (m: Pick<ChatMessage, 'a' | 'u'>): WorkPerson => (m.u ? { n: m.a, u: m.u } : { n: m.a });

/** Whether `me` wrote it: by the account when both have one, else by the name. */
export const isMineMsg = (m: Pick<ChatMessage, 'a' | 'u'>, me: WorkPerson | null): boolean => !!me && samePerson(authorOf(m), me);

/**
 * Who may delete a message (D-182 Q2): its author, and the project's owner anyone's (moderation). Only the UI
 * enforces it – whoever may edit the shared document can write anything into it (as notes today).
 */
export function canDelete(m: ChatMessage, me: WorkPerson | null, owner: boolean): boolean {
  return !m.del && (owner || isMineMsg(m, me));
}

/**
 * The open project's owner (moderates the chat – D-182 Q2): its own project (not shared, or shared by this
 * account). Never a colleague who opened someone else's shared project (#563): the project shown to them
 * carries no share of its own, so it would look like their own.
 */
export function ownsProject(share: { owner?: string } | null | undefined, uid: string | null, guest: boolean): boolean {
  if (guest) return false;
  return !share || (!!share.owner && share.owner === uid);
}

/** What a reply quotes: one line of the beginning of the text. */
export function quoteOf(m: ChatMessage): ChatQuote {
  const one = m.t.replace(/\s+/g, ' ').trim();
  const t = clipGraphemes(one, CHAT_QUOTE_MAX - 1);
  return { id: m.id, a: m.a, t: t.length < one.length ? `${t}…` : t };
}

/** A new message, or null when there is nothing to send. */
export function newMessage(me: WorkPerson, text: string, at: number, id: string, quote?: ChatQuote | null, kind?: 'report'): ChatMessage | null {
  return cleanChatMessage({ id, a: me.n, ...(me.u ? { u: me.u } : {}), t: text, at, ...(quote ? { q: quote } : {}), ...(kind ? { k: kind } : {}) });
}

// ------------------------------------------------------------------ steps (Zpět / Znovu)

/** One change of the chat: each message as it was before and after (null = not there). */
export type ChatStep = { id: string; before: ChatMessage | null; after: ChatMessage | null }[];

const sameMsg = (a: ChatMessage | null | undefined, b: ChatMessage | null | undefined) => stableStringify(a ?? null) === stableStringify(b ?? null);

function put(list: ChatMessage[], id: string, m: ChatMessage | null) {
  const i = list.findIndex((x) => x.id === id);
  if (i >= 0) {
    if (m) list[i] = m;
    else list.splice(i, 1);
  } else if (m) list.push(m);
}

/**
 * Sends a message: added, and the oldest ones beyond CHAT_KEEP deleted in the same step (the history is
 * limited – D-182). Returns the step (for Zpět / Znovu).
 */
export function sendMessage(p: Project, m: ChatMessage, keep = CHAT_KEEP): ChatStep {
  const list = ensureChat(p);
  const step: ChatStep = [{ id: m.id, before: list.find((x) => x.id === m.id) ?? null, after: m }];
  put(list, m.id, m);
  list.sort(chatOrder);
  // The oldest beyond the limit go – never the message being sent (a clock behind the others' would put it first).
  const over = list.length - keep;
  if (over > 0) {
    const gone = list.filter((x) => x.id !== m.id).slice(0, over);
    for (const old of gone) {
      step.push({ id: old.id, before: old, after: null });
      put(list, old.id, null);
    }
  }
  return step;
}

/** Deletes a message: who and when stay, its text and quotation go („Zpráva smazána“). Null = not there or deleted already. */
export function deleteMessage(p: Project, id: string): ChatStep | null {
  const list = p.chat;
  const m = list?.find((x) => x.id === id);
  if (!list || !m || m.del) return null;
  const gone = deletedForm(m);
  put(list, id, gone);
  const step: ChatStep = [{ id, before: m, after: gone }];
  // The text leaves the project entirely: the replies quoting it keep who and which, not the words.
  for (const r of list.slice()) {
    if (r.q?.id !== id || !r.q.t) continue;
    const after = cleanChatMessage({ ...r, q: { ...r.q, t: '' } });
    if (!after) continue;
    put(list, r.id, after);
    step.push({ id: r.id, before: r, after });
  }
  return step;
}

/**
 * A step undone or done again (D-140: all or nothing): when any of its messages is no longer as the step left
 * it (a collaborator deleted it, the history limit removed it), nothing changes – 'skipped'.
 */
export function applyChatStep(p: Project, step: ChatStep, dir: 'undo' | 'redo'): 'applied' | 'skipped' {
  const list = ensureChat(p);
  const want = (s: ChatStep[number]) => (dir === 'undo' ? s.after : s.before);
  if (step.some((s) => !sameMsg(list.find((x) => x.id === s.id), want(s)))) return 'skipped';
  for (const s of step) put(list, s.id, dir === 'undo' ? s.before : s.after);
  list.sort(chatOrder);
  return 'applied';
}

// ------------------------------------------------------------------ mentions

/** Letters, digits and marks: what continues a name (a mention ends before anything else). */
const WORDCHAR = /[\p{L}\p{N}\p{M}_]/u;
/** Mentions of everyone. */
export const EVERYONE = ['všichni', 'vsichni', 'all'];

const fold = (s: string) => s.normalize('NFC').toLocaleLowerCase('cs');

/** Whether `text` has `@name` (whole: not followed by a letter of a longer name; case does not matter). */
export function hasMention(text: string, name: string): boolean {
  const n = fold(name.trim().replace(/\s+/g, ' '));
  if (!n) return false;
  const t = fold(text.replace(/[ \t]+/g, ' '));
  let i = t.indexOf('@' + n);
  while (i >= 0) {
    const after = t[i + 1 + n.length];
    const before = i > 0 ? t[i - 1] : '';
    if ((!after || !WORDCHAR.test(after)) && (!before || !WORDCHAR.test(before))) return true;
    i = t.indexOf('@' + n, i + 1);
  }
  return false;
}

/** Whether the text mentions `me` – by name, or everyone (@všichni). */
export function mentionsMe(text: string, me: WorkPerson | null): boolean {
  if (!text.includes('@')) return false;
  if (EVERYONE.some((e) => hasMention(text, e))) return true;
  return !!me?.n && hasMention(text, me.n);
}

/** The mention being typed at the caret: where its `@` is and what follows it (one line, at most 40 characters); null = none. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  const q = before.slice(at + 1);
  if (q.length > 40 || /[\n@]/.test(q) || /\s\s/.test(q)) return null;
  if (at > 0 && WORDCHAR.test(before[at - 1])) return null; // an e-mail address, not a mention
  return { start: at, query: q };
}

/** Names offered for a mention: every word of a name may start with the query (case and accents do not matter). */
export function mentionChoices(names: readonly string[], query: string, max = 6): string[] {
  const strip = (s: string) => fold(s).normalize('NFD').replace(/\p{M}/gu, '');
  const q = strip(query.trim());
  const out: string[] = [];
  for (const n of names) {
    const k = strip(n);
    if (!q || k.startsWith(q) || k.split(' ').some((w) => w.startsWith(q))) out.push(n);
    if (out.length >= max) break;
  }
  return out;
}

/** A mention inserted for the query at `start…caret`: the text and where the caret goes. */
export function insertMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const ins = `@${name} `;
  return { text: text.slice(0, start) + ins + text.slice(caret), caret: start + ins.length };
}

/** The parts of a text with its mentions marked (for drawing: `@Jana` in its own span). */
export function mentionParts(text: string, names: readonly string[]): { t: string; m?: true }[] {
  const all = [...names, ...EVERYONE]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((n) => ({ n, k: fold(n) }));
  const out: { t: string; m?: true }[] = [];
  let plain = '';
  for (let i = 0; i < text.length; ) {
    if (text[i] === '@' && (i === 0 || !WORDCHAR.test(text[i - 1]))) {
      const rest = fold(text.slice(i + 1, i + 1 + 101));
      const hit = all.find(({ k }) => rest.startsWith(k) && !WORDCHAR.test(rest[k.length] ?? ' '))?.n;
      if (hit) {
        if (plain) out.push({ t: plain });
        plain = '';
        out.push({ t: text.slice(i, i + 1 + hit.length), m: true });
        i += 1 + hit.length;
        continue;
      }
    }
    plain += text[i++];
  }
  if (plain) out.push({ t: plain });
  return out;
}

// ------------------------------------------------------------------ the weekly report

/** The ISO week of a time (local): `2026-W52`. */
export function isoWeek(ms: number): string {
  const d = new Date(ms);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const wd = (day.getDay() + 6) % 7; // Monday 0
  day.setDate(day.getDate() - wd + 3); // the Thursday of this week decides the year
  const year = day.getFullYear();
  // Days since 1 January (rounded: a summer-time change makes a day 23 or 25 hours).
  const days = Math.round((day.getTime() - new Date(year, 0, 1).getTime()) / 86400000);
  const week = 1 + Math.floor(days / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The id of a week's automatic report: the same on every device, so it is sent once whoever sends it. */
export const reportId = (week: string): string => `rep-${week}`;

/** Midnight starting the week (Monday, local) of a time. */
export function weekStart(ms: number): number {
  const d = new Date(ms);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day.getTime();
}

/** Whether this week's report is due: switched on, and the chat has no message of this week's id (not even deleted). */
export function weeklyDue(p: Pick<Project, 'chat' | 'chatOpts'>, now: number): string | null {
  if (!p.chatOpts?.weekly) return null;
  const id = reportId(isoWeek(now));
  return chatOf(p).some((m) => m.id === id) ? null : id;
}

/** A text typed into the box as it would be sent ('' = nothing to send). */
export const draftText = (s: string): string => cleanChatText(s);

/**
 * The chat's own Zpět / Znovu (as the Rešerše's – D-149): sending and deleting, by steps, all or nothing (D-140);
 * reached by Ctrl+Z / Ctrl+Y in the chat panel outside the text box. Cleared with another project.
 */
export class ChatHistory {
  private done: ChatStep[] = [];
  private undone: ChatStep[] = [];
  static readonly MAX = 100;

  record(step: ChatStep) {
    this.done.push(step);
    if (this.done.length > ChatHistory.MAX) this.done.shift();
    this.undone = [];
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }
  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** null = nothing to undo; 'skipped' = changed meanwhile by a collaborator (the step is dropped). */
  undo(p: Project): 'applied' | 'skipped' | null {
    const s = this.done.pop();
    if (!s) return null;
    const r = applyChatStep(p, s, 'undo');
    if (r === 'applied') this.undone.push(s);
    return r;
  }

  redo(p: Project): 'applied' | 'skipped' | null {
    const s = this.undone.pop();
    if (!s) return null;
    const r = applyChatStep(p, s, 'redo');
    if (r === 'applied') this.done.push(s);
    return r;
  }

  clear() {
    this.done = [];
    this.undone = [];
  }
}
