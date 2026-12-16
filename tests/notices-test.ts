// The message bar's order (D-064, D-085, #115): a message that stays is never replaced unread.
import { NoticeQueue, sticky } from '../src/notices';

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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
