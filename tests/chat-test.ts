// The project's chat (#357, D-182): validation (older files without a chat stay without), sending with the limited
// history, deleting (text gone, who and when kept), Zpět / Znovu all or nothing (a collaborator's change meanwhile
// kept), who may delete, mentions, the week of the automatic report, the shared document (one record per message,
// an unknown chat deletes nothing) and file merges (a deletion wins over the other side's unchanged copy).
import './offline-setup';
import * as Y from 'yjs';
import {
  applyChatStep,
  canDelete,
  ChatHistory,
  chatOf,
  deleteMessage,
  hasMention,
  insertMention,
  isoWeek,
  mentionAt,
  mentionChoices,
  mentionParts,
  mentionsMe,
  newMessage,
  ownsProject,
  quoteOf,
  reportId,
  sendMessage,
  weeklyDue,
  weekStart,
} from '../src/chat';
import { CHAT_READ_MAX, CHAT_TEXT_MAX, chatPartial, cleanChat, cleanChatMessage, cleanChatOpts, type ChatMessage } from '../src/chatdata';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const project = (): Project => normalizeProject(JSON.parse(JSON.stringify(newProject([B('s1', 'scene', 'INT. BYT – NOC'), B('a1', 'action', 'Petr vejde.')]))));
const jana = { n: 'Jana Nováková', u: 'uidJana' };
const petr = { n: 'Petr' };
const msg = (id: string, at: number, t: string, who: { n: string; u?: string } = jana): ChatMessage => newMessage(who, t, at, id)!;

