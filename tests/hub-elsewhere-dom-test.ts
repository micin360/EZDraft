// The Hub's badge „Otevřeno v jiném okně“ in a DOM (#55 → #125, D-103, D-108): only on Google Drive
// project cards (never local, network or recent files); added / removed in place when the window is in
// front again (no redraw, the focus stays); an older query never overwrites a newer one; none when the
// query fails. The real ProjectsHub and src/cloud/drive.ts with a fake host and a fake fetch.
import { settle, win } from './dom-setup';
import 'fake-indexeddb/auto';
import type { CloudController } from '../src/cloud/controller';
import type { HubHost } from '../src/hub';
import type { ProjectStore } from '../src/store';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { setCurrentAccount } = await import('../src/local/db');
const { ProjectsHub } = await import('../src/hub');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// Drive: a signed-in account with a token; the listing answered by a fake fetch (no request leaves the test).
setCurrentAccount('uT');
localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' }));
const T = '2026-12-01T10:00:00.000Z';
const driveFiles = [
  { id: 'dA', name: 'Alfa.aidraft.json', modifiedTime: T },
  { id: 'dB', name: 'Beta.aidraft.json', modifiedTime: T },
];
globalThis.fetch = (async (url: string) =>
  /\/files\?q=/.test(String(url)) ? new Response(JSON.stringify({ files: driveFiles }), { status: 200 }) : new Response('{}', { status: 404 })) as typeof fetch;

/** What another window edits; each query answered by the test (an array of pending answers). */
let answer: Set<string> | Error = new Set(['drive:dA', 'local:C:/Docs/AIDraft/Gama/Gama.aidraft.json', 'local:C:/Jinde/Delta.aidraft.json']);
const pending: ((s: Set<string> | Error) => void)[] = [];
let deferred = false;
let queries = 0;
const editedElsewhere = (): Promise<Set<string>> => {
  queries++;
  if (deferred) return new Promise((res, rej) => pending.push((s) => (s instanceof Error ? rej(s) : res(s))));
  return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
};

const cloud = {
  configured: true,
  user: { uid: 'uT', name: 'Test' },
  hasDrive: true,
  subscribe: () => () => undefined,
  signInInteractive: async () => undefined,
  listShared: async () => [],
  listRescued: async () => [],
  discardRescued: async () => undefined,
} as unknown as CloudController;
const store = {
  loc: { kind: 'none' },
  listLocal: async () => [{ name: 'Gama', dir: 'C:/Docs/AIDraft/Gama', file: 'Gama.aidraft.json', modified: Date.parse(T) }],
} as unknown as ProjectStore;
const none = async () => null;
const host: HubHost = {
  cloud,
  store,
  current: () => null,
  continueCurrent: () => undefined,
  openSettings: () => undefined,
  newProject: async () => undefined,
  openFile: async () => undefined,
  openLocal: async () => undefined,
  openDrive: async () => undefined,
  openShared: async () => undefined,
  trashDrive: async () => false,
  openRecent: async () => undefined,
  recent: () => [{ path: 'C:/Jinde/Delta.aidraft.json', name: 'Delta', at: Date.parse(T) }],
  forgetRecent: () => undefined,
  isDesktop: () => true,
  backups: async () => [],
  restoreBackup: none,
  downloadBackup: async () => 'no',
  discardBackup: async () => 'changed',
  openRescued: none,
  unsentDamaged: async () => [],
  openUnsent: none,
  downloadUnsent: async () => 'no',
  discardUnsent: none,
  droppedVersions: async () => [],
  openDropped: none,
  downloadDropped: async () => 'no',
  deleteDropped: async () => false,
  deviceCopies: async () => [],
  readDeviceCopy: none,
  openDeviceCopy: none,
  deleteDeviceCopy: async () => 'gone',
  editedElsewhere,
};

const hub = new ProjectsHub(host);
await hub.show();
await settle();
/** Each project card's title → its badges „Otevřeno v jiném okně“ (count). */
const badges = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>('#hub .hub-project')].map((c) => [c.querySelector('.hub-title')!.textContent, c.querySelectorAll('.hub-edited').length]),
  );
const openBtn = (title: string) => [...document.querySelectorAll<HTMLElement>('#hub .hub-project .hub-open')].find((b) => b.querySelector('.hub-title')?.textContent === title)!;
const back = async () => {
  win.dispatchEvent(new win.Event('focus'));
  await settle();
};

