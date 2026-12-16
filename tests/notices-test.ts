// The message bar's order (D-064, D-085, #115): a message that stays is never replaced unread.
import { NoticeQueue, OlderPending, olderNoticeText, sticky, UPDATE_URL } from '../src/notices';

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
  eq('#127: Drive / file wording, nothing lost said', [olderNoticeText('drive:d1').startsWith('Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu.'), olderNoticeText('local:C:/a/b.aidraft.json').startsWith('Soubor projektu mezitím uložil EZDraft ve starší verzi'), [olderNoticeText('drive:x'), olderNoticeText('local:y')].every((t) => t.endsWith('Text se neztratí.'))], [true, true, true]);
  eq('#127: the page of the versions', UPDATE_URL, 'https://github.com/micin360/EZDraft/releases');
  const q = new NoticeQueue();
  q.offer(withConflicts('a'));
  eq('#127: after unread conflicts it waits; then shown', [q.offer(older('drive:d1')), q.close()?.update, q.offer(plain('b')), q.shown?.update], ['wait', true, 'wait', true]);
  const p = new OlderPending();
  eq('#127: told before its project is shown: waits', p.told('local:a'), false);
  eq('#127: another project shown: not said', p.shown('local:b'), false);
  eq('#127: told for the shown project: said now', p.told('local:b'), true);
  eq('#127: its project shown: said once', [p.shown('local:a'), p.shown('local:a')], [true, false]);
  eq('#127: a project not saved anywhere: nothing', [p.shown(null), p.told('drive:z'), p.shown('drive:z')], [false, false, true]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
