// The message bar's order (D-064, D-085, #115): a message that stays is never replaced unread.
import { isTitleKind, newerBannerText, newerCopyAsk, NoticeQueue, OlderPending, olderNoticeText, sticky, titleKind, UPDATE_URL } from '../src/notices';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const plain = (text: string) => ({ text, conflicts: 0, copies: 0 });
const withConflicts = (text: string) => ({ text, conflicts: 2, copies: 0 });
const copy = (text: string) => ({ text, conflicts: 0, copies: 1, download: { name: 'a.aidraft.json', content: '{}' } });

eq('stays: conflicts or a file to download; else not', [sticky(plain('a')), sticky(withConflicts('b')), sticky(copy('c'))], [false, true, true]);
{
  // #66: a backup with changes that aren't in its file waits for a decision – never replaced unread.
  const kept = { text: 'záloha', conflicts: 0, copies: 0, backup: { id: 'x1', at: 5 } };
  const q = new NoticeQueue();
  eq('#66 a kept backup’s message stays', sticky(kept), true);
  eq('#66 … and is not replaced by the next message', [q.offer(kept), q.offer(plain('dál')), q.shown?.text, q.pending], ['show', 'wait', 'záloha', 1]);
}

{
  const q = new NoticeQueue();
  eq('first shown', q.offer(plain('a')), 'show');
  eq('a message that does not stay is replaced', [q.offer(plain('b')), q.shown?.text], ['show', 'b']);
  eq('a copy with download replaces it too', [q.offer(copy('c')), q.shown?.text], ['show', 'c']);
  eq('#115 the copy bar is never replaced unread', [q.offer(plain('d')), q.offer(withConflicts('e')), q.shown?.text, q.pending], ['wait', 'wait', 'c', 2]);
  eq('closed: the next one in order', [q.close()?.text, q.close()?.text, q.close(), q.shown], ['d', 'e', null, null]);
}
{
  const q = new NoticeQueue();
  q.offer(withConflicts('a'));
  q.offer(copy('b'));
  eq('D-085 conflicts shown, the copy waits', [q.shown?.text, q.pending], ['a', 1]);
  q.drop();
  eq('another project: nothing shown, nothing waiting', [q.shown, q.pending, q.close()], [null, 0, null]);
}
{
  // #555: a sprint's messages no longer true (its sprint taken by another window) – shown and waiting ones.
  const q = new NoticeQueue();
  q.offer(copy('kopie'));
  q.offer({ ...plain('sprint 1'), kind: 'sprint' });
  q.offer(plain('jiná'));
  eq('#555 the waiting sprint message dropped, the shown copy stays', [q.forget('sprint'), q.shown?.text, q.pending, q.close()?.text], [false, 'kopie', 1, 'jiná']);
  q.offer({ ...plain('sprint 2'), kind: 'sprint', stay: true });
  eq('#555 a shown sprint message: to be closed', [q.forget('sprint'), q.shown?.text], [true, 'sprint 2']);
}

{
  // #678: a shared project's name no longer true – under the Projects page the bar changes when the page is left.
  const name = (text: string) => ({ ...plain(text), stay: true, kind: titleKind('p') });
  const q = new NoticeQueue();
  q.offer(name('n1'));
  q.offer(plain('jiná'));
  eq('#678 seen: to be closed now', [q.has(titleKind('p')), q.has(titleKind('x')), q.unsay(titleKind('p'), false), q.uncover()], [true, false, true, false]);
  eq('… covered: later, counted as gone', [q.unsay(titleKind('p'), true), q.shown?.text, q.has(titleKind('p')), q.uncover(), q.uncover()], [false, 'n1', false, true, false]);
  q.unsay(titleKind('p'), true);
  eq('… a newer name meanwhile: that one stays', [q.offer(name('n2')), q.has(titleKind('p')), q.uncover(), q.shown?.text, q.pending], ['show', true, false, 'n2', 1]);
  q.offer(withConflicts('k'));
  q.close();
  q.offer(copy('kopie'));
  q.close();
  q.offer(name('n3'));
  eq('… waiting: dropped at once also when covered', [q.has(titleKind('p')), q.unsay(titleKind('p'), true), q.has(titleKind('p')), q.uncover()], [true, false, false, false]);
  eq('#678 a kind of names, not a sprint’s', [isTitleKind(titleKind('p')), isTitleKind('sprint'), isTitleKind()], [true, false, false]);
}

