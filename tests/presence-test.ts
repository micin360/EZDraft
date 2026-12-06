// Presence documents are written by anyone in the project: only safe values reach the page (security
// G4 N6 – a photo URL would tell another server who opened the project, a colour goes into CSS).
import './offline-setup';
import { colorFor, PEER_COLORS, readPresence } from '../src/cloud/transport';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const good = { uid: 'u2', name: 'Petr', photo: 'https://lh3.googleusercontent.com/a/abc=s96-c', color: PEER_COLORS[2], cursor: { blockId: 'b1', start: 1, end: 3 }, view: 'beats', at: 5 };
eq('a normal presence is kept as it is', readPresence('c1', good), { id: 'c1', ...good });
eq('no account id: not a presence', [readPresence('c', { ...good, uid: '' }), readPresence('c', { ...good, uid: 7 }), readPresence('c', null), readPresence('c', 'x')], [null, null, null, null]);

const photos = ['https://evil.example/pixel.png?who=me', 'http://lh3.googleusercontent.com/a', 'https://googleusercontent.com.evil.example/a', 'javascript:alert(1)', 'data:image/svg+xml,<svg/>', 'https://lh3.googleusercontent.com/a"),url(https://evil'];
eq('a photo from any other host is dropped', photos.map((photo) => readPresence('c', { ...good, photo })?.photo), photos.map(() => null));

const colors = ['url(https://evil.example/x)', 'red; background: url(x)', '#123456', 42];
eq('a colour outside the palette is replaced by the palette one', colors.map((color) => readPresence('c', { ...good, color })?.color), colors.map(() => colorFor('u2c')));

eq('a name that is not text, or too long', [readPresence('c', { ...good, name: { x: 1 } })?.name, readPresence('c', { ...good, name: 'x'.repeat(500) })?.name.length], ['Spolupracovník', 80]);
const cursors = [{ blockId: 'b', start: -1, end: 2 }, { blockId: 'b', start: 3, end: 1 }, { blockId: 5, start: 0, end: 0 }, { blockId: 'b', start: 0.5, end: 1 }, 'b1'];
eq('an impossible cursor is dropped', cursors.map((cursor) => readPresence('c', { ...good, cursor })?.cursor), cursors.map(() => null));
eq('an unknown view or time', [readPresence('c', { ...good, view: '<b>' })?.view, readPresence('c', { ...good, at: 'now' })?.at], ['editor', 0]);
eq(
  'every workspace is kept as the view (#85); the split or an unknown one is the Editor',
  ['bible', 'schedule', 'budget', 'export', 'board', 'beats+script', 'toString', 7].map((view) => readPresence('c', { ...good, view })?.view),
  ['bible', 'schedule', 'budget', 'export', 'board', 'editor', 'editor', 'editor'],
);

eq('a time in the future is taken as none (it would never expire)', readPresence('c', { ...good, at: Date.now() + 3_600_000 })?.at, 0);
eq('a photo with a backslash is dropped', readPresence('c', { ...good, photo: 'https://lh3.googleusercontent.com/a\\b' })?.photo, null);
eq('a photo from another googleusercontent host is dropped', readPresence('c', { ...good, photo: 'https://storage.googleusercontent.com/x/y.png' })?.photo, null);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