// ---- validation
{
  eq('an older file without a chat: unknown, never „empty“', [cleanChat(undefined), normalizeProject(clone(newProject())).chat], [undefined, undefined]);
  eq('an empty chat stays known', cleanChat([]), []);
  const raw = [
    { id: 'b', a: 'Jana', t: 'druhá', at: 20 },
    { id: 'a', a: ' Jana\u200b ', u: 'uid1', t: '\r\nprvní\r\nřádek  ', at: 10, q: { id: 'x', a: 'Petr', t: 'citace\nřádek' } },
    { id: 'a', a: 'Dvojník', t: 'stejné id', at: 5 },
    { id: 'bad id!', a: 'X', t: 'y', at: 1 },
    { id: 'c', a: 'X', t: '   ', at: 1 },
    { id: 'd', a: 'X', t: 'bez času' },
    { id: 'e', a: 'X', t: 'tajný text', at: 30, del: true, q: { id: 'a', a: 'J', t: 'q' } },
    { id: 'f', a: 'X', u: 'bad uid!', t: 'ok', at: 40, k: 'jiné' },
    'junk',
  ];
  const c = cleanChat(raw)!;
  eq('sorted by time, one per id (the first), junk out', c.map((m) => m.id), ['a', 'b', 'e', 'f']);
  eq('text: line breaks kept and unified, invisible characters out, ends trimmed', c[0].t, 'první\nřádek');
  eq('name cleaned, uid kept', [c[0].a, c[0].u], ['Jana', 'uid1']);
  eq('quotation one line kept as written (cleaned)', c[0].q, { id: 'x', a: 'Petr', t: 'citace\nřádek' });
  eq('a deleted message keeps no text nor quotation', c[2], { id: 'e', a: 'X', t: '', at: 30, del: true });
  eq('an invalid uid and kind dropped', [c[3].u, c[3].k], [undefined, undefined]);
  eq('idempotent', cleanChat(clone(c)), c);
  eq('the text is cut at the limit', cleanChatMessage({ id: 'l', a: 'X', t: 'x'.repeat(CHAT_TEXT_MAX + 50), at: 1 })!.t.length, CHAT_TEXT_MAX);
  // Long grapheme clusters (a tag flag = 14 UTF-16 units): at most 2 units per allowed character, no half pair.
  const flags = cleanChatMessage({ id: 'f', a: 'X', t: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}'.repeat(CHAT_TEXT_MAX), at: 1 })!.t;
  eq('the text has a hard size cap too', [flags.length <= CHAT_TEXT_MAX * 2, /[\uD800-\uDBFF]$/.test(flags)], [true, false]);
  const quoted = cleanChat([
    { id: 'o', a: 'X', at: 1, del: true },
    { id: 'r', a: 'Y', t: 'odpověď', at: 2, q: { id: 'o', a: 'X', t: 'tajné' } },
  ])!;
  eq('a reply quoting a deleted message keeps no words of it', quoted[1].q, { id: 'o', a: 'X', t: '' });
  const many = Array.from({ length: CHAT_READ_MAX + 10 }, (_, i) => ({ id: `m${i}`, a: 'X', t: 'x', at: i }));
  const cut = cleanChat(many)!;
  eq('a crafted file: the newest kept', [cut.length, cut[0].id], [CHAT_READ_MAX, 'm10']);
  eq('options: only the weekly report', [cleanChatOpts({ weekly: true, x: 1 }), cleanChatOpts({ weekly: 'yes' }), cleanChatOpts(null)], [{ weekly: true }, undefined, undefined]);
  const p = normalizeProject({ ...clone(newProject()), chat: raw, chatOpts: { weekly: true } });
  eq('normalizeProject keeps the chat and its option', [p.chat!.length, p.chatOpts], [4, { weekly: true }]);
}

// ---- sending, the history limit, deleting, steps
{
  const p = project();
  const s1 = sendMessage(p, msg('m1', 10, 'Ahoj'));
  eq('the first message makes the chat (partial until the shared one is shown)', [chatOf(p).length, chatPartial.has(p)], [1, true]);
  sendMessage(p, msg('m2', 20, 'Druhá'));
  const s3 = sendMessage(p, msg('m3', 30, 'Třetí'), 2);
  eq('over the limit: the oldest deleted in the same step', [chatOf(p).map((m) => m.id), s3.map((x) => [x.id, !!x.before, !!x.after])], [['m2', 'm3'], [['m3', false, true], ['m1', true, false]]]);
  eq('undo of that send: the message gone, the oldest back', [applyChatStep(p, s3, 'undo'), chatOf(p).map((m) => m.id)], ['applied', ['m1', 'm2']]);
  eq('redo', [applyChatStep(p, s3, 'redo'), chatOf(p).map((m) => m.id)], ['applied', ['m2', 'm3']]);
  eq('a step whose message is no longer as it left it: skipped, nothing changes', [applyChatStep(p, s1, 'undo'), chatOf(p).map((m) => m.id)], ['skipped', ['m2', 'm3']]);
  const d = deleteMessage(p, 'm2')!;
  eq('deleted: who and when kept, text gone', chatOf(p)[0], { id: 'm2', a: 'Jana Nováková', u: 'uidJana', t: '', at: 20, del: true });
  eq('deleted twice: nothing', deleteMessage(p, 'm2'), null);
  eq('undo of a deletion brings the text back', [applyChatStep(p, d, 'undo'), chatOf(p)[0].t], ['applied', 'Druhá']);
  // Deleting a quoted message: its words leave the replies too (one step, Zpět brings them back).
  const qp = project();
  sendMessage(qp, msg('o1', 1, 'Tajný text'));
  sendMessage(qp, newMessage(jana, 'Odpověď', 2, 'o2', { id: 'o1', a: 'Jana Nováková', t: 'Tajný text' })!);
  const dq = deleteMessage(qp, 'o1')!;
  eq('deleted: the reply’s quote loses the words, in the same step', [chatOf(qp)[1].q, dq.length], [{ id: 'o1', a: 'Jana Nováková', t: '' }, 2]);
  eq('… Zpět brings both back', [applyChatStep(qp, dq, 'undo'), chatOf(qp)[1].q?.t, chatOf(qp)[0].t], ['applied', 'Tajný text', 'Tajný text']);
  // A clock behind the others': the message being sent is never the one trimmed.
  const lp = project();
  sendMessage(lp, msg('k1', 100, 'a'));
  sendMessage(lp, msg('k2', 200, 'b'));
  const late = sendMessage(lp, msg('k0', 50, 'pozdě'), 2);
  eq('the message sent stays, the oldest other goes', [chatOf(lp).map((m) => m.id), late.map((x) => x.id)], [['k0', 'k2'], ['k0', 'k1']]);
  eq('… its Zpět works', [applyChatStep(lp, late, 'undo'), chatOf(lp).map((m) => m.id)], ['applied', ['k1', 'k2']]);
  // The chat's own history.
  const q = project();
  const h = new ChatHistory();
  h.record(sendMessage(q, msg('x1', 1, 'jedna')));
  h.record(deleteMessage(q, 'x1')!);
  eq('history: undo the deletion, undo the send', [h.undo(q), chatOf(q)[0]?.t, h.undo(q), chatOf(q).length, h.undo(q)], ['applied', 'jedna', 'applied', 0, null]);
  eq('history: redo both', [h.redo(q), h.redo(q), chatOf(q)[0].del], ['applied', 'applied', true]);
  // A collaborator deleted my message meanwhile: undo of my send is skipped (their change kept).
  const r = project();
  const h2 = new ChatHistory();
  h2.record(sendMessage(r, msg('y1', 1, 'moje')));
  deleteMessage(r, 'y1');
  eq('a colleague’s change meanwhile kept', [h2.undo(r), chatOf(r)[0].del], ['skipped', true]);
  eq('nothing to send', newMessage(jana, '  \n ', 1, 'z'), null);
}

// ---- who may delete, quoting
{
  const m = msg('m', 1, 'Text Jany');
  eq('the author may delete (by account)', canDelete(m, { n: 'Jiné jméno', u: 'uidJana' }, false), true);
  eq('another account of the same name may not', canDelete(m, { n: 'Jana Nováková', u: 'uidJiná' }, false), false);
  eq('the owner may delete anyone’s', canDelete(m, petr, true), true);
  eq('someone else may not', canDelete(m, petr, false), false);
  eq('a message without an account: by name', canDelete(msg('n', 1, 'x', petr), { n: 'petr' }, false), true);
  eq('a deleted one can’t be deleted again', canDelete({ ...m, del: true, t: '' }, jana, true), false);
  // #563: who owns the open project – a colleague's shared project shows without a share of its own.
  eq('#563 own project (not shared): the owner', ownsProject(undefined, 'u1', false), true);
  eq('#563 own shared project: the owner', ownsProject({ owner: 'u1' }, 'u1', false), true);
  eq('#563 a colleague who opened a shared project (no share in it): never the owner', ownsProject(undefined, 'u2', true), false);
  eq('#563 … not even with the owner’s share in it', ownsProject({ owner: 'u2' }, 'u2', true), false);
  eq('#563 a project shared by another account: not the owner', ownsProject({ owner: 'u9' }, 'u1', false), false);
  const long = msg('q', 1, `${'slovo '.repeat(100)}\nkonec`);
  const q = quoteOf(long);
  eq('a quotation: one line, cut with …', [q.id, q.a, q.t.length <= 300, q.t.endsWith('…'), q.t.includes('\n')], ['q', 'Jana Nováková', true, true, false]);
  eq('a short one whole', quoteOf(msg('s', 1, 'Krátká\nzpráva')).t, 'Krátká zpráva');
  const reply = newMessage(petr, 'Souhlas', 2, 'r', q)!;
  eq('a reply carries the quotation', reply.q, q);
}

// ---- mentions
{
  eq('a mention by the whole name, any case', [hasMention('Ahoj @jana nováková, díky', 'Jana Nováková'), hasMention('@JANA NOVÁKOVÁ!', 'Jana Nováková')], [true, true]);
  eq('not the beginning of a longer name', hasMention('@Janička pozor', 'Jana'), false);
  eq('not an e-mail address', hasMention('pište na x@jana', 'Jana'), false);
  eq('@všichni mentions everyone', [mentionsMe('@všichni sraz', petr), mentionsMe('@vsichni', petr), mentionsMe('bez zmínky', petr)], [true, true, false]);
  eq('without a name of mine only @všichni', [mentionsMe('@Petr', null), mentionsMe('@všichni', null)], [false, true]);
  eq('the mention being typed', [mentionAt('Ahoj @Ja', 8), mentionAt('Ahoj @Jana Nová', 15), mentionAt('mail@x', 6), mentionAt('@a\nb', 4), mentionAt('bez', 3)], [{ start: 5, query: 'Ja' }, { start: 5, query: 'Jana Nová' }, null, null, null]);
  eq('choices: any word, accents and case don’t matter', mentionChoices(['Jana Nováková', 'Petr Svoboda', 'Šárka'], 'nov'), ['Jana Nováková']);
  eq('choices: by the first letters', mentionChoices(['Jana Nováková', 'Petr Svoboda', 'Šárka'], 's'), ['Petr Svoboda', 'Šárka']);
  eq('inserted with a space after', insertMention('Ahoj @Ja tady', 5, 8, 'Jana Nováková'), { text: 'Ahoj @Jana Nováková  tady', caret: 20 });
  eq('parts: the mentions marked', mentionParts('Ahoj @Jana Nováková a @všichni!', ['Jana Nováková', 'Jana']), [{ t: 'Ahoj ' }, { t: '@Jana Nováková', m: true }, { t: ' a ' }, { t: '@všichni', m: true }, { t: '!' }]);
}

// ---- the weekly report
{
  eq('ISO weeks (local)', [isoWeek(new Date(2026, 11, 22).getTime()), isoWeek(new Date(2027, 0, 1).getTime()), isoWeek(new Date(2026, 0, 1).getTime()), isoWeek(new Date(2024, 11, 30).getTime())], ['2026-W52', '2026-W53', '2026-W01', '2025-W01']);
  eq('the week starts on Monday', new Date(weekStart(new Date(2026, 11, 24, 15).getTime())).toDateString(), new Date(2026, 11, 21).toDateString());
  const p = project();
  const now = new Date(2026, 11, 22, 10).getTime();
  eq('off: never due', weeklyDue(p, now), null);
  p.chatOpts = { weekly: true };
  eq('on: due with this week’s id', weeklyDue(p, now), reportId('2026-W52'));
  sendMessage(p, newMessage(petr, 'Přehled', now, 'rep-2026-W52', null, 'report')!);
  eq('sent (by anyone): not due again', weeklyDue(p, now), null);
  deleteMessage(p, 'rep-2026-W52');
  eq('deleted: not sent again that week', weeklyDue(p, now), null);
  eq('next week: due', weeklyDue(p, now + 7 * 86400000), 'rep-2026-W53');
}

// ---- the shared document
{
  const p = project();
  sendMessage(p, msg('m1', 10, 'Ahoj @Petr'));
  sendMessage(p, newMessage(petr, 'Čau', 20, 'm2', quoteOf(chatOf(p)[0]))!);
  p.chatOpts = { weekly: true };
  const keys = [...projectEntries(p).keys()];
  eq('entries: one per message, the option one setting', [keys.filter((k) => k.startsWith('chat/')).sort(), keys.includes('f/chatOpts')], [['chat/m1', 'chat/m2'], true]);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('messages and the option read back', [got.chat, got.chatOpts], [p.chat, { weekly: true }]);
  // A colleague deletes one: only that record is written.
  const writes: string[] = [];
  b.doc.getMap('chat').observe((ev) => writes.push(...ev.keysChanged));
  deleteMessage(got, 'm1');
  b.pushData(got);
  eq('one message deleted: its record and the reply quoting it written (the quote loses the words)', writes.sort(), ['m1', 'm2']);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('…and arrives without its text', a.read(p).chat![0], { id: 'm1', a: 'Jana Nováková', u: 'uidJana', t: '', at: 10, del: true });
  // An older file (no chat) pushed into a document with messages deletes none.
  const older = project();
  const c = new SyncEngine('inline');
  Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc));
  c.read(older);
  c.pushData(older);
  eq('a file without a chat deletes none of the document’s', c.read(project()).chat?.length, 2);
  // A first message from a project whose chat was unknown (partial) only adds.
  const first = project();
  sendMessage(first, msg('m9', 90, 'Nová'));
  const d = new SyncEngine('inline');
  Y.applyUpdate(d.doc, Y.encodeStateAsUpdate(a.doc));
  d.read(project()); // the engine knows the document's messages (a push of a known chat would delete the others)
  d.pushData(first);
  eq('a partial chat only adds', d.read(project()).chat!.map((m) => m.id), ['m1', 'm2', 'm9']);
  eq('a project that never had a chat reads without it', new SyncEngine('inline').read(project()).chat, undefined);
}