// #491: messages of one kind (a writing sprint's) – a newer one replaces the older one at once, shown or
// waiting; an out-of-date one is never shown later. Other messages that stay are still never replaced unread.
{
  const sprint = (text: string, stay = false) => ({ text, conflicts: 0, copies: 0, kind: 'sprint', ...(stay ? { stay } : {}) });
  const q = new NoticeQueue();
  q.offer(sprint('skončil 20 slov', true));
  eq('#491 a sprint’s summary stays until closed', [sticky(q.shown!), q.shown?.text], [true, 'skončil 20 slov']);
  eq('#491 … a newer sprint message replaces it at once (not queued behind it)', [q.offer(sprint('začal 15 min')), q.shown?.text, q.pending], ['show', 'začal 15 min', 0]);
  eq('#491 … and the next one replaces that one', [q.offer(sprint('začal 1 min')), q.offer(sprint('skončil čas', true)), q.shown?.text, q.pending], ['show', 'show', 'skončil čas', 0]);
  eq('#491 closed: nothing out of date shown afterwards', [q.close(), q.shown], [null, null]);

  const k = new NoticeQueue();
  k.offer(sprint('skončil', true));
  eq('#491 a sprint’s summary is not replaced by a message of another kind', [k.offer(withConflicts('k')), k.offer(plain('p')), k.shown?.text, k.pending], ['wait', 'wait', 'skončil', 2]);
  eq('#491 … a newer sprint one replaces it; the others keep waiting in order', [k.offer(sprint('začal')), k.shown?.text, k.pending, k.close()?.text, k.close()?.text], ['show', 'začal', 2, 'k', 'p']);

  const r = new NoticeQueue();
  r.offer(withConflicts('konflikty'));
  eq('#491 behind other unread conflicts a sprint message waits', [r.offer(sprint('začal 15 min')), r.pending], ['wait', 1]);
  eq('#491 … a newer one drops the older waiting one (never shown late)', [r.offer(plain('jiná')), r.offer(sprint('skončil', true)), r.pending], ['wait', 'wait', 2]);
  eq('#491 … conflicts still not replaced by a sprint message; the order of the rest kept', [r.shown?.text, r.close()?.text, r.close()?.text, r.close()], ['konflikty', 'jiná', 'skončil', null]);

  const o = new NoticeQueue();
  o.offer(withConflicts('konflikty'));
  o.offer(plain('a'));
  eq('#491 messages without a kind are never dropped by each other', [o.offer(plain('b')), o.pending], ['wait', 2]);
  o.close();
  eq('#491 a sprint message replaces a shown one that doesn’t stay as before', [o.offer(sprint('začal')), o.shown?.text, o.pending], ['show', 'začal', 1]);
}