// ---- only Drive cards, as the query says
{
  eq('the cards: Drive (Alfa, Beta), local (Gama), recent (Delta)', Object.keys(badges()).sort(), ['Alfa', 'Beta', 'Delta', 'Gama']);
  eq('the badge only on the Drive project another window edits – never on local / recent, even when listed', badges(), { Gama: 0, Alfa: 1, Beta: 0, Delta: 0 });
  const b = openBtn('Alfa').querySelector('.hub-edited')!;
  eq('… its text, the reader hears „tady jen ke čtení“, a tooltip explains', [b.firstChild?.textContent, b.querySelector('.hub-sr')?.textContent, !!(b as HTMLElement).title], ['Otevřeno v jiném okně', ' – tady jen ke čtení', true]);
  eq('only Drive cards carry the lock key', [...document.querySelectorAll<HTMLElement>('#hub .hub-open[data-lock-key]')].map((x) => x.dataset.lockKey), ['drive:dA', 'drive:dB']);
}

// ---- a Drive card drawn before the start opened its project (#739): the click goes on with it
{
  const was = [host.openDrive, host.continueCurrent] as const;
  const did: string[] = [];
  host.openDrive = async (f) => void did.push(f.id);
  host.continueCurrent = () => void did.push('dál');
  const s = store as unknown as { loc: unknown };
  openBtn('Alfa').click();
  s.loc = { kind: 'drive', fileId: 'dA', folderId: null };
  openBtn('Alfa').click();
  openBtn('Beta').click();
  s.loc = { kind: 'none' };
  await settle();
  eq('#739 a Drive card: opened, once its project is open only gone on with', did, ['dA', 'dál', 'dB']);
  [host.openDrive, host.continueCurrent] = was;
}

// ---- back in the window: badges added / removed in place, the focus stays
{
  const alfa = openBtn('Alfa');
  const beta = openBtn('Beta');
  beta.focus();
  answer = new Set(['drive:dB']);
  await back();
  eq('back in the window: Alfa’s badge removed, Beta’s added', badges(), { Gama: 0, Alfa: 0, Beta: 1, Delta: 0 });
  eq('… the same cards (nothing redrawn), the focus stays on Beta', [openBtn('Alfa') === alfa, openBtn('Beta') === beta, document.activeElement === beta], [true, true, true]);
  await back();
  eq('again with the same answer: still one badge (never doubled)', badges(), { Gama: 0, Alfa: 0, Beta: 1, Delta: 0 });
  // A window that is hidden asks nothing.
  const q = queries;
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  win.document.dispatchEvent(new win.Event('visibilitychange'));
  await settle();
  eq('hidden window: no query', queries, q);
  delete (win.document as unknown as Record<string, unknown>).visibilityState;
  Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => 'visible' });
}

// ---- an older query never overwrites a newer one
{
  deferred = true;
  await back(); // query 1 (older)
  await back(); // query 2 (newer)
  eq('two queries pending', pending.length, 2);
  const [older, newer] = pending.splice(0);
  newer(new Set(['drive:dA']));
  await settle();
  older(new Set(['drive:dB']));
  await settle();
  eq('the newer answer wins (Alfa), the older one (Beta) is ignored', badges(), { Gama: 0, Alfa: 1, Beta: 0, Delta: 0 });
  deferred = false;
}

// ---- two readings of the lists at once (e.g. the account changed twice): the newer query wins
{
  deferred = true;
  const first = hub.show(false);
  await settle();
  const second = hub.show(false);
  await settle();
  eq('two list readings, two queries pending', pending.length, 2);
  const [older, newer] = pending.splice(0);
  newer(new Set(['drive:dB']));
  await second;
  older(new Set(['drive:dA']));
  await first;
  await settle();
  eq('the newer reading’s answer wins (Beta)', badges(), { Gama: 0, Alfa: 0, Beta: 1, Delta: 0 });
  deferred = false;
  openBtn('Beta').focus();
}

// ---- a failing query: no badge (just a hint, never a reason to fail)
{
  answer = new Error('locks unavailable');
  await back();
  eq('query failed: no badge anywhere', badges(), { Gama: 0, Alfa: 0, Beta: 0, Delta: 0 });
  eq('… the Hub still works (the focus where it was, on Beta)', document.activeElement === openBtn('Beta'), true);
  answer = new Set(['drive:dA']);
}

// ---- visibilitychange to visible asks again; a hidden Hub never asks
{
  win.document.dispatchEvent(new win.Event('visibilitychange'));
  await settle();
  eq('visible again (visibilitychange): asked, Alfa’s badge back', badges(), { Gama: 0, Alfa: 1, Beta: 0, Delta: 0 });
  hub.hide();
  const q = queries;
  await back();
  eq('Hub hidden: back in the window asks nothing', queries, q);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