// ---- file merges
{
  const base = project();
  sendMessage(base, msg('m1', 10, 'Původní'));
  sendMessage(base, msg('m2', 20, 'Druhá'));
  const local = clone(base);
  const remote = clone(base);
  sendMessage(local, msg('l1', 30, 'Tady'));
  sendMessage(remote, newMessage(petr, 'Tam', 40, 'r1')!);
  deleteMessage(remote, 'm1');
  const m = merge3(base, local, remote);
  eq('both sides’ new messages kept, the other side’s deletion wins over the unchanged copy', m.project.chat!.map((x) => `${x.id}:${x.del ? 'del' : x.t}`), ['m1:del', 'm2:Druhá', 'l1:Tady', 'r1:Tam']);
  eq('no conflict record for the chat', m.report.found.filter((c) => c.place?.col === 'chat').length, 0);
  // Trimmed on one side (the history limit), unchanged on the other: gone.
  const l2 = clone(base);
  l2.chat = l2.chat!.filter((x) => x.id !== 'm1');
  eq('a message removed on one side is gone', merge3(base, l2, clone(base)).project.chat!.map((x) => x.id), ['m2']);
  // No common base (e.g. both copies newer than it): a deletion still wins over a copy with the text, both ways.
  const nb = project();
  const withText = clone(base);
  const deleted = clone(base);
  deleteMessage(deleted, 'm1');
  sendMessage(withText, newMessage(jana, 'Cituji', 50, 'q1', { id: 'm1', a: 'Jana Nováková', t: 'Původní' })!);
  for (const [l, r, name] of [[withText, deleted, 'local has the text'], [deleted, withText, 'remote has the text']] as const) {
    const got = merge3(nb, clone(l), clone(r)).project.chat!;
    eq(`no base, ${name}: deleted, the quote without words`, [got.find((x) => x.id === 'm1')?.del, got.find((x) => x.id === 'm1')?.t, got.find((x) => x.id === 'q1')?.q?.t], [true, '', '']);
  }
  const noBase = project();
  eq('neither side knows a chat: stays unknown', merge3(noBase, clone(noBase), clone(noBase)).project.chat, undefined);
  eq('one side knows it: kept', merge3(noBase, clone(base), clone(noBase)).project.chat!.length, 2);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