// #127: an older app saved the project – a message that stays, after unread conflicts, for its project only.
{
  const older = (loc: string) => ({ text: olderNoticeText(loc), conflicts: 0, copies: 0, update: true });
  eq('#127: the message stays until closed', sticky(older('drive:d1')), true);
  eq('#127: the page of the versions', UPDATE_URL, 'https://github.com/micin360/EZDraft/releases');
  const q = new NoticeQueue();
  q.offer(withConflicts('a'));
  eq('#127: after unread conflicts it waits; then shown', [q.offer(older('drive:d1')), q.close()?.update, q.offer(plain('b')), q.shown?.update], ['wait', true, 'wait', true]);
  const END = ' – jinak se u konfliktů mohou druhé verze zobrazit prohozeně. Text se neztratí.';
  eq('#127: the whole Drive wording', olderNoticeText('drive:d1'), 'Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu. Aktualizujte EZDraft i tam' + END);
  eq('#127: the whole file wording – also for a path with "Drive" in it', [olderNoticeText('local:C:/Users/x/OneDrive/a.aidraft.json'), olderNoticeText('local:/Volumes/GoogleDrive/b.aidraft.json')], Array(2).fill('Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení). Aktualizujte EZDraft' + END));
  let cur: string | null = 'local:b';
  const p = new OlderPending(() => cur);
  eq('#127: told before its project is shown: waits', p.told('local:a'), false);
  eq('#127: another project loaded: not said', p.loaded('local:b'), false);
  eq('#127: told for the shown project: said now, not twice while up', [p.told('local:b'), p.told('local:b')], [true, false]);
  p.dropped();
  cur = 'local:a';
  eq('#127: its project loaded: said, not twice while up', [p.loaded('local:a'), p.loaded('local:a')], [true, false]);
  eq('#127: the same project loaded again (its bar dropped): said again', [p.dropped(), p.loaded('local:a')][1], true);
  p.closed();
  eq('#127: closed: not said again on loading', [p.dropped(), p.loaded('local:a')][1], false);
  eq('#127: told again after closing (a newer save): said', p.told('local:a'), true);
  // G4 Z1: the location changes without loading (Save as, a rename, a new file) – read when told.
  p.closed();
  cur = 'drive:new';
  eq('#127: Save as / new file: told for the new location – said now', p.told('drive:new'), true);
  cur = 'local:other';
  eq('#127: a location changed after a message waited: the old one never said for it', [p.dropped(), p.loaded('local:other')][1], false);
  cur = null;
  eq('#127: a project not saved anywhere: nothing', [p.loaded(null), p.told('drive:z')], [false, false]);
}
// #149 (D-114): the canvas parts an older app may have left out are named; the message says what may be missing.
{
  eq('#149: Drive – the parts named, update there',
    olderNoticeText('drive:d1', ['links', 'scenes']),
    'Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu, která nezná vazby mezi kartičkami a další scény kartiček – v projektu teď mohou chybět. Aktualizujte EZDraft i tam. Text scénáře se neztratí.');
  eq('#149: file – three parts listed with commas and „a“',
    olderNoticeText('local:C:/P/a.aidraft.json', ['type', 'links', 'scenes']),
    'Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení), která nezná typy kartiček, vazby mezi kartičkami a další scény kartiček – v projektu teď mohou chybět. Aktualizujte EZDraft. Text scénáře se neztratí.');
  eq('#149: one singular part', olderNoticeText('drive:d1', ['pos']).includes('nezná rozmístění kartiček na plátně – v projektu teď může chybět.'), true);
  eq('#149: one plural part', olderNoticeText('drive:d1', ['links']).includes('nezná vazby mezi kartičkami – v projektu teď mohou chybět.'), true);
  eq('#149: all four parts', olderNoticeText('drive:d1', ['pos', 'type', 'links', 'scenes']).includes('nezná rozmístění kartiček na plátně, typy kartiček, vazby mezi kartičkami a další scény kartiček – v projektu teď mohou chybět.'), true);
  eq('#149: none lost = the message of #127', olderNoticeText('drive:d1', []), olderNoticeText('drive:d1'));
  let cur: string | null = 'local:x';
  const p = new OlderPending(() => cur);
  eq('#149: no parts told -> none', [p.told('local:x'), p.lost('local:x'), p.lost('local:never')], [true, [], []]);
  p.told('local:x', ['scenes']);
  p.told('local:x', ['links', 'scenes']);
  eq('#149: parts of every told save, in a fixed order', p.lost('local:x'), ['links', 'scenes']);
  p.closed();
  eq('#149: closed -> forgotten; told again = that save\'s parts only', [p.lost('local:x'), p.told('local:x', ['pos']), p.lost('local:x')], [[], true, ['pos']]);
  cur = 'local:y';
  eq('#149: told for a project not shown: waits', p.told('local:z', ['links']), false);
  // A later save told while the message is up: its text replaced where it is (shown or waiting).
  const q = new NoticeQueue();
  const up = (loc: string) => ({ text: olderNoticeText(loc, p.lost(loc)), conflicts: 0, copies: 0, update: true });
  cur = 'local:u';
  eq('#149: told without parts -> shown, the message of #127', [p.told('local:u', []), q.offer(up('local:u')), q.shown?.text], [true, 'show', olderNoticeText('local:u')]);
  eq('#149: told again with parts -> not shown twice, but up', [p.told('local:u', ['links']), p.isUp('local:u'), p.isUp('local:x')], [false, true, false]);
  eq('#149: the shown text replaced', [q.retext((n) => !!n.update, olderNoticeText('local:u', p.lost('local:u'))), q.shown?.text.includes('vazby mezi kartičkami')], ['shown', true]);
  q.drop();
  q.offer(withConflicts('k'));
  q.offer(up('local:u'));
  eq('#149: a waiting one replaced; none = null', [q.retext((n) => !!n.update, 'nový'), q.close()?.text, new NoticeQueue().retext(() => true, 'x')], ['waiting', 'nový', null]);
  p.closed();
  eq('#149: a waiting project keeps its parts until loaded', [p.lost('local:z'), p.loaded('local:z'), p.lost('local:z')], [['links'], true, ['links']]);
}
// #128: the bar of a newer app's project – what can be done, where the own work is, update.
{
  const opened = newerBannerText('opened', 'local');
  eq('#128: opened – read, print, no edits, Save as, update', [/číst, tisknout/.test(opened), /ne upravovat/.test(opened), /Uložit jako/.test(opened), /Aktualizujte EZDraft/.test(opened)], [true, true, true, true]);
  eq('#128: on the web – load the page again', [/Obnovte stránku/.test(newerBannerText('opened', 'local', { web: true })), /po obnovení stránky/.test(newerBannerText('found', 'drive', { web: true }))], [true, true]);
  eq('#128: found in a file, the copy failed – never said saved, Save as', [/nepodařilo uložit jako kopii/.test(newerBannerText('found', 'local', { unsaved: true })), /jsou uložené/.test(newerBannerText('found', 'local', { unsaved: true }))], [true, false]);
  eq('#128: opened – the same wherever it is', [newerBannerText('opened', 'drive'), newerBannerText('opened', 'memory')], [opened, opened]);
  eq('#128: found on Drive – the changes wait on this device', /čekají v tomto zařízení/.test(newerBannerText('found', 'drive')), true);
  eq('#128: found in a file – the changes in a copy', /samostatný projekt s „\(konflikt …\)“/.test(newerBannerText('found', 'local')), true);
  const ask = newerCopyAsk('Film (kopie)');
  eq('#128: Save as names the copy, warns of what may be missing, the original untouched', [ask.includes('„Film (kopie)“'), /mohou chybět/.test(ask), /Původní projekt zůstane beze změny/.test(ask)], [true, true, true]);
}

// #253 (D-142): sequences named when an older app may have dropped them.
eq('#253: sequences named (plural „mohou“)', olderNoticeText('local:x', ['seq']), 'Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení), která nezná sekvence aktů – v projektu teď mohou chybět. Aktualizujte EZDraft. Text scénáře se neztratí.');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
