// The message bar's order (D-064, D-085, #115): a message that stays is never replaced unread.
import { newerBannerText, newerCopyAsk, NoticeQueue, OlderPending, olderNoticeText, sticky, UPDATE_URL } from '../src/notices';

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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
